/** Streaming forward of a source archive to Railway's /up endpoint.
 *
 *  Phase 5: the archive used to be buffered whole by express.raw (250MB cap)
 *  and then copied again into a Uint8Array for fetch — a ~500MB transient
 *  for a max-size upload. Both real callers (browser Blob, bot Buffer) send
 *  a Content-Length, so the body can stream straight through with the same
 *  framing Railway saw before: identical headers, identical bytes, bounded
 *  memory regardless of archive size. A chunked caller (no Content-Length)
 *  streams chunked instead; the byte cap is enforced while counting, and
 *  exceeding it aborts the upstream request mid-flight. */

export const MAX_SOURCE_UPLOAD_BYTES = 250 * 1024 * 1024;

export class UploadTooLargeError extends Error {
  constructor() {
    super('source archive exceeds the upload size limit');
    this.name = 'UploadTooLargeError';
  }
}

export class EmptyUploadError extends Error {
  constructor() {
    super('source archive is empty');
    this.name = 'EmptyUploadError';
  }
}

/** Bounds concurrent source uploads. Streaming removed the memory reason,
 *  but each upload still pins an upstream connection for minutes; a small
 *  cap keeps a stuck client from stacking them. Callers reject (429) rather
 *  than queue: a queued upload whose client already timed out would still
 *  deploy minutes later, which is worse than a clear error. */
export class UploadGate {
  private active = 0;

  constructor(private readonly maxConcurrent = 2) {}

  get activeCount(): number {
    return this.active;
  }

  /** Returns a release function, or null when the gate is full. */
  tryAcquire(): (() => void) | null {
    if (this.active >= this.maxConcurrent) return null;
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
    };
  }
}

/** Discard a request body without storing it. Error responses are sent only
 *  after draining: answering while the client is still uploading 200MB gets
 *  the socket reset, and the client then sees a network error instead of
 *  the JSON error body. */
export async function drainBody(source: AsyncIterable<Buffer>): Promise<number> {
  let bytes = 0;
  for await (const chunk of source) {
    bytes += chunk.length;
  }
  return bytes;
}

export interface ForwardResult {
  response: Response;
  bytes: number;
}

/** Stream `source` to `url` as the request body, counting bytes and
 *  enforcing `maxBytes`. Throws EmptyUploadError before any upstream call
 *  when the body is empty, UploadTooLargeError (aborting the upstream
 *  request) when the cap is exceeded mid-stream. */
export async function forwardArchiveStream(
  source: AsyncIterable<Buffer>,
  opts: {
    url: string;
    token: string;
    contentLength: number | null;
    maxBytes?: number;
    fetchImpl?: typeof fetch;
    /** Client disconnect / cancel: aborts the upstream request too, so a
     *  cancelled upload does not keep streaming to Railway (and does not
     *  deploy after the user cancelled). */
    signal?: AbortSignal;
  }
): Promise<ForwardResult> {
  const maxBytes = opts.maxBytes ?? MAX_SOURCE_UPLOAD_BYTES;
  const fetchImpl = opts.fetchImpl ?? fetch;
  let bytes = 0;

  // Peek the first chunk so an empty body is rejected before Railway is
  // contacted, exactly as the buffered version rejected it.
  const iterator = source[Symbol.asyncIterator]();
  let firstChunk: Buffer | null = null;
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    if (next.value.length > 0) {
      firstChunk = next.value;
      break;
    }
  }
  if (!firstChunk) throw new EmptyUploadError();
  const head: Buffer = firstChunk;

  async function* counted(): AsyncGenerator<Buffer> {
    bytes += head.length;
    if (bytes > maxBytes) throw new UploadTooLargeError();
    yield head;
    for (;;) {
      const next = await iterator.next();
      if (next.done) return;
      bytes += next.value.length;
      if (bytes > maxBytes) throw new UploadTooLargeError();
      yield next.value;
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/gzip',
    Authorization: `Bearer ${opts.token}`,
  };
  if (opts.contentLength !== null) {
    headers['Content-Length'] = String(opts.contentLength);
  }

  let response: Response;
  try {
    response = await fetchImpl(opts.url, {
      method: 'POST',
      headers,
      body: counted() as unknown as BodyInit,
      signal: opts.signal,
      // undici requires duplex:'half' for stream/async-iterable bodies.
      duplex: 'half',
    } as RequestInit);
  } catch (err) {
    // undici wraps errors thrown by the body generator; surface the cap
    // violation as itself so callers can answer 413, not 500.
    if (bytes > maxBytes) throw new UploadTooLargeError();
    throw err;
  }

  return { response, bytes };
}
