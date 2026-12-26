import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Key,
  RefreshCw,
  Shield,
  X,
} from 'lucide-react';
import { useHubData, useBackHandler } from '../context/HubContext';

/** افزودن اکانت as a popup (bottom sheet on mobile, centered glass card
 *  on desktop) instead of an inline collapsible form. Same fields and
 *  validation as before; rendered through a portal to <body> like the
 *  other hub sheets so card transforms cannot trap it. The component
 *  stays mounted while closed so a typed token survives an accidental
 *  dismissal. */
export const AddAccountModal: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const { addAccount } = useHubData();
  const [apiToken, setApiToken] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [validationSuccess, setValidationSuccess] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useBackHandler(open, onClose);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    // Focus the token field once the sheet has started animating in.
    const t = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(t);
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiToken.trim()) {
      setValidationError('لطفاً توکن API اکانت Railway را وارد نمایید.');
      return;
    }
    setIsValidating(true);
    setValidationError(null);
    setValidationSuccess(null);
    const result = await addAccount({ token: apiToken.trim() });
    setIsValidating(false);
    if (result.success) {
      setValidationSuccess('اکانت با موفقیت متصل و تمام اطلاعات از API استخراج گردید!');
      setTimeout(() => {
        onClose();
        setApiToken('');
        setValidationSuccess(null);
      }, 1200);
    } else {
      setValidationError(result.error || 'خطا در اعتبارسنجی توکن Railway');
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="اتصال اکانت جدید Railway"
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-[4px] sheet-scrim-anim"
        onClick={onClose}
      />
      <div className="relative w-full sm:w-[440px] max-w-full max-h-[92dvh] overflow-y-auto rounded-t-[30px] sm:rounded-[26px] glass-modal p-4 sm:p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-5 sheet-anim">
        <div className="mx-auto mb-2 h-[5px] w-[42px] rounded-full bg-white/35 sm:hidden" aria-hidden="true" />
        <div className="mb-4 flex items-center justify-between border-b border-white/[0.08] pb-3">
          <div className="flex items-center gap-2">
            <Key className="h-4 w-4 shrink-0 text-sky-400" />
            <h3 className="text-[13px] font-bold text-slate-50">اتصال اکانت جدید Railway</h3>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="https://railway.app/account/tokens"
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 text-[11px] text-sky-400 underline underline-offset-2 hover:text-sky-300"
            >
              دریافت توکن ریلوی
              <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1 text-slate-400 hover:text-white hover:bg-white/10 transition shrink-0"
              title="بستن"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleCreateAccount} className="space-y-3.5">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="block text-xs font-medium text-slate-100">
                توکن دسترسی API (Personal API Token) <span className="text-rose-400">*</span>
              </label>
              <span className="text-[10px] font-medium text-slate-300/70">
                استخراج خودکار سقف و میزان اعتبار
              </span>
            </div>
            <input
              ref={inputRef}
              type="password"
              placeholder="rw_live_..."
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              className="w-full rounded-2xl glass-input px-3.5 py-2.5 font-mono text-xs"
              required
            />
          </div>

          <div className="glass-lite flex items-start gap-2.5 rounded-2xl p-3 text-xs text-slate-200">
            <Shield className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
            <div>
              <span className="mb-0.5 block font-bold text-slate-50">
                استخراج خودکار تمام اطلاعات از API ریلوی
              </span>
              اطلاعات ایمیل، نام اکانت، پلن حساب، سقف اعتبار ماهانه ($)، میزان مصرف شده و اعتبار
              باقی‌مانده به صورت مستقیم از API توکن ریلوی دریافت و تنظیم می‌شوند.
            </div>
          </div>

          {validationError && (
            <div className="flex items-center gap-2 rounded-2xl border border-rose-400/35 bg-rose-500/10 p-2.5 text-xs text-rose-200">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{validationError}</span>
            </div>
          )}
          {validationSuccess && (
            <div className="flex items-center gap-2 rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{validationSuccess}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="btn-glass rounded-full px-4 py-2 text-xs font-semibold"
            >
              انصراف
            </button>
            <button
              type="submit"
              disabled={isValidating}
              className="btn-glass-primary flex items-center gap-1.5 rounded-full px-5 py-2 text-xs font-bold"
            >
              {isValidating ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  اعتبارسنجی...
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  ذخیره اکانت
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};
