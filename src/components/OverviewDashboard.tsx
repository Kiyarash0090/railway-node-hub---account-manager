import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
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
import { useHubData, useHubUI, useHubLogs } from '../context/HubContext';
import { ServiceIcon } from './ServiceIcon';
import { SlidingPill } from './SlidingPill';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { regionLabel, RailwayAccount, RailwayService } from '../types';

interface OverviewDashboardProps {
  onOpenAddAccount: () => void;
}

type AccountFilter = 'all' | 'with-services' | 'low-credit' | 'depleted';


/** Recent-logs preview: the only Overview part subscribed to the log buffer,
 *  so the 4s log ticker re-renders this leaf instead of the whole dashboard. */
const RecentLogsPreview: React.FC<{ onOpenNodes: () => void }> = ({ onOpenNodes }) => {
  const { logs } = useHubLogs();
  return (
    <section className="rounded-2xl glass-panel p-4 sm:p-5 max-w-full overflow-hidden">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-sky-400 shrink-0" />
          <h3 className="text-xs sm:text-sm font-bold text-slate-100">لاگ‌های اخیر نودها</h3>
          <span className="text-[11px] font-mono tabular-nums text-slate-500">
            · {logs.length} خط
          </span>
        </div>
        <button
          onClick={onOpenNodes}
          className="text-[11px] text-slate-400 hover:text-sky-400 font-medium transition-colors"
        >
          مدیریت در نودها
        </button>
      </div>

      <div className="rounded-xl glass-well p-3 font-mono text-[10px] sm:text-[11px] space-y-1.5 max-h-48 overflow-y-auto max-w-full">
        {logs.slice(-5).map((log) => (
          <div key={log.id} className="flex items-start gap-2 leading-relaxed break-all">
            <span className="text-slate-500 shrink-0 select-none tabular-nums">[{log.timestamp}]</span>
            <span
              className={`font-semibold shrink-0 ${
                log.level === 'error'
                  ? 'text-rose-400'
                  : log.level === 'warn'
                  ? 'text-amber-300'
                  : 'text-sky-400'
              }`}
            >
              [{log.serviceName}]
            </span>
            <span className="text-slate-300 break-all">{log.message}</span>
          </div>
        ))}
      </div>
    </section>
  );
};

interface OverviewAccountCardProps {
  acc: RailwayAccount;
  isSelected: boolean;
  nodeCount: number;
  onSelect: (id: string) => void;
  registerRef: (id: string, el: HTMLDivElement | null) => void;
}

/** Memoized: a per-account sync replaces only that account's object, so the
 *  other cards skip re-rendering. */
const OverviewAccountCard = React.memo<OverviewAccountCardProps>(
  ({ acc, isSelected, nodeCount, onSelect, registerRef }) => {
    const isDepleted = acc.creditRemaining <= 0;
    const isLow = !isDepleted && acc.creditRemaining < 0.5;
    const percent = Math.max(0, Math.min(100, (acc.creditRemaining / (acc.creditLimit || 1)) * 100));
    return (
      <div
        ref={(el) => registerRef(acc.id, el)}
        onClick={() => onSelect(acc.id)}
        className={`cursor-pointer rounded-2xl p-3.5 transition-all duration-150 border min-w-[205px] sm:min-w-[235px] max-w-[255px] shrink-0 flex flex-col justify-between select-none card-hover btn-press ${
          isSelected
            ? isDepleted
              ? 'bg-rose-500/10 border-rose-400/55 shadow-[0_6px_24px_rgba(244,63,94,0.1)]'
              : 'bg-sky-500/[0.09] border-sky-400/50 shadow-[0_6px_24px_rgba(56,189,248,0.08)]'
            : isDepleted
              ? 'bg-rose-500/[0.04] border-rose-500/25 hover:border-rose-400/45 hover:bg-rose-500/[0.08]'
              : 'glass-well hover:border-white/20 hover:bg-white/[0.04]'
        }`}
      >
        <div>
          <div className="flex items-center justify-between gap-1 mb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white font-bold text-xs border border-white/15"
                style={{ backgroundColor: acc.color }}
              >
                {acc.name.charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0">
                <span className={`text-xs font-bold truncate block ${isDepleted ? 'text-rose-200' : 'text-slate-100'}`}>
                  {acc.name}
                </span>
                <span className="text-[10px] text-slate-400 font-mono truncate block">
                  {acc.email}
                </span>
              </div>
            </div>

            {isSelected ? (
              <span className="text-[10px] font-bold text-sky-400 shrink-0">فعال</span>
            ) : isDepleted ? (
              <span className="text-[10px] font-bold text-rose-400 shrink-0 flex items-center gap-1">
                <AlertCircle className="h-2.5 w-2.5" />
                <span>صفر</span>
              </span>
            ) : (
              <span className="text-[10px] text-slate-400 font-mono shrink-0">{acc.plan}</span>
            )}
          </div>

          <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
            <div>
              <span
                className={`text-base sm:text-lg font-extrabold ${
                  isDepleted ? 'text-rose-400' : isLow ? 'text-amber-300' : 'text-slate-100'
                }`}
              >
                ${acc.creditRemaining.toFixed(2)}
              </span>
              <span className="text-[9px] text-slate-500 mr-1">/ ${acc.creditLimit}</span>
            </div>
            <span className="text-[10px] text-slate-400">{nodeCount} نود</span>
          </div>

          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                isDepleted ? 'bg-rose-500' : isLow ? 'bg-amber-400' : 'bg-sky-400'
              }`}
              style={{ width: `${percent}%` }}
            />
          </div>

          {acc.tags && acc.tags.length > 0 && (
            <div className="mt-2 flex items-center gap-1.5 text-[10px] text-slate-400 truncate">
              <Tag className="h-2.5 w-2.5 text-slate-500 shrink-0" />
              <span className="truncate">{acc.tags.join(' · ')}</span>
            </div>
          )}
        </div>

        <div className="mt-3 pt-2 border-t border-white/[0.06] flex items-center justify-between text-[10px] text-slate-400">
          <span className="flex items-center gap-1">
            <Globe className="h-3 w-3 text-slate-500" />
            <span>{regionLabel(acc.preferredRegion)}</span>
          </span>
          {typeof acc.creditExpiresInDays === 'number' && (
            <span className={`font-mono tabular-nums ${acc.creditExpiresInDays <= 3 ? 'text-rose-400 font-bold' : 'text-slate-300'}`}>
              {acc.creditExpiresInDays} روز
            </span>
          )}
        </div>
      </div>
    );
  }
);

interface OverviewServiceCardProps {
  srv: RailwayService;
  idx: number;
  showOwner: boolean;
  ownerName?: string;
  ownerColor?: string;
  onRestart: (id: string) => void;
  onOpenNodes: () => void;
}

const OverviewServiceCard = React.memo<OverviewServiceCardProps>(
  ({ srv, idx, showOwner, ownerName, ownerColor, onRestart, onOpenNodes }) => {
    const isHealthy = srv.status === 'healthy';
    const isStopped = srv.status === 'stopped';
    const isCrashed = srv.status === 'crashed';
    const isDeploying = srv.status === 'deploying';
    return (
      <div
        style={{ animationDelay: `${Math.min(idx * 25, 175)}ms` }}
        className="rounded-2xl glass-panel glass-panel-hover p-4 max-w-full overflow-hidden item-enter"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] border border-white/[0.09] text-base">
              <ServiceIcon icon={srv.icon} alt={srv.name} imgClassName="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                <span className="font-bold text-slate-100 text-xs sm:text-sm truncate">{srv.name}</span>
                {srv.domains.length > 0 && (
                  <span className="text-[10px] text-slate-500 font-mono shrink-0">:{srv.port}</span>
                )}
              </div>
              <p className="text-[10px] text-slate-400 truncate font-mono">{srv.imageOrRepo}</p>
              {showOwner && ownerName && (
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
                  <div
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: ownerColor }}
                  />
                  <span className="truncate">{ownerName}</span>
                </div>
              )}
            </div>
          </div>

          {/* Semantic Status Label */}
          <div className="shrink-0 text-[11px] font-semibold">
            {isHealthy && <span className="text-emerald-400">آنلاین</span>}
            {isDeploying && (
              <span className="flex items-center gap-1 text-sky-400">
                <RotateCw className="h-3 w-3 animate-spin" />
                دپلوی
              </span>
            )}
            {isStopped && <span className="text-slate-500">متوقف</span>}
            {isCrashed && (
              <span className="flex items-center gap-1 text-rose-400">
                <AlertOctagon className="h-3 w-3" />
                خطا
              </span>
            )}
          </div>
        </div>

        {/* Metrics Gauges */}
        <div className="mt-3.5 grid grid-cols-2 gap-3 pt-3 border-t border-white/[0.07]">
          <div>
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>پردازنده</span>
              <span className="font-mono text-slate-200 tabular-nums">{srv.cpuUsage}%</span>
            </div>
            <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  srv.cpuUsage > 80 ? 'bg-rose-500' : 'bg-sky-400'
                }`}
                style={{ width: `${Math.min(100, srv.cpuUsage)}%` }}
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>حافظه</span>
              <span className="font-mono text-slate-200 tabular-nums">{srv.memoryUsage}MB</span>
            </div>
            <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden">
              <div
                className="h-full rounded-full bg-slate-300 transition-all duration-300"
                style={{ width: `${Math.min(100, (srv.memoryUsage / srv.memoryLimit) * 100)}%` }}
              />
            </div>
          </div>
        </div>

        {/* Actions row */}
        <div className="mt-3 flex items-center justify-between pt-2.5 border-t border-white/[0.07] text-xs">
          <span className="text-[10px] text-slate-500 truncate font-mono tabular-nums">
            آپتایم: {srv.uptime}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => onRestart(srv.id)}
              className="rounded-lg p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
              title="ری‌استارت"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onOpenNodes}
              className="flex items-center gap-1 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 text-[10px] text-slate-200 hover:bg-white/[0.1] transition font-medium"
            >
              <Terminal className="h-3 w-3 text-sky-400" />
              لاگ نود
            </button>
          </div>
        </div>
      </div>
    );
  }
);

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  onOpenAddAccount,
}) => {
  const {
    accounts,
    activeAccount,
    totalCreditsRemaining,
    totalCreditsLimit,
    totalCreditsUsed,
    allServices,
    restartService,
  } = useHubData();
  const { activeAccountId, setActiveAccountId, setActiveTab } = useHubUI();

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

  const debouncedSearchQuery = useDebouncedValue(searchQuery);

  /** Service count per account, scanned once per accounts change and shared
   *  by the filter, the filter-tab counts, the totals and the cards (these
   *  used to each re-scan every project on every render). */
  const accountNodeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const acc of accounts) {
      let n = 0;
      for (const p of acc.projects) {
        if (!p.isDeletedOnRailway && p.isExternal) n += p.services.length;
      }
      counts.set(acc.id, n);
    }
    return counts;
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    return accounts.filter((acc) => {
      const nodeCount = accountNodeCounts.get(acc.id) || 0;
      if (statusFilter === 'with-services' && nodeCount === 0) return false;
      if (statusFilter === 'depleted' && acc.creditRemaining > 0) return false;
      if (statusFilter === 'low-credit' && (acc.creditRemaining >= 0.5 || acc.creditRemaining <= 0)) return false;

      const q = debouncedSearchQuery.trim().toLowerCase();
      if (!q) return true;
      const nameMatch = acc.name.toLowerCase().includes(q);
      const emailMatch = acc.email.toLowerCase().includes(q);
      const tagMatch = (acc.tags || []).some((t) => t.toLowerCase().includes(q));
      const regionMatch = (acc.preferredRegion || '').toLowerCase().includes(q);
      return nameMatch || emailMatch || tagMatch || regionMatch;
    });
  }, [accounts, accountNodeCounts, statusFilter, debouncedSearchQuery]);

  const currentRemaining = activeAccount ? activeAccount.creditRemaining : totalCreditsRemaining;
  const currentLimit = activeAccount ? activeAccount.creditLimit : totalCreditsLimit;
  const currentUsed = activeAccount ? activeAccount.creditUsed : totalCreditsUsed;

  const currentBurnRate = useMemo(
    () =>
      activeAccount
        ? activeAccount.hourlyBurnRate
        : accounts.reduce((acc, a) => acc + a.hourlyBurnRate, 0),
    [activeAccount, accounts]
  );

  const projectedDaysLeft = currentBurnRate > 0 ? (currentRemaining / (currentBurnRate * 24)).toFixed(0) : '∞';

  const displayedServices = useMemo(
    () =>
      activeAccount
        ? activeAccount.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).flatMap((p) => p.services)
        : allServices,
    [activeAccount, allServices]
  );

  const totalNodesCount = useMemo(() => {
    let n = 0;
    accountNodeCounts.forEach((c) => {
      n += c;
    });
    return n;
  }, [accountNodeCounts]);

  const { healthyCount, crashedCount } = useMemo(() => {
    let healthy = 0;
    let crashed = 0;
    for (const srv of displayedServices) {
      if (srv.status === 'healthy') healthy += 1;
      else if (srv.status === 'crashed') crashed += 1;
    }
    return { healthyCount: healthy, crashedCount: crashed };
  }, [displayedServices]);

  const filterTabs = useMemo(() => {
    let withServices = 0;
    let depleted = 0;
    let lowCredit = 0;
    for (const a of accounts) {
      if ((accountNodeCounts.get(a.id) || 0) > 0) withServices += 1;
      if (a.creditRemaining <= 0) depleted += 1;
      else if (a.creditRemaining < 0.5) lowCredit += 1;
    }
    return [
      { id: 'all', label: 'همه اکانت‌ها', count: accounts.length },
      { id: 'with-services', label: 'دارای سرویس', count: withServices },
      ...(depleted > 0 ? [{ id: 'depleted', label: 'اتمام موجودی', count: depleted }] : []),
      { id: 'low-credit', label: 'کم‌اعتبار (<$0.5)', count: lowCredit },
    ];
  }, [accounts, accountNodeCounts]);

  const registerCardRef = useCallback((id: string, el: HTMLDivElement | null) => {
    cardRefs.current[id] = el;
  }, []);
  const openNodes = useCallback(() => setActiveTab('nodes'), [setActiveTab]);
  const restartById = useCallback((id: string) => void restartService(id), [restartService]);
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);


  if (accounts.length === 0) {
    return (
      <div className="space-y-6 pb-20 lg:pb-8 w-full max-w-full">
        <div className="rounded-3xl glass-panel p-8 sm:p-12 text-center relative overflow-hidden item-enter">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/12 border border-sky-400/25 text-sky-400 mb-5">
            <Server className="h-7 w-7" />
          </div>
          <h2 className="text-xl sm:text-2xl font-extrabold text-slate-100">
            خوش آمدید به{' '}
            <span dir="ltr" className="inline-block text-sky-400">
              Railway Hub
            </span>
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 max-w-md mx-auto mt-2.5 leading-relaxed">
            هیچ اکانت پیش‌فرضی فعال نیست. برای شروع مدیریت نودها، پایش اعتبار، استریم لاگ‌های زنده و هشدارهای درون‌برنامه‌ای، توکن API اکانت Railway خود را وارد کنید.
          </p>

          <div className="mt-7 flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              onClick={onOpenAddAccount}
              className="w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl bg-slate-100 px-6 py-3 text-xs font-bold text-slate-950 hover:bg-white transition btn-press"
            >
              <Plus className="h-4 w-4" />
              افزودن اولین اکانت Railway
            </button>
            <a
              href="https://railway.app/account/tokens"
              target="_blank"
              rel="noreferrer"
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.04] px-5 py-3 text-xs font-semibold text-slate-200 hover:bg-white/[0.08] hover:border-white/25 transition"
            >
              <span>ساخت توکن در Railway</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>
    );
  }


  return (
    <div className="space-y-6 pb-20 lg:pb-8 w-full max-w-full overflow-hidden">
      {/* Top KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 max-w-full">
        {/* Metric 1: Credit Balance */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-4 sm:p-5 item-enter" style={{ animationDelay: '0ms' }}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-slate-400">
              {activeAccountId === 'all' ? 'مجموع اعتبار کل هاب' : 'اعتبار باقی‌مانده'}
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/10 border border-sky-400/20 text-sky-400 shrink-0">
              <Wallet className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-xl sm:text-2xl font-extrabold text-slate-100 font-mono tabular-nums truncate">
              ${currentRemaining.toFixed(2)}
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
              <span className="truncate font-sans">مصرف: ${currentUsed.toFixed(2)}</span>
              <span className="text-sky-400 font-semibold shrink-0">
                {((currentRemaining / (currentLimit || 1)) * 100).toFixed(0)}%
              </span>
            </div>
          </div>
        </div>

        {/* Metric 2: Active Nodes */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-4 sm:p-5 item-enter" style={{ animationDelay: '40ms' }}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-slate-400">
              {activeAccountId === 'all' ? 'کل نودهای فعال' : 'نودها و سرویس‌ها'}
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-400/20 text-emerald-400 shrink-0">
              <Server className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-xl sm:text-2xl font-extrabold text-slate-100 font-mono tabular-nums">
              {healthyCount}
              <span className="text-xs font-normal text-slate-500 mr-1.5">/ {displayedServices.length}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-[11px] flex-wrap">
              <span className="text-emerald-400 font-medium">{healthyCount} آنلاین</span>
              {crashedCount > 0 && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="text-rose-400 font-medium">{crashedCount} خطا</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Metric 3: Hourly Burn Rate */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-4 sm:p-5 item-enter" style={{ animationDelay: '80ms' }}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-slate-400">
              {activeAccountId === 'all' ? 'نرخ مصرف ساعتی کل' : 'نرخ مصرف ساعتی'}
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-400/20 text-amber-400 shrink-0">
              <Flame className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-xl sm:text-2xl font-extrabold text-slate-100 font-mono tabular-nums truncate">
              ${currentBurnRate.toFixed(3)}
            </div>
            <div className="mt-1.5 text-[11px] text-slate-400 truncate">
              دوام تخمینی:{' '}
              <span className="font-semibold text-slate-200 font-mono tabular-nums">~{projectedDaysLeft} روز</span>
            </div>
          </div>
        </div>

        {/* Metric 4: Scope / Accounts Breakdown */}
        <div className="rounded-2xl glass-panel glass-panel-hover p-4 sm:p-5 item-enter" style={{ animationDelay: '120ms' }}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] sm:text-xs font-medium text-slate-400">
              {activeAccountId === 'all' ? 'وضعیت اکانت‌های هاب' : 'اکانت انتخابی'}
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/[0.06] border border-white/[0.1] text-slate-200 shrink-0">
              <Globe className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3">
            {activeAccountId === 'all' ? (
              <>
                <div className="text-xl sm:text-2xl font-extrabold text-slate-100 font-mono tabular-nums flex items-baseline gap-1.5">
                  <span>{accounts.length}</span>
                  <span className="text-xs font-normal text-slate-300 font-sans">اکانت متصل</span>
                </div>
                <div className="mt-1.5 text-[11px] text-slate-400">نمای یکپارچه و جامع کل هاب</div>
              </>
            ) : (
              <>
                <div className="text-base sm:text-lg font-extrabold text-slate-100 truncate">
                  {activeAccount?.name}
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span>پلن: {activeAccount?.plan}</span>
                  <span className="text-slate-200 font-mono">{regionLabel(activeAccount?.preferredRegion)}</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Multi-Account Hub Ribbon */}
      <section className="rounded-2xl glass-panel p-4 sm:p-5 relative max-w-full overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-white/[0.07]">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/12 text-sky-400 border border-sky-400/20">
                <Wallet className="h-3.5 w-3.5" />
              </div>
              <h2 className="text-xs sm:text-sm font-bold text-slate-100">اکانت‌های متصل به هاب</h2>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-400">
              <span>{accounts.length} اکانت</span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-200 font-semibold">${totalCreditsRemaining.toFixed(2)} کل</span>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            {accounts.length > 3 && (
              <div className="relative">
                <Search className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="جستجوی اکانت..."
                  className="w-28 sm:w-44 rounded-xl glass-input py-1.5 pr-7 pl-2 text-[11px]"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            )}

            <button
              onClick={onOpenAddAccount}
              className="flex items-center gap-1.5 rounded-xl bg-slate-100 hover:bg-white px-3 py-1.5 text-[11px] font-bold text-slate-950 transition btn-press whitespace-nowrap shrink-0"
              title="افزودن اکانت جدید"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden xs:inline">افزودن اکانت</span>
            </button>
          </div>
        </div>

        {/* Status Filter Buttons */}
        {(accounts.length > 3 || accounts.some((a) => a.creditRemaining <= 0)) && (
          <SlidingPill
            activeKey={statusFilter === 'depleted' ? null : statusFilter}
            className="flex items-center gap-1.5 pt-3 overflow-x-auto no-scrollbar"
          >
            {filterTabs.map((f) => {
              const isActive = statusFilter === f.id;
              return (
                <button
                  key={f.id}
                  data-pill-key={f.id}
                  onClick={() => setStatusFilter(f.id as AccountFilter)}
                  className={`relative flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors shrink-0 whitespace-nowrap border ${
                    isActive
                      ? f.id === 'depleted'
                        ? 'bg-rose-500/15 border-rose-400/40 text-rose-200 font-semibold'
                        : 'text-slate-950 border-transparent font-bold'
                      : 'bg-white/[0.03] border-white/[0.08] text-slate-400 hover:text-slate-100 hover:border-white/20'
                  }`}
                >
                  <span className="relative z-10">{f.label}</span>
                  <span className="relative z-10 font-mono text-[10px] tabular-nums opacity-75">({f.count})</span>
                </button>
              );
            })}
          </SlidingPill>
        )}

        {/* Carousel Slider */}
        <div className="relative pt-3.5 group">
          {filteredAccounts.length > 3 && (
            <>
              <button
                onClick={() => handleScroll('right')}
                className="absolute right-1 top-1/2 -translate-y-1/2 z-10 hidden sm:flex h-8 w-8 items-center justify-center rounded-full bg-[#10131c]/90 border border-white/15 text-slate-200 hover:bg-slate-100 hover:text-slate-950 shadow-lg opacity-0 group-hover:opacity-100 transition-all duration-150"
                title="اسکرول به راست"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                onClick={() => handleScroll('left')}
                className="absolute left-1 top-1/2 -translate-y-1/2 z-10 hidden sm:flex h-8 w-8 items-center justify-center rounded-full bg-[#10131c]/90 border border-white/15 text-slate-200 hover:bg-slate-100 hover:text-slate-950 shadow-lg opacity-0 group-hover:opacity-100 transition-all duration-150"
                title="اسکرول به چپ"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            </>
          )}

          <div
            ref={scrollRef}
            className="flex items-stretch gap-3 overflow-x-auto pb-1 pt-0.5 no-scrollbar scroll-smooth"
          >
            {/* All Accounts Card */}
            <div
              ref={(el) => {
                cardRefs.current['all'] = el;
              }}
              onClick={() => setActiveAccountId('all')}
              className={`cursor-pointer rounded-2xl p-3.5 transition-all duration-150 border min-w-[195px] sm:min-w-[220px] max-w-[235px] shrink-0 flex flex-col justify-between select-none card-hover btn-press ${
                activeAccountId === 'all'
                  ? 'bg-sky-500/[0.09] border-sky-400/50 shadow-[0_6px_24px_rgba(56,189,248,0.08)]'
                  : 'glass-well hover:border-white/20 hover:bg-white/[0.04]'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-1 mb-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 border border-sky-400/25 text-sky-400">
                      <Sparkles className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-slate-100 truncate block">کل اکانت‌ها</span>
                      <span className="text-[10px] text-slate-400 font-medium">نمای جامع هاب</span>
                    </div>
                  </div>
                  {activeAccountId === 'all' && (
                    <span className="text-[10px] font-bold text-sky-400 shrink-0">فعال</span>
                  )}
                </div>

                <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
                  <span className="text-base sm:text-lg font-extrabold text-slate-100">
                    ${totalCreditsRemaining.toFixed(2)}
                  </span>
                  <span className="text-[10px] text-slate-400">{totalNodesCount} نود</span>
                </div>

                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                  <div
                    className="h-full bg-sky-400 transition-all duration-500 rounded-full"
                    style={{
                      width: `${Math.min(100, (totalCreditsRemaining / (totalCreditsLimit || 1)) * 100)}%`,
                    }}
                  />
                </div>
              </div>

              <div className="mt-3 pt-2 border-t border-white/[0.06] flex items-center justify-between text-[10px] text-slate-400">
                <span>{accounts.length} اکانت متصل</span>
                <span className="text-slate-200 font-semibold">مجموع</span>
              </div>
            </div>

            {/* Individual Account Cards */}
            {filteredAccounts.map((acc) => (
              <OverviewAccountCard
                key={acc.id}
                acc={acc}
                isSelected={activeAccountId === acc.id}
                nodeCount={accountNodeCounts.get(acc.id) || 0}
                onSelect={setActiveAccountId}
                registerRef={registerCardRef}
              />
            ))}
          </div>
        </div>
      </section>

      {/* Active Nodes Grid */}
      <section className="max-w-full overflow-hidden">
        <div className="flex items-center justify-between mb-3.5 px-0.5">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-sky-400 shrink-0" />
            <h2 className="text-xs sm:text-sm font-bold text-slate-100">
              {activeAccountId === 'all'
                ? `وضعیت تمام نودها (${displayedServices.length} سرویس در ${accounts.length} اکانت)`
                : `نودها و سرویس‌های اکانت ${activeAccount?.name || ''}`}
            </h2>
          </div>
          <button
            onClick={() => setActiveTab('nodes')}
            className="flex items-center gap-0.5 text-[11px] font-medium text-slate-400 hover:text-sky-400 transition-colors"
          >
            مدیریت نودها
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
        </div>

        {displayedServices.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/[0.12] bg-white/[0.02] p-8 text-center text-xs text-slate-400">
            هیچ سرویس فعالی در این بخش یافت نشد.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {displayedServices.map((srv, idx) => {
              const owner = accountById.get(srv.accountId);
              return (
                <OverviewServiceCard
                  key={srv.id}
                  srv={srv}
                  idx={idx}
                  showOwner={activeAccountId === 'all'}
                  ownerName={owner?.name}
                  ownerColor={owner?.color}
                  onRestart={restartById}
                  onOpenNodes={openNodes}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Live Logs Preview */}
      <RecentLogsPreview onOpenNodes={openNodes} />
    </div>
  );
};
