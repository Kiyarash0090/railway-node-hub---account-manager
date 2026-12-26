import fs from 'fs';
import path from 'path';
import type { BotMonitorSnapshot, TelegramConfig } from '../types';
import { countStateWrite } from './metrics';

export interface HubState {
  accounts: unknown[];
  alerts: unknown[];
  updatedAt: string | null;
}

/** Authoritative in-process state cache (single-process deployment).
 *
 *  The JSON file on the volume is now a write-through snapshot of `cache`,
 *  not something re-read and re-parsed on every request. All writers mutate
 *  the cache synchronously (so no two writers can interleave mid-update in
 *  Node's single thread; `mutateState` additionally serializes bot mutations
 *  against each other through its mutex), then schedule a coalesced async
 *  atomic write (tmp + rename, compact JSON). A burst of writes — e.g. a
 *  32-account sync sweep plus bot offset saves — collapses into one disk
 *  write ~100ms later instead of one full pretty-printed rewrite per call.
 *
 *  Durability: `flushState()` is awaited on SIGTERM/SIGINT (see server.ts),
 *  and restore/backup paths flush synchronously, so the only loss window is
 *  a hard crash within ~100ms of a write. External edits to the state file
 *  while the process runs are NOT picked up — the cache is authoritative.
 *  Old pretty-printed files load unchanged (plain JSON.parse). */
let cache: Record<string, unknown> | null = null;
let loadedForPath: string | null = null;
let loadFailed = false;

/** Strip per-service envVars values from an accounts array in place.
 *  Variable values are fetched lazily from Railway when a variables view
 *  opens (Phase 2); they must not accumulate in persisted state, where they
 *  were a stale copy of every secret on the volume. Old state files and old
 *  backups may still carry them — they are dropped on load/write/restore
 *  and re-fetched on demand. Returns true when anything was stripped. */
export function stripEnvVarsFromAccounts(accounts: unknown): boolean {
  if (!Array.isArray(accounts)) return false;
  let stripped = false;
  for (const acc of accounts as any[]) {
    for (const proj of acc?.projects || []) {
      for (const srv of proj?.services || []) {
        if (srv && typeof srv === 'object' && srv.envVars && Object.keys(srv.envVars).length > 0) {
          srv.envVars = {};
          stripped = true;
        }
      }
    }
  }
  return stripped;
}


export function stateFilePath(): string {
  return process.env.STATE_FILE_PATH || path.resolve(process.cwd(), 'data', 'hub-state.json');
}

function ensureLoaded(): Record<string, unknown> | null {
  const file = stateFilePath();
  if (loadedForPath === file) return cache;
  loadedForPath = file;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('state file is not a JSON object');
    }
    cache = data as Record<string, unknown>;
    loadFailed = false;
    // Old state may carry synced envVars secrets: drop them from the cache
    // and rewrite the file once so they do not linger on the volume.
    if (stripEnvVarsFromAccounts(cache.accounts)) schedulePersist();
  } catch {
    cache = null;
    // Distinguish "no file yet" (fresh install) from "file exists but is
    // unreadable" — the latter must surface as an error, never as an empty
    // state the client would save back over the real data.
    loadFailed = fs.existsSync(file);
  }
  return cache;
}

/** True when a state file exists on disk but could not be parsed at load. */
export function stateFileUnreadable(): boolean {
  ensureLoaded();
  return loadFailed && cache === null;
}

/* ------------------------------------------------------------ persistence */

let dirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let writing: Promise<void> | null = null;
/** Monotonic snapshot generation: an older async write must never rename
 *  over a newer snapshot that a synchronous flush already landed. */
let writeGen = 0;
let renamedGen = 0;
let tmpSeq = 0;

function tmpPath(file: string): string {
  return `${file}.tmp.${process.pid}.${++tmpSeq}`;
}

function schedulePersist(): void {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushState();
  }, 100);
  // A pending state write alone must not keep the process alive.
  flushTimer.unref?.();
}

async function writeSnapshotAsync(gen: number, text: string): Promise<void> {
  const file = stateFilePath();
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = tmpPath(file);
  await fs.promises.writeFile(tmp, text, { mode: 0o600 });
  if (gen < renamedGen) {
    // A newer snapshot already landed (sync flush) — discard this stale one.
    await fs.promises.unlink(tmp).catch(() => {});
    return;
  }
  await fs.promises.rename(tmp, file);
  renamedGen = gen;
}

/** Flush any pending coalesced write to disk now (async). */
export function flushState(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (writing) return writing;
  if (!dirty) return Promise.resolve();
  writing = (async () => {
    while (dirty) {
      dirty = false;
      const gen = ++writeGen;
      // Stringify at flush time so the snapshot is the latest cache state;
      // mutations during the write re-mark dirty and loop once more.
      const text = JSON.stringify(cache ?? {});
      countStateWrite();
      await writeSnapshotAsync(gen, text);
    }
  })()
    .catch((err) => {
      console.error('Failed to persist hub state:', err);
    })
    .finally(() => {
      writing = null;
      if (dirty) schedulePersist();
    });
  return writing;
}

/** Synchronous flush for paths that must be durable before returning
 *  (restore, backup download) and as a shutdown fallback. */
export function flushStateSync(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!dirty) return;
  dirty = false;
  const gen = ++writeGen;
  const file = stateFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tmpPath(file);
  fs.writeFileSync(tmp, JSON.stringify(cache ?? {}), { mode: 0o600 });
  fs.renameSync(tmp, file);
  renamedGen = gen;
  countStateWrite();
}

/** Replace the cache wholesale and schedule the write-through. */
function commit(next: Record<string, unknown>): void {
  // No writer (web PUT, bot mutation, restore) may persist variable values.
  stripEnvVarsFromAccounts(next.accounts);
  cache = next;
  loadedForPath = stateFilePath();
  loadFailed = false;
  schedulePersist();
}

/* ------------------------------------------------------------------ reads */

/** Raw state object (no field filtering). Returns the authoritative cache
 *  reference — callers must treat it as READ-ONLY and go through a writer
 *  (writeState / mutateState / writeTelegram / ...) to change anything. */
export function readRawState(): Record<string, unknown> | null {
  return ensureLoaded();
}

export function readState(): HubState | null {
  const data = ensureLoaded();
  if (!data) return null;
  return {
    accounts: Array.isArray(data.accounts) ? data.accounts : [],
    alerts: Array.isArray(data.alerts) ? data.alerts : [],
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
  };
}

function isTelegramConfig(value: unknown): value is TelegramConfig {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  // Support both Telegram and Bale configurations
  const hasTelegram = typeof v.telegramBotToken === 'string' && typeof v.telegramChatId === 'string';
  const hasBale = typeof v.baleBotToken === 'string' && typeof v.baleChatId === 'string';
  return hasTelegram || hasBale;
}

export function readTelegram(): TelegramConfig | null {
  const data = ensureLoaded();
  if (!data || !isTelegramConfig(data.telegram)) return null;
  return data.telegram;
}

export function readStateVersion(): string | null {
  const data = ensureLoaded();
  return typeof data?.updatedAt === 'string' ? data.updatedAt : null;
}

export function readBotSettings(): TelegramConfig | null {
  return readTelegram();
}

export function readBotMonitorSnapshot(): BotMonitorSnapshot | null {
  const data = ensureLoaded();
  if (!data || !data.botMonitor || typeof data.botMonitor !== 'object') return null;
  return data.botMonitor as BotMonitorSnapshot;
}

/* ----------------------------------------------------------------- writes */

/** In-process mutex so bot mutations never clobber each other. `fn` receives
 *  a deep copy of the raw state and returns the mutated `accounts` array (or
 *  the full object / nothing); the result becomes the new cache under the
 *  lock. When the lock is free the body runs synchronously, so call order
 *  vs. the synchronous writers below is preserved. */
let lockHeld = false;
const lockWaiters: Array<() => void> = [];

export async function mutateState<T>(fn: (raw: Record<string, unknown>) => T): Promise<T> {
  if (lockHeld) {
    await new Promise<void>((resolve) => lockWaiters.push(resolve));
    // Lock ownership was handed to us by the previous holder's release.
  } else {
    lockHeld = true;
  }
  try {
    const raw = structuredClone(ensureLoaded() || {}) as Record<string, unknown>;
    const result = fn(raw);
    // fn may mutate raw.accounts in place (like syncAccount) or return a new
    // accounts array (like addAccountFromToken / updateAccountTags /
    // deleteAccount). Persist whichever accounts array ended up current.
    if (Array.isArray(result)) raw.accounts = result;
    raw.updatedAt = new Date().toISOString();
    commit(raw);
    return result;
  } finally {
    const next = lockWaiters.shift();
    if (next) next();
    else lockHeld = false;
  }
}

export function writeState(
  input: { accounts: unknown[]; alerts: unknown[] },
  opts?: { baseUpdatedAt?: string | null }
): HubState | { conflict: true; state: Record<string, unknown> } {
  const prev = ensureLoaded();
  if (opts?.baseUpdatedAt && prev?.updatedAt && opts.baseUpdatedAt !== prev.updatedAt) {
    return { conflict: true, state: prev || {} };
  }
  const updatedAt = new Date().toISOString();
  // Clone inputs so later caller-side mutation cannot corrupt the cache.
  const accounts = structuredClone(input.accounts);
  const alerts = structuredClone(input.alerts);
  commit({
    accounts,
    alerts,
    ...(prev && prev.telegram !== undefined ? { telegram: prev.telegram } : {}),
    ...(prev && prev.botMonitor !== undefined ? { botMonitor: prev.botMonitor } : {}),
    updatedAt,
  });
  return { accounts, alerts, updatedAt };
}

/** Monitor snapshots are bookkeeping, not user-visible state: they must not
 *  bump `updatedAt`, or every monitor tick would make every open browser
 *  re-pull the full state via the version poll. */
export function writeBotMonitorSnapshot(snapshot: BotMonitorSnapshot): void {
  const prev = ensureLoaded() || {};
  commit({ ...prev, botMonitor: structuredClone(snapshot) });
}

export function writeTelegram(
  cfg: TelegramConfig,
  opts?: { bumpUpdatedAt?: boolean }
): TelegramConfig {
  const prev = ensureLoaded() || {};
  const stored = structuredClone(cfg);
  commit({
    ...prev,
    telegram: stored,
    // Offset-only saves pass bumpUpdatedAt:false (see bot/router polling
    // loop) so a chat message doesn't invalidate every client's version.
    ...(opts?.bumpUpdatedAt === false
      ? {}
      : { updatedAt: new Date().toISOString() }),
  });
  return stored;
}

export function writeBotSettings(
  cfg: TelegramConfig,
  opts?: { bumpUpdatedAt?: boolean }
): TelegramConfig {
  return writeTelegram(cfg, opts);
}

/** Replace accounts/alerts with a backup. A safety copy of the current file
 *  is kept next to it; telegram connection settings survive restores that
 *  predate the feature (backup has no `telegram` key). */
export function restoreState(input: {
  accounts: unknown[];
  alerts: unknown[];
  telegram?: unknown;
}): HubState {
  const file = stateFilePath();
  const prev = ensureLoaded();

  // Land any pending coalesced write first so the safety copy is current.
  flushStateSync();
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, `${file}.pre-restore.json`);
    } catch {
      // Snapshot is best-effort — never block the restore on it.
    }
  }

  const telegram =
    isTelegramConfig(input.telegram) && input.telegram
      ? structuredClone(input.telegram)
      : prev && isTelegramConfig(prev.telegram)
        ? prev.telegram
        : undefined;

  const updatedAt = new Date().toISOString();
  const accounts = structuredClone(input.accounts);
  const alerts = structuredClone(input.alerts);
  commit({
    accounts,
    alerts,
    ...(telegram ? { telegram } : {}),
    updatedAt,
  });
  // A restore must be durable before we tell the user it succeeded.
  flushStateSync();
  return { accounts, alerts, updatedAt };
}
