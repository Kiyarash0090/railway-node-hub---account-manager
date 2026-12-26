import React, { useEffect, useRef, useState } from 'react';
import { User, KeyRound, LogOut, ShieldCheck, X, CheckCircle2, AlertCircle, Eye, EyeOff } from 'lucide-react';
import { changePassword, logoutAuth } from '../services/authApi';

interface AccountMenuModalProps {
  isOpen: boolean;
  onClose: () => void;
  username?: string;
}

export const AccountMenuModal: React.FC<AccountMenuModalProps> = ({
  isOpen,
  onClose,
  username = 'admin',
}) => {
  const [activeView, setActiveView] = useState<'menu' | 'change-password' | 'confirm-logout'>('menu');
  // Displayed view lags activeView by the exit animation (mode="wait").
  const [displayedView, setDisplayedView] = useState(activeView);
  const [viewExiting, setViewExiting] = useState(false);
  const viewSwapTimer = useRef<number | null>(null);
  useEffect(() => {
    if (activeView === displayedView) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setDisplayedView(activeView);
      return;
    }
    setViewExiting(true);
    viewSwapTimer.current = window.setTimeout(() => {
      viewSwapTimer.current = null;
      setDisplayedView(activeView);
      setViewExiting(false);
    }, 160);
    return () => {
      if (viewSwapTimer.current !== null) {
        window.clearTimeout(viewSwapTimer.current);
        viewSwapTimer.current = null;
      }
    };
  }, [activeView, displayedView]);
  const viewAnimClass = viewExiting ? 'view-swap-exit-anim' : 'view-swap-anim';
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  if (!isOpen) return null;

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!currentPassword) {
      setError('رمز عبور فعلی را وارد کنید');
      return;
    }
    if (newPassword.length < 6) {
      setError('رمز عبور جدید باید حداقل ۶ کاراکتر باشد');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('رمز عبور جدید و تکرار آن یکسان نیستند');
      return;
    }

    setSubmitting(true);
    const result = await changePassword(currentPassword, newPassword);
    setSubmitting(false);

    if (result.success) {
      setSuccess(result.message || 'رمز عبور با موفقیت تغییر یافت');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => {
        setActiveView('menu');
        setSuccess('');
      }, 1500);
    } else {
      setError(result.error || 'خطا در تغییر رمز عبور');
    }
  };

  const handleLogout = async () => {
    await logoutAuth();
    window.location.reload();
  };

  const resetForm = () => {
    setActiveView('menu');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setError('');
    setSuccess('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-[3px] p-0 sm:p-4 modal-backdrop-anim" dir="rtl">
      {/* Backdrop click to close */}
      <div className="fixed inset-0" onClick={resetForm} />

      <div className="glass-modal relative z-10 w-full max-w-md rounded-t-[28px] sm:rounded-[28px] p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-6 modal-content-anim" onClick={(e) => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-400/25 bg-sky-500/10 text-sky-400">
              <User className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <span>حساب کاربری مدیر</span>
                <span className="text-[11px] font-medium text-emerald-400">
                  · فعال
                </span>
              </h2>
              <p className="text-[11px] text-slate-400 font-mono mt-0.5">@{username}</p>
            </div>
          </div>
          <button
            onClick={resetForm}
            className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-2 text-slate-400 hover:border-white/25 hover:bg-white/[0.08] hover:text-white transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>


          {/* Main View */}
          {displayedView === 'menu' && (
            <div
              className={`mt-4 space-y-3 ${viewAnimClass}`}
            >
              {/* Account Details Info */}
              <div className="glass-well rounded-2xl p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">سطح دسترسی:</span>
                  <span className="font-semibold text-slate-100">مدیر کل سیستم (Full Access)</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">نوع نشست:</span>
                  <span className="flex items-center gap-1.5 font-medium text-emerald-400">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>احراز هویت توکن رمزنگاری‌شده (HMAC)</span>
                  </span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="space-y-2 pt-1">
                <button
                  onClick={() => setActiveView('change-password')}
                  className="glass-lite-hover flex w-full items-center justify-between rounded-2xl px-4 py-3 text-xs font-semibold text-slate-100 transition group btn-press"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-sky-400/25 bg-sky-500/10 text-sky-400 group-hover:bg-sky-400 group-hover:text-slate-950 transition">
                      <KeyRound className="h-4 w-4" />
                    </div>
                    <span>تغییر رمز عبور</span>
                  </div>
                  <span className="text-[11px] text-slate-400 group-hover:text-white transition">ویرایش ←</span>
                </button>

                <button
                  onClick={() => setActiveView('confirm-logout')}
                  className="glass-lite-hover flex w-full items-center justify-between rounded-2xl px-4 py-3 text-xs font-semibold text-slate-100 hover:border-rose-400/40 hover:bg-rose-500/10 hover:text-rose-200 transition group btn-press"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300 group-hover:bg-rose-500/25 transition">
                      <LogOut className="h-4 w-4" />
                    </div>
                    <span>خروج از حساب</span>
                  </div>
                  <span className="text-[11px] text-slate-400 group-hover:text-rose-300 transition">پایان نشست ←</span>
                </button>
              </div>
            </div>
          )}

          {/* Change Password View */}
          {displayedView === 'change-password' && (
            <form
              onSubmit={handleChangePassword}
              className={`mt-4 space-y-3.5 ${viewAnimClass}`}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <KeyRound className="h-4 w-4 text-sky-400" />
                  تغییر رمز عبور مدیریت
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveView('menu');
                    setError('');
                    setSuccess('');
                  }}
                  className="text-[11px] text-slate-400 hover:text-white transition"
                >
                  بازگشت
                </button>
              </div>

              {/* Current Password */}
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-400">رمز عبور فعلی</span>
                <div className="relative">
                  <input
                    type={showCurrentPassword ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs placeholder:text-slate-500 pr-3 pl-9"
                    placeholder="رمز عبور فعلی خود را وارد کنید"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    {showCurrentPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </label>

              {/* New Password */}
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-400">رمز عبور جدید (حداقل ۶ کاراکتر)</span>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs placeholder:text-slate-500 pr-3 pl-9"
                    placeholder="رمز عبور جدید"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    {showNewPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </label>

              {/* Confirm New Password */}
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-400">تکرار رمز عبور جدید</span>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs placeholder:text-slate-500"
                  placeholder="تکرار رمز عبور جدید"
                />
              </label>

              {error && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {success && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{success}</span>
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex-1 rounded-xl btn-primary-olive px-4 py-2.5 text-xs font-bold disabled:opacity-50 btn-press"
                >
                  {submitting ? 'در حال ثبت…' : 'بروزرسانی رمز عبور'}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('menu')}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.04] px-4 py-2.5 text-xs text-slate-300 hover:border-white/25 hover:text-white transition"
                >
                  انصراف
                </button>
              </div>
            </form>
          )}

          {/* Confirm Logout View */}
          {displayedView === 'confirm-logout' && (
            <div
              className={`mt-4 space-y-4 text-center ${viewAnimClass}`}
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-400/30 bg-rose-500/10 text-rose-300">
                <LogOut className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-100">آیا مایل به خروج از حساب هستید؟</h3>
                <p className="mt-1 text-xs text-slate-400">
                  نشست امن جاری شما خاتمه یافته و برای ورود مجدد نیاز به وارد کردن رمز عبور خواهید داشت.
                </p>
              </div>
              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex-1 rounded-xl bg-rose-600 py-2.5 text-xs font-bold text-white hover:bg-rose-500 transition btn-press"
                >
                  تأیید و خروج
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('menu')}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.04] px-4 py-2.5 text-xs text-slate-300 hover:border-white/25 hover:text-white transition"
                >
                  انصراف
                </button>
              </div>
            </div>
          )}


      </div>
    </div>
  );
};
