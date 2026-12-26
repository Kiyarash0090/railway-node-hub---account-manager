/** Bounded-concurrency helpers shared by the server sync fan-out, the bot and
 *  the web client. One pool instance caps TOTAL in-flight work across every
 *  phase that shares it (sync: workspace projects + auditLogs + deployments +
 *  domains), instead of each sequential phase getting its own budget. */

export class BoundedPool {
  private active = 0;
  private readonly queue: Array<{ resolve: () => void; priority: number }> = [];

  constructor(private readonly limit: number) {}

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.queue.length;
  }

  /** `priority` (higher first, FIFO within a priority) lets the account
   *  the user is looking at jump ahead of queued background work instead
   *  of waiting its turn behind a full refresh cycle. */
  async run<T>(fn: () => Promise<T>, priority = 0): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => {
        const entry = { resolve, priority };
        const idx = this.queue.findIndex((q) => q.priority < priority);
        if (idx === -1) this.queue.push(entry);
        else this.queue.splice(idx, 0, entry);
      });
      // Slot ownership was handed to us by the finishing task; `active`
      // already counts us, so do not increment again.
    } else {
      this.active += 1;
    }
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) {
        // Hand the slot straight to the next waiter (active unchanged).
        next.resolve();
      } else {
        this.active -= 1;
      }
    }
  }
}

/** Runs `fn` over `items` with at most `limit` calls in flight, preserving
 *  input order in the results. Rejects with the first error after the pool
 *  drains the already-started work (callers that need per-item outcomes use
 *  mapWithLimitSettled). */
export async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const pool = new BoundedPool(Math.max(1, limit));
  return Promise.all(items.map((item, i) => pool.run(() => fn(item, i))));
}

export type SettledResult<R> =
  | { status: 'fulfilled'; value: R }
  | { status: 'rejected'; reason: unknown };

/** Like mapWithLimit but never rejects: every item is attempted and each
 *  outcome is reported in input order, so batch callers (variable upserts)
 *  can name exactly which entries failed. */
export async function mapWithLimitSettled<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<SettledResult<R>[]> {
  return mapWithLimit(items, limit, async (item, i) => {
    try {
      return { status: 'fulfilled', value: await fn(item, i) } as SettledResult<R>;
    } catch (reason) {
      return { status: 'rejected', reason } as SettledResult<R>;
    }
  });
}
