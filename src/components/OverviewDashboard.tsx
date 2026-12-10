import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Wallet,
  Activity,
  Flame,
  Server,
  Plus,
  ArrowUpRight,
  Terminal,
  RotateCw,
  AlertOctagon,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  Search,
  X,
  Globe,
  Tag,
} from 'lucide-react';
import { useHub } from '../context/HubContext';
import { ServiceIcon } from './ServiceIcon';
import { regionLabel } from '../types';

interface OverviewDashboardProps {
  onOpenAddAccount: () => void;
}

type AccountFilter = 'all' | 'with-services' | 'low-credit' | 'depleted';

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  onOpenAddAccount,
}) => {
  const {
    accounts,
    activeAccountId,
    setActiveAccountId,
    activeAccount,
    totalCreditsRemaining,
    totalCreditsLimit,
    totalCreditsUsed,
    allServices,
    logs,
    setActiveTab,
    restartService,
  } = useHub();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<AccountFilter>('all');
  const scrollRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      const container = scrollRef.current;
      const targetCard = cardRefs.current[activeAccountId];
      if (!container || !targetCard) return;

      const containerRect = container.getBoundingClientRect();
      const cardRect = targetCard.getBoundingClientRect();
      const delta =
        cardRect.left +
        cardRect.width / 2 -
        (containerRect.left + containerRect.width / 2);

      if (Math.abs(delta) > 2) {
        container.scrollBy({ left: delta, behavior: 'smooth' });
      }
    });

    return () => cancelAnimationFrame(rafId);
  }, [activeAccountId, accounts.length]);

  const handleScroll = (direction: 'left' | 'right') => {
    if (scrollRef.current) {
      const scrollAmount = direction === 'left' ? -280 : 280;
      scrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  const filteredAccounts = useMemo(() => {
    return accounts.filter((acc) => {
      const nodeCount = acc.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((s, p) => s + p.services.length, 0);
      if (statusFilter === 'with-services' && nodeCount === 0) return false;
      if (statusFilter === 'depleted' && acc.creditRemaining > 0) return false;
      if (statusFilter === 'low-credit' && (acc.creditRemaining >= 0.5 || acc.creditRemaining <= 0)) return false;

      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      const nameMatch = acc.name.toLowerCase().includes(q);
      const emailMatch = acc.email.toLowerCase().includes(q);
      const tagMatch = (acc.tags || []).some((t) => t.toLowerCase().includes(q));
      const regionMatch = (acc.preferredRegion || '').toLowerCase().includes(q);
      return nameMatch || emailMatch || tagMatch || regionMatch;
    });
  }, [accounts, statusFilter, searchQuery]);

  if (accounts.length === 0) {
    return (
      <div className="space-y-6 pb-20 lg:pb-8 w-full max-w-full">
        <div className="rounded-3xl glass-panel p-6 sm:p-10 text-center relative overflow-hidden">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-white text-black shadow-[0_0_30px_rgba(255,255,255,0.2)] mb-4">
            <Server className="h-8 w-8" />
          </div>
          <h2 className="text-xl sm:text-2xl font-black text-white">
            خوش آمدید به <span dir="ltr" className="inline-block text-white underline decoration-white/30 underline-offset-4">Railway Hub</span>
          </h2>
          <p className="text-xs sm:text-sm text-white/70 max-w-md mx-auto mt-2.5 leading-relaxed">
            هیچ اکانت پیش‌فرضی فعال نیست. برای شروع مدیریت نودها، پایش اعتبار، استریم لاگ‌های زنده و هشدارهای درون‌برنامه‌ای، توکن API اکانت Railway خود را وارد کنید.
          </p>

          <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              onClick={onOpenAddAccount}
              className="w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl bg-white px-6 py-3 text-xs font-bold text-black shadow-[0_0_24px_rgba(255,255,255,0.18)] hover:bg-white/90 transition btn-press"
            >
              <Plus className="h-4 w-4" />
              افزودن اولین اکانت Railway
            </button>
            <a
              href="https://railway.app/account/tokens"
              target="_blank"
              rel="noreferrer"
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 rounded-xl border border-white/25 bg-white/[0.05] px-5 py-3 text-xs font-semibold text-white hover:bg-white/[0.1] hover:border-white/45 transition"
            >
              <span>ساخت توکن در Railway</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>
    );
  }

  const currentRemaining = activeAccount ? activeAccount.creditRemaining : totalCreditsRemaining;
  const currentLimit = activeAccount ? activeAccount.creditLimit : totalCreditsLimit;
  const currentUsed = activeAccount ? activeAccount.creditUsed : totalCreditsUsed;

  const currentBurnRate = activeAccount
    ? activeAccount.hourlyBurnRate
    : accounts.reduce((acc, a) => acc + a.hourlyBurnRate, 0);

  const projectedDaysLeft = currentBurnRate > 0 ? (currentRemaining / (currentBurnRate * 24)).toFixed(0) : '∞';

  const displayedServices = activeAccount
    ? activeAccount.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).flatMap((p) => p.services)
    : allServices;

  const totalNodesCount = accounts.reduce(
    (s, a) => s + a.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((sp, p) => sp + p.services.length, 0),
    0
  );

  return (
    <div className="space-y-5 pb-20 lg:pb-8 w-full max-w-full overflow-hidden">

      {/* Multi-Account Hub Ribbon (Carousel) */}
      <div className="rounded-2xl glass-panel p-3.5 sm:p-5 relative max-w-full overflow-hidden">

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-white/15">
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 text-white border border-white/25">
                <Wallet className="h-3.5 w-3.5" />
              </div>
              <h2 className="text-xs sm:text-sm font-black text-white">اکانت‌های متصل به هاب</h2>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-white/65">
              <span>{accounts.length} اکانت</span>
              <span className="text-white/30">·</span>
              <span className="text-white font-bold">${totalCreditsRemaining.toFixed(2)} کل</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 self-end sm:self-auto">
            {accounts.length > 3 && (
              <div className="relative">
                <Search className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-white/45" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="جستجوی اکانت..."
                  className="w-28 sm:w-40 rounded-xl glass-input py-1 pr-7 pl-2 text-[11px]"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute left-2 top-1/2 -translate-y-1/2 text-white/50 hover:text-white"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            )}

            <button
              onClick={onOpenAddAccount}
              className="flex items-center gap-1 rounded-xl bg-white hover:bg-white/90 px-3 py-1.5 text-[11px] font-bold text-black transition btn-press whitespace-nowrap shrink-0"
              title="افزودن اکانت جدید"
            >
              <Plus className="h-3 w-3" />
              <span className="hidden xs:inline">افزودن</span>
            </button>
          </div>
        </div>

        {/* Status Filter Buttons */}
        {(accounts.length > 3 || accounts.some((a) => a.creditRemaining <= 0)) && (
          <div className="flex items-center gap-1.5 pt-3 overflow-x-auto no-scrollbar">
            {[
              { id: 'all', label: 'همه اکانت‌ها', count: accounts.length },
              { id: 'with-services', label: 'دارای سرویس', count: accounts.filter((a) => a.projects.some(p => !p.isDeletedOnRailway && p.isExternal && p.services.length > 0)).length },
              ...(accounts.some((a) => a.creditRemaining <= 0)
                ? [{ id: 'depleted', label: 'اتمام موجودی', count: accounts.filter((a) => a.creditRemaining <= 0).length }]
                : []),
              { id: 'low-credit', label: 'کم‌اعتبار (<$0.5)', count: accounts.filter((a) => a.creditRemaining > 0 && a.creditRemaining < 0.5).length },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setStatusFilter(f.id as AccountFilter)}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-medium transition shrink-0 whitespace-nowrap border ${
                  statusFilter === f.id
                    ? f.id === 'depleted'
                      ? 'bg-rose-500/20 border-rose-400/50 text-rose-200 font-semibold'
                      : 'bg-white text-black border-white font-bold'
                    : 'bg-white/[0.04] border-white/15 text-white/65 hover:text-white hover:border-white/30'
                }`}
              >
                <span>{f.label}</span>
                <span className="font-mono text-[9px] tabular-nums opacity-75">({f.count})</span>
              </button>
            ))}
          </div>
        )}

        {/* Carousel Slider */}
        <div className="relative pt-3 group">
          {filteredAccounts.length > 3 && (
            <>
              <button
                onClick={() => handleScroll('right')}
                className="absolute right-0 top-1/2 -translate-y-1/2 z-10 hidden sm:flex h-8 w-8 items-center justify-center rounded-full bg-black/85 border border-white/30 text-white hover:bg-white hover:text-black shadow-xl backdrop-blur-md opacity-0 group-hover:opacity-100 transition-all"
                title="اسکرول به راست"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                onClick={() => handleScroll('left')}
                className="absolute left-0 top-1/2 -translate-y-1/2 z-10 hidden sm:flex h-8 w-8 items-center justify-center rounded-full bg-black/85 border border-white/30 text-white hover:bg-white hover:text-black shadow-xl backdrop-blur-md opacity-0 group-hover:opacity-100 transition-all"
                title="اسکرول به چپ"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            </>
          )}

          <div
            ref={scrollRef}
            className="flex items-stretch gap-2.5 overflow-x-auto pb-1 pt-0.5 no-scrollbar scroll-smooth"
          >
            {/* All Accounts Card */}
            <div
              ref={(el) => {
                cardRefs.current['all'] = el;
              }}
              onClick={() => setActiveAccountId('all')}
              className={`cursor-pointer rounded-2xl p-3.5 transition-all duration-200 border min-w-[190px] sm:min-w-[215px] max-w-[230px] shrink-0 flex flex-col justify-between select-none card-hover btn-press backdrop-blur-xl ${
                activeAccountId === 'all'
                  ? 'bg-white/[0.12] border-white/60 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.28),0_12px_32px_rgba(255,255,255,0.08)]'
                  : 'bg-black/45 border-white/15 hover:border-white/35 hover:bg-white/[0.06]'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-1 mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-black shadow-sm">
                      <Sparkles className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0">
                      <span className="text-xs font-black text-white truncate block">کل اکانت‌ها</span>
                      <span className="text-[10px] text-white/60 font-medium">نمای جامع هاب</span>
                    </div>
                  </div>
                  {activeAccountId === 'all' && (
                    <span className="text-[10px] font-bold text-white shrink-0">
                      فعال
                    </span>
                  )}
                </div>

                <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
                  <span className="text-base sm:text-lg font-black text-white">
                    ${totalCreditsRemaining.toFixed(2)}
                  </span>
                  <span className="text-[10px] text-white/55">
                    {totalNodesCount} نود
                  </span>
                </div>

                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10 border border-white/10">
                  <div
                    className="h-full bg-white transition-all duration-500"
                    style={{
                      width: `${Math.min(100, (totalCreditsRemaining / (totalCreditsLimit || 1)) * 100)}%`,
                    }}
                  />
                </div>
              </div>

              <div className="mt-2.5 pt-2 border-t border-white/12 flex items-center justify-between text-[10px] text-white/60">
                <span>{accounts.length} اکانت متصل</span>
                <span className="text-white font-semibold">مجموع</span>
              </div>
            </div>

            {/* Individual Account Cards */}
            {filteredAccounts.map((acc) => {
              const isDepleted = acc.creditRemaining <= 0;
              const isLow = !isDepleted && acc.creditRemaining < 0.5;
              const isSelected = activeAccountId === acc.id;
              const percent = Math.max(0, Math.min(100, (acc.creditRemaining / (acc.creditLimit || 1)) * 100));
              const nodeCount = acc.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((s, p) => s + p.services.length, 0);

              return (
                <div
                  key={acc.id}
                  ref={(el) => {
                    cardRefs.current[acc.id] = el;
                  }}
                  onClick={() => setActiveAccountId(acc.id)}
                  className={`cursor-pointer rounded-2xl p-3.5 transition-all duration-200 border min-w-[200px] sm:min-w-[230px] max-w-[250px] shrink-0 flex flex-col justify-between select-none card-hover btn-press backdrop-blur-xl ${
                    isSelected
                      ? isDepleted
                        ? 'bg-rose-950/35 border-rose-400/70 shadow-[0_12px_32px_rgba(244,63,94,0.12)]'
                        : 'bg-white/[0.12] border-white/60 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.28),0_12px_32px_rgba(255,255,255,0.08)]'
                      : isDepleted
                        ? 'bg-rose-950/15 border-rose-500/35 hover:border-rose-400/60 hover:bg-rose-950/25'
                        : 'bg-black/45 border-white/15 hover:border-white/35 hover:bg-white/[0.06]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="relative shrink-0">
                          <div
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-white font-black text-xs border border-white/25"
                            style={{ backgroundColor: acc.color }}
                          >
                            {acc.name.charAt(0).toUpperCase()}
                          </div>
                          {isDepleted && (
                            <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75"></span>
                              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500"></span>
                            </span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <span className={`text-xs font-bold truncate block transition ${isDepleted ? 'text-rose-200' : 'text-white'}`}>
                            {acc.name}
                          </span>
                          <span className="text-[10px] text-white/50 font-mono truncate block">
                            {acc.email}
                          </span>
                        </div>
                      </div>

                      {isSelected ? (
                        <span className="text-[10px] font-bold text-white shrink-0">
                          انتخاب
                        </span>
                      ) : isDepleted ? (
                        <span className="text-[10px] font-bold text-rose-300 shrink-0 flex items-center gap-1">
                          <AlertCircle className="h-2.5 w-2.5 text-rose-400" />
                          <span>صفر</span>
                        </span>
                      ) : (
                        <span className="text-[10px] text-white/50 font-mono shrink-0">
                          {acc.plan}
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
                      <div>
                        <span className={`text-base sm:text-lg font-black ${isDepleted ? 'text-rose-400' : isLow ? 'text-amber-300' : 'text-white'}`}>
                          ${acc.creditRemaining.toFixed(2)}
                        </span>
                        <span className="text-[9px] text-white/45 mr-1">/ ${acc.creditLimit}</span>
                      </div>
                      <span className="text-[10px] text-white/55">
                        {nodeCount} نود
                      </span>
                    </div>

                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10 border border-white/10">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          isDepleted
                            ? 'bg-rose-500'
                            : isLow
                            ? 'bg-amber-400'
                            : 'bg-white'
                        }`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>

                    {acc.tags && acc.tags.length > 0 && (
                      <div className="mt-2 flex items-center gap-1.5 text-[10px] text-white/60 truncate">
                        <Tag className="h-2.5 w-2.5 text-white/45 shrink-0" />
                        <span className="truncate">{acc.tags.join(' · ')}</span>
                      </div>
                    )}
                  </div>

                  <div className="mt-2.5 pt-2 border-t border-white/12 flex items-center justify-between text-[10px] text-white/55">
                    <span className="flex items-center gap-1">
                      <Globe className="h-3 w-3 text-white/60" />
                      <span>{regionLabel(acc.preferredRegion)}</span>
                    </span>
                    {typeof acc.creditExpiresInDays === 'number' && (
                      <span className={`font-mono tabular-nums ${acc.creditExpiresInDays <= 3 ? 'text-rose-400 font-bold' : 'text-white/75'}`}>
                        {acc.creditExpiresInDays} روز
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Top Metrics Cards Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 max-w-full overflow-hidden">

        {/* Metric 1: Credit Balance */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-3.5 sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-white/65">
              {activeAccountId === 'all' ? 'مجموع اعتبار کل هاب' : 'اعتبار باقی‌مانده'}
            </span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-xl bg-white/10 border border-white/20 text-white shrink-0">
              <Wallet className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl sm:text-2xl font-black text-white font-mono tabular-nums truncate">
              ${currentRemaining.toFixed(2)}
            </div>
            <div className="mt-1 flex items-center justify-between text-[10px] sm:text-xs text-white/55 font-mono tabular-nums">
              <span className="truncate font-sans">مصرف: ${currentUsed.toFixed(2)}</span>
              <span className="text-white font-semibold shrink-0">
                {((currentRemaining / (currentLimit || 1)) * 100).toFixed(0)}%
              </span>
            </div>
          </div>
        </div>

        {/* Metric 2: Active Nodes */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-3.5 sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-white/65">
              {activeAccountId === 'all' ? 'کل نودها در تمام اکانت‌ها' : 'نودها و سرویس‌ها'}
            </span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-xl bg-white/10 border border-white/20 text-white shrink-0">
              <Server className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl sm:text-2xl font-black text-white font-mono tabular-nums">
              {displayedServices.filter((s) => s.status === 'healthy').length}
              <span className="text-xs font-normal text-white/45 mr-1">
                / {displayedServices.length}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[10px] sm:text-xs flex-wrap">
              <span className="text-emerald-400">
                {displayedServices.filter((s) => s.status === 'healthy').length} آنلاین
              </span>
              {displayedServices.filter((s) => s.status === 'crashed').length > 0 && (
                <>
                  <span className="text-white/30">·</span>
                  <span className="text-rose-400">
                    {displayedServices.filter((s) => s.status === 'crashed').length} خطا
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Metric 3: Hourly Burn Rate */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-3.5 sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-white/65">
              {activeAccountId === 'all' ? 'نرخ کل مصرف ساعتی' : 'نرخ مصرف ساعتی'}
            </span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-xl bg-white/10 border border-white/20 text-white shrink-0">
              <Flame className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl sm:text-2xl font-black text-white font-mono tabular-nums truncate">
              ${currentBurnRate.toFixed(3)}
            </div>
            <div className="mt-1 text-[10px] sm:text-xs text-white/55 truncate">
              دوام: <span className="font-semibold text-white font-mono tabular-nums">~{projectedDaysLeft} روز</span>
            </div>
          </div>
        </div>

        {/* Metric 4: Scope / Accounts Breakdown */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-3.5 sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-white/65">
              {activeAccountId === 'all' ? 'وضعیت اکانت‌های هاب' : 'اطلاعات اکانت فعال'}
            </span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-xl bg-white/10 border border-white/20 text-white shrink-0">
              <Globe className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </div>
          <div className="mt-2.5">
            {activeAccountId === 'all' ? (
              <>
                <div className="text-xl sm:text-2xl font-black text-white font-mono tabular-nums flex items-baseline gap-1.5">
                  <span>{accounts.length}</span>
                  <span className="text-xs font-normal text-white/75 font-sans">اکانت متصل و همگام</span>
                </div>
                <div className="mt-1 text-[10px] sm:text-xs text-white/55">
                  نمای یکپارچه و جامع کل هاب
                </div>
              </>
            ) : (
              <>
                <div className="text-base sm:text-lg font-black text-white truncate">
                  {activeAccount?.name}
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] sm:text-xs text-white/55">
                  <span>پلن: {activeAccount?.plan}</span>
                  <span className="text-white/85 font-mono">{regionLabel(activeAccount?.preferredRegion)}</span>
                </div>
              </>
            )}
          </div>
        </div>

      </div>

      {/* Active Nodes Grid */}
      <div className="max-w-full overflow-hidden">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-white shrink-0" />
            <h2 className="text-xs sm:text-sm font-bold text-white">
              {activeAccountId === 'all'
                ? `وضعیت تمام نودها (${displayedServices.length} سرویس در ${accounts.length} اکانت)`
                : `نودها و سرویس‌های اکانت ${activeAccount?.name || ''}`}
            </h2>
          </div>
          <button
            onClick={() => setActiveTab('nodes')}
            className="flex items-center gap-0.5 text-[11px] text-white/70 hover:text-white transition"
          >
            مدیریت نودها
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
        </div>

        {displayedServices.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/20 bg-white/[0.02] p-6 text-center text-xs text-white/55">
            هیچ سرویس فعالی در این بخش یافت نشد.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {displayedServices.map((srv) => {
              const isHealthy = srv.status === 'healthy';
              const isStopped = srv.status === 'stopped';
              const isCrashed = srv.status === 'crashed';
              const isDeploying = srv.status === 'deploying';
              const serviceOwnerAccount = accounts.find((a) => a.id === srv.accountId);

              return (
                <div
                  key={srv.id}
                  className="rounded-2xl glass-panel glass-panel-hover p-4 max-w-full overflow-hidden"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-base border border-white/20">
                        <ServiceIcon icon={srv.icon} alt={srv.name} imgClassName="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1">
                          <span className="font-bold text-white text-xs sm:text-sm truncate">{srv.name}</span>
                          {srv.domains.length > 0 && (
                            <span className="text-[9px] text-white/45 font-mono shrink-0">
                              :{srv.port}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-white/55 truncate font-mono">
                          {srv.imageOrRepo}
                        </p>
                        {activeAccountId === 'all' && serviceOwnerAccount && (
                          <div className="flex items-center gap-1.5 text-[10px] text-white/55 mt-0.5">
                            <div
                              className="h-1.5 w-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: serviceOwnerAccount.color }}
                            />
                            <span className="truncate">{serviceOwnerAccount.name}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Status Text */}
                    <div className="shrink-0 text-[10px] font-semibold">
                      {isHealthy && (
                        <span className="text-emerald-400">آنلاین</span>
                      )}
                      {isDeploying && (
                        <span className="flex items-center gap-1 text-white">
                          <RotateCw className="h-3 w-3 animate-spin" />
                          دپلوی
                        </span>
                      )}
                      {isStopped && (
                        <span className="text-white/45">متوقف</span>
                      )}
                      {isCrashed && (
                        <span className="flex items-center gap-1 text-rose-400">
                          <AlertOctagon className="h-3 w-3" />
                          خطا
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Metrics Gauges */}
                  <div className="mt-3 grid grid-cols-2 gap-3 pt-3 border-t border-white/12">
                    <div>
                      <div className="flex items-center justify-between text-[10px] text-white/60">
                        <span>پردازنده</span>
                        <span className="font-mono text-white tabular-nums">{srv.cpuUsage}%</span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            srv.cpuUsage > 80 ? 'bg-rose-500' : 'bg-white'
                          }`}
                          style={{ width: `${Math.min(100, srv.cpuUsage)}%` }}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-[10px] text-white/60">
                        <span>حافظه</span>
                        <span className="font-mono text-white tabular-nums">{srv.memoryUsage}MB</span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-white/75 transition-all"
                          style={{ width: `${Math.min(100, (srv.memoryUsage / srv.memoryLimit) * 100)}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Actions row */}
                  <div className="mt-3 flex items-center justify-between pt-2.5 border-t border-white/12 text-xs">
                    <span className="text-[10px] text-white/50 truncate font-mono tabular-nums">آپتایم: {srv.uptime}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => restartService(srv.id)}
                        className="rounded-lg p-1.5 text-white/65 hover:text-white hover:bg-white/10 transition"
                        title="ری‌استارت"
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => setActiveTab('nodes')}
                        className="flex items-center gap-1 rounded-lg border border-white/20 bg-white/[0.05] px-2.5 py-1 text-[10px] text-white hover:bg-white/15 transition font-medium"
                      >
                        <Terminal className="h-3 w-3" />
                        لاگ نود
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Logs Preview */}
      <div className="rounded-2xl glass-panel p-4 max-w-full overflow-hidden">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-white shrink-0" />
            <h3 className="text-xs sm:text-sm font-bold text-white">لاگ‌های زنده نودها</h3>
            <span className="flex h-2 w-2 rounded-full bg-emerald-400 animate-ping" />
          </div>
          <button
            onClick={() => setActiveTab('nodes')}
            className="text-[11px] text-white/70 hover:text-white font-medium transition"
          >
            مدیریت در نودها
          </button>
        </div>

        <div className="rounded-xl glass-well p-3 font-mono text-[10px] sm:text-[11px] space-y-1.5 max-h-48 overflow-y-auto max-w-full">
          {logs.slice(-5).map((log) => (
            <div key={log.id} className="flex items-start gap-2 leading-relaxed break-all">
              <span className="text-white/45 shrink-0 select-none tabular-nums">[{log.timestamp}]</span>
              <span
                className={`font-semibold shrink-0 ${
                  log.level === 'error'
                    ? 'text-rose-400'
                    : log.level === 'warn'
                    ? 'text-amber-300'
                    : 'text-white'
                }`}
              >
                [{log.serviceName}]
              </span>
              <span className="text-white/75 break-all">{log.message}</span>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
};
