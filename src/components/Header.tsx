import React, { Suspense, useRef, useState, useMemo } from 'react';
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
import { useHubData, useHubUI, useBackHandler, HubTab } from '../context/HubContext';
import {
  TelegramBackupModalLazy,
  AccountMenuModalLazy,
  preloadTab,
  preloadTelegramBackupModal,
  preloadAccountMenuModal,
} from '../lazyViews';
import { useDelayedUnmount } from '../hooks/useDelayedUnmount';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { PWAInstallButton } from './PWAInstallButton';

interface HeaderProps {
  onOpenAddAccount: () => void;
}

const NAV_ITEMS: { id: HubTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'dashboard', label: 'داشبورد', icon: Layers },
  { id: 'nodes', label: 'نودها و سرویس‌ها', icon: Activity },
  { id: 'metrics', label: 'مصرف منابع', icon: BarChart3 },
  { id: 'accounts', label: 'اکانت‌ها', icon: Wallet },
];

export const Header: React.FC<HeaderProps> = ({ onOpenAddAccount }) => {
  const {
    accounts,
    activeAccount,
    totalCreditsRemaining,
    totalCreditsLimit,
    syncAccountProjects,
    isSyncingProjects,
    deployJob,
    setDeployJob,
  } = useHubData();
  const { activeAccountId, setActiveAccountId, activeTab, setActiveTab } = useHubUI();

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

  const debouncedSearchAccountQuery = useDebouncedValue(searchAccountQuery);
  const filteredDropdownAccounts = useMemo(() => {
    const q = debouncedSearchAccountQuery.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.email.toLowerCase().includes(q) ||
        (a.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  }, [accounts, debouncedSearchAccountQuery]);

  const [dropdownMounted, dropdownExiting] = useDelayedUnmount(accountDropdownOpen, 160);
  const [bannerMounted, bannerExiting] = useDelayedUnmount(Boolean(deployJob), 180);
  // Keep the last job around so the banner can animate out with its content.
  const lastDeployJobRef = useRef(deployJob);
  if (deployJob) lastDeployJobRef.current = deployJob;
  const displayedDeployJob = deployJob ?? lastDeployJobRef.current;

  const currentDisplayBalance = activeAccount
    ? activeAccount.creditRemaining
    : totalCreditsRemaining;

  const currentLimit = activeAccount ? activeAccount.creditLimit : totalCreditsLimit;
  const balancePercentage = Math.max(0, Math.min(100, (currentDisplayBalance / (currentLimit || 1)) * 100));

  return (
    <>
      <header className="sticky top-2.5 sm:top-3.5 z-[1000] w-full max-w-full px-3 sm:px-6 pointer-events-none">
        <div className="pointer-events-auto mx-auto max-w-7xl rounded-2xl surface-bar transition-colors">
          <div className="flex items-center justify-between gap-2 sm:gap-4 px-3 py-2 sm:px-4 sm:py-2">
            {/* Zone 1: Single-line Brand */}
            <button
              type="button"
              onClick={() => setActiveTab('dashboard')}
              className="flex items-center gap-2.5 cursor-pointer shrink-0 btn-press group text-right focus:outline-none"
            >
              <div className="relative flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-300/35 text-sky-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_4px_14px_-4px_rgba(56,189,248,0.35)] transition-colors duration-150 group-hover:bg-sky-500/25 group-hover:border-sky-300/55">
                <Server className="h-4 w-4" />
              </div>
              <span
                dir="ltr"
                className="font-extrabold tracking-tight text-slate-100 text-xs sm:text-[15px] whitespace-nowrap shrink-0"
              >
                Railway Hub
              </span>
            </button>

            {/* Zone 2: Desktop Navigation with Smooth Sliding Indicator */}
            <nav
              aria-label="منوی اصلی"
              className="hidden lg:flex items-center gap-1 rounded-xl border border-white/[0.13] bg-white/[0.045] p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
            >
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => preloadTab(item.id)}
                    onFocus={() => preloadTab(item.id)}
                    onClick={() => setActiveTab(item.id)}
                    className={`relative flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all duration-150 whitespace-nowrap shrink-0 focus:outline-none ${
                      isActive
                        ? 'bg-gradient-to-b from-sky-400/25 to-sky-500/12 border-sky-300/45 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_4px_14px_-4px_rgba(56,189,248,0.3)]'
                        : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]'
                    }`}
                  >
                    <Icon className={`relative z-10 h-3.5 w-3.5 ${isActive ? 'text-sky-300' : ''}`} />
                    <span className="relative z-10">{item.label}</span>
                    {item.id === 'accounts' && (
                      <span
                        className={`relative z-10 font-mono text-[10px] tabular-nums ${
                          isActive ? 'text-sky-200/90' : 'text-slate-500'
                        }`}
                      >
                        {accounts.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: Account Switcher, Credit Readout & Utility Actions */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {/* Active Account Switcher Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setAccountDropdownOpen(!accountDropdownOpen);
                    setSearchAccountQuery('');
                  }}
                  className={`flex h-8 sm:h-9 items-center gap-1.5 rounded-xl border px-2.5 sm:px-3 text-xs font-medium transition-colors duration-150 btn-press ${
                    isActiveAccountDepleted
                      ? 'bg-rose-500/10 border-rose-400/40 text-rose-200 hover:border-rose-300/70'
                      : 'bg-white/[0.04] border-white/[0.1] text-slate-100 hover:border-white/25 hover:bg-white/[0.08]'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      isActiveAccountDepleted ? 'bg-rose-500' : 'ring-1 ring-white/25'
                    }`}
                    style={
                      isActiveAccountDepleted
                        ? undefined
                        : { backgroundColor: activeAccount ? activeAccount.color : '#38BDF8' }
                    }
                  />
                  <span className="max-w-[74px] xs:max-w-[100px] sm:max-w-[130px] truncate text-[11px] sm:text-xs whitespace-nowrap">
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
                      <span className="text-white/25">·</span>
                      <span>{depletedAccountsCount} صفر</span>
                    </span>
                  )}

                  <ChevronDown
                    className={`h-3 w-3 text-slate-400 shrink-0 transition-transform duration-200 ${
                      accountDropdownOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {dropdownMounted && (
                    <>
                      <div
                        className={`fixed inset-0 z-[1050] bg-black/60 backdrop-blur-[2px] ${dropdownExiting ? 'fade-out-anim' : 'fade-in-anim'}`}
                        onClick={() => setAccountDropdownOpen(false)}
                      />

                      <div
                        className={`fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:left-0 sm:top-full sm:mt-2.5 w-auto sm:w-96 max-w-full sm:max-w-[calc(100vw-2rem)] rounded-2xl glass-modal p-3 z-[1060] max-h-[85vh] flex flex-col ${dropdownExiting ? 'dropdown-exit-anim' : 'dropdown-anim'}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="px-1 py-1 text-xs font-semibold text-slate-400 flex items-center justify-between border-b border-white/[0.08] pb-2.5 mb-2">
                          <div className="flex items-center gap-2">
                            <span className="text-slate-100 font-bold">انتخاب اکانت فعال ({accounts.length})</span>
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
                              className="text-slate-200 hover:bg-white/10 text-[11px] flex items-center gap-1 bg-white/[0.05] px-2.5 py-1 rounded-lg border border-white/[0.1] transition font-medium"
                              title="همگام‌سازی از ریلوی"
                            >
                              <RefreshCw className={`h-3 w-3 ${isSyncingProjects ? 'animate-spin' : ''}`} />
                              <span>همگام‌سازی</span>
                            </button>
                            <button
                              onClick={() => setAccountDropdownOpen(false)}
                              className="rounded-lg p-1 text-slate-400 hover:text-white hover:bg-white/10 transition"
                              title="بستن منو"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                        </div>

                        {accounts.length > 3 && (
                          <div className="relative my-1.5">
                            <Search className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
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
                                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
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
                              ? 'bg-sky-500/12 border-sky-400/35 text-white font-semibold'
                              : 'border-transparent text-slate-300 hover:bg-white/[0.05] hover:text-white'
                          }`}
                        >
                          <div className="flex items-center gap-2 truncate">
                            <div className="h-2.5 w-2.5 rounded-full bg-sky-400 shrink-0" />
                            <span className="truncate font-bold">همه اکانت‌ها (نمای جامع)</span>
                            {depletedAccountsCount > 0 && (
                              <span className="text-[10px] text-rose-300 font-semibold shrink-0">
                                · {depletedAccountsCount} صفر
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-slate-100 font-bold text-xs tabular-nums">
                            ${totalCreditsRemaining.toFixed(2)}
                          </span>
                        </button>

                        <div className="my-1 border-t border-white/[0.07]" />

                        <div className="max-h-[50vh] sm:max-h-64 overflow-y-auto space-y-1 pr-0.5 flex-1">
                          {filteredDropdownAccounts.length === 0 ? (
                            <div className="py-4 text-center text-xs text-slate-500">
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
                                        ? 'bg-rose-500/15 border-rose-400/45 text-white font-medium'
                                        : 'bg-sky-500/12 border-sky-400/35 text-white font-medium'
                                      : isDepleted
                                        ? 'bg-rose-500/[0.06] border-rose-500/20 text-slate-200 hover:bg-rose-500/12 hover:border-rose-400/40'
                                        : 'border-transparent text-slate-300 hover:bg-white/[0.05] hover:text-white'
                                  }`}
                                >
                                  <div className="flex items-center gap-2 min-w-0 flex-1 text-right">
                                    <div className="relative shrink-0 flex items-center justify-center">
                                      <div
                                        className="h-2.5 w-2.5 rounded-full shrink-0 ring-1 ring-white/25"
                                        style={{ backgroundColor: acc.color }}
                                      />
                                    </div>
                                    <div className="min-w-0 flex-1 truncate">
                                      <div className="flex items-center gap-1.5 truncate">
                                        <span className={`truncate font-semibold ${isDepleted ? 'text-rose-200' : 'text-slate-100'} block`}>
                                          {acc.name}
                                        </span>
                                        {isDepleted && (
                                          <span className="text-[9px] font-bold text-rose-400 shrink-0">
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
                                        <div className="flex items-center gap-1.5 mt-0.5 text-[9px] text-slate-400 truncate">
                                          <Tag className="h-2.5 w-2.5 text-slate-500 shrink-0" />
                                          <span>{acc.tags.join(' · ')}</span>
                                        </div>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-1.5 font-mono text-[11px] shrink-0 mr-2 tabular-nums">
                                    <span className={`font-bold ${isDepleted ? 'text-rose-400' : isLow ? 'text-amber-300' : 'text-slate-100'}`}>
                                      ${acc.creditRemaining.toFixed(2)}
                                    </span>
                                    {typeof acc.creditExpiresInDays === 'number' && (
                                      <span
                                        className={`text-[10px] font-sans ${
                                          acc.creditExpiresInDays <= 3 || isDepleted
                                            ? 'text-rose-300'
                                            : 'text-slate-400'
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

                        <div className="my-1.5 border-t border-white/[0.08] pt-2">
                          <button
                            onClick={() => {
                              setAccountDropdownOpen(false);
                              onOpenAddAccount();
                            }}
                            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-100 text-slate-950 py-2 text-xs hover:bg-white transition font-bold btn-press"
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
                className={`hidden md:flex h-9 items-center gap-2 rounded-xl px-2.5 text-xs transition-colors border btn-press whitespace-nowrap shrink-0 ${
                  currentDisplayBalance <= 0
                    ? 'bg-rose-500/10 border-rose-400/40 hover:border-rose-300 text-rose-200'
                    : 'bg-white/[0.04] border-white/[0.09] hover:border-white/25 text-slate-100'
                }`}
                title="مشاهده جزئیات اعتبار اکانت‌ها"
              >
                <Wallet className={`h-3.5 w-3.5 ${currentDisplayBalance <= 0 ? 'text-rose-400' : 'text-sky-400'}`} />
                <span className={`font-mono font-semibold tabular-nums ${currentDisplayBalance <= 0 ? 'text-rose-400' : 'text-slate-100'}`}>
                  ${currentDisplayBalance.toFixed(2)}
                </span>
                <div className="hidden xl:block h-1 w-7 overflow-hidden rounded-full bg-white/10">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      currentDisplayBalance <= 0 ? 'bg-rose-500' : 'bg-sky-400'
                    }`}
                    style={{ width: `${balancePercentage}%` }}
                  />
                </div>
              </button>

              {/* PWA Install Button */}
              <PWAInstallButton />

              {/* Grouped Utility Strip: Sync & Backup */}
              <div className="flex h-8 sm:h-9 items-center rounded-xl border border-white/[0.09] bg-white/[0.04] p-0.5 divide-x divide-x-reverse divide-white/[0.08] shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    // One immediate full sweep (refreshAccountBalances is
                    // the same sweep; calling both queued a duplicate).
                    syncAccountProjects('all');
                  }}
                  className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] transition btn-press"
                  title="به‌روزرسانی و همگام‌سازی پروژه‌ها از ریلیوی"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isSyncingProjects ? 'animate-spin text-sky-400' : ''}`} />
                </button>

                <button
                  type="button"
                  onMouseEnter={preloadTelegramBackupModal}
                  onFocus={preloadTelegramBackupModal}
                  onClick={() => setIsTelegramOpen(true)}
                  className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] transition btn-press"
                  title="پشتیبان‌گیری و بازیابی دیتابیس"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* User Account & Security Button */}
              <button
                type="button"
                onMouseEnter={preloadAccountMenuModal}
                onFocus={preloadAccountMenuModal}
                onClick={() => setIsAccountMenuOpen(true)}
                className="flex h-8 sm:h-9 items-center gap-1.5 rounded-xl bg-white/[0.05] border border-white/[0.1] px-2 sm:px-2.5 text-slate-100 hover:border-white/25 hover:bg-white/[0.1] transition shrink-0 btn-press"
                title="حساب کاربری، تغییر رمز و خروج"
              >
                <div className="flex h-5 w-5 items-center justify-center rounded-lg bg-slate-100 text-slate-950 shrink-0">
                  <User className="h-3 w-3" />
                </div>
                <span className="text-xs font-semibold font-mono hidden sm:inline">admin</span>
              </button>
            </div>
          </div>
        </div>

        {/* Persistent deploy-status banner */}
        {bannerMounted && displayedDeployJob && (
            <div
              className={`pointer-events-auto mx-auto max-w-7xl mt-2 ${bannerExiting ? 'banner-exit-anim' : 'banner-anim'}`}
            >
              <div
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs sm:text-[13px] shadow-lg surface-bar ${
                  displayedDeployJob.status === 'success'
                    ? 'border-emerald-400/35 text-emerald-200'
                    : displayedDeployJob.status === 'error'
                      ? 'border-rose-400/35 text-rose-200'
                      : 'border-sky-400/30 text-slate-100'
                }`}
              >
                {displayedDeployJob.status === 'running' ? (
                  <Rocket className="h-4 w-4 shrink-0 text-sky-400 animate-pulse" />
                ) : displayedDeployJob.status === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                )}
                <span className="truncate flex-1" title={displayedDeployJob.phase}>
                  {displayedDeployJob.status === 'running' ? 'دیپلوی در جریان: ' : ''}
                  {displayedDeployJob.phase}
                </span>
                {displayedDeployJob.domain && displayedDeployJob.status === 'success' && (
                  <a
                    href={`https://${displayedDeployJob.domain}`}
                    target="_blank"
                    rel="noreferrer"
                    className="hidden sm:inline font-mono text-[11px] underline underline-offset-2 shrink-0 hover:text-white"
                  >
                    {displayedDeployJob.domain}
                  </a>
                )}
                <button
                  onClick={() => setDeployJob(null)}
                  className="shrink-0 rounded-lg p-1 hover:bg-white/10 transition"
                  title="بستن"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
        )}
      </header>

      {isTelegramOpen && (
        <Suspense fallback={null}>
          <TelegramBackupModalLazy isOpen={isTelegramOpen} onClose={() => setIsTelegramOpen(false)} />
        </Suspense>
      )}
      {isAccountMenuOpen && (
        <Suspense fallback={null}>
          <AccountMenuModalLazy isOpen={isAccountMenuOpen} onClose={() => setIsAccountMenuOpen(false)} />
        </Suspense>
      )}
    </>
  );
};
