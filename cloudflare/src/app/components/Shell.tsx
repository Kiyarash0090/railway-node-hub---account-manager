import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Home,
  Pin,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Settings,
  Tag,
  Wallet,
  X,
} from 'lucide-react';
import { useHubData, useHubUI, useBackHandler, HubTab } from '../context/HubContext';
import { preloadTab } from '../lazyViews';
import { useDelayedUnmount } from '../hooks/useDelayedUnmount';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { PWAInstallButton } from './PWAInstallButton';
import { CountUp, CreditBar } from './glass';
import { UploadProgressBar } from './UploadProgress';
import { cancelActiveDeploy } from '../utils/deployControl';

export const NAV_ITEMS: { id: HubTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'home', label: 'خانه', icon: Home },
  { id: 'accounts', label: 'اکانت‌ها', icon: Wallet },
  { id: 'settings', label: 'تنظیمات', icon: Settings },
];

/** Which nav section a tab belongs to (account detail lives under اکانت‌ها). */
export function navSection(tab: HubTab): HubTab {
  return tab === 'account' ? 'accounts' : tab;
}

export const BrandMark: React.FC<{ size?: number }> = ({ size = 34 }) => (
  <span
    className="glass-lite flex shrink-0 items-center justify-center rounded-[11px]"
    style={{ width: size, height: size }}
    aria-hidden="true"
  >
    <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="3.4" fill="#a5d65c" />
      <g fill="#e6f4cc">
        <circle cx="12" cy="3.6" r="2" />
        <circle cx="12" cy="20.4" r="2" />
        <circle cx="3.6" cy="12" r="2" />
        <circle cx="20.4" cy="12" r="2" />
      </g>
      <g stroke="#e6f4cc" strokeWidth="1.1">
        <path d="M12 5.6v3M12 15.4v3M5.6 12h3M15.4 12h3" />
      </g>
    </svg>
  </span>
);

/** Accounts needing attention: depleted/low credit or crashed services. */
export function useAttentionCount(): number {
  const { accounts } = useHubData();
  return useMemo(() => {
    let n = 0;
    for (const acc of accounts) {
      if (acc.creditRemaining < 0.5) n += 1;
      for (const p of acc.projects || []) {
        if (p.isDeletedOnRailway || !p.isExternal) continue;
        for (const s of p.services || []) if (s.status === 'crashed') n += 1;
      }
    }
    return n;
  }, [accounts]);
}

/** Desktop glass sidebar: brand, nav with badges, total-credit card. */
export const Sidebar: React.FC = () => {
  const { accounts, totalCreditsRemaining, totalCreditsLimit } = useHubData();
  const { activeTab, setActiveTab } = useHubUI();
  const attention = useAttentionCount();
  const section = navSection(activeTab);

  return (
    <aside className="sticky top-0 z-40 hidden h-screen w-[232px] shrink-0 flex-col px-3.5 py-5 lg:flex">
      <div className="surface-bar absolute inset-0 -z-10 rounded-none border-l border-white/[0.09]" aria-hidden="true" />
      <button
        type="button"
        onClick={() => setActiveTab('home')}
        className="flex items-center gap-2.5 px-2 pb-6 text-right btn-press"
      >
        <BrandMark />
        <span dir="ltr" className="text-[15px] font-extrabold tracking-tight text-slate-50">
          Railway Hub
        </span>
      </button>

      <nav aria-label="منوی اصلی" className="space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => preloadTab(item.id)}
              onFocus={() => preloadTab(item.id)}
              onClick={() => setActiveTab(item.id)}
              className={`side-nav-item flex w-full items-center gap-2.5 rounded-2xl px-3.5 py-2.5 text-[13.5px] font-semibold ${
                isActive ? 'on' : 'text-slate-200/85 hover:bg-white/[0.07] hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="flex-1 text-right">{item.label}</span>
              {item.id === 'home' && attention > 0 && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold tabular-nums ${
                    isActive ? 'bg-[#16210a]/15 text-[#3d5216]' : 'bg-amber-400/18 text-amber-300'
                  }`}
                >
                  {attention}
                </span>
              )}
              {item.id === 'accounts' && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold tabular-nums ${
                    isActive ? 'bg-[#16210a]/15 text-[#3d5216]' : 'bg-white/[0.1] text-slate-300'
                  }`}
                >
                  {accounts.length}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto rounded-[20px] glass-lite p-4">
        <div className="text-[11px] text-slate-300/75">مجموع اعتبار</div>
        <div className="mt-1 font-mono text-[21px] font-extrabold text-slate-50">
          <CountUp value={totalCreditsRemaining} />
        </div>
        <div className="mt-2.5">
          <CreditBar remaining={totalCreditsRemaining} limit={totalCreditsLimit} />
        </div>
        <div className="mt-2 text-[11px] text-slate-300/70 tabular-nums">
          از ${totalCreditsLimit.toFixed(0)} · {accounts.length} اکانت
        </div>
      </div>
    </aside>
  );
};

interface TopbarProps {
  onOpenAddAccount: () => void;
  onOpenSearch: () => void;
}

/** Sticky glass topbar: account switcher, global search, sync.
 *  Also owns the persistent deploy-status banner (with upload progress). */
export const Topbar: React.FC<TopbarProps> = ({ onOpenAddAccount, onOpenSearch }) => {
  const {
    accounts,
    activeAccount,
    totalCreditsRemaining,
    syncAccountProjects,
    updateAccount,
    isSyncingProjects,
    syncProgress,
    deployJob,
    setDeployJob,
  } = useHubData();
  const { activeAccountId, setActiveAccountId, setActiveTab } = useHubUI();

  const [accountDropdownOpen, setAccountDropdownOpen] = useState(false);
  const [searchAccountQuery, setSearchAccountQuery] = useState('');

  useBackHandler(accountDropdownOpen, () => setAccountDropdownOpen(false));

  const depletedAccountsCount = useMemo(
    () => accounts.filter((a) => a.creditRemaining <= 0).length,
    [accounts]
  );
  const isActiveAccountDepleted = activeAccount ? activeAccount.creditRemaining <= 0 : false;

  const debouncedSearchAccountQuery = useDebouncedValue(searchAccountQuery);
  const filteredDropdownAccounts = useMemo(() => {
    const q = debouncedSearchAccountQuery.trim().toLowerCase();
    const filtered = !q
      ? accounts
      : accounts.filter(
          (a) =>
            a.name.toLowerCase().includes(q) ||
            a.email.toLowerCase().includes(q) ||
            (a.tags || []).some((t) => t.toLowerCase().includes(q))
        );
    // Header switcher order: selected account first, then pinned accounts
    // by remaining credit (desc), then tagged by remaining credit (desc),
    // then untagged by remaining credit (desc).
    // Original index breaks ties so the list doesn't jitter between syncs.
    // Applies within search results; a selected account that doesn't match
    // the search is not forced into the list.
    const credit = (a: (typeof accounts)[number]) =>
      Number.isFinite(a.creditRemaining) ? a.creditRemaining : 0;
    return filtered
      .map((account, index) => ({ account, index }))
      .sort((x, y) => {
        const a = x.account;
        const b = y.account;
        const aSelected = a.id === activeAccountId ? 0 : 1;
        const bSelected = b.id === activeAccountId ? 0 : 1;
        if (aSelected !== bSelected) return aSelected - bSelected;
        const aPinned = a.pinned ? 0 : 1;
        const bPinned = b.pinned ? 0 : 1;
        if (aPinned !== bPinned) return aPinned - bPinned;
        const aTagged = (a.tags?.length ?? 0) > 0 ? 0 : 1;
        const bTagged = (b.tags?.length ?? 0) > 0 ? 0 : 1;
        if (aTagged !== bTagged) return aTagged - bTagged;
        const byCredit = credit(b) - credit(a);
        if (byCredit !== 0) return byCredit;
        return x.index - y.index;
      })
      .map(({ account }) => account);
  }, [accounts, debouncedSearchAccountQuery, activeAccountId]);

  const [dropdownMounted, dropdownExiting] = useDelayedUnmount(accountDropdownOpen, 160);
  const [bannerMounted, bannerExiting] = useDelayedUnmount(Boolean(deployJob), 180);
  const lastDeployJobRef = useRef(deployJob);
  if (deployJob) lastDeployJobRef.current = deployJob;
  const displayedDeployJob = deployJob ?? lastDeployJobRef.current;

  const pickAccount = (id: string) => {
    setActiveAccountId(id);
    setAccountDropdownOpen(false);
  };

  return (
    <div className="sticky top-[max(0.6rem,env(safe-area-inset-top))] z-[1000] px-3 sm:px-5">
      <header className="surface-bar rounded-[24px]">
        <div className="flex items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4">
          {/* Mobile brand (sidebar carries it on desktop) */}
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="flex items-center gap-2 shrink-0 btn-press lg:hidden"
          >
            <BrandMark size={30} />
            <span dir="ltr" className="hidden xs:inline text-[13px] font-extrabold tracking-tight text-slate-50">
              Railway Hub
            </span>
          </button>

          {/* Account switcher */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setAccountDropdownOpen(!accountDropdownOpen);
                setSearchAccountQuery('');
              }}
              className={`flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium btn-press ${
                isActiveAccountDepleted
                  ? 'bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                  : 'bg-white/[0.09] text-slate-100 hover:bg-white/[0.15]'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${isActiveAccountDepleted ? 'bg-rose-500' : 'ring-1 ring-white/25'}`}
                style={
                  isActiveAccountDepleted
                    ? undefined
                    : { backgroundColor: activeAccount ? activeAccount.color : '#8fb347' }
                }
              />
              <span className="max-w-[92px] sm:max-w-[150px] truncate text-[11.5px] sm:text-xs whitespace-nowrap">
                {activeAccount ? activeAccount.name : 'انتخاب اکانت'}
              </span>
              {isActiveAccountDepleted && (
                <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-rose-300 shrink-0">
                  <AlertCircle className="h-2.5 w-2.5 text-rose-400" />
                  صفر
                </span>
              )}
              <ChevronDown
                className={`h-3 w-3 text-slate-400 shrink-0 transition-transform duration-200 ${accountDropdownOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {dropdownMounted && (
              <>
                <div
                  className={`fixed inset-0 z-[1050] bg-black/60 backdrop-blur-[2px] ${dropdownExiting ? 'fade-out-anim' : 'fade-in-anim'}`}
                  onClick={() => setAccountDropdownOpen(false)}
                />
                <div
                  className={`fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] sm:bottom-auto sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2.5 w-auto sm:w-80 max-w-full sm:max-w-[calc(100vw-2rem)] rounded-[26px] glass-modal p-3.5 z-[1060] max-h-[82vh] flex flex-col ${dropdownExiting ? 'dropdown-exit-anim' : 'dropdown-anim'}`}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="mx-auto mb-1 h-[5px] w-[42px] rounded-full bg-white/35 sm:hidden" aria-hidden="true" />
                  <div className="px-1 py-1 text-xs font-semibold text-slate-400 flex items-center justify-between border-b border-white/[0.08] pb-2.5 mb-2">
                    <div className="flex items-center gap-2">
                      <span className="text-slate-100 font-bold">انتخاب اکانت فعال ({accounts.length})</span>
                      {depletedAccountsCount > 0 && (
                        <span className="text-[10px] text-rose-300 font-semibold">
                          · {depletedAccountsCount} اتمام موجودی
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


                  <div className="max-h-[50vh] sm:max-h-56 overflow-y-auto space-y-1 pr-0.5 flex-1">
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
                          <div
                            key={acc.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => pickAccount(acc.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                pickAccount(acc.id);
                              }
                            }}
                            className={`flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-xs transition border ${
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
                              <div
                                className="h-2.5 w-2.5 rounded-full shrink-0 ring-1 ring-white/25"
                                style={{ backgroundColor: acc.color }}
                              />
                              <div className="min-w-0 flex-1 truncate">
                                <div className="flex items-center gap-1.5 truncate">
                                  <span className={`truncate font-semibold ${isDepleted ? 'text-rose-200' : 'text-slate-100'} block`}>
                                    {acc.name}
                                  </span>
                                  {isDepleted && (
                                    <span className="text-[9px] font-bold text-rose-400 shrink-0">· اتمام موجودی</span>
                                  )}
                                  {isLow && (
                                    <span className="text-[9px] font-medium text-amber-300 shrink-0">· کم‌اعتبار</span>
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
                                  className={`text-[10px] font-sans ${acc.creditExpiresInDays <= 3 || isDepleted ? 'text-rose-300' : 'text-slate-400'}`}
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
                            <button
                              type="button"
                              aria-label={acc.pinned ? `برداشتن سنجاق ${acc.name}` : `سنجاق کردن ${acc.name}`}
                              title={acc.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}
                              onClick={(e) => {
                                e.stopPropagation();
                                updateAccount(acc.id, { pinned: !acc.pinned });
                              }}
                              className={`mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition btn-press ${
                                acc.pinned
                                  ? 'bg-lime-400/15 text-lime-300 hover:bg-lime-400/25'
                                  : 'text-slate-500 hover:bg-white/10 hover:text-slate-200'
                              }`}
                            >
                              <Pin className="h-3.5 w-3.5" fill={acc.pinned ? 'currentColor' : 'none'} />
                            </button>
                          </div>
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
                      className="btn-glass-primary flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-xs font-bold"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>افزودن اکانت جدید</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Global search */}
          <button
            type="button"
            onClick={onOpenSearch}
            className="btn-glass flex h-9 w-9 shrink-0 items-center justify-center gap-2 rounded-full text-[12px] text-slate-300/80 sm:w-auto sm:min-w-0 sm:flex-1 sm:justify-start sm:px-3.5 sm:max-w-sm"
            title="جستجوی اکانت، پروژه یا سرویس"
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden truncate sm:inline">جستجوی اکانت، پروژه یا سرویس…</span>
            <kbd dir="ltr" className="mr-auto hidden shrink-0 rounded-md bg-white/[0.1] px-1.5 py-0.5 font-mono text-[10px] text-slate-300 md:inline">
              ⌘K
            </kbd>
          </button>

          <span className="flex-1 lg:hidden" />

          <PWAInstallButton />

          <button
            type="button"
            onClick={() => syncAccountProjects('all')}
            className="btn-glass flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5"
            title="به‌روزرسانی موازی همه اکانت‌ها (اکانت فعال اول)"
          >
            <RefreshCw className={`h-4 w-4 ${isSyncingProjects ? 'animate-spin text-sky-400' : ''}`} />
            {syncProgress && (
              <span dir="ltr" className="text-[10px] font-semibold tabular-nums text-sky-300">
                {syncProgress.done}/{syncProgress.total}
              </span>
            )}
          </button>

        </div>
      </header>

      {/* Persistent deploy-status banner */}
      {bannerMounted && displayedDeployJob && (
        <div className={`mt-2 ${bannerExiting ? 'banner-exit-anim' : 'banner-anim'}`}>
          <div
            className={`flex items-center gap-2 rounded-[20px] px-3.5 py-2 text-xs sm:text-[13px] surface-bar ${
              displayedDeployJob.status === 'success'
                ? 'text-emerald-200'
                : displayedDeployJob.status === 'error'
                  ? 'text-rose-200'
                  : 'text-slate-100'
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
          {displayedDeployJob.status === 'running' && displayedDeployJob.progress && (
            <div className="mt-1.5 rounded-[20px] px-3.5 py-2.5 surface-bar">
              <UploadProgressBar
                compact
                progress={displayedDeployJob.progress}
                onCancel={
                  displayedDeployJob.progress.stage === 'building'
                    ? undefined
                    : () => cancelActiveDeploy()
                }
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
