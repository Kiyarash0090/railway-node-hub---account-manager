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
import { startMonitor, stopMonitor } from './monitor';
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

  if (cfg.monitorEnabled) {
    startMonitor();
  }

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

/** Start the bot (dual polling loops + monitor) if config is valid.
 *  Returns whether a start was accepted; the start itself is serialized
 *  behind any stop/restart already in flight. */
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
 *  config, as one serialized operation. Fire-and-forget for callers. */
export function restartBot(): void {
  void enqueueLifecycle(async () => {
    await stopBotLocked();
    await startBotLocked();
    // Preserve the old restart path's monitor semantics: it (re)started the
    // monitor whenever configured, even if both platform loops are disabled
    // (monitor syncs still keep account state fresh; alerts respect the
    // platform toggles). startMonitor is idempotent and re-reads the
    // interval, so this also covers interval changes. Boot-time startBot
    // deliberately does not do this, as before.
    const cfg = readBotSettings();
    const hasAnyPlatform =
      (!!cfg?.telegramBotToken && !!cfg?.telegramChatId) ||
      (!!cfg?.baleBotToken && !!cfg?.baleChatId);
    if (hasAnyPlatform && cfg?.botEnabled !== false && cfg?.monitorEnabled) {
      startMonitor();
    }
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
