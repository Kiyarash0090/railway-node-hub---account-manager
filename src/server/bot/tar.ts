/** Minimal tar.gz reader — extracts selected file entries from a .tar.gz
 *  buffer without any native dependency. Only regular files (no symlinks).
 *  Used to inspect uploaded source archives for env/Dockerfile before deploy.
 *
 *  Phase 5: this used to gunzipSync the whole archive (unbounded output — a
 *  gzip bomb could exhaust RAM) and copy every file's bytes, twice per
 *  deploy (once for .env, once for Dockerfile). Now it streams through
 *  gunzip once, enforces input/output caps while reading, and materializes
 *  only entries the caller's predicate asks for. */

import zlib from 'node:zlib';

export interface TarEntry {
  name: string;
  data: Buffer;
}

/** Compressed input cap — aligned with the zip path's MAX_ARCHIVE_BYTES. */
export const MAX_TAR_GZ_BYTES = 200 * 1024 * 1024;
/** Uncompressed tar stream cap (gzip-bomb guard). A legit archive at the
 *  200MB source cap gunzips to ~200MB plus 512B/file of tar overhead, so
 *  this leaves generous headroom while staying bounded. */
export const MAX_TAR_BYTES = 384 * 1024 * 1024;
/** Cap on bytes materialized for matched entries (.env/Dockerfile are
 *  small text files; this only trips on pathological archives). */
export const MAX_MATCHED_BYTES = 16 * 1024 * 1024;

const BLOCK = 512;

export interface ExtractTarGzOptions {
  maxInputBytes?: number;
  maxTarBytes?: number;
  maxMatchedBytes?: number;
}

/** Stream-extract entries whose name passes `predicate` (default: all). */
export async function extractTarGz(
  gzipped: Buffer,
  predicate: (name: string) => boolean = () => true,
  opts: ExtractTarGzOptions = {}
): Promise<TarEntry[]> {
  const maxInputBytes = opts.maxInputBytes ?? MAX_TAR_GZ_BYTES;
  const maxTarBytes = opts.maxTarBytes ?? MAX_TAR_BYTES;
  const maxMatchedBytes = opts.maxMatchedBytes ?? MAX_MATCHED_BYTES;
  if (gzipped.length > maxInputBytes) {
    throw new Error('حجم فایل tar.gz بیش از حد مجاز است.');
  }

  const entries: TarEntry[] = [];
  let matchedBytes = 0;
  let tarBytes = 0;

  // Incremental tar parser state.
  let pending: Buffer = Buffer.alloc(0);
  let current: {
    name: string;
    size: number;
    /** Padded bytes still to consume for this entry (data + padding). */
    remaining: number;
    /** Unpadded data bytes still to copy when collecting. */
    dataRemaining: number;
    collect: boolean;
  } | null = null;
  let currentChunks: Buffer[] = [];
  let finished = false;

  const parseHeader = (header: Buffer): void => {
    if (header.every((b) => b === 0)) {
      finished = true;
      return;
    }
    const readString = (start: number, length: number): string => {
      const raw = header.subarray(start, start + length);
      const end = raw.indexOf(0);
      return raw.subarray(0, end === -1 ? length : end).toString('utf8').trim();
    };
    const name = readString(0, 100);
    // ustar prefix (bytes 345..500) holds the leading part of long paths.
    const prefix = header.subarray(257, 262).toString('ascii') === 'ustar'
      ? readString(345, 155)
      : '';
    const fullName = prefix ? `${prefix}/${name}` : name;
    const sizeStr = header.subarray(124, 136).toString('ascii').replace(/\0/g, '').trim();
    const size = parseInt(sizeStr, 8) || 0;
    const typeFlag = header[156];
    const isFile = typeFlag === 0x30 || typeFlag === 0x00;
    current = {
      name: fullName,
      size,
      remaining: Math.ceil(size / BLOCK) * BLOCK,
      dataRemaining: size,
      collect: isFile && size > 0 && predicate(fullName),
    };
    currentChunks = [];
    if (current.collect) {
      matchedBytes += size;
      if (matchedBytes > maxMatchedBytes) {
        throw new Error('فایل‌های داخل آرشیو بیش از حد بزرگ‌اند.');
      }
    }
  };

  const feed = (chunk: Buffer): void => {
    tarBytes += chunk.length;
    if (tarBytes > maxTarBytes) {
      throw new Error('محتوای فایل tar.gz پس از باز شدن بیش از حد مجاز است.');
    }
    if (finished) return;
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    for (;;) {
      if (!current) {
        if (pending.length < BLOCK) return;
        const header = pending.subarray(0, BLOCK);
        pending = pending.subarray(BLOCK);
        parseHeader(header);
        if (finished) {
          pending = Buffer.alloc(0);
          return;
        }
        continue;
      }
      if (current.remaining === 0) {
        // Zero-size entry: no data blocks follow the header.
        current = null;
        currentChunks = [];
        continue;
      }
      // Consume entry data incrementally: a huge skipped file must not be
      // buffered whole just to advance past it.
      const take = Math.min(pending.length, current.remaining);
      if (take === 0) return;
      if (current.collect && current.dataRemaining > 0) {
        const copyBytes = Math.min(take, current.dataRemaining);
        currentChunks.push(Buffer.from(pending.subarray(0, copyBytes)));
        current.dataRemaining -= copyBytes;
      }
      pending = pending.subarray(take);
      current.remaining -= take;
      if (current.remaining > 0) return;
      if (current.collect) {
        entries.push({ name: current.name, data: Buffer.concat(currentChunks) });
      }
      current = null;
      currentChunks = [];
    }
  };

  const gunzip = zlib.createGunzip();
  await new Promise<void>((resolve, reject) => {
    gunzip.on('data', (chunk: Buffer) => {
      try {
        feed(chunk);
      } catch (err) {
        gunzip.destroy();
        reject(err);
      }
    });
    gunzip.on('end', resolve);
    gunzip.on('error', reject);
    gunzip.end(gzipped);
  });

  return entries;
}
