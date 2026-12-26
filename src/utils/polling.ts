/** Visibility-gated polling + save-debounce timing (Phase 3).
 *
 *  Loops that used to run in a hidden tab (state-version poll, live-deploy
 *  poll, fake log ticker) now pause while hidden and catch up the moment
 *  the tab becomes visible again, so returning to the tab never shows data
 *  staler than the always-on loops did. */

export interface VisibilityDeps {
  isVisible: () => boolean;
  /** Subscribe to visibility changes; returns an unsubscribe function. */
  subscribe: (cb: () => void) => () => void;
  setIntervalFn: (cb: () => void, ms: number) => unknown;
  clearIntervalFn: (handle: unknown) => void;
  now: () => number;
}

function defaultDeps(): VisibilityDeps {
  return {
    isVisible: () => document.visibilityState === 'visible',
    subscribe: (cb) => {
      document.addEventListener('visibilitychange', cb);
      return () => document.removeEventListener('visibilitychange', cb);
    },
    setIntervalFn: (cb, ms) => window.setInterval(cb, ms),
    clearIntervalFn: (handle) => window.clearInterval(handle as number),
    now: () => Date.now(),
  };
}

export interface VisibilityPollOptions {
  /** 'always': run once immediately on becoming visible (the three loops
   *  that used to run hidden). 'ifMissed': run on visible only when a full
   *  interval elapsed since the last run — for loops that were already
   *  gated, where an unconditional catch-up would fire an expensive sweep
   *  on every tab flap even though nothing is overdue. */
  catchUp?: 'always' | 'ifMissed';
  deps?: Partial<VisibilityDeps>;
}

/** Start a poll that only ticks while visible. The first tick is NOT run
 *  immediately (callers that need one keep their explicit initial call);
 *  cadence restarts from a catch-up run so it is not followed a second
 *  later by a phase-aligned interval tick. Overlapping async ticks are
 *  skipped, never stacked. Returns a stop function. */
export function startVisibilityGatedPoll(
  tick: () => void | Promise<void>,
  intervalMs: number,
  opts: VisibilityPollOptions = {}
): () => void {
  const deps: VisibilityDeps = { ...defaultDeps(), ...opts.deps };
  const catchUp = opts.catchUp ?? 'always';
  let stopped = false;
  let inFlight = false;
  let lastRunAt = deps.now();
  let timer: unknown = null;

  const run = () => {
    if (stopped || inFlight || !deps.isVisible()) return;
    lastRunAt = deps.now();
    let result: void | Promise<void>;
    try {
      result = tick();
    } catch {
      return;
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      inFlight = true;
      (result as Promise<void>).then(
        () => { inFlight = false; },
        () => { inFlight = false; }
      );
    }
  };

  const armInterval = () => {
    if (timer !== null) deps.clearIntervalFn(timer);
    timer = deps.setIntervalFn(() => {
      if (deps.isVisible()) run();
    }, intervalMs);
  };
  armInterval();

  const unsubscribe = deps.subscribe(() => {
    if (stopped || !deps.isVisible()) return;
    const overdue = deps.now() - lastRunAt >= intervalMs;
    if (catchUp === 'always' || overdue) {
      run();
      // Resume cadence from the catch-up, not from the old phase.
      armInterval();
    }
  });

  return () => {
    stopped = true;
    if (timer !== null) deps.clearIntervalFn(timer);
    timer = null;
    unsubscribe();
  };
}

/** Delay for the debounced state save. Staggered sync dirties state
 *  every ~800ms (25 accounts / 20s) — wider than the 600ms user-edit
 *  debounce, so a plain debounce would fire a full PUT between accounts.
 *  Sync-origin changes therefore pass debounceMs = maxWaitMs: they save
 *  once per maxWait window however they are spaced, while a user edit
 *  (debounceMs 600) still saves promptly and carries pending sync data
 *  with it. The max-wait cap bounds continuous change to one PUT per
 *  window in all cases. */
export function saveDelayMs(
  firstDirtyAt: number,
  now: number,
  debounceMs = 600,
  maxWaitMs = 20_000
): number {
  return Math.max(0, Math.min(debounceMs, firstDirtyAt + maxWaitMs - now));
}
