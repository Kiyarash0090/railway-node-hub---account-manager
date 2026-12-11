import React, { useState } from 'react';
import { Download, Smartphone, X, Share } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        onClick={install}
        className={`flex h-8 sm:h-9 items-center gap-1.5 rounded-xl bg-white/[0.04] border border-white/[0.09] px-2.5 text-xs font-semibold text-slate-200 hover:bg-white/[0.09] hover:border-white/25 transition btn-press whitespace-nowrap shrink-0 ${className}`}
        title="نصب اپلیکیشن روی دستگاه"
      >
        <Download className="h-3.5 w-3.5 text-sky-400" />
        <span className="hidden xl:inline">نصب برنامه</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          onClick={() => setShowIOSGuide(true)}
          className={`flex h-8 sm:h-9 items-center gap-1.5 rounded-xl bg-white/[0.04] border border-white/[0.09] px-2.5 text-xs font-medium text-slate-200 hover:text-white hover:border-white/25 transition btn-press whitespace-nowrap shrink-0 ${className}`}
          title="راهنمای نصب روی آیفون / آیپد"
        >
          <Smartphone className="h-3.5 w-3.5 text-sky-400" />
          <span className="hidden xl:inline">نصب روی iOS</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-4 backdrop-blur-md modal-backdrop-anim" dir="rtl">
            <div className="w-full max-w-sm rounded-3xl glass-modal p-6 text-right modal-content-anim">
              <div className="flex items-center justify-between mb-3 pb-3 border-b border-white/[0.08]">
                <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                  <Smartphone className="h-5 w-5 text-sky-400" />
                  نصب روی آیفون / آیپد
                </h3>
                <button
                  onClick={() => setShowIOSGuide(false)}
                  className="rounded-lg p-1 text-slate-400 hover:text-white hover:bg-white/10 transition"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-2.5 text-xs text-slate-300 leading-relaxed">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-sky-500/15 border border-sky-400/25 text-[11px] font-bold text-sky-300">۱</span>
                  <span>دکمه اشتراک‌گذاری (<Share className="inline h-3.5 w-3.5 mx-1" /> Share) را در نوار سافاری بزنید.</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-sky-500/15 border border-sky-400/25 text-[11px] font-bold text-sky-300">۲</span>
                  <span>گزینه <strong>Add to Home Screen</strong> را انتخاب کنید.</span>
                </div>
              </div>
              <button
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-xl bg-slate-100 py-2 text-xs font-bold text-slate-950 hover:bg-white transition btn-press"
              >
                متوجه شدم
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
