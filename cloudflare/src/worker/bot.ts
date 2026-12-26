// Telegram + Bale webhook bot engine (Phase 4, Bale webhook v13).
// Menu/command parity with the Railway version's bot: main menu
// (status/accounts/projects/services/metrics/logs/backup/settings),
// account detail + sync + tags, project/service lists (paginated),
// service actions (restart/redeploy/update/stop/start/delete),
// domains, variables, volumes, build settings, logs, deploy
// (GitHub/image/compose/source archive), add account/project, backup
// send/restore. Phase 5 source deploy: .zip/.tar.gz document (Bot API
// download cap ~20MB), only reachable while the CF bot gate is enabled
// by the user — this code never enables it.
//
// State lives in D1 bot_sessions (selected account, view context,
// pending text flow, list refs). Callback data is a short code plus an
// index into the session refs — never raw ids/tokens. A pending
// account token is stored AES-GCM encrypted, like account tokens.

import {
  adminChatIdsFor, botEnabled, botToken, getBotConfig, getSetting, isAdminChat,
  saveBotConfig, setSettingStmt,
  type BotConfig, type BotPlatform, type ConfigEnv,
} from './config.ts';
import {
  answerCallback, botApi, botErrorFa, downloadBotFile, downloadBotFileBytes, editMessage,
  sendDocument, sendMessage,
  type BotCallCounter, type FetchFn, type InlineButton,
} from './botapi.ts';
import { decryptText, encryptText } from './crypto.ts';
import { runOp } from './actions.ts';
import { syncAccount } from './sync.ts';
import { fetchMe, fieldsFromMe, RailwayError } from './railway.ts';
import {
  forwardSourceUpload, zipToTarGz, extractTarGzEntries,
} from './sourceUpload.ts';
import {
  MAX_BOT_FILE_BYTES, parseDotEnvText, type SourceEntry,
} from '../shared/sourceBundle.ts';
import { parseDockerfile } from '../shared/dockerfileParser.ts';

export interface BotDeps {
  exportBackup: () => Promise<{ content: string; fileName: string }>;
  restoreBackup: (obj: Record<string, unknown>) => Promise<{ accounts: number; alerts: number }>;
  fetchFn?: FetchFn;
  counter?: BotCallCounter;
}

interface ServiceRef {
  accountId: string; projectId: string; environmentId: string;
  serviceId: string; serviceName: string; projectName: string;
}
interface Session {
  selectedAccountId?: string;
  projectId?: string;
  service?: ServiceRef;
  refs?: any[];
  pending?: { kind: string; data?: Record<string, string> };
  confirm?: { action: string; params: Record<string, string>; exp: number };
}
interface AccountData {
  id: string; name: string; email: string; plan: string;
  creditLimit: number; creditRemaining: number; creditUsed: number;
  tags: string[]; lastSyncAt: string | null; lastSyncError: string;
  isTrialing: boolean; trialDaysRemaining: number | null;
  projects: any[];
}

const PAGE = 8;
const faNum = (n: number) => n.toLocaleString('fa-IR');
const money = (n: number) => `$${Math.max(0, n).toFixed(2)}`;
const STATUS_EMOJI: Record<string, string> = {
  healthy: '🟢', sleeping: '🟡', crashed: '🔴', deploying: '🔵', stopped: '⚪',
};
const statusEmoji = (s: string) => STATUS_EMOJI[s] || '⚪';
const btn = (text: string, data: string): InlineButton => ({ text, callback_data: data });
const backRow = (screen: string): InlineButton[] =>
  [btn('↩️ بازگشت', `m:${screen}`), btn('🏠 منوی اصلی', 'm:main')];

async function loadSession(env: ConfigEnv, platform: BotPlatform, chatId: string): Promise<Session> {
  const row = await env.DB.prepare(
    'SELECT state FROM bot_sessions WHERE platform = ? AND chat_id = ?',
  ).bind(platform, chatId).first<{ state: string }>().catch(() => null);
  if (!row) return {};
  try { return JSON.parse(row.state) || {}; } catch { return {}; }
}

async function saveSession(
  env: ConfigEnv, platform: BotPlatform, chatId: string, session: Session,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO bot_sessions (platform, chat_id, state, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(platform, chat_id) DO UPDATE SET state = excluded.state,
       updated_at = excluded.updated_at`,
  ).bind(platform, chatId, JSON.stringify(session), new Date().toISOString())
    .run().catch(() => undefined);
}

async function loadAccounts(env: ConfigEnv): Promise<AccountData[]> {
  const [accounts, cache] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, email, plan, credit_limit, credit_remaining, credit_used,
              tags, last_sync_at, last_sync_error, is_trialing, trial_days_remaining
       FROM accounts ORDER BY sort_order, created_at`,
    ).all<any>(),
    env.DB.prepare('SELECT account_id, payload FROM sync_cache').all<any>(),
  ]);
  const projectsBy = new Map<string, any[]>();
  for (const row of cache.results) {
    try {
      const payload = JSON.parse(row.payload);
      if (Array.isArray(payload?.projects)) projectsBy.set(row.account_id, payload.projects);
    } catch { /* skip */ }
  }
  return accounts.results.map((a: any) => ({
    id: a.id, name: a.name, email: a.email, plan: a.plan,
    creditLimit: a.credit_limit, creditRemaining: a.credit_remaining,
    creditUsed: a.credit_used,
    tags: (() => { try { return JSON.parse(a.tags) || []; } catch { return []; } })(),
    lastSyncAt: a.last_sync_at, lastSyncError: a.last_sync_error || '',
    isTrialing: Boolean(a.is_trialing), trialDaysRemaining: a.trial_days_remaining,
    projects: projectsBy.get(a.id) || [],
  }));
}

async function accountToken(env: ConfigEnv, accountId: string): Promise<string> {
  const row = await env.DB.prepare('SELECT token_enc FROM accounts WHERE id = ?')
    .bind(accountId).first<{ token_enc: string }>();
  if (!row?.token_enc) throw new Error('برای این اکانت توکنی ذخیره نشده است');
  return decryptText(row.token_enc, env.TOKEN_ENCRYPTION_KEY!);
}

function scopeAccounts(accounts: AccountData[], session: Session): AccountData[] {
  if (!session.selectedAccountId) return accounts;
  const found = accounts.filter((a) => a.id === session.selectedAccountId);
  return found.length ? found : accounts;
}

function serviceItems(accounts: AccountData[], projectId?: string): (ServiceRef & { status: string })[] {
  const out: (ServiceRef & { status: string })[] = [];
  for (const a of accounts) {
    for (const p of a.projects) {
      if (projectId && p.id !== projectId) continue;
      for (const s of p.services || []) {
        out.push({
          accountId: a.id, projectId: p.id,
          environmentId: p.defaultEnvironmentId || '',
          serviceId: s.id, serviceName: s.name || 'بدون نام',
          projectName: p.name || '', status: s.status || '',
        });
      }
    }
  }
  return out;
}

interface Screen { text: string; keyboard: InlineButton[][] }

function paginate<T>(items: T[], page: number): { slice: T[]; page: number; totalPages: number } {
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE));
  const p = Math.max(0, Math.min(page, totalPages - 1));
  return { slice: items.slice(p * PAGE, p * PAGE + PAGE), page: p, totalPages };
}

function pageRow(screen: string, page: number, totalPages: number): InlineButton[][] {
  if (totalPages <= 1) return [];
  const row: InlineButton[] = [];
  if (page > 0) row.push(btn('◀️ قبلی', `m:${screen}:${page - 1}`));
  row.push(btn(`${faNum(page + 1)}/${faNum(totalPages)}`, 'm:noop'));
  if (page < totalPages - 1) row.push(btn('بعدی ▶️', `m:${screen}:${page + 1}`));
  return [row];
}

function mainScreen(session: Session, accounts: AccountData[]): Screen {
  const scope = session.selectedAccountId
    ? (accounts.find((a) => a.id === session.selectedAccountId)?.name || 'اکانت نامشخص')
    : 'همه اکانت‌ها';
  return {
    text: `🚂 Railway Hub Bot\n\nنمای فعلی: ${scope}\nبخش موردنظر را انتخاب کنید:`,
    keyboard: [
      [btn('📊 وضعیت', 'm:status'), btn('👤 اکانت‌ها', 'm:accounts:0')],
      [btn('🚀 پروژه‌ها', 'm:projects:0'), btn('🖥 سرویس‌ها', 'm:services:0')],
      [btn('📈 متریک', 'm:metrics'), btn('📜 لاگ‌ها', 'm:logs')],
      [btn('💾 بکاپ', 'm:backup'), btn('⚙️ تنظیمات', 'm:settings')],
      [btn('🔔 هشدارها', 'm:alerts')],
    ],
  };
}

function statusScreen(accounts: AccountData[]): Screen {
  let services = 0, healthy = 0, crashed = 0, stopped = 0, remaining = 0, limit = 0;
  for (const a of accounts) {
    remaining += Math.max(0, a.creditRemaining);
    limit += a.creditLimit;
    for (const p of a.projects) for (const s of p.services || []) {
      services++;
      if (s.status === 'healthy') healthy++;
      else if (s.status === 'crashed') crashed++;
      else if (s.status === 'stopped' || s.status === 'sleeping') stopped++;
    }
  }
  const low = accounts
    .filter((a) => a.creditLimit > 0 && a.creditRemaining <= Math.max(0.5, a.creditLimit * 0.1))
    .sort((a, b) => a.creditRemaining - b.creditRemaining).slice(0, 5);
  const lines = [
    '📊 وضعیت کلی', '',
    `👤 اکانت‌ها: ${faNum(accounts.length)}`,
    `🖥 سرویس‌ها: ${faNum(services)} (🟢 ${faNum(healthy)} · 🔴 ${faNum(crashed)} · ⚪ ${faNum(stopped)})`,
    `💳 مجموع اعتبار: ${money(remaining)} از ${money(limit)}`,
  ];
  if (low.length) {
    lines.push('', '⚠️ کم‌اعتبارترین‌ها:');
    for (const a of low) lines.push(`• ${a.name}: ${money(a.creditRemaining)} از ${money(a.creditLimit)}`);
  }
  return { text: lines.join('\n'), keyboard: [backRow('main')] };
}

function accountsScreen(session: Session, accounts: AccountData[], page: number): Screen {
  const { slice, page: p, totalPages } = paginate(accounts, page);
  session.refs = slice.map((a) => ({ accountId: a.id }));
  const rows = slice.map((a, i) => [
    btn(`${a.creditRemaining <= Math.max(0.5, a.creditLimit * 0.1) && a.creditLimit > 0 ? '⚠️' : '👤'} ${a.name} · ${money(a.creditRemaining)}`, `a:${i}`),
  ]);
  rows.push(...pageRow('accounts', p, totalPages));
  rows.push([btn('🌍 همه اکانت‌ها', 'a:all'), btn('➕ افزودن اکانت', 'a:add')]);
  rows.push(backRow('main'));
  return {
    text: `👤 اکانت‌ها (${faNum(accounts.length)})\nبرای دیدن جزئیات، یک اکانت را انتخاب کنید:`,
    keyboard: rows,
  };
}

function accountDetailScreen(account: AccountData): Screen {
  const services = account.projects.reduce((n, p) => n + (p.services?.length || 0), 0);
  const lines = [
    `👤 ${account.name}`,
    account.email ? `📧 ${account.email}` : '',
    `🏷 پلن: ${account.plan}${account.isTrialing && account.trialDaysRemaining != null
      ? ` (${faNum(account.trialDaysRemaining)} روز از تریال مانده)` : ''}`,
    `💳 اعتبار: ${money(account.creditRemaining)} از ${money(account.creditLimit)} (مصرف: ${money(account.creditUsed)})`,
    `🚀 پروژه‌ها: ${faNum(account.projects.length)} · 🖥 سرویس‌ها: ${faNum(services)}`,
    account.tags.length ? `🏷 تگ‌ها: ${account.tags.join('، ')}` : '',
    account.lastSyncAt ? `🕐 آخرین سینک: ${new Date(account.lastSyncAt).toLocaleString('fa-IR')}` : '',
    account.lastSyncError ? `⚠️ خطای سینک: ${account.lastSyncError}` : '',
  ].filter(Boolean);
  return {
    text: lines.join('\n'),
    keyboard: [
      [btn('📂 پروژه‌ها', 'm:projects:0'), btn('🖥 سرویس‌ها', 'm:services:0')],
      [btn('🔄 همگام‌سازی', 'a:sync'), btn('🏷 تگ‌ها', 'a:tags')],
      [btn('🗑 حذف اکانت', 'a:del')],
      backRow('accounts:0'),
    ],
  };
}

function projectsScreen(session: Session, accounts: AccountData[], page: number): Screen {
  const scoped = scopeAccounts(accounts, session);
  const items = scoped.flatMap((a) => a.projects.map((p) => ({
    accountId: a.id, projectId: p.id, name: p.name || 'بدون نام',
    accountName: a.name, serviceCount: p.services?.length || 0,
  })));
  const { slice, page: p, totalPages } = paginate(items, page);
  session.refs = slice;
  const rows = slice.map((it, i) => [
    btn(`🚀 ${it.name} (${faNum(it.serviceCount)})${scoped.length > 1 ? ` · ${it.accountName}` : ''}`, `p:${i}`),
  ]);
  rows.push(...pageRow('projects', p, totalPages));
  rows.push([btn('➕ پروژه جدید', 'p:add')]);
  rows.push(backRow('main'));
  return { text: `🚀 پروژه‌ها (${faNum(items.length)})`, keyboard: rows };
}

function servicesScreen(
  session: Session, accounts: AccountData[], page: number, projectId?: string,
): Screen {
  const scoped = scopeAccounts(accounts, session);
  const items = serviceItems(scoped, projectId);
  const { slice, page: p, totalPages } = paginate(items, page);
  session.refs = slice;
  const rows = slice.map((it, i) => [
    btn(`${statusEmoji(it.status)} ${it.serviceName}${projectId ? '' : ` · ${it.projectName}`}`, `s:${i}`),
  ]);
  rows.push(...pageRow(projectId ? 'psvc' : 'services', p, totalPages));
  rows.push([btn('➕ سرویس جدید', 'dep:menu')]);
  rows.push(backRow(projectId ? 'projects:0' : 'main'));
  return { text: `🖥 سرویس‌ها (${faNum(items.length)})`, keyboard: rows };
}

function serviceDetailScreen(ref: ServiceRef, accounts: AccountData[]): Screen {
  const account = accounts.find((a) => a.id === ref.accountId);
  const project = account?.projects.find((p) => p.id === ref.projectId);
  const svc = project?.services?.find((s: any) => s.id === ref.serviceId);
  const domains = (svc?.domains || []).map((d: any) => d.domain).filter(Boolean);
  const lines = [
    `${statusEmoji(svc?.status || '')} ${ref.serviceName}`,
    `👤 ${account?.name || ''} · 🚀 ${ref.projectName}`,
    `وضعیت: ${svc?.status || 'نامشخص'}${svc?.deploymentStatus ? ` (${svc.deploymentStatus})` : ''}`,
    domains.length ? `🌐 ${domains.join('\n🌐 ')}` : '',
  ].filter(Boolean);
  const stopped = svc?.status === 'stopped' || svc?.status === 'sleeping';
  return {
    text: lines.join('\n'),
    keyboard: [
      [btn('🔄 ریستارت', 'svc:restart'), btn('🔁 دیپلوی مجدد', 'svc:redeploy')],
      [btn('📦 آپدیت سورس', 'svc:update'),
        stopped ? btn('▶️ استارت', 'svc:start') : btn('⏸ توقف', 'svc:stop')],
      [btn('🌐 دامنه‌ها', 'svc:domains'), btn('🔑 متغیرها', 'svc:vars')],
      [btn('💽 ولوم‌ها', 'svc:volumes'), btn('⚙️ تنظیمات', 'svc:settings')],
      [btn('📋 لاگ دیپلوی', 'svc:logd'), btn('📋 لاگ بیلد', 'svc:logb')],
      [btn('📦 آپلود سورس جدید (zip/tar.gz)', 'svc:source')],
      [btn('🗑 حذف سرویس', 'svc:del')],
      backRow('services:0'),
    ],
  };
}

function backupScreen(cfg: BotConfig): Screen {
  return {
    text: '💾 بکاپ و بازیابی\n\n'
      + '• ارسال بکاپ: فایل وضعیت فعلی به همین چت فرستاده می‌شود.\n'
      + '• بازیابی از آخرین بکاپ: آخرین فایلی که فرستادید را برمی‌گرداند.\n'
      + '• بازیابی از فایل: یک فایل JSON بکاپ را به‌صورت Document بفرستید.\n\n'
      + (cfg.lastBackupAt
        ? `آخرین بکاپ: ${new Date(cfg.lastBackupAt).toLocaleString('fa-IR')}\n\n` : '')
      + '⚠️ بازیابی، اکانت‌ها و هشدارهای فعلی را جایگزین می‌کند.',
    keyboard: [
      [btn('💾 ارسال بکاپ', 'bk:send')],
      [btn('♻️ بازیابی از آخرین بکاپ', 'bk:restore-last')],
      [btn('📤 بازیابی از فایل JSON', 'bk:restore-file')],
      backRow('main'),
    ],
  };
}

function settingsScreen(cfg: BotConfig, platform: BotPlatform): Screen {
  const lines = [
    '⚙️ تنظیمات ربات (نسخه کلودفلر)', '',
    `• ربات تلگرام: ${cfg.cfTelegramEnabled ? 'روشن (وب‌هوک)' : 'خاموش'}`,
    `• ربات بله: ${cfg.cfBaleEnabled ? 'روشن (وب‌هوک)' : 'خاموش'}`,
    `• اعلان‌ها: ${cfg.notificationsEnabled ? 'روشن' : 'خاموش'}`,
    `• مانیتور بودجه: ${cfg.cfMonitorEnabled ? `روشن (هر ${faNum(cfg.monitorIntervalMinutes)} دقیقه)` : 'خاموش'}`,
    `• آستانهٔ هشدار اعتبار: ${faNum(Math.round(cfg.creditAlertThreshold * 100))}٪`,
    `• توقف خودکار سرویس‌ها: ${cfg.cfAutoStopEnabled ? 'روشن' : 'خاموش'}`,
    '', 'این تنظیمات از بخش تنظیمات داشبورد وب تغییر می‌کند.',
  ];
  void platform;
  return { text: lines.join('\n'), keyboard: [backRow('main')] };
}

async function alertsScreen(env: ConfigEnv): Promise<Screen> {
  const rows = await env.DB.prepare(
    'SELECT title, message, timestamp, severity FROM alerts ORDER BY timestamp DESC LIMIT 10',
  ).all<any>().catch(() => ({ results: [] as any[] }));
  if (!rows.results.length) {
    return { text: '🔔 هشدارها\n\nهشداری ثبت نشده است.', keyboard: [backRow('main')] };
  }
  const lines = ['🔔 آخرین هشدارها', ''];
  for (const a of rows.results) {
    lines.push(`${a.severity === 'critical' ? '🔴' : a.severity === 'warning' ? '⚠️' : 'ℹ️'} ${a.title}`);
    if (a.message) lines.push(`   ${a.message}`);
  }
  return { text: lines.join('\n').slice(0, 3900), keyboard: [backRow('main')] };
}

// --- update dispatch ----------------------------------------------------------

interface Ctx {
  env: ConfigEnv; cfg: BotConfig; platform: BotPlatform;
  chatId: string; session: Session; deps: BotDeps;
  token: string;
}

async function reply(ctx: Ctx, screen: Screen, editMessageId?: number): Promise<void> {
  const opts = { fetchFn: ctx.deps.fetchFn, counter: ctx.deps.counter };
  if (editMessageId) {
    await editMessage(ctx.platform, ctx.token, ctx.chatId, editMessageId,
      screen.text, screen.keyboard, opts);
  } else {
    await sendMessage(ctx.platform, ctx.token, ctx.chatId,
      screen.text, screen.keyboard, opts);
  }
}

async function notice(ctx: Ctx, text: string, editMessageId?: number): Promise<void> {
  await reply(ctx, { text, keyboard: [backRow('main')] }, editMessageId);
}

function confirmScreen(ctx: Ctx, action: string, params: Record<string, string>, text: string): Screen {
  ctx.session.confirm = { action, params, exp: Date.now() + 120_000 };
  return {
    text,
    keyboard: [[btn('✅ تأیید', 'cfm:yes'), btn('❌ لغو', 'cfm:no')]],
  };
}

async function runServiceOp(ctx: Ctx, op: string, params: Record<string, unknown>): Promise<any> {
  const ref = ctx.session.service;
  if (!ref) throw new Error('سرویسی انتخاب نشده است؛ /start را بزنید');
  const token = await accountToken(ctx.env, ref.accountId);
  const counter = { calls: 0 };
  const result = await runOp(token, op, {
    projectId: ref.projectId, serviceId: ref.serviceId,
    environmentId: ref.environmentId || undefined, ...params,
  }, counter, ctx.deps.fetchFn);
  if (ctx.deps.counter) ctx.deps.counter.calls += counter.calls;
  if (result.mutating) await syncAccount(ctx.env, ref.accountId).catch(() => undefined);
  return result.data;
}

async function executeConfirmed(ctx: Ctx, action: string, params: Record<string, string>): Promise<Screen> {
  const accounts = await loadAccounts(ctx.env);
  switch (action) {
    case 'account-delete': {
      await ctx.env.DB.batch([
        ctx.env.DB.prepare('DELETE FROM sync_cache WHERE account_id = ?').bind(params.accountId),
        ctx.env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(params.accountId),
      ]);
      if (ctx.session.selectedAccountId === params.accountId) {
        delete ctx.session.selectedAccountId;
      }
      return accountsScreen(ctx.session, await loadAccounts(ctx.env), 0);
    }
    case 'project-delete': {
      const token = await accountToken(ctx.env, params.accountId);
      await runOp(token, 'projectDelete', { projectId: params.projectId },
        { calls: 0 }, ctx.deps.fetchFn);
      await syncAccount(ctx.env, params.accountId).catch(() => undefined);
      return projectsScreen(ctx.session, await loadAccounts(ctx.env), 0);
    }
    case 'svc-delete': {
      await runServiceOp(ctx, 'serviceDelete', {});
      delete ctx.session.service;
      return servicesScreen(ctx.session, await loadAccounts(ctx.env), 0);
    }
    case 'domain-delete': {
      await runServiceOp(ctx, 'domainDelete', { id: params.id, kind: params.kind });
      return domainsScreen(ctx);
    }
    case 'var-delete': {
      await runServiceOp(ctx, 'variableDelete', { name: params.name });
      return varsScreen(ctx);
    }
    case 'volume-delete': {
      await runServiceOp(ctx, 'volumeDelete', { volumeId: params.volumeId });
      return volumesScreen(ctx);
    }
    case 'backup-restore-last': {
      if (!ctx.cfg.lastBackupFileId) throw new Error('بکاپی ثبت نشده است');
      const content = await downloadBotFile('telegram', ctx.cfg.telegramBotToken,
        ctx.cfg.lastBackupFileId, { fetchFn: ctx.deps.fetchFn, counter: ctx.deps.counter });
      const obj = JSON.parse(content);
      const r = await ctx.deps.restoreBackup(obj);
      return {
        text: `✅ بازیابی انجام شد.\n👤 ${faNum(r.accounts)} اکانت · 🔔 ${faNum(r.alerts)} هشدار`,
        keyboard: [backRow('backup')],
      };
    }
    case 'backup-restore-file': {
      const content = await downloadBotFile(ctx.platform, ctx.token, params.fileId,
        { fetchFn: ctx.deps.fetchFn, counter: ctx.deps.counter });
      const obj = JSON.parse(content);
      const r = await ctx.deps.restoreBackup(obj);
      return {
        text: `✅ بازیابی انجام شد.\n👤 ${faNum(r.accounts)} اکانت · 🔔 ${faNum(r.alerts)} هشدار`,
        keyboard: [backRow('backup')],
      };
    }
    default:
      void accounts;
      return mainScreen(ctx.session, accounts);
  }
}

async function domainsScreen(ctx: Ctx): Promise<Screen> {
  const data = await runServiceOp(ctx, 'domainsList', {});
  const domains: any[] = data.domains || [];
  ctx.session.refs = domains.map((d) => ({ id: d.id, kind: d.kind || 'service', domain: d.domain }));
  const lines = [`🌐 دامنه‌های ${ctx.session.service?.serviceName || ''}`, ''];
  if (!domains.length) lines.push('دامنه‌ای ثبت نشده است.');
  for (const d of domains) {
    lines.push(`• ${d.domain}${d.targetPort ? ` (پورت ${faNum(d.targetPort)})` : ''}`);
  }
  const rows = domains.slice(0, 8).map((d, i) => [btn(`🗑 ${d.domain}`, `d:del:${i}`)]);
  rows.push([btn('➕ ساب‌دامین Railway', 'd:addsub'), btn('➕ دامنهٔ سفارشی', 'd:addcustom')]);
  rows.push(backRow('services:0'));
  return { text: lines.join('\n'), keyboard: rows };
}

async function varsScreen(ctx: Ctx): Promise<Screen> {
  const data = await runServiceOp(ctx, 'variablesList', {});
  const variables: Record<string, string> = data.variables || {};
  const names = Object.keys(variables).sort();
  ctx.session.refs = names.map((name) => ({ name }));
  const lines = [`🔑 متغیرهای ${ctx.session.service?.serviceName || ''}`, ''];
  if (!names.length) lines.push('متغیری ثبت نشده است.');
  for (const name of names.slice(0, 30)) {
    const v = variables[name] || '';
    lines.push(`• ${name} = ${v ? '••••••' : '(خالی)'}`);
  }
  if (names.length > 30) lines.push(`… و ${faNum(names.length - 30)} متغیر دیگر`);
  const rows = names.slice(0, 8).map((name, i) => [btn(`🗑 ${name}`, `v:del:${i}`)]);
  rows.push([btn('➕ افزودن متغیر', 'v:add')]);
  rows.push(backRow('services:0'));
  return { text: lines.join('\n').slice(0, 3900), keyboard: rows };
}

async function volumesScreen(ctx: Ctx): Promise<Screen> {
  const ref = ctx.session.service;
  if (!ref?.environmentId) {
    return { text: '💽 محیط سرویس مشخص نیست؛ اول سینک کنید.', keyboard: [backRow('services:0')] };
  }
  const data = await runServiceOp(ctx, 'volumeInstances', {});
  const items = (data.instances || []).filter((i: any) => i.serviceId === ref.serviceId);
  ctx.session.refs = items.map((i: any) => ({ volumeId: i.volume?.id || i.id }));
  const lines = [`💽 ولوم‌های ${ref.serviceName}`, ''];
  if (!items.length) lines.push('ولومی ثبت نشده است.');
  for (const i of items) {
    lines.push(`• ${i.volume?.name || 'ولوم'} — ${i.mountPath || ''} (${i.state || ''})`);
  }
  const rows = items.slice(0, 8).map((i: any, idx: number) => [
    btn(`🗑 ${i.volume?.name || i.mountPath || 'ولوم'}`, `vol:del:${idx}`),
  ]);
  rows.push([btn('➕ ساخت ولوم', 'vol:add')]);
  rows.push(backRow('services:0'));
  return { text: lines.join('\n'), keyboard: rows };
}

async function serviceSettingsScreen(ctx: Ctx): Promise<Screen> {
  const data = await runServiceOp(ctx, 'instanceConfig', {});
  const c = data.config || {};
  const show = (v: unknown) => (v ? String(v) : '(پیش‌فرض)');
  return {
    text: [
      `⚙️ تنظیمات ${ctx.session.service?.serviceName || ''}`, '',
      `بیلدر: ${show(c.builder)}`,
      `دستور بیلد: ${show(c.buildCommand)}`,
      `دستور اجرا: ${show(c.startCommand)}`,
      `ریشه: ${show(c.rootDirectory)}`,
      `مسیر هلث‌چک: ${show(c.healthcheckPath)}`,
      '', 'هر گزینه را بزنید تا مقدار جدید را ارسال کنید. با /cancel لغو می‌شود.',
    ].join('\n'),
    keyboard: [
      [btn('بیلدر', 'set:builder'), btn('دستور بیلد', 'set:buildCommand')],
      [btn('دستور اجرا', 'set:startCommand'), btn('ریشه', 'set:rootDirectory')],
      [btn('مسیر هلث‌چک', 'set:healthcheckPath')],
      backRow('services:0'),
    ],
  };
}

async function logsScreen(ctx: Ctx, kind: 'deploymentLogs' | 'buildLogs'): Promise<Screen> {
  const ref = ctx.session.service;
  if (!ref) return { text: 'سرویسی انتخاب نشده است.', keyboard: [backRow('services:0')] };
  const deps = await runServiceOp(ctx, 'deploymentsList', {});
  const list: any[] = deps.deployments || [];
  const latest = list.find((d) => d.serviceId === ref.serviceId) || list[0];
  if (!latest?.id) {
    return { text: '📋 دیپلویی برای این سرویس پیدا نشد.', keyboard: [backRow('services:0')] };
  }
  const data = await runServiceOp(ctx, kind, { deploymentId: latest.id, limit: 40 });
  const logs: any[] = data.logs || [];
  const lines = logs.slice(-40).map((l) =>
    typeof l === 'string' ? l : (l.message || l.text || JSON.stringify(l)).slice(0, 300));
  return {
    text: `📋 ${kind === 'buildLogs' ? 'لاگ بیلد' : 'لاگ دیپلوی'} — ${ref.serviceName}\n\n`
      + (lines.length ? lines.join('\n') : 'لاگی نیست.'),
    keyboard: [backRow('services:0')],
  };
}

function deployMenuScreen(ctx: Ctx): Screen {
  const scoped = ctx.session.selectedAccountId;
  if (!scoped) {
    return {
      text: 'ابتدا از «👤 اکانت‌ها» یک اکانت انتخاب کنید، بعد سرویس جدید بسازید.',
      keyboard: [[btn('👤 اکانت‌ها', 'm:accounts:0')], backRow('main')],
    };
  }
  return {
    text: '➕ سرویس جدید\nروش دیپلوی را انتخاب کنید:',
    keyboard: [
      [btn('🌐 GitHub', 'dep:github'), btn('🖼 ایمیج', 'dep:image')],
      [btn('🐳 Compose', 'dep:compose'), btn('📦 سورس (zip/tar.gz)', 'dep:source')],
      backRow('services:0'),
    ],
  };
}

async function handleCallback(ctx: Ctx, data: string, messageId?: number): Promise<void> {
  const accounts = await loadAccounts(ctx.env);
  const [head, arg, arg2] = data.split(':');
  const page = Number(arg2 ?? arg) || 0;

  if (head === 'm') {
    switch (arg) {
      case 'noop': return;
      case 'main': return reply(ctx, mainScreen(ctx.session, accounts), messageId);
      case 'status': return reply(ctx, statusScreen(scopeAccounts(accounts, ctx.session)), messageId);
      case 'accounts': return reply(ctx, accountsScreen(ctx.session, accounts, page), messageId);
      case 'projects': return reply(ctx, projectsScreen(ctx.session, accounts, page), messageId);
      case 'services': return reply(ctx, servicesScreen(ctx.session, accounts, page), messageId);
      case 'psvc': return reply(ctx,
        servicesScreen(ctx.session, accounts, page, ctx.session.projectId), messageId);
      case 'metrics': return notice(ctx,
        '📈 متریک\n\nبرای دیدن متریک زنده (CPU/حافظه/شبکه) از داشبورد وب استفاده کنید.', messageId);
      case 'logs': return notice(ctx,
        '📜 لاگ‌ها\n\nلاگ بیلد و دیپلوی را از داخل جزئیات هر سرویس ببینید:\nسرویس‌ها → انتخاب سرویس → «📋 لاگ دیپلوی / بیلد».', messageId);
      case 'backup': return reply(ctx, backupScreen(ctx.cfg), messageId);
      case 'settings': return reply(ctx, settingsScreen(ctx.cfg, ctx.platform), messageId);
      case 'alerts': return reply(ctx, await alertsScreen(ctx.env), messageId);
      default: return reply(ctx, mainScreen(ctx.session, accounts), messageId);
    }
  }

  if (head === 'cfm') {
    const pending = ctx.session.confirm;
    delete ctx.session.confirm;
    if (arg !== 'yes' || !pending || pending.exp < Date.now()) {
      return reply(ctx, mainScreen(ctx.session, accounts), messageId);
    }
    const screen = await executeConfirmed(ctx, pending.action, pending.params);
    return reply(ctx, screen, messageId);
  }

  if (head === 'a') {
    if (arg === 'all') {
      delete ctx.session.selectedAccountId;
      return reply(ctx, servicesScreen(ctx.session, accounts, 0), messageId);
    }
    if (arg === 'add') {
      ctx.session.pending = { kind: 'account-token' };
      return notice(ctx, 'توکن ریلوی اکانت جدید را ارسال کنید:\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'sync' || arg === 'tags' || arg === 'del') {
      const account = accounts.find((x) => x.id === ctx.session.selectedAccountId);
      if (!account) return notice(ctx, 'اکانتی انتخاب نشده است.', messageId);
      if (arg === 'sync') {
        const r = await syncAccount(ctx.env, account.id, { forceAudit: true });
        const fresh = (await loadAccounts(ctx.env)).find((x) => x.id === account.id) || account;
        await reply(ctx, {
          text: r.ok
            ? `✅ همگام‌سازی انجام شد\n🚀 پروژه‌ها: ${faNum(fresh.projects.length)}\n💳 اعتبار: ${money(fresh.creditRemaining)}`
            : `❌ سینک ناموفق: ${r.error || 'خطا'}`,
          keyboard: [backRow('accounts:0')],
        }, messageId);
        return;
      }
      if (arg === 'tags') {
        ctx.session.refs = account.tags.map((tag) => ({ tag }));
        const rows = account.tags.map((t, i) => [btn(`🗑 ${t}`, `tag:del:${i}`)]);
        rows.push([btn('➕ افزودن تگ', 'tag:add')]);
        rows.push(backRow('accounts:0'));
        return reply(ctx, {
          text: `🏷 تگ‌های ${account.name}\n\n${account.tags.length
            ? account.tags.map((t) => `• ${t}`).join('\n') : 'بدون تگ'}\n\nبرای حذف یک تگ روی آن بزنید:`,
          keyboard: rows,
        }, messageId);
      }
      return reply(ctx, confirmScreen(ctx, 'account-delete', { accountId: account.id },
        `⚠️ حذف اکانت «${account.name}»\n\nاکانت از داشبورد حذف می‌شود (توکن و پروژه‌های محلی). روی ریلوی چیزی حذف نمی‌شود.\n\nتأیید می‌کنید؟`), messageId);
    }
    const ref = ctx.session.refs?.[Number(arg)];
    const account = accounts.find((x) => x.id === ref?.accountId);
    if (!account) return notice(ctx, 'اکانت پیدا نشد؛ /start را بزنید.', messageId);
    ctx.session.selectedAccountId = account.id;
    return reply(ctx, accountDetailScreen(account), messageId);
  }

  if (head === 'tag') {
    const account = accounts.find((x) => x.id === ctx.session.selectedAccountId);
    if (!account) return notice(ctx, 'اکانتی انتخاب نشده است.', messageId);
    if (arg === 'add') {
      ctx.session.pending = { kind: 'tag-add' };
      return notice(ctx, 'نام تگ جدید را ارسال کنید:\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'del') {
      const tag = ctx.session.refs?.[Number(arg2)]?.tag;
      const tags = account.tags.filter((t) => t !== tag);
      await ctx.env.DB.prepare('UPDATE accounts SET tags = ?, updated_at = ? WHERE id = ?')
        .bind(JSON.stringify(tags), new Date().toISOString(), account.id).run();
      const fresh = (await loadAccounts(ctx.env)).find((x) => x.id === account.id) || account;
      return reply(ctx, accountDetailScreen(fresh), messageId);
    }
  }

  if (head === 'p') {
    if (arg === 'add') {
      if (!ctx.session.selectedAccountId) {
        return notice(ctx, 'ابتدا یک اکانت انتخاب کنید.', messageId);
      }
      ctx.session.pending = { kind: 'project-name' };
      return notice(ctx, 'نام پروژه جدید را ارسال کنید:\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'del') {
      const account = accounts.find((x) => x.id === ctx.session.selectedAccountId);
      const project = account?.projects.find((p) => p.id === ctx.session.projectId);
      if (!account || !project) return notice(ctx, 'پروژه پیدا نشد.', messageId);
      return reply(ctx, confirmScreen(ctx, 'project-delete',
        { accountId: account.id, projectId: project.id },
        `⚠️ حذف پروژه «${project.name}» روی ریلوی؟\n\nهمه سرویس‌هایش حذف می‌شوند. تأیید می‌کنید؟`), messageId);
    }
    const ref = ctx.session.refs?.[Number(arg)];
    if (!ref) return notice(ctx, 'پروژه پیدا نشد؛ /start را بزنید.', messageId);
    ctx.session.selectedAccountId = ref.accountId;
    ctx.session.projectId = ref.projectId;
    const account = accounts.find((x) => x.id === ref.accountId);
    const project = account?.projects.find((p) => p.id === ref.projectId);
    return reply(ctx, {
      text: `🚀 ${ref.name}\n👤 ${account?.name || ''}\n🖥 سرویس‌ها: ${faNum(project?.services?.length || 0)}`,
      keyboard: [
        [btn('🖥 سرویس‌های پروژه', 'm:psvc:0'), btn('➕ سرویس جدید', 'dep:menu')],
        [btn('🗑 حذف پروژه', 'p:del')],
        backRow('projects:0'),
      ],
    }, messageId);
  }

  if (head === 's') {
    const ref = ctx.session.refs?.[Number(arg)];
    if (!ref) return notice(ctx, 'سرویس پیدا نشد؛ /start را بزنید.', messageId);
    ctx.session.service = ref;
    ctx.session.selectedAccountId = ref.accountId;
    ctx.session.projectId = ref.projectId;
    return reply(ctx, serviceDetailScreen(ref, accounts), messageId);
  }

  if (head === 'svc') {
    const ref = ctx.session.service;
    if (!ref) return notice(ctx, 'سرویسی انتخاب نشده است؛ /start را بزنید.', messageId);
    if (arg === 'domains') return reply(ctx, await domainsScreen(ctx), messageId);
    if (arg === 'vars') return reply(ctx, await varsScreen(ctx), messageId);
    if (arg === 'volumes') return reply(ctx, await volumesScreen(ctx), messageId);
    if (arg === 'settings') return reply(ctx, await serviceSettingsScreen(ctx), messageId);
    if (arg === 'source') {
      ctx.session.pending = { kind: 'source-file', data: { mode: 'update' } };
      return notice(ctx,
        `📦 آپدیت سورس «${ref.serviceName}»\nفایل .zip یا .tar.gz سورس را به‌صورت Document بفرستید (حداکثر ۲۰ مگابایت، سقف دانلود ربات).\n\nبرای لغو /cancel`,
        messageId);
    }
    if (arg === 'logd') return reply(ctx, await logsScreen(ctx, 'deploymentLogs'), messageId);
    if (arg === 'logb') return reply(ctx, await logsScreen(ctx, 'buildLogs'), messageId);
    if (arg === 'del') {
      return reply(ctx, confirmScreen(ctx, 'svc-delete', {},
        `⚠️ حذف سرویس «${ref.serviceName}» روی ریلوی؟\n\nتأیید می‌کنید؟`), messageId);
    }
    const opMap: Record<string, [string, string]> = {
      restart: ['serviceRestart', '🔄 ریستارت انجام شد'],
      redeploy: ['serviceRedeploy', '🔁 دیپلوی مجدد شروع شد'],
      update: ['serviceManualUpdate', '📦 آپدیت از سورس شروع شد'],
      stop: ['serviceStop', '⏸ سرویس متوقف شد'],
      start: ['serviceRedeploy', '▶️ استارت سرویس شروع شد'],
    };
    const mapped = opMap[arg];
    if (mapped) {
      await runServiceOp(ctx, mapped[0], {});
      const fresh = await loadAccounts(ctx.env);
      await reply(ctx, {
        text: `✅ ${mapped[1]} — ${ref.serviceName}`,
        keyboard: [[btn('🖥 بازگشت به سرویس', 'svc:back')], backRow('services:0')],
      }, messageId);
      void fresh;
      return;
    }
    if (arg === 'back') return reply(ctx, serviceDetailScreen(ref, accounts), messageId);
  }

  if (head === 'd') {
    if (arg === 'addsub') {
      ctx.session.pending = { kind: 'domain-port' };
      return notice(ctx, 'پورت مقصد ساب‌دامین را ارسال کنید (مثلاً 3000) یا برای پیش‌فرض «-» بفرستید:\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'addcustom') {
      ctx.session.pending = { kind: 'domain-custom' };
      return notice(ctx, 'دامنهٔ سفارشی را ارسال کنید (مثلاً app.example.com):\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'del') {
      const ref = ctx.session.refs?.[Number(arg2)];
      if (!ref) return notice(ctx, 'دامنه پیدا نشد.', messageId);
      return reply(ctx, confirmScreen(ctx, 'domain-delete',
        { id: ref.id, kind: ref.kind },
        `⚠️ حذف دامنه «${ref.domain}»؟\n\nتأیید می‌کنید؟`), messageId);
    }
  }

  if (head === 'v') {
    if (arg === 'add') {
      ctx.session.pending = { kind: 'var-name' };
      return notice(ctx, 'نام متغیر را ارسال کنید:\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'del') {
      const name = ctx.session.refs?.[Number(arg2)]?.name;
      if (!name) return notice(ctx, 'متغیر پیدا نشد.', messageId);
      return reply(ctx, confirmScreen(ctx, 'var-delete', { name },
        `⚠️ حذف متغیر «${name}»؟\n\nتأیید می‌کنید؟`), messageId);
    }
  }

  if (head === 'vol') {
    if (arg === 'add') {
      ctx.session.pending = { kind: 'volume-mount' };
      return notice(ctx, 'مسیر مونت ولوم را ارسال کنید (مثلاً /app/data):\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'del') {
      const volumeId = ctx.session.refs?.[Number(arg2)]?.volumeId;
      if (!volumeId) return notice(ctx, 'ولوم پیدا نشد.', messageId);
      return reply(ctx, confirmScreen(ctx, 'volume-delete', { volumeId },
        '⚠️ حذف این ولوم؟ داده‌هایش از بین می‌رود.\n\nتأیید می‌کنید؟'), messageId);
    }
  }

  if (head === 'set') {
    const labels: Record<string, string> = {
      builder: 'بیلدر (RAILPACK یا DOCKERFILE یا NIXPACKS)',
      buildCommand: 'دستور بیلد', startCommand: 'دستور اجرا',
      rootDirectory: 'مسیر ریشه', healthcheckPath: 'مسیر هلث‌چک',
    };
    if (labels[arg]) {
      ctx.session.pending = { kind: 'setting', data: { field: arg } };
      return notice(ctx,
        `مقدار جدید ${labels[arg]} را ارسال کنید (برای پاک‌کردن «-» بفرستید):\n\nبرای لغو /cancel`, messageId);
    }
  }

  if (head === 'dep') {
    if (arg === 'menu') return reply(ctx, deployMenuScreen(ctx), messageId);
    if (!ctx.session.selectedAccountId) {
      return notice(ctx, 'ابتدا یک اکانت انتخاب کنید.', messageId);
    }
    if (arg === 'github') {
      ctx.session.pending = { kind: 'github-repo' };
      return notice(ctx, 'آدرس ریپوی گیت‌هاب را ارسال کنید (owner/repo):\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'image') {
      ctx.session.pending = { kind: 'image-name' };
      return notice(ctx, 'نام ایمیج داکر را ارسال کنید (مثلاً nginx:latest):\n\nبرای لغو /cancel', messageId);
    }
    if (arg === 'source') {
      ctx.session.pending = { kind: 'source-file', data: { mode: 'create' } };
      return notice(ctx,
        '📦 ساخت سرویس از سورس\nفایل .zip یا .tar.gz سورس را به‌صورت Document بفرستید (حداکثر ۲۰ مگابایت، سقف دانلود ربات). برای سورس بزرگ‌تر از پنل وب استفاده کنید.\n\nبرای لغو /cancel',
        messageId);
    }
    if (arg === 'compose') {
      ctx.session.pending = { kind: 'compose-file' };
      return notice(ctx, 'متن docker-compose (YAML) را ارسال کنید:\n\nبرای لغو /cancel', messageId);
    }
  }

  if (head === 'bk') {
    if (arg === 'send') {
      const { content, fileName } = await ctx.deps.exportBackup();
      const sent = await sendDocument(ctx.platform, ctx.token, ctx.chatId,
        content, fileName, `پشتیبان دیتابیس — ${fileName}`,
        { fetchFn: ctx.deps.fetchFn, counter: ctx.deps.counter });
      if (ctx.platform === 'telegram') {
        const cfg = await getBotConfig(ctx.env);
        cfg.lastBackupAt = new Date().toISOString();
        cfg.lastBackupFileId = sent.fileId;
        cfg.lastBackupFileName = sent.fileName;
        cfg.lastBackupMessageId = sent.messageId;
        await saveBotConfig(ctx.env, cfg);
        ctx.cfg = cfg;
      }
      return reply(ctx, backupScreen(ctx.cfg), messageId);
    }
    if (arg === 'restore-last') {
      if (!ctx.cfg.lastBackupFileId) return notice(ctx, 'بکاپی ثبت نشده است.', messageId);
      return reply(ctx, confirmScreen(ctx, 'backup-restore-last', {},
        `⚠️ بازیابی از بکاپ ${ctx.cfg.lastBackupFileName || ''}\n`
        + 'اکانت‌ها و هشدارهای فعلی جایگزین می‌شوند. تأیید می‌کنید؟'), messageId);
    }
    if (arg === 'restore-file') {
      ctx.session.pending = { kind: 'backup-json' };
      return notice(ctx, 'فایل JSON بکاپ را بفرستید:\n\nبرای لغو /cancel', messageId);
    }
  }

  return reply(ctx, mainScreen(ctx.session, accounts), messageId);
}

async function handleText(ctx: Ctx, rawText: string, documentFileId?: string): Promise<void> {
  const text = rawText.trim();
  const accounts = await loadAccounts(ctx.env);

  if (documentFileId) {
    if (ctx.session.pending?.kind === 'source-file') {
      const mode = ctx.session.pending.data?.mode || 'create';
      delete ctx.session.pending;
      await deployBotSource(ctx, accounts, documentFileId, text, mode);
      return;
    }
    if (ctx.session.pending?.kind === 'backup-json' || /\.json$/i.test(text)) {
      delete ctx.session.pending;
      await reply(ctx, confirmScreen(ctx, 'backup-restore-file', { fileId: documentFileId },
        '⚠️ بازیابی از این فایل بکاپ؟\nاکانت‌ها و هشدارهای فعلی جایگزین می‌شوند. تأیید می‌کنید؟'));
      return;
    }
    return notice(ctx, 'این فایل شناخته نشد. برای دیپلوی سورس از «➕ سرویس جدید ← 📦 سورس» و برای بازیابی بکاپ از منوی 💾 بکاپ اقدام کنید.');
  }

  if (text === '/cancel') {
    delete ctx.session.pending;
    delete ctx.session.confirm;
    await reply(ctx, { text: 'لغو شد.', keyboard: [backRow('main')] });
    return;
  }
  if (text === '/start' || text === '/menu') {
    delete ctx.session.pending;
    await reply(ctx, mainScreen(ctx.session, accounts));
    return;
  }
  if (text === '/status') return reply(ctx, statusScreen(scopeAccounts(accounts, ctx.session)));
  if (text === '/accounts') return reply(ctx, accountsScreen(ctx.session, accounts, 0));
  if (text === '/backup') return reply(ctx, backupScreen(ctx.cfg));
  if (text === '/alerts') return reply(ctx, await alertsScreen(ctx.env));

  const pending = ctx.session.pending;
  if (!pending) {
    await reply(ctx, {
      text: 'دستور شناخته نشد. منوی اصلی:',
      keyboard: mainScreen(ctx.session, accounts).keyboard,
    });
    return;
  }
  const data = pending.data || {};
  const done = async (screen: Screen) => {
    delete ctx.session.pending;
    await reply(ctx, screen);
  };

  switch (pending.kind) {
    case 'account-token': {
      const counter = { calls: 0 };
      let me: any;
      try {
        me = await fetchMe(text, counter, ctx.deps.fetchFn);
      } catch (e) {
        return notice(ctx, `❌ ${e instanceof RailwayError ? e.message : 'توکن نامعتبر است'}\n\nدوباره توکن را بفرستید یا /cancel`);
      }
      const fields = fieldsFromMe(me, null);
      ctx.session.pending = {
        kind: 'account-name',
        data: {
          tokenEnc: await encryptText(text, ctx.env.TOKEN_ENCRYPTION_KEY!),
          suggested: fields.workspaceName || me.email || 'اکانت جدید',
          email: me.email || '',
        },
      };
      return notice(ctx,
        `✅ توکن معتبر است (${me.email || ''}).\nنام اکانت را ارسال کنید یا برای «${ctx.session.pending.data!.suggested}» نقطه (.) بفرستید:`);
    }
    case 'account-name': {
      const name = text === '.' ? (data.suggested || 'اکانت جدید') : text.slice(0, 120);
      const id = crypto.randomUUID();
      const ts = new Date().toISOString();
      const count = await ctx.env.DB.prepare('SELECT COUNT(*) AS c FROM accounts')
        .first<{ c: number }>();
      await ctx.env.DB.prepare(
        `INSERT INTO accounts (id, name, email, token_enc, color, tags, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, '#6b8e23', '[]', ?, ?, ?)`,
      ).bind(id, name, data.email || '', data.tokenEnc, count?.c ?? 0, ts, ts).run();
      ctx.session.selectedAccountId = id;
      const r = await syncAccount(ctx.env, id, { forceAudit: true });
      const fresh = (await loadAccounts(ctx.env)).find((a) => a.id === id);
      return done({
        text: r.ok && fresh
          ? `✅ اکانت «${name}» اضافه و سینک شد.\n💳 اعتبار: ${money(fresh.creditRemaining)} از ${money(fresh.creditLimit)}`
          : `✅ اکانت «${name}» اضافه شد؛ سینک اول ناموفق بود: ${r.error || ''}`,
        keyboard: [backRow('accounts:0')],
      });
    }
    case 'tag-add': {
      const account = accounts.find((a) => a.id === ctx.session.selectedAccountId);
      if (!account) return done(mainScreen(ctx.session, accounts));
      const tags = [...new Set([...account.tags, text.slice(0, 40)])].slice(0, 20);
      await ctx.env.DB.prepare('UPDATE accounts SET tags = ?, updated_at = ? WHERE id = ?')
        .bind(JSON.stringify(tags), new Date().toISOString(), account.id).run();
      const fresh = (await loadAccounts(ctx.env)).find((a) => a.id === account.id) || account;
      return done(accountDetailScreen(fresh));
    }
    case 'project-name': {
      const accountId = ctx.session.selectedAccountId!;
      const token = await accountToken(ctx.env, accountId);
      const account = accounts.find((a) => a.id === accountId);
      await runOp(token, 'projectCreate',
        { name: text.slice(0, 80), workspaceId: undefined },
        { calls: 0 }, ctx.deps.fetchFn);
      void account;
      await syncAccount(ctx.env, accountId).catch(() => undefined);
      return done(projectsScreen(ctx.session, await loadAccounts(ctx.env), 0));
    }
    case 'github-repo': {
      ctx.session.pending = { kind: 'github-branch', data: { repo: text } };
      return notice(ctx, 'نام برنچ را ارسال کنید یا برای main نقطه (.) بفرستید:');
    }
    case 'github-branch': {
      const accountId = ctx.session.selectedAccountId!;
      const token = await accountToken(ctx.env, accountId);
      await runOp(token, 'deployGithub', {
        repo: data.repo, branch: text === '.' ? 'main' : text,
        projectId: ctx.session.projectId || undefined,
      }, { calls: 0 }, ctx.deps.fetchFn);
      await syncAccount(ctx.env, accountId).catch(() => undefined);
      return done({
        text: `✅ دیپلوی ${data.repo} شروع شد.`,
        keyboard: [backRow('services:0')],
      });
    }
    case 'image-name': {
      const accountId = ctx.session.selectedAccountId!;
      const token = await accountToken(ctx.env, accountId);
      const name = text.split('/').pop()?.split(':')[0] || 'new-service';
      await runOp(token, 'deployServiceCreate', {
        name, image: text, projectId: ctx.session.projectId || undefined,
      }, { calls: 0 }, ctx.deps.fetchFn);
      await syncAccount(ctx.env, accountId).catch(() => undefined);
      return done({
        text: `✅ سرویس ایمیج ${text} ساخته شد.`,
        keyboard: [backRow('services:0')],
      });
    }
    case 'compose-file': {
      const accountId = ctx.session.selectedAccountId!;
      const token = await accountToken(ctx.env, accountId);
      await runOp(token, 'deployCompose', {
        yaml: rawText, projectId: ctx.session.projectId || undefined,
      }, { calls: 0 }, ctx.deps.fetchFn);
      await syncAccount(ctx.env, accountId).catch(() => undefined);
      return done({ text: '✅ کامپوز ایمپورت شد.', keyboard: [backRow('services:0')] });
    }
    case 'var-name': {
      ctx.session.pending = { kind: 'var-value', data: { name: text.slice(0, 100) } };
      return notice(ctx, `مقدار متغیر ${data.name || text} را ارسال کنید:`);
    }
    case 'var-value': {
      await runServiceOp(ctx, 'variableUpsert', { name: data.name, value: rawText });
      return done(await varsScreen(ctx));
    }
    case 'domain-port': {
      const port = text === '-' ? undefined : Number(text);
      if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
        return notice(ctx, 'پورت معتبر نیست؛ عددی بین ۱ تا ۶۵۵۳۵ بفرستید یا «-»:');
      }
      const result = await runServiceOp(ctx, 'domainCreateSubdomain',
        { targetPort: port });
      const domain = result.domain?.domain || '';
      return done({
        text: `✅ ساب‌دامین ساخته شد${domain ? `: ${domain}` : ''}`,
        keyboard: [backRow('services:0')],
      });
    }
    case 'domain-custom': {
      const result = await runServiceOp(ctx, 'domainCreateCustom', { domain: text });
      const d = result.domain || {};
      const dns = d.dnsRecord || d.verificationDnsRecord || null;
      return done({
        text: `✅ دامنهٔ سفارشی ثبت شد: ${d.domain || text}`
          + (dns ? `\nرکورد DNS لازم: ${JSON.stringify(dns).slice(0, 300)}` : '')
          + '\nصدور گواهی از داشبورد وب انجام می‌شود.',
        keyboard: [backRow('services:0')],
      });
    }
    case 'volume-mount': {
      const mountPath = text.startsWith('/') ? text : '/app/data';
      await runServiceOp(ctx, 'volumeCreate', { mountPath });
      return done(await volumesScreen(ctx));
    }
    case 'setting': {
      await runServiceOp(ctx, 'instanceUpdate',
        { [data.field]: text === '-' ? '' : text });
      return done(await serviceSettingsScreen(ctx));
    }
    default:
      delete ctx.session.pending;
      return reply(ctx, mainScreen(ctx.session, accounts));
  }
}

/** Process one Bot API update. Returns false when the chat is not an
 *  admin (silently ignored, same as the Railway bot). */
export async function handleBotUpdate(
  env: ConfigEnv, cfg: BotConfig, platform: BotPlatform,
  update: any, deps: BotDeps,
): Promise<boolean> {
  const cq = update?.callback_query;
  const msg = update?.message;
  const chatId = String(cq?.message?.chat?.id ?? msg?.chat?.id ?? '');
  if (!chatId || !isAdminChat(cfg, platform, chatId)) return false;
  const token = botToken(cfg, platform);
  if (!token) return false;
  const session = await loadSession(env, platform, chatId);
  const ctx: Ctx = { env, cfg, platform, chatId, session, deps, token };
  try {
    if (cq) {
      await answerCallback(platform, token, String(cq.id), undefined,
        { fetchFn: deps.fetchFn, counter: deps.counter });
      await handleCallback(ctx, String(cq.data || ''),
        typeof cq.message?.message_id === 'number' ? cq.message.message_id : undefined);
    } else if (msg) {
      const doc = msg.document;
      await handleText(ctx, String(msg.text || msg.caption || doc?.file_name || ''),
        doc?.file_id ? String(doc.file_id) : undefined);
    }
  } catch (e) {
    const message = e instanceof RailwayError || e instanceof Error
      ? e.message : 'خطای ناشناخته';
    console.error('bot update failed', platform, message);
    await sendMessage(platform, token, chatId, `❌ خطا: ${message.slice(0, 300)}`,
      undefined, { fetchFn: deps.fetchFn, counter: deps.counter }).catch(() => undefined);
  } finally {
    await saveSession(env, platform, chatId, session);
  }
  return true;
}

// --- Bale webhook -------------------------------------------------------------
// Bale's Bot API supports setWebhook/deleteWebhook/getWebhookInfo like
// Telegram, but documents no secret_token header: the secret is the
// last URL path segment (generated here, stored only inside the
// encrypted config blob, never returned by the API or written to a
// backup). While the webhook is set, getUpdates must NOT be called.

export function baleWebhookUrl(origin: string, secret: string): string {
  return `${origin.replace(/\/+$/, '')}/api/bot/bale/webhook/${secret}`;
}

function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface BaleWebhookResult {
  ok: boolean;
  registered: boolean;
  skipped?: boolean;
  pendingUpdateCount?: number;
  error?: string;
}

/** Make sure Bale's webhook points at this panel. Used on enable
 *  (force), once after the v13 deploy for an already-enabled bot
 *  (secret still empty), and as a rare cron self-heal (re-check at
 *  most every 30min when healthy, retry after 5min when not).
 *  Never enables the gate itself; the caller owns cfBaleEnabled. */
export async function ensureBaleWebhook(
  env: ConfigEnv, cfg: BotConfig, origin: string,
  deps: Pick<BotDeps, 'fetchFn' | 'counter'> = {}, force = false,
): Promise<BaleWebhookResult> {
  if (!cfg.baleBotToken) return { ok: false, registered: false, error: 'توکن بله ذخیره نشده است' };
  const panelOrigin = (origin || cfg.cfPanelOrigin || '').replace(/\/+$/, '');
  if (!panelOrigin) return { ok: false, registered: false, error: 'آدرس پنل مشخص نیست' };
  const now = Date.now();
  const checkedAgo = now - (cfg.cfBaleWebhookCheckedAt || 0);
  if (!force && cfg.cfBaleWebhookSecret && cfg.cfPanelOrigin === panelOrigin
      && checkedAgo < 5 * 60_000) {
    return { ok: cfg.cfBaleWebhookOk, registered: false, skipped: true };
  }
  const secretIsNew = !cfg.cfBaleWebhookSecret;
  if (secretIsNew) cfg.cfBaleWebhookSecret = newWebhookSecret();
  cfg.cfPanelOrigin = panelOrigin;
  const url = baleWebhookUrl(panelOrigin, cfg.cfBaleWebhookSecret);
  const opts = { fetchFn: deps.fetchFn, counter: deps.counter };
  try {
    // Persist the secret BEFORE setWebhook: Bale can deliver a queued
    // update within a second of registration, and a handler that does
    // not know the secret yet answers 401 — after which Bale may stop
    // delivering altogether (observed live 2026-12-26).
    if (secretIsNew) await saveBotConfig(env, cfg);
    let info: any = null;
    try {
      info = await botApi<any>('bale', cfg.baleBotToken, 'getWebhookInfo', {}, opts);
    } catch { /* fall through and (re)register */ }
    let registered = false;
    // Re-register ONLY when the URL is wrong/missing. A pending queue
    // or a delivery error with the correct URL is handled by the cron
    // drain; delete+set churn on every enable/check wedges Bale's
    // delivery further (observed live 2026-12-26: instant replies
    // stopped after repeated re-registrations, queue grew, and only
    // the minute drain answered).
    if (info?.url !== url) {
      // We had a healthy registration and now it is gone/changed:
      // another instance with the same token (e.g. the Railway
      // version's polling bot) deleted or replaced it. Record it so
      // the fight is visible in Settings instead of silent silence.
      if (cfg.cfBaleWebhookOk && cfg.cfBaleWebhookCheckedAt) {
        await recordBaleWebhookConflict(env).catch(() => undefined);
      }
      const reg = await registerBaleWebhook(cfg, url, opts);
      if (!reg.ok) throw Object.assign(
        new Error(reg.error || 'وب‌هوک بله ثبت نشد'), { fa: true });
      registered = true;
      info = reg.info;
    }
    cfg.cfBaleWebhookCheckedAt = now;
    cfg.cfBaleWebhookOk = true;
    cfg.cfBaleWebhookPending = typeof info?.pending_update_count === 'number'
      ? info.pending_update_count : 0;
    cfg.cfBaleWebhookLastError = typeof info?.last_error_message === 'string'
      ? info.last_error_message.slice(0, 200) : '';
    await saveBotConfig(env, cfg);
    return {
      ok: true, registered,
      pendingUpdateCount: cfg.cfBaleWebhookPending,
    };
  } catch (e) {
    const message = (e as { fa?: boolean })?.fa && e instanceof Error
      ? e.message : botErrorFa(e, 'bale');
    cfg.cfBaleWebhookCheckedAt = now;
    cfg.cfBaleWebhookOk = false;
    cfg.cfBaleWebhookLastError = message;
    await saveBotConfig(env, cfg).catch(() => undefined);
    return { ok: false, registered: false, error: message };
  }
}

// Webhook health markers live in their own settings rows, not the
// encrypted config blob: the blob is rewritten whole by several
// writers (cron, settings, enable), and a stale snapshot must never
// resurrect an old gate/health state.
const BALE_HEALTH_KEYS = {
  conflictAt: 'bale_webhook_conflict_at',
  conflictCount: 'bale_webhook_conflict_count',
  lastWebhookAt: 'bale_last_webhook_at',
  lastDrainAt: 'bale_last_drain_at',
} as const;

async function recordBaleWebhookConflict(env: ConfigEnv): Promise<void> {
  const prev = Number(await getSetting(env, BALE_HEALTH_KEYS.conflictCount)) || 0;
  await env.DB.batch([
    setSettingStmt(env, BALE_HEALTH_KEYS.conflictAt, String(Date.now())),
    setSettingStmt(env, BALE_HEALTH_KEYS.conflictCount, String(prev + 1)),
  ]);
}

export async function markBaleWebhookDelivery(env: ConfigEnv): Promise<void> {
  await setSettingStmt(env, BALE_HEALTH_KEYS.lastWebhookAt,
    String(Date.now())).run().catch(() => undefined);
}

export interface BaleWebhookHealth {
  conflictAt: number | null;
  conflictCount: number;
  lastWebhookAt: number | null;
  lastDrainAt: number | null;
}

export async function getBaleWebhookHealth(
  env: ConfigEnv,
): Promise<BaleWebhookHealth> {
  const num = async (key: string) => {
    const v = Number(await getSetting(env, key).catch(() => null)) || 0;
    return v > 0 ? v : null;
  };
  return {
    conflictAt: await num(BALE_HEALTH_KEYS.conflictAt),
    conflictCount: (await num(BALE_HEALTH_KEYS.conflictCount)) || 0,
    lastWebhookAt: await num(BALE_HEALTH_KEYS.lastWebhookAt),
    lastDrainAt: await num(BALE_HEALTH_KEYS.lastDrainAt),
  };
}

/** setWebhook + verify via getWebhookInfo, one retry. Never swallows
 *  a failed registration: callers record it visibly. Only `url` is
 *  documented for Bale setWebhook; send nothing else. */
async function registerBaleWebhook(
  cfg: BotConfig, url: string,
  opts: { fetchFn?: FetchFn; counter?: BotCallCounter },
): Promise<{ ok: boolean; info: any; error?: string }> {
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await botApi('bale', cfg.baleBotToken, 'setWebhook', { url }, opts);
      const info = await botApi<any>('bale', cfg.baleBotToken,
        'getWebhookInfo', {}, opts).catch(() => null);
      if (!info || info.url === url) return { ok: true, info };
      lastError = 'وب‌هوک بله ثبت نشد';
    } catch (e) {
      lastError = botErrorFa(e, 'bale');
    }
  }
  return { ok: false, info: null, error: lastError };
}

export interface BaleQueueCheck {
  pending: number;
  conflict: boolean;
  lastError: string;
  info: any;
  error?: string;
}

/** One getWebhookInfo probe (1 subrequest): is Bale's delivery queue
 *  wedged (pending > 0) or was the registration removed/replaced by
 *  another instance with the same token (conflict)? */
export async function checkBaleQueue(
  cfg: BotConfig, origin: string,
  deps: Pick<BotDeps, 'fetchFn' | 'counter'> = {},
): Promise<BaleQueueCheck> {
  const opts = { fetchFn: deps.fetchFn, counter: deps.counter };
  let info: any = null;
  try {
    info = await botApi<any>('bale', cfg.baleBotToken, 'getWebhookInfo', {}, opts);
  } catch (e) {
    return {
      pending: 0, conflict: false, lastError: '', info: null,
      error: botErrorFa(e, 'bale'),
    };
  }
  const url = baleWebhookUrl(origin || cfg.cfPanelOrigin, cfg.cfBaleWebhookSecret);
  return {
    pending: typeof info?.pending_update_count === 'number'
      ? info.pending_update_count : 0,
    conflict: info?.url !== url,
    lastError: typeof info?.last_error_message === 'string'
      ? info.last_error_message.slice(0, 200) : '',
    info,
  };
}

/** Hybrid delivery safety net, run from the minute cron.
 *  Every run asks Bale for getWebhookInfo and compares the URL:
 *  - URL missing/changed (another instance with the same token
 *    deleted/replaced it): record a visible conflict, drain any
 *    queued updates, re-register immediately.
 *  - URL correct but updates pending (Bale delivery wedged, observed
 *    live 2026-12-26): briefly delete the webhook, drain the queue
 *    with getUpdates (dedup makes redelivery harmless), process,
 *    re-register and verify. Webhook stays the instant path; the
 *    cron's in-minute fast loop (baleFastLoop) bounds the wedged
 *    case to a few seconds instead of ~1 minute. */
export async function drainBalePending(
  env: ConfigEnv, cfg: BotConfig, origin: string,
  deps: BotDeps, preChecked?: BaleQueueCheck,
): Promise<{ pending: number; processed: number; conflict?: boolean; error?: string }> {
  const opts = { fetchFn: deps.fetchFn, counter: deps.counter };
  let chk = preChecked;
  if (!chk || !cfg.cfBaleWebhookSecret) {
    const ensured = await ensureBaleWebhook(env, cfg, origin, deps);
    if (!ensured.ok) return { pending: 0, processed: 0, error: ensured.error };
    // ensure() skips its check for 5min when healthy; registration can
    // be deleted and delivery can wedge inside that window, so always
    // ask Bale directly here — this is the every-minute check.
    chk = await checkBaleQueue(cfg, origin, deps);
    if (chk.error) return { pending: 0, processed: 0, error: chk.error };
  }
  const url = baleWebhookUrl(origin || cfg.cfPanelOrigin, cfg.cfBaleWebhookSecret);
  const pending = chk.pending;
  const conflict = chk.conflict;
  const changed = cfg.cfBaleWebhookPending !== pending
    || cfg.cfBaleWebhookLastError !== chk.lastError
    || !cfg.cfBaleWebhookOk;
  cfg.cfBaleWebhookPending = pending;
  cfg.cfBaleWebhookLastError = chk.lastError;
  if (!pending && !conflict) {
    const prevCheckedAt = cfg.cfBaleWebhookCheckedAt || 0;
    cfg.cfBaleWebhookCheckedAt = Date.now();
    cfg.cfBaleWebhookOk = true;
    // Healthy and unchanged: skip the config write (the fast loop
    // probes every few seconds; a D1 write per probe would eat the
    // subrequest budget). Persist at least every 5 minutes so the
    // Settings freshness display stays honest.
    if (changed || Date.now() - prevCheckedAt > 5 * 60_000) {
      await saveBotConfig(env, cfg).catch(() => undefined);
    }
    return { pending: 0, processed: 0 };
  }
  if (conflict) {
    await recordBaleWebhookConflict(env).catch(() => undefined);
    console.log('bale webhook conflict: registration missing/changed, re-registering');
  }
  let processed = 0;
  let registerError = '';
  try {
    if (pending > 0) {
      await botApi('bale', cfg.baleBotToken, 'deleteWebhook', {}, opts)
        .catch(() => undefined);
      let updates = await botApi<any[]>('bale', cfg.baleBotToken,
        'getUpdates', { limit: 100, timeout: 0 }, opts).catch(() => []);
      if (!Array.isArray(updates) || !updates.length) {
        // Bale may need a beat after deleteWebhook before the queue
        // is readable via getUpdates (observed pending>0, empty list).
        await new Promise((r) => setTimeout(r, 1200));
        updates = await botApi<any[]>('bale', cfg.baleBotToken,
          'getUpdates', { limit: 100, timeout: 0 }, opts).catch(() => []);
      }
      const list = Array.isArray(updates) ? updates.slice(0, 5) : [];
      let maxId = 0;
      for (const u of list) {
        maxId = Math.max(maxId, Number(u?.update_id) || 0);
        if (await handleBaleWebhookUpdate(env, cfg, u, deps)) processed++;
      }
      if (maxId) {
        // Confirm consumption so Bale drops them from the queue.
        await botApi('bale', cfg.baleBotToken, 'getUpdates',
          { offset: maxId + 1, limit: 1, timeout: 0 }, opts).catch(() => undefined);
      }
      await setSettingStmt(env, BALE_HEALTH_KEYS.lastDrainAt,
        String(Date.now())).run().catch(() => undefined);
    }
  } finally {
    const reg = await registerBaleWebhook(cfg, url, opts);
    cfg.cfBaleWebhookCheckedAt = Date.now();
    cfg.cfBaleWebhookOk = reg.ok;
    cfg.cfBaleWebhookPending = typeof reg.info?.pending_update_count === 'number'
      ? reg.info.pending_update_count
      : Math.max(0, pending - processed);
    if (!reg.ok) {
      registerError = reg.error || 'وب‌هوک بله ثبت نشد';
      cfg.cfBaleWebhookLastError = registerError.slice(0, 200);
      // Retry registration next cron instead of trusting the skip.
      cfg.cfBaleWebhookCheckedAt = 0;
    }
    await saveBotConfig(env, cfg).catch(() => undefined);
  }
  return {
    pending, processed,
    ...(conflict ? { conflict: true } : {}),
    ...(registerError ? { error: registerError } : {}),
  };
}

/** Subrequest budget for one cron invocation (free plan: 50 total,
 *  D1 included). `spent` is the caller's running estimate; the loop
 *  never spends the `reserve` kept for one queue drain + reply. */
export interface BaleLoopBudget {
  spent: number;
  cap: number;
  reserve: number;
}

export interface BaleFastLoopResult {
  checks: number;
  drains: number;
  processed: number;
  stopped: 'deadline' | 'budget' | 'gate-off';
}

/** In-minute fast loop: Cloudflare cron cannot fire more often than
 *  once a minute, but one invocation may wait (sleeping is not CPU),
 *  so after the essential cron work this probes Bale's delivery
 *  queue every ~3s until just before the next cron tick and drains
 *  immediately if delivery wedged. That turns the wedged-webhook
 *  reply delay from up to ~1 minute into a few seconds, panel open
 *  or closed. Each probe is 1 subrequest; the budget guard keeps
 *  the whole invocation safely under the 50 cap and always leaves
 *  room for one drain. */
export async function baleFastLoop(
  env: ConfigEnv, cfg: BotConfig, origin: string, deps: BotDeps,
  opts: {
    deadlineMs: number;
    intervalMs?: number;
    budget: BaleLoopBudget;
    sleepFn?: (ms: number) => Promise<void>;
    nowFn?: () => number;
    refreshCfg?: () => Promise<BotConfig | null>;
  },
): Promise<BaleFastLoopResult> {
  const intervalMs = opts.intervalMs ?? 3000;
  const sleep = opts.sleepFn
    ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.nowFn ?? Date.now;
  const budget = opts.budget;
  let checks = 0;
  let drains = 0;
  let processed = 0;
  let lastRefresh = now();
  for (;;) {
    if (now() >= opts.deadlineMs) {
      return { checks, drains, processed, stopped: 'deadline' };
    }
    if (budget.spent + 1 + budget.reserve > budget.cap) {
      return { checks, drains, processed, stopped: 'budget' };
    }
    // Gate may be switched off mid-minute; re-read at most every 20s
    // (1 D1 subrequest, counted) and stop promptly if so.
    if (opts.refreshCfg && now() - lastRefresh >= 20_000) {
      const fresh = await opts.refreshCfg().catch(() => null);
      budget.spent += 1;
      lastRefresh = now();
      if (fresh) {
        cfg = fresh;
        if (!cfg.cfBaleEnabled || !cfg.baleBotToken) {
          return { checks, drains, processed, stopped: 'gate-off' };
        }
      }
    }
    const chk = await checkBaleQueue(cfg, origin, deps);
    budget.spent += 1;
    checks++;
    if (!chk.error && (chk.pending > 0 || chk.conflict)) {
      const counterBefore = deps.counter?.calls ?? 0;
      const r = await drainBalePending(env, cfg, origin, deps, chk)
        .catch((e) => ({
          pending: chk.pending, processed: 0,
          conflict: chk.conflict, error: String(e),
        }));
      drains++;
      processed += r.processed;
      // Fetch calls inside the drain (counter delta) + D1 estimate:
      // config save + last-drain marker + per-update dedup claim.
      budget.spent += ((deps.counter?.calls ?? 0) - counterBefore)
        + 2 + 2 * r.processed;
      if (r.pending || r.error || r.conflict) {
        console.log('bale fast-loop drain', JSON.stringify(r));
      }
    }
    const wait = Math.min(intervalMs, opts.deadlineMs - now());
    if (wait <= 0) return { checks, drains, processed, stopped: 'deadline' };
    await sleep(wait);
  }
}

const BALE_LOOP_LEASE_KEY = 'bale_loop_lease_until';

/** One fast loop at a time: if a previous cron invocation is somehow
 *  still looping when the next tick fires, the new tick skips its
 *  loop instead of racing drains/registrations. Lease self-expires. */
export async function acquireBaleLoopLease(
  env: ConfigEnv, ttlMs: number,
): Promise<boolean> {
  const nowMs = Date.now();
  const until = String(nowMs + ttlMs);
  const ts = new Date(nowMs).toISOString();
  // Update-first: the row exists after the first run, so the common
  // path costs 1 subrequest. The atomic UPDATE also decides races.
  const upd = await env.DB.prepare(
    'UPDATE settings SET value = ?, updated_at = ? WHERE key = ? '
    + 'AND CAST(value AS INTEGER) < ?',
  ).bind(until, ts, BALE_LOOP_LEASE_KEY, nowMs).run().catch(() => null);
  if (upd?.meta?.changes) return true;
  const ins = await env.DB.prepare(
    'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
  ).bind(BALE_LOOP_LEASE_KEY, until, ts).run().catch(() => null);
  return Boolean(ins?.meta?.changes);
}

/** Best-effort webhook removal (disable / token change / restore). */
export async function deleteBaleWebhook(
  cfg: BotConfig, deps: Pick<BotDeps, 'fetchFn' | 'counter'> = {},
): Promise<boolean> {
  if (!cfg.baleBotToken) return true;
  try {
    await botApi('bale', cfg.baleBotToken, 'deleteWebhook', {},
      { fetchFn: deps.fetchFn, counter: deps.counter });
    return true;
  } catch { return false; }
}

const BALE_CLAIM_KEY = 'bale_last_update_id';
const BALE_SEEN_PREFIX = 'bale_seen:';

/** Claim one Bale update_id exactly once. Per-update seen rows (not a
 *  monotonic high-water mark) so a retry is dropped but a later
 *  update is never rejected just because its id is not greater than
 *  a previously seen one. Seen rows are pruned by the cron. */
export async function claimBaleUpdate(
  env: ConfigEnv, cfg: BotConfig, updateId: number,
): Promise<boolean> {
  if (!updateId) return true;
  const ts = new Date().toISOString();
  const res = await env.DB.prepare(
    'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
  ).bind(`${BALE_SEEN_PREFIX}${updateId}`, '1', ts).run();
  if (!res.meta?.changes) return false;
  await env.DB.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, ' +
    'updated_at = excluded.updated_at',
  ).bind(BALE_CLAIM_KEY, String(updateId), ts).run().catch(() => undefined);
  return true;
}

export async function resetBaleUpdateClaim(env: ConfigEnv): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM settings WHERE key = ? OR key LIKE 'bale_seen:%'",
  ).bind(BALE_CLAIM_KEY).run().catch(() => undefined);
}

/** Drop seen-update rows older than two days (cron housekeeping). */
export async function pruneBaleSeen(env: ConfigEnv): Promise<void> {
  const cutoff = new Date(Date.now() - 2 * 24 * 3600_000).toISOString();
  await env.DB.prepare(
    "DELETE FROM settings WHERE key LIKE 'bale_seen:%' AND updated_at < ?",
  ).bind(cutoff).run().catch(() => undefined);
}

/** One Bale webhook delivery: dedup, skip pre-enable backlog, then
 *  the shared command router (which enforces the admin allowlist). */
export async function handleBaleWebhookUpdate(
  env: ConfigEnv, cfg: BotConfig, update: any, deps: BotDeps,
  opts: { preClaimed?: boolean } = {},
): Promise<boolean> {
  if (!cfg.cfBaleEnabled || !cfg.baleBotToken) return false;
  const id = Number(update?.update_id) || 0;
  // The webhook handler claims the update BEFORE acking Bale, so a
  // redelivery (lost ack) can never double-reply; the drain path
  // claims here as before.
  if (!opts.preClaimed && !(await claimBaleUpdate(env, cfg, id))) return false;
  if (id > cfg.cfBaleOffset) cfg.cfBaleOffset = id;
  const enabledAtSec = Math.floor((cfg.cfBaleEnabledAt || 0) / 1000);
  const msgDate = Number(update?.message?.date || 0);
  if (enabledAtSec && msgDate && msgDate < enabledAtSec - 60) return false;
  return handleBotUpdate(env, cfg, 'bale', update, deps);
}

export { adminChatIdsFor, botEnabled };

// --- Phase 5: bot source deploy ------------------------------------------------
// Only reachable through the webhook handlers, which run only
// when the user enabled the CF bot gate. Archive cap is the Bot API
// download limit (~20MB); zip is converted to tar.gz in-Worker with
// inflated/entry caps, tar.gz streams through as-is.

async function deployBotSource(
  ctx: Ctx, accounts: AccountData[], fileId: string, fileName: string, mode: string,
): Promise<void> {
  const accountId = mode === 'update'
    ? ctx.session.service?.accountId : ctx.session.selectedAccountId;
  const account = accounts.find((a) => a.id === accountId);
  if (!accountId || !account) {
    return notice(ctx, 'ابتدا از «👤 اکانت‌ها» یک اکانت انتخاب کنید، بعد فایل سورس را بفرستید.');
  }
  await notice(ctx, '📦 فایل سورس دریافت شد؛ در حال آماده‌سازی و آپلود به Railway…');
  try {
    const bytes = await downloadBotFileBytes(ctx.platform, ctx.token, fileId, {
      fetchFn: ctx.deps.fetchFn, counter: ctx.deps.counter,
      maxBytes: MAX_BOT_FILE_BYTES,
    });
    const isZip = bytes.length > 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    if (!isZip && !isGzip) {
      return notice(ctx, 'فایل شناخته نشد؛ فقط .zip یا .tar.gz سورس پشتیبانی می‌شود.');
    }

    let blob: Blob;
    let envVars: Record<string, string> = {};
    let dockerfileText = '';
    const pickMeta = (name: string, data: Uint8Array) => {
      const base = name.split('/').pop()?.toLowerCase() || '';
      const depth = name.replace(/^\.\//, '').split('/').length;
      if (depth > 2) return;
      if ((base === '.env' || base === '.env.production') && data.length < 256 * 1024) {
        envVars = { ...parseDotEnvText(new TextDecoder().decode(data)), ...envVars };
      }
      if ((base === 'dockerfile' || /^dockerfile\./.test(base)) && data.length < 256 * 1024) {
        dockerfileText = new TextDecoder().decode(data);
      }
    };
    if (isZip) {
      const converted = await zipToTarGz(bytes);
      blob = converted.blob;
      for (const e of converted.entries as SourceEntry[]) {
        if (e.data) pickMeta(e.path, e.data);
      }
    } else {
      blob = new Blob([bytes as unknown as BlobPart], { type: 'application/gzip' });
      const meta = await extractTarGzEntries(bytes, (name) => {
        const base = name.split('/').pop()?.toLowerCase() || '';
        return base === '.env' || base === '.env.production'
          || base === 'dockerfile' || /^dockerfile\./.test(base);
      }).catch(() => []);
      for (const m of meta) pickMeta(m.name, m.data);
    }

    const token = await accountToken(ctx.env, accountId);
    const ref = mode === 'update' ? ctx.session.service : undefined;
    const project = ref
      ? account.projects.find((p: any) => p.id === ref.projectId)
      : account.projects.find((p: any) => p.id === ctx.session.projectId)
        || account.projects[0];
    const serviceName = fileName
      .replace(/\.(zip|tar\.gz|tgz)$/i, '').replace(/[^\w.-]+/g, '-').slice(0, 60);
    const counter = { calls: 0 };
    const result = await forwardSourceUpload({
      token,
      body: blob.stream() as ReadableStream<Uint8Array>,
      contentLength: blob.size,
      params: {
        projectId: project?.id,
        environmentId: project?.defaultEnvironmentId || undefined,
        serviceId: ref?.serviceId,
        name: mode === 'create' && serviceName ? serviceName : undefined,
        projectName: serviceName || undefined,
      },
      counter,
      fetchFn: ctx.deps.fetchFn,
      maxBytes: MAX_BOT_FILE_BYTES,
    });

    // .env variables + Dockerfile config, best-effort (build already queued).
    const notes: string[] = [];
    if (result.serviceId) {
      const varEntries = Object.entries(envVars)
        .filter(([k]) => !k.startsWith('RAILWAY_')).slice(0, 50);
      let applied = 0;
      for (const [name, value] of varEntries) {
        try {
          await runOp(token, 'variableUpsert', {
            projectId: result.resolvedProjectId,
            environmentId: result.resolvedEnvironmentId,
            serviceId: result.serviceId, name, value, skipDeploys: true,
          }, { calls: 0 }, ctx.deps.fetchFn);
          applied++;
        } catch { /* named below by count */ }
      }
      if (varEntries.length) notes.push(`🔑 ${faNum(applied)} متغیر از .env اعمال شد.`);
      if (dockerfileText) {
        const cfg = parseDockerfile(dockerfileText);
        const input: Record<string, unknown> = {};
        if (cfg.startCommand) input.startCommand = cfg.startCommand;
        if (cfg.buildCommand) input.buildCommand = cfg.buildCommand;
        if (cfg.rootDirectory) input.rootDirectory = cfg.rootDirectory;
        if (cfg.healthcheckPath) input.healthcheckPath = cfg.healthcheckPath;
        if (Object.keys(input).length) {
          await runOp(token, 'instanceUpdate', {
            serviceId: result.serviceId,
            environmentId: result.resolvedEnvironmentId, ...input,
          }, { calls: 0 }, ctx.deps.fetchFn)
            .then(() => notes.push('🐳 تنظیمات Dockerfile اعمال شد.'))
            .catch(() => undefined);
        }
      }
    }
    await syncAccount(ctx.env as any, accountId).catch(() => undefined);
    await reply(ctx, {
      text: [
        mode === 'update'
          ? `✅ سورس جدید «${ref?.serviceName || ''}» آپلود شد؛ بیلد روی Railway شروع شد.`
          : '✅ سرویس از سورس ساخته شد؛ بیلد روی Railway شروع شد.',
        result.deploymentDomain ? `🌐 ${result.deploymentDomain}` : '',
        ...notes,
        'وضعیت بیلد را از «🖥 سرویس‌ها» ببینید.',
      ].filter(Boolean).join('\n'),
      keyboard: [[btn('🖥 سرویس‌ها', 'm:services:0')], backRow('main')],
    });
  } catch (e) {
    await notice(ctx, `❌ دیپلوی سورس ناموفق بود: ${e instanceof Error ? e.message : 'خطای نامشخص'}`);
  }
}
