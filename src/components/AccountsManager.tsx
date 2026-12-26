import React, { useCallback, useMemo, useState } from 'react';
import { ArrowUpDown, Plus, RefreshCw, Search, Wallet, X } from 'lucide-react';
import { useHubData, useHubUI } from '../context/HubContext';
import { SlidingPill } from './SlidingPill';
import { AccountCard } from './AccountCard';
import { accountServices } from './glass';
import { useDebouncedValue } from '../hooks/useDebouncedValue';

type StatusFilter = 'all' | 'low-credit' | 'with-services';
type SortBy = 'lowest-credit' | 'highest-credit' | 'name' | 'services-count' | 'expiring-soon';

/** اکانت‌ها: minimal glass cards in a grid; tapping a card opens the account
 *  detail where every account action and its services live. Add-account,
 *  search, status filter and sorting are kept from the previous view. */
export const AccountsManager: React.FC<{ onOpenAddAccount: () => void }> = ({
  onOpenAddAccount,
}) => {
  const { accounts, refreshAccountBalances, isSyncingProjects } = useHubData();
  const { activeAccountId, setActiveAccountId, setActiveTab } = useHubUI();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortBy>('lowest-credit');

  const openAccount = useCallback(
    (accId: string) => {
      setActiveAccountId(accId);
      setActiveTab('account');
    },
    [setActiveAccountId, setActiveTab]
  );

  const serviceCountByAccount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const acc of accounts) counts.set(acc.id, accountServices(acc).length);
    return counts;
  }, [accounts]);

  const debouncedSearchQuery = useDebouncedValue(searchQuery);

  const processedAccounts = useMemo(() => {
    return accounts
      .filter((acc) => {
        if (statusFilter === 'low-credit' && acc.creditRemaining >= 0.5) return false;
        if (statusFilter === 'with-services' && (serviceCountByAccount.get(acc.id) || 0) === 0)
          return false;
        const q = debouncedSearchQuery.trim().toLowerCase();
        if (!q) return true;
        return (
          acc.name.toLowerCase().includes(q) ||
          acc.email.toLowerCase().includes(q) ||
          acc.plan.toLowerCase().includes(q) ||
          (acc.tags || []).some((t) => t.toLowerCase().includes(q)) ||
          (acc.preferredRegion || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        // The active account always comes first, then pinned accounts;
        // the chosen sort applies within each group.
        const aActive = a.id === activeAccountId ? 0 : 1;
        const bActive = b.id === activeAccountId ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        const aPinned = a.pinned ? 0 : 1;
        const bPinned = b.pinned ? 0 : 1;
        if (aPinned !== bPinned) return aPinned - bPinned;
        if (sortBy === 'lowest-credit') return a.creditRemaining - b.creditRemaining;
        if (sortBy === 'highest-credit') return b.creditRemaining - a.creditRemaining;
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'services-count')
          return (serviceCountByAccount.get(b.id) || 0) - (serviceCountByAccount.get(a.id) || 0);
        if (sortBy === 'expiring-soon') {
          const aDays = typeof a.creditExpiresInDays === 'number' ? a.creditExpiresInDays : 999;
          const bDays = typeof b.creditExpiresInDays === 'number' ? b.creditExpiresInDays : 999;
          return aDays - bDays;
        }
        return 0;
      });
  }, [accounts, activeAccountId, serviceCountByAccount, statusFilter, debouncedSearchQuery, sortBy]);

  return (
    <div className="stagger-in space-y-4 pb-32 lg:pb-10">
      <div className="flex flex-wrap items-center gap-2 px-1">
        <h1 className="text-[21px] font-extrabold text-slate-50">اکانت‌ها</h1>
        <span className="text-[12px] text-slate-300/70 tabular-nums">{accounts.length} اکانت</span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => refreshAccountBalances()}
          className="btn-glass flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
          title="به‌روزرسانی و همگام‌سازی مانده حساب‌ها"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isSyncingProjects ? 'animate-spin text-sky-400' : ''}`} />
          بروزرسانی
        </button>
        <button
          type="button"
          onClick={onOpenAddAccount}
          className="btn-glass-primary flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold"
        >
          <Plus className="h-4 w-4" />
          افزودن اکانت
        </button>
      </div>

      {/* Search / filter / sort */}
      {accounts.length > 0 && (
        <div className="glass-lite flex flex-col gap-2.5 rounded-[20px] p-2.5 md:flex-row md:items-center md:justify-between">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="relative min-w-0 flex-1 md:max-w-xs">
              <Search className="absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="جستجو در اکانت‌ها، ایمیل، تگ..."
                className="w-full rounded-full glass-input py-2 pr-8 pl-3 text-xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <SlidingPill
              activeKey={statusFilter}
              pillClassName="rounded-full bg-gradient-to-br from-[#d2f0a5]/95 to-[#96c855]/95"
              className="hidden items-center gap-1 overflow-x-auto sm:flex"
            >
              {[
                { id: 'all', label: 'همه' },
                { id: 'low-credit', label: 'کم‌اعتبار (<$0.5)' },
                { id: 'with-services', label: 'دارای سرویس' },
              ].map((f) => {
                const isActive = statusFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    data-pill-key={f.id}
                    onClick={() => setStatusFilter(f.id as StatusFilter)}
                    className={`relative whitespace-nowrap rounded-full px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
                      isActive ? 'font-bold text-[#16210a]' : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="relative z-10">{f.label}</span>
                  </button>
                );
              })}
            </SlidingPill>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1.5">
              <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
                className="cursor-pointer rounded-full glass-input px-3 py-1.5 text-[11.5px]"
                aria-label="مرتب‌سازی اکانت‌ها"
              >
                <option value="lowest-credit">کمترین اعتبار</option>
                <option value="highest-credit">بیشترین اعتبار</option>
                <option value="name">نام (الفبا)</option>
                <option value="services-count">بیشترین سرویس</option>
                <option value="expiring-soon">نزدیک به انقضا</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {accounts.length === 0 && (
        <div className="glass-lite flex flex-col items-center justify-center rounded-[24px] p-8 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-400">
            <Wallet className="h-6 w-6" />
          </div>
          <h3 className="mb-1 text-sm font-bold text-slate-50">هیچ اکانتی متصل نشده است</h3>
          <p className="mb-4 max-w-md text-xs leading-relaxed text-slate-300/75">
            برای آغاز مانیتورینگ سرویس‌ها و استخراج خودکار سقف اعتبار و میزان مصرف، توکن API اکانت
            ریلوی خود را اضافه کنید.
          </p>
          <button
            type="button"
            onClick={onOpenAddAccount}
            className="btn-glass-primary flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-bold"
          >
            <Plus className="h-4 w-4" />
            افزودن اولین اکانت Railway
          </button>
        </div>
      )}

      {searchQuery && processedAccounts.length === 0 && accounts.length > 0 && (
        <div className="glass-lite rounded-[24px] p-8 text-center text-xs text-slate-300/80">
          هیچ اکانتی منطبق با عبارت «{searchQuery}» پیدا نشد.
        </div>
      )}

      {processedAccounts.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {processedAccounts.map((acc, idx) => (
            <AccountCard
              key={acc.id}
              acc={acc}
              idx={idx}
              serviceCount={serviceCountByAccount.get(acc.id) || 0}
              onOpen={openAccount}
            />
          ))}
        </div>
      )}
    </div>
  );
};
