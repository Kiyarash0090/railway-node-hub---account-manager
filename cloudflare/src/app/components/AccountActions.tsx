import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Globe, Plus, RefreshCw, Tag, X } from 'lucide-react';
import { useHubData, useHubUI, useBackHandler } from '../context/HubContext';
import { regionLabel, RAILWAY_REGIONS, type RailwayAccount } from '../types';
import {
  convertRailwayAccountToFree,
  renameRailwayWorkspace,
  setRailwayRegion,
} from '../services/railwayApi';
import { extractApiError } from '../utils/githubRepo';
import { ActionSheet } from './glass';

const REGION_META: Record<string, { subtitle: string; badge: string }> = {
  iad: { subtitle: 'شرق آمریکا — ویرجینیا', badge: 'US-E' },
  pdx: { subtitle: 'غرب آمریکا — اورگن', badge: 'US-W' },
  sfo: { subtitle: 'غرب آمریکا — کالیفرنیا', badge: 'US-W' },
  ams: { subtitle: 'اروپا — آمستردام', badge: 'EU-W' },
  sin: { subtitle: 'آسیا — سنگاپور', badge: 'ASIA' },
};

/** Renames the account in the hub and its workspace on Railway. */
export async function renameAccountEverywhere(
  acc: RailwayAccount,
  name: string,
  deps: {
    updateAccount: (id: string, patch: Partial<RailwayAccount>) => void;
    addLog: (entry: { level: 'info' | 'warn'; serviceName: string; message: string }) => void;
    sendCustomAlert: (title: string, body: string, kind: 'info' | 'warning') => void;
  }
): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed || acc.name === trimmed) return;
  deps.updateAccount(acc.id, { name: trimmed });
  const res = await renameRailwayWorkspace({
    token: acc.token,
    workspaceId: acc.workspaceId || undefined,
    name: trimmed,
  });
  if (res.error) {
    deps.addLog({
      level: 'warn',
      serviceName: trimmed,
      message: `[ACCOUNT_RENAMED] Hub name set to "${trimmed}"; Railway workspace rename failed: ${res.error}`,
    });
    deps.sendCustomAlert(
      'اسم ورک‌اسپیس در Railway عوض نشد',
      `اسم داخل پنل «${trimmed}» شد ولی تغییر اسم ورک‌اسپیس در Railway ناموفق بود: ${res.error}`,
      'warning'
    );
    return;
  }
  deps.addLog({
    level: 'info',
    serviceName: trimmed,
    message: `[ACCOUNT_RENAMED] "${acc.name}" -> "${trimmed}" (hub + Railway workspace).`,
  });
}


/** Changes the account default region on Railway + in hub state. Shared by
 *  the detail ⋯ menu and the region control on the accounts-list card. */
export async function changeAccountRegion(
  acc: RailwayAccount,
  code: string,
  deps: {
    updateAccount: (id: string, patch: Partial<RailwayAccount>) => void;
    addLog: (entry: { level: 'info' | 'warn'; serviceName: string; message: string }) => void;
    sendCustomAlert: (title: string, body: string, kind: 'info' | 'warning') => void;
  }
): Promise<void> {
  try {
    const res = await setRailwayRegion({
      token: acc.token,
      region: code,
      workspaceId: acc.workspaceId || undefined,
    });
    const err = extractApiError(res, '');
    if (err) throw new Error(err);
    if (res?.ok === false) throw new Error('ریلوی تغییر ریجن اکانت را نپذیرفت');
    deps.updateAccount(acc.id, { preferredRegion: code });
    deps.addLog({
      level: 'warn',
      serviceName: acc.name,
      message: `[ACCOUNT_REGION] Default region changed to ${code} (${regionLabel(code)}) — applies to new deployments.`,
    });
    deps.sendCustomAlert(
      'ریجن اکانت تغییر کرد',
      `ریجن پیش‌فرض اکانت ${acc.name} به ${regionLabel(code)} تغییر کرد. سرویس‌های جدید در این ریجن ساخته می‌شوند؛ سرویس‌های موجود جابه‌جا نمی‌شوند.`,
      'info'
    );
  } catch (e: any) {
    const msg = e.message || 'تغییر ریجن اکانت ناموفق بود';
    deps.sendCustomAlert('خطا در تغییر ریجن', msg, 'warning');
    throw new Error(msg);
  }
}


/** Converts a Trial account to Free via Railway. Shared by the detail ⋯
 *  menu and the convert chip on the accounts-list card. Returns the
 *  Persian error message on failure (caller decides how to show it),
 *  null on success. */
export async function convertAccountToFree(
  acc: RailwayAccount,
  deps: {
    updateAccount: (id: string, patch: Partial<RailwayAccount>) => void;
    addLog: (entry: { level: 'info' | 'warn'; serviceName: string; message: string }) => void;
    sendCustomAlert: (title: string, body: string, kind: 'info' | 'warning') => void;
    refreshAccountBalances: () => Promise<void> | void;
  }
): Promise<string | null> {
  const res = await convertRailwayAccountToFree({
    token: acc.token,
    workspaceId: acc.workspaceId || undefined,
  });
  if (res.error) return res.error;
  deps.updateAccount(acc.id, { plan: 'Free', isTrialing: false });
  deps.addLog({
    level: 'info',
    serviceName: acc.name,
    message: `[PLAN] Converted ${res.planBefore || 'Trial'} -> ${res.planAfter || 'Free'} via API.`,
  });
  deps.sendCustomAlert(
    'پلن به Free تبدیل شد',
    `اکانت ${acc.name} از Trial به Free تبدیل شد. سرویس‌ها روی Free باید Serverless (خواب خودکار) روشن داشته باشند.`,
    'info'
  );
  void deps.refreshAccountBalances();
  return null;
}

/**
 * The account ⋯ sheet inside the account detail page (full menu, unchanged):
 * rename (hub + Railway workspace), copy API token, Trial→Free convert,
 * default region, tags, pin, metrics, delete (two-step). Accounts-list
 * cards have no ⋯ menu anymore — every action lives on the card itself.
 * `onRenameInline` lets the detail page keep its inline name editor.
 */
export const AccountActionsSheet: React.FC<{
  acc: RailwayAccount;
  onClose: () => void;
  onRenameInline?: () => void;
}> = ({ acc, onClose, onRenameInline }) => {
  const { deleteAccount, refreshAccountBalances, updateAccount, addLog, sendCustomAlert, setResourcesHidden } =
    useHubData();
  const { setActiveAccountId, setActiveTab } = useHubUI();

  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [converting, setConverting] = useState(false);
  const [regionOpen, setRegionOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState(acc.name);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [regionSavingCode, setRegionSavingCode] = useState<string | null>(null);
  const [regionError, setRegionError] = useState<string | null>(null);

  const handleCopyToken = async () => {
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
    window.setTimeout(() => {
      setCopied(false);
      onClose();
    }, 900);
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
    const error = await convertAccountToFree(acc, {
      updateAccount,
      addLog,
      sendCustomAlert,
      refreshAccountBalances,
    });
    setConverting(false);
    if (error) {
      sendCustomAlert('خطا در تبدیل به Free', `اکانت ${acc.name}: ${error}`, 'warning');
      return;
    }
    onClose();
  };

  const handleRegionChange = async (code: string) => {
    if (!code || code === acc.preferredRegion) {
      setRegionOpen(false);
      onClose();
      return;
    }
    setRegionSavingCode(code);
    setRegionError(null);
    try {
      await changeAccountRegion(acc, code, { updateAccount, addLog, sendCustomAlert });
      setRegionOpen(false);
      onClose();
    } catch (e: any) {
      setRegionError(e.message || 'تغییر ریجن اکانت ناموفق بود');
    } finally {
      setRegionSavingCode(null);
    }
  };

  const handleAddTag = () => {
    const t = tagDraft.trim();
    if (!t) return;
    const tags = acc.tags || [];
    if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) {
      updateAccount(acc.id, { tags: [...tags, t] });
    }
    setTagDraft('');
  };

  const handleRemoveTag = (t: string) => {
    updateAccount(acc.id, { tags: (acc.tags || []).filter((x) => x !== t) });
  };

  const handleDelete = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      window.setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    deleteAccount(acc.id);
    setActiveAccountId('');
    setActiveTab('accounts');
    onClose();
  };

  if (renameOpen) {
    return (
      <RenameDialog
        initial={acc.name}
        draft={nameDraft}
        setDraft={setNameDraft}
        onCancel={onClose}
        onSave={() => {
          void renameAccountEverywhere(acc, nameDraft, { updateAccount, addLog, sendCustomAlert });
          onClose();
        }}
      />
    );
  }

  if (tagsOpen) {
    return (
      <TagsDialog
        acc={acc}
        draft={tagDraft}
        setDraft={setTagDraft}
        onAdd={handleAddTag}
        onRemove={handleRemoveTag}
        onClose={onClose}
      />
    );
  }

  if (regionOpen) {
    return (
      <RegionDialog
        acc={acc}
        savingCode={regionSavingCode}
        error={regionError}
        onClose={onClose}
        onPick={(code) => void handleRegionChange(code)}
      />
    );
  }

  return (
    <ActionSheet
      title={acc.name}
      onClose={onClose}
      items={[
        {
          label: 'تغییر نام اکانت',
          keepOpen: !onRenameInline,
          onClick: () => {
            if (onRenameInline) onRenameInline();
            else {
              setNameDraft(acc.name);
              setRenameOpen(true);
            }
          },
        },
        {
          label: copied ? 'توکن کپی شد ✓' : 'کپی توکن API',
          keepOpen: true,
          onClick: () => void handleCopyToken(),
        },
        ...(/trial/i.test(acc.plan)
          ? [
              {
                label: converting
                  ? 'در حال تبدیل…'
                  : confirmConvert
                    ? 'تأیید تبدیل به Free؟'
                    : 'تبدیل به Free',
                disabled: converting,
                keepOpen: true,
                onClick: () => void handleConvertToFree(),
              },
            ]
          : []),
        { label: 'تغییر ریجن پیش‌فرض', keepOpen: true, onClick: () => setRegionOpen(true) },
        {
          label:
            acc.tags && acc.tags.length > 0 ? `تگ‌ها (${acc.tags.length})` : 'افزودن تگ',
          keepOpen: true,
          onClick: () => {
            setTagDraft('');
            setTagsOpen(true);
          },
        },
        {
          label: acc.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن',
          onClick: () => updateAccount(acc.id, { pinned: !acc.pinned }),
        },
        {
          label: 'مصرف منابع',
          onClick: () => {
            // Resource usage lives inside the account page; land there
            // scrolled to that section, unhidden for this visit.
            setResourcesHidden(false);
            try {
              sessionStorage.setItem('hub-scroll-resources', '1');
            } catch {}
            setActiveAccountId(acc.id);
            setActiveTab('account');
          },
        },
        {
          label: confirmDelete ? 'تأیید حذف اکانت از پنل؟' : 'حذف اکانت از پنل',
          danger: true,
          keepOpen: !confirmDelete,
          onClick: handleDelete,
        },
      ]}
    />
  );
};

const RenameDialog: React.FC<{
  initial: string;
  draft: string;
  setDraft: (v: string) => void;
  onCancel: () => void;
  onSave: () => void;
}> = ({ draft, setDraft, onCancel, onSave }) => {
  useBackHandler(true, onCancel);
  return createPortal(
    <div className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/65 backdrop-blur-[4px] sheet-scrim-anim" onClick={onCancel} />
      <div className="relative w-full sm:w-[380px] max-w-full rounded-t-[30px] sm:rounded-[26px] glass-modal p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-4 sheet-anim">
        <div className="mx-auto mb-2 h-[5px] w-[42px] rounded-full bg-white/35 sm:hidden" aria-hidden="true" />
        <div className="mb-3 text-[13px] font-bold text-slate-100">تغییر نام اکانت</div>
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSave();
            if (e.key === 'Escape') onCancel();
          }}
          placeholder="اسم اکانت"
          className="w-full rounded-xl glass-input px-3 py-2.5 text-sm font-bold"
        />
        <p className="mt-2 text-[11px] leading-relaxed text-slate-300/70">
          اسم ورک‌اسپیس در Railway هم هم‌زمان عوض می‌شود.
        </p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onSave}
            className="btn-glass-primary flex-1 rounded-full py-2.5 text-[12.5px] font-bold btn-press"
          >
            ذخیره
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="btn-glass flex-1 rounded-full py-2.5 text-[12.5px] font-semibold btn-press"
          >
            انصراف
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export const TagsDialog: React.FC<{
  acc: RailwayAccount;
  draft: string;
  setDraft: (v: string) => void;
  onAdd: () => void;
  onRemove: (t: string) => void;
  onClose: () => void;
}> = ({ acc, draft, setDraft, onAdd, onRemove, onClose }) => {
  useBackHandler(true, onClose);
  const tags = acc.tags || [];
  return createPortal(
    <div className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/65 backdrop-blur-[4px] sheet-scrim-anim" onClick={onClose} />
      <div className="relative w-full sm:w-[380px] max-w-full rounded-t-[30px] sm:rounded-[26px] glass-modal p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-4 sheet-anim">
        <div className="mx-auto mb-2 h-[5px] w-[42px] rounded-full bg-white/35 sm:hidden" aria-hidden="true" />
        <div className="mb-3 flex items-center gap-1.5 text-[13px] font-bold text-slate-100">
          <Tag className="h-4 w-4 text-lime-300" />
          تگ‌های «{acc.name}»
        </div>
        {tags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {tags.map((t) => (
              <span key={t} className="chip-tag">
                <span>{t}</span>
                <button
                  type="button"
                  onClick={() => onRemove(t)}
                  className="shrink-0 opacity-70 transition hover:text-rose-300 hover:opacity-100"
                  title="حذف تگ"
                  aria-label={`حذف تگ ${t}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-[11.5px] text-slate-300/70">هنوز تگی برای این اکانت تنظیم نشده است.</p>
        )}
        <div className="mt-3.5 flex items-center gap-2">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onAdd();
              }
              if (e.key === 'Escape') onClose();
            }}
            placeholder="تگ جدید + Enter"
            className="min-w-0 flex-1 rounded-xl glass-input px-3 py-2.5 text-sm"
          />
          <button
            type="button"
            onClick={onAdd}
            disabled={!draft.trim()}
            className="btn-glass-primary flex shrink-0 items-center gap-1 rounded-full px-4 py-2.5 text-[12.5px] font-bold btn-press disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            افزودن
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="btn-glass mt-4 w-full rounded-full py-2.5 text-[12.5px] font-semibold btn-press"
        >
          تمام
        </button>
      </div>
    </div>,
    document.body
  );
};

export const RegionDialog: React.FC<{
  acc: RailwayAccount;
  savingCode: string | null;
  error: string | null;
  onClose: () => void;
  onPick: (code: string) => void;
}> = ({ acc, savingCode, error, onClose, onPick }) => {
  useBackHandler(true, onClose);
  const regions = [
    ...(acc.preferredRegion && !RAILWAY_REGIONS.some((r) => r.code === acc.preferredRegion)
      ? [{ code: acc.preferredRegion, label: acc.preferredRegion }]
      : []),
    ...RAILWAY_REGIONS,
  ];
  return createPortal(
    <div className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/65 backdrop-blur-[4px] sheet-scrim-anim" onClick={onClose} />
      <div className="relative w-full sm:w-[440px] max-w-full max-h-[92dvh] overflow-y-auto rounded-t-[30px] sm:rounded-[26px] glass-modal p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-4 sheet-anim">
        <div className="mx-auto mb-2 h-[5px] w-[42px] rounded-full bg-white/35 sm:hidden" aria-hidden="true" />
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-slate-50">
            <Globe className="h-4 w-4 text-sky-400" />
            ریجن پیش‌فرض (سرویس‌های جدید)
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
            title="بستن"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {error && (
          <div className="mb-3 rounded-2xl border border-rose-400/35 bg-rose-500/10 px-3 py-2.5 text-[11.5px] text-rose-200">
            {error}
          </div>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {regions.map((r) => {
            const isCurrent = acc.preferredRegion === r.code;
            const isSaving = savingCode === r.code;
            const meta = REGION_META[r.code];
            return (
              <button
                key={r.code}
                type="button"
                disabled={Boolean(savingCode)}
                onClick={() => onPick(r.code)}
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
                {isSaving ? (
                  <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-sky-400" />
                ) : isCurrent ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-sky-400" />
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body
  );
};
