import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { registerSW } from 'virtual:pwa-register';

/**
 * "New version available" banner.
 *
 * The service worker is registered in prompt mode: when the server ships a
 * new build, the new worker installs and waits instead of silently taking
 * over, and this banner appears. Clicking «به‌روزرسانی» activates the waiting
 * worker and reloads the page onto the new version.
 *
 * An open tab notices a deploy without a manual reload: the registration is
 * asked to check for a new worker every minute and whenever the tab becomes
 * visible/focused again. The check is a single conditional fetch of /sw.js
 * (served no-cache), so it costs almost nothing.
 */
export const UpdatePrompt: React.FC = () => {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);
  const updateSWRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
  const remindTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

    let checkTimer: number | null = null;
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        setNeedRefresh(true);
        setDismissed(false);
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        const check = () => {
          // Skip while offline; the next tick/focus retries.
          if (navigator.onLine) void registration.update().catch(() => {});
        };
        checkTimer = window.setInterval(check, 60_000);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') check();
        });
        window.addEventListener('focus', check);
      },
      onRegisterError() {
        // No service worker (unsupported/blocked): the app still works,
        // it just won't get update prompts.
      },
    });
    updateSWRef.current = updateSW;

    return () => {
      if (checkTimer !== null) window.clearInterval(checkTimer);
      if (remindTimerRef.current !== null) window.clearTimeout(remindTimerRef.current);
    };
  }, []);

  if (!needRefresh || dismissed) return null;

  const handleUpdate = async () => {
    setUpdating(true);
    try {
      // Activates the waiting worker and reloads onto the new version.
      await updateSWRef.current?.(true);
    } catch {
      // Fall back to a plain reload; the new worker activates on navigation.
      window.location.reload();
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    // Remind again in 15 minutes if the tab is still on the old version.
    if (remindTimerRef.current !== null) window.clearTimeout(remindTimerRef.current);
    remindTimerRef.current = window.setTimeout(() => setDismissed(false), 15 * 60_000);
  };

  return (
    <div
      role="alert"
      className="fixed bottom-20 sm:bottom-6 left-1/2 -translate-x-1/2 z-[3000] w-[94vw] max-w-md modal-content-anim"
    >
      <div className="glass-modal rounded-2xl px-4 py-3 flex items-center gap-3 shadow-2xl">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-sky-400/25 bg-sky-500/10 text-sky-400">
          <RefreshCw className={`h-4 w-4 ${updating ? 'animate-spin' : ''}`} />
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-slate-100">نسخه جدید برنامه آماده است</p>
          <p className="text-[11px] text-slate-400">سرور آپدیت شده؛ برای دریافت نسخه جدید به‌روزرسانی کن.</p>
        </div>
        <button
          onClick={handleUpdate}
          disabled={updating}
          className="shrink-0 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-white transition disabled:opacity-50 btn-press"
        >
          {updating ? 'در حال به‌روزرسانی…' : 'به‌روزرسانی'}
        </button>
        <button
          onClick={handleDismiss}
          disabled={updating}
          className="shrink-0 rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition disabled:opacity-50"
          title="بعداً"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
