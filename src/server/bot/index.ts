/** Bot lifecycle: start/stop/restart dual polling loops (Telegram + Bale) and monitor.
 *
 *  Phase 5: lifecycle operations are serialized on a promise chain and stop
 *  actually stops — the long-poll is aborted and the old loops are awaited
 *  before new ones start. Previously restart bumped a generation counter and
 *  immediately started fresh loops while the old ones could still be inside
 *  a 25s getUpdates (duplicate polling → Telegram 409 conflicts, possible
 *  double dispatch) or a minutes-long deploy dispatch. Rapid settings
 *  toggles now queue up and settle into exactly one loop per platform; a
 *  restart requested during a long dispatch completes after that dispatch
 *  finishes (the settings save itself still returns immediately). */

import { randomBytes } from 'node:crypto';
import { setInternalBotSecret, getInternalBotSecret } from '../auth';
import { readBotSettings } from '../stateStore';
import { runPollingLoop, sendNotification } from './router';
import { startMonitor, stopMonitor, isMonitorRunning } from './monitor';
import { setBotPort } from './railway';
import type { TelegramConfig } from '../../types';

interface ActiveBot {
  generation: number;
  controller: AbortController;
  loops: Promise<void>[];
}

let active: ActiveBot | null = null;
let pollLoopGeneration = 0;
/** Serializes start/stop/restart so they can never overlap. */
let lifecycleChain: Promise<void> = Promise.resolve();

/** Idle data-refresh suspension: the Telegram/Bale bots, when enabled in
 *  the panel, poll ALWAYS (boot included, presence or not) so they stay
 *  responsive. Only periodic data refreshing — the budget monitor's
 *  account sync — sleeps: it runs while a client is present in the app
 *  (heartbeat every 30s while open/visible; authenticated browser API
 *  requests also count) and stops after 5 minutes without presence.
 *  Bot commands do not count as presence and do not resume the monitor;
 *  their own on-demand fetches still work. Consequence: always-on
 *  polling emits outbound traffic forever, so Railway Serverless will
 *  NOT sleep this service — what stops is the monitor's sync call
 *  volume, not compute. At boot the monitor waits for first presence. */
const IDLE_GRACE_MS = (() => {
  const sec = Number(process.env.HUB_IDLE_SUSPEND_SECONDS);
  return Number.isFinite(sec) && sec >= 1 ? sec * 1000 : 300_000;
})();
let lastPresenceAt = 0;
let dataRefreshSuspended = true;
let idleChecker: ReturnType<typeof setInterval> | null = null;

function presenceFresh(): boolean {
  return lastPresenceAt > 0 && Date.now() - lastPresenceAt < IDLE_GRACE_MS;
}

export function getIdleStatus(): {
  suspended: boolean;
  botRunning: boolean;
  monitorRunning: boolean;
  lastPresenceAt: number | null;
  graceSeconds: number;
} {
  return {
    // suspended = periodic data refresh (budget monitor) is asleep.
    // It says nothing about the bots, which poll regardless.
    suspended: dataRefreshSuspended,
    botRunning: active !== null,
    monitorRunning: isMonitorRunning(),
    lastPresenceAt: lastPresenceAt || null,
    graceSeconds: Math.round(IDLE_GRACE_MS / 1000),
  };
}

export function setPort(port: number): void {
  setBotPort(port);
}

/** Create the per-process secret and inject it into the auth guard. */
export function initInternalSecret(): string {
  const secret = randomBytes(32).toString('hex');
  setInternalBotSecret(secret);
  return secret;
}

export function getSecret(): string | null {
  return getInternalBotSecret();
}

export function getPollLoopGeneration(): number {
  return pollLoopGeneration;
}

function enqueueLifecycle(op: () => Promise<void>): Promise<void> {
  const run = lifecycleChain.then(op, op);
  // Keep the chain alive across a failed operation; the failure itself is
  // reported to whoever awaited this specific operation.
  lifecycleChain = run.catch(() => {});
  return run;
}

async function startBotLocked(): Promise<boolean> {
  if (active) return true;
  const cfg = readBotSettings();
  const hasTelegram = !!cfg?.telegramBotToken && !!cfg?.telegramChatId && cfg?.telegramEnabled !== false;
  const hasBale = !!cfg?.baleBotToken && !!cfg?.baleChatId && cfg?.baleEnabled !== false;

  if (!hasTelegram && !hasBale) return false;
  if (cfg.botEnabled === false) return false;

  const generation = ++pollLoopGeneration;
  const controller = new AbortController();
  const loops: Promise<void>[] = [];

  if (hasTelegram) {
    loops.push(
      runPollingLoop(cfg, 'telegram', controller.signal).catch((err) => {
        console.error('[bot:telegram] polling loop crashed', err);
      })
    );
  }
  if (hasBale) {
    loops.push(
      runPollingLoop(cfg, 'bale', controller.signal).catch((err) => {
        console.error('[bot:bale] polling loop crashed', err);
      })
    );
  }

  active = { generation, controller, loops };

  console.log('[bot] started', { telegram: hasTelegram, bale: hasBale });
  return true;
}

async function stopBotLocked(): Promise<void> {
  const current = active;
  active = null;
  ++pollLoopGeneration;
  stopMonitor();
  if (!current) return;
  // Abort interrupts the long-poll/sleeps; an in-flight dispatch (e.g. a
  // deploy wait) runs to completion before the loop exits, and we await it
  // so a following start can never poll alongside the old loop.
  current.controller.abort();
  await Promise.allSettled(current.loops);
  console.log('[bot] stopped');
}

/** Start the budget monitor if configured AND a client is present.
 *  The monitor also runs when both platform loops are toggled off but a
 *  platform is configured (monitor syncs keep account state fresh;
 *  alerts respect the platform toggles) — same semantics the config-save
 *  restart always had. Presence is the only new gate. */
function startMonitorIfPresent(): void {
  if (!presenceFresh()) return;
  const cfg = readBotSettings();
  const hasAnyPlatform =
    (!!cfg?.telegramBotToken && !!cfg?.telegramChatId) ||
    (!!cfg?.baleBotToken && !!cfg?.baleChatId);
  if (hasAnyPlatform && cfg?.botEnabled !== false && cfg?.monitorEnabled) {
    startMonitor();
  }
}

/** Record client presence; resumes data refreshing if it was
 *  idle-suspended. Called from the authenticated-API middleware and the
 *  client heartbeat — never for internal bot loopback calls, health
 *  checks, or bot commands. */
export function notePresence(): void {
  lastPresenceAt = Date.now();
  if (dataRefreshSuspended) {
    dataRefreshSuspended = false;
    console.log('[idle] client present — resuming data refresh (monitor)');
    startMonitorIfPresent();
  }
}

/** Start the idle checker. In-process timer only: no outbound traffic,
 *  no state writes, unref'd so it never keeps the process alive. It
 *  stops only the monitor; bot polling is never suspended. A monitor
 *  tick already running finishes, but no further ticks are scheduled. */
export function initIdleSuspension(): void {
  if (idleChecker) return;
  idleChecker = setInterval(() => {
    if (!dataRefreshSuspended && !presenceFresh()) {
      dataRefreshSuspended = true;
      console.log(
        `[idle] no client for ${Math.round(IDLE_GRACE_MS / 1000)}s — data refresh (monitor) sleeping; bots keep polling`
      );
      stopMonitor();
    }
  }, 5_000);
  idleChecker.unref?.();
}

/** Start the bot polling loops if enabled in the panel. Always-on:
 *  no presence required, including at boot. The monitor is separate
 *  and presence-gated (see notePresence/startMonitorIfPresent). */
export function startBot(): boolean {
  const cfg = readBotSettings();
  const hasTelegram = !!cfg?.telegramBotToken && !!cfg?.telegramChatId && cfg?.telegramEnabled !== false;
  const hasBale = !!cfg?.baleBotToken && !!cfg?.baleChatId && cfg?.baleEnabled !== false;
  if ((!hasTelegram && !hasBale) || cfg?.botEnabled === false) return false;
  void enqueueLifecycle(async () => {
    await startBotLocked();
  });
  return true;
}

/** Stop the bot cleanly. Resolves once the polling loops have exited. */
export function stopBot(): Promise<void> {
  return enqueueLifecycle(stopBotLocked);
}

/** Restart after a config change: stop (awaited) then start with fresh
 *  config, as one serialized operation. Fire-and-forget for callers.
 *  Polling restarts unconditionally (if still enabled); the monitor
 *  restarts only if a client is present — otherwise the new config
 *  applies when presence resumes data refreshing. */
export function restartBot(): void {
  void enqueueLifecycle(async () => {
    await stopBotLocked();
    await startBotLocked();
    startMonitorIfPresent();
  });
}

/** Convenience for server.ts: notify all admins of an event on both platforms. */
export function notifyAdmins(
  title: string,
  message: string,
  severity: 'info' | 'warning' | 'critical' = 'info'
): void {
  const cfg = readBotSettings();
  const promises: Promise<void>[] = [];

  if (cfg?.telegramBotToken) {
    promises.push(
      sendNotification(cfg, title, message, severity, 'telegram').catch((err) => {
        console.error('[bot:telegram] notify failed', err);
      })
    );
  }

  if (cfg?.baleBotToken) {
    promises.push(
      sendNotification(cfg, title, message, severity, 'bale').catch((err) => {
        console.error('[bot:bale] notify failed', err);
      })
    );
  }

  if (promises.length > 0) {
    Promise.all(promises).catch(() => {});
  }
}
