/** Parallel account-sync scheduler + per-account sync gate.
 *
 *  Every account refreshes once per `windowMs` (20s) cycle, but starts are
 *  NOT paced one-by-one across the window any more: a cycle runs in
 *  parallel batches of `concurrency` accounts, the account the user is
 *  currently on first, so a full refresh finishes in a few seconds
 *  instead of trickling in over the whole window. Total upstream call
 *  volume per minute is unchanged (same accounts, same cadence) — only
 *  the burst shape changes, and the server caps total in-flight Railway
 *  calls across all accounts (see GLOBAL_SYNC_POOL_LIMIT in server.ts),
 *  so parallelism cannot turn into a thundering herd. */

export interface ParallelSyncOptions {
  /** Per-account cadence in continuous mode (20s — unchanged). */
  windowMs: number;
  /** Max scheduler-started account syncs in flight at once. */
  concurrency: number;
  run: (accountId: string) => Promise<void>;
  now?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

interface Entry {
  nextDue: number;
  lastStart: number | null;
  inFlight: boolean;
}

export class ParallelSyncScheduler {
  private readonly windowMs: number;
  private readonly concurrency: number;
  private readonly runFn: (accountId: string) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;

  private entries = new Map<string, Entry>();
  private continuous = false;
  private paused = false;
  private disposed = false;
  private timer: unknown = null;
  private running = 0;
  /** The account on screen: starts first in every cycle and refreshes
   *  immediately when it becomes the active one. */
  private priorityId: string | null = null;

  constructor(opts: ParallelSyncOptions) {
    this.windowMs = opts.windowMs;
    this.concurrency = Math.max(1, opts.concurrency);
    this.runFn = opts.run;
    this.nowFn = opts.now ?? (() => Date.now());
    this.setTimeoutFn =
      opts.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimeoutFn =
      opts.clearTimeoutFn ?? ((h) => globalThis.clearTimeout(h as number));
  }

  get size(): number {
    return this.entries.size;
  }

  get inFlightCount(): number {
    return this.running;
  }

  nextDueOf(accountId: string): number | null {
    return this.entries.get(accountId)?.nextDue ?? null;
  }

  /** Reconcile the account list. New accounts are due immediately (the
   *  concurrency cap batches them, priority account first); a removed
   *  account is dropped (an in-flight sync finishes but is never
   *  rescheduled). */
  setAccounts(ids: string[]): void {
    const now = this.nowFn();
    const seen = new Set<string>();
    for (const id of ids) {
      seen.add(id);
      if (!this.entries.has(id)) {
        this.entries.set(id, { nextDue: now, lastStart: null, inFlight: false });
      }
    }
    for (const id of [...this.entries.keys()]) {
      if (!seen.has(id)) this.entries.delete(id);
    }
    this.pump();
  }

  /** Mark the account the user is on. It goes first in every cycle, and
   *  switching to an account refreshes it right away (unless it synced
   *  in the last few seconds) instead of waiting for its cycle slot. */
  setPriority(accountId: string | null): void {
    this.priorityId = accountId;
    if (!accountId || !this.continuous) return;
    const entry = this.entries.get(accountId);
    if (!entry || entry.inFlight) return;
    const now = this.nowFn();
    if (entry.lastStart !== null && now - entry.lastStart < 5_000) return;
    entry.nextDue = Math.min(entry.nextDue, now);
    this.pump();
  }

  /** Continuous mode: every account every windowMs, in parallel batches.
   *  Turning it on makes everything due now (first cycle starts at once,
   *  priority account first); turning it off cancels pending dues. */
  setContinuous(on: boolean): void {
    if (this.continuous === on) return;
    this.continuous = on;
    const now = this.nowFn();
    for (const entry of this.entries.values()) {
      if (entry.inFlight) continue;
      if (on) entry.nextDue = Math.min(entry.nextDue, now);
      else if (entry.nextDue > now) entry.nextDue = Number.POSITIVE_INFINITY;
    }
    this.pump();
  }

  /** One parallel pass over all accounts. Accounts synced within
   *  `skipIfSyncedWithinMs` (the one on screen) are skipped — already
   *  fresh. */
  sweepOnce(skipIfSyncedWithinMs = 15_000): void {
    const now = this.nowFn();
    for (const entry of this.entries.values()) {
      if (entry.inFlight) continue;
      if (entry.lastStart !== null && now - entry.lastStart < skipIfSyncedWithinMs) {
        continue;
      }
      entry.nextDue = Math.min(entry.nextDue, now);
    }
    this.pump();
  }

  /** A manual full sweep just started these accounts outside the
   *  scheduler: record the start and phase the next automatic cycle one
   *  window later, so manual + automatic do not double-sync. */
  noteExternalStarts(ids: string[], at = this.nowFn()): void {
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      entry.lastStart = at;
      if (this.continuous) entry.nextDue = at + this.windowMs;
    }
    this.pump();
  }

  /** Tab hidden: stop starting new syncs (in-flight ones finish). */
  pause(): void {
    this.paused = true;
    this.clearTimer();
  }

  /** Tab visible again: everything overdue refreshes now, in parallel
   *  batches, priority account first. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.pump();
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
  }

  private pump(): void {
    if (this.disposed || this.paused) return;
    const now = this.nowFn();
    while (this.running < this.concurrency) {
      let bestId: string | null = null;
      let best: Entry | null = null;
      for (const [id, entry] of this.entries) {
        if (entry.inFlight || entry.nextDue > now) continue;
        if (!best || bestId === null) {
          best = entry;
          bestId = id;
          continue;
        }
        // Priority account first, then most overdue.
        const idIsPriority = id === this.priorityId;
        const bestIsPriority = bestId === this.priorityId;
        if (idIsPriority !== bestIsPriority) {
          if (idIsPriority) {
            best = entry;
            bestId = id;
          }
        } else if (entry.nextDue < best.nextDue) {
          best = entry;
          bestId = id;
        }
      }
      if (!best || bestId === null) break;
      this.start(bestId, best, now);
    }
    this.armTimer(now);
  }

  private start(id: string, entry: Entry, now: number): void {
    entry.inFlight = true;
    entry.lastStart = now;
    entry.nextDue = this.continuous
      ? now + this.windowMs
      : Number.POSITIVE_INFINITY;
    this.running += 1;
    let result: Promise<void>;
    try {
      result = this.runFn(id);
    } catch {
      result = Promise.resolve();
    }
    result.then(
      () => this.finish(id, entry),
      () => this.finish(id, entry)
    );
  }

  private finish(id: string, entry: Entry): void {
    this.running -= 1;
    // Entry may have been removed/replaced while in flight; only the
    // current entry gets its inFlight flag cleared.
    if (this.entries.get(id) === entry) entry.inFlight = false;
    this.pump();
  }

  private armTimer(now: number): void {
    this.clearTimer();
    if (this.disposed || this.paused) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const entry of this.entries.values()) {
      if (!entry.inFlight && entry.nextDue < earliest) earliest = entry.nextDue;
    }
    if (!Number.isFinite(earliest)) return;
    if (earliest <= now && this.running >= this.concurrency) {
      // All slots busy; finish() will pump again. No timer needed.
      return;
    }
    this.timer = this.setTimeoutFn(() => {
      this.timer = null;
      this.pump();
    }, Math.max(0, earliest - now));
  }
}

/** Per-account in-flight dedupe for client syncs. The scheduler, the
 *  single-account loop and manual refreshes all funnel through here, so
 *  the same account never gets two concurrent sync POSTs from this tab
 *  (the server single-flight dedupes upstream too, but the client should
 *  not issue the duplicate nor apply results out of order).
 *
 *  - Default: a call while a sync is in flight shares that sync.
 *  - trailing: for post-action syncs (after a deploy/delete) where the
 *    in-flight sync may have started before the action — queue exactly
 *    one more run after it, coalescing repeated trailing calls.
 *
 *  Results apply last-started-wins via shouldApply/markApplied sequence
 *  numbers (per-account runs are serialized by the gate, so this is a
 *  guard against any future parallel apply path). */
export class SyncGate {
  private inFlight = new Map<
    string,
    { seq: number; promise: Promise<void>; trailingPromise: Promise<void> | null }
  >();
  private lastAppliedSeq = new Map<string, number>();
  private seqCounter = 0;

  isInFlight(accountId: string): boolean {
    return this.inFlight.has(accountId);
  }

  run(
    accountId: string,
    task: (seq: number) => Promise<void>,
    opts: { trailing?: boolean } = {}
  ): Promise<void> {
    const current = this.inFlight.get(accountId);
    if (current) {
      if (!opts.trailing) return current.promise;
      if (current.trailingPromise) return current.trailingPromise;
      current.trailingPromise = current.promise.then(() =>
        this.run(accountId, task, opts)
      );
      return current.trailingPromise;
    }

    const seq = ++this.seqCounter;
    let resolvePromise!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolvePromise = resolve;
    });
    const entry = { seq, promise, trailingPromise: null as Promise<void> | null };
    this.inFlight.set(accountId, entry);
    void (async () => {
      try {
        await task(seq);
      } catch {
        // Sync tasks handle their own errors (log + keep old data); the
        // gate never rejects so fire-and-forget callers stay safe.
      } finally {
        if (this.inFlight.get(accountId) === entry) {
          this.inFlight.delete(accountId);
        }
        resolvePromise();
      }
    })();
    return promise;
  }

  shouldApply(accountId: string, seq: number): boolean {
    return seq > (this.lastAppliedSeq.get(accountId) ?? 0);
  }

  markApplied(accountId: string, seq: number): void {
    if (seq > (this.lastAppliedSeq.get(accountId) ?? 0)) {
      this.lastAppliedSeq.set(accountId, seq);
    }
  }

  /** Drop bookkeeping for a removed account (keeps the maps bounded by
   *  the account list). An in-flight sync still finishes; its apply is
   *  dropped by the caller's account-exists check. */
  forget(accountId: string): void {
    this.lastAppliedSeq.delete(accountId);
  }
}
