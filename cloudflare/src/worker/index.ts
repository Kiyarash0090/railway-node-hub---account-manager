// Phase 2 Worker: auth + account records + settings + backup/restore +
// Railway sync engine (manual + cron rotation) on D1.
// Static frontend is served by the assets binding (same Worker, same origin);
// only /api/* reaches this script; cron runs the scheduled handler.
//
// Free-plan design center: 10ms CPU/req, 50 subrequests, 100k req/day.
// Every handler is a handful of D1 queries + native crypto; no heavy deps.

import {
  hashPassword, verifyPassword, signSession, verifySession,
  encryptText, decryptText,
} from './crypto.ts';
import { syncAccount, syncBatch, snapshotWriteStmts, type SyncAccountRow } from './sync.ts';
import { fetchMe, fetchSnapshot, fieldsFromMe, RailwayError, type CallCounter } from './railway.ts';
import { runOp } from './actions.ts';
import {
  getBotConfig, saveBotConfig, maskedBotConfig, backupBotConfig,
  restoredBotConfig, type BotConfig, type BotPlatform,
} from './config.ts';
import { botApi, botErrorFa, downloadBotFile, sendDocument } from './botapi.ts';
import {
  handleBotUpdate, ensureBaleWebhook, deleteBaleWebhook, drainBalePending,
  handleBaleWebhookUpdate, resetBaleUpdateClaim, pruneBaleSeen,
  claimBaleUpdate, baleFastLoop, acquireBaleLoopLease,
  getBaleWebhookHealth, markBaleWebhookDelivery, type BotDeps,
} from './bot.ts';
import { runMonitor, drainNotificationQueue } from './monitor.ts';
import { forwardSourceUpload, UploadError } from './sourceUpload.ts';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  SESSION_SECRET?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  PBKDF2_ITERATIONS?: string;
}

const SESSION_COOKIE = 'hub_session';
const SESSION_DAYS = 7;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

const nowIso = () => new Date().toISOString();
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
const err = (message: string, status = 400) => json({ error: message }, status);

function pbkdf2Iterations(env: Env): number {
  const n = Number(env.PBKDF2_ITERATIONS);
  return Number.isInteger(n) && n >= 1000 && n <= 100000 ? n : 60000;
}

function configured(env: Env): boolean {
  return Boolean(env.SESSION_SECRET && env.TOKEN_ENCRYPTION_KEY);
}

// --- settings helpers -------------------------------------------------------

async function getSetting(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

function setSettingStmt(env: Env, key: string, value: string) {
  return env.DB.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  ).bind(key, value, nowIso());
}

interface AdminRecord { username: string; passwordHash: string; epoch: number }

async function getAdmin(env: Env): Promise<AdminRecord | null> {
  const raw = await getSetting(env, 'auth');
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as AdminRecord;
    return a.username && a.passwordHash ? a : null;
  } catch { return null; }
}

// --- session ----------------------------------------------------------------

async function issueCookie(env: Env, admin: AdminRecord): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 24 * 3600;
  const token = await signSession({ u: admin.username, exp, epoch: admin.epoch }, env.SESSION_SECRET!);
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 24 * 3600}`;
}

const clearCookie = `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

async function currentAdmin(req: Request, env: Env): Promise<AdminRecord | null> {
  const cookie = req.headers.get('cookie') || '';
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!match) return null;
  const payload = await verifySession(decodeURIComponent(match[1]), env.SESSION_SECRET!);
  if (!payload) return null;
  const admin = await getAdmin(env);
  if (!admin || admin.username !== payload.u || admin.epoch !== payload.epoch) return null;
  return admin;
}

// --- body parsing -----------------------------------------------------------

/** Body-parse failure with the HTTP status to answer. Aborted requests
 *  (client refreshed/disconnected mid-body) are not server errors: they
 *  close quietly with no stack in the log, like the Railway version. */
class BodyError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const isAbortError = (req: Request, e: unknown): boolean =>
  req.signal.aborted ||
  (e instanceof Error && (e.name === 'AbortError' || /request aborted|aborted/i.test(e.message)));

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY_BYTES) throw new BodyError(413, 'حجم درخواست بیش از حد مجاز است.');
  let text: string;
  try {
    text = await req.text();
  } catch (e) {
    if (isAbortError(req, e)) throw new BodyError(499, 'aborted');
    throw new BodyError(400, 'بدنه درخواست معتبر نیست.');
  }
  if (text.length > MAX_BODY_BYTES) throw new BodyError(413, 'حجم درخواست بیش از حد مجاز است.');
  if (!text.trim()) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new BodyError(400, 'بدنه درخواست معتبر نیست.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BodyError(400, 'بدنه درخواست معتبر نیست.');
  }
  return parsed as Record<string, unknown>;
}

const str = (v: unknown, max = 500): string =>
  typeof v === 'string' ? v.slice(0, max) : '';
const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const intOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null;

// --- account row <-> API shape ----------------------------------------------

interface AccountRow {
  id: string; name: string; email: string; token_enc: string; workspace_id: string;
  color: string; plan: string; currency: string; credit_limit: number; credit_used: number;
  credit_remaining: number; hourly_burn_rate: number; status: string; is_real_verified: number;
  is_trialing: number; trial_days_remaining: number | null; credit_expires_days: number | null;
  billing_period_end: string | null; project_limit: number | null; service_limit: number | null;
  preferred_region: string; tags: string; project_count: number; service_count: number;
  last_checked: string | null; sort_order: number; created_at: string; updated_at: string;
  last_sync_at: string | null; last_sync_error: string; sync_fail_count: number;
  next_sync_at: number; sync_lease_until: number; online_count: number;
  pinned: number;
}

/** Public shape: never carries the raw token, only hasToken. */
function publicAccount(r: AccountRow) {
  let tags: string[] = [];
  try { const t = JSON.parse(r.tags); if (Array.isArray(t)) tags = t.filter((x) => typeof x === 'string'); } catch { /* keep [] */ }
  return {
    id: r.id, name: r.name, email: r.email, hasToken: Boolean(r.token_enc),
    workspaceId: r.workspace_id, color: r.color, plan: r.plan, currency: r.currency,
    creditLimit: r.credit_limit, creditUsed: r.credit_used, creditRemaining: r.credit_remaining,
    hourlyBurnRate: r.hourly_burn_rate, status: r.status,
    isRealVerified: Boolean(r.is_real_verified), isTrialing: Boolean(r.is_trialing),
    trialDaysRemaining: r.trial_days_remaining, creditExpiresInDays: r.credit_expires_days,
    billingPeriodEnd: r.billing_period_end, projectLimit: r.project_limit,
    serviceLimitPerProject: r.service_limit, preferredRegion: r.preferred_region,
    tags, pinned: Boolean(r.pinned), projectCount: r.project_count, serviceCount: r.service_count,
    onlineCount: r.online_count ?? 0,
    lastChecked: r.last_checked, lastSyncAt: r.last_sync_at,
    lastSyncError: r.last_sync_error || '',
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

const ACCOUNT_COLUMNS =
  'id, name, email, token_enc, workspace_id, color, plan, currency, credit_limit, credit_used, ' +
  'credit_remaining, hourly_burn_rate, status, is_real_verified, is_trialing, trial_days_remaining, ' +
  'credit_expires_days, billing_period_end, project_limit, service_limit, preferred_region, tags, ' +
  'project_count, service_count, last_checked, sort_order, created_at, updated_at, ' +
  'last_sync_at, last_sync_error, sync_fail_count, next_sync_at, sync_lease_until, online_count, pinned';

// --- handlers ---------------------------------------------------------------

async function handleSetup(req: Request, env: Env): Promise<Response> {
  if (await getAdmin(env)) return err('راه‌اندازی اولیه قبلاً انجام شده است', 409);
  const body = await readJson(req);
  const username = str(body?.username, 64).trim();
  const password = str(body?.password, 256);
  if (!username || password.length < 8) return err('نام کاربری و رمز عبور حداقل ۸ کاراکتری لازم است');
  const admin: AdminRecord = {
    username,
    passwordHash: await hashPassword(password, pbkdf2Iterations(env)),
    epoch: 1,
  };
  await setSettingStmt(env, 'auth', JSON.stringify(admin)).run();
  return json({ ok: true, username }, 201, { 'set-cookie': await issueCookie(env, admin) });
}

async function handleLogin(req: Request, env: Env): Promise<Response> {
  const body = await readJson(req);
  const username = str(body?.username, 64).trim();
  const password = str(body?.password, 256);
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const since = Date.now() - LOGIN_WINDOW_MS;
  const fails = await env.DB.prepare(
    'SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND success = 0 AND attempted_at > ?',
  ).bind(ip, since).first<{ c: number }>();
  if ((fails?.c ?? 0) >= LOGIN_MAX_FAILURES) {
    return err('تلاش‌های ناموفق زیاد است؛ ۱۵ دقیقه صبر کن', 429);
  }
  const admin = await getAdmin(env);
  const ok = Boolean(admin && admin.username === username &&
    await verifyPassword(password, admin.passwordHash));
  await env.DB.prepare(
    'INSERT INTO login_attempts (ip, username, success, attempted_at) VALUES (?, ?, ?, ?)',
  ).bind(ip, username, ok ? 1 : 0, Date.now()).run();
  if (!ok || !admin) return err('نام کاربری یا رمز عبور اشتباه است', 401);
  return json({ ok: true, username: admin.username }, 200, { 'set-cookie': await issueCookie(env, admin) });
}

async function handleState(env: Env): Promise<Response> {
  const [accounts, alerts, cache, appRaw, telegram] = await Promise.all([
    env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY sort_order, created_at`).all<AccountRow>(),
    env.DB.prepare('SELECT * FROM alerts ORDER BY timestamp DESC LIMIT 200').all<Record<string, unknown>>(),
    env.DB.prepare('SELECT account_id, payload FROM sync_cache').all<{ account_id: string; payload: string }>(),
    getSetting(env, 'app'),
    getBotConfig(env),
  ]);
  const projectsByAccount = new Map<string, unknown[]>();
  for (const row of cache.results) {
    try {
      const payload = JSON.parse(row.payload);
      if (Array.isArray(payload?.projects)) projectsByAccount.set(row.account_id, payload.projects);
    } catch { /* skip broken cache row */ }
  }
  let app: Record<string, unknown> = {};
  try { if (appRaw) app = JSON.parse(appRaw); } catch { app = {}; }
  return json({
    accounts: accounts.results.map((r) => ({ ...publicAccount(r), projects: projectsByAccount.get(r.id) ?? [] })),
    alerts: alerts.results.map((a) => ({
      id: a.id, timestamp: a.timestamp, title: a.title, message: a.message,
      severity: a.severity, accountId: a.account_id, accountName: a.account_name,
    })),
    settings: app,
    telegram: maskedBotConfig(telegram),
    updatedAt: nowIso(),
  });
}

async function handleCreateAccount(req: Request, env: Env): Promise<Response> {
  const body = await readJson(req);
  let name = str(body?.name, 120).trim();
  const token = str(body?.token, 2000).trim();
  if (!token) return err('توکن Railway لازم است');
  const tags = Array.isArray(body?.tags)
    ? (body.tags as unknown[]).filter((t) => typeof t === 'string').slice(0, 20) : [];

  // Validate the token against Railway first (combined `me`). An invalid
  // token is rejected and NOT saved — same as the Railway version, whose
  // add-account flow only creates the record after validate-token passes.
  const counter: CallCounter = { calls: 0 };
  let me: any;
  try {
    me = await fetchMe(token, counter);
  } catch (e) {
    const re = e instanceof RailwayError ? e : null;
    return err(re?.message || 'ارتباط با Railway برقرار نشد',
      re?.kind === 'auth' ? 400 : 502);
  }

  if (!name) {
    const f = fieldsFromMe(me, null);
    name = f.workspaceName || (f.email ? f.email.split('@')[0] : '') || 'اکانت Railway';
  }
  const id = crypto.randomUUID();
  const ts = nowIso();
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM accounts').first<{ c: number }>();
  const email = str(body?.email, 200).trim() || (typeof me.email === 'string' ? me.email : '');
  await env.DB.prepare(
    `INSERT INTO accounts (id, name, email, token_enc, color, tags, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, name, email,
    await encryptText(token, env.TOKEN_ENCRYPTION_KEY!),
    str(body?.color, 32) || '#6b8e23', JSON.stringify(tags), count?.c ?? 0, ts, ts,
  ).run();

  // Initial sync reusing the `me` above (no repeat call). If the project
  // list fails transiently the account still exists (token proven valid)
  // with me-derived fields + recorded error; cron retries with backoff.
  const stub: SyncAccountRow = {
    id, name, email, token_enc: '', credit_limit: 0, credit_used: 0,
    hourly_burn_rate: 0, last_sync_at: null, sync_fail_count: 0,
  };
  let syncError = '';
  try {
    const snap = await fetchSnapshot(token, { me, forceAudit: true });
    await env.DB.batch(snapshotWriteStmts(env, stub, snap, nowIso(), Date.now()));
  } catch (e) {
    const f = fieldsFromMe(me, null);
    syncError = e instanceof RailwayError ? e.message : 'سینک اولیه کامل نشد';
    await env.DB.prepare(
      `UPDATE accounts SET workspace_id = ?, plan = ?, credit_limit = ?,
         credit_used = ?, credit_remaining = ?, is_real_verified = 1,
         is_trialing = ?, trial_days_remaining = ?, credit_expires_days = ?,
         billing_period_end = ?, project_limit = ?, service_limit = ?,
         preferred_region = ?, last_sync_error = ?, sync_fail_count = 1,
         next_sync_at = ?, updated_at = ? WHERE id = ?`,
    ).bind(
      f.workspaceId, f.plan, f.creditLimit, f.creditUsed, f.creditRemaining,
      f.isTrialing ? 1 : 0, f.trialDaysRemaining, f.creditExpiresInDays,
      f.billingPeriodEnd, f.projectLimit, f.serviceLimitPerProject,
      f.preferredRegion, syncError.slice(0, 300), Date.now() + 5 * 60 * 1000,
      nowIso(), id,
    ).run();
  }
  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`)
    .bind(id).first<AccountRow>();
  return json({ account: publicAccount(row!), syncError: syncError || undefined }, 201);
}

async function handlePatchAccount(req: Request, env: Env, id: string): Promise<Response> {
  const body = await readJson(req);
  if (!body) return err('بدنه درخواست معتبر نیست');
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (typeof body.name === 'string' && body.name.trim()) { sets.push('name = ?'); binds.push(body.name.trim().slice(0, 120)); }
  if (typeof body.email === 'string') { sets.push('email = ?'); binds.push(body.email.trim().slice(0, 200)); }
  if (typeof body.color === 'string') { sets.push('color = ?'); binds.push(body.color.slice(0, 32)); }
  if (typeof body.pinned === 'boolean') { sets.push('pinned = ?'); binds.push(body.pinned ? 1 : 0); }
  if (Array.isArray(body.tags)) {
    sets.push('tags = ?');
    binds.push(JSON.stringify(body.tags.filter((t) => typeof t === 'string').slice(0, 20)));
  }
  if (typeof body.token === 'string' && body.token.trim()) {
    const counter: CallCounter = { calls: 0 };
    try {
      await fetchMe(body.token.trim(), counter);
    } catch (e) {
      const re = e instanceof RailwayError ? e : null;
      return err(re?.message || 'ارتباط با Railway برقرار نشد',
        re?.kind === 'auth' ? 400 : 502);
    }
    sets.push('token_enc = ?', "last_sync_error = ''", 'sync_fail_count = 0', 'next_sync_at = 0');
    binds.push(await encryptText(body.token.trim(), env.TOKEN_ENCRYPTION_KEY!));
  }
  if (!sets.length) return err('تغییری ارسال نشده است');
  sets.push('updated_at = ?'); binds.push(nowIso(), id);
  const res = await env.DB.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  if (!res.meta.changes) return err('اکانت پیدا نشد', 404);
  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`)
    .bind(id).first<AccountRow>();
  return json({ account: publicAccount(row!) });
}

async function exportBackupObject(env: Env): Promise<Record<string, unknown>> {
  const [accounts, alerts, cache, telegram] = await Promise.all([
    env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY sort_order, created_at`).all<AccountRow>(),
    env.DB.prepare('SELECT * FROM alerts ORDER BY timestamp DESC').all<Record<string, unknown>>(),
    env.DB.prepare('SELECT account_id, payload FROM sync_cache').all<{ account_id: string; payload: string }>(),
    getBotConfig(env),
  ]);
  const projectsByAccount = new Map<string, unknown[]>();
  for (const row of cache.results) {
    try {
      const payload = JSON.parse(row.payload);
      if (Array.isArray(payload?.projects)) projectsByAccount.set(row.account_id, payload.projects);
    } catch { /* skip broken cache row */ }
  }
  const fullAccounts = [];
  for (const r of accounts.results) {
    const pub = publicAccount(r) as unknown as Record<string, unknown>;
    delete pub.hasToken; delete pub.projectCount; delete pub.serviceCount;
    delete pub.onlineCount; delete pub.lastSyncAt; delete pub.lastSyncError;
    delete pub.createdAt; delete pub.updatedAt;
    fullAccounts.push({
      ...pub,
      token: r.token_enc ? await decryptText(r.token_enc, env.TOKEN_ENCRYPTION_KEY!) : '',
      projects: projectsByAccount.get(r.id) ?? [],
    });
  }
  return {
    accounts: fullAccounts,
    alerts: alerts.results.map((a) => ({
      id: a.id, timestamp: a.timestamp, title: a.title, message: a.message,
      severity: a.severity, accountId: a.account_id, accountName: a.account_name,
    })),
    telegram: backupBotConfig(telegram),
    updatedAt: nowIso(),
  };
}

async function handleBackupDownload(env: Env): Promise<Response> {
  const stamp = nowIso().replace(/[:T]/g, '-').slice(0, 16);
  return json(await exportBackupObject(env), 200,
    { 'content-disposition': `attachment; filename="hub-state-${stamp}.json"` });
}

async function restoreFromObject(env: Env, body: Record<string, unknown> | null)
  : Promise<{ accounts: number; alerts: number; telegram: boolean }> {
  if (!body || !Array.isArray(body.accounts) || !Array.isArray(body.alerts)) {
    throw new Error('فایل بک‌اپ معتبر نیست (فیلدهای accounts یا alerts پیدا نشد)');
  }
  const accountsIn = body.accounts as Record<string, unknown>[];
  const alertsIn = body.alerts as Record<string, unknown>[];
  if (accountsIn.length > 500 || alertsIn.length > 5000) throw new Error('فایل بک‌اپ بیش از حد بزرگ است');
  // Validate everything and encrypt tokens BEFORE touching existing data,
  // so a malformed file can never wipe the current state.
  const seenIds = new Set<string>();
  const prepared: { stmt: D1PreparedStatement }[] = [];
  const ts = nowIso();
  let order = 0;
  for (const a of accountsIn) {
    if (!a || typeof a !== 'object') throw new Error('فایل بک‌اپ معتبر نیست (اکانت نامعتبر)');
    const id = str(a.id, 128).trim() || crypto.randomUUID();
    const name = str(a.name, 120).trim();
    if (!name || seenIds.has(id)) throw new Error('فایل بک‌اپ معتبر نیست (نام یا شناسه اکانت)');
    seenIds.add(id);
    const projects = Array.isArray(a.projects) ? a.projects : [];
    const serviceCount = projects.reduce((sum: number, p) => {
      const services = (p as Record<string, unknown>)?.services;
      return sum + (Array.isArray(services) ? services.length : 0);
    }, 0);
    const tags = Array.isArray(a.tags) ? a.tags.filter((t) => typeof t === 'string') : [];
    prepared.push({
      stmt: env.DB.prepare(
        `INSERT INTO accounts (${ACCOUNT_COLUMNS}) VALUES (${ACCOUNT_COLUMNS.split(',').map(() => '?').join(',')})`,
      ).bind(
        id, name, str(a.email, 200), await encryptText(str(a.token, 2000), env.TOKEN_ENCRYPTION_KEY!),
        str(a.workspaceId, 128), str(a.color, 32) || '#6b8e23', str(a.plan, 32) || 'Free',
        str(a.currency, 8) || '$', num(a.creditLimit), num(a.creditUsed), num(a.creditRemaining),
        num(a.hourlyBurnRate), str(a.status, 32) || 'active', a.isRealVerified ? 1 : 0,
        a.isTrialing ? 1 : 0, intOrNull(a.trialDaysRemaining), intOrNull(a.creditExpiresInDays),
        typeof a.billingPeriodEnd === 'string' ? a.billingPeriodEnd : null,
        intOrNull(a.projectLimit), intOrNull(a.serviceLimitPerProject), str(a.preferredRegion, 64),
        JSON.stringify(tags), projects.length, serviceCount,
        typeof a.lastChecked === 'string' ? a.lastChecked : null, order++, ts, ts,
        typeof a.lastChecked === 'string' ? a.lastChecked : null, '', 0, 0, 0,
        projects.reduce((sum: number, p) => {
          const services = (p as Record<string, unknown>)?.services;
          return sum + (Array.isArray(services)
            ? services.filter((sv) => (sv as Record<string, unknown>)?.status === 'healthy').length
            : 0);
        }, 0),
      ),
    });
    if (projects.length) {
      prepared.push({
        stmt: env.DB.prepare('INSERT INTO sync_cache (account_id, payload, updated_at) VALUES (?, ?, ?)')
          .bind(id, JSON.stringify({ projects }), ts),
      });
    }
  }
  for (const al of alertsIn) {
    if (!al || typeof al !== 'object') throw new Error('فایل بک‌اپ معتبر نیست (هشدار نامعتبر)');
    prepared.push({
      stmt: env.DB.prepare(
        'INSERT OR IGNORE INTO alerts (id, timestamp, title, message, severity, account_id, account_name) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        str(al.id, 128) || crypto.randomUUID(), str(al.timestamp, 64) || ts,
        str(al.title, 300), str(al.message, 2000), str(al.severity, 32) || 'info',
        str(al.accountId, 128), str(al.accountName, 120),
      ),
    });
  }
  const telegramIn = body.telegram && typeof body.telegram === 'object'
    ? body.telegram as Record<string, unknown> : null;

  if (telegramIn) {
    // Restore forces the CF gates off; also remove any live webhooks
    // best-effort so updates stop arriving at this panel.
    const oldCfg = await getBotConfig(env).catch(() => null);
    if (oldCfg?.cfTelegramEnabled && oldCfg.telegramBotToken) {
      await botApi('telegram', oldCfg.telegramBotToken, 'deleteWebhook',
        { drop_pending_updates: false }).catch(() => undefined);
    }
    if (oldCfg?.cfBaleEnabled && oldCfg.baleBotToken) {
      await deleteBaleWebhook(oldCfg);
    }
  }
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare('DELETE FROM sync_cache'),
    env.DB.prepare('DELETE FROM alerts'),
    env.DB.prepare('DELETE FROM accounts'),
    ...prepared.map((p) => p.stmt),
  ];
  if (telegramIn) {
    // CF bot/auto-stop gates are forced OFF on restore (see config.ts):
    // a restored backup must never start a bot against the live
    // Railway-version bot using the same token.
    const merged = restoredBotConfig(telegramIn);
    stmts.push(setSettingStmt(env, 'telegram_enc',
      await encryptText(JSON.stringify(merged), env.TOKEN_ENCRYPTION_KEY!)));
    stmts.push(env.DB.prepare(
      "DELETE FROM settings WHERE key = 'bale_last_update_id'"));
  }
  // D1 batch is transactional: either the whole restore lands or nothing does.
  // Auth credentials (settings 'auth') are deliberately untouched.
  await env.DB.batch(stmts);
  return { accounts: accountsIn.length, alerts: alertsIn.length, telegram: Boolean(telegramIn) };
}



async function handleRestore(req: Request, env: Env): Promise<Response> {
  try {
    const r = await restoreFromObject(env, await readJson(req));
    return json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof BodyError) throw e;
    return err(e instanceof Error ? e.message : 'بازیابی ناموفق بود');
  }
}

// --- Phase 3: Railway actions ------------------------------------------------

async function accountToken(env: Env, id: string): Promise<{ row: AccountRow; token: string } | null> {
  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`)
    .bind(id).first<AccountRow>();
  if (!row) return null;
  const token = row.token_enc
    ? await decryptText(row.token_enc, env.TOKEN_ENCRYPTION_KEY!) : '';
  return { row, token };
}

function opErrorResponse(e: unknown): Response {
  if (e instanceof RailwayError) {
    const status = (e as any).httpStatus
      || (e.kind === 'auth' ? 400 : e.kind === 'rate' ? 429 : 502);
    return json({ error: e.message, code: (e as any).code || undefined }, status);
  }
  console.error('op error', e instanceof Error ? e.message : String(e));
  return err('خطای داخلی سرور', 500);
}

const METRICS_CACHE_TTL_MS = 45_000;

async function handleRailwayOp(req: Request, env: Env, id: string): Promise<Response> {
  const body = await readJson(req);
  const op = str(body?.op, 64);
  const params = (body?.params && typeof body.params === 'object'
    ? body.params : {}) as Record<string, unknown>;
  if (!op) return err('عملیات مشخص نشده است');
  const found = await accountToken(env, id);
  if (!found) return err('اکانت پیدا نشد', 404);
  if (!found.token) return err('برای این اکانت توکنی ذخیره نشده است', 400);

  // Metrics cache (45s) in settings: opening the resources section and
  // re-renders must not burn upstream calls. Keyed by account+service+
  // window; values are telemetry only, no secrets.
  const metricsKey = op === 'metrics'
    ? `metrics:${id}:${str(params.serviceId, 128)}:${str(params.windowMinutes, 16) || '30'}`
    : null;
  if (metricsKey && !params.force) {
    const cachedRaw = await getSetting(env, metricsKey);
    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw);
        if (Date.now() - cached.at < METRICS_CACHE_TTL_MS) {
          return json({ ok: true, data: cached.data, cached: true, upstreamCalls: 0 });
        }
      } catch { /* refetch */ }
    }
  }

  const counter: CallCounter = { calls: 0 };
  try {
    const result = await runOp(found.token, op, params, counter);
    if (metricsKey) {
      await setSettingStmt(env, metricsKey,
        JSON.stringify({ at: Date.now(), data: result.data })).run().catch(() => undefined);
    }
    // Mutations re-sync the account so the cache/UI reflect reality.
    let sync: unknown = undefined;
    if (result.mutating) {
      const r = await syncAccount(env, id);
      sync = { ok: r.ok, skipped: Boolean(r.skipped), error: r.error };
    }
    return json({ ok: true, data: result.data, upstreamCalls: counter.calls, sync });
  } catch (e) {
    return opErrorResponse(e);
  }
}

async function handleRenameAccount(req: Request, env: Env, id: string): Promise<Response> {
  const body = await readJson(req);
  const name = str(body?.name, 120).trim();
  if (!name) return err('نام جدید لازم است');
  const found = await accountToken(env, id);
  if (!found) return err('اکانت پیدا نشد', 404);
  // Panel name always changes; Railway workspace rename is best-effort
  // with a warning when Railway rejects it (same as the Railway version).
  let warning = '';
  if (found.token) {
    const counter: CallCounter = { calls: 0 };
    try {
      await runOp(found.token, 'renameWorkspace',
        { name, workspaceId: found.row.workspace_id || undefined }, counter);
    } catch (e) {
      warning = 'نام در پنل عوض شد، ولی نام ورک‌اسپیس در Railway عوض نشد'
        + (e instanceof Error ? `: ${e.message}` : '');
    }
  }
  await env.DB.prepare('UPDATE accounts SET name = ?, updated_at = ? WHERE id = ?')
    .bind(name, nowIso(), id).run();
  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`)
    .bind(id).first<AccountRow>();
  return json({ ok: true, account: publicAccount(row!), warning: warning || undefined });
}

// --- Phase 4: bots + budget monitor ------------------------------------------

// Webhook URLs are derived from the panel's own origin at enable time,
// so the same source works on any workers.dev subdomain or custom domain.

function botDeps(env: Env): BotDeps {
  return {
    exportBackup: async () => {
      const stamp = nowIso().replace(/[:T]/g, '-').slice(0, 16);
      return {
        content: JSON.stringify(await exportBackupObject(env)),
        fileName: `hub-state-${stamp}.json`,
      };
    },
    restoreBackup: (obj) => restoreFromObject(env, obj),
  };
}

function botStatus(cfg: BotConfig) {
  return {
    telegram: {
      configured: Boolean(cfg.telegramBotToken && cfg.telegramChatId),
      enabled: cfg.cfTelegramEnabled,
    },
    bale: {
      configured: Boolean(cfg.baleBotToken && cfg.baleChatId),
      enabled: cfg.cfBaleEnabled,
    },
    monitor: {
      enabled: cfg.cfMonitorEnabled,
      intervalMinutes: cfg.monitorIntervalMinutes,
      creditAlertThreshold: cfg.creditAlertThreshold,
      lastEvalAt: cfg.cfMonitorLastEvalAt || null,
    },
    notificationsEnabled: cfg.notificationsEnabled,
    autoStopEnabled: cfg.cfAutoStopEnabled,
  };
}

async function handleBotSettingsGet(req: Request, env: Env): Promise<Response> {
  const cfg = await getBotConfig(env);
  // Remember the panel origin so the cron webhook self-heal knows
  // where to point Bale (scheduled runs have no request host).
  const origin = new URL(req.url).origin;
  if (cfg.cfPanelOrigin !== origin) {
    cfg.cfPanelOrigin = origin;
    await saveBotConfig(env, cfg).catch(() => undefined);
  }
  const baleHealth = await getBaleWebhookHealth(env).catch(() => null);
  const [alertCount, queueCount] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS c FROM alerts').first<{ c: number }>()
      .catch(() => ({ c: 0 })),
    env.DB.prepare('SELECT COUNT(*) AS c FROM notification_queue').first<{ c: number }>()
      .catch(() => ({ c: 0 })),
  ]);
  const status = botStatus(cfg);
  return json({
    config: maskedBotConfig(cfg),
    status: {
      ...status,
      bale: {
        ...status.bale,
        webhookOk: cfg.cfBaleWebhookOk,
        webhookPending: cfg.cfBaleWebhookPending,
        webhookLastError: cfg.cfBaleWebhookLastError || '',
        ...(baleHealth || {}),
      },
    },
    alerts: alertCount?.c ?? 0,
    queuedNotifications: queueCount?.c ?? 0,
  });
}

/** Save bot/monitor settings. This NEVER enables a bot: enable/disable
 *  are separate explicit endpoints with the conflict warning, so saving
 *  a restored config cannot steal updates from the Railway version. */
async function handleBotSettingsPut(req: Request, env: Env): Promise<Response> {
  const body = await readJson(req);
  if (!body) return err('بدنه درخواست معتبر نیست');
  const cfg = await getBotConfig(env);
  const tokenField = (v: unknown, prev: string): string => {
    const t = str(v, 500).trim();
    return t && !t.includes('•') ? t : prev;
  };
  const prevTelegramToken = cfg.telegramBotToken;
  const prevBaleToken = cfg.baleBotToken;
  cfg.telegramBotToken = tokenField(body.telegramBotToken, cfg.telegramBotToken);
  cfg.baleBotToken = tokenField(body.baleBotToken, cfg.baleBotToken);
  if (typeof body.telegramChatId === 'string') cfg.telegramChatId = body.telegramChatId.trim().slice(0, 64);
  if (typeof body.baleChatId === 'string') cfg.baleChatId = body.baleChatId.trim().slice(0, 64);
  if (Array.isArray(body.adminChatIds)) {
    cfg.adminChatIds = body.adminChatIds.map((x) => String(x).trim()).filter(Boolean).slice(0, 20);
  }
  if (body.notificationsEnabled !== undefined) cfg.notificationsEnabled = Boolean(body.notificationsEnabled);
  if (body.cfMonitorEnabled !== undefined) cfg.cfMonitorEnabled = Boolean(body.cfMonitorEnabled);
  if (body.cfAutoStopEnabled !== undefined) cfg.cfAutoStopEnabled = Boolean(body.cfAutoStopEnabled);
  if (body.monitorIntervalMinutes !== undefined) {
    cfg.monitorIntervalMinutes = Math.max(1, Math.min(1440, Number(body.monitorIntervalMinutes) || 5));
  }
  if (body.creditAlertThreshold !== undefined) {
    const t = Number(body.creditAlertThreshold);
    if (Number.isFinite(t) && t >= 0 && t <= 1) cfg.creditAlertThreshold = t;
  }
  // Token changed while CF bot enabled: webhook/polling would break
  // silently, so force the gate off and let the user re-enable.
  let warning = '';
  if (cfg.cfTelegramEnabled && cfg.telegramBotToken !== prevTelegramToken) {
    await botApi('telegram', prevTelegramToken, 'deleteWebhook',
      { drop_pending_updates: false }).catch(() => undefined);
    cfg.cfTelegramEnabled = false;
    cfg.cfWebhookSecret = '';
    warning = 'توکن تلگرام عوض شد؛ ربات تلگرام نسخه کلودفلر خاموش شد تا دوباره فعالش کنی.';
  }
  if (cfg.cfBaleEnabled && cfg.baleBotToken !== prevBaleToken) {
    await deleteBaleWebhook({ ...cfg, baleBotToken: prevBaleToken });
    cfg.cfBaleEnabled = false;
    cfg.cfBaleWebhookSecret = '';
    cfg.cfBaleWebhookCheckedAt = 0;
    cfg.cfBaleWebhookOk = false;
    cfg.cfBaleOffset = 0;
    await resetBaleUpdateClaim(env);
    warning = 'توکن بله عوض شد؛ ربات بله نسخه کلودفلر خاموش شد تا دوباره فعالش کنی.';
  }
  await saveBotConfig(env, cfg);
  return json({ ok: true, config: maskedBotConfig(cfg), status: botStatus(cfg), warning: warning || undefined });
}

/** Identity check only (getMe). Deliberately sends NO test message:
 *  a send would be harmless, but getMe proves token validity without
 *  touching polling/webhook state of the Railway-version bot. */
async function handleBotTest(req: Request, env: Env): Promise<Response> {
  const body = await readJson(req);
  const platform: BotPlatform = body?.platform === 'bale' ? 'bale' : 'telegram';
  const cfg = await getBotConfig(env);
  const supplied = str(body?.token, 500).trim();
  const token = supplied && !supplied.includes('•')
    ? supplied
    : platform === 'bale' ? cfg.baleBotToken : cfg.telegramBotToken;
  if (!token) return err('توکنی ذخیره نشده است');
  try {
    const me = await botApi<any>(platform, token, 'getMe');
    return json({
      ok: true, platform,
      username: typeof me?.username === 'string' ? me.username : '',
      firstName: typeof me?.first_name === 'string' ? me.first_name : '',
    });
  } catch (e) {
    return err(botErrorFa(e, platform), 502);
  }
}

async function handleTelegramEnable(req: Request, env: Env): Promise<Response> {
  const body = await readJson(req);
  if (body?.confirm !== true) {
    return err('برای فعال‌سازی باید هشدار تداخل را تأیید کنی', 400);
  }
  const cfg = await getBotConfig(env);
  if (!cfg.telegramBotToken || !cfg.telegramChatId) {
    return err('اول توکن و شناسه چت تلگرام را ذخیره کن');
  }
  if (!cfg.cfWebhookSecret) {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    cfg.cfWebhookSecret = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  try {
    await botApi('telegram', cfg.telegramBotToken, 'setWebhook', {
      url: `${new URL(req.url).origin}/api/bot/telegram/webhook`,
      secret_token: cfg.cfWebhookSecret,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    });
  } catch (e) {
    return err(botErrorFa(e, 'telegram'), 502);
  }
  cfg.cfTelegramEnabled = true;
  await saveBotConfig(env, cfg);
  return json({ ok: true, status: botStatus(cfg) });
}

async function handleTelegramDisable(env: Env): Promise<Response> {
  const cfg = await getBotConfig(env);
  let warning = '';
  if (cfg.telegramBotToken) {
    try {
      await botApi('telegram', cfg.telegramBotToken, 'deleteWebhook',
        { drop_pending_updates: false });
    } catch (e) {
      warning = `وب‌هوک حذف نشد: ${botErrorFa(e, 'telegram')}`;
    }
  }
  cfg.cfTelegramEnabled = false;
  await saveBotConfig(env, cfg);
  return json({ ok: true, status: botStatus(cfg), warning: warning || undefined });
}

async function handleBaleToggle(req: Request, env: Env, enable: boolean): Promise<Response> {
  const cfg = await getBotConfig(env);
  if (enable) {
    const body = await readJson(req);
    if (body?.confirm !== true) return err('برای فعال‌سازی باید هشدار تداخل را تأیید کنی', 400);
    if (!cfg.baleBotToken || !cfg.baleChatId) return err('اول توکن و شناسه چت بله را ذخیره کن');
    const wasEnabled = cfg.cfBaleEnabled;
    // Register the webhook first: if Bale rejects it, the gate stays
    // exactly as it was (off stays off; an already-on bot keeps its
    // gate and the cron self-heal retries registration).
    const r = await ensureBaleWebhook(env, cfg, new URL(req.url).origin, {}, true);
    if (!r.ok) {
      return err(`فعال‌سازی ربات بله ناموفق بود: ${r.error || 'خطای ناشناخته'}`, 502);
    }
    if (!wasEnabled) cfg.cfBaleEnabledAt = Date.now();
    cfg.cfBaleEnabled = true;
    await saveBotConfig(env, cfg);
    return json({ ok: true, status: botStatus(cfg) });
  }
  const deleted = await deleteBaleWebhook(cfg);
  cfg.cfBaleEnabled = false;
  cfg.cfBaleWebhookCheckedAt = 0;
  cfg.cfBaleWebhookOk = false;
  await saveBotConfig(env, cfg);
  return json({
    ok: true, status: botStatus(cfg),
    warning: deleted ? undefined
      : 'وب‌هوک بله حذف نشد؛ ربات در این پنل خاموش شد و آپدیت‌ها نادیده گرفته می‌شوند.',
  });
}

async function handleBaleWebhook(
  req: Request, env: Env, secret: string, ctx: ExecutionContext,
): Promise<Response> {
  const cfg = await getBotConfig(env);
  if (!cfg.cfBaleEnabled || !cfg.cfBaleWebhookSecret
      || secret !== cfg.cfBaleWebhookSecret) {
    return err('مجاز نیست', 401);
  }
  const update = await readJson(req).catch(() => null);
  if (update) {
    // Claim the update id BEFORE acking (one D1 insert, a few ms) so
    // a Bale redelivery can never double-reply, then ack immediately
    // and route the command in waitUntil. A slow ack is what makes
    // Bale back off delivery in the first place.
    const updateId = Number(update?.update_id) || 0;
    const claimed = updateId
      ? await claimBaleUpdate(env, cfg, updateId).catch(() => true)
      : true;
    if (claimed) {
      ctx.waitUntil(markBaleWebhookDelivery(env)
        .then(() => handleBaleWebhookUpdate(env, cfg, update, botDeps(env),
          { preClaimed: true }))
        .then((processed) => console.log('bale webhook update',
          JSON.stringify({ updateId, processed })))
        .catch((e) => console.error('bale webhook failed',
          e instanceof Error ? e.message : String(e))));
    }
  }
  return json({ ok: true });
}

async function handleTelegramWebhook(
  req: Request, env: Env, ctx: ExecutionContext,
): Promise<Response> {
  const cfg = await getBotConfig(env);
  const secret = req.headers.get('x-telegram-bot-api-secret-token') || '';
  if (!cfg.cfTelegramEnabled || !cfg.cfWebhookSecret || secret !== cfg.cfWebhookSecret) {
    return err('مجاز نیست', 401);
  }
  const update = await readJson(req).catch(() => null);
  if (update) {
    // Ack first, process in waitUntil (same as Bale): command
    // routing can take seconds of Railway fetches, and Telegram
    // retries deliveries that ack slowly.
    ctx.waitUntil(handleBotUpdate(env, cfg, 'telegram', update, botDeps(env))
      .catch((e) => console.error('webhook failed',
        e instanceof Error ? e.message : String(e))));
  }
  return json({ ok: true });
}

async function handleBackupToTelegram(env: Env): Promise<Response> {
  const cfg = await getBotConfig(env);
  // Backup send/restore need only the saved token + chat id, NOT the CF
  // bot gate: sendDocument/getFile do not steal updates from the
  // Railway-version bot, and sending must not enable this bot.
  if (!cfg.telegramBotToken || !cfg.telegramChatId) return err('توکن یا شناسه چت تلگرام ذخیره نشده است');
  try {
    const { content, fileName } = await botDeps(env).exportBackup();
    const sent = await sendDocument('telegram', cfg.telegramBotToken, cfg.telegramChatId,
      content, fileName, `پشتیبان دیتابیس — ${fileName}`);
    // A response without a file_id is not a usable backup: fail loudly
    // and keep the previous last-backup record untouched.
    if (!sent.fileId) return err('ارسال پشتیبان به تلگرام ناموفق بود؛ رکورد آخرین بک‌اپ قبلی حفظ شد', 502);
    cfg.lastBackupAt = nowIso();
    cfg.lastBackupFileId = sent.fileId;
    cfg.lastBackupFileName = sent.fileName;
    cfg.lastBackupMessageId = sent.messageId;
    await saveBotConfig(env, cfg);
    return json({ ok: true, fileName: sent.fileName, at: cfg.lastBackupAt });
  } catch (e) {
    return err(botErrorFa(e, 'telegram'), 502);
  }
}

async function handleRestoreFromTelegram(env: Env): Promise<Response> {
  const cfg = await getBotConfig(env);
  if (!cfg.telegramBotToken) return err('توکن تلگرام ذخیره نشده است');
  if (!cfg.lastBackupFileId) return err('بکاپی در تلگرام ثبت نشده است');
  try {
    const content = await downloadBotFile('telegram', cfg.telegramBotToken, cfg.lastBackupFileId);
    const obj = JSON.parse(content);
    const r = await restoreFromObject(env, obj);
    return json({ ok: true, ...r });
  } catch (e) {
    return err(e instanceof Error ? e.message : 'بازیابی ناموفق بود', 502);
  }
}

// --- source upload (Phase 5) --------------------------------------------------
// Browser-built tar.gz streams through to Railway /up; token from D1,
// archive never buffered/stored. Auth is enforced by the router before
// this runs; oversize is rejected from Content-Length before any
// upstream call, and again while streaming (see sourceUpload.ts).

async function handleSourceUpload(req: Request, env: Env, id: string): Promise<Response> {
  const found = await accountToken(env, id);
  if (!found) return err('اکانت پیدا نشد', 404);
  if (!found.token) return err('برای این اکانت توکنی ذخیره نشده است', 400);
  const url = new URL(req.url);
  const q = (k: string) => (url.searchParams.get(k) || '').slice(0, 200);
  const declared = Number(req.headers.get('content-length'));
  const contentLength = Number.isFinite(declared) && declared >= 0 ? declared : null;
  const counter: CallCounter = { calls: 0 };
  try {
    const result = await forwardSourceUpload({
      token: found.token,
      body: req.body,
      contentLength,
      params: {
        projectId: q('projectId') || undefined,
        environmentId: q('environmentId') || undefined,
        serviceId: q('serviceId') || undefined,
        name: q('name') || undefined,
        projectName: q('projectName') || undefined,
        message: q('message') || undefined,
      },
      counter,
      signal: req.signal,
    });
    // Reflect the new/updated service in cache; build continues on Railway.
    await syncAccount(env, id).catch(() => undefined);
    return json({ ok: true, ...result });
  } catch (e) {
    if (isAbortError(req, e)) return new Response(null, { status: 499 });
    if (e instanceof UploadError) return json({ error: e.message, code: e.code }, e.status);
    if (e instanceof RailwayError) return opErrorResponse(e);
    console.error('source upload failed', e instanceof Error ? e.message : String(e));
    return err('آپلود سورس ناموفق بود', 500);
  }
}

// --- router -----------------------------------------------------------------

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      if (path === '/api/health') {
        return json({ ok: true, version: 'v16-bale-fast-loop', configured: configured(env) });
      }
      if (!configured(env)) return err('سرور هنوز کامل پیکربندی نشده است (سکرت‌ها تنظیم نشده‌اند)', 503);

      if (path === '/api/bot/telegram/webhook' && req.method === 'POST') {
        return handleTelegramWebhook(req, env, ctx);
      }
      const baleHook = path.match(/^\/api\/bot\/bale\/webhook\/([a-f0-9]+)$/);
      if (baleHook && req.method === 'POST') {
        return handleBaleWebhook(req, env, baleHook[1], ctx);
      }
      if (path === '/api/auth/status' && req.method === 'GET') {
        const [admin, me] = await Promise.all([getAdmin(env), currentAdmin(req, env)]);
        return json({ setupRequired: !admin, authenticated: Boolean(me), username: me?.username ?? null });
      }
      if (path === '/api/auth/setup' && req.method === 'POST') return handleSetup(req, env);
      if (path === '/api/auth/login' && req.method === 'POST') return handleLogin(req, env);
      if (path === '/api/auth/logout' && req.method === 'POST') {
        return json({ ok: true }, 200, { 'set-cookie': clearCookie });
      }

      const me = await currentAdmin(req, env);
      if (!me) return err('وارد نشده‌ای', 401);

      if (path === '/api/auth/change-password' && req.method === 'POST') {
        const body = await readJson(req);
        const current = str(body?.currentPassword, 256);
        const next = str(body?.newPassword, 256);
        if (next.length < 8) return err('رمز جدید حداقل ۸ کاراکتر باشد');
        if (!await verifyPassword(current, me.passwordHash)) return err('رمز فعلی اشتباه است', 401);
        const updated: AdminRecord = {
          username: me.username,
          passwordHash: await hashPassword(next, pbkdf2Iterations(env)),
          epoch: me.epoch + 1,
        };
        await setSettingStmt(env, 'auth', JSON.stringify(updated)).run();
        return json({ ok: true }, 200, { 'set-cookie': await issueCookie(env, updated) });
      }

      if (path === '/api/state' && req.method === 'GET') return handleState(env);
      if (path === '/api/accounts' && req.method === 'POST') return handleCreateAccount(req, env);
      const accountMatch = path.match(/^\/api\/accounts\/([^/]+)$/);
      if (accountMatch && req.method === 'PATCH') {
        return handlePatchAccount(req, env, decodeURIComponent(accountMatch[1]));
      }
      if (accountMatch && req.method === 'DELETE') {
        const id = decodeURIComponent(accountMatch[1]);
        const res = await env.DB.batch([
          env.DB.prepare('DELETE FROM sync_cache WHERE account_id = ?').bind(id),
          env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
        ]);
        if (!res[1].meta.changes) return err('اکانت پیدا نشد', 404);
        return json({ ok: true });
      }
      const syncMatch = path.match(/^\/api\/accounts\/([^/]+)\/sync$/);
      if (syncMatch && req.method === 'POST') {
        const id = decodeURIComponent(syncMatch[1]);
        const result = await syncAccount(env, id, { forceAudit: true });
        if (result.error === 'اکانت پیدا نشد') return err(result.error, 404);
        const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`)
          .bind(id).first<AccountRow>();
        return json({
          ok: result.ok, skipped: Boolean(result.skipped),
          error: result.error, upstreamCalls: result.upstreamCalls,
          account: row ? publicAccount(row) : null,
        }, result.ok || result.skipped ? 200 : 502);
      }
      if (path === '/api/sync/batch' && req.method === 'POST') {
        const body = await readJson(req);
        const ids = Array.isArray(body?.ids)
          ? (body.ids as unknown[]).filter((x) => typeof x === 'string').slice(0, 100) as string[]
          : undefined;
        const { results, remaining } = await syncBatch(env, ids);
        return json({ ok: true, results, remaining });
      }
      const tokenMatch = path.match(/^\/api\/accounts\/([^/]+)\/token$/);
      if (tokenMatch && req.method === 'GET') {
        const found = await accountToken(env, decodeURIComponent(tokenMatch[1]));
        if (!found) return err('اکانت پیدا نشد', 404);
        return json({ token: found.token });
      }
      const renameMatch = path.match(/^\/api\/accounts\/([^/]+)\/rename$/);
      if (renameMatch && req.method === 'POST') {
        return handleRenameAccount(req, env, decodeURIComponent(renameMatch[1]));
      }
      const sourceMatch = path.match(/^\/api\/accounts\/([^/]+)\/source-upload$/);
      if (sourceMatch && req.method === 'POST') {
        return handleSourceUpload(req, env, decodeURIComponent(sourceMatch[1]));
      }
      const railwayMatch = path.match(/^\/api\/accounts\/([^/]+)\/railway$/);
      if (railwayMatch && req.method === 'POST') {
        return handleRailwayOp(req, env, decodeURIComponent(railwayMatch[1]));
      }
      if (path === '/api/settings' && req.method === 'GET') {
        const [appRaw, telegram] = await Promise.all([getSetting(env, 'app'), getBotConfig(env)]);
        let app: Record<string, unknown> = {};
        try { if (appRaw) app = JSON.parse(appRaw); } catch { app = {}; }
        return json({ settings: app, telegram: maskedBotConfig(telegram) });
      }
      if (path === '/api/settings' && req.method === 'PUT') {
        const body = await readJson(req);
        if (!body || typeof body.settings !== 'object' || !body.settings) return err('تنظیمات معتبر نیست');
        await setSettingStmt(env, 'app', JSON.stringify(body.settings)).run();
        return json({ ok: true });
      }
      if (path === '/api/bot/settings' && req.method === 'GET') return handleBotSettingsGet(req, env);
      if (path === '/api/bot/settings' && req.method === 'PUT') return handleBotSettingsPut(req, env);
      if (path === '/api/bot/test' && req.method === 'POST') return handleBotTest(req, env);
      if (path === '/api/bot/telegram/enable' && req.method === 'POST') return handleTelegramEnable(req, env);
      if (path === '/api/bot/telegram/disable' && req.method === 'POST') return handleTelegramDisable(env);
      if (path === '/api/bot/bale/enable' && req.method === 'POST') return handleBaleToggle(req, env, true);
      if (path === '/api/bot/bale/disable' && req.method === 'POST') return handleBaleToggle(req, env, false);
      if (path === '/api/backup/telegram/send' && req.method === 'POST') return handleBackupToTelegram(env);
      if (path === '/api/backup/telegram/restore' && req.method === 'POST') return handleRestoreFromTelegram(env);
      if (path === '/api/backup/download' && req.method === 'GET') return handleBackupDownload(env);
      if (path === '/api/backup/restore' && req.method === 'POST') return handleRestore(req, env);

      return err('پیدا نشد', 404);
    } catch (e) {
      // Client disconnected mid-request: close quietly, no stack/log.
      if (isAbortError(req, e) || (e instanceof BodyError && e.status === 499)) {
        return new Response(null, { status: 499 });
      }
      if (e instanceof BodyError) return err(e.message, e.status);
      console.error('api error', path, e instanceof Error ? e.message : String(e));
      return err('خطای داخلی سرور', 500);
    }
  },

  // Minute cron (Cloudflare cron cannot fire more often), subrequest
  // budget (free plan: 50/execution, D1 counts). While the Bale gate
  // is ON the invocation also runs an in-minute fast loop probing
  // Bale's delivery queue every ~3s (sleeping is not CPU), so a
  // wedged webhook is drained within seconds even with the panel
  // closed. Budget accounting (typical / worst):
  //   config read + loop lease          3
  //   bale initial drain check          1 (drain itself ~10, rare)
  //   sync batch 3 accounts (bale on)   ~17 / 20   (5 accounts ≈ 30
  //                                     when bale off, no loop)
  //   monitor eval (every interval)     0 / ~7
  //   notification drain                1 / ~9
  //   fast-loop probes                  1 each, budget-capped,
  //                                     12 kept in reserve for a drain
  // Cap 48 of 50. Sync rotation with bale on: 39 accounts / 3 per
  // minute ≈ 13-minute full cycle (was ~8); the active account
  // still syncs on open/switch, so only inactive freshness widens.
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!configured(env)) return;
    ctx.waitUntil((async () => {
      const deadlineMs = event.scheduledTime + 54_000;
      const budget = { spent: 0, cap: 48, reserve: 12 };
      const counter = { calls: 0 };
      const deps = { ...botDeps(env), counter };
      const cfg = await getBotConfig(env).catch(() => null);
      budget.spent += 1;
      const baleOn = Boolean(cfg?.cfBaleEnabled && cfg.baleBotToken
        && cfg.cfPanelOrigin);
      let loopLease = false;
      if (baleOn && cfg) {
        loopLease = await acquireBaleLoopLease(env, 58_000);
        budget.spent += 1;
        // Answer anything already stuck before the slower sync work.
        const before = counter.calls;
        const bale = await drainBalePending(env, cfg, cfg.cfPanelOrigin, deps)
          .catch((e) => ({
            pending: 0, processed: 0, conflict: false, error: String(e),
          }));
        budget.spent += (counter.calls - before)
          + (bale.processed || bale.conflict ? 2 + 2 * bale.processed : 0);
        if (bale.pending || bale.error || bale.conflict) {
          console.log('cron bale drain', JSON.stringify(bale));
        }
      }
      const { results } = await syncBatch(env, undefined, baleOn ? 3 : 5);
      budget.spent += 2 + results.reduce(
        (sum, r) => sum + 3 + r.upstreamCalls, 0);
      if (results.length) {
        console.log('cron sync', results.map((r) =>
          `${r.id.slice(0, 8)}:${r.ok ? 'ok' : r.skipped ? 'skip' : 'err'}(${r.upstreamCalls})`).join(' '));
      }
      if (!cfg) return;
      const monitor = await runMonitor(env, cfg, {
        counter,
        stopService: async (c) => {
          const found = await accountToken(env, c.accountId);
          if (!found?.token) throw new Error('توکن اکانت پیدا نشد');
          await runOp(found.token, 'serviceStop',
            { projectId: c.projectId, serviceId: c.serviceId },
            { calls: 0 });
        },
      }).catch((e) => {
        console.error('cron monitor failed', e instanceof Error ? e.message : String(e));
        return null;
      });
      if (monitor?.evaluated) {
        budget.spent += 5;
        const fresh = await getBotConfig(env).catch(() => cfg);
        budget.spent += 1;
        fresh.cfMonitorLastEvalAt = Date.now();
        Object.assign(cfg, fresh);
        await saveBotConfig(env, cfg).catch(() => undefined);
        budget.spent += 1;
        console.log('cron monitor', JSON.stringify({
          alerts: monitor.alerts, queued: monitor.queued,
          autoStopped: monitor.autoStopped, errors: monitor.autoStopErrors,
        }));
      }
      // Notifications are only queued by a monitor evaluation; drain
      // then, plus a 5-minute sweep for failed-send retries. Skipping
      // the empty-queue SELECT most minutes buys fast-loop probes.
      const cronMinute = new Date(event.scheduledTime).getUTCMinutes();
      if (monitor?.evaluated || cronMinute % 5 === 0) {
        const notifBefore = counter.calls;
        const drained = await drainNotificationQueue(env, cfg, 4, { counter })
          .catch(() => ({ sent: 0, dropped: 0, failed: 0 }));
        budget.spent += 1 + (counter.calls - notifBefore)
          + drained.sent + drained.failed;
        if (drained.sent || drained.failed) {
          console.log('cron notifications', JSON.stringify(drained));
        }
      }
      // Seen-row pruning is housekeeping; hourly is plenty.
      if (new Date(event.scheduledTime).getUTCMinutes() === 0) {
        await pruneBaleSeen(env);
        budget.spent += 1;
      }
      if (baleOn && loopLease && Date.now() < deadlineMs - 3000) {
        const loop = await baleFastLoop(env, cfg, cfg.cfPanelOrigin, deps, {
          deadlineMs,
          intervalMs: 3000,
          budget,
          refreshCfg: () => getBotConfig(env),
        }).catch((e) => {
          console.error('cron bale loop failed',
            e instanceof Error ? e.message : String(e));
          return null;
        });
        if (loop) {
          console.log('cron bale loop', JSON.stringify({
            ...loop, spent: budget.spent,
          }));
        }
      }
    })().catch((e) =>
      console.error('cron failed', e instanceof Error ? e.message : String(e))));
  },
};
