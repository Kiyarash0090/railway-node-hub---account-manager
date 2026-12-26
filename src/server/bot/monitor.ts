/** Periodic monitor: sweeps accounts, diffs service status and credit against
 *  the stored snapshot, and pushes alerts to admin chats. */

import { readBotSettings, readBotMonitorSnapshot, writeBotMonitorSnapshot } from '../stateStore';
import { getAccounts, syncAccount } from './railway';
import { sendNotification } from './router';
import { monitorSyncBackoff } from './monitorBackoff';
import type { BotMonitorSnapshot } from '../../types';

const SERVICE_TRANSITION_COOLDOWN_MS = 30 * 60_000;
const CREDIT_COOLDOWN_MS = 6 * 60 * 60_000;

let monitorTimer: ReturnType<typeof setInterval> | null = null;
/** Reentrancy guard: a tick that outlives the interval (many accounts,
 *  slow Railway) must not overlap the next tick — overlapping ticks
 *  double-synced accounts and double-sent alerts. A skipped tick is
 *  fine: the next interval runs with fresher state anyway. The guard is
 *  module-level, so it also covers restartMonitor racing a running tick. */
let tickRunning = false;
const lastServiceAlert = new Map<string, number>();
const lastCreditAlert = new Map<string, number>();

function defaultThreshold(limit: number): number {
  return Math.max(0.5, limit * 0.1);
}

export function startMonitor(): void {
  if (monitorTimer) return;
  const tick = async () => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await tickOnce();
    } finally {
      tickRunning = false;
    }
  };
  const tickOnce = async () => {
    const cfg = readBotSettings();
    const hasBotToken = !!(cfg?.telegramBotToken || cfg?.baleBotToken);
    if (!cfg?.monitorEnabled || !hasBotToken) return;

    const accounts = getAccounts();
    if (accounts.length === 0) return;

    const threshold = cfg.creditAlertThreshold ?? 0.1;
    const snapshot: BotMonitorSnapshot = {
      services: {},
      credits: {},
      updatedAt: new Date().toISOString(),
    };

    // Bounded bookkeeping: forget backoff/alert state for removed accounts.
    const accountIds = new Set(accounts.map((a) => a.id));
    monitorSyncBackoff.prune(accountIds);
    for (const key of [...lastCreditAlert.keys()]) {
      if (!accountIds.has(key.slice('credit:'.length))) lastCreditAlert.delete(key);
    }
    for (const key of [...lastServiceAlert.keys()]) {
      const accountId = key.split(':')[1];
      if (accountId && !accountIds.has(accountId)) lastServiceAlert.delete(key);
    }

    // Sync up to 2 accounts concurrently. Accounts whose sync keeps
    // failing back off exponentially (5m→10m→20m→40m→60m cap) instead
    // of being retried every tick forever; success or any manual sync
    // resets the schedule. Note: if a token is fixed outside the hub,
    // automatic recovery detection can lag up to the 60m cap — a manual
    // sync detects it instantly.
    const now = Date.now();
    const toSync = accounts.filter((a) => {
      const last = a.lastChecked ? new Date(a.lastChecked).getTime() : 0;
      if (now - last <= 10 * 60_000) return false; // stale = 10min
      return monitorSyncBackoff.canRetry(a.id, now);
    });

    for (let i = 0; i < toSync.length; i += 2) {
      const batch = toSync.slice(i, i + 2);
      await Promise.all(
        batch.map(async (a) => {
          try {
            const synced = await syncAccount(a.id, { monitor: true });
            // syncAccount returns null when Railway is unreachable.
            if (synced) monitorSyncBackoff.recordSuccess(a.id);
            else monitorSyncBackoff.recordFailure(a.id);
          } catch {
            monitorSyncBackoff.recordFailure(a.id);
          }
        })
      );
    }

    const prev = readBotMonitorSnapshot();

    // Credit/budget and service-transition evaluation runs for EVERY
    // account on every tick, backed-off ones included, on last known
    // data — sync backoff must not delay budget alerts beyond the
    // staleness the failed sync already implies.
    for (const account of getAccounts()) {
      // Credit check
      const remaining = account.creditRemaining;
      const limit = account.creditLimit;
      const creditKey = `credit:${account.id}`;
      snapshot.credits[account.id] = { remaining, limit };

      const isLow = remaining <= defaultThreshold(limit) || remaining <= limit * threshold;
      if (isLow) {
        const last = lastCreditAlert.get(creditKey) || 0;
        if (Date.now() - last > CREDIT_COOLDOWN_MS) {
          lastCreditAlert.set(creditKey, Date.now());
          sendNotification(
            cfg,
            `⚠️ اعتبار کم — ${account.name}`,
            `باقی‌مانده: ${remaining.toFixed(2)}$ از ${limit.toFixed(2)}$`,
            'warning'
          );
        }
      }

      // Service status transitions
      for (const p of account.projects || []) {
        for (const s of p.services || []) {
          const svcKey = `svc:${account.id}:${s.id}`;
          const currentStatus = s.status || '';
          snapshot.services[svcKey] = {
            status: currentStatus,
            deploymentId: s.latestDeploymentId || null,
          };

          const prevStatus = prev?.services[svcKey]?.status;
          if (!prevStatus || prevStatus === currentStatus) continue;

          const isWorse =
            currentStatus === 'crashed' ||
            currentStatus === 'stopped' ||
            currentStatus === 'deploying';
          const isBetter = currentStatus === 'healthy';

          if ((isWorse || isBetter) && (prevStatus !== currentStatus)) {
            const last = lastServiceAlert.get(svcKey) || 0;
            if (Date.now() - last > SERVICE_TRANSITION_COOLDOWN_MS) {
              lastServiceAlert.set(svcKey, Date.now());
              const sev: 'info' | 'warning' | 'critical' = isWorse ? 'warning' : 'info';
              sendNotification(
                cfg,
                `${isWorse ? '⚠️' : '✅'} وضعیت سرویس — ${account.name}`,
                `سرویس ${s.name} از ${prevStatus} به ${currentStatus} تغییر کرد`,
                sev
              );
            }
          }
        }
      }
    }

    // Bounded bookkeeping, part 2: forget alert cooldowns for services that
    // no longer exist (deleted service in a surviving account) and entries
    // already past their cooldown, which can never suppress anything again.
    const pruneNow = Date.now();
    for (const [key, at] of lastServiceAlert) {
      if (!(key in snapshot.services) || pruneNow - at > SERVICE_TRANSITION_COOLDOWN_MS) {
        lastServiceAlert.delete(key);
      }
    }
    for (const [key, at] of lastCreditAlert) {
      if (pruneNow - at > CREDIT_COOLDOWN_MS) lastCreditAlert.delete(key);
    }

    writeBotMonitorSnapshot(snapshot);
  };

  const interval = (() => {
    const cfg = readBotSettings();
    const min = cfg?.monitorIntervalMinutes || 5;
    return Math.max(1, min) * 60_000;
  })();

  monitorTimer = setInterval(() => {
    tick().catch((err) => console.error('[monitor] tick failed', err));
  }, interval);

  // Run once immediately
  tick().catch((err) => console.error('[monitor] initial tick failed', err));
}

export function isMonitorRunning(): boolean {
  return monitorTimer !== null;
}

export function stopMonitor(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  lastServiceAlert.clear();
  lastCreditAlert.clear();
  // monitorSyncBackoff deliberately survives stop/start: restarting the
  // bot or saving settings must not reset a failing account to
  // retry-every-tick. Success/manual sync resets it.
}

export function restartMonitor(): void {
  stopMonitor();
  startMonitor();
}