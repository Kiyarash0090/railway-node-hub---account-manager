// Sync persistence: lease, snapshot -> D1, error backoff, cron rotation.
//
// Subrequest math (free plan: 50/execution, D1 included):
//   one account sync = lease UPDATE (1) + account/cache SELECT (1 batch)
//     + ≤3 Railway calls + write batch (1)  ≈ 6 subrequests
//   cron/manual batch = 5 accounts ≈ 30 + 1 selection query, safely < 50
//   even with one retry per account. 39 accounts / 5 per minute ≈ 8-minute
//   full cycle, inside the accepted ~5-10 minute inactive freshness.

import { decryptText } from './crypto.ts';
import {
  fetchSnapshot, RailwayError, backoffMs, type Snapshot,
} from './railway.ts';

export interface SyncEnv {
  DB: D1Database;
  TOKEN_ENCRYPTION_KEY?: string;
}

export const SYNC_BATCH_SIZE = 5;
/** Accounts synced more recently than this are skipped by cron rotation. */
export const CRON_MIN_AGE_MS = 2 * 60 * 1000;
const LEASE_MS = 90 * 1000;

export interface SyncAccountRow {
  id: string;
  name: string;
  email: string;
  token_enc: string;
  credit_limit: number;
  credit_used: number;
  hourly_burn_rate: number;
  last_sync_at: string | null;
  sync_fail_count: number;
}

export interface SyncResult {
  id: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
  upstreamCalls: number;
  lastSyncAt?: string | null;
}

const nowIso = () => new Date().toISOString();

interface CachePayload {
  projects?: any[];
  deletedIds?: string[];
  auditAt?: number;
  customerId?: string;
  workspaceName?: string;
  basePlan?: string;
}

async function readCache(env: SyncEnv, accountId: string): Promise<CachePayload> {
  const row = await env.DB.prepare('SELECT payload FROM sync_cache WHERE account_id = ?')
    .bind(accountId).first<{ payload: string }>();
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.payload);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

/** Honest hourly burn from the real credit delta since the last sync
 *  (same derivation as the Railway version, wider minimum window because
 *  cron syncs are minutes apart, not seconds). */
export function computeBurnRate(args: {
  prevCreditUsed: number;
  prevBurnRate: number;
  lastSyncAt: string | null;
  creditUsed: number;
  nowMs: number;
}): number {
  const { prevCreditUsed, prevBurnRate, lastSyncAt, creditUsed, nowMs } = args;
  if (!lastSyncAt) return prevBurnRate;
  const elapsedMs = nowMs - new Date(lastSyncAt).getTime();
  if (!Number.isFinite(elapsedMs) || elapsedMs < 60_000) return prevBurnRate;
  const delta = creditUsed - prevCreditUsed;
  if (delta <= 0) return 0;
  return Number((delta / (elapsedMs / 3_600_000)).toFixed(4));
}

function snapshotWriteStmts(
  env: SyncEnv,
  account: SyncAccountRow,
  snap: Snapshot,
  ts: string,
  nowMs: number,
): D1PreparedStatement[] {
  const f = snap.fields;
  const burn = computeBurnRate({
    prevCreditUsed: account.credit_used,
    prevBurnRate: account.hourly_burn_rate,
    lastSyncAt: account.last_sync_at,
    creditUsed: f.creditUsed,
    nowMs,
  });
  const payload: CachePayload = {
    projects: snap.projects,
    deletedIds: snap.deletedIds,
    auditAt: snap.auditAt,
    customerId: f.customerId,
    workspaceName: f.workspaceName,
    basePlan: f.basePlan,
  };
  return [
    env.DB.prepare(
      `UPDATE accounts SET
         email = CASE WHEN ? != '' THEN ? ELSE email END,
         workspace_id = ?, plan = ?, credit_limit = ?, credit_used = ?,
         credit_remaining = ?, hourly_burn_rate = ?, status = 'active',
         is_real_verified = 1, is_trialing = ?, trial_days_remaining = ?,
         credit_expires_days = ?, billing_period_end = ?, project_limit = ?,
         service_limit = ?, preferred_region = ?, project_count = ?,
         service_count = ?, online_count = ?, last_checked = ?,
         last_sync_at = ?, last_sync_error = '', sync_fail_count = 0,
         next_sync_at = 0, sync_lease_until = 0, updated_at = ?
       WHERE id = ?`,
    ).bind(
      f.email, f.email, f.workspaceId, f.plan, f.creditLimit, f.creditUsed,
      f.creditRemaining, burn, f.isTrialing ? 1 : 0, f.trialDaysRemaining,
      f.creditExpiresInDays, f.billingPeriodEnd, f.projectLimit,
      f.serviceLimitPerProject, f.preferredRegion, snap.projectCount,
      snap.serviceCount, snap.onlineCount, ts, ts, ts, account.id,
    ),
    env.DB.prepare(
      `INSERT INTO sync_cache (account_id, payload, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET payload = excluded.payload,
         updated_at = excluded.updated_at`,
    ).bind(account.id, JSON.stringify(payload), ts),
  ];
}

/** Sync one account now. Lease-guarded so cron and a manual refresh can
 *  never double-sync the same account; a held lease returns skipped.
 *  Failures keep the previous cache/fields and record error + backoff. */
export async function syncAccount(
  env: SyncEnv,
  accountId: string,
  opts: { forceAudit?: boolean } = {},
): Promise<SyncResult> {
  const nowMs = Date.now();
  const lease = await env.DB.prepare(
    'UPDATE accounts SET sync_lease_until = ? WHERE id = ? AND sync_lease_until <= ?',
  ).bind(nowMs + LEASE_MS, accountId, nowMs).run();
  if (!lease.meta.changes) {
    const exists = await env.DB.prepare('SELECT id FROM accounts WHERE id = ?')
      .bind(accountId).first();
    return exists
      ? { id: accountId, ok: false, skipped: true, upstreamCalls: 0 }
      : { id: accountId, ok: false, error: 'اکانت پیدا نشد', upstreamCalls: 0 };
  }

  const [accountRes, cacheRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, name, email, token_enc, credit_limit, credit_used,
              hourly_burn_rate, last_sync_at, sync_fail_count
       FROM accounts WHERE id = ?`,
    ).bind(accountId),
    env.DB.prepare('SELECT payload FROM sync_cache WHERE account_id = ?').bind(accountId),
  ]);
  const account = accountRes.results[0] as SyncAccountRow | undefined;
  if (!account) return { id: accountId, ok: false, error: 'اکانت پیدا نشد', upstreamCalls: 0 };
  let cache: CachePayload = {};
  try {
    const raw = (cacheRes.results[0] as { payload?: string } | undefined)?.payload;
    if (raw) cache = JSON.parse(raw);
  } catch { cache = {}; }

  try {
    if (!account.token_enc) {
      throw new RailwayError('auth', 'برای این اکانت توکنی ذخیره نشده است');
    }
    const token = await decryptText(account.token_enc, env.TOKEN_ENCRYPTION_KEY!);
    const snap = await fetchSnapshot(token, {
      previousProjects: Array.isArray(cache.projects) ? cache.projects : [],
      previousDeletedIds: Array.isArray(cache.deletedIds) ? cache.deletedIds : [],
      previousAuditAt: typeof cache.auditAt === 'number' ? cache.auditAt : 0,
      storedCreditLimit: account.credit_limit || null,
      forceAudit: opts.forceAudit,
    });
    const ts = nowIso();
    await env.DB.batch(snapshotWriteStmts(env, account, snap, ts, Date.now()));
    return { id: accountId, ok: true, upstreamCalls: snap.upstreamCalls, lastSyncAt: ts };
  } catch (e) {
    const err = e instanceof RailwayError
      ? e
      : new RailwayError('network', 'ارتباط با Railway برقرار نشد');
    const failCount = (account.sync_fail_count || 0) + 1;
    await env.DB.prepare(
      `UPDATE accounts SET last_sync_error = ?, sync_fail_count = ?,
         next_sync_at = ?, sync_lease_until = 0, updated_at = ?
       WHERE id = ?`,
    ).bind(
      err.message.slice(0, 300), failCount,
      Date.now() + backoffMs(err.kind, failCount), nowIso(), accountId,
    ).run().catch(() => undefined);
    return {
      id: accountId, ok: false, error: err.message,
      upstreamCalls: err.upstreamCalls, lastSyncAt: account.last_sync_at,
    };
  }
}

export interface SyncCandidate {
  id: string;
  last_sync_at: string | null;
  next_sync_at: number;
  sync_lease_until: number;
  sort_order: number;
}

/** Pure rotation selection: oldest successful sync first (never-synced
 *  first), skipping accounts in error backoff, under a live lease, or
 *  synced within CRON_MIN_AGE_MS. Explicit ids (manual refresh-all) bypass
 *  backoff/min-age — the user asked — but never the lease. */
export function pickSyncBatch(
  rows: SyncCandidate[],
  nowMs: number,
  limit = SYNC_BATCH_SIZE,
  ids?: string[],
): string[] {
  const explicit = ids && ids.length > 0 ? new Set(ids) : null;
  const minAgeIso = new Date(nowMs - CRON_MIN_AGE_MS).toISOString();
  return rows
    .filter((r) => {
      if (r.sync_lease_until > nowMs) return false;
      if (explicit) return explicit.has(r.id);
      if (r.next_sync_at > nowMs) return false;
      if (r.last_sync_at && r.last_sync_at >= minAgeIso) return false;
      return true;
    })
    .sort((a, b) =>
      (a.last_sync_at || '').localeCompare(b.last_sync_at || '') ||
      a.sort_order - b.sort_order)
    .slice(0, limit)
    .map((r) => r.id);
}

async function syncCandidates(env: SyncEnv): Promise<SyncCandidate[]> {
  const rows = await env.DB.prepare(
    `SELECT id, last_sync_at, next_sync_at, sync_lease_until, sort_order
     FROM accounts WHERE token_enc != ''`,
  ).all<SyncCandidate>();
  return rows.results;
}

export async function selectSyncBatch(
  env: SyncEnv,
  limit = SYNC_BATCH_SIZE,
  ids?: string[],
): Promise<string[]> {
  return pickSyncBatch(await syncCandidates(env), Date.now(), limit, ids);
}

export async function countStaleAccounts(env: SyncEnv): Promise<number> {
  const rows = await syncCandidates(env);
  return pickSyncBatch(rows, Date.now(), Number.MAX_SAFE_INTEGER).length;
}

/** One bounded batch, sequential (CPU + subrequest budget). Stops early if
 *  upstream calls run hot (retries), leaving the rest for the next tick. */
export async function syncBatch(
  env: SyncEnv,
  ids?: string[],
  limit: number = SYNC_BATCH_SIZE,
): Promise<{ results: SyncResult[]; remaining: number }> {
  const batchIds = await selectSyncBatch(env, limit, ids);
  const results: SyncResult[] = [];
  let upstream = 0;
  for (const id of batchIds) {
    if (upstream >= 30) break;
    const r = await syncAccount(env, id);
    upstream += r.upstreamCalls;
    results.push(r);
  }
  return { results, remaining: await countStaleAccounts(env) };
}

export { readCache, snapshotWriteStmts };
export type { CachePayload };
