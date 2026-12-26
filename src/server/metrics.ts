/** Tiny env-gated counters (HUB_METRICS=1). Off by default: every entry point
 *  is a single boolean check when disabled, so overhead is ~zero. When on, one
 *  summary line is logged per minute and counters reset:
 *    [metrics] upstream/min={railway:812,telegram:3} syncMs avg=4200 n=25
 *              stateWrites/min=4 statePut/min=2 statePutBytes/min=1832041
 *  "upstream" counts outbound fetch attempts (incl. retries) by host class;
 *  statePut counts PUT /api/state requests and their request-body bytes. */

export const metricsEnabled = process.env.HUB_METRICS === '1';

const upstream = new Map<string, number>();
let syncTotalMs = 0;
let syncCount = 0;
let stateWrites = 0;
let statePuts = 0;
let statePutBytes = 0;

export function countUpstream(hostClass: string): void {
  if (!metricsEnabled) return;
  upstream.set(hostClass, (upstream.get(hostClass) || 0) + 1);
}

export function recordSyncDuration(ms: number): void {
  if (!metricsEnabled) return;
  syncTotalMs += ms;
  syncCount += 1;
}

export function countStateWrite(): void {
  if (!metricsEnabled) return;
  stateWrites += 1;
}

export function countStatePut(bytes: number): void {
  if (!metricsEnabled) return;
  statePuts += 1;
  statePutBytes += bytes;
}

if (metricsEnabled) {
  const timer = setInterval(() => {
    const up = [...upstream.entries()].map(([k, v]) => `${k}:${v}`).join(',');
    const syncAvg = syncCount ? Math.round(syncTotalMs / syncCount) : 0;
    console.log(
      `[metrics] upstream/min={${up}} syncMs avg=${syncAvg} n=${syncCount} ` +
        `stateWrites/min=${stateWrites} statePut/min=${statePuts} statePutBytes/min=${statePutBytes}`
    );
    upstream.clear();
    syncTotalMs = 0;
    syncCount = 0;
    stateWrites = 0;
    statePuts = 0;
    statePutBytes = 0;
  }, 60_000);
  // Never keep the process alive just for metrics.
  timer.unref?.();
}
