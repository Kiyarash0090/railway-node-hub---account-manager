import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  MoreHorizontal,
  Plus,
  Tag,
  X,
} from 'lucide-react';
import { useHubData, useHubUI, useBackHandler } from '../context/HubContext';
import { regionLabel } from '../types';
import { NodesView } from './NodesView';
import { AccountResources } from './AccountResources';
import { accountDotTone, accountServices, CreditBar, StatusDot } from './glass';
import { AccountActionsSheet, renameAccountEverywhere } from './AccountActions';

/** Account detail: header + credit summary + every account action in the ⋯
 *  sheet (rename incl. workspace, copy token, convert to Free, region, tags,
 *  delete), with the account's services (NodesView) below. With no specific
 *  account selected it is the all-accounts services view. */
export const AccountDetail: React.FC<{ onOpenDeploy: () => void }> = ({ onOpenDeploy }) => {
  const {
    accounts,
    activeAccount,
    updateAccount,
    addLog,
    sendCustomAlert,
    serviceHistoryMetrics,
    setResourcesHidden,
  } = useHubData();
  const { setActiveTab } = useHubUI();
  const acc = activeAccount;

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [editingTags, setEditingTags] = useState(false);
  const [tagDraft, setTagDraft] = useState('');

  useBackHandler(editingTags, () => setEditingTags(false));

  // «مصرف منابع» starts hidden on every entry into account detail and
  // on every account switch (no telemetry calls until shown). Only the
  // ⋯ «مصرف منابع» item lands here with it shown + scrolled to.
  useEffect(() => {
    let flag: string | null = null;
    try {
      flag = sessionStorage.getItem('hub-scroll-resources');
      if (flag) sessionStorage.removeItem('hub-scroll-resources');
    } catch {}
    if (!flag) {
      setResourcesHidden(true);
      return;
    }
    setResourcesHidden(false);
    const t = window.setTimeout(() => {
      document
        .getElementById('account-resources')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(t);
  }, [acc?.id, setResourcesHidden]);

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
    const max = Math.max(...totals);
    const min = Math.min(...totals);
    const range = max - min;
    const points = totals.map((v, i) => [
      (i / (len - 1)) * 160,
      range > 0 ? 28 - ((v - min) / range) * 22 : 17,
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
    setEditingName(false);
    await renameAccountEverywhere(acc, nameDraft, { updateAccount, addLog, sendCustomAlert });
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

  return (
    <div className="stagger-in space-y-4 pb-32 lg:pb-10">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2 px-1">
        <button
          type="button"
          onClick={() => setActiveTab('accounts')}
          className="btn-glass order-1 flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold"
        >
          <ChevronRight className="h-3.5 w-3.5" />
          اکانت‌ها
        </button>
        <span className="order-2 flex shrink-0"><StatusDot tone={accountDotTone(acc)} /></span>
        {editingName ? (
          <span className="order-3 inline-flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none">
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
              className="w-full min-w-0 rounded-xl glass-input px-3 py-1.5 text-sm font-bold sm:w-44"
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
          <h1 className="order-3 min-w-0 flex-1 truncate text-[19px] font-extrabold text-slate-50 sm:flex-none">{acc.name}</h1>
        )}
        <span className="order-5 h-0 basis-full sm:hidden" aria-hidden="true" />
        <span className="chip-plan order-6 shrink-0 sm:order-4">{trialLabel}</span>
        <span className="order-5 hidden flex-1 sm:block" />
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="btn-glass order-4 flex h-9 w-9 shrink-0 items-center justify-center rounded-full sm:order-8"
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
                  <stop offset="0" stopColor="#a5d65c" stopOpacity="0.18" />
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
        </div>

      </section>

      {/* Resource usage lives here, inside the account page only. */}
      <AccountResources key={acc.id} account={acc} />

      {/* Services of this account */}
      <NodesView onOpenDeploy={onOpenDeploy} embedded />

      {sheetOpen && (
        <AccountActionsSheet
          acc={acc}
          onClose={() => setSheetOpen(false)}
          onRenameInline={() => {
            setNameDraft(acc.name);
            setEditingName(true);
          }}
        />
      )}
    </div>
  );
};
