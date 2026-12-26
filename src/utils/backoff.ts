/** Exponential failure backoff tracker (Phase 3, bot monitor).
 *
 *  An account whose sync keeps failing (bad token, Railway unreachable)
 *  used to be retried on every monitor tick forever. Now consecutive
 *  failures back off 5m → 10m → 20m → 40m → 60m (cap); a success — or a
 *  manual sync, which always runs immediately — resets the schedule.
 *  Trade-off, flagged: if a token is fixed outside the hub, automatic
 *  recovery detection can lag up to the 60m cap; any manual sync (web or
 *  bot) detects it instantly and resets the backoff. */

export class FailureBackoff {
  private entries = new Map<string, { failures: number; nextRetryAt: number }>();

  constructor(
    private readonly baseMs = 5 * 60_000,
    private readonly capMs = 60 * 60_000
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /** Delay after the n-th consecutive failure (n is 1-based). */
  delayForFailure(failures: number): number {
    return Math.min(this.capMs, this.baseMs * 2 ** Math.max(0, failures - 1));
  }

  recordFailure(id: string, now = Date.now()): number {
    const failures = (this.entries.get(id)?.failures ?? 0) + 1;
    const delay = this.delayForFailure(failures);
    this.entries.set(id, { failures, nextRetryAt: now + delay });
    return delay;
  }

  recordSuccess(id: string): void {
    this.entries.delete(id);
  }

  /** Manual sync resets the schedule regardless of its outcome: the user
   *  just forced a check, so the monitor may retry on its normal cadence
   *  (and re-enter backoff from the base if it still fails). */
  reset(id: string): void {
    this.entries.delete(id);
  }

  canRetry(id: string, now = Date.now()): boolean {
    const entry = this.entries.get(id);
    return !entry || now >= entry.nextRetryAt;
  }

  nextRetryAt(id: string): number | null {
    return this.entries.get(id)?.nextRetryAt ?? null;
  }

  failures(id: string): number {
    return this.entries.get(id)?.failures ?? 0;
  }

  /** Drop entries for accounts that no longer exist (bounded map). */
  prune(validIds: ReadonlySet<string>): void {
    for (const id of [...this.entries.keys()]) {
      if (!validIds.has(id)) this.entries.delete(id);
    }
  }
}
