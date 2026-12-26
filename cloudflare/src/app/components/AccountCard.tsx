import React, { useRef, useState } from 'react';
import { Check, Copy, Globe, Pencil, Pin, Plus, Tag, Trash2, X } from 'lucide-react';
import { regionLabel, type RailwayAccount } from '../types';
import { useHubData, useHubUI } from '../context/HubContext';
import { accountDotTone, CreditBar, StatusDot } from './glass';
import {
  RegionDialog,
  TagsDialog,
  changeAccountRegion,
  convertAccountToFree,
  renameAccountEverywhere,
} from './AccountActions';

interface AccountCardProps {
  acc: RailwayAccount;
  serviceCount: number;
  idx?: number;
  onOpen: (accId: string) => void;
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** Minimal glass account card: status dot, name + rename/pin icons, plan
 *  (+ a Trial→Free convert chip on Trial cards), credit + bar, service
 *  count, masked token with copy icon, tag chips with an add-tag button,
 *  a default-region chip, and a delete icon (two-step). No ⋯ menu on the
 *  card; the full actions menu lives inside the account detail page. */
export const AccountCard = React.memo<AccountCardProps>(({ acc, serviceCount, idx = 0, onOpen }) => {
  const { updateAccount, deleteAccount, addLog, sendCustomAlert, refreshAccountBalances } =
    useHubData();
  const { activeAccountId, setActiveAccountId, setActiveTab } = useHubUI();
  const isActive = acc.id === activeAccountId;
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(acc.name);
  const [copied, setCopied] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [regionOpen, setRegionOpen] = useState(false);
  const [regionSavingCode, setRegionSavingCode] = useState<string | null>(null);
  const [regionError, setRegionError] = useState<string | null>(null);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const savingName = useRef(false);

  const depleted = acc.creditRemaining <= 0;
  const low = !depleted && acc.creditRemaining < 0.5;
  const trialLabel =
    acc.isTrialing && typeof acc.trialDaysRemaining === 'number'
      ? `Trial · ${acc.trialDaysRemaining} روز مانده`
      : acc.plan;

  const saveName = () => {
    if (savingName.current) return;
    savingName.current = true;
    setEditingName(false);
    void renameAccountEverywhere(acc, nameDraft, { updateAccount, addLog, sendCustomAlert }).finally(
      () => {
        savingName.current = false;
      }
    );
  };

  const copyToken = async () => {
    // CF: the real token is fetched on demand (never in state).
    const realToken = await fetch(`/api/accounts/${encodeURIComponent(acc.id)}/token`, {
      credentials: 'include',
    }).then((r) => r.json()).then((d) => d.token as string).catch(() => '');
    if (!realToken) return;
    try {
      await navigator.clipboard.writeText(realToken);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = realToken;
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

  const addTag = () => {
    const t = tagDraft.trim();
    if (!t) return;
    const tags = acc.tags || [];
    if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) {
      updateAccount(acc.id, { tags: [...tags, t] });
    }
    setTagDraft('');
  };

  const isTrial = /trial/i.test(acc.plan);

  const handleRegionPick = async (code: string) => {
    if (!code || code === acc.preferredRegion) {
      setRegionOpen(false);
      return;
    }
    setRegionSavingCode(code);
    setRegionError(null);
    try {
      await changeAccountRegion(acc, code, { updateAccount, addLog, sendCustomAlert });
      setRegionOpen(false);
    } catch (e: any) {
      setRegionError(e.message || 'تغییر ریجن اکانت ناموفق بود');
    } finally {
      setRegionSavingCode(null);
    }
  };

  const handleDelete = () => {
    deleteAccount(acc.id);
    setActiveAccountId('');
    setActiveTab('accounts');
  };

  const handleConvertToFree = async () => {
    if (converting) return;
    if (!confirmConvert) {
      setConfirmConvert(true);
      window.setTimeout(() => setConfirmConvert(false), 4000);
      return;
    }
    setConfirmConvert(false);
    setConverting(true);
    setConvertError(null);
    const error = await convertAccountToFree(acc, {
      updateAccount,
      addLog,
      sendCustomAlert,
      refreshAccountBalances,
    });
    setConverting(false);
    if (error) setConvertError(error);
  };

  const iconBtn =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-300/80 transition hover:bg-white/10 hover:text-white btn-press';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        // Portal dialogs (tags/sheet) bubble React events to this card;
        // only a click on the card surface itself navigates.
        if ((e.target as HTMLElement).closest('button,input,[role="dialog"]')) return;
        if (!editingName) onOpen(acc.id);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (editingName) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(acc.id);
        }
      }}
      style={{ animationDelay: `${Math.min(idx * 40, 320)}ms` }}
      aria-current={isActive ? 'true' : undefined}
      className={`glass-lite glass-lite-hover item-enter w-full cursor-pointer rounded-[22px] p-4 text-right ${
        isActive
          ? 'glass-lite-active shadow-[0_0_0_2px_rgba(163,230,53,0.75),0_0_24px_rgba(132,204,22,0.22)]'
          : ''
      }`}
    >
      <div className="flex items-center gap-1.5">
        <StatusDot tone={accountDotTone(acc)} />
        {editingName ? (
          <input
            autoFocus
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onClick={stop}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') saveName();
              if (e.key === 'Escape') setEditingName(false);
            }}
            onBlur={saveName}
            placeholder="اسم اکانت"
            aria-label="اسم اکانت"
            className="min-w-0 flex-1 rounded-lg glass-input px-2 py-1 text-[13.5px] font-bold"
          />
        ) : (
          <>
            <span
              className={`min-w-0 flex-1 truncate text-[14.5px] font-bold ${depleted ? 'text-rose-200' : 'text-slate-50'}`}
            >
              {acc.name}
            </span>
            <button
              type="button"
              aria-label="تغییر نام اکانت"
              title="تغییر نام اکانت"
              onClick={(e) => {
                stop(e);
                setNameDraft(acc.name);
                setEditingName(true);
              }}
              onKeyDown={stop}
              className={iconBtn}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={acc.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}
          title={acc.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}
          aria-pressed={Boolean(acc.pinned)}
          onClick={(e) => {
            stop(e);
            updateAccount(acc.id, { pinned: !acc.pinned });
          }}
          onKeyDown={stop}
          className={`${iconBtn} ${acc.pinned ? 'bg-lime-400/15 text-lime-300 hover:text-lime-200' : ''}`}
        >
          <Pin className="h-3.5 w-3.5" fill={acc.pinned ? 'currentColor' : 'none'} />
        </button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {isActive && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-lime-300/60 bg-lime-400/20 px-2 py-0.5 text-[11px] font-bold text-lime-200">
            <span className="h-1.5 w-1.5 rounded-full bg-lime-300" />
            اکانت فعال
          </span>
        )}
        <span className="chip-plan shrink-0">{trialLabel}</span>
        {isTrial && (
          <button
            type="button"
            aria-label="تبدیل به Free"
            title="تبدیل پلن Trial به Free"
            disabled={converting}
            onClick={(e) => {
              stop(e);
              void handleConvertToFree();
            }}
            onKeyDown={stop}
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold transition btn-press disabled:opacity-60 ${
              confirmConvert
                ? 'border-lime-300/70 bg-lime-400/25 text-lime-100'
                : 'border-lime-300/40 bg-lime-400/10 text-lime-200 hover:bg-lime-400/20'
            }`}
          >
            {converting ? 'در حال تبدیل…' : confirmConvert ? 'تأیید تبدیل به Free؟' : 'تبدیل به Free'}
          </button>
        )}
      </div>

      {convertError && (
        <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-rose-400/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-rose-200">
          <span className="min-w-0 flex-1">خطا در تبدیل به Free: {convertError}</span>
          <button
            type="button"
            aria-label="بستن خطا"
            title="بستن"
            onClick={(e) => {
              stop(e);
              setConvertError(null);
            }}
            onKeyDown={stop}
            className="shrink-0 opacity-70 transition hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="mt-3 flex items-baseline justify-between">
        <span
          className={`font-mono text-[17px] font-extrabold tabular-nums ${
            depleted ? 'text-rose-400' : low ? 'text-amber-300' : 'text-slate-50'
          }`}
        >
          ${acc.creditRemaining.toFixed(2)}
        </span>
        <span className="text-[11px] text-slate-300/70 tabular-nums">از ${acc.creditLimit}</span>
      </div>
      <div className="mt-2">
        <CreditBar remaining={acc.creditRemaining} limit={acc.creditLimit} />
      </div>

      <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-slate-300/70">
        <span className="tabular-nums">{serviceCount} سرویس</span>
        {depleted ? (
          <span className="font-bold text-rose-400">· اتمام موجودی</span>
        ) : low ? (
          <span className="font-medium text-amber-300">· کم‌اعتبار</span>
        ) : typeof acc.creditExpiresInDays === 'number' && acc.creditExpiresInDays <= 7 ? (
          <span className="tabular-nums">· {acc.creditExpiresInDays} روز تا انقضای اعتبار</span>
        ) : null}
        <span className="flex-1" />
        <button
          type="button"
          aria-label="تغییر ریجن پیش‌فرض"
          title="تغییر ریجن پیش‌فرض (سرویس‌های جدید)"
          onClick={(e) => {
            stop(e);
            setRegionError(null);
            setRegionOpen(true);
          }}
          onKeyDown={stop}
          className="inline-flex min-w-0 max-w-[55%] shrink items-center gap-1 rounded-full border border-white/[0.14] px-2 py-0.5 text-[11px] text-slate-300 transition hover:border-lime-300/50 hover:text-lime-200 btn-press"
        >
          <Globe className="h-3 w-3 shrink-0 text-sky-400" />
          <span className="truncate" dir="ltr">
            {acc.preferredRegion ? regionLabel(acc.preferredRegion) : 'انتخاب ریجن'}
          </span>
        </button>
      </div>

      {/* Masked token + copy, delete at the end of the row */}
      <div className="mt-1.5 flex items-center gap-1 text-[11px] text-slate-400">
        <span className="font-mono" dir="ltr">
          {'••••••••'}
        </span>
        <button
          type="button"
          aria-label="کپی توکن API"
          title="کپی توکن API"
          onClick={(e) => {
            stop(e);
            void copyToken();
          }}
          onKeyDown={stop}
          className={iconBtn}
        >
          {copied ? <Check className="h-3.5 w-3.5 text-lime-300" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
        {copied && <span className="font-medium text-lime-300">کپی شد</span>}
        <span className="truncate text-slate-500" title="آخرین سینک؛ اکانت فعال فوری، بقیه نوبتی هر ~۸ تا ۱۳ دقیقه">
          {acc.lastSyncError
            ? `خطای سینک: ${acc.lastSyncError}`
            : acc.lastSyncAt
              ? `سینک: ${new Date(acc.lastSyncAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}`
              : 'هنوز سینک نشده'}
        </span>
        <span className="flex-1" />
        {confirmDelete ? (
          <span className="flex items-center gap-1.5" onClick={stop}>
            <span className="font-medium text-rose-300">حذف اکانت از پنل؟</span>
            <button
              type="button"
              onClick={(e) => {
                stop(e);
                handleDelete();
              }}
              onKeyDown={stop}
              className="rounded-full bg-rose-500/20 px-2.5 py-1 text-[11px] font-bold text-rose-200 transition hover:bg-rose-500/30 btn-press"
            >
              تأیید حذف
            </button>
            <button
              type="button"
              aria-label="انصراف از حذف"
              title="انصراف"
              onClick={(e) => {
                stop(e);
                setConfirmDelete(false);
              }}
              onKeyDown={stop}
              className={iconBtn}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ) : (
          <button
            type="button"
            aria-label="حذف اکانت از پنل"
            title="حذف اکانت از پنل"
            onClick={(e) => {
              stop(e);
              setConfirmDelete(true);
              window.setTimeout(() => setConfirmDelete(false), 5000);
            }}
            onKeyDown={stop}
            className={`${iconBtn} hover:bg-rose-500/15 hover:text-rose-300`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Tags + add-tag button (always visible, even with no tags) */}
      <div
        className="mt-2 flex flex-wrap items-center gap-1.5"
        title={acc.tags && acc.tags.length > 0 ? acc.tags.join('، ') : undefined}
      >
        {(acc.tags || []).slice(0, 4).map((t) => (
          <span key={t} className="chip-tag">
            <Tag className="h-3 w-3 shrink-0 opacity-80" />
            <span>{t}</span>
          </span>
        ))}
        {acc.tags && acc.tags.length > 4 && (
          <span className="chip-tag chip-tag-more tabular-nums">+{acc.tags.length - 4}</span>
        )}
        <button
          type="button"
          aria-label="افزودن تگ جدید"
          title="افزودن تگ جدید"
          onClick={(e) => {
            stop(e);
            setTagDraft('');
            setTagsOpen(true);
          }}
          onKeyDown={stop}
          className="inline-flex items-center gap-0.5 rounded-full border border-dashed border-white/[0.2] px-2 py-0.5 text-[11px] text-slate-300 transition hover:border-lime-300/50 hover:text-lime-200 btn-press"
        >
          <Plus className="h-3 w-3" />
          تگ
        </button>
      </div>

      {regionOpen && (
        <RegionDialog
          acc={acc}
          savingCode={regionSavingCode}
          error={regionError}
          onClose={() => setRegionOpen(false)}
          onPick={(code) => void handleRegionPick(code)}
        />
      )}
      {tagsOpen && (
        <TagsDialog
          acc={acc}
          draft={tagDraft}
          setDraft={setTagDraft}
          onAdd={addTag}
          onRemove={(t) => updateAccount(acc.id, { tags: (acc.tags || []).filter((x) => x !== t) })}
          onClose={() => setTagsOpen(false)}
        />
      )}
    </div>
  );
});
