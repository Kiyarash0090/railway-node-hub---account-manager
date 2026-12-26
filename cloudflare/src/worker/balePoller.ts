// Always-alive Bale poller (v17): a singleton Durable Object inside
// the same Worker keeps polling Bale getUpdates continuously while
// the CF Bale gate is ON — "someone always in the app". Webhook
// delivery proved unreliable (replies stalled minutes after the
// panel closed, v13-v16); direct polling is the Railway version's
// path and does not depend on Bale pushing to us.
//
// Free-plan math (Cloudflare docs, checked 2026-12-27):
//   DO requests      100,000/day (alarms + stub calls count)
//   DO duration      13,000 GB-s/day, billed 128MB while active
//   DO rows written  100,000/day (each setAlarm = 1)
//   SQLite-backed DOs only on Free; alarm wall limit 15min
//   external subrequests 50/invocation (D1/internal: 1,000)
// This poller: alarm segment every 56s (~1,543/day) + minute-cron
// watchdog ensure (~1,440/day) + rare status reads ≈ 3k DO
// requests/day. Continuously active ≈ 86,400s × 0.128GB ≈
// 11,059 GB-s/day — under the 13,000 cap with ~15% margin (less if
// the object is evicted between segments). Storage writes ≈
// 2/segment + alarms ≈ 4.6k rows/day. Per segment: 23 staggered
// getUpdates polls (external), leaving 27 of the 50 external
// subrequests for replies/handler calls.
//
// Bale getUpdates holds ~5.1s even with timeout=0 (measured on the
// user's forwarder), so polls are staggered: a new poll starts
// every 2.5s, ~3 in flight, one returns every ~2.5s carrying any
// update that arrived meanwhile. Worst-case pickup ≈2.5s + reply
// send. Overlapping polls may return the same update; the D1
// seen-row dedup (claimBaleUpdate) makes that harmless, and
// processing is serialized through a promise chain.

import {
  getBotConfig, getSetting, setSettingStmt,
  type BotConfig, type ConfigEnv,
} from './config.ts';
import { botApi, botErrorFa, type FetchFn } from './botapi.ts';
import {
  handleBaleWebhookUpdate, recordBaleWebhookConflict, type BotDeps,
} from './bot.ts';

export interface BalePollerStatus {
  alive: boolean;
  mode: 'poller';
  lastPollAt: number | null;
  lastUpdateAt: number | null;
  lastError: string;
  conflictAt: number | null;
  conflictCount: number;
  offset: number;
  segmentAt: number | null;
}

interface PollerState {
  offset: number;
  webhookClearedFor: number; // cfBaleEnabledAt the webhook was deleted for
  conflictAt: number;
  conflictCount: number;
  lastPollAt: number;
  lastUpdateAt: number;
  lastError: string;
}

const STATE_KEY = 'bale-poller-state';
export const POLLER_STATUS_SETTING = 'bale_poller_status';
export const SEGMENT_MS = 56_000;
export const STAGGER_MS = 2_500;
export const MAX_POLLS_PER_SEGMENT = 23;

const sleepReal = (ms: number) =>
  new Promise<void>((r) => setTimeout(r, ms));

export interface PollerCoreOpts {
  fetchFn?: FetchFn;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  segmentMs?: number;
  staggerMs?: number;
  maxPolls?: number;
}

/** Poller state machine; the DO class in index.ts is a thin shell
 *  around one core instance per object. Injectable clock/sleep/fetch
 *  keep it stub-testable without a real Durable Object. */
export class BalePollerCore {
  private env: ConfigEnv;
  private storage: DurableObjectStorage;
  private depsFor: () => BotDeps;
  private opts: Required<Omit<PollerCoreOpts, 'fetchFn'>> & PollerCoreOpts;
  private state: PollerState | null = null;
  private segmentActive = false;
  private stopRequested = false;
  private chain: Promise<void> = Promise.resolve();
  private segmentAt: number | null = null;
  private alive = false;

  constructor(
    env: ConfigEnv,
    storage: DurableObjectStorage,
    depsFor: () => BotDeps,
    opts: PollerCoreOpts = {},
  ) {
    this.env = env;
    this.storage = storage;
    this.depsFor = depsFor;
    this.opts = {
      nowFn: opts.nowFn ?? Date.now,
      sleepFn: opts.sleepFn ?? sleepReal,
      segmentMs: opts.segmentMs ?? SEGMENT_MS,
      staggerMs: opts.staggerMs ?? STAGGER_MS,
      maxPolls: opts.maxPolls ?? MAX_POLLS_PER_SEGMENT,
      fetchFn: opts.fetchFn,
    };
  }

  private async loadState(): Promise<PollerState> {
    if (!this.state) {
      const saved = await this.storage.get<PollerState>(STATE_KEY)
        .catch(() => undefined);
      this.state = {
        offset: 0, webhookClearedFor: 0, conflictAt: 0, conflictCount: 0,
        lastPollAt: 0, lastUpdateAt: 0, lastError: '', ...(saved || {}),
      };
    }
    return this.state;
  }

  private async persist(): Promise<void> {
    if (this.state) {
      await this.storage.put(STATE_KEY, this.state).catch(() => undefined);
    }
  }

  status(): BalePollerStatus {
    const s = this.state;
    return {
      alive: this.alive,
      mode: 'poller',
      lastPollAt: s?.lastPollAt || null,
      lastUpdateAt: s?.lastUpdateAt || null,
      lastError: s?.lastError || '',
      conflictAt: s?.conflictAt || null,
      conflictCount: s?.conflictCount || 0,
      offset: s?.offset || 0,
      segmentAt: this.segmentAt,
    };
  }

  /** Mirror status into D1 so Settings can show it even if the DO
   *  read fails; one settings row, rewritten per segment/update. */
  private async mirror(): Promise<void> {
    await setSettingStmt(this.env, POLLER_STATUS_SETTING,
      JSON.stringify(this.status())).run().catch(() => undefined);
  }

  /** Watchdog entry (cron minute + enable): if the gate is on and no
   *  segment/alarm chain is running, kick one off immediately. */
  async ensure(): Promise<BalePollerStatus> {
    await this.loadState();
    const cfg = await getBotConfig(this.env).catch(() => null);
    if (!cfg?.cfBaleEnabled || !cfg.baleBotToken) {
      if (this.alive) await this.stop();
      return this.status();
    }
    this.stopRequested = false;
    if (!this.segmentActive) {
      const alarm = await this.storage.getAlarm().catch(() => null);
      if (!alarm || alarm > this.opts.nowFn() + this.opts.segmentMs + 15_000) {
        await this.storage.setAlarm(this.opts.nowFn() + 100)
          .catch(() => undefined);
      }
    }
    return this.status();
  }

  /** Gate off / token change / restore: stop polling, clear alarm.
   *  An in-flight segment notices stopRequested and winds down. */
  async stop(): Promise<BalePollerStatus> {
    this.stopRequested = true;
    this.alive = false;
    await this.loadState();
    await this.storage.deleteAlarm().catch(() => undefined);
    await this.persist();
    await this.mirror();
    return this.status();
  }

  /** Alarm entry: run one polling segment, chain the next alarm. */
  async alarm(): Promise<void> {
    if (this.segmentActive) return; // chain already scheduled by it
    this.segmentActive = true;
    try {
      await this.segment();
    } catch (e) {
      console.error('bale poller segment failed',
        e instanceof Error ? e.message : String(e));
      // Keep the chain alive even after an unexpected failure.
      if (!this.stopRequested) {
        await this.storage.setAlarm(this.opts.nowFn() + 30_000)
          .catch(() => undefined);
      }
    } finally {
      this.segmentActive = false;
    }
  }

  private async segment(): Promise<void> {
    const { nowFn, sleepFn, segmentMs, staggerMs, maxPolls } = this.opts;
    const state = await this.loadState();
    const cfg = await getBotConfig(this.env).catch(() => null);
    if (!cfg?.cfBaleEnabled || !cfg.baleBotToken || this.stopRequested) {
      this.alive = false;
      await this.storage.deleteAlarm().catch(() => undefined);
      await this.persist();
      await this.mirror();
      return;
    }
    this.alive = true;
    this.segmentAt = nowFn();
    // Chain first: eviction/deploy mid-segment still resumes polling.
    await this.storage.setAlarm(this.segmentAt + segmentMs)
      .catch(() => undefined);

    if (!state.offset && cfg.cfBaleOffset) {
      state.offset = cfg.cfBaleOffset + 1;
    }
    // Polling and webhook are mutually exclusive: delete the webhook
    // once per activation (not per segment — no churn, no fighting).
    if (state.webhookClearedFor !== cfg.cfBaleEnabledAt) {
      await botApi('bale', cfg.baleBotToken, 'deleteWebhook', {},
        { fetchFn: this.opts.fetchFn }).catch(() => undefined);
      state.webhookClearedFor = cfg.cfBaleEnabledAt;
      await this.persist();
    }

    const deadline = this.segmentAt + segmentMs;
    const inFlight = new Set<Promise<void>>();
    let started = 0;
    let conflict = false;
    let fatalBackoffMs = 0;

    const poll = async (): Promise<void> => {
      const offsetAtStart = state.offset;
      let updates: any[] = [];
      try {
        updates = await this.getUpdates(cfg, offsetAtStart);
      } catch (e) {
        const code = (e as { code?: number })?.code || 0;
        const msg = e instanceof Error ? e.message : String(e);
        if (code === 409 || /conflict|webhook/i.test(msg)) {
          // Another instance polls/owns this token (Railway version?).
          // Record visibly, stop this segment, retry next segment —
          // brief backoff, never aggressive fighting.
          if (!conflict) {
            conflict = true;
            state.conflictAt = nowFn();
            state.conflictCount += 1;
            state.lastError = 'تداخل: نمونه دیگری با همین توکن در حال گرفتن آپدیت است';
            await recordBaleWebhookConflict(this.env).catch(() => undefined);
            console.log('bale poller conflict', JSON.stringify({
              count: state.conflictCount,
            }));
          }
        } else if (code === 401 || code === 429) {
          fatalBackoffMs = 5 * 60_000;
          state.lastError = botErrorFa(e, 'bale');
        } else {
          state.lastError = botErrorFa(e, 'bale');
        }
        return;
      }
      state.lastPollAt = nowFn();
      state.lastError = '';
      if (!Array.isArray(updates) || !updates.length) return;
      const list = [...updates]
        .sort((a, b) => (Number(a?.update_id) || 0) - (Number(b?.update_id) || 0));
      // Serialize processing: session state must not race itself.
      this.chain = this.chain.then(async () => {
        for (const u of list) {
          const id = Number(u?.update_id) || 0;
          if (id && id < state.offset) continue; // already confirmed
          const processed = await handleBaleWebhookUpdate(
            this.env, cfg, u, this.depsFor()).catch(() => false);
          if (id >= state.offset) state.offset = id + 1;
          if (processed) state.lastUpdateAt = nowFn();
        }
        await this.persist();
        await this.mirror();
      }).catch(() => undefined);
      await this.chain;
    };

    while (!conflict && !fatalBackoffMs && !this.stopRequested
        && started < maxPolls && nowFn() < deadline) {
      const p = poll().finally(() => inFlight.delete(p));
      inFlight.add(p);
      started++;
      const wait = Math.min(staggerMs, deadline - nowFn());
      if (wait <= 0) break;
      // Wake early if a poll settles (e.g. fast conflict/error) so
      // the loop can stop instead of starting more polls blindly.
      await Promise.race([sleepFn(wait), ...inFlight]);
    }
    await Promise.allSettled([...inFlight]);
    await this.chain;

    if (fatalBackoffMs && !this.stopRequested) {
      await this.storage.setAlarm(nowFn() + fatalBackoffMs)
        .catch(() => undefined);
    }
    console.log('bale poller segment', JSON.stringify({
      polls: started, offset: state.offset,
      conflict, lastPollAt: state.lastPollAt,
    }));
    await this.persist();
    await this.mirror();
  }

  /** Raw getUpdates, no transport retry: the stagger itself is the
   *  retry, and retries would burn the external subrequest budget. */
  private async getUpdates(cfg: BotConfig, offset: number): Promise<any[]> {
    const fetchFn = this.opts.fetchFn ?? fetch;
    const res = await fetchFn(
      `https://tapi.bale.ai/bot${cfg.baleBotToken}/getUpdates`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(offset ? { offset } : {}), limit: 20, timeout: 0,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    const body: any = await res.json().catch(() => null);
    if (!body?.ok) {
      throw Object.assign(
        new Error(body?.description || `Bot API error (${res.status})`),
        { code: body?.error_code || res.status });
    }
    return Array.isArray(body.result) ? body.result : [];
  }
}

/** Status as mirrored in D1 (fallback when the DO read fails). */
export async function getMirroredPollerStatus(
  env: ConfigEnv,
): Promise<BalePollerStatus | null> {
  const raw = await getSetting(env, POLLER_STATUS_SETTING).catch(() => null);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return {
      alive: Boolean(s.alive), mode: 'poller',
      lastPollAt: s.lastPollAt || null,
      lastUpdateAt: s.lastUpdateAt || null,
      lastError: String(s.lastError || ''),
      conflictAt: s.conflictAt || null,
      conflictCount: Number(s.conflictCount) || 0,
      offset: Number(s.offset) || 0,
      segmentAt: s.segmentAt || null,
    };
  } catch { return null; }
}
