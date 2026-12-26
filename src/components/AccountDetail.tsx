import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Globe,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Tag,
  X,
} from 'lucide-react';
import { useHubData, useHubUI, useBackHandler } from '../context/HubContext';
import { regionLabel, RAILWAY_REGIONS } from '../types';
import { setRailwayRegion, convertRailwayAccountToFree, renameRailwayWorkspace } from '../services/railwayApi';
import { extractApiError } from '../utils/githubRepo';
import { NodesView } from './NodesView';
import { accountDotTone, accountServices, ActionSheet, CreditBar, StatusDot } from './glass';

const REGION_META: Record<string, { subtitle: string; badge: string }> = {
  iad: { subtitle: 'شرق آمریکا — ویرجینیا', badge: 'US-E' },
  pdx: { subtitle: 'غرب آمریکا — اورگن', badge: 'US-W' },
  sfo: { subtitle: 'غرب آمریکا — کالیفرنیا', badge: 'US-W' },
  ams: { subtitle: 'اروپا — آمستردام', badge: 'EU-W' },
  sin: { subtitle: 'آسیا — سنگاپور', badge: 'ASIA' },
};

/** Account detail: header + credit summary + every account action in the ⋯
 *  sheet (rename incl. workspace, copy token, convert to Free, region, tags,
 *  delete), with the account's services (NodesView) below. With no specific
 *  account selected it is the all-accounts services view. */
export const AccountDetail: React.FC<{ onOpenDeploy: () => void }> = ({ onOpenDeploy }) => {
  const {
    accounts,
    activeAccount,
    deleteAccount,
    refreshAccountBalances,
    updateAccount,
    addLog,
    sendCustomAlert,
    serviceHistoryMetrics,
  } = useHubData();
  const { activeAccountId, setActiveAccountId, setActiveTab } = useHubUI();
  const acc = activeAccount;

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [regionOpen, setRegionOpen] = useState(false);
  const [regionSavingCode, setRegionSavingCode] = useState<string | null>(null);
  const [regionError, setRegionError] = useState<string | null>(null);
  const [editingTags, setEditingTags] = useState(false);
  const [tagDraft, setTagDraft] = useState('');

  useBackHandler(regionOpen, () => setRegionOpen(false));
  useBackHandler(editingTags, () => setEditingTags(false));

  const services = useMemo(() => (acc ? accountServices(acc) : []), [acc]);

  /** Real usage sparkline: summed memory of the account's services over the
   *  recorded history points. Rendered only when real points exist. */
  const sparkline = useMemo(() => {
    if (!acc) return null;
    const series = services
      .map((s) => serviceHistoryMetrics[s.id] || [])
      .filter((pts) => pts.length > 1);
    if (series.length === 0) return null;
    const len = Math.min(...series.map((pts) => pts.length));
    if (len < 2) return null;
    const totals: number[] = [];
    for (let i = 0; i < len; i++) {
      let sum = 0;
      for (const pts of series) sum += pts[pts.length - len + i]?.memory || 0;
      totals.push(sum);
    }
    const max = Math.max(...totals, 1);
    const min = Math.min(...totals, 0);
    const range = Math.max(max - min, 1);
    const points = totals.map((v, i) => [
      (i / (len - 1)) * 160,
      30 - ((v - min) / range) * 24,
    ]);
    const line = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    return { line, area: `${line} L160 34 L0 34 Z`, last: totals[totals.length - 1] };
  }, [acc, services, serviceHistoryMetrics]);

  if (!acc) {
    return (
      <div className="stagger-in space-y-4 pb-32 lg:pb-10">
        <div className="flex flex-wrap items-center gap-2 px-1">
          <button
            type="button"
            onClick={() => setActiveTab('accounts')}
            className="btn-glass flex items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold"
          >
            <ChevronRight className="h-3.5 w-3.5" />
            اکانت‌ها
          </button>
          <h1 className="text-[19px] font-extrabold text-slate-50">همه سرویس‌ها</h1>
          <span className="text-[12px] text-slate-300/70">{accounts.length} اکانت</span>
        </div>
        <NodesView onOpenDeploy={onOpenDeploy} embedded />
      </div>
    );
  }

  const depleted = acc.creditRemaining <= 0;
  const low = !depleted && acc.creditRemaining < 0.5;
  const trialLabel =
    acc.isTrialing && typeof acc.trialDaysRemaining === 'number'
      ? `Trial · ${acc.trialDaysRemaining} روز مانده`
      : acc.plan;

  const handleSaveName = async () => {
    const name = nameDraft.trim();
    setEditingName(false);
    if (!name || acc.name === name) return;
    updateAccount(acc.id, { name });
    const res = await renameRailwayWorkspace({
      token: acc.token,
      workspaceId: acc.workspaceId || undefined,
      name,
    });
    if (res.error) {
      addLog({
        level: 'warn',
        serviceName: name,
        message: `[ACCOUNT_RENAMED] Hub name set to "${name}"; Railway workspace rename failed: ${res.error}`,
      });
      sendCustomAlert(
        'اسم ورک‌اسپیس در Railway عوض نشد',
        `اسم داخل پنل «${name}» شد ولی تغییر اسم ورک‌اسپیس در Railway ناموفق بود: ${res.error}`,
        'warning'
      );
      return;
    }
    addLog({
      level: 'info',
      serviceName: name,
      message: `[ACCOUNT_RENAMED] "${acc.name}" -> "${name}" (hub + Railway workspace).`,
    });
  };

  const handleCopyToken = async () => {
    try {
      await navigator.clipboard.writeText(acc.token);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = acc.token;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleConvertToFree = async () => {
    if (converting) return;
    if (!confirmConvert) {
      setConfirmConvert(true);
      setConvertError(null);
      window.setTimeout(() => setConfirmConvert(false), 4000);
      return;
    }
    setConfirmConvert(false);
    setConverting(true);
    setConvertError(null);
    const res = await convertRailwayAccountToFree({
      token: acc.token,
      workspaceId: acc.workspaceId || undefined,
    });
    setConverting(false);
    if (res.error) {
      setConvertError(res.error);
      sendCustomAlert('خطا در تبدیل به Free', `اکانت ${acc.name}: ${res.error}`, 'warning');
      return;
    }
    updateAccount(acc.id, { plan: 'Free', isTrialing: false });
    addLog({
      level: 'info',
      serviceName: acc.name,
      message: `[PLAN] Converted ${res.planBefore || 'Trial'} -> ${res.planAfter || 'Free'} via API.`,
    });
    sendCustomAlert(
      'پلن به Free تبدیل شد',
      `اکانت ${acc.name} از Trial به Free تبدیل شد. سرویس‌ها روی Free باید Serverless (خواب خودکار) روشن داشته باشند.`,
      'info'
    );
    void refreshAccountBalances();
  };

  const handleRegionChange = async (code: string) => {
    if (!code || code === acc.preferredRegion) {
      setRegionOpen(false);
      return;
    }
    setRegionSavingCode(code);
    setRegionError(null);
    try {
      const res = await setRailwayRegion({
        token: acc.token,
        region: code,
        workspaceId: acc.workspaceId || undefined,
      });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);
      if (res?.ok === false) throw new Error('ریلوی تغییر ریجن اکانت را نپذیرفت');
      updateAccount(acc.id, { preferredRegion: code });
      addLog({
        level: 'warn',
        serviceName: acc.name,
        message: `[ACCOUNT_REGION] Default region changed to ${code} (${regionLabel(code)}) — applies to new deployments.`,
      });
      sendCustomAlert(
        'ریجن اکانت تغییر کرد',
        `ریجن پیش‌فرض اکانت ${acc.name} به ${regionLabel(code)} تغییر کرد. سرویس‌های جدید در این ریجن ساخته می‌شوند؛ سرویس‌های موجود جابه‌جا نمی‌شوند.`,
        'info'
      );
      setRegionOpen(false);
    } catch (e: any) {
      const msg = e.message || 'تغییر ریجن اکانت ناموفق بود';
      setRegionError(msg);
      sendCustomAlert('خطا در تغییر ریجن', msg, 'warning');
    } finally {
      setRegionSavingCode(null);
    }
  };

  const handleAddTag = () => {
    const t = tagDraft.trim();
    if (!t) return;
    const tags = acc.tags || [];
    if (tags.some((x) => x.toLowerCase() === t.toLowerCase())) {
      setTagDraft('');
      return;
    }
    updateAccount(acc.id, { tags: [...tags, t] });
    setTagDraft('');
  };

  const handleDelete = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      window.setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    deleteAccount(acc.id);
    setActiveAccountId('all');
    setActiveTab('accounts');
  };

  return (
    <div className="stagger-in space-y-4 pb-32 lg:pb-10">
      {/* Header */}
      <div className="flex items-center gap-2 px-1">
        <button
          type="button"
          onClick={() => setActiveTab('accounts')}
          className="btn-glass flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold"
        >
          <ChevronRight className="h-3.5 w-3.5" />
          اکانت‌ها
        </button>
        <StatusDot tone={accountDotTone(acc)} />
        {editingName ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <input
              autoFocus
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSaveName();
                if (e.key === 'Escape') setEditingName(false);
              }}
              onBlur={() => void handleSaveName()}
              placeholder="اسم اکانت"
              className="w-44 rounded-xl glass-input px-3 py-1.5 text-sm font-bold"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleSaveName()}
              className="btn-glass-primary flex h-8 w-8 items-center justify-center rounded-full"
              title="ذخیره اسم"
            >
              <CheckCircle2 className="h-4 w-4" />
            </button>
          </span>
        ) : (
          <h1 className="min-w-[9rem] flex-1 truncate text-[19px] font-extrabold text-slate-50 sm:min-w-0 sm:flex-none">{acc.name}</h1>
        )}
        <span className="chip-plan shrink-0">{trialLabel}</span>
        <span className="hidden flex-1 sm:block" />
        <button
          type="button"
          onClick={() => setActiveTab('metrics')}
          className="btn-glass hidden items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-semibold md:inline-flex"
        >
          <BarChart3 className="h-3.5 w-3.5" />
          مصرف منابع
        </button>
        <button
          type="button"
          onClick={onOpenDeploy}
          className="btn-glass-primary flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-bold"
        >
          <Plus className="h-4 w-4" />
          <span className="hidden sm:inline">دیپلوی سرویس</span>
          <span className="sm:hidden">دیپلوی</span>
        </button>
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="btn-glass flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
          title="گزینه‌های اکانت"
          aria-label="گزینه‌های اکانت"
        >
          <MoreHorizontal className="h-4.5 w-4.5" />
        </button>
      </div>

      {/* Credit summary */}
      <section className="glass rounded-[24px] p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-[11.5px] text-slate-300/75">اعتبار باقی‌مانده</div>
            <div
              className={`mt-1 font-mono text-[28px] font-extrabold leading-none tabular-nums ${
                depleted ? 'text-rose-400' : low ? 'text-amber-300' : 'text-slate-50'
              }`}
            >
              ${acc.creditRemaining.toFixed(2)}
            </div>
            <div className="mt-1.5 text-[11.5px] text-slate-300/70 tabular-nums">
              از ${acc.creditLimit} · مصرف‌شده ${acc.creditUsed.toFixed(2)}
              {typeof acc.creditExpiresInDays === 'number' &&
                ` · ${acc.creditExpiresInDays} روز تا انقضای اعتبار`}
            </div>
          </div>
          <div className="text-left text-[11.5px] leading-relaxed text-slate-300/70">
            <div className="font-mono tabular-nums" dir="ltr">
              {acc.email}
            </div>
            <div className="tabular-nums">
              {services.length} سرویس · ریجن: {acc.preferredRegion ? regionLabel(acc.preferredRegion) : 'انتخاب نشده'}
            </div>
            <div className="font-mono text-[10.5px] text-slate-400">
              توکن: {acc.token.substring(0, 8)}••••
            </div>
          </div>
        </div>
        <div className="mt-4">
          <CreditBar remaining={acc.creditRemaining} limit={acc.creditLimit} />
        </div>

        {sparkline && (
          <div className="mt-4 border-t border-white/[0.08] pt-3">
            <div className="mb-1 flex items-center justify-between text-[11px] text-slate-300/70">
              <span>مصرف حافظه سرویس‌ها</span>
              <span className="font-mono tabular-nums">{Math.round(sparkline.last)}MB</span>
            </div>
            <svg width="100%" height="34" viewBox="0 0 160 34" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="acc-spark" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#a5d65c" stopOpacity="0.45" />
                  <stop offset="1" stopColor="#a5d65c" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={sparkline.area} fill="url(#acc-spark)" />
              <path d={sparkline.line} fill="none" stroke="#a5d65c" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </div>
        )}

        {/* Tags */}
        <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-white/[0.08] pt-3">
          <Tag className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          {(acc.tags || []).map((t) => (
            <span
              key={t}
              className="group inline-flex items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.05] px-2.5 py-0.5 text-[11px] text-slate-100"
            >
              {t}
              <button
                type="button"
                onClick={() => updateAccount(acc.id, { tags: (acc.tags || []).filter((x) => x !== t) })}
                className="opacity-50 transition hover:text-rose-400 group-hover:opacity-100"
                title="حذف تگ"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {editingTags ? (
            <span className="inline-flex items-center gap-1.5">
              <input
                autoFocus
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag();
                  }
                  if (e.key === 'Escape') setEditingTags(false);
                }}
                placeholder="تگ جدید + Enter"
                className="w-32 rounded-full glass-input px-3 py-1 text-[11px]"
              />
              <button
                type="button"
                onClick={handleAddTag}
                className="btn-glass-primary flex h-7 w-7 items-center justify-center rounded-full"
                title="افزودن تگ"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setEditingTags(false)}
                className="btn-glass flex h-7 w-7 items-center justify-center rounded-full"
                title="پایان ویرایش"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setEditingTags(true)}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-white/[0.18] px-2.5 py-0.5 text-[11px] text-slate-300 transition hover:border-white/35 hover:text-white"
            >
              <Plus className="h-3 w-3" />
              تگ
            </button>
          )}
          {copied && <span className="text-[11px] font-semibold text-emerald-300">توکن کپی شد</span>}
        </div>

        {convertError && (
          <div className="mt-3 flex items-center gap-2 rounded-2xl border border-rose-400/35 bg-rose-500/10 px-3 py-2.5 text-[11.5px] text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>تبدیل به Free ناموفق بود: {convertError}</span>
          </div>
        )}
      </section>

      {/* Region picker */}
      {regionOpen && (
        <section className="glass-lite rounded-[24px] p-4">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-slate-50">
              <Globe className="h-4 w-4 text-sky-400" />
              انتخاب ریجن سرور (اعمال روی سرویس‌های جدید)
            </div>
            <button
              type="button"
              disabled={Boolean(regionSavingCode)}
              onClick={() => setRegionOpen(false)}
              className="rounded-full p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:opacity-50"
              title="بستن"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {regionError && (
            <div className="mb-3 flex items-center gap-2 rounded-2xl border border-rose-400/35 bg-rose-500/10 px-3 py-2.5 text-[11.5px] text-rose-200">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{regionError}</span>
            </div>
          )}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[
              ...(acc.preferredRegion && !RAILWAY_REGIONS.some((r) => r.code === acc.preferredRegion)
                ? [{ code: acc.preferredRegion, label: acc.preferredRegion }]
                : []),
              ...RAILWAY_REGIONS,
            ].map((r) => {
              const isCurrent = acc.preferredRegion === r.code;
              const isSavingThis = regionSavingCode === r.code;
              const meta = REGION_META[r.code];
              return (
                <button
                  key={r.code}
                  type="button"
                  disabled={Boolean(regionSavingCode)}
                  onClick={() => void handleRegionChange(r.code)}
                  className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2.5 text-right transition disabled:opacity-60 ${
                    isCurrent
                      ? 'border-sky-400/50 bg-sky-500/12'
                      : 'border-white/[0.09] bg-white/[0.03] hover:border-white/25 hover:bg-white/[0.07]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      dir="ltr"
                      className={`flex h-7 w-11 shrink-0 items-center justify-center rounded-lg border font-mono text-[10px] font-bold uppercase ${
                        isCurrent
                          ? 'border-transparent bg-sky-400 text-slate-950'
                          : 'border-white/[0.1] bg-black/40 text-slate-200'
                      }`}
                    >
                      {meta?.badge || r.code}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[11.5px] font-bold text-slate-50" dir="ltr">
                        {r.label}
                      </span>
                      <span className="block truncate text-[10.5px] text-slate-300/70">
                        {meta?.subtitle || `کد: ${r.code}`}
                      </span>
                    </span>
                  </span>
                  {isSavingThis ? (
                    <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-sky-400" />
                  ) : isCurrent ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-sky-400" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Services of this account */}
      <NodesView onOpenDeploy={onOpenDeploy} embedded />

      {sheetOpen && (
        <ActionSheet
          title={acc.name}
          onClose={() => setSheetOpen(false)}
          items={[
            {
              label: 'تغییر نام اکانت',
              onClick: () => {
                setNameDraft(acc.name);
                setEditingName(true);
              },
            },
            { label: 'کپی توکن API', onClick: () => void handleCopyToken() },
            ...(/trial/i.test(acc.plan)
              ? [
                  {
                    label: converting
                      ? 'در حال تبدیل…'
                      : confirmConvert
                        ? 'تأیید تبدیل به Free؟'
                        : 'تبدیل به Free',
                    disabled: converting,
                    keepOpen: !confirmConvert,
                    onClick: () => void handleConvertToFree(),
                  },
                ]
              : []),
            { label: 'تغییر ریجن پیش‌فرض', onClick: () => setRegionOpen(true) },
            { label: 'مصرف منابع', onClick: () => setActiveTab('metrics') },
            {
              label: confirmDelete ? 'تأیید حذف اکانت از پنل؟' : 'حذف اکانت از پنل',
              danger: true,
              keepOpen: !confirmDelete,
              onClick: handleDelete,
            },
          ]}
        />
      )}
    </div>
  );
};
