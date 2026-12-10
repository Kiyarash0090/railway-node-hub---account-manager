import React, { useState, useMemo } from 'react';
import {
  Server,
  Plus,
  Wallet,
  ChevronDown,
  Layers,
  Activity,
  BarChart3,
  RefreshCw,
  Rocket,
  CheckCircle2,
  AlertCircle,
  X,
  Send,
  User,
  Search,
  Tag,
} from 'lucide-react';
import { useHub, useBackHandler } from '../context/HubContext';
import { TelegramBackupModal } from './TelegramBackupModal';
import { PWAInstallButton } from './PWAInstallButton';
import { AccountMenuModal } from './AccountMenuModal';

interface HeaderProps {
  onOpenAddAccount: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  onOpenAddAccount,
}) => {
  const {
    accounts,
    activeAccountId,
    setActiveAccountId,
    activeAccount,
    totalCreditsRemaining,
    totalCreditsLimit,
    activeTab,
    setActiveTab,
    refreshAccountBalances,
    syncAccountProjects,
    isSyncingProjects,
    deployJob,
    setDeployJob,
  } = useHub();

  const [accountDropdownOpen, setAccountDropdownOpen] = useState(false);
  const [searchAccountQuery, setSearchAccountQuery] = useState('');
  const [isTelegramOpen, setIsTelegramOpen] = useState(false);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);

  // Mobile back button closes active dropdowns/modals before exiting
  useBackHandler(accountDropdownOpen, () => setAccountDropdownOpen(false));
  useBackHandler(isTelegramOpen, () => setIsTelegramOpen(false));
  useBackHandler(isAccountMenuOpen, () => setIsAccountMenuOpen(false));

  const depletedAccountsCount = useMemo(() => {
    return accounts.filter((a) => a.creditRemaining <= 0).length;
  }, [accounts]);

  const isActiveAccountDepleted = activeAccount ? activeAccount.creditRemaining <= 0 : false;

  const filteredDropdownAccounts = useMemo(() => {
    const q = searchAccountQuery.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.email.toLowerCase().includes(q) ||
        (a.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  }, [accounts, searchAccountQuery]);

  const currentDisplayBalance = activeAccount
    ? activeAccount.creditRemaining
    : totalCreditsRemaining;

  const currentLimit = activeAccount ? activeAccount.creditLimit : totalCreditsLimit;
  const balancePercentage = Math.max(0, Math.min(100, (currentDisplayBalance / (currentLimit || 1)) * 100));

  return (
    <>
    <header className="sticky top-2.5 sm:top-3.5 z-[1000] w-full max-w-full px-2.5 sm:px-6 pointer-events-none">
      <div className="pointer-events-auto mx-auto max-w-7xl rounded-2xl border border-white/20 bg-black/55 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.22),0_16px_42px_rgba(0,0,0,0.85)] transition-all">
        <div className="flex items-center justify-between gap-2 sm:gap-4 px-3 py-2 sm:px-4 sm:py-2.5">

          {/* Zone 1: Sleek Single-Line Brand */}
          <button
            type="button"
            onClick={() => setActiveTab('dashboard')}
            className="flex items-center gap-2.5 cursor-pointer shrink-0 btn-press group text-right focus:outline-none"
          >
            <div className="relative flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.08] border border-white/25 text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.28)] transition-all duration-200 group-hover:bg-white/[0.14] group-hover:border-white/45">
              <Server className="h-4 w-4 text-white" />
            </div>
            <span
              dir="ltr"
              className="font-extrabold tracking-tight text-white text-xs sm:text-[15px] whitespace-nowrap shrink-0"
            >
              Railway Hub
            </span>
          </button>

          {/* Zone 2: Unified Desktop Navigation Track */}
          <nav
            aria-label="منوی اصلی"
            className="hidden lg:flex items-center gap-1 rounded-xl border border-white/14 bg-white/[0.04] p-1 backdrop-blur-xl"
          >
            <button
              type="button"
              onClick={() => setActiveTab('dashboard')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-200 btn-press whitespace-nowrap shrink-0 ${
                activeTab === 'dashboard'
                  ? 'bg-white text-black shadow-[0_2px_14px_rgba(255,255,255,0.25)]'
                  : 'text-white/65 hover:text-white hover:bg-white/[0.07]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>داشبورد</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('nodes')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-200 btn-press whitespace-nowrap shrink-0 ${
                activeTab === 'nodes'
                  ? 'bg-white text-black shadow-[0_2px_14px_rgba(255,255,255,0.25)]'
                  : 'text-white/65 hover:text-white hover:bg-white/[0.07]'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>نودها و سرویس‌ها</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('metrics')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-200 btn-press whitespace-nowrap shrink-0 ${
                activeTab === 'metrics'
                  ? 'bg-white text-black shadow-[0_2px_14px_rgba(255,255,255,0.25)]'
                  : 'text-white/65 hover:text-white hover:bg-white/[0.07]'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              <span>مصرف منابع</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('accounts')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-200 btn-press whitespace-nowrap shrink-0 ${
                activeTab === 'accounts'
                  ? 'bg-white text-black shadow-[0_2px_14px_rgba(255,255,255,0.25)]'
                  : 'text-white/65 hover:text-white hover:bg-white/[0.07]'
              }`}
            >
              <Wallet className="h-3.5 w-3.5" />
              <span>اکانت‌ها</span>
              <span
                className={`font-mono text-[10px] tabular-nums ${
                  activeTab === 'accounts' ? 'text-black/65' : 'text-white/45'
                }`}
              >
                {accounts.length}
              </span>
            </button>
          </nav>

          {/* Zone 3: Organized Account, Balance & Utility Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">

            {/* Active Account Switcher Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setAccountDropdownOpen(!accountDropdownOpen);
                  setSearchAccountQuery('');
                }}
                className={`flex h-8 sm:h-9 items-center gap-1.5 rounded-xl border px-2.5 sm:px-3 text-xs font-medium transition btn-press backdrop-blur-xl ${
                  isActiveAccountDepleted
                    ? 'bg-rose-950/40 border-rose-400/50 text-rose-200 hover:border-rose-300'
                    : 'bg-white/[0.06] border-white/20 text-white hover:border-white/40 hover:bg-white/[0.1]'
                }`}
              >
                {isActiveAccountDepleted ? (
                  <div className="relative flex h-2 w-2 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75"></span>
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-500"></span>
                  </div>
                ) : (
                  <div
                    className="h-2 w-2 rounded-full shrink-0 ring-1 ring-white/40"
                    style={{ backgroundColor: activeAccount ? activeAccount.color : '#FFFFFF' }}
                  />
                )}
                <span className="max-w-[70px] xs:max-w-[100px] sm:max-w-[130px] truncate text-[11px] sm:text-xs whitespace-nowrap">
                  {activeAccount ? activeAccount.name : 'همه اکانت‌ها'}
                </span>

                {isActiveAccountDepleted && (
                  <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-rose-300 shrink-0">
                    <AlertCircle className="h-2.5 w-2.5 text-rose-400" />
                    <span className="hidden xs:inline">صفر</span>
                  </span>
                )}

                {!activeAccount && depletedAccountsCount > 0 && (
                  <span
                    className="hidden sm:inline-flex items-center gap-1 text-[10px] font-medium text-rose-300 shrink-0"
                    title={`${depletedAccountsCount} اکانت اتمام موجودی دارد`}
                  >
                    <span className="text-white/30">·</span>
                    <span>{depletedAccountsCount} صفر</span>
                  </span>
                )}

                <ChevronDown
                  className={`h-3 w-3 text-white/60 shrink-0 transition-transform duration-200 ${
                    accountDropdownOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {accountDropdownOpen && (
                <>
                  <div
                    className="fixed inset-0 z-[1050] bg-black/70 backdrop-blur-sm modal-backdrop-anim"
                    onClick={() => setAccountDropdownOpen(false)}
                  />

                  <div
                    className="fixed inset-x-2.5 top-16 sm:absolute sm:inset-x-auto sm:left-0 sm:top-full sm:mt-2.5 w-auto sm:w-96 max-w-full sm:max-w-[calc(100vw-2rem)] rounded-2xl glass-modal p-3 z-[1060] dropdown-anim max-h-[85vh] flex flex-col"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="px-1 py-1 text-xs font-semibold text-white/60 flex items-center justify-between border-b border-white/15 pb-2.5 mb-2">
                      <div className="flex items-center gap-2">
                        <span className="text-white font-bold">انتخاب اکانت فعال ({accounts.length})</span>
                        {depletedAccountsCount > 0 && (
                          <span className="text-[10px] text-rose-300 font-semibold flex items-center gap-1">
                            <span>·</span>
                            <span>{depletedAccountsCount} اتمام موجودی</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            syncAccountProjects('all');
                          }}
                          className="text-white hover:bg-white/15 text-[11px] flex items-center gap-1 bg-white/[0.06] px-2.5 py-1 rounded-lg border border-white/20 transition font-medium"
                          title="همگام‌سازی از ریلوی"
                        >
                          <RefreshCw className={`h-3 w-3 ${isSyncingProjects ? 'animate-spin' : ''}`} />
                          <span>همگام‌سازی</span>
                        </button>
                        <button
                          onClick={() => setAccountDropdownOpen(false)}
                          className="rounded-lg p-1 text-white/60 hover:text-white hover:bg-white/10 transition"
                          title="بستن منو"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {accounts.length > 3 && (
                      <div className="relative my-1.5">
                        <Search className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-white/45" />
                        <input
                          type="text"
                          value={searchAccountQuery}
                          onChange={(e) => setSearchAccountQuery(e.target.value)}
                          placeholder="جستجوی سریع اکانت یا تگ..."
                          className="w-full rounded-xl glass-input py-1.5 pr-8 pl-8 text-xs"
                        />
                        {searchAccountQuery && (
                          <button
                            onClick={() => setSearchAccountQuery('')}
                            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/50 hover:text-white"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    )}

                    {/* All Accounts Option */}
                    <button
                      onClick={() => {
                        setActiveAccountId('all');
                        setAccountDropdownOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs transition my-1 border ${
                        activeAccountId === 'all'
                          ? 'bg-white/15 border-white/40 text-white font-semibold'
                          : 'border-transparent text-white/75 hover:bg-white/[0.07] hover:text-white'
                      }`}
                    >
                      <div className="flex items-center gap-2 truncate">
                        <div className="h-2.5 w-2.5 rounded-full bg-white shrink-0" />
                        <span className="truncate font-bold">همه اکانت‌ها (نمای جامع)</span>
                        {depletedAccountsCount > 0 && (
                          <span className="text-[10px] text-rose-300 font-semibold shrink-0">
                            · {depletedAccountsCount} صفر
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-white font-bold text-xs tabular-nums">
                        ${totalCreditsRemaining.toFixed(2)}
                      </span>
                    </button>

                    <div className="my-1 border-t border-white/12" />

                    <div className="max-h-[50vh] sm:max-h-64 overflow-y-auto space-y-1 pr-0.5 flex-1">
                      {filteredDropdownAccounts.length === 0 ? (
                        <div className="py-4 text-center text-xs text-white/45">
                          اکانتی با این مشخصات یافت نشد
                        </div>
                      ) : (
                        filteredDropdownAccounts.map((acc) => {
                          const isDepleted = acc.creditRemaining <= 0;
                          const isLow = !isDepleted && acc.creditRemaining < 0.5;
                          const isSelected = activeAccountId === acc.id;

                          return (
                            <button
                              key={acc.id}
                              onClick={() => {
                                setActiveAccountId(acc.id);
                                setAccountDropdownOpen(false);
                              }}
                              className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs transition border ${
                                isSelected
                                  ? isDepleted
                                    ? 'bg-rose-950/40 border-rose-400/60 text-white font-medium'
                                    : 'bg-white/15 border-white/40 text-white font-medium'
                                  : isDepleted
                                    ? 'bg-rose-950/15 border-rose-500/30 text-white/85 hover:bg-rose-950/30 hover:border-rose-400/50'
                                    : 'border-transparent text-white/75 hover:bg-white/[0.07] hover:text-white'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1 text-right">
                                <div className="relative shrink-0 flex items-center justify-center">
                                  <div
                                    className="h-2.5 w-2.5 rounded-full shrink-0 ring-1 ring-white/30"
                                    style={{ backgroundColor: acc.color }}
                                  />
                                  {isDepleted && (
                                    <span className="absolute -top-1 -right-1 flex h-2 w-2">
                                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75"></span>
                                      <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-500"></span>
                                    </span>
                                  )}
                                </div>
                                <div className="min-w-0 flex-1 truncate">
                                  <div className="flex items-center gap-1.5 truncate">
                                    <span className={`truncate font-semibold ${isDepleted ? 'text-rose-200' : 'text-white'} block`}>
                                      {acc.name}
                                    </span>
                                    {isDepleted && (
                                      <span className="text-[9px] font-bold text-rose-300 shrink-0">
                                        · اتمام موجودی
                                      </span>
                                    )}
                                    {isLow && (
                                      <span className="text-[9px] font-medium text-amber-300 shrink-0">
                                        · کم‌اعتبار
                                      </span>
                                    )}
                                  </div>
                                  {acc.tags && acc.tags.length > 0 && (
                                    <div className="flex items-center gap-1.5 mt-0.5 text-[9px] text-white/55 truncate">
                                      <Tag className="h-2.5 w-2.5 text-white/45 shrink-0" />
                                      <span>{acc.tags.join(' · ')}</span>
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 font-mono text-[11px] shrink-0 mr-2 tabular-nums">
                                <span className={`font-bold ${isDepleted ? 'text-rose-400' : isLow ? 'text-amber-300' : 'text-white'}`}>
                                  ${acc.creditRemaining.toFixed(2)}
                                </span>
                                {typeof acc.creditExpiresInDays === 'number' && (
                                  <span
                                    className={`text-[10px] font-sans ${
                                      acc.creditExpiresInDays <= 3 || isDepleted
                                        ? 'text-rose-300'
                                        : 'text-white/55'
                                    }`}
                                    title={
                                      acc.billingPeriodEnd
                                        ? `روزهای باقی‌مانده اعتبار · ریست دوره: ${acc.billingPeriodEnd}`
                                        : undefined
                                    }
                                  >
                                    · {acc.creditExpiresInDays}روز
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>

                    <div className="my-1.5 border-t border-white/15 pt-2">
                      <button
                        onClick={() => {
                          setAccountDropdownOpen(false);
                          onOpenAddAccount();
                        }}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-white text-black py-2 text-xs hover:bg-white/90 transition font-bold btn-press"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>افزودن اکانت جدید</span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Credit Status Readout */}
            <button
              type="button"
              onClick={() => setActiveTab('accounts')}
              className={`hidden md:flex h-9 items-center gap-2 rounded-xl px-2.5 text-xs transition border btn-press backdrop-blur-xl whitespace-nowrap shrink-0 ${
                currentDisplayBalance <= 0
                  ? 'bg-rose-950/30 border-rose-400/50 hover:border-rose-300 text-rose-200'
                  : 'bg-white/[0.04] border-white/15 hover:border-white/35 text-white'
              }`}
              title="مشاهده جزئیات اعتبار اکانت‌ها"
            >
              <Wallet className={`h-3.5 w-3.5 ${currentDisplayBalance <= 0 ? 'text-rose-400' : 'text-white/75'}`} />
              <span className={`font-mono font-semibold tabular-nums ${currentDisplayBalance <= 0 ? 'text-rose-400' : 'text-white'}`}>
                ${currentDisplayBalance.toFixed(2)}
              </span>
              <div className="hidden xl:block h-1 w-6 overflow-hidden rounded-full bg-white/15">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    currentDisplayBalance <= 0 ? 'bg-rose-500' : 'bg-white'
                  }`}
                  style={{ width: `${balancePercentage}%` }}
                />
              </div>
            </button>

            {/* PWA Install Button (only renders when installable) */}
            <PWAInstallButton />

            {/* Grouped Glass Utility Strip: Sync & Backup */}
            <div className="flex h-8 sm:h-9 items-center rounded-xl border border-white/15 bg-white/[0.04] p-0.5 divide-x divide-x-reverse divide-white/12 shrink-0">
              <button
                type="button"
                onClick={() => {
                  refreshAccountBalances();
                  syncAccountProjects('all');
                }}
                className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-white/70 hover:text-white hover:bg-white/[0.1] transition btn-press"
                title="به‌روزرسانی و همگام‌سازی پروژه‌ها از ریلیوی"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncingProjects ? 'animate-spin text-white' : 'hover:rotate-180'} transition-transform duration-500`} />
              </button>

              <button
                type="button"
                onClick={() => setIsTelegramOpen(true)}
                className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-white/70 hover:text-white hover:bg-white/[0.1] transition btn-press"
                title="پشتیبان‌گیری و بازیابی دیتابیس"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* User Account & Security Button */}
            <button
              type="button"
              onClick={() => setIsAccountMenuOpen(true)}
              className="flex h-8 sm:h-9 items-center gap-1.5 rounded-xl bg-white/[0.07] border border-white/22 px-2 sm:px-2.5 text-white hover:border-white/45 hover:bg-white/[0.13] transition shrink-0 btn-press"
              title="حساب کاربری، تغییر رمز و خروج"
            >
              <div className="flex h-5 w-5 items-center justify-center rounded-lg bg-white text-black shrink-0">
                <User className="h-3 w-3" />
              </div>
              <span className="text-xs font-semibold font-mono hidden sm:inline">admin</span>
            </button>

          </div>
        </div>
      </div>

      {/* Persistent deploy-status banner */}
      {deployJob && (
        <div className="pointer-events-auto mx-auto max-w-7xl mt-2">
          <div
            className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs sm:text-[13px] backdrop-blur-2xl shadow-lg ${
              deployJob.status === 'success'
                ? 'bg-emerald-500/12 border-emerald-400/35 text-emerald-200'
                : deployJob.status === 'error'
                  ? 'bg-rose-500/12 border-rose-400/35 text-rose-200'
                  : 'bg-black/65 border-white/25 text-white'
            }`}
          >
            {deployJob.status === 'running' ? (
              <Rocket className="h-4 w-4 shrink-0 animate-pulse" />
            ) : deployJob.status === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span className="truncate flex-1" title={deployJob.phase}>
              {deployJob.status === 'running' ? 'دیپلوی در جریان: ' : ''}
              {deployJob.phase}
            </span>
            {deployJob.domain && deployJob.status === 'success' && (
              <a
                href={`https://${deployJob.domain}`}
                target="_blank"
                rel="noreferrer"
                className="hidden sm:inline font-mono text-[11px] underline underline-offset-2 shrink-0 hover:text-white"
              >
                {deployJob.domain}
              </a>
            )}
            <button
              onClick={() => setDeployJob(null)}
              className="shrink-0 rounded-lg p-1 hover:bg-white/15 transition"
              title="بستن"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </header>

    <TelegramBackupModal isOpen={isTelegramOpen} onClose={() => setIsTelegramOpen(false)} />
    <AccountMenuModal isOpen={isAccountMenuOpen} onClose={() => setIsAccountMenuOpen(false)} />
    </>
  );
};
