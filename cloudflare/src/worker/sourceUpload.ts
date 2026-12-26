// Phase 5: limited source-upload deploy through the Worker.
//
// The browser builds the gzipped tar (ignore-before-read, tar, gzip via
// CompressionStream) and POSTs it here; this module streams it straight
// through to Railway's private /up endpoint (the one `railway up` uses)
// with the account token injected from D1. The archive is never buffered,
// unzipped or stored — a counting TransformStream enforces the compressed
// cap while bytes flow, and a client cancel aborts the upstream request.
//
// Caps (free plan): compressed ≤90MB (Worker body ceiling ~100MB). The
// Railway-hosted version allows 200MB source / 250MB archive.

import { gql, type CallCounter } from './railway.ts';
import { resolveDeployTarget } from './actions.ts';
import {
  MAX_COMPRESSED_BYTES, MAX_BOT_INFLATED_BYTES, MAX_BOT_FILES, TOO_BIG_FA,
  buildSourceTarball, stripCommonRoot, collectIgnorePatterns, type SourceEntry,
} from '../shared/sourceBundle.ts';
import { readZipEntries } from '../shared/zipArchive.ts';

export { MAX_COMPRESSED_BYTES, TOO_BIG_FA };

type FetchFn = typeof fetch;

export class UploadError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface SourceUploadParams {
  projectId?: string;
  environmentId?: string;
  serviceId?: string;
  name?: string;
  projectName?: string;
  message?: string;
}

export interface SourceUploadResult {
  deploymentId?: string;
  url?: string;
  logsUrl?: string;
  deploymentDomain?: string;
  serviceId: string | null;
  deploymentStatus: string | null;
  renamed: boolean;
  resolvedProjectId: string;
  resolvedEnvironmentId: string;
  upstreamCalls: number;
  bytes: number;
}

function parseServiceIdFromLogsUrl(logsUrl: unknown): string | null {
  if (typeof logsUrl !== 'string') return null;
  const m = logsUrl.match(/service\/([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

/** Counting pass-through with a hard cap. Exported for stub tests. */
export function cappedStream(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  onBytes?: (bytes: number) => void,
): { stream: ReadableStream<Uint8Array>; bytes: () => number } {
  let bytes = 0;
  const stream = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) {
        controller.error(new UploadError(TOO_BIG_FA, 413, 'TOO_LARGE'));
        return;
      }
      onBytes?.(bytes);
      controller.enqueue(chunk);
    },
  }));
  return { stream, bytes: () => bytes };
}

/**
 * Stream a gzipped tar archive to Railway /up. `body` is the raw request
 * body (web) or a Blob stream (bot zip conversion). Throws UploadError
 * with a Persian message + HTTP status on failure.
 */
export async function forwardSourceUpload(opts: {
  token: string;
  body: ReadableStream<Uint8Array> | null;
  contentLength: number | null;
  params: SourceUploadParams;
  counter: CallCounter;
  fetchFn?: FetchFn;
  signal?: AbortSignal;
  maxBytes?: number;
}): Promise<SourceUploadResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const maxBytes = opts.maxBytes ?? MAX_COMPRESSED_BYTES;
  if (!opts.body) throw new UploadError('آرشیو سورس خالی است.', 400, 'EMPTY');
  if (opts.contentLength === 0) throw new UploadError('آرشیو سورس خالی است.', 400, 'EMPTY');
  if (opts.contentLength !== null && opts.contentLength > maxBytes) {
    throw new UploadError(TOO_BIG_FA, 413, 'TOO_LARGE');
  }

  // Resolve (or auto-create) project/environment first — small GraphQL
  // calls while the browser upload waits on flow control, same as the
  // Railway version. A stale project id gets a replacement project.
  const { projectId, environmentId } = await resolveDeployTarget(
    { token: opts.token, counter: opts.counter, fetchFn },
    {
      projectId: opts.params.projectId || undefined,
      environmentId: opts.params.environmentId || undefined,
      projectName: opts.params.projectName || opts.params.name,
      name: opts.params.name,
    },
  );
  if (!projectId) {
    throw new UploadError(
      'ساخت خودکار پروژه روی ریلوی ناموفق بود. محدودیت پلن اکانت را بررسی کنید یا یک پروژه در داشبورد ریلوی بسازید و همگام‌سازی کنید.',
      400, 'NO_PROJECT');
  }
  if (!environmentId) {
    throw new UploadError('محیط (environment) برای این پروژه پیدا نشد.', 400, 'NO_ENVIRONMENT');
  }

  const query = new URLSearchParams({ serviceId: opts.params.serviceId || '' });
  if (opts.params.message) query.set('message', opts.params.message);
  const upUrl =
    `https://backboard.railway.app/project/${projectId}/environment/${environmentId}/up?${query.toString()}`;

  const capped = cappedStream(opts.body, maxBytes);
  opts.counter.calls++;
  let response: Response;
  try {
    response = await fetchFn(upUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/gzip',
        authorization: `Bearer ${opts.token}`,
        ...(opts.contentLength !== null
          ? { 'content-length': String(opts.contentLength) } : {}),
      },
      body: capped.stream,
      signal: opts.signal,
      // Workers/undici require duplex for stream bodies.
      duplex: 'half',
    } as RequestInit);
  } catch (e) {
    if (capped.bytes() > maxBytes) throw new UploadError(TOO_BIG_FA, 413, 'TOO_LARGE');
    if (opts.signal?.aborted) throw new UploadError('آپلود لغو شد.', 499, 'CANCELLED');
    throw new UploadError(
      `آپلود سورس به ریلوی ناموفق بود (خطای شبکه)${e instanceof Error ? `: ${e.message.slice(0, 160)}` : ''}`,
      502, 'NETWORK');
  }
  if (capped.bytes() === 0) throw new UploadError('آرشیو سورس خالی است.', 400, 'EMPTY');

  const rawText = await response.text().catch(() => '');
  let payload: any = null;
  try { payload = rawText ? JSON.parse(rawText) : null; } catch { payload = null; }
  if (response.status !== 200) {
    const detail = payload?.message
      || (rawText.trim() ? rawText.trim().slice(0, 400) : '');
    // Never surface upstream 401 as our 401 (browser would sign out).
    const status = response.status === 401 || response.status === 403
      ? 400 : response.status;
    throw new UploadError(
      response.status === 413 ? TOO_BIG_FA
        : detail || `آپلود سورس توسط ریلوی نپذیرفته شد (HTTP ${response.status})`,
      status, 'UPSTREAM');
  }

  let serviceId = parseServiceIdFromLogsUrl(payload?.logsUrl)
    || opts.params.serviceId || null;
  let deploymentStatus: string | null = null;
  if (payload?.deploymentId) {
    try {
      const dep = await gql(opts.token,
        'query Deployment($id: String!) { deployment(id: $id) { id status serviceId } }',
        { id: payload.deploymentId }, opts.counter, fetchFn);
      const node = dep.data?.data?.deployment;
      if (node?.status) deploymentStatus = String(node.status);
      if (!serviceId && node?.serviceId) serviceId = String(node.serviceId);
    } catch { /* best-effort, like the CLI */ }
  }

  // /up names the new service itself; apply the form name afterwards.
  let renamed = false;
  if (serviceId && opts.params.name && !opts.params.serviceId) {
    try {
      const r = await gql(opts.token,
        'mutation Rename($id: String!, $input: ServiceUpdateInput!) { serviceUpdate(id: $id, input: $input) { id name } }',
        { id: serviceId, input: { name: opts.params.name } },
        opts.counter, fetchFn, { retry: false });
      renamed = !r.errors.length && Boolean(r.data?.data?.serviceUpdate?.id);
    } catch { renamed = false; }
  }

  return {
    deploymentId: payload?.deploymentId,
    url: payload?.url,
    logsUrl: payload?.logsUrl,
    deploymentDomain: payload?.deploymentDomain,
    serviceId,
    deploymentStatus,
    renamed,
    resolvedProjectId: projectId,
    resolvedEnvironmentId: environmentId,
    upstreamCalls: opts.counter.calls,
    bytes: capped.bytes(),
  };
}

// --- bot archive conversion ---------------------------------------------------

const NEVER_UPLOADED = new Set(['.git', 'node_modules']);

/** Convert a bot-uploaded .zip (≤20MB from Telegram) into the tar.gz /up
 *  accepts, reusing the browser bundler (ignore rules, traversal guards).
 *  Returns the archive plus entries (for .env/Dockerfile extraction). */
export async function zipToTarGz(
  bytes: Uint8Array,
): Promise<{ blob: Blob; entries: SourceEntry[] }> {
  const parsed = await readZipEntries(
    bytes, MAX_BOT_INFLATED_BYTES,
    (path) => !path.split('/').some((part) => NEVER_UPLOADED.has(part)),
    undefined, MAX_BOT_FILES);
  const entries = stripCommonRoot(parsed);
  const bundle = await buildSourceTarball(entries, collectIgnorePatterns(entries));
  return { blob: bundle.blob, entries };
}

/** Extract small matched entries (.env/Dockerfile) from a tar.gz without
 *  materializing the archive: stream-decompress, parse headers, collect
 *  only predicate matches under a byte cap. */
export async function extractTarGzEntries(
  gzipped: Uint8Array,
  predicate: (name: string) => boolean,
  maxMatchedBytes = 1024 * 1024,
  maxTarBytes = MAX_BOT_INFLATED_BYTES + 16 * 1024 * 1024,
): Promise<{ name: string; data: Uint8Array }[]> {
  const BLOCK = 512;
  const stream = new Blob([gzipped as unknown as BlobPart]).stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const out: { name: string; data: Uint8Array }[] = [];
  let pending = new Uint8Array(0);
  let tarBytes = 0;
  let matched = 0;
  let current: {
    name: string; remaining: number; dataRemaining: number; collect: boolean;
  } | null = null;
  let chunks: Uint8Array[] = [];
  let finished = false;

  const readStr = (buf: Uint8Array, start: number, len: number): string => {
    const raw = buf.subarray(start, start + len);
    const end = raw.indexOf(0);
    return new TextDecoder().decode(raw.subarray(0, end === -1 ? len : end)).trim();
  };
  const feed = (chunk: Uint8Array): void => {
    tarBytes += chunk.length;
    if (tarBytes > maxTarBytes) throw new Error('محتوای آرشیو پس از باز شدن بیش از حد مجاز است.');
    if (finished) return;
    const merged = new Uint8Array(pending.length + chunk.length);
    merged.set(pending); merged.set(chunk, pending.length);
    pending = merged;
    for (;;) {
      if (!current) {
        if (pending.length < BLOCK) return;
        const header = pending.subarray(0, BLOCK);
        pending = pending.subarray(BLOCK);
        if (header.every((b) => b === 0)) { finished = true; pending = new Uint8Array(0); return; }
        const name = readStr(header, 0, 100);
        const prefix = readStr(header, 257, 6).startsWith('ustar')
          ? readStr(header, 345, 155) : '';
        const fullName = prefix ? `${prefix}/${name}` : name;
        const size = parseInt(readStr(header, 124, 12), 8) || 0;
        const isFile = header[156] === 0x30 || header[156] === 0x00;
        const collect = isFile && size > 0 && predicate(fullName);
        if (collect) {
          matched += size;
          if (matched > maxMatchedBytes) throw new Error('فایل‌های داخل آرشیو بیش از حد بزرگ‌اند.');
        }
        current = {
          name: fullName,
          remaining: Math.ceil(size / BLOCK) * BLOCK,
          dataRemaining: size,
          collect,
        };
        chunks = [];
        continue;
      }
      if (current.remaining === 0) { current = null; chunks = []; continue; }
      const take = Math.min(pending.length, current.remaining);
      if (take === 0) return;
      if (current.collect && current.dataRemaining > 0) {
        const copy = Math.min(take, current.dataRemaining);
        chunks.push(pending.slice(0, copy));
        current.dataRemaining -= copy;
      }
      pending = pending.subarray(take);
      current.remaining -= take;
      if (current.remaining > 0) return;
      if (current.collect) {
        const total = chunks.reduce((s, c) => s + c.length, 0);
        const data = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { data.set(c, off); off += c.length; }
        out.push({ name: current.name, data });
      }
      current = null; chunks = [];
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    feed(value);
  }
  return out;
}
