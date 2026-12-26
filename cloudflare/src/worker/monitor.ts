// Budget monitor (Phase 4): evaluated on the minute cron from cached
// sync data — no extra Railway calls for evaluation. Mirrors the
// Railway version's monitor: low-credit alert (6h cooldown), service
// status transitions (30m cooldown), snapshot diffing. Differences:
// alerts are recorded in D1 (Home attention) even when no bot is
// enabled; notifications queue in D1 and send only via a CF bot the
// user explicitly enabled; auto-stop is behind its own CF gate
// (default OFF) because the Railway version has no auto-stop and a
// restored config must never stop real services by itself.

import {
  adminChatIdsFor, botEnabled, botToken,
  type BotConfig, type BotPlatform, type ConfigEnv,
} from './config.ts';
import { sendMessage, type BotCallCounter, type FetchFn } from './botapi.ts';

export const CREDIT_COOLDOWN_MS = 6 * 60 * 60_000;
export const SERVICE_COOLDOWN_MS = 30 * 60_000;
export const MAX_AUTOSTOP_PER_RUN = 3;
export const MAX_NOTIFICATIONS_QUEUED = 20;

export interface MonitorService {
  id: string; name: string; status: string; latestDeploymentId?: string;
}
export interface MonitorProject { id: string; name: string; services: MonitorService[] }
export interface MonitorAccount {
  id: string; name: string;
  creditRemaining: number; creditLimit: number;
  projects: MonitorProject[];
}

export interface MonitorState {
  credit: Record<string, { low: boolean; alertedAt: number; autoStoppedAt: number }>;
  services: Record<string, { status: string; alertedAt: number }>;
}

export const emptyMonitorState = (): MonitorState => ({ credit: {}, services: {} });

export interface PlannedAlert {
  dedupKey: string; title: string; message: string;
  severity: 'info' | 'warning' | 'critical';
  accountId: string; accountName: string;
}
export interface AutoStopCandidate {
  accountId: string; accountName: string;
  projectId: string; serviceId: string; serviceName: string;
}
export interface MonitorPlan {
  alerts: PlannedAlert[];
  notifications: string[];
  autoStop: AutoStopCandidate[];
  resolvedKeys: string[];
  state: MonitorState;
}

export function isLowCredit(remaining: number, limit: number, threshold: number): boolean {
  if (!(limit > 0)) return false;
  return remaining <= Math.max(0.5, limit * 0.1) || remaining <= limit * threshold;
}

const money = (n: number) => `$${Math.max(0, n).toFixed(2)}`;

/** Pure evaluation: accounts + previous state -> alerts/notifications/
 *  auto-stop candidates + next state. No I/O, stub-tested. */
export function planMonitor(
  accounts: MonitorAccount[],
  opts: { threshold: number; autoStopEnabled: boolean },
  prev: MonitorState,
  nowMs: number,
): MonitorPlan {
  const state: MonitorState = {
    credit: { ...prev.credit },
    services: {},
  };
  const alerts: PlannedAlert[] = [];
  const notifications: string[] = [];
  const autoStop: AutoStopCandidate[] = [];
  const resolvedKeys: string[] = [];
  const liveAccountIds = new Set(accounts.map((a) => a.id));

  for (const account of accounts) {
    const key = `credit:${account.id}`;
    const before = prev.credit[account.id] || { low: false, alertedAt: 0, autoStoppedAt: 0 };
    const low = isLowCredit(account.creditRemaining, account.creditLimit, opts.threshold);
    const entry = { ...before, low };

    if (low && nowMs - before.alertedAt > CREDIT_COOLDOWN_MS) {
      entry.alertedAt = nowMs;
      const title = `⚠️ اعتبار کم — ${account.name}`;
      const message = `باقی‌مانده: ${money(account.creditRemaining)} از ${money(account.creditLimit)}`;
      alerts.push({
        dedupKey: key, title, message, severity: 'warning',
        accountId: account.id, accountName: account.name,
      });
      notifications.push(`${title}\n${message}`);
    }
    if (!low && before.low) {
      // Recovery: clear the episode so a future dip alerts immediately,
      // and mark the open alert rows resolved.
      entry.alertedAt = 0;
      entry.autoStoppedAt = 0;
      resolvedKeys.push(key);
      alerts.push({
        dedupKey: `${key}:recovered`, title: `✅ اعتبار برگشت — ${account.name}`,
        message: `باقی‌مانده: ${money(account.creditRemaining)} از ${money(account.creditLimit)}`,
        severity: 'info', accountId: account.id, accountName: account.name,
      });
      notifications.push(`✅ اعتبار برگشت — ${account.name}\nباقی‌مانده: ${money(account.creditRemaining)} از ${money(account.creditLimit)}`);
    }

    // Auto-stop: gate OFF (default) => never planned, whatever the
    // restored config says. Once per low-credit episode, capped per run.
    if (opts.autoStopEnabled && low && !before.autoStoppedAt) {
      const healthy: AutoStopCandidate[] = [];
      for (const p of account.projects) {
        for (const s of p.services) {
          if (s.status === 'healthy') {
            healthy.push({
              accountId: account.id, accountName: account.name,
              projectId: p.id, serviceId: s.id, serviceName: s.name,
            });
          }
        }
      }
      if (healthy.length) {
        const room = Math.max(0, MAX_AUTOSTOP_PER_RUN - autoStop.length);
        if (room > 0) {
          autoStop.push(...healthy.slice(0, room));
          if (healthy.length <= room) entry.autoStoppedAt = nowMs;
        }
      }
    }
    state.credit[account.id] = entry;

    for (const p of account.projects) {
      for (const s of p.services) {
        const svcKey = `svc:${account.id}:${s.id}`;
        const prevSvc = prev.services[svcKey];
        const current = s.status || '';
        state.services[svcKey] = {
          status: current, alertedAt: prevSvc?.alertedAt || 0,
        };
        if (!prevSvc || prevSvc.status === current) continue;
        const isWorse = current === 'crashed' || current === 'stopped'
          || current === 'deploying';
        const isBetter = current === 'healthy';
        if (!isWorse && !isBetter) continue;
        if (nowMs - (prevSvc.alertedAt || 0) <= SERVICE_COOLDOWN_MS) continue;
        state.services[svcKey].alertedAt = nowMs;
        const title = `${isWorse ? '⚠️' : '✅'} وضعیت سرویس — ${account.name}`;
        const message = `سرویس ${s.name} از ${prevSvc.status} به ${current} تغییر کرد`;
        alerts.push({
          dedupKey: svcKey, title, message,
          severity: isWorse ? 'warning' : 'info',
          accountId: account.id, accountName: account.name,
        });
        notifications.push(`${title}\n${message}`);
      }
    }
  }

  // Forget removed accounts' credit episodes.
  for (const id of Object.keys(state.credit)) {
    if (!liveAccountIds.has(id)) delete state.credit[id];
  }
  return { alerts, notifications, autoStop, resolvedKeys, state };
}

// --- D1 execution -----------------------------------------------------------

export interface MonitorRunResult {
  evaluated: boolean;
  reason?: string;
  alerts: number;
  queued: number;
  autoStopped: string[];
  autoStopErrors: string[];
}

async function loadMonitorAccounts(env: ConfigEnv): Promise<MonitorAccount[]> {
  const [accounts, cache] = await Promise.all([
    env.DB.prepare(
      'SELECT id, name, credit_remaining, credit_limit FROM accounts ORDER BY sort_order, created_at',
    ).all<any>(),
    env.DB.prepare('SELECT account_id, payload FROM sync_cache').all<any>(),
  ]);
  const projectsBy = new Map<string, MonitorProject[]>();
  for (const row of cache.results) {
    try {
      const payload = JSON.parse(row.payload);
      if (Array.isArray(payload?.projects)) projectsBy.set(row.account_id, payload.projects);
    } catch { /* skip */ }
  }
  return accounts.results.map((a: any) => ({
    id: a.id, name: a.name,
    creditRemaining: a.credit_remaining, creditLimit: a.credit_limit,
    projects: (projectsBy.get(a.id) || []).map((p: any) => ({
      id: p.id, name: p.name,
      services: Array.isArray(p.services) ? p.services : [],
    })),
  }));
}

async function loadMonitorState(env: ConfigEnv): Promise<MonitorState> {
  const row = await env.DB.prepare(
    "SELECT value FROM monitor_state WHERE key = 'snapshot'",
  ).first<{ value: string }>().catch(() => null);
  if (!row) return emptyMonitorState();
  try {
    const parsed = JSON.parse(row.value);
    return {
      credit: parsed?.credit && typeof parsed.credit === 'object' ? parsed.credit : {},
      services: parsed?.services && typeof parsed.services === 'object' ? parsed.services : {},
    };
  } catch { return emptyMonitorState(); }
}

/** Queue notification texts for every CF-enabled bot's admin chats.
 *  Nothing is queued when notifications are off or no CF bot is on. */
export function notificationTargets(cfg: BotConfig): { platform: BotPlatform; chatId: string }[] {
  if (!cfg.notificationsEnabled) return [];
  const out: { platform: BotPlatform; chatId: string }[] = [];
  for (const platform of ['telegram', 'bale'] as BotPlatform[]) {
    if (!botEnabled(cfg, platform) || !botToken(cfg, platform)) continue;
    for (const chatId of adminChatIdsFor(cfg, platform)) out.push({ platform, chatId });
  }
  return out;
}

export async function queueNotifications(
  env: ConfigEnv, cfg: BotConfig, texts: string[], nowMs: number,
): Promise<number> {
  const targets = notificationTargets(cfg);
  if (!targets.length || !texts.length) return 0;
  const stmts: D1PreparedStatement[] = [];
  for (const text of texts) {
    for (const t of targets) {
      if (stmts.length >= MAX_NOTIFICATIONS_QUEUED) break;
      stmts.push(env.DB.prepare(
        'INSERT INTO notification_queue (id, platform, chat_id, text, created_at, attempts, next_at) VALUES (?, ?, ?, ?, ?, 0, 0)',
      ).bind(crypto.randomUUID(), t.platform, t.chatId, text.slice(0, 4096), nowMs));
    }
    if (stmts.length >= MAX_NOTIFICATIONS_QUEUED) break;
  }
  if (stmts.length) await env.DB.batch(stmts);
  return stmts.length;
}

/** Send up to `cap` queued notifications. Failures back off; rows for a
 *  platform whose CF bot was since disabled are dropped, not sent. */
export async function drainNotificationQueue(
  env: ConfigEnv, cfg: BotConfig, cap: number,
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter } = {},
): Promise<{ sent: number; dropped: number; failed: number }> {
  const nowMs = Date.now();
  const rows = await env.DB.prepare(
    'SELECT id, platform, chat_id, text, attempts FROM notification_queue WHERE next_at <= ? ORDER BY created_at LIMIT ?',
  ).bind(nowMs, cap).all<any>().catch(() => ({ results: [] as any[] }));
  let sent = 0, dropped = 0, failed = 0;
  for (const row of rows.results) {
    const platform = row.platform as BotPlatform;
    if (!botEnabled(cfg, platform) || !botToken(cfg, platform)) {
      await env.DB.prepare('DELETE FROM notification_queue WHERE id = ?')
        .bind(row.id).run().catch(() => undefined);
      dropped++;
      continue;
    }
    try {
      await sendMessage(platform, botToken(cfg, platform), row.chat_id, row.text, undefined, opts);
      await env.DB.prepare('DELETE FROM notification_queue WHERE id = ?')
        .bind(row.id).run().catch(() => undefined);
      sent++;
    } catch {
      failed++;
      const attempts = (row.attempts || 0) + 1;
      if (attempts >= 5) {
        await env.DB.prepare('DELETE FROM notification_queue WHERE id = ?')
          .bind(row.id).run().catch(() => undefined);
      } else {
        await env.DB.prepare(
          'UPDATE notification_queue SET attempts = ?, next_at = ? WHERE id = ?',
        ).bind(attempts, nowMs + attempts * 5 * 60_000, row.id).run().catch(() => undefined);
      }
    }
  }
  return { sent, dropped, failed };
}

export interface MonitorDeps {
  /** Execute one auto-stop; injected so tests prove the gate. */
  stopService?: (c: AutoStopCandidate) => Promise<void>;
  fetchFn?: FetchFn;
  counter?: BotCallCounter;
  nowMs?: number;
  force?: boolean;
}

export async function runMonitor(
  env: ConfigEnv, cfg: BotConfig, deps: MonitorDeps = {},
): Promise<MonitorRunResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const idle: MonitorRunResult = {
    evaluated: false, alerts: 0, queued: 0, autoStopped: [], autoStopErrors: [],
  };
  if (!cfg.cfMonitorEnabled) return { ...idle, reason: 'monitor-off' };
  const intervalMs = Math.max(1, cfg.monitorIntervalMinutes || 5) * 60_000;
  if (!deps.force && cfg.cfMonitorLastEvalAt
    && nowMs - cfg.cfMonitorLastEvalAt < intervalMs) {
    return { ...idle, reason: 'interval' };
  }

  const [accounts, prev] = await Promise.all([
    loadMonitorAccounts(env), loadMonitorState(env),
  ]);
  const plan = planMonitor(accounts, {
    threshold: cfg.creditAlertThreshold,
    autoStopEnabled: cfg.cfAutoStopEnabled,
  }, prev, nowMs);

  const ts = new Date(nowMs).toISOString();
  const stmts: D1PreparedStatement[] = [];
  for (const a of plan.alerts) {
    stmts.push(env.DB.prepare(
      `INSERT INTO alerts (id, timestamp, title, message, severity, account_id, account_name, dedup_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), ts, a.title, a.message, a.severity,
      a.accountId, a.accountName, a.dedupKey));
  }
  for (const key of plan.resolvedKeys) {
    stmts.push(env.DB.prepare(
      'UPDATE alerts SET resolved_at = ? WHERE dedup_key = ? AND resolved_at IS NULL',
    ).bind(ts, key));
  }
  stmts.push(env.DB.prepare(
    `INSERT INTO monitor_state (key, value, updated_at) VALUES ('snapshot', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(JSON.stringify(plan.state), ts));
  await env.DB.batch(stmts);

  const queued = await queueNotifications(env, cfg, plan.notifications, nowMs)
    .catch(() => 0);

  const autoStopped: string[] = [];
  const autoStopErrors: string[] = [];
  if (plan.autoStop.length && deps.stopService) {
    for (const c of plan.autoStop) {
      try {
        await deps.stopService(c);
        autoStopped.push(`${c.accountName}/${c.serviceName}`);
      } catch (e) {
        autoStopErrors.push(
          `${c.accountName}/${c.serviceName}: ${e instanceof Error ? e.message : 'خطا'}`);
      }
    }
    if (autoStopped.length) {
      const text = `⏸ توقف خودکار به‌خاطر اعتبار کم:\n${autoStopped.join('\n')}`;
      await queueNotifications(env, cfg, [text], nowMs).catch(() => 0);
      await env.DB.prepare(
        `INSERT INTO alerts (id, timestamp, title, message, severity, account_id, account_name, dedup_key)
         VALUES (?, ?, ?, ?, 'critical', ?, ?, ?)`,
      ).bind(crypto.randomUUID(), ts, '⏸ توقف خودکار سرویس‌ها', text,
        plan.autoStop[0].accountId, plan.autoStop[0].accountName,
        `autostop:${plan.autoStop[0].accountId}`).run().catch(() => undefined);
    }
  }

  return {
    evaluated: true, alerts: plan.alerts.length, queued,
    autoStopped, autoStopErrors,
  };
}
