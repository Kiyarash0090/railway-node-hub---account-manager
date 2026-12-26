/** Staggered account-sync scheduler + per-account sync gate (Phase 3).
 *
 *  Before: the 'all' view synced every account in one burst every 20s
 *  (5 concurrent, the rest queued behind them), so Railway saw a spike of
 *  ~25 sync fan-outs at once, then 20s of silence. Now account starts are
 *  spread evenly across the same 20s window — each account still syncs
 *  every ~20s, at most `concurrency` at a time, but starts are paced
 *  window/N apart. Manual refresh stays an immediate full sweep. */

export interface StaggerOptions {
  /** Per-account cadence in continuous mode (20s — unchanged). */
  windowMs: number;
  /** Max scheduler-started syncs in flight at once (5 — unchanged cap). */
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

export class StaggerScheduler {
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
  /** Pacing: next scheduler start may not happen before this time. */
  private nextAllowedStart = 0;

  constructor(opts: StaggerOptions) {
    this.windowMs = opts.windowMs;
    this.concurrency = Math.max(1, opts.concurrency);
    this.runFn = opts.run;
    this.nowFn = opts.now ?? (() => Date.now());
    this.setTimeoutFn =
      opts.setTimeoutFn ?? ((cb, ms) => window.setTimeout(cb, ms));
    this.clearTimeoutFn =
      opts.clearTimeoutFn ?? ((h) => window.clearTimeout(h as number));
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

  private spacing(): number {
    return this.windowMs / Math.max(1, this.entries.size);
  }

  /** Reconcile the account list. The initial population is spread across
   *  the first window (account i due at i*spacing) instead of bursting;
   *  an account added later is due immediately; a removed account is
   *  dropped (an in-flight sync finishes but is never rescheduled);
   *  reordering changes nothing — dues are keyed by id, so no account is
   *  starved or double-synced by list churn. */
  setAccounts(ids: string[]): void {
    const now = this.nowFn();
    const initialPopulation = this.entries.size === 0 && ids.length > 1;
    const spacing = this.windowMs / Math.max(1, ids.length);
    const seen = new Set<string>();
    ids.forEach((id, i) => {
      seen.add(id);
      if (!this.entries.has(id)) {
        this.entries.set(id, {
          nextDue: initialPopulation ? now + i * spacing : now,
          lastStart: null,
          inFlight: false,
        });
        // A newly added account syncs immediately — pacing must not hold
        // it behind the previous start's slot (concurrency cap still
        // applies, and already-overdue accounts still go first).
        if (!initialPopulation) {
          this.nextAllowedStart = Math.min(this.nextAllowedStart, now);
        }
      }
    });
    for (const id of [...this.entries.keys()]) {
      if (!seen.has(id)) this.entries.delete(id);
    }
    this.pump();
  }

  /** Continuous mode = the 'all' view: every account every windowMs.
   *  Turning it on spreads dues across the next window (keeping an
   *  already-earlier due, which is fresher); turning it off cancels
   *  pending dues — the 5-minute sweepOnce covers other accounts while a
   *  single account is on screen. */
  setContinuous(on: boolean): void {
    if (this.continuous === on) return;
    this.continuous = on;
    const now = this.nowFn();
    if (on) {
      const spacing = this.spacing();
      let slot = 0;
      for (const entry of this.entries.values()) {
        if (entry.inFlight) {
          entry.nextDue = (entry.lastStart ?? now) + this.windowMs;
        } else {
          entry.nextDue = Math.min(entry.nextDue, now + slot * spacing);
        }
        slot += 1;
      }
    } else {
      // Cancel future dues only: an already-due entry is pending
      // immediate work (e.g. a just-added account queued behind the
      // concurrency cap) and must still run once.
      for (const entry of this.entries.values()) {
        if (entry.nextDue > now) entry.nextDue = Number.POSITIVE_INFINITY;
      }
    }
    this.pump();
  }

  /** One staggered pass over all accounts (the 5-minute sweep in
   *  single-account view): starts spread across one window instead of
   *  bursting. Accounts synced within `skipIfSyncedWithinMs` (the one on
   *  screen, refreshed every 20s) are skipped — they are already fresh. */
  sweepOnce(skipIfSyncedWithinMs = 15_000): void {
    const now = this.nowFn();
    const spacing = this.spacing();
    let slot = 0;
    for (const entry of this.entries.values()) {
      if (entry.inFlight) continue;
      if (entry.lastStart !== null && now - entry.lastStart < skipIfSyncedWithinMs) {
        continue;
      }
      entry.nextDue = Math.min(entry.nextDue, now + slot * spacing);
      slot += 1;
    }
    this.pump();
  }

  /** A manual full sweep just started these accounts outside the
   *  scheduler. In continuous mode, re-phase their next dues spread
   *  around start+window (instead of all clustering at start+window and
   *  re-bursting); otherwise just record the start for sweepOnce's
   *  freshness skip. */
  noteExternalStarts(ids: string[], at = this.nowFn()): void {
    const spacing = this.spacing();
    const spread = ((ids.length - 1) * spacing) / 2;
    ids.forEach((id, i) => {
      const entry = this.entries.get(id);
      if (!entry) return;
      entry.lastStart = at;
      if (this.continuous) {
        entry.nextDue = at + this.windowMs + i * spacing - spread;
      }
    });
    this.pump();
  }

  /** Tab hidden: stop starting new syncs (in-flight ones finish). */
  pause(): void {
    this.paused = true;
    this.clearTimer();
  }

  /** Tab visible again: overdue accounts are re-spread from now (first
   *  one immediately) instead of bursting; accounts not yet due keep
   *  their slot, so a brief hide costs no extra syncs. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    const now = this.nowFn();
    this.nextAllowedStart = Math.min(this.nextAllowedStart, now);
    const overdue = [...this.entries.values()]
      .filter((e) => !e.inFlight && e.nextDue <= now)
      .sort((a, b) => a.nextDue - b.nextDue);
    const spacing = this.spacing();
    overdue.forEach((entry, i) => {
      entry.nextDue = now + i * spacing;
    });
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
      if (now < this.nextAllowedStart) break;
      let bestId: string | null = null;
      let best: Entry | null = null;
      for (const [id, entry] of this.entries) {
        if (entry.inFlight || entry.nextDue > now) continue;
        if (!best || entry.nextDue < best.nextDue) {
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
    this.nextAllowedStart = now + this.spacing();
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
    // Wake at the next due time, or at the pacing gate if work is already
    // due but starts are being paced.
    const wakeAt = earliest <= now ? Math.max(now, this.nextAllowedStart) : earliest;
    if (wakeAt <= now && this.running >= this.concurrency) {
      // All slots busy; finish() will pump again. No timer needed.
      return;
    }
    this.timer = this.setTimeoutFn(() => {
      this.timer = null;
      this.pump();
    }, Math.max(0, wakeAt - now));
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
