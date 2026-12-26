import React, { Suspense, useState } from 'react';
import { ChevronLeft, DatabaseBackup, Send, User } from 'lucide-react';
import { useHubUI, useBackHandler } from '../context/HubContext';
import {
  TelegramBackupModalLazy,
  AccountMenuModalLazy,
  preloadTelegramBackupModal,
  preloadAccountMenuModal,
} from '../lazyViews';
import { PWAInstallButton } from './PWAInstallButton';

const Row: React.FC<{
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  subtitle: string;
  onClick: () => void;
  onWarm?: () => void;
}> = ({ icon: Icon, title, subtitle, onClick, onWarm }) => (
  <button
    type="button"
    onClick={onClick}
    onMouseEnter={onWarm}
    onFocus={onWarm}
    onTouchStart={onWarm}
    className="glass-lite glass-lite-hover flex w-full items-center gap-3.5 rounded-[20px] p-4 text-right"
  >
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] bg-sky-500/14 text-sky-400">
      <Icon className="h-5 w-5" />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block text-[14px] font-bold text-slate-50">{title}</span>
      <span className="mt-0.5 block truncate text-[12px] text-slate-300/70">{subtitle}</span>
    </span>
    <ChevronLeft className="h-4 w-4 shrink-0 text-slate-400" />
  </button>
);

/** تنظیمات: bot config, backup/restore, budget/monitor guard, resource
 *  PWA install and the admin account — gathered in one place. */
export const SettingsView: React.FC = () => {
  const { setActiveTab } = useHubUI();
  const [isTelegramOpen, setIsTelegramOpen] = useState(false);
  const [isBackupOpen, setIsBackupOpen] = useState(false);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);

  useBackHandler(isTelegramOpen, () => setIsTelegramOpen(false));
  useBackHandler(isBackupOpen, () => setIsBackupOpen(false));
  useBackHandler(isAccountMenuOpen, () => setIsAccountMenuOpen(false));

  return (
    <div className="stagger-in mx-auto w-full max-w-3xl space-y-3 pb-32 lg:pb-10">
      <h1 className="px-1 pb-1 text-[21px] font-extrabold text-slate-50">تنظیمات</h1>

      <Row
        icon={Send}
        title="ربات تلگرام و بله"
        subtitle="توکن و چت آیدی، فعال‌سازی ربات، اعلان‌ها و مانیتور خودکار"
        onClick={() => setIsTelegramOpen(true)}
        onWarm={preloadTelegramBackupModal}
      />
      <Row
        icon={DatabaseBackup}
        title="پشتیبان‌گیری و بازیابی"
        subtitle="ارسال بکاپ به تلگرام، دانلود JSON و بازیابی دیتابیس"
        onClick={() => setIsBackupOpen(true)}
        onWarm={preloadTelegramBackupModal}
      />
      <Row
        icon={User}
        title="حساب کاربری"
        subtitle="تغییر رمز عبور و خروج از پنل"
        onClick={() => setIsAccountMenuOpen(true)}
        onWarm={preloadAccountMenuModal}
      />

      <div className="glass-lite flex items-center justify-between gap-3 rounded-[20px] p-4">
        <div className="min-w-0">
          <div className="text-[14px] font-bold text-slate-50">نصب برنامه</div>
          <div className="mt-0.5 text-[12px] text-slate-300/70">
            نصب پنل روی صفحه اصلی گوشی یا کامپیوتر
          </div>
        </div>
        <PWAInstallButton />
      </div>

      {isTelegramOpen && (
        <Suspense fallback={null}>
          <TelegramBackupModalLazy mode="bot" isOpen={isTelegramOpen} onClose={() => setIsTelegramOpen(false)} />
        </Suspense>
      )}
      {isBackupOpen && (
        <Suspense fallback={null}>
          <TelegramBackupModalLazy mode="backup" isOpen={isBackupOpen} onClose={() => setIsBackupOpen(false)} />
        </Suspense>
      )}
      {isAccountMenuOpen && (
        <Suspense fallback={null}>
          <AccountMenuModalLazy isOpen={isAccountMenuOpen} onClose={() => setIsAccountMenuOpen(false)} />
        </Suspense>
      )}
    </div>
  );
};
