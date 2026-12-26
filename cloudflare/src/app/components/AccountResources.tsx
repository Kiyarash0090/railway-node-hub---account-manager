import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Cpu,
  HardDrive,
  Activity,
  Server,
  RefreshCw,
  Eye,
  EyeOff,
} from 'lucide-react';
import { useHubData } from '../context/HubContext';
import { MetricDataPoint, RailwayAccount } from '../types';
import { accountServices } from './glass';
import { ServiceIcon, isIconUrl } from './ServiceIcon';

type ChartPoint = MetricDataPoint & { network?: number };

interface AreaChartProps {
  data: ChartPoint[];
  dataKey: 'cpu' | 'memory' | 'network';
  color: string;
  maxValue: number;
  unit: string;
  status?: 'loading' | 'ready' | 'error';
  decimals?: number;
}

const AreaChart = React.memo<AreaChartProps>(
  ({ data, dataKey, color, maxValue, unit, status, decimals = 0 }) => {
    if (!data || data.length === 0) {
      if (status === 'error') {
        return (
          <div className="flex h-36 sm:h-40 items-center justify-center text-xs text-rose-300/90 px-4 text-center">
            دریافت داده این سرویس از Railway ناموفق بود؛ با دکمه به‌روزرسانی دوباره تلاش کن.
          </div>
        );
      }
      if (status === 'ready') {
        return (
          <div className="flex h-36 sm:h-40 items-center justify-center text-xs text-slate-400 px-4 text-center">
            برای این سرویس در ۳۰ دقیقه اخیر داده‌ای ثبت نشده است.
          </div>
        );
      }
      // Skeleton immediately, instead of a blank chart while fetching.
      return (
        <div className="h-36 sm:h-40 flex flex-col justify-end gap-2" aria-label="در حال دریافت">
          <div className="flex items-end gap-1.5 h-24 px-1">
            {[35, 55, 42, 68, 50, 78, 60, 88, 64, 74, 52, 82].map((h, i) => (
              <div
                key={i}
                className="flex-1 rounded-t-md bg-white/[0.07] animate-pulse"
                style={{ height: `${h}%`, animationDelay: `${i * 70}ms` }}
              />
            ))}
          </div>
          <div className="text-center text-[11px] text-slate-400">در حال دریافت داده‌های تله‌متری…</div>
        </div>
      );
    }

    const width = 600;
    const height = 140;
    const padding = 15;

    const points = data.map((d, i) => {
      const x = padding + (i / Math.max(1, data.length - 1)) * (width - padding * 2);
      const val = d[dataKey] || 0;
      const y = height - padding - (val / maxValue) * (height - padding * 2);
      return { x, y, val, time: d.time };
    });

    const pathD = points.reduce((acc, p, i) => {
      return i === 0 ? `M ${p.x} ${p.y}` : `${acc} L ${p.x} ${p.y}`;
    }, '');

    const areaD = `${pathD} L ${points[points.length - 1]?.x} ${height - padding} L ${points[0]?.x} ${height - padding} Z`;

    const latestVal = points[points.length - 1]?.val || 0;

    return (
      <div className="relative w-full max-w-full overflow-hidden">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs text-slate-400">مقدار لحظه‌ای</span>
          <span className="font-mono tabular-nums text-base sm:text-lg font-bold text-slate-100">
            {latestVal.toFixed(decimals)}
            <span className="text-xs font-normal text-slate-400 mr-1">{unit}</span>
            {status === 'loading' && (
              <RefreshCw className="inline h-3 w-3 mr-2 animate-spin text-slate-400" />
            )}
          </span>
        </div>

        <div className="w-full overflow-hidden">
          <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-32 sm:h-36 overflow-hidden">
            <defs>
              <linearGradient id={`grad-${dataKey}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity="0.28" />
                <stop offset="100%" stopColor={color} stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {/* Hairline Grid Lines */}
            <line
              x1={padding}
              y1={padding}
              x2={width - padding}
              y2={padding}
              stroke="rgba(255,255,255,0.07)"
              strokeDasharray="4 4"
            />
            <line
              x1={padding}
              y1={height / 2}
              x2={width - padding}
              y2={height / 2}
              stroke="rgba(255,255,255,0.07)"
              strokeDasharray="4 4"
            />
            <line
              x1={padding}
              y1={height - padding}
              x2={width - padding}
              y2={height - padding}
              stroke="rgba(255,255,255,0.14)"
            />

            <path d={areaD} fill={`url(#grad-${dataKey})`} />

            <path
              d={pathD}
              fill="none"
              stroke={color}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {points.length > 0 && (
              <g transform={`translate(${points[points.length - 1].x}, ${points[points.length - 1].y})`}>
                <circle r="5" fill={color} fillOpacity="0.28" />
                <circle r="3" fill="#090B10" stroke={color} strokeWidth="2" />
              </g>
            )}
          </svg>
        </div>

        <div className="flex items-center justify-between text-[9px] sm:text-[10px] text-slate-500 font-mono tabular-nums mt-1">
          <span>{points[0]?.time}</span>
          <span>{points[Math.floor(points.length / 2)]?.time}</span>
          <span>{points[points.length - 1]?.time} (الان)</span>
        </div>
      </div>
    );
  }
);

/** مصرف منابع, shown only inside the account page and scoped to that
 *  account's services (the standalone metrics section was removed). */
export const AccountResources: React.FC<{ account: RailwayAccount }> = ({ account }) => {
  const {
    serviceHistoryMetrics,
    serviceMetricsStatus,
    refreshAccountMetrics,
    resourcesHidden,
    setResourcesHidden,
  } = useHubData();
  const services = useMemo(() => accountServices(account), [account]);
  const [selectedServiceId, setSelectedServiceId] = useState<string>('');

  const currentService = useMemo(
    () => services.find((s) => s.id === selectedServiceId) || services[0],
    [services, selectedServiceId]
  );
  const currentHistory =
    (currentService && serviceHistoryMetrics[currentService.id]) ||
    currentService?.historyMetrics ||
    [];
  const currentStatus = currentService ? serviceMetricsStatus[currentService.id] : undefined;

  // Fetch as soon as the section/account/service is shown — selected
  // service first, the rest in parallel — instead of waiting for the
  // 60s background poll. Fresh data (<45s) is served from cache.
  useEffect(() => {
    if (resourcesHidden) return;
    void refreshAccountMetrics(account.id, { priorityServiceId: currentService?.id });
  }, [account.id, currentService?.id, resourcesHidden, refreshAccountMetrics]);

  // Charts scale to the data peak, not the plan limit: 180MB used of an
  // 8GB limit (or 0.25% CPU of 8 vCPU) is a flat line on a limit scale,
  // which read as "only RAM shows / CPU is empty".
  const peak = (key: 'cpu' | 'memory') =>
    currentHistory.reduce((m, pt) => Math.max(m, pt[key] || 0), 0);
  const cpuMax = Math.max(1, Math.ceil(peak('cpu') * 1.3 * 10) / 10);
  const memMax = Math.max(64, Math.ceil(peak('memory') * 1.3));
  const networkHistory = useMemo(
    () =>
      currentHistory.map((pt) => ({
        ...pt,
        network: Math.round(((pt.networkIn || 0) + (pt.networkOut || 0)) * 10) / 10,
      })),
    [currentHistory]
  );
  const netMax = Math.max(
    10,
    Math.ceil(networkHistory.reduce((m, pt) => Math.max(m, pt.network || 0), 0) * 1.3)
  );

  return (
    <section id="account-resources" className="scroll-mt-24 space-y-4 w-full max-w-full overflow-hidden">

      {/* Header & Controls */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-extrabold text-slate-50 flex items-center gap-2">
            <BarChart3 className="h-4.5 w-4.5 text-sky-400 shrink-0" />
            <span>مصرف منابع</span>
          </h2>
          {!resourcesHidden && (
            <p className="text-xs text-slate-400 mt-0.5">
              پایش لحظه‌ای مصرف پردازنده، حافظه رم و ترافیک شبکه سرویس‌های همین اکانت
            </p>
          )}
        </div>

        <div className="w-full sm:w-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setResourcesHidden(!resourcesHidden)}
            className="btn-glass flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold shrink-0"
            title={resourcesHidden ? 'نمایش مصرف منابع' : 'مخفی کردن مصرف منابع'}
            aria-expanded={!resourcesHidden}
          >
            {resourcesHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {resourcesHidden ? 'نمایش' : 'مخفی کردن'}
          </button>
          {!resourcesHidden && (
          <>
          <button
            type="button"
            onClick={() =>
              void refreshAccountMetrics(account.id, {
                priorityServiceId: currentService?.id,
                force: true,
              })
            }
            className="btn-glass flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold shrink-0"
            title="به‌روزرسانی مصرف منابع"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${currentStatus === 'loading' ? 'animate-spin' : ''}`}
            />
            به‌روزرسانی
          </button>
          <select
            value={currentService?.id || ''}
            onChange={(e) => setSelectedServiceId(e.target.value)}
            className="w-full sm:w-auto rounded-xl glass-input px-3 py-2 text-xs font-semibold cursor-pointer text-slate-100"
          >
            {services.map((srv) => (
              <option key={srv.id} value={srv.id}>
                {isIconUrl(srv.icon) ? '🖼' : srv.icon || '⚡'} {srv.name} ({srv.region})
              </option>
            ))}
          </select>
          </>
          )}
        </div>
      </div>

      {!resourcesHidden && (
      <>

      {/* Primary Metrics Charts Grid */}
      {currentService && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 max-w-full overflow-hidden">

          {/* Chart 1: CPU */}
          <div
            className="rounded-[20px] glass-lite p-4 sm:p-5 max-w-full overflow-hidden item-enter"
            style={{ animationDelay: '0ms' }}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/10 border border-sky-400/25 text-sky-400 shrink-0">
                  <Cpu className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-slate-100 truncate">مصرف پردازنده (CPU)</h3>
                  <span className="text-[10px] text-slate-400 truncate block">{currentService.name}</span>
                </div>
              </div>

              <span className="text-[10px] font-mono tabular-nums text-slate-400 shrink-0">
                مقیاس: {cpuMax}%
              </span>
            </div>

            <AreaChart data={currentHistory} dataKey="cpu" color="#8fb347" maxValue={cpuMax} unit="%" status={currentStatus} decimals={2} />
          </div>

          {/* Chart 2: RAM */}
          <div
            className="rounded-[20px] glass-lite p-4 sm:p-5 max-w-full overflow-hidden item-enter"
            style={{ animationDelay: '45ms' }}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-500/10 border border-indigo-400/25 text-indigo-300 shrink-0">
                  <HardDrive className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-slate-100 truncate">مصرف حافظه (RAM)</h3>
                  <span className="text-[10px] text-slate-400 truncate block">
                    سقف: <span className="font-mono tabular-nums">{currentService.memoryLimit} MB</span>
                  </span>
                </div>
              </div>

              <span className="text-[10px] font-mono tabular-nums text-slate-400 shrink-0">
                {currentService.memoryLimit}MB
              </span>
            </div>

            <AreaChart
              data={currentHistory}
              dataKey="memory"
              color="#818CF8"
              maxValue={memMax}
              unit="MB"
              status={currentStatus}
            />
          </div>

          {/* Chart 3: Requests */}
          <div
            className="rounded-[20px] glass-lite p-4 sm:p-5 max-w-full overflow-hidden item-enter"
            style={{ animationDelay: '90ms' }}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-400/25 text-emerald-400 shrink-0">
                  <Activity className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-slate-100 truncate">ترافیک شبکه (ورودی + خروجی)</h3>
                  <span className="text-[10px] text-slate-400">نرخ لحظه‌ای از شمارنده‌های Railway</span>
                </div>
              </div>
            </div>

            <AreaChart data={networkHistory} dataKey="network" color="#34D399" maxValue={netMax} unit="KB/s" status={currentStatus} decimals={1} />
          </div>

          {/* Node Hardware Spec */}
          <div
            className="rounded-[20px] glass-lite p-4 sm:p-5 flex flex-col justify-between max-w-full overflow-hidden item-enter"
            style={{ animationDelay: '135ms' }}
          >
            <div>
              <div className="flex items-center gap-2 border-b border-white/[0.08] pb-3 mb-3">
                <Server className="h-4 w-4 text-sky-400 shrink-0" />
                <h3 className="text-xs font-bold text-slate-100 truncate">تخصیص منابع نود</h3>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-xl glass-well p-3 min-w-0">
                  <span className="text-slate-400 text-[10px] block">ایمیج / کانتینر</span>
                  <span className="font-mono text-slate-100 font-bold mt-0.5 block truncate text-[11px]">
                    {currentService.imageOrRepo}
                  </span>
                </div>

                <div className="rounded-xl glass-well p-3 min-w-0">
                  <span className="text-slate-400 text-[10px] block">دیتاسنتر</span>
                  <span className="font-mono text-slate-100 font-bold mt-0.5 block text-[11px] truncate">
                    {currentService.region}
                  </span>
                </div>

                <div className="rounded-xl glass-well p-3 min-w-0">
                  <span className="text-slate-400 text-[10px] block">ترافیک ورودی</span>
                  <span className="font-mono tabular-nums text-sky-400 font-bold mt-0.5 block text-[11px]">
                    {(currentService.networkIn / 1024).toFixed(2)} GB
                  </span>
                </div>

                <div className="rounded-xl glass-well p-3 min-w-0">
                  <span className="text-slate-400 text-[10px] block">ترافیک خروجی</span>
                  <span className="font-mono tabular-nums text-slate-100 font-bold mt-0.5 block text-[11px]">
                    {(currentService.networkOut / 1024).toFixed(2)} GB
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-white/[0.08] text-[10px] sm:text-[11px] text-slate-400 flex items-center justify-between font-mono tabular-nums">
              <span>ری‌استارت: {currentService.restartsCount}</span>
              <span className="text-emerald-400 font-semibold">آپتایم: 99.98%</span>
            </div>
          </div>

        </div>
      )}

      {services.length === 0 && (
        <div className="glass-lite rounded-[20px] p-6 text-center text-xs text-slate-300/80">
          این اکانت سرویسی ندارد؛ مصرف منابعی برای نمایش نیست.
        </div>
      )}

      {/* Comparison Table (this account's services only) */}
      {services.length > 0 && (
      <div className="rounded-[20px] glass-lite p-4 sm:p-5 max-w-full overflow-hidden">
        <h3 className="text-xs sm:text-sm font-bold text-slate-100 mb-3 flex items-center gap-2">
          <Activity className="h-4 w-4 text-sky-400 shrink-0" />
          <span>جدول مقایسه مصرف لحظه‌ای نودها</span>
        </h3>

        <div className="w-full overflow-x-auto">
          <table className="w-full text-right text-xs min-w-[500px]">
            <thead>
              <tr className="border-b border-white/[0.08] text-slate-400 text-[11px]">
                <th className="pb-2.5 pr-2 font-semibold">نام نود / سرویس</th>
                <th className="pb-2.5 px-2 font-semibold">وضعیت</th>
                <th className="pb-2.5 px-2 font-semibold">پردازنده</th>
                <th className="pb-2.5 px-2 font-semibold">حافظه</th>
                <th className="pb-2.5 px-2 font-semibold">ریجن</th>
                <th className="pb-2.5 pl-2 font-semibold">آپتایم</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {services.map((s) => {
                const isSelected = currentService?.id === s.id;
                return (
                  <tr
                    key={s.id}
                    onClick={() => setSelectedServiceId(s.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-sky-500/[0.08]' : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <td className="py-2.5 pr-2 font-bold text-slate-100 flex items-center gap-1.5">
                      <ServiceIcon icon={s.icon} alt={s.name} />
                      <span className={`truncate max-w-[110px] ${isSelected ? 'text-sky-300' : ''}`}>
                        {s.name}
                      </span>
                    </td>
                    <td className="py-2.5 px-2">
                      <span
                        className={`text-[10px] font-semibold ${
                          s.status === 'healthy'
                            ? 'text-emerald-400'
                            : s.status === 'stopped'
                            ? 'text-slate-500'
                            : 'text-rose-400'
                        }`}
                      >
                        {s.status === 'healthy' ? 'آنلاین' : s.status === 'stopped' ? 'متوقف' : 'خطا'}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 font-mono tabular-nums text-sky-300 font-semibold">{s.cpuUsage.toFixed(s.cpuUsage < 10 ? 2 : 1)}%</td>
                    <td className="py-2.5 px-2 font-mono tabular-nums text-slate-200 font-semibold">
                      {s.memoryUsage}MB
                    </td>
                    <td className="py-2.5 px-2 text-slate-400 font-mono text-[10px] truncate max-w-[80px]">{s.region}</td>
                    <td className="py-2.5 pl-2 text-slate-400 font-mono tabular-nums text-[10px]">{s.uptime}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      )}
      </>
      )}

    </section>
  );
};
