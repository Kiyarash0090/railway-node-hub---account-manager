import React, { useState, useMemo } from 'react';
import {
  Wallet,
  Plus,
  Key,
  Shield,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Tag,
  X,
  Search,
  Layers,
  Globe,
  Sparkles,
  ArrowUpDown,
  ChevronDown,
  MapPin,
} from 'lucide-react';
import { useHub, useBackHandler } from '../context/HubContext';
import { regionLabel, RAILWAY_REGIONS } from '../types';
import { setRailwayRegion } from '../services/railwayApi';
import { extractApiError } from '../utils/githubRepo';

const REGION_META: Record<string, { subtitle: string; badge: string }> = {
  iad: { subtitle: 'شرق آمریکا — ویرجینیا', badge: 'US-E' },
  pdx: { subtitle: 'غرب آمریکا — اورگن', badge: 'US-W' },
  sfo: { subtitle: 'غرب آمریکا — کالیفرنیا', badge: 'US-W' },
  ams: { subtitle: 'اروپا — آمستردام', badge: 'EU-W' },
  sin: { subtitle: 'آسیا — سنگاپور', badge: 'ASIA' },
};

interface AccountsManagerProps {
  onOpenDeploy: () => void;
}

type StatusFilter = 'all' | 'low-credit' | 'with-services';
type SortBy = 'highest-credit' | 'lowest-credit' | 'name' | 'services-count' | 'expiring-soon';

export const AccountsManager: React.FC<AccountsManagerProps> = () => {
  const {
    accounts,
    activeAccountId,
    setActiveAccountId,
    addAccount,
    deleteAccount,
    refreshAccountBalances,
    updateAccount,
    addLog,
    sendCustomAlert,
    isSyncingProjects,
  } = useHub();

  const [isAdding, setIsAdding] = useState(false);
  const [apiToken, setApiToken] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [validationSuccess, setValidationSuccess] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortBy>('highest-credit');

  const [openRegionAccountId, setOpenRegionAccountId] = useState<string | null>(null);
  const [regionSavingId, setRegionSavingId] = useState<string | null>(null);
  const [regionSavingCode, setRegionSavingCode] = useState<string | null>(null);
  const [regionErrorMsg, setRegionErrorMsg] = useState<string | null>(null);
  const [editingTagsId, setEditingTagsId] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useBackHandler(isAdding && accounts.length > 0, () => setIsAdding(false));
  useBackHandler(Boolean(openRegionAccountId), () => {
    if (!regionSavingId) setOpenRegionAccountId(null);
  });
  useBackHandler(Boolean(editingTagsId), () => setEditingTagsId(null));
  useBackHandler(Boolean(confirmDeleteId), () => setConfirmDeleteId(null));

  React.useEffect(() => {
    if (!openRegionAccountId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !regionSavingId) {
        setOpenRegionAccountId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openRegionAccountId, regionSavingId]);

  React.useEffect(() => {
    if (accounts.length === 0) {
      setIsAdding(true);
    }
  }, [accounts.length]);

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiToken.trim()) {
      setValidationError('لطفاً توکن API اکانت Railway را وارد نمایید.');
      return;
    }

    setIsValidating(true);
    setValidationError(null);
    setValidationSuccess(null);

    const result = await addAccount({
      token: apiToken.trim(),
    });

    setIsValidating(false);

    if (result.success) {
      setValidationSuccess('اکانت با موفقیت متصل و تمام اطلاعات از API استخراج گردید!');
      setTimeout(() => {
        setIsAdding(false);
        setApiToken('');
        setValidationSuccess(null);
      }, 1200);
    } else {
      setValidationError(result.error || 'خطا در اعتبارسنجی توکن Railway');
    }
  };

  const handleAddTag = (accId: string) => {
    const t = tagDraft.trim();
    if (!t) return;
    const acc = accounts.find((a) => a.id === accId);
    if (!acc) return;
    const tags = acc.tags || [];
    if (tags.some((x) => x.toLowerCase() === t.toLowerCase())) {
      setTagDraft('');
      return;
    }
    updateAccount(accId, { tags: [...tags, t] });
    setTagDraft('');
  };

  const handleRemoveTag = (accId: string, tag: string) => {
    const acc = accounts.find((a) => a.id === accId);
    if (!acc) return;
    updateAccount(accId, { tags: (acc.tags || []).filter((t) => t !== tag) });
  };

  const handleRegionChange = async (acc: (typeof accounts)[number], code: string) => {
    if (!code || code === acc.preferredRegion) {
      setOpenRegionAccountId(null);
      return;
    }
    setRegionSavingId(acc.id);
    setRegionSavingCode(code);
    setRegionErrorMsg(null);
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
      setOpenRegionAccountId(null);
    } catch (e: any) {
      const msg = e.message || 'تغییر ریجن اکانت ناموفق بود';
      setRegionErrorMsg(msg);
      sendCustomAlert('خطا در تغییر ریجن', msg, 'warning');
    } finally {
      setRegionSavingId(null);
      setRegionSavingCode(null);
    }
  };

  const processedAccounts = useMemo(() => {
    return accounts
      .filter((acc) => {
        if (statusFilter === 'low-credit' && acc.creditRemaining >= 0.5) return false;
        if (statusFilter === 'with-services') {
          const sCount = acc.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((s, p) => s + p.services.length, 0);
          if (sCount === 0) return false;
        }

        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;

        const nameMatch = acc.name.toLowerCase().includes(q);
        const emailMatch = acc.email.toLowerCase().includes(q);
        const planMatch = acc.plan.toLowerCase().includes(q);
        const tagMatch = (acc.tags || []).some((t) => t.toLowerCase().includes(q));
        const regionMatch = (acc.preferredRegion || '').toLowerCase().includes(q);

        return nameMatch || emailMatch || planMatch || tagMatch || regionMatch;
      })
      .sort((a, b) => {
        if (a.id === activeAccountId && b.id !== activeAccountId) return -1;
        if (b.id === activeAccountId && a.id !== activeAccountId) return 1;

        if (sortBy === 'highest-credit') return b.creditRemaining - a.creditRemaining;
        if (sortBy === 'lowest-credit') return a.creditRemaining - b.creditRemaining;
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'services-count') {
          const aCount = a.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((s, p) => s + p.services.length, 0);
          const bCount = b.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((s, p) => s + p.services.length, 0);
          return bCount - aCount;
        }
        if (sortBy === 'expiring-soon') {
          const aDays = typeof a.creditExpiresInDays === 'number' ? a.creditExpiresInDays : 999;
          const bDays = typeof b.creditExpiresInDays === 'number' ? b.creditExpiresInDays : 999;
          return aDays - bDays;
        }
        return 0;
      });
  }, [accounts, activeAccountId, statusFilter, searchQuery, sortBy]);

  const totalBalance = useMemo(() => accounts.reduce((acc, a) => acc + a.creditRemaining, 0), [accounts]);
  const totalLimit = useMemo(() => accounts.reduce((acc, a) => acc + a.creditLimit, 0), [accounts]);
  const totalServices = useMemo(
    () => accounts.reduce((acc, a) => acc + a.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((s, p) => s + p.services.length, 0), 0),
    [accounts]
  );
  const activeAccountsCount = useMemo(() => accounts.length, [accounts]);

  return (
    <div className="space-y-4 pb-20 lg:pb-8 w-full max-w-full overflow-hidden">

      {/* Top Banner & Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-base sm:text-xl font-black text-white flex items-center gap-2 flex-wrap">
            <Wallet className="h-5 w-5 sm:h-6 sm:w-6 text-white shrink-0" />
            <span>مدیریت اکانت‌های متصل Railway</span>
            <span className="text-xs font-mono tabular-nums text-white/55 font-normal">
              · {accounts.length} اکانت
            </span>
          </h1>
          <p className="text-xs text-white/55 mt-0.5">
            پایش یکپارچه اعتبارها، تنظیم خودکار ریجن، مدیریت نودها و تفکیک پروژه‌ها
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            onClick={() => refreshAccountBalances()}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/[0.06] px-3 py-2 text-xs font-medium text-white/85 hover:text-white hover:border-white/40 hover:bg-white/[0.1] transition btn-press"
            title="به‌روزرسانی و همگام‌سازی مانده حساب‌ها"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncingProjects ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>
          <button
            onClick={() => setIsAdding(!isAdding)}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-black hover:bg-white/90 transition shadow-[0_0_20px_rgba(255,255,255,0.18)] btn-press"
          >
            <Plus className="h-4 w-4" />
            <span>افزودن اکانت</span>
          </button>
        </div>
      </div>

      {/* Aggregate Stats Summary Cards */}
      {accounts.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
          <div className="rounded-2xl glass-panel p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-white/60 text-xs mb-1">
              <span>مجموع اعتبار کل</span>
              <Sparkles className="h-4 w-4 text-white/80" />
            </div>
            <div className="text-lg sm:text-2xl font-black font-mono tabular-nums text-white">
              ${totalBalance.toFixed(2)}
              <span className="text-xs font-normal text-white/45 mr-1">/ ${totalLimit.toFixed(0)}</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10 border border-white/10">
              <div
                className="h-full bg-white transition-all duration-500"
                style={{ width: `${Math.min(100, (totalBalance / (totalLimit || 1)) * 100)}%` }}
              />
            </div>
          </div>

          <div className="rounded-2xl glass-panel p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-white/60 text-xs mb-1">
              <span>وضعیت اکانت‌ها</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="flex items-baseline gap-2 mt-0.5">
              <span className="text-lg sm:text-2xl font-black text-white font-mono tabular-nums">{activeAccountsCount}</span>
              <span className="text-xs text-emerald-400 font-medium">فعال و متصل</span>
            </div>
            <div className="text-[11px] text-white/55 mt-1.5 truncate">
              تمامی اکانت‌ها متصل و همگام با ریلوی هستند
            </div>
          </div>

          <div className="rounded-2xl glass-panel p-3.5 sm:p-4">
            <div className="flex items-center justify-between text-white/60 text-xs mb-1">
              <span>کل سرویس‌ها و نودها</span>
              <Layers className="h-4 w-4 text-white/80" />
            </div>
            <div className="text-lg sm:text-2xl font-black text-white font-mono tabular-nums mt-0.5">
              {totalServices}
              <span className="text-xs font-normal text-white/55 mr-1 font-sans">سرویس فعال</span>
            </div>
            <div className="text-[11px] text-white/55 mt-1.5 truncate font-mono tabular-nums">
              میانگین {(totalServices / (accounts.length || 1)).toFixed(1)} سرویس در هر اکانت
            </div>
          </div>

          <div className="rounded-2xl glass-panel p-3.5 sm:p-4 flex flex-col justify-between">
            <div className="flex items-center justify-between text-white/60 text-xs">
              <span>اکانت متمرکز فعال</span>
              <Globe className="h-4 w-4 text-white/80" />
            </div>
            <div className="truncate font-bold text-xs sm:text-sm text-white mt-1">
              {activeAccountId === 'all' ? 'همه اکانت‌ها (نمای جامع)' : accounts.find((a) => a.id === activeAccountId)?.name || 'اکانت انتخابی'}
            </div>
            <div className="flex items-center gap-1.5 mt-2">
              <button
                onClick={() => setActiveAccountId('all')}
                className={`flex-1 rounded-lg py-1 text-[10px] font-semibold transition border ${
                  activeAccountId === 'all'
                    ? 'bg-white text-black border-white'
                    : 'bg-white/[0.06] border-white/20 text-white/75 hover:text-white'
                }`}
              >
                نمایش همه
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Account Form Card */}
      {isAdding && (
        <div className="rounded-2xl glass-modal p-4 sm:p-5 max-w-full overflow-hidden">
          <div className="flex items-center justify-between border-b border-white/15 pb-3 mb-4">
            <div className="flex items-center gap-2">
              <Key className="h-4 w-4 text-white shrink-0" />
              <h3 className="text-xs sm:text-sm font-bold text-white">اتصال اکانت جدید Railway</h3>
            </div>
            <a
              href="https://railway.app/account/tokens"
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 text-[10px] sm:text-[11px] text-white/75 hover:text-white underline underline-offset-2"
            >
              <span>دریافت توکن ریلوی</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <form onSubmit={handleCreateAccount} className="space-y-3.5">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-white/85">
                  توکن دسترسی API (Personal API Token) <span className="text-rose-400">*</span>
                </label>
                <span className="text-[10px] text-white/60 font-medium">
                  استخراج خودکار سقف و میزان اعتبار
                </span>
              </div>
              <input
                type="password"
                placeholder="rw_live_..."
                value={apiToken}
                onChange={(e) => setApiToken(e.target.value)}
                className="w-full rounded-xl glass-input px-3 py-2.5 font-mono text-xs"
                required
              />
            </div>

            <div className="rounded-xl glass-well p-3 text-xs text-white/75 flex items-start gap-2.5">
              <Shield className="h-4 w-4 text-white shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-white block mb-0.5">استخراج خودکار تمام اطلاعات از API ریلوی</span>
                اطلاعات ایمیل، نام اکانت، پلن حساب، سقف اعتبار ماهانه ($)، میزان مصرف شده و اعتبار باقی‌مانده به صورت مستقیم از API توکن ریلوی دریافت و تنظیم می‌شوند.
              </div>
            </div>

            {validationError && (
              <div className="flex items-center gap-2 rounded-xl bg-rose-500/10 border border-rose-400/40 p-2.5 text-xs text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{validationError}</span>
              </div>
            )}

            {validationSuccess && (
              <div className="flex items-center gap-2 rounded-xl bg-emerald-500/10 border border-emerald-400/40 p-2.5 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{validationSuccess}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsAdding(false)}
                className="rounded-xl border border-white/20 px-3.5 py-2 text-xs font-medium text-white/70 hover:text-white hover:border-white/40 transition"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={isValidating}
                className="flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-black hover:bg-white/90 transition disabled:opacity-50 btn-press"
              >
                {isValidating ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    اعتبارسنجی...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    ذخیره اکانت
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Filter, Search & Sort Controls Bar */}
      {accounts.length > 0 && (
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5 rounded-2xl glass-panel p-2.5">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-white/45" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="جستجو در اکانت‌ها، ایمیل، تگ..."
                className="w-full rounded-xl glass-input py-1.5 pr-8 pl-3 text-xs"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/50 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="hidden sm:flex items-center gap-1 overflow-x-auto">
              {[
                { id: 'all', label: 'همه' },
                { id: 'low-credit', label: 'کم‌اعتبار (<$0.5)' },
                { id: 'with-services', label: 'دارای سرویس' },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setStatusFilter(f.id as StatusFilter)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition border whitespace-nowrap ${
                    statusFilter === f.id
                      ? 'bg-white text-black border-white font-bold'
                      : 'border-transparent text-white/65 hover:text-white hover:bg-white/[0.08]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between md:justify-end gap-2 shrink-0">
            <div className="flex items-center gap-1.5">
              <ArrowUpDown className="h-3.5 w-3.5 text-white/50 shrink-0" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
                className="rounded-xl glass-input px-2.5 py-1 text-[11px] cursor-pointer"
              >
                <option value="highest-credit">بیشترین اعتبار</option>
                <option value="lowest-credit">کمترین اعتبار</option>
                <option value="name">نام (الفبا)</option>
                <option value="services-count">بیشترین سرویس</option>
                <option value="expiring-soon">نزدیک به انقضا</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* Empty State */}
      {accounts.length === 0 && !isAdding && (
        <div className="rounded-2xl border border-dashed border-white/25 bg-white/[0.03] p-8 text-center flex flex-col items-center justify-center backdrop-blur-xl">
          <div className="h-12 w-12 rounded-2xl bg-white/10 border border-white/25 text-white flex items-center justify-center mb-3">
            <Wallet className="h-6 w-6" />
          </div>
          <h3 className="text-sm font-bold text-white mb-1">هیچ اکانتی متصل نشده است</h3>
          <p className="text-xs text-white/60 max-w-md mb-4 leading-relaxed">
            برای آغاز مانیتورینگ نودها و استخراج خودکار سقف اعتبار و میزان مصرف، توکن API اکانت ریلوی خود را اضافه کنید.
          </p>
          <button
            onClick={() => setIsAdding(true)}
            className="flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-xs font-bold text-black hover:bg-white/90 transition"
          >
            <Plus className="h-4 w-4" />
            افزودن اولین اکانت Railway
          </button>
        </div>
      )}

      {/* No Search Results State */}
      {searchQuery && processedAccounts.length === 0 && (
        <div className="rounded-2xl border border-dashed border-white/20 bg-white/[0.02] p-8 text-center text-xs text-white/55">
          هیچ اکانتی منطبق با عبارت «{searchQuery}» پیدا نشد.
        </div>
      )}

      {/* Account Cards */}
      {processedAccounts.length > 0 && (
        <div className="space-y-3.5">
          {processedAccounts.map((acc) => {
            const isSelected = activeAccountId === acc.id;
            const isDepleted = acc.creditRemaining <= 0;
            const isLowCredit = !isDepleted && acc.creditRemaining < 0.5;
            const percentageRemaining = Math.max(0, Math.min(100, (acc.creditRemaining / (acc.creditLimit || 1)) * 100));
            const isEditingTags = editingTagsId === acc.id;

            return (
              <div
                key={acc.id}
                className={`rounded-2xl glass-panel p-4 sm:p-5 transition-all duration-200 max-w-full overflow-hidden ${
                  isSelected
                    ? isDepleted
                      ? 'border-rose-400/70 bg-rose-950/20'
                      : 'border-white/55 bg-white/[0.08]'
                    : isDepleted
                      ? 'border-rose-500/35 hover:border-rose-400/55'
                      : 'hover:border-white/35'
                }`}
              >
                <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3">

                  {/* Account details */}
                  <div className="flex items-start gap-3 min-w-0 max-w-full">
                    <div
                      className="relative flex h-10 w-10 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-2xl text-white font-bold text-base sm:text-lg border border-white/30 shadow-md"
                      style={{ backgroundColor: acc.color }}
                    >
                      {acc.name.charAt(0).toUpperCase()}
                      {isDepleted && (
                        <span className="absolute -top-1 -right-1 flex h-3 w-3">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75"></span>
                          <span className="relative inline-flex h-3 w-3 rounded-full bg-rose-500"></span>
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 max-w-full">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className={`font-extrabold text-sm sm:text-base truncate ${isDepleted ? 'text-rose-200' : 'text-white'}`}>{acc.name}</h3>
                        <span className="text-[11px] font-mono text-white/50">
                          {acc.plan}
                        </span>
                        <span className="text-white/25">·</span>
                        {isDepleted ? (
                          <span className="text-[11px] font-bold text-rose-400 flex items-center gap-1 shrink-0">
                            <AlertCircle className="h-3 w-3" />
                            اتمام موجودی
                          </span>
                        ) : isLowCredit ? (
                          <span className="text-[11px] font-medium text-amber-300 shrink-0">
                            کم‌اعتبار
                          </span>
                        ) : (
                          <span className="text-[11px] font-medium text-emerald-400 flex items-center gap-1 shrink-0">
                            <CheckCircle2 className="h-3 w-3" />
                            فعال
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-white/55 mt-1 flex-wrap">
                        <span className="font-mono text-white/80 truncate max-w-[150px] sm:max-w-none">{acc.email}</span>
                        <span className="text-white/25">·</span>
                        <span className="tabular-nums">{acc.projects.filter((p) => !p.isDeletedOnRailway && p.isExternal).reduce((s, p) => s + p.services.length, 0)} سرویس</span>
                        <span className="text-white/25">·</span>
                        <span className="font-mono text-[10px]">توکن: {acc.token.substring(0, 8)}••••</span>
                      </div>

                      {/* Tags */}
                      <div className="flex items-center gap-1.5 mt-2 flex-wrap min-w-0">
                        <Tag className="h-3 w-3 text-white/45 shrink-0" />
                        {(acc.tags || []).map((t) => (
                          <span
                            key={t}
                            className="group inline-flex items-center gap-1 rounded-lg bg-white/[0.08] border border-white/20 px-2 py-0.5 text-[10px] text-white/85"
                          >
                            <button
                              onClick={() => setSearchQuery(t)}
                              className="hover:text-white transition"
                              title={`جستجوی تگ ${t}`}
                            >
                              {t}
                            </button>
                            <button
                              onClick={() => handleRemoveTag(acc.id, t)}
                              className="opacity-50 group-hover:opacity-100 hover:text-rose-300 transition"
                              title="حذف تگ"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </span>
                        ))}

                        {isEditingTags ? (
                          <span className="inline-flex items-center gap-1">
                            <input
                              autoFocus
                              value={tagDraft}
                              onChange={(e) => setTagDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleAddTag(acc.id);
                                }
                                if (e.key === 'Escape') {
                                  setEditingTagsId(null);
                                  setTagDraft('');
                                }
                              }}
                              placeholder="تگ جدید + Enter"
                              className="w-28 rounded-lg glass-input px-2 py-0.5 text-[10px]"
                            />
                            <button
                              onClick={() => handleAddTag(acc.id)}
                              className="rounded-lg bg-white p-1 text-black hover:bg-white/90 transition"
                              title="افزودن تگ"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                            <button
                              onClick={() => {
                                setEditingTagsId(null);
                                setTagDraft('');
                              }}
                              className="rounded-lg border border-white/20 p-1 text-white/60 hover:text-white transition"
                              title="پایان ویرایش"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                            </button>
                          </span>
                        ) : (
                          <button
                            onClick={() => {
                              setEditingTagsId(acc.id);
                              setTagDraft('');
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-white/25 px-2 py-0.5 text-[10px] text-white/60 hover:text-white hover:border-white/50 transition"
                            title="ویرایش تگ‌ها"
                          >
                            <Plus className="h-2.5 w-2.5" />
                            تگ
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Balance */}
                  <div className="flex items-center gap-3 w-full md:w-auto justify-between md:justify-end border-t md:border-t-0 border-white/12 pt-2.5 md:pt-0 shrink-0">
                    <div className="text-right">
                      <div className="text-[10px] text-white/55">اعتبار باقی‌مانده:</div>
                      <div
                        className={`text-base sm:text-xl font-black font-mono tabular-nums ${
                          isDepleted ? 'text-rose-400' : isLowCredit ? 'text-amber-300' : 'text-white'
                        }`}
                      >
                        ${acc.creditRemaining.toFixed(2)}
                        <span className="text-[10px] text-white/45 font-normal mr-0.5">/ ${acc.creditLimit}</span>
                      </div>
                      <div className="text-[10px] text-white/45 font-mono tabular-nums mt-0.5">
                        مصرف شده: ${acc.creditUsed.toFixed(2)}
                      </div>
                    </div>

                    <button
                      onClick={() => setActiveAccountId(acc.id)}
                      className={`rounded-xl px-3.5 py-2 text-xs font-bold transition shrink-0 border btn-press ${
                        isSelected
                          ? 'bg-white text-black border-white shadow-[0_0_18px_rgba(255,255,255,0.2)]'
                          : 'bg-white/[0.06] border-white/20 text-white hover:bg-white/[0.14] hover:border-white/40'
                      }`}
                    >
                      {isSelected ? 'اکانت فعال' : 'انتخاب'}
                    </button>
                  </div>
                </div>

                {/* Meter Progress Bar */}
                <div className="mt-3.5 space-y-1.5">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/10 border border-white/15">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        percentageRemaining > 40
                          ? 'bg-white'
                          : percentageRemaining > 15
                          ? 'bg-amber-400'
                          : 'bg-rose-500'
                      }`}
                      style={{ width: `${percentageRemaining}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-white/55 font-mono tabular-nums">
                    <span>{percentageRemaining.toFixed(0)}% باقی‌مانده</span>
                    <span>سقف اعتبار ماهانه: ${acc.creditLimit}</span>
                  </div>
                </div>

                {/* Expiry and Region Bar */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/12 pt-3 text-[11px] text-white/60">
                  <div className="flex items-center gap-3">
                    {typeof acc.creditExpiresInDays === 'number' && (
                      <span className={`font-mono tabular-nums ${acc.creditExpiresInDays <= 3 ? 'text-rose-400 font-bold' : 'text-white/75'}`}>
                        {acc.creditExpiresInDays} روز تا انقضا
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={regionSavingId === acc.id}
                      aria-expanded={openRegionAccountId === acc.id}
                      onClick={() => {
                        setRegionErrorMsg(null);
                        setOpenRegionAccountId((prev) => (prev === acc.id ? null : acc.id));
                      }}
                      className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[11px] transition-all disabled:opacity-60 btn-press ${
                        openRegionAccountId === acc.id
                          ? 'border-white/55 bg-white/15 text-white'
                          : 'border-white/20 bg-white/[0.05] hover:border-white/40 hover:bg-white/[0.1]'
                      }`}
                    >
                      <Globe className="h-3.5 w-3.5 text-white/80 shrink-0" />
                      <span className="text-white/60 font-medium">ریجن:</span>
                      {regionSavingId === acc.id ? (
                        <span className="flex items-center gap-1 text-white text-[10px] font-mono">
                          <RefreshCw className="h-3 w-3 animate-spin text-white" />
                          <span>در حال ذخیره...</span>
                        </span>
                      ) : (
                        <>
                          <span className="text-white font-semibold">
                            {acc.preferredRegion ? regionLabel(acc.preferredRegion) : 'انتخاب ریجن'}
                          </span>
                          <ChevronDown
                            className={`h-3.5 w-3.5 text-white/60 shrink-0 transition-transform duration-200 ${
                              openRegionAccountId === acc.id ? 'rotate-180 text-white' : ''
                            }`}
                          />
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        if (confirmDeleteId === acc.id) {
                          deleteAccount(acc.id);
                          setConfirmDeleteId(null);
                        } else {
                          setConfirmDeleteId(acc.id);
                          setTimeout(() => setConfirmDeleteId((prev) => (prev === acc.id ? null : prev)), 3000);
                        }
                      }}
                      className={`text-[11px] transition ${
                        confirmDeleteId === acc.id ? 'text-rose-400 font-bold' : 'text-white/50 hover:text-rose-400'
                      }`}
                    >
                      {confirmDeleteId === acc.id ? 'تأیید حذف' : 'حذف'}
                    </button>
                  </div>
                </div>

                {/* Inline Sliding Region Drawer Bar */}
                <div
                  data-no-swipe
                  className={`grid transition-all duration-300 ease-out ${
                    openRegionAccountId === acc.id
                      ? 'grid-rows-[1fr] opacity-100 mt-3'
                      : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                  }`}
                >
                  <div className="overflow-hidden">
                    <div className="rounded-2xl glass-well p-3">
                      <div className="flex items-center justify-between gap-2 pb-2 mb-2.5 border-b border-white/15">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-white">
                          <MapPin className="h-3.5 w-3.5 text-white shrink-0" />
                          <span>انتخاب ریجن سرور (اعمال روی سرویس‌های جدید)</span>
                        </div>
                        <button
                          type="button"
                          disabled={regionSavingId === acc.id}
                          onClick={() => setOpenRegionAccountId(null)}
                          className="rounded-lg p-1 text-white/55 hover:bg-white/10 hover:text-white transition disabled:opacity-50"
                          title="بستن کشو"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {regionErrorMsg && openRegionAccountId === acc.id && (
                        <div className="mb-2.5 flex items-center gap-2 rounded-xl border border-rose-400/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300">
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          <span>{regionErrorMsg}</span>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {[
                          ...(acc.preferredRegion &&
                          !RAILWAY_REGIONS.some((r) => r.code === acc.preferredRegion)
                            ? [
                                {
                                  code: acc.preferredRegion,
                                  label: acc.preferredRegion,
                                },
                              ]
                            : []),
                          ...RAILWAY_REGIONS,
                        ].map((r) => {
                          const isCurrent = acc.preferredRegion === r.code;
                          const isSavingThis =
                            regionSavingId === acc.id && regionSavingCode === r.code;
                          const meta = REGION_META[r.code];

                          return (
                            <button
                              key={r.code}
                              type="button"
                              disabled={regionSavingId === acc.id}
                              onClick={() => handleRegionChange(acc, r.code)}
                              className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-right transition-all btn-press disabled:opacity-60 ${
                                isCurrent
                                  ? 'border-white/60 bg-white/15'
                                  : 'border-white/15 bg-white/[0.04] hover:border-white/35 hover:bg-white/[0.09]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  dir="ltr"
                                  className={`flex h-7 w-10 shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-bold uppercase border ${
                                    isCurrent
                                      ? 'bg-white text-black border-white'
                                      : 'bg-black/60 border-white/20 text-white/75'
                                  }`}
                                >
                                  {meta?.badge || r.code}
                                </span>
                                <div className="min-w-0">
                                  <div className="text-[11px] font-bold text-white truncate" dir="ltr">
                                    {r.label}
                                  </div>
                                  <div className="text-[10px] text-white/55 truncate">
                                    {meta?.subtitle || `کد: ${r.code}`}
                                  </div>
                                </div>
                              </div>

                              <div className="shrink-0">
                                {isSavingThis ? (
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-white" />
                                ) : isCurrent ? (
                                  <CheckCircle2 className="h-4 w-4 text-white" />
                                ) : null}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

              </div>
            );
          })}
        </div>
      )}

    </div>
  );
};
