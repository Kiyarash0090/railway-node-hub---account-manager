// Bot / monitor configuration, stored as one AES-GCM encrypted blob in
// settings('telegram_enc') — same shape as the Railway version's
// `telegram` state key so backups round-trip between versions.
//
// SAFETY GATES (Phase 4): the restored backup carries the Railway
// version's bot flags (botEnabled / telegramEnabled / baleEnabled),
// whose bots are always-on with the SAME tokens. The Cloudflare bots
// therefore ignore those flags entirely and obey only the cf* gates
// below, which default OFF and are forced OFF on every restore.
// Enabling Telegram here sets a webhook (steals updates from the
// Railway bot); enabling Bale here sets a webhook
// (steals updates from the Railway bot). Auto-stop has its own gate.

import { encryptText, decryptText } from './crypto.ts';

export interface ConfigEnv {
  DB: D1Database;
  TOKEN_ENCRYPTION_KEY?: string;
}

export type BotPlatform = 'telegram' | 'bale';

export interface BotConfig {
  telegramBotToken: string;
  telegramChatId: string;
  telegramEnabled: boolean; // Railway-version flag: informational only here
  telegramLastUpdateOffset: number;
  baleBotToken: string;
  baleChatId: string;
  baleEnabled: boolean; // Railway-version flag: informational only here
  baleLastUpdateOffset: number;
  lastBackupAt: string;
  lastBackupFileId: string;
  lastBackupFileName: string;
  lastBackupMessageId: number;
  botEnabled: boolean; // Railway-version master switch: informational only
  adminChatIds: string[];
  notificationsEnabled: boolean;
  monitorEnabled: boolean; // Railway-version flag; CF uses cfMonitorEnabled
  monitorIntervalMinutes: number;
  creditAlertThreshold: number;
  // --- Cloudflare-specific gates (never imported from a backup) ---
  cfTelegramEnabled: boolean;
  cfBaleEnabled: boolean;
  cfMonitorEnabled: boolean;
  cfAutoStopEnabled: boolean;
  cfWebhookSecret: string;
  cfBaleWebhookSecret: string;
  cfBaleWebhookCheckedAt: number;
  cfBaleWebhookOk: boolean;
  cfBaleWebhookPending: number;
  cfBaleWebhookLastError: string;
  cfBaleLastUpdateAt: number;
  cfPanelOrigin: string;
  cfBaleOffset: number;
  cfBaleEnabledAt: number;
  cfMonitorLastEvalAt: number;
  [key: string]: unknown;
}

export const BOT_CONFIG_DEFAULTS: BotConfig = {
  telegramBotToken: '', telegramChatId: '', telegramEnabled: false,
  telegramLastUpdateOffset: 0,
  baleBotToken: '', baleChatId: '', baleEnabled: false, baleLastUpdateOffset: 0,
  lastBackupAt: '', lastBackupFileId: '', lastBackupFileName: '',
  lastBackupMessageId: 0,
  botEnabled: false, adminChatIds: [], notificationsEnabled: false,
  monitorEnabled: false, monitorIntervalMinutes: 5, creditAlertThreshold: 0.1,
  cfTelegramEnabled: false, cfBaleEnabled: false,
  // Monitor evaluation only records alerts in D1 + Home attention;
  // notifications still require an explicitly enabled CF bot, so it is
  // safe (and useful) to evaluate by default.
  cfMonitorEnabled: true,
  cfAutoStopEnabled: false,
  cfWebhookSecret: '', cfBaleWebhookSecret: '',
  cfBaleWebhookCheckedAt: 0, cfBaleWebhookOk: false,
  cfBaleWebhookPending: 0, cfBaleWebhookLastError: '', cfBaleLastUpdateAt: 0,
  cfPanelOrigin: '',
  cfBaleOffset: 0, cfBaleEnabledAt: 0,
  cfMonitorLastEvalAt: 0,
};

const nowIso = () => new Date().toISOString();

export function setSettingStmt(env: ConfigEnv, key: string, value: string) {
  return env.DB.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  ).bind(key, value, nowIso());
}

export async function getSetting(env: ConfigEnv, key: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
    .bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

function normalize(raw: Record<string, unknown>): BotConfig {
  const cfg = { ...BOT_CONFIG_DEFAULTS, ...raw } as BotConfig;
  cfg.adminChatIds = Array.isArray(raw.adminChatIds)
    ? raw.adminChatIds.map((x) => String(x)).filter(Boolean) : [];
  cfg.monitorIntervalMinutes = Math.max(1, Math.min(1440,
    Number(cfg.monitorIntervalMinutes) || 5));
  const t = Number(cfg.creditAlertThreshold);
  cfg.creditAlertThreshold = Number.isFinite(t) && t >= 0 && t <= 1 ? t : 0.1;
  return cfg;
}

export async function getBotConfig(env: ConfigEnv): Promise<BotConfig> {
  const raw = await getSetting(env, 'telegram_enc');
  if (!raw) return { ...BOT_CONFIG_DEFAULTS };
  try {
    const parsed = JSON.parse(await decryptText(raw, env.TOKEN_ENCRYPTION_KEY!));
    return normalize(parsed && typeof parsed === 'object' ? parsed : {});
  } catch { return { ...BOT_CONFIG_DEFAULTS }; }
}

export async function saveBotConfig(env: ConfigEnv, cfg: BotConfig): Promise<void> {
  await setSettingStmt(env, 'telegram_enc',
    await encryptText(JSON.stringify(cfg), env.TOKEN_ENCRYPTION_KEY!)).run();
}

/** Config as it may leave the server: tokens masked, webhook secret gone. */
export function maskedBotConfig(cfg: BotConfig) {
  const { cfWebhookSecret: _secret, cfBaleWebhookSecret: _baleSecret,
    cfPanelOrigin: _origin, ...rest } = cfg;
  return {
    ...rest,
    telegramBotToken: cfg.telegramBotToken ? '••••••' : '',
    baleBotToken: cfg.baleBotToken ? '••••••' : '',
    hasTelegramBotToken: Boolean(cfg.telegramBotToken),
    hasBaleBotToken: Boolean(cfg.baleBotToken),
  };
}

/** Config written into a backup file: full tokens (that is the point of
 *  the backup) but never the CF webhook secret or live CF gates. */
export function backupBotConfig(cfg: BotConfig): Record<string, unknown> {
  const { cfWebhookSecret: _s, cfBaleWebhookSecret: _bs,
    cfBaleWebhookCheckedAt: _bc, cfBaleWebhookOk: _bo,
    cfBaleWebhookPending: _bp, cfBaleWebhookLastError: _ble,
    cfBaleLastUpdateAt: _blu, cfPanelOrigin: _po,
    cfTelegramEnabled: _t, cfBaleEnabled: _b,
    cfAutoStopEnabled: _a, cfBaleOffset: _o, cfBaleEnabledAt: _e,
    cfMonitorLastEvalAt: _m, ...rest } = cfg;
  return rest;
}

/** Config accepted from a restore file: CF gates are ALWAYS forced off,
 *  whatever the file says, so a restore can never start a bot or
 *  auto-stop against the live Railway-version bots. */
export function restoredBotConfig(input: Record<string, unknown>): BotConfig {
  return normalize({
    ...input,
    cfTelegramEnabled: false,
    cfBaleEnabled: false,
    cfAutoStopEnabled: false,
    cfWebhookSecret: '',
    cfBaleWebhookSecret: '',
    cfBaleWebhookCheckedAt: 0,
    cfBaleWebhookOk: false,
    cfBaleWebhookPending: 0,
    cfBaleWebhookLastError: '',
    cfBaleLastUpdateAt: 0,
    cfPanelOrigin: '',
    cfBaleOffset: 0,
    cfBaleEnabledAt: 0,
    cfMonitorLastEvalAt: 0,
  });
}

export function botToken(cfg: BotConfig, platform: BotPlatform): string {
  return platform === 'bale' ? cfg.baleBotToken : cfg.telegramBotToken;
}

export function botEnabled(cfg: BotConfig, platform: BotPlatform): boolean {
  return platform === 'bale' ? cfg.cfBaleEnabled : cfg.cfTelegramEnabled;
}

/** Chat ids allowed to command the bot / receive notifications:
 *  adminChatIds plus the platform chat id (same fallback as Railway). */
export function adminChatIdsFor(cfg: BotConfig, platform: BotPlatform): string[] {
  const ids = new Set<string>(cfg.adminChatIds.map(String).filter(Boolean));
  const own = platform === 'bale' ? cfg.baleChatId : cfg.telegramChatId;
  if (own) ids.add(String(own));
  return [...ids];
}

export function isAdminChat(cfg: BotConfig, platform: BotPlatform, chatId: unknown): boolean {
  return adminChatIdsFor(cfg, platform).includes(String(chatId));
}
