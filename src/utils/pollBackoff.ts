/** Polling backoff for deployment waits: 3s → 8s → 15s (cap).
 *  Fast first checks catch quick builds sooner than a flat 8s loop did,
 *  while the 15s cap roughly halves the request count of a long build. */
export const POLL_BACKOFF_MS = [3_000, 8_000, 15_000] as const;

/** Delay before poll attempt `attempt + 1` (attempt is 0-based: the delay
 *  after the first poll is pollDelayMs(0) = 3s). */
export function pollDelayMs(attempt: number): number {
  return POLL_BACKOFF_MS[Math.min(Math.max(0, attempt), POLL_BACKOFF_MS.length - 1)];
}
