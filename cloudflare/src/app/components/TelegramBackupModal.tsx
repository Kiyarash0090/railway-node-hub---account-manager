import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Send,
  Save,
  Zap,
  Upload,
  Download,
  RotateCcw,
  DatabaseBackup,
  ArchiveRestore,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import type { TelegramConfig } from '../types';
import {
  getTelegramConfig,
  saveBotSettings,
  getBotStatus,
  testTelegramConnection,
  backupToTelegram,
  restoreFromTelegram,
  downloadLocalBackup,
  restoreLocalBackup,
} from '../services/telegramApi';

interface TelegramBackupModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** 'bot': Telegram/Bale bot settings only. 'backup': backup/restore only.
   *  The two Settings rows open the same component in different modes so
   *  backup controls no longer duplicate inside bot settings. */
  mode: 'bot' | 'backup';
}

type Feedback = { kind: 'success' | 'error'; text: string } | null;
type Busy = 'save' | 'test' | 'backup' | 'restore-tg' | 'restore-file' | null;
type ConfirmStep = 'tg' | 'file' | null;

const inputClass =
  'glass-input w-full rounded-xl px-3 py-2 text-xs placeholder:text-slate-500 transition';

const secondaryBtn =
  'flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.04] px-3 py-2 text-xs font-bold text-slate-200 hover:border-white/25 hover:bg-white/[0.09] hover:text-white transition disabled:opacity-40 disabled:cursor-not-allowed btn-press';

const primaryBtn =
  'flex items-center justify-center gap-1.5 rounded-xl btn-primary-olive px-3 py-2 text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed btn-press';

export const TelegramBackupModal: React.FC<TelegramBackupModalProps> = ({ isOpen, onClose, mode }) => {
  const isBackup = mode === 'backup';
  const [config, setConfig] = useState<TelegramConfig | null>(null);
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [baleBotToken, setBaleBotToken] = useState('');
  const [baleChatId, setBaleChatId] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [confirm, setConfirm] = useState<ConfirmStep>(null);
  const [pendingFile, setPendingFile] = useState<{ name: string; data: unknown } | null>(null);
  const [restored, setRestored] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [botStatus, setBotStatus] = useState<Awaited<ReturnType<typeof getBotStatus>> | null>(null);
  const [botEnabled, setBotEnabled] = useState(false);
  const [telegramEnabled, setTelegramEnabled] = useState(true);
  const [baleEnabled, setBaleEnabled] = useState(true);
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [monitorEnabled, setMonitorEnabled] = useState(false);
  const [monitorInterval, setMonitorInterval] = useState(5);
  const [creditThreshold, setCreditThreshold] = useState(0.1);
  const [autoStopEnabled, setAutoStopEnabled] = useState(false);
  const [adminChatIdsInput, setAdminChatIdsInput] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    setConfirm(null);
    setPendingFile(null);
    setRestored(false);
    setBusy(null);

    let cancelled = false;
    getTelegramConfig()
      .then((cfg) => {
        if (cancelled) return;
        setConfig(cfg);
        setTelegramBotToken(cfg?.telegramBotToken || '');
        setTelegramChatId(cfg?.telegramChatId || '');
        setBaleBotToken(cfg?.baleBotToken || '');
        setBaleChatId(cfg?.baleChatId || '');
        setBotEnabled(cfg?.botEnabled === true);
        setTelegramEnabled(cfg?.telegramEnabled !== false);
        setBaleEnabled(cfg?.baleEnabled !== false);
        setNotificationsEnabled(cfg?.notificationsEnabled !== false);
        setMonitorEnabled(cfg?.monitorEnabled === true);
        setMonitorInterval(cfg?.monitorIntervalMinutes ?? 5);
        setCreditThreshold(cfg?.creditAlertThreshold ?? 0.1);
        setAutoStopEnabled(cfg?.cfAutoStopEnabled === true);
        setAdminChatIdsInput((cfg?.adminChatIds || []).join(', '));
        getBotStatus()
          .then(setBotStatus)
          .catch(() => {});
      })
      .catch((err: Error) => {
        if (!cancelled) setFeedback({ kind: 'error', text: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const hasTelegramConfig = !!config?.telegramBotToken && !!config?.telegramChatId;

  const finishRestore = () => {
    setRestored(true);
    setTimeout(() => window.location.reload(), 1400);
  };

  const doSave = async () => {
    setBusy('save');
    setFeedback(null);
    try {
      const adminChatIds = adminChatIdsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const cfg = await saveBotSettings({
        telegramBotToken: telegramBotToken.trim() || undefined,
        telegramChatId: telegramChatId.trim() || undefined,
        telegramEnabled,
        baleBotToken: baleBotToken.trim() || undefined,
        baleChatId: baleChatId.trim() || undefined,
        baleEnabled,
        botEnabled,
        adminChatIds,
        notificationsEnabled,
        monitorEnabled,
        monitorIntervalMinutes: monitorInterval,
        creditAlertThreshold: creditThreshold,
        cfAutoStopEnabled: autoStopEnabled,
      });
      setConfig(cfg);
      getBotStatus().then(setBotStatus).catch(() => {});
      setFeedback({ kind: 'success', text: 'تنظیمات بات ذخیره شد' });
    } catch (err) {
      setFeedback({ kind: 'error', text: (err as Error).message });
    }
    setBusy(null);
  };

  const doTest = async (platform: 'telegram' | 'bale') => {
    setBusy('test');
    setFeedback(null);
    try {
      const r = await testTelegramConnection(
        platform === 'telegram' ? telegramBotToken.trim() || undefined : undefined,
        platform === 'telegram' ? telegramChatId.trim() || undefined : undefined,
        platform === 'bale' ? baleBotToken.trim() || undefined : undefined,
        platform === 'bale' ? baleChatId.trim() || undefined : undefined
      );

      const messages: string[] = [];

      if (r.telegram) {
        const bot = r.telegram.botUsername ? `@${r.telegram.botUsername}` : 'بات تلگرام';
        messages.push(
          r.telegram.messageSent
            ? `تلگرام: اتصال موفق — پیام تست ارسال شد (${bot})`
            : `تلگرام: اتصال بات تأیید شد: ${bot} — برای ارسال پیام، شناسه چت را وارد و ذخیره کنید`
        );
      }

      if (r.bale) {
        const bot = r.bale.botUsername ? `@${r.bale.botUsername}` : 'بات بله';
        messages.push(
          r.bale.messageSent
            ? `بله: اتصال موفق — پیام تست ارسال شد (${bot})`
            : `بله: اتصال بات تأیید شد: ${bot} — برای ارسال پیام، شناسه چت را وارد و ذخیره کنید`
        );
      }

      setFeedback({
        kind: 'success',
        text: messages.length > 0 ? messages.join(' | ') : 'هیچ پیام‌رسانی برای تست انتخاب نشده',
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: (err as Error).message });
    }
    setBusy(null);
  };

  const doBackup = async () => {
    setBusy('backup');
    setFeedback(null);
    try {
      const r = await backupToTelegram();
      const cfg = await getTelegramConfig().catch(() => null);
      if (cfg) setConfig(cfg);
      setFeedback({
        kind: 'success',
        text: `بک‌اپ با موفقیت به تلگرام ارسال شد (${r.fileName})`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: (err as Error).message });
    }
    setBusy(null);
  };

  const doRestoreFromTelegram = async () => {
    setConfirm(null);
    setBusy('restore-tg');
    setFeedback(null);
    try {
      await restoreFromTelegram();
      finishRestore();
    } catch (err) {
      setFeedback({ kind: 'error', text: (err as Error).message });
      setBusy(null);
    }
  };

  const onFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFeedback(null);
    setConfirm(null);
    setPendingFile(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setFeedback({ kind: 'error', text: 'فایل انتخاب‌شده JSON معتبر نیست' });
      return;
    }
    const obj = parsed as Record<string, unknown> | null;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Array.isArray(obj.accounts) || !Array.isArray(obj.alerts)) {
      setFeedback({ kind: 'error', text: 'این فایل یک بک‌اپ معتبر نیست (accounts/alerts پیدا نشد)' });
      return;
    }
    setPendingFile({ name: file.name, data: parsed });
    setConfirm('file');
  };

  const doRestoreFromFile = async () => {
    if (!pendingFile) return;
    setConfirm(null);
    setBusy('restore-file');
    setFeedback(null);
    try {
      await restoreLocalBackup(pendingFile.data);
      finishRestore();
    } catch (err) {
      setFeedback({ kind: 'error', text: (err as Error).message });
      setBusy(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center p-0 sm:p-6 bg-black/65 backdrop-blur-[3px] modal-backdrop-anim"
      onClick={onClose}
    >
      <div
        className="glass-modal w-full sm:w-[94vw] max-w-2xl rounded-t-[28px] sm:rounded-[28px] overflow-hidden max-h-[92vh] max-h-[92dvh] sm:max-h-[88dvh] pb-[env(safe-area-inset-bottom)] sm:pb-0 modal-content-anim flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Pinned Modal Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 bg-white/[0.02] border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl border border-sky-400/25 bg-sky-500/10 text-sky-400 shrink-0">
              {isBackup ? (
                <DatabaseBackup className="h-4 w-4 sm:h-5 sm:w-5" />
              ) : (
                <Send className="h-4 w-4 sm:h-5 sm:w-5" />
              )}
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-black text-slate-100">
                {isBackup ? 'پشتیبان‌گیری و بازیابی دیتابیس' : 'ربات تلگرام و بله'}
              </h2>
              <p className="text-[11px] text-slate-400">
                {isBackup
                  ? 'ارسال بک‌اپ به تلگرام یا دانلود/بازیابی فایل JSON'
                  : 'توکن و چت آیدی، فعال‌سازی ربات، اعلان‌ها و مانیتور خودکار'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:border-white/25 hover:bg-white/[0.08] transition shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Modal Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1 custom-scrollbar">
          {/* Restored success card */}
          {restored && (
            <div className="rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-4 flex items-center gap-2.5 text-xs text-emerald-300">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <span className="font-bold">بازیابی انجام شد — در حال بارگذاری مجدد…</span>
            </div>
          )}

          {/* Feedback */}
          {feedback && !restored && (
            <div
              className={`rounded-2xl border p-3 text-xs flex items-start gap-2 ${
                feedback.kind === 'success'
                  ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-400/35 bg-rose-500/10 text-rose-300'
              }`}
            >
              {feedback.kind === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {!isBackup && (
          <>
          {/* 1) Telegram Connection */}
          <div className="glass-well rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
              <Send className="h-3.5 w-3.5 text-sky-400" />
              تلگرام (Telegram)
            </div>
            <div className="space-y-1">
              <p className="text-[10px] text-slate-400">
                API: api.telegram.org — توکن از @BotFather بگیرید
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[10px] text-slate-400">توکن ربات (Bot Token)</label>
                <input
                  type="password"
                  autoComplete="off"
                  dir="ltr"
                  className={inputClass}
                  placeholder="123456:ABC-DEF..."
                  value={telegramBotToken}
                  onChange={(e) => setTelegramBotToken(e.target.value)}
                  disabled={busy !== null}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] text-slate-400">شناسه چت (Chat ID)</label>
                <input
                  type="text"
                  autoComplete="off"
                  dir="ltr"
                  className={inputClass}
                  placeholder="-1001234567890"
                  value={telegramChatId}
                  onChange={(e) => setTelegramChatId(e.target.value)}
                  disabled={busy !== null}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => doTest('telegram')}
                disabled={busy !== null || !telegramBotToken.trim()}
                className={secondaryBtn}
              >
                <Zap className="h-3.5 w-3.5 text-sky-400" />
                {busy === 'test' ? 'در حال تست…' : 'تست اتصال تلگرام'}
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12px] text-slate-100">
                <span>فعال‌سازی ربات تلگرام</span>
                <button type="button" role="switch" aria-checked={telegramEnabled} aria-label="فعال‌سازی ربات تلگرام"
                  disabled={busy !== null} onClick={() => setTelegramEnabled(!telegramEnabled)}
                  className={`switch-ios ${telegramEnabled ? 'on' : ''}`} />
              </div>
            <p className="text-[10px] text-slate-500">
              توکن از @BotFather و شناسه چت را از ربات‌هایی مثل @userinfobot بگیرید.
            </p>
          </div>

          {/* 2) Bale Connection */}
          <div className="glass-well rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
              <Send className="h-3.5 w-3.5 text-sky-400" />
              بله (Bale)
            </div>
            <div className="space-y-1">
              <p className="text-[10px] text-slate-400">
                API: tapi.bale.ai — توکن از @BotFather_bale بگیرید
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[10px] text-slate-400">توکن ربات (Bot Token)</label>
                <input
                  type="password"
                  autoComplete="off"
                  dir="ltr"
                  className={inputClass}
                  placeholder="123456:ABC-DEF..."
                  value={baleBotToken}
                  onChange={(e) => setBaleBotToken(e.target.value)}
                  disabled={busy !== null}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] text-slate-400">شناسه چت (Chat ID)</label>
                <input
                  type="text"
                  autoComplete="off"
                  dir="ltr"
                  className={inputClass}
                  placeholder="-1001234567890"
                  value={baleChatId}
                  onChange={(e) => setBaleChatId(e.target.value)}
                  disabled={busy !== null}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => doTest('bale')}
                disabled={busy !== null || !baleBotToken.trim()}
                className={secondaryBtn}
              >
                <Zap className="h-3.5 w-3.5 text-sky-400" />
                {busy === 'test' ? 'در حال تست…' : 'تست اتصال بله'}
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12px] text-slate-100">
                <span>فعال‌سازی ربات بله</span>
                <button type="button" role="switch" aria-checked={baleEnabled} aria-label="فعال‌سازی ربات بله"
                  disabled={busy !== null} onClick={() => setBaleEnabled(!baleEnabled)}
                  className={`switch-ios ${baleEnabled ? 'on' : ''}`} />
              </div>
            <p className="text-[10px] text-slate-500">
              توکن از @BotFather_bale و شناسه چت را با دستور /getid یا ابزار مشابه بگیرید.
            </p>
            {botStatus?.bale.enabled && botStatus.bale.conflictAt
              && Date.now() - botStatus.bale.conflictAt < 24 * 3600_000 && (
              <p className="rounded-xl border border-rose-400/30 bg-rose-500/[0.07] px-2.5 py-1.5 text-[11px] leading-relaxed text-rose-200">
                نمونه دیگری با همین توکن بله در حال گرفتن آپدیت است (تداخل)
                ({new Date(botStatus.bale.conflictAt).toLocaleString('fa-IR')}
                {botStatus.bale.conflictCount > 1
                  ? `، ${botStatus.bale.conflictCount} بار` : ''})
                پولر با فاصله دوباره تلاش می‌کند؛ برای جواب فوری پایدار،
                ربات بله نسخه Railway را خاموش کن یا توکن جدا بده.
              </p>
            )}
            {botStatus?.bale.enabled && (
              <p className="text-[10px] text-slate-500">
                پولر همیشه‌زنده: {botStatus.bale.pollerAlive ? 'زنده و در حال پول' : 'در حال شروع…'}
                {botStatus.bale.lastPollAt
                  ? ` · آخرین پول: ${new Date(botStatus.bale.lastPollAt).toLocaleTimeString('fa-IR')}` : ''}
                {botStatus.bale.lastUpdateAt
                  ? ` · آخرین پیام پردازش‌شده: ${new Date(botStatus.bale.lastUpdateAt).toLocaleTimeString('fa-IR')}` : ''}
                {botStatus.bale.pollerLastError
                  ? ` · خطا: ${botStatus.bale.pollerLastError}` : ''}
                {' · پیام‌ها مستقیم و مداوم گرفته می‌شوند؛ باز یا بسته بودن برنامه اثری ندارد.'}
              </p>
            )}
          </div>

          {/* Save Settings */}
          <div className="flex flex-wrap gap-2">
            <button
              onClick={doSave}
              disabled={
                busy !== null ||
                (!telegramBotToken.trim() && !baleBotToken.trim()) ||
                (telegramBotToken.trim() !== '' && !telegramChatId.trim()) ||
                (baleBotToken.trim() !== '' && !baleChatId.trim())
              }
              className={primaryBtn}
            >
              <Save className="h-3.5 w-3.5" />
              {busy === 'save' ? 'در حال ذخیره…' : 'ذخیره تنظیمات'}
            </button>
          </div>

          {/* Bot settings */}
          <div className="glass-well rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
                <Send className="h-3.5 w-3.5 text-sky-400" />
                تنظیمات ربات
              </div>
              {botStatus && (
                <span
                  className={`text-[11px] font-semibold ${
                    botStatus.enabled ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                >
                  · {botStatus.enabled ? 'فعال' : 'غیرفعال'}
                </span>
              )}
            </div>

            <p className="rounded-xl border border-amber-400/30 bg-amber-500/[0.07] px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200">
              نسخه کلودفلر: ربات‌ها پیش‌فرض خاموش‌اند. فعال‌کردن با همان توکن، آپدیت‌ها را از ربات نسخه
              Railway می‌گیرد (هر دو با وب‌هوک و جواب فوری)؛
              اول ربات متناظر نسخه Railway را خاموش کن یا توکن جدا بده.
            </p>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 text-[12px] text-slate-100">
                <span>فعال‌سازی ربات (وب‌هوک)</span>
                <button type="button" role="switch" aria-checked={botEnabled} aria-label="فعال‌سازی ربات (وب‌هوک)"
                  disabled={busy !== null} onClick={() => setBotEnabled(!botEnabled)}
                  className={`switch-ios ${botEnabled ? 'on' : ''}`} />
              </div>

              <div className="flex items-center justify-between gap-3 text-[12px] text-slate-100">
                <span>اعلان‌های خودکار</span>
                <button type="button" role="switch" aria-checked={notificationsEnabled} aria-label="اعلان‌های خودکار"
                  disabled={busy !== null} onClick={() => setNotificationsEnabled(!notificationsEnabled)}
                  className={`switch-ios ${notificationsEnabled ? 'on' : ''}`} />
              </div>

              <div className="flex items-center justify-between gap-3 text-[12px] text-slate-100">
                <span>مانیتور خودکار سرویس‌ها و اعتبار</span>
                <button type="button" role="switch" aria-checked={monitorEnabled} aria-label="مانیتور خودکار سرویس‌ها و اعتبار"
                  disabled={busy !== null} onClick={() => setMonitorEnabled(!monitorEnabled)}
                  className={`switch-ios ${monitorEnabled ? 'on' : ''}`} />
              </div>

              {monitorEnabled && (
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <span>بازه مانیتور (دقیقه):</span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={monitorInterval}
                    onChange={(e) => setMonitorInterval(Number(e.target.value))}
                    disabled={busy !== null}
                    className="glass-input w-16 rounded-lg px-2 py-1 text-xs font-mono tabular-nums"
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-3 text-[12px] text-slate-100">
                <span>توقف خودکار سرویس‌ها هنگام اعتبار کم</span>
                <button type="button" role="switch" aria-checked={autoStopEnabled} aria-label="توقف خودکار سرویس‌ها"
                  disabled={busy !== null} onClick={() => setAutoStopEnabled(!autoStopEnabled)}
                  className={`switch-ios ${autoStopEnabled ? 'on' : ''}`} />
              </div>
              {autoStopEnabled && (
                <p className="rounded-xl border border-amber-400/30 bg-amber-500/[0.07] px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200">
                  وقتی اعتبار اکانت از آستانه پایین‌تر بیاید، مانیتور کرون سرویس‌هایش را خودکار متوقف می‌کند.
                </p>
              )}

              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <span>آستانهٔ هشدار اعتبار (٪):</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={Math.round(creditThreshold * 100)}
                  onChange={(e) => setCreditThreshold(Number(e.target.value) / 100)}
                  disabled={busy !== null}
                  className="glass-input w-16 rounded-lg px-2 py-1 text-xs font-mono tabular-nums"
                />
              </div>

            </div>
          </div>

          </>
          )}

          {isBackup && (
          <>
          {/* 2) Backup */}
          <div className="glass-well rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
              <DatabaseBackup className="h-3.5 w-3.5 text-sky-400" />
              پشتیبان‌گیری
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={doBackup}
                disabled={busy !== null || !hasTelegramConfig}
                className={primaryBtn}
                title={hasTelegramConfig ? 'ارسال فایل دیتابیس به چت تلگرام' : 'ابتدا توکن و چت آیدی تلگرام را در تنظیمات ربات ذخیره کنید'}
              >
                <Send className="h-3.5 w-3.5" />
                {busy === 'backup' ? 'در حال ارسال…' : 'ارسال پشتیبان به تلگرام'}
              </button>
              <button
                onClick={() => downloadLocalBackup()}
                disabled={busy !== null}
                className={secondaryBtn}
                title="دانلود فایل JSON دیتابیس"
              >
                <Download className="h-3.5 w-3.5" />
                دانلود فایل JSON
              </button>
            </div>
            {!hasTelegramConfig ? (
              <p className="text-[11px] text-slate-500">
                برای ارسال یا بازیابی پشتیبان تلگرام، ابتدا توکن و چت آیدی تلگرام را در «ربات تلگرام و بله» ذخیره کنید.
              </p>
            ) : (
              <p className="text-[11px] text-slate-500">
                برای ارسال یا بازیابی پشتیبان تلگرام فقط توکن و چت آیدی ذخیره‌شده لازم است؛
                فعال بودن ربات لازم نیست و ارسال پشتیبان، ربات را فعال نمی‌کند.
              </p>
            )}
            {config?.lastBackupAt ? (
              <p className="text-[11px] text-slate-400">
                آخرین بک‌اپ تلگرام:{' '}
                <span className="text-slate-100 tabular-nums">{new Date(config.lastBackupAt).toLocaleString('fa-IR')}</span>
                {config.lastBackupFileName ? ` — ${config.lastBackupFileName}` : ''}
              </p>
            ) : (
              <p className="text-[11px] text-slate-500">هنوز بک‌اپی در تلگرام ثبت نشده است.</p>
            )}
          </div>

          {/* 3) Restore */}
          <div className="glass-well rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
              <ArchiveRestore className="h-3.5 w-3.5 text-rose-400" />
              بازیابی
            </div>
            <p className="text-[10px] text-slate-400 leading-relaxed">
              بازیابی، دیتابیس فعلی را با محتوای بک‌اپ جایگزین می‌کند. قبل از آن یک نسخه خودکار
              (pre-restore) از وضعیت فعلی کنار فایل دیتابیس ذخیره می‌شود.
            </p>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setConfirm('tg')}
                disabled={busy !== null || !hasTelegramConfig}
                className={secondaryBtn}
                title={hasTelegramConfig ? 'بازیابی از آخرین فایل بک‌اپ ارسال‌شده به تلگرام' : 'ابتدا توکن و چت آیدی تلگرام را در تنظیمات ربات ذخیره کنید'}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {busy === 'restore-tg' ? 'در حال بازیابی…' : 'بازیابی از آخرین پشتیبان تلگرام'}
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={busy !== null}
                className={secondaryBtn}
              >
                <Upload className="h-3.5 w-3.5" />
                انتخاب فایل JSON
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={onFilePicked}
              />
            </div>

            {confirm === 'tg' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-400/40 bg-rose-500/10 p-3 text-xs">
                <span className="text-rose-200">
                  آیا مطمئن هستید؟ دیتابیس فعلی با آخرین پشتیبان تلگرام جایگزین می‌شود.
                </span>
                <div className="flex gap-1.5 shrink-0">
                  <button
                    onClick={doRestoreFromTelegram}
                    className="rounded-lg bg-rose-500 px-3 py-1.5 font-bold text-white hover:bg-rose-600 transition btn-press"
                  >
                    بله، بازیابی کن
                  </button>
                  <button
                    onClick={() => setConfirm(null)}
                    className="rounded-lg border border-white/[0.15] px-3 py-1.5 text-slate-300 hover:bg-white/[0.08] transition"
                  >
                    انصراف
                  </button>
                </div>
              </div>
            )}

            {confirm === 'file' && pendingFile && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-400/40 bg-rose-500/10 p-3 text-xs">
                <span className="text-rose-200 break-all">
                  آیا مطمئن هستید؟ «{pendingFile.name}» جایگزین دیتابیس فعلی می‌شود.
                </span>
                <div className="flex gap-1.5 shrink-0">
                  <button
                    onClick={doRestoreFromFile}
                    className="rounded-lg bg-rose-500 px-3 py-1.5 font-bold text-white hover:bg-rose-600 transition btn-press"
                  >
                    بله، بازیابی کن
                  </button>
                  <button
                    onClick={() => {
                      setConfirm(null);
                      setPendingFile(null);
                    }}
                    className="rounded-lg border border-white/[0.15] px-3 py-1.5 text-slate-300 hover:bg-white/[0.08] transition"
                  >
                    انصراف
                  </button>
                </div>
              </div>
            )}
          </div>
          </>
          )}
        </div>
      </div>
    </div>
  );
};
