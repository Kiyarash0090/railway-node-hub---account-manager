import React, { useCallback, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronLeft, Plus, RefreshCw, Server, Tag } from 'lucide-react';
import { useHubData, useHubUI, useHubLogs } from '../context/HubContext';
import { accountDotTone, accountServices, CountUp, CreditBar, StatusDot } from './glass';
import { domainLabel, type RailwayAccount, type RailwayProject, type RailwayService } from '../types';

interface AttentionItem {
  key: string;
  tone: 'bad' | 'warn';
  title: string;
  subtitle: string;
  actionLabel: string;
  run: () => void;
}

/** خانه: total credit hero, stat tiles, needs-attention alerts with one
 *  action each, and the lowest-credit accounts. Nothing else. */
export const HomeView: React.FC<{ onOpenAddAccount: () => void }> = ({ onOpenAddAccount }) => {
  const {
    accounts,
    activeAccount,
    alerts,
    totalCreditsRemaining,
    totalCreditsLimit,
    totalCreditsUsed,
    healthyServicesCount,
    crashedServicesCount,
    restartService,
    startService,
  } = useHubData();
  const { setActiveAccountId, setActiveTab, setPendingProjectId } = useHubUI();
  const [busyKey, setBusyKey] = useState<string | null>(null);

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

  const totalServices = useMemo(() => {
    let n = 0;
    serviceCountByAccount.forEach((c) => {
      n += c;
    });
    return n;
  }, [serviceCountByAccount]);

  const attention = useMemo<AttentionItem[]>(() => {
    const items: AttentionItem[] = [];
    const runService = (key: string, fn: () => Promise<unknown>) => () => {
      setBusyKey(key);
      void fn().finally(() => setBusyKey((prev) => (prev === key ? null : prev)));
    };

    const lowAccounts = accounts
      .filter((a) => a.creditRemaining < 0.5)
      .sort((a, b) => a.creditRemaining - b.creditRemaining);
    for (const acc of lowAccounts.slice(0, 4)) {
      items.push({
        key: `credit-${acc.id}`,
        tone: acc.creditRemaining <= 0 ? 'bad' : 'warn',
        title:
          acc.creditRemaining <= 0
            ? `موجودی «${acc.name}» تمام شده است`
            : `اعتبار «${acc.name}» رو به اتمام است`,
        subtitle: `$${acc.creditRemaining.toFixed(2)} از $${acc.creditLimit} باقی مانده`,
        actionLabel: 'مشاهده',
        run: () => openAccount(acc.id),
      });
    }

    const problemServices: { acc: RailwayAccount; srv: RailwayService }[] = [];
    for (const acc of accounts) {
      for (const srv of accountServices(acc)) {
        if (srv.status === 'crashed' || srv.status === 'sleeping') {
          problemServices.push({ acc, srv });
        }
      }
    }
    problemServices.sort((a, b) =>
      a.srv.status === b.srv.status ? 0 : a.srv.status === 'crashed' ? -1 : 1
    );
    for (const { acc, srv } of problemServices.slice(0, 4)) {
      const crashed = srv.status === 'crashed';
      const key = `svc-${srv.id}`;
      items.push({
        key,
        tone: crashed ? 'bad' : 'warn',
        title: crashed ? `سرویس «${srv.name}» خطا داده است` : `سرویس «${srv.name}» خوابیده است`,
        subtitle: `اکانت ${acc.name}`,
        actionLabel: crashed ? 'ری‌استارت' : 'بیدار کن',
        run: runService(key, () => (crashed ? restartService(srv.id) : startService(srv.id))),
      });
    }
    return items;
  }, [accounts, openAccount, restartService, startService]);

  const lowestCredit = useMemo(
    () => [...accounts].sort((a, b) => a.creditRemaining - b.creditRemaining).slice(0, 10),
    [accounts]
  );

  /** Active projects: at least one online (healthy) service. */
  const activeProjects = useMemo(() => {
    const rows: {
      acc: RailwayAccount;
      project: RailwayProject;
      healthy: number;
      total: number;
      domain: string | null;
    }[] = [];
    for (const acc of accounts) {
      for (const project of acc.projects || []) {
        if (project.isDeletedOnRailway) continue;
        const services = project.services || [];
        const healthy = services.filter((srv) => srv.status === 'healthy').length;
        if (healthy === 0) continue;
        const domain =
          services.flatMap((srv) => srv.domains || []).map(domainLabel).find(Boolean) || null;
        rows.push({ acc, project, healthy, total: services.length, domain });
      }
    }
    rows.sort((a, b) => b.healthy - a.healthy || a.project.name.localeCompare(b.project.name));
    return rows;
  }, [accounts]);

  const openProject = useCallback(
    (accId: string, projectId: string) => {
      setActiveAccountId(accId);
      setPendingProjectId(projectId);
      setActiveTab('account');
    },
    [setActiveAccountId, setActiveTab, setPendingProjectId]
  );

  const recentAlerts = useMemo(() => [...alerts].slice(-3).reverse(), [alerts]);

  const burnRate = useMemo(
    () => accounts.reduce((sum, a) => sum + (a.hourlyBurnRate || 0), 0),
    [accounts]
  );
  const projectedDays =
    burnRate > 0 ? Math.floor(totalCreditsRemaining / (burnRate * 24)) : null;

  if (accounts.length === 0) {
    return (
      <div className="stagger-in pb-32 lg:pb-10">
        <div className="glass rounded-[28px] p-8 text-center sm:p-12">
          <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-400">
            <Server className="h-7 w-7" />
          </div>
          <h2 className="text-xl font-extrabold text-slate-50 sm:text-2xl">
            خوش آمدید به{' '}
            <span dir="ltr" className="inline-block text-sky-400">
              Railway Hub
            </span>
          </h2>
          <p className="mx-auto mt-2.5 max-w-md text-xs leading-relaxed text-slate-300/80 sm:text-sm">
            هیچ اکانتی فعال نیست. برای شروع مدیریت سرویس‌ها و پایش اعتبار، توکن API اکانت Railway
            خود را وارد کنید.
          </p>
          <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <button
              onClick={onOpenAddAccount}
              className="btn-glass-primary flex w-full items-center justify-center gap-2 rounded-full px-6 py-3 text-xs font-bold sm:w-auto"
            >
              <Plus className="h-4 w-4" />
              افزودن اولین اکانت Railway
            </button>
            <a
              href="https://railway.app/account/tokens"
              target="_blank"
              rel="noreferrer"
              className="btn-glass flex w-full items-center justify-center gap-1.5 rounded-full px-5 py-3 text-xs font-semibold sm:w-auto"
            >
              ساخت توکن در Railway
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="stagger-in space-y-5 pb-32 lg:pb-10">
      {/* Hero: total credit */}
      <section className="glass rounded-[28px] p-5 sm:p-6">
        <div className="text-[12px] text-slate-300/75">مجموع اعتبار باقی‌مانده</div>
        <div className="mt-1 font-mono text-[34px] font-extrabold leading-none tracking-tight text-slate-50 sm:text-[40px]">
          <CountUp value={totalCreditsRemaining} />
        </div>
        <div className="mt-2 text-[12px] text-slate-300/70 tabular-nums">
          از ${totalCreditsLimit.toFixed(0)} · مصرف‌شده ${totalCreditsUsed.toFixed(2)}
          {burnRate > 0 && (
            <>
              {' '}· نرخ مصرف ${burnRate.toFixed(4)}/ساعت
              {projectedDays !== null && ` · حدود ${projectedDays} روز تا اتمام`}
            </>
          )}
        </div>
        <div className="mt-4">
          <CreditBar remaining={totalCreditsRemaining} limit={totalCreditsLimit} />
        </div>

        <div className="mt-5 grid grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => setActiveTab('accounts')}
            className="glass-lite glass-lite-hover rounded-2xl p-3.5 text-right"
          >
            <span className="block font-mono text-[18px] font-extrabold tabular-nums text-slate-50">
              {accounts.length}
            </span>
            <span className="mt-0.5 block text-[11px] text-slate-300/70">اکانت</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('account')}
            className="glass-lite glass-lite-hover rounded-2xl p-3.5 text-right"
          >
            <span className="block font-mono text-[18px] font-extrabold tabular-nums text-slate-50">
              {healthyServicesCount}
              <span className="text-[12px] font-normal text-slate-300/60"> / {totalServices}</span>
            </span>
            <span className="mt-0.5 block text-[11px] text-slate-300/70">سرویس فعال</span>
          </button>
          <div className="glass-lite rounded-2xl p-3.5">
            <span
              className={`block font-mono text-[18px] font-extrabold tabular-nums ${
                attention.length > 0 ? 'text-amber-300' : 'text-slate-50'
              }`}
            >
              {attention.length}
            </span>
            <span className="mt-0.5 block text-[11px] text-slate-300/70">نیازمند توجه</span>
          </div>
        </div>
      </section>

      {/* Active account (the one selected in the topbar switcher) */}
      <section>
        <h2 className="px-1 pb-2.5 text-[13px] font-bold text-slate-200">اکانت فعال</h2>
        {activeAccount ? (
          <button
            type="button"
            onClick={() => openAccount(activeAccount.id)}
            className="glass block w-full rounded-[24px] p-4 text-right btn-press sm:p-5"
          >
            <span className="flex items-center gap-2.5">
              <StatusDot tone={accountDotTone(activeAccount)} />
              <span
                className="min-w-0 flex-1 truncate text-[16px] font-extrabold text-slate-50"
                dir="auto"
              >
                {activeAccount.name}
              </span>
              <span className="chip-plan shrink-0">
                {activeAccount.isTrialing && typeof activeAccount.trialDaysRemaining === 'number'
                  ? `Trial · ${activeAccount.trialDaysRemaining} روز مانده`
                  : activeAccount.plan}
              </span>
              <ChevronLeft className="h-4 w-4 shrink-0 text-slate-300/60" />
            </span>
            <span className="mt-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
              <span
                className={`font-mono text-[24px] font-extrabold leading-none tabular-nums ${
                  activeAccount.creditRemaining <= 0
                    ? 'text-rose-400'
                    : activeAccount.creditRemaining < 0.5
                      ? 'text-amber-300'
                      : 'text-slate-50'
                }`}
              >
                ${activeAccount.creditRemaining.toFixed(2)}
                <span className="text-[12px] font-normal text-slate-300/60">
                  {' '}
                  از ${activeAccount.creditLimit}
                </span>
              </span>
              <span className="text-[11.5px] text-slate-300/70 tabular-nums">
                {(activeAccount.projects || []).filter((p) => !p.isDeletedOnRailway).length} پروژه
                {' · '}
                {accountServices(activeAccount).filter((s) => s.status === 'healthy').length} از{' '}
                {accountServices(activeAccount).length} سرویس آنلاین
                {activeAccount.email ? (
                  <>
                    {' · '}
                    <span className="font-mono" dir="ltr">
                      {activeAccount.email}
                    </span>
                  </>
                ) : null}
              </span>
            </span>
            <span className="mt-3 block">
              <CreditBar
                remaining={activeAccount.creditRemaining}
                limit={activeAccount.creditLimit}
              />
            </span>
            {activeAccount.tags && activeAccount.tags.length > 0 && (
              <span
                className="mt-3 flex flex-wrap items-center gap-1.5"
                title={activeAccount.tags.join('، ')}
              >
                {activeAccount.tags.slice(0, 4).map((t) => (
                  <span key={t} className="chip-tag">
                    <Tag className="h-3 w-3 shrink-0 opacity-80" />
                    <span>{t}</span>
                  </span>
                ))}
                {activeAccount.tags.length > 4 && (
                  <span className="chip-tag chip-tag-more tabular-nums">
                    +{activeAccount.tags.length - 4}
                  </span>
                )}
              </span>
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setActiveTab('accounts')}
            className="glass block w-full rounded-[24px] p-4 text-right btn-press sm:p-5"
          >
            <span className="flex items-center gap-2.5">
              <StatusDot tone="ok" />
              <span className="min-w-0 flex-1 truncate text-[16px] font-extrabold text-slate-50">
                انتخاب اکانت
              </span>
              <ChevronLeft className="h-4 w-4 shrink-0 text-slate-300/60" />
            </span>
            <span className="mt-2 block text-[11.5px] leading-relaxed text-slate-300/70 tabular-nums">
              از منوی بالای صفحه یا لیست اکانت‌ها، اکانت فعال را انتخاب کنید. ({accounts.length} اکانت
              با {healthyServicesCount} سرویس آنلاین)
            </span>
          </button>
        )}
      </section>

      {/* Needs attention */}
      {attention.length > 0 && (
        <section>
          <h2 className="px-1 pb-2.5 text-[13px] font-bold text-slate-200">نیازمند توجه</h2>
          <div className="space-y-2.5">
            {attention.map((item) => (
              <div
                key={item.key}
                className="glass-lite flex items-center gap-3 rounded-[20px] p-3.5 sm:p-4"
              >
                <StatusDot tone={item.tone} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-bold text-slate-50">{item.title}</div>
                  <div className="mt-0.5 truncate text-[11.5px] text-slate-300/70">{item.subtitle}</div>
                </div>
                <button
                  type="button"
                  disabled={busyKey === item.key}
                  onClick={item.run}
                  className="btn-glass-primary flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-bold"
                >
                  {busyKey === item.key && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                  {item.actionLabel}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Lowest credit accounts — compact horizontal strip */}
      <section>
        <div className="flex items-center justify-between px-1 pb-2.5">
          <h2 className="text-[13px] font-bold text-slate-200">کم‌اعتبارترین اکانت‌ها</h2>
          <button
            type="button"
            onClick={() => setActiveTab('accounts')}
            className="text-[12px] font-semibold text-sky-400 transition hover:text-sky-300"
          >
            لیست اکانت‌ها
          </button>
        </div>
        <div className="-mx-1 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-1 pb-1.5 no-scrollbar">
          {lowestCredit.map((acc) => {
            const depleted = acc.creditRemaining <= 0;
            const low = !depleted && acc.creditRemaining < 0.5;
            const trialLabel =
              acc.isTrialing && typeof acc.trialDaysRemaining === 'number'
                ? `Trial · ${acc.trialDaysRemaining} روز`
                : acc.plan;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => openAccount(acc.id)}
                className="glass-lite glass-lite-hover w-[168px] shrink-0 snap-start rounded-[18px] p-3 text-right btn-press"
              >
                <span className="flex items-center gap-1.5">
                  <StatusDot tone={accountDotTone(acc)} />
                  <span
                    className={`min-w-0 flex-1 truncate text-[12.5px] font-bold ${depleted ? 'text-rose-200' : 'text-slate-50'}`}
                  >
                    {acc.name}
                  </span>
                </span>
                <span className="mt-1 block text-[10px] text-slate-300/65">{trialLabel}</span>
                <span
                  className={`mt-1.5 block font-mono text-[15px] font-extrabold tabular-nums ${
                    depleted ? 'text-rose-400' : low ? 'text-amber-300' : 'text-slate-50'
                  }`}
                >
                  ${acc.creditRemaining.toFixed(2)}
                  <span className="text-[10px] font-normal text-slate-300/60"> / ${acc.creditLimit}</span>
                </span>
                <span className="mt-1.5 block">
                  <CreditBar remaining={acc.creditRemaining} limit={acc.creditLimit} />
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Active projects */}
      <section>
        <div className="flex items-center justify-between px-1 pb-2.5">
          <h2 className="text-[13px] font-bold text-slate-200">
            پروژه‌های فعال
            {activeProjects.length > 0 && (
              <span className="font-normal text-slate-300/60"> · {activeProjects.length} پروژه</span>
            )}
          </h2>
          {activeProjects.length > 9 && (
            <button
              type="button"
              onClick={() => setActiveTab('accounts')}
              className="text-[12px] font-semibold text-sky-400 transition hover:text-sky-300"
            >
              مشاهده همه
            </button>
          )}
        </div>
        {activeProjects.length === 0 ? (
          <div className="glass-lite rounded-[20px] p-5 text-center text-[12px] text-slate-300/75">
            پروژه فعالی نیست؛ سرویس آنلاینی روی اکانت‌ها پیدا نشد.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {activeProjects.slice(0, 9).map(({ acc, project, healthy, total, domain }) => (
              <button
                key={`${acc.id}-${project.id}`}
                type="button"
                onClick={() => openProject(acc.id, project.id)}
                className="glass-lite glass-lite-hover rounded-[22px] p-4 text-right btn-press"
              >
                <span className="flex items-center gap-2.5">
                  <StatusDot tone="ok" />
                  <span className="min-w-0 flex-1 truncate text-[14.5px] font-bold text-slate-50" dir="auto">
                    {project.name}
                  </span>
                  <span className="chip-plan shrink-0">
                    {healthy}/{total} آنلاین
                  </span>
                </span>
                <span className="mt-2.5 block truncate text-[11.5px] text-slate-300/70">
                  اکانت {acc.name}
                  {domain ? (
                    <>
                      {' · '}
                      <span className="font-mono" dir="ltr">
                        {domain}
                      </span>
                    </>
                  ) : null}
                </span>
                <span className="mt-1 block truncate text-[11px] text-slate-300/55">
                  {(project.services || [])
                    .filter((srv) => srv.status === 'healthy')
                    .map((srv) => srv.name)
                    .join(' · ')}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Recent in-app alerts (persisted by monitor/actions) */}
      {recentAlerts.length > 0 && (
        <section>
          <h2 className="px-1 pb-2.5 text-[13px] font-bold text-slate-200">آخرین هشدارها</h2>
          <div className="space-y-2.5">
            {recentAlerts.map((alert) => (
              <div key={alert.id} className="glass-lite flex items-start gap-3 rounded-[20px] p-3.5 sm:p-4">
                <StatusDot
                  tone={alert.severity === 'critical' ? 'bad' : alert.severity === 'warning' ? 'warn' : 'off'}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-bold text-slate-50">{alert.title}</div>
                  <div className="mt-0.5 text-[11.5px] leading-relaxed text-slate-300/75">{alert.message}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <RecentLogs />

      {crashedServicesCount > 0 && (
        <p className="px-1 text-[11.5px] text-rose-300/90">
          {crashedServicesCount} سرویس در وضعیت خطا است.
        </p>
      )}
    </div>
  );
};


/** Last log lines (leaf subscribed to the log buffer only). */
const RecentLogs: React.FC = () => {
  const { logs } = useHubLogs();
  if (logs.length === 0) return null;
  return (
    <section>
      <h2 className="px-1 pb-2.5 text-[13px] font-bold text-slate-200">
        آخرین لاگ‌ها <span className="font-normal text-slate-300/60">· {logs.length} خط</span>
      </h2>
      <div className="glass-lite space-y-1.5 rounded-[20px] p-4 font-mono text-[11px] leading-relaxed">
        {logs.slice(-5).map((log) => (
          <div key={log.id} className="flex gap-2">
            <span className="shrink-0 text-slate-400 tabular-nums">
              {new Date(log.timestamp).toLocaleTimeString('fa-IR')}
            </span>
            <span
              className={`shrink-0 font-bold ${
                log.level === 'error'
                  ? 'text-rose-400'
                  : log.level === 'warn'
                    ? 'text-amber-300'
                    : 'text-sky-300'
              }`}
            >
              [{log.serviceName}]
            </span>
            <span className="min-w-0 truncate text-slate-200">{log.message}</span>
          </div>
        ))}
      </div>
    </section>
  );
};
