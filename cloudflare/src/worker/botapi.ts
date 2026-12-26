// Minimal Telegram/Bale Bot API client for the Worker.
// Telegram and Bale both run on webhook. Bale documents no
// secret_token header, so its webhook secret lives in the URL path.
// No retries on mutations: a lost response must not duplicate a message.
// getMe/getUpdates/getFile get one retry (idempotent reads).

import type { BotPlatform } from './config.ts';

export type FetchFn = typeof fetch;

export class BotApiError extends Error {
  code: number;
  constructor(message: string, code = 0) {
    super(message);
    this.code = code;
  }
}

const BASE: Record<BotPlatform, string> = {
  telegram: 'https://api.telegram.org',
  bale: 'https://tapi.bale.ai',
};

const IDEMPOTENT = new Set(['getMe', 'getUpdates', 'getFile', 'getWebhookInfo']);

export interface BotCallCounter { calls: number }

export async function botApi<T = any>(
  platform: BotPlatform,
  token: string,
  method: string,
  params?: Record<string, unknown>,
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter; form?: FormData } = {},
): Promise<T> {
  const fetchFn = opts.fetchFn ?? fetch;
  const attempts = IDEMPOTENT.has(method) ? 2 : 1;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      if (opts.counter) opts.counter.calls++;
      const init: RequestInit = opts.form
        ? { method: 'POST', body: opts.form, signal: AbortSignal.timeout(30_000) }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(params ?? {}),
            signal: AbortSignal.timeout(method === 'getUpdates' ? 15_000 : 20_000),
          };
      const res = await fetchFn(`${BASE[platform]}/bot${token}/${method}`, init);
      const body: any = await res.json().catch(() => null);
      if (!body?.ok) {
        throw new BotApiError(
          body?.description || `Bot API error (${res.status})`,
          body?.error_code || res.status,
        );
      }
      return body.result as T;
    } catch (e) {
      lastErr = e;
      // API-level errors (401/429/...) are final; only transport errors retry.
      if (e instanceof BotApiError) throw e;
      if (attempt >= attempts) break;
    }
  }
  throw new BotApiError(
    lastErr instanceof Error ? lastErr.message : 'network', 0);
}

export function botErrorFa(e: unknown, platform: BotPlatform): string {
  const name = platform === 'bale' ? 'بله' : 'تلگرام';
  if (e instanceof BotApiError) {
    const m = e.message.toLowerCase();
    if (e.code === 401 || m.includes('unauthorized')) return `توکن ربات ${name} نامعتبر است`;
    if (m.includes('chat not found')) return 'شناسه چت یافت نشد';
    if (m.includes('blocked') || m.includes("can't initiate")) {
      return `ربات در این چت بلاک شده است یا به آن دسترسی ندارد`;
    }
    if (e.code === 429) return `به سقف درخواست ${name} رسیدیم؛ کمی بعد دوباره تلاش کن`;
    if (e.code === 409 || m.includes('conflict')) {
      return 'تداخل: نمونه دیگری از این ربات در حال گرفتن آپدیت است (نسخه Railway؟)';
    }
    return e.message.slice(0, 200);
  }
  return `خطا در ارتباط با ${name}`;
}

export interface InlineButton { text: string; callback_data: string }

export async function sendMessage(
  platform: BotPlatform, token: string, chatId: string | number, text: string,
  keyboard?: InlineButton[][], opts: { fetchFn?: FetchFn; counter?: BotCallCounter } = {},
): Promise<number> {
  const r = await botApi<any>(platform, token, 'sendMessage', {
    chat_id: String(chatId),
    text: text.slice(0, 4096),
    ...(keyboard?.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  }, opts);
  return typeof r?.message_id === 'number' ? r.message_id : 0;
}

export async function editMessage(
  platform: BotPlatform, token: string, chatId: string | number, messageId: number,
  text: string, keyboard?: InlineButton[][],
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter } = {},
): Promise<void> {
  try {
    await botApi(platform, token, 'editMessageText', {
      chat_id: String(chatId), message_id: messageId, text: text.slice(0, 4096),
      ...(keyboard?.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    }, opts);
  } catch (e) {
    // "message is not modified" and friends: fall back to a fresh message
    // so the user always sees the result of their tap.
    if (e instanceof BotApiError && /not modified/i.test(e.message)) return;
    await sendMessage(platform, token, chatId, text, keyboard, opts);
  }
}

export async function answerCallback(
  platform: BotPlatform, token: string, callbackId: string, text?: string,
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter } = {},
): Promise<void> {
  await botApi(platform, token, 'answerCallbackQuery',
    { callback_query_id: callbackId, ...(text ? { text: text.slice(0, 200) } : {}) }, opts)
    .catch(() => undefined);
}

export async function sendDocument(
  platform: BotPlatform, token: string, chatId: string,
  content: string, fileName: string, caption: string,
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter } = {},
): Promise<{ messageId: number; fileId: string; fileName: string }> {
  const fd = new FormData();
  fd.append('chat_id', chatId);
  fd.append('document', new Blob([content], { type: 'application/json' }), fileName);
  fd.append('caption', caption);
  const r = await botApi<any>(platform, token, 'sendDocument', undefined,
    { ...opts, form: fd });
  return {
    messageId: typeof r?.message_id === 'number' ? r.message_id : 0,
    fileId: typeof r?.document?.file_id === 'string' ? r.document.file_id : '',
    fileName: typeof r?.document?.file_name === 'string' ? r.document.file_name : fileName,
  };
}

/** Download a bot file (backup restore). Size-capped before reading. */
export async function downloadBotFile(
  platform: BotPlatform, token: string, fileId: string,
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter; maxBytes?: number } = {},
): Promise<string> {
  const fetchFn = opts.fetchFn ?? fetch;
  const maxBytes = opts.maxBytes ?? 10 * 1024 * 1024;
  const meta = await botApi<any>(platform, token, 'getFile', { file_id: fileId }, opts);
  const path = typeof meta?.file_path === 'string' ? meta.file_path : '';
  if (!path) throw new BotApiError('مسیر فایل از تلگرام گرفته نشد');
  if (typeof meta?.file_size === 'number' && meta.file_size > maxBytes) {
    throw new BotApiError('فایل بک‌اپ بیش از حد بزرگ است');
  }
  if (opts.counter) opts.counter.calls++;
  const res = await fetchFn(`${BASE[platform]}/file/bot${token}/${path}`,
    { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new BotApiError(`دانلود فایل ناموفق بود (${res.status})`, res.status);
  const text = await res.text();
  if (text.length > maxBytes) throw new BotApiError('فایل بک‌اپ بیش از حد بزرگ است');
  return text;
}

/** Download a bot file as bytes (source archive). Hard cap while reading;
 *  Telegram getFile itself caps downloads at ~20MB. */
export async function downloadBotFileBytes(
  platform: BotPlatform, token: string, fileId: string,
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter; maxBytes?: number } = {},
): Promise<Uint8Array> {
  const fetchFn = opts.fetchFn ?? fetch;
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const meta = await botApi<any>(platform, token, 'getFile', { file_id: fileId }, opts);
  const path = typeof meta?.file_path === 'string' ? meta.file_path : '';
  if (!path) throw new BotApiError('مسیر فایل گرفته نشد');
  if (typeof meta?.file_size === 'number' && meta.file_size > maxBytes) {
    throw new BotApiError('حجم فایل از سقف دانلود ربات (۲۰ مگابایت) بیشتر است؛ برای سورس بزرگ‌تر از پنل وب یا نسخه Railway استفاده کنید.');
  }
  if (opts.counter) opts.counter.calls++;
  const res = await fetchFn(`${BASE[platform]}/file/bot${token}/${path}`,
    { signal: AbortSignal.timeout(60_000) });
  if (!res.ok || !res.body) throw new BotApiError(`دانلود فایل ناموفق بود (${res.status})`, res.status);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BotApiError('حجم فایل از سقف دانلود ربات (۲۰ مگابایت) بیشتر است؛ برای سورس بزرگ‌تر از پنل وب یا نسخه Railway استفاده کنید.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}
