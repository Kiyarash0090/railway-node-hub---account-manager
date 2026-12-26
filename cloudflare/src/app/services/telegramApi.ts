// CF adapter: same interface as the Railway version's telegramApi,
// backed by the Worker's /api/bot/* endpoints. Safety gates: the CF
// bots obey only cfTelegramEnabled/cfBaleEnabled (default OFF, forced
// OFF on restore); enabling one requires an explicit conflict confirm
// because the same tokens drive the always-on Railway-version bots.
import type { TelegramConfig } from '../types';
import { apiFetch as fetch } from './authApi';

async function jsonFetch(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'درخواست ناموفق بود');
  return data;
}

function toUiConfig(cfg: any): TelegramConfig {
  return {
    ...cfg,
    // UI switches reflect the CF gates, not the restored Railway flags.
    telegramEnabled: Boolean(cfg?.cfTelegramEnabled),
    baleEnabled: Boolean(cfg?.cfBaleEnabled),
    botEnabled: Boolean(cfg?.cfTelegramEnabled || cfg?.cfBaleEnabled),
    monitorEnabled: Boolean(cfg?.cfMonitorEnabled),
  };
}

export async function getTelegramConfig(): Promise<TelegramConfig | null> {
  const data = await jsonFetch('/api/bot/settings');
  return data?.config ? toUiConfig(data.config) : null;
}

export async function saveTelegramConfig(botToken: string, chatId: string): Promise<TelegramConfig> {
  const data = await jsonFetch('/api/bot/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ telegramBotToken: botToken, telegramChatId: chatId }),
  });
  return toUiConfig(data.config);
}

export interface BotSettings {
  botEnabled: boolean;
  adminChatIds: string[];
  notificationsEnabled: boolean;
  monitorEnabled: boolean;
  monitorIntervalMinutes: number;
  creditAlertThreshold: number;
  telegramBotToken?: string;
  telegramChatId?: string;
  telegramEnabled?: boolean;
  baleBotToken?: string;
  baleChatId?: string;
  baleEnabled?: boolean;
  cfAutoStopEnabled?: boolean;
}

export interface BaleWebhookHealth {
  enabled: boolean;
  pollerAlive: boolean;
  pollerMode: string;
  lastPollAt: number | null;
  lastUpdateAt: number | null;
  pollerLastError: string;
  conflictAt: number | null;
  conflictCount: number;
  lastWebhookAt: number | null;
  lastDrainAt: number | null;
}

export async function getBotStatus(): Promise<{
  configured: boolean;
  enabled: boolean;
  monitorEnabled: boolean;
  notificationsEnabled: boolean;
  bale: BaleWebhookHealth;
}> {
  const data = await jsonFetch('/api/bot/settings');
  const s = data?.status || {};
  const b = s.bale || {};
  return {
    configured: Boolean(s.telegram?.configured || s.bale?.configured),
    enabled: Boolean(s.telegram?.enabled || s.bale?.enabled),
    monitorEnabled: Boolean(s.monitor?.enabled),
    notificationsEnabled: Boolean(s.notificationsEnabled),
    bale: {
      enabled: Boolean(b.enabled),
      pollerAlive: Boolean(b.pollerAlive),
      pollerMode: String(b.pollerMode || 'poller'),
      lastPollAt: b.lastPollAt ? Number(b.lastPollAt) : null,
      lastUpdateAt: b.lastUpdateAt ? Number(b.lastUpdateAt) : null,
      pollerLastError: String(b.pollerLastError || ''),
      conflictAt: b.conflictAt ? Number(b.conflictAt) : null,
      conflictCount: Number(b.conflictCount) || 0,
      lastWebhookAt: b.lastWebhookAt ? Number(b.lastWebhookAt) : null,
      lastDrainAt: b.lastDrainAt ? Number(b.lastDrainAt) : null,
    },
  };
}

export async function notifyTelegram(
  _title: string, _message: string,
  _severity?: 'info' | 'warning' | 'critical', _serviceName?: string,
): Promise<void> {
  // Notifications are queued by the cron monitor and sent only via an
  // explicitly enabled CF bot; there is no direct notify endpoint.
}

const CONFLICT_WARNING =
  'هشدار تداخل: فعال‌کردن ربات در نسخه کلودفلر با همان توکن، آپدیت‌ها را از ربات نسخه Railway می‌گیرد ' +
  '(تلگرام با وب‌هوک، بله با پولر همیشه‌زنده). اول ربات متناظر در نسخه Railway را خاموش کن یا توکن جدا بده.\n\nادامه می‌دهی؟';

export async function saveBotSettings(settings: BotSettings): Promise<TelegramConfig> {
  const before = await jsonFetch('/api/bot/settings');
  const cur = before?.config || {};
  const wantTelegram = Boolean(settings.botEnabled && settings.telegramEnabled);
  const wantBale = Boolean(settings.botEnabled && settings.baleEnabled);
  const enabling =
    (wantTelegram && !cur.cfTelegramEnabled) || (wantBale && !cur.cfBaleEnabled);
  if (enabling && !window.confirm(CONFLICT_WARNING)) {
    throw new Error('فعال‌سازی ربات لغو شد؛ تنظیمات ذخیره نشد.');
  }

  const data = await jsonFetch('/api/bot/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      telegramBotToken: settings.telegramBotToken,
      telegramChatId: settings.telegramChatId,
      baleBotToken: settings.baleBotToken,
      baleChatId: settings.baleChatId,
      adminChatIds: settings.adminChatIds,
      notificationsEnabled: settings.notificationsEnabled,
      cfMonitorEnabled: settings.monitorEnabled,
      monitorIntervalMinutes: settings.monitorIntervalMinutes,
      creditAlertThreshold: settings.creditAlertThreshold,
      ...(settings.cfAutoStopEnabled !== undefined
        ? { cfAutoStopEnabled: settings.cfAutoStopEnabled } : {}),
    }),
  });
  if (data?.warning) window.alert(data.warning);

  // Gate toggles are separate explicit endpoints (never a side effect
  // of saving settings).
  const toggle = async (platform: 'telegram' | 'bale', enable: boolean) => {
    await jsonFetch(`/api/bot/${platform}/${enable ? 'enable' : 'disable'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(enable ? { confirm: true } : {}),
    });
  };
  if (wantTelegram !== Boolean(cur.cfTelegramEnabled)) await toggle('telegram', wantTelegram);
  if (wantBale !== Boolean(cur.cfBaleEnabled)) await toggle('bale', wantBale);

  const after = await jsonFetch('/api/bot/settings');
  return toUiConfig(after.config);
}

export async function testTelegramConnection(
  telegramBotToken?: string,
  _telegramChatId?: string,
  baleBotToken?: string,
  _baleChatId?: string,
): Promise<{
  telegram?: { ok: boolean; botUsername?: string; messageSent?: boolean; error?: string };
  bale?: { ok: boolean; botUsername?: string; messageSent?: boolean; error?: string };
}> {
  // getMe identity check only — sends no message, so the Railway-version
  // bot's polling/webhook is never disturbed.
  const out: Record<string, unknown> = {};
  const check = async (platform: 'telegram' | 'bale', token?: string) => {
    const data = await jsonFetch('/api/bot/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform, token }),
    });
    out[platform] = { ok: true, botUsername: data.username, messageSent: false };
  };
  if (telegramBotToken !== undefined) await check('telegram', telegramBotToken);
  if (baleBotToken !== undefined) await check('bale', baleBotToken);
  return out;
}

export async function backupToTelegram(): Promise<{ lastBackupAt: string; fileName: string }> {
  const data = await jsonFetch('/api/backup/telegram/send', { method: 'POST' });
  return { lastBackupAt: data.at, fileName: data.fileName };
}

export async function restoreFromTelegram(): Promise<void> {
  await jsonFetch('/api/backup/telegram/restore', { method: 'POST' });
}

export function downloadLocalBackup(): void {
  window.location.href = '/api/backup/download';
}

export async function restoreLocalBackup(stateObject: unknown): Promise<void> {
  await jsonFetch('/api/backup/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(stateObject),
  });
}
