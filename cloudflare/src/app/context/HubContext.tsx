// CF adapter: same context interface as the Railway version's
// HubContext, backed by the Worker's /api/state + sync endpoints.
// Differences forced by the free plan, kept honest in the UI:
//  - inactive accounts refresh via the minute cron (~8min cycle);
//    the active account syncs on open/switch when stale >30s;
//  - account tokens never reach the browser: `token` carries the
//    account id and services/railwayApi passes it to the Worker,
//    which injects the real token from D1. Copy-token fetches the
//    real value on demand from the authenticated endpoint.
import React, {
  createContext, useContext, useState, useEffect, useCallback,
  useMemo, useRef,
} from 'react';
import {
  RailwayAccount, RailwayProject, RailwayService, RailwayServiceDomain,
  AlertNotification, LogEntry, MetricDataPoint,
} from '../types';
import { apiFetch as fetch } from '../services/authApi';
import {
  restartRailwayService, redeployRailwayService, manualUpdateRailwayService,
  stopRailwayService, deleteRailwayService, deleteRailwayProject,
  getRailwayServiceMetrics,
} from '../services/railwayApi';
import type { SourceProgress } from '../components/UploadProgress';

export interface DeployJobState {
  status: 'running' | 'success' | 'error';
  phase: string;
  progress?: SourceProgress;
  repo?: string;
  domain?: string;
  serviceId?: string;
  updatedAt?: number;
}

export interface ServiceDeployState {
  status: 'running' | 'success' | 'error';
  phase: string;
  domain?: string;
  updatedAt?: number;
  railwayStatus?: string;
  startedAt?: number;
  deploymentId?: string;
  buildLogs?: string;
  stageTimestamps?: Partial<Record<DeployPhaseStep, number>>;
  finishedAt?: number;
  attempt?: number;
}

export type DeployPhaseStep = 'init' | 'build' | 'deploy' | 'post';

export function deployPhaseFor(status?: string): DeployPhaseStep | null {
  switch ((status || '').toUpperCase()) {
    case 'QUEUED': case 'WAITING': case 'INITIALIZING': case 'NEEDS_APPROVAL':
      return 'init';
    case 'BUILDING': return 'build';
    case 'DEPLOYING': return 'deploy';
    case 'SUCCESS': return 'post';
    default: return null;
  }
}

interface HubDataContextType {
  accounts: RailwayAccount[];
  activeAccount: RailwayAccount | null;
  alerts: AlertNotification[];
  isSyncingProjects: boolean;
  syncProgress: { done: number; total: number } | null;
  deployJob: DeployJobState | null;
  setDeployJob: React.Dispatch<React.SetStateAction<DeployJobState | null>>;
  serviceDeployStates: Record<string, ServiceDeployState>;
  setServiceDeployState: (serviceId: string, state: ServiceDeployState | null) => void;
  serviceHistoryMetrics: Record<string, MetricDataPoint[]>;
  serviceMetricsStatus: Record<string, 'loading' | 'ready' | 'error'>;
  refreshAccountMetrics: (
    accountId: string,
    opts?: { priorityServiceId?: string; force?: boolean },
  ) => Promise<void>;
  /** «مصرف منابع» section visibility. Hidden by default on every entry
   *  into account detail (not persisted); while hidden, NO telemetry is
   *  fetched at all — immediate fetch, 60s poll and manual refresh are
   *  all gated in refreshAccountMetrics. */
  resourcesHidden: boolean;
  setResourcesHidden: (hidden: boolean) => void;
  syncAccountProjects: (accountId?: string, opts?: { trailing?: boolean }) => Promise<void>;
  addAccount: (accountData: {
    name?: string; token: string; color?: string;
    creditLimit?: number; email?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  updateAccount: (id: string, updates: Partial<RailwayAccount>) => void;
  deleteAccount: (id: string) => void;
  deleteProject: (accountId: string, projectId: string) => Promise<{ success: boolean; error?: string }>;
  refreshAccountBalances: () => void;
  deployService: (
    accountId: string, projectId: string | null,
    serviceData: {
      name: string; templateType: string; imageOrRepo?: string;
      port?: number; envVars?: Record<string, string>; region?: string;
      railwayServiceId?: string; domains?: RailwayServiceDomain[];
    },
  ) => Promise<{ success: boolean; error?: string }>;
  restartService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  redeployService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  updateSourceService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  stopService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  startService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  deleteService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  sendCustomAlert: (
    title: string, message: string,
    severity: 'info' | 'warning' | 'critical', serviceName?: string,
  ) => Promise<void>;
  clearAlerts: () => void;
  addLog: (log: Omit<LogEntry, 'id' | 'timestamp'>) => void;
  deletedVolumeIds: string[];
  markVolumeDeleted: (volumeId: string) => void;
  allServices: RailwayService[];
  totalCreditsLimit: number;
  totalCreditsUsed: number;
  totalCreditsRemaining: number;
  healthyServicesCount: number;
  crashedServicesCount: number;
  stoppedServicesCount: number;
}

interface HubUIContextType {
  activeAccountId: string;
  setActiveAccountId: (id: string) => void;
  activeTab: 'home' | 'accounts' | 'account' | 'settings';
  setActiveTab: (tab: 'home' | 'accounts' | 'account' | 'settings') => void;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  registerBackHandler: (handler: () => boolean | void) => () => void;
  goBack: () => boolean;
  showExitToast: boolean;
  hasLowCreditAccount: boolean;
  pendingProjectId: string | null;
  setPendingProjectId: (id: string | null) => void;
}

interface HubLogsContextType {
  logs: LogEntry[];
  isStreamingLogs: boolean;
  setIsStreamingLogs: (streaming: boolean) => void;
  addLog: (log: Omit<LogEntry, 'id' | 'timestamp'>) => void;
  clearLogs: () => void;
}

type HubContextType = HubDataContextType & HubUIContextType & HubLogsContextType;

const HubDataContext = createContext<HubDataContextType | undefined>(undefined);
const HubUIContext = createContext<HubUIContextType | undefined>(undefined);
const HubLogsContext = createContext<HubLogsContextType | undefined>(undefined);

export const HUB_TABS = ['home', 'accounts', 'account', 'settings'] as const;
export type HubTab = (typeof HUB_TABS)[number];

const ACTIVE_ACCOUNT_KEY = 'railway_hub_active_account_v1';
const ACTIVE_TAB_KEY = 'railway_hub_active_tab_v1';
const DELETED_VOLUMES_KEY = 'railway_hub_deleted_volumes_v1';

const REGION_NAME_TO_CODE: Record<string, string> = {
  'US East (Virginia)': 'iad', 'US West (Oregon)': 'pdx',
  'US West (California)': 'sfo', 'EU West (Amsterdam)': 'ams',
  'Asia (Singapore)': 'sin',
};

function normalizeAccount(raw: any): RailwayAccount {
  const projects: RailwayProject[] = (Array.isArray(raw.projects) ? raw.projects : [])
    .map((p: any) => ({
      ...p,
      accountId: raw.id,
      environment: p.environment || 'production',
      isExternal: p.isExternal !== false,
      services: (Array.isArray(p.services) ? p.services : []).map((s: any) => ({
        icon: '', templateType: 'custom', imageOrRepo: '', status: 'stopped',
        cpuUsage: 0, memoryUsage: 0, memoryLimit: 512, networkIn: 0,
        networkOut: 0, uptime: '', restartsCount: 0, region: '',
        healthEndpoint: '/health', envVars: {},
        createdAt: '', updatedAt: '', historyMetrics: [],
        ...s,
        projectId: p.id, accountId: raw.id,
        port: typeof s.port === 'number' ? s.port : 0,
        domains: (Array.isArray(s.domains) ? s.domains : []).map((d: any) =>
          typeof d === 'string'
            ? { id: d, domain: d, kind: 'service' as const }
            : { kind: 'service', ...d }),
      })),
    }));
  const region = typeof raw.preferredRegion === 'string'
    ? (REGION_NAME_TO_CODE[raw.preferredRegion] || raw.preferredRegion) : '';
  return {
    ...raw,
    // Account id, not the secret: see header comment.
    token: raw.hasToken ? raw.id : '',
    plan: raw.plan || 'Free',
    currency: raw.currency || '$',
    creditLimit: raw.creditLimit || 0,
    creditUsed: raw.creditUsed || 0,
    creditRemaining: raw.creditRemaining || 0,
    hourlyBurnRate: raw.hourlyBurnRate || 0,
    status: raw.status || 'active',
    lastChecked: raw.lastSyncAt || raw.lastChecked || '',
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    pinned: Boolean(raw.pinned),
    preferredRegion: region || null,
    projects,
  } as RailwayAccount;
}

async function apiJson(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `خطا (${res.status})`);
  return data;
}

export const HubProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [accounts, setAccounts] = useState<RailwayAccount[]>([]);
  const [alerts, setAlerts] = useState<AlertNotification[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [isStreamingLogs, setIsStreamingLogs] = useState(false);
  const [isSyncingProjects, setIsSyncingProjects] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number } | null>(null);
  const [deployJob, setDeployJob] = useState<DeployJobState | null>(null);
  const [serviceDeployStates, setServiceDeployStates] =
    useState<Record<string, ServiceDeployState>>({});
  const [serviceHistoryMetrics, setServiceHistoryMetrics] =
    useState<Record<string, MetricDataPoint[]>>({});
  const [serviceMetricsStatus, setServiceMetricsStatus] =
    useState<Record<string, 'loading' | 'ready' | 'error'>>({});
  const [resourcesHidden, setResourcesHiddenState] = useState<boolean>(true);
  const resourcesHiddenRef = useRef(true);
  const setResourcesHidden = useCallback((hidden: boolean) => {
    resourcesHiddenRef.current = hidden;
    setResourcesHiddenState(hidden);
  }, []);
  const [deletedVolumeIds, setDeletedVolumeIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(DELETED_VOLUMES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
    } catch { return []; }
  });
  const [activeAccountId, setActiveAccountIdState] = useState<string>(() => {
    try { return localStorage.getItem(ACTIVE_ACCOUNT_KEY) || ''; } catch { return ''; }
  });
  const [activeTab, setActiveTabState] = useState<HubTab>(() => {
    try {
      const t = localStorage.getItem(ACTIVE_TAB_KEY);
      return (HUB_TABS as readonly string[]).includes(t || '') ? (t as HubTab) : 'home';
    } catch { return 'home'; }
  });
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null);
  const [showExitToast, setShowExitToast] = useState(false);
  const backHandlersRef = useRef<(() => boolean | void)[]>([]);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const autoSyncedRef = useRef<Map<string, number>>(new Map());
  const metricsInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const metricsFetchedAtRef = useRef<Map<string, number>>(new Map());

  const addLog = useCallback((log: Omit<LogEntry, 'id' | 'timestamp'>) => {
    setLogs((prev) => [...prev.slice(-199), {
      ...log,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
    }]);
  }, []);

  const loadState = useCallback(async (): Promise<RailwayAccount[]> => {
    const s = await apiJson('/api/state');
    const next = (Array.isArray(s.accounts) ? s.accounts : []).map(normalizeAccount);
    setAccounts(next);
    setAlerts((Array.isArray(s.alerts) ? s.alerts : []).map((a: any) => ({
      ...a,
      severity: ['info', 'warning', 'critical'].includes(a.severity) ? a.severity : 'info',
    })));
    return next;
  }, []);

  useEffect(() => {
    void loadState().catch(() => undefined);
    // Pick up cron updates while visible; 45s keeps us far below the
    // free-plan 100k requests/day budget.
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadState().catch(() => undefined);
    }, 45_000);
    const onExpired = () => window.location.reload();
    window.addEventListener('hub:session_expired', onExpired);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('hub:session_expired', onExpired);
    };
  }, [loadState]);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) || accounts[0] || null,
    [accounts, activeAccountId],
  );

  const setActiveAccountId = useCallback((id: string) => {
    setActiveAccountIdState(id);
    try { localStorage.setItem(ACTIVE_ACCOUNT_KEY, id); } catch { /* ignore */ }
  }, []);

  const setActiveTab = useCallback((tab: HubTab) => {
    setActiveTabState(tab);
    try { localStorage.setItem(ACTIVE_TAB_KEY, tab); } catch { /* ignore */ }
  }, []);

  // Per-account sync runs. A trailing request (account-detail button,
  // post-action refresh) while a sync is already in flight queues ONE
  // fresh run after it instead of sharing the older result; plain
  // requests share the in-flight run. Accounts sync independently.
  const syncRunsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const syncTrailingRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const syncOne = useCallback((id: string, opts: { trailing?: boolean } = {}): Promise<boolean> => {
    const runOnce = async (): Promise<boolean> => {
      // The Worker lease may be held by the cron: that returns skipped,
      // so wait briefly and run fresh rather than showing stale data.
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const r = await apiJson(`/api/accounts/${encodeURIComponent(id)}/sync`, { method: 'POST' });
          if (r.skipped && attempt < 3) {
            await new Promise((res) => setTimeout(res, 2500));
            continue;
          }
          await loadState();
          return Boolean(r.ok);
        } catch {
          await loadState().catch(() => undefined);
          return false;
        }
      }
      return false;
    };
    const inFlight = syncRunsRef.current.get(id);
    if (inFlight) {
      if (!opts.trailing) return inFlight;
      let queued = syncTrailingRef.current.get(id);
      if (!queued) {
        queued = inFlight.then(() => {
          syncTrailingRef.current.delete(id);
          return syncOne(id);
        });
        syncTrailingRef.current.set(id, queued);
      }
      return queued;
    }
    const run = runOnce().finally(() => {
      if (syncRunsRef.current.get(id) === run) syncRunsRef.current.delete(id);
    });
    syncRunsRef.current.set(id, run);
    return run;
  }, [loadState]);

  // Active account syncs fresh on open/switch when stale >30s.
  useEffect(() => {
    if (!activeAccount?.token) return;
    const staleMs = activeAccount.lastChecked
      ? Date.now() - new Date(activeAccount.lastChecked).getTime() : Infinity;
    const lastAuto = autoSyncedRef.current.get(activeAccount.id) || 0;
    if (staleMs > 30_000 && Date.now() - lastAuto > 30_000) {
      autoSyncedRef.current.set(activeAccount.id, Date.now());
      void syncOne(activeAccount.id);
    }
  }, [activeAccount, syncOne]);

  // Global spinner is a counter: a single-account sync and an all-accounts
  // sync run in parallel and neither clears the other's spinner.
  const syncSpinnerCountRef = useRef(0);
  const allSyncInFlightRef = useRef(false);
  const bumpSyncSpinner = useCallback((delta: number) => {
    syncSpinnerCountRef.current = Math.max(0, syncSpinnerCountRef.current + delta);
    setIsSyncingProjects(syncSpinnerCountRef.current > 0);
  }, []);

  const syncAccountProjects = useCallback(
    async (accountId?: string, opts?: { trailing?: boolean }) => {
      if (!accountId || accountId === 'all') {
        const ids = accountsRef.current.filter((a) => a.token).map((a) => a.id);
        if (!ids.length || allSyncInFlightRef.current) return;
        allSyncInFlightRef.current = true;
        const activeId = activeAccount?.id;
        const ordered = [...ids].sort((a, b) =>
          (a === activeId ? -1 : 0) - (b === activeId ? -1 : 0));
        bumpSyncSpinner(1);
        setSyncProgress({ done: 0, total: ids.length });
        let done = 0;
        try {
          for (let i = 0; i < ordered.length; i += 5) {
            const chunk = ordered.slice(i, i + 5);
            const r = await apiJson('/api/sync/batch', {
              method: 'POST', body: JSON.stringify({ ids: chunk }),
            });
            done += Array.isArray(r.results) ? r.results.length : chunk.length;
            setSyncProgress({ done, total: ids.length });
            await loadState();
          }
          addLog({
            level: 'info', serviceName: 'Hub',
            message: `[SYNC] همه اکانت‌ها به‌روزرسانی شدند (${ids.length})`,
          });
        } catch (e) {
          addLog({
            level: 'error', serviceName: 'Hub',
            message: `[SYNC] ${e instanceof Error ? e.message : 'به‌روزرسانی ناموفق بود'}`,
          });
        } finally {
          allSyncInFlightRef.current = false;
          bumpSyncSpinner(-1);
          setSyncProgress(null);
        }
        return;
      }
      bumpSyncSpinner(1);
      try { await syncOne(accountId, { trailing: opts?.trailing }); }
      finally { bumpSyncSpinner(-1); }
    },
    [activeAccount?.id, addLog, bumpSyncSpinner, loadState, syncOne],
  );

  const refreshAccountBalances = useCallback(() => {
    void syncAccountProjects('all');
  }, [syncAccountProjects]);

  const addAccount = useCallback(async (accountData: {
    name?: string; token: string; color?: string;
    creditLimit?: number; email?: string;
  }) => {
    try {
      const r = await apiJson('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: accountData.name || '',
          email: accountData.email || '',
          token: accountData.token,
          color: accountData.color,
        }),
      });
      await loadState();
      if (r?.account?.id) setActiveAccountId(r.account.id);
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : 'افزودن اکانت ناموفق بود' };
    }
  }, [loadState, setActiveAccountId]);

  const updateAccount = useCallback((id: string, updates: Partial<RailwayAccount>) => {
    setAccounts((prev) => prev.map((a) => (a.id === id ? { ...a, ...updates } : a)));
    const patch: Record<string, unknown> = {};
    if (updates.tags !== undefined) patch.tags = updates.tags;
    if (updates.pinned !== undefined) patch.pinned = updates.pinned;
    if (updates.email !== undefined) patch.email = updates.email;
    if (updates.color !== undefined) patch.color = updates.color;
    if (Object.keys(patch).length) {
      void apiJson(`/api/accounts/${encodeURIComponent(id)}`, {
        method: 'PATCH', body: JSON.stringify(patch),
      }).catch(() => { void loadState().catch(() => undefined); });
    }
  }, [loadState]);

  const deleteAccount = useCallback((id: string) => {
    setAccounts((prev) => prev.filter((a) => a.id !== id));
    void apiJson(`/api/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' })
      .then(() => loadState())
      .catch(() => loadState().catch(() => undefined));
  }, [loadState]);

  const deleteProject = useCallback(async (accountId: string, projectId: string) => {
    const r = await deleteRailwayProject(accountId, projectId);
    await loadState().catch(() => undefined);
    const error = r?.error || r?.errors?.[0]?.message;
    return error ? { success: false, error } : { success: true };
  }, [loadState]);

  const findService = useCallback((serviceId: string) => {
    for (const acc of accountsRef.current) {
      for (const proj of acc.projects || []) {
        const srv = (proj.services || []).find((s) => s.id === serviceId);
        if (srv) return { acc, proj, srv };
      }
    }
    return null;
  }, []);

  const serviceAction = useCallback(async (
    serviceId: string,
    fn: (p: { token: string; projectId: string; serviceId: string; environmentId?: string }) => Promise<any>,
  ) => {
    const found = findService(serviceId);
    if (!found) return { success: false, error: 'سرویس پیدا نشد' };
    const r = await fn({
      token: found.acc.id,
      projectId: found.proj.id,
      serviceId,
      environmentId: found.proj.defaultEnvironmentId || undefined,
    });
    await loadState().catch(() => undefined);
    const error = r?.error || r?.errors?.[0]?.message;
    return error ? { success: false, error } : { success: true };
  }, [findService, loadState]);

  const restartService = useCallback(
    (id: string) => serviceAction(id, restartRailwayService), [serviceAction]);
  const redeployService = useCallback(
    (id: string) => serviceAction(id, redeployRailwayService), [serviceAction]);
  const updateSourceService = useCallback(
    (id: string) => serviceAction(id, manualUpdateRailwayService), [serviceAction]);
  const stopService = useCallback(
    (id: string) => serviceAction(id, stopRailwayService), [serviceAction]);
  // Wake = redeploy the stopped deployment (same as the Railway version).
  const startService = useCallback(
    (id: string) => serviceAction(id, redeployRailwayService), [serviceAction]);
  const deleteService = useCallback(async (serviceId: string) => {
    const found = findService(serviceId);
    if (!found) return { success: false, error: 'سرویس پیدا نشد' };
    const r = await deleteRailwayService({
      token: found.acc.id, serviceId,
      environmentId: found.proj.defaultEnvironmentId || undefined,
    });
    await loadState().catch(() => undefined);
    const error = r?.error || r?.errors?.[0]?.message;
    return error ? { success: false, error } : { success: true };
  }, [findService, loadState]);

  const deployService = useCallback(async (
    accountId: string, projectId: string | null,
    serviceData: {
      name: string; templateType: string; imageOrRepo?: string;
      port?: number; envVars?: Record<string, string>; region?: string;
      railwayServiceId?: string; domains?: RailwayServiceDomain[];
    },
  ) => {
    // The real deploy already happened through railwayApi; reflect it.
    const next = await loadState().catch(() => null);
    const acc = next?.find((a) => a.id === accountId);
    const exists = acc?.projects.some((p) =>
      p.services.some((s) => s.id === serviceData.railwayServiceId));
    if (!exists && serviceData.railwayServiceId && projectId) {
      setAccounts((prev) => prev.map((a) => {
        if (a.id !== accountId) return a;
        return {
          ...a,
          projects: a.projects.map((p) => {
            if (p.id !== projectId) return p;
            const srv: RailwayService = {
              id: serviceData.railwayServiceId!,
              projectId, accountId,
              name: serviceData.name, icon: '',
              templateType: serviceData.templateType === 'docker' ? 'docker' : 'custom',
              imageOrRepo: serviceData.imageOrRepo || '',
              status: 'deploying', cpuUsage: 0, memoryUsage: 0, memoryLimit: 512,
              networkIn: 0, networkOut: 0, uptime: '', restartsCount: 0,
              region: serviceData.region || '', port: serviceData.port || 0,
              healthEndpoint: '/health', domains: serviceData.domains || [],
              envVars: {}, createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(), historyMetrics: [],
            };
            return { ...p, services: [...p.services, srv] };
          }),
        };
      }));
    }
    return { success: true };
  }, [loadState]);

  const sendCustomAlert = useCallback(async (
    title: string, message: string,
    severity: 'info' | 'warning' | 'critical', serviceName?: string,
  ) => {
    setAlerts((prev) => [{
      id: `local-${Date.now()}`,
      timestamp: new Date().toISOString(),
      title, message, severity,
      accountId: activeAccount?.id || '',
      accountName: activeAccount?.name || '',
      serviceName,
    }, ...prev].slice(0, 200));
    addLog({
      level: severity === 'critical' ? 'error' : severity === 'warning' ? 'warn' : 'info',
      serviceName: serviceName || 'Hub',
      message: `${title} — ${message}`,
    });
  }, [activeAccount?.id, activeAccount?.name, addLog]);

  const clearAlerts = useCallback(() => setAlerts([]), []);

  const markVolumeDeleted = useCallback((volumeId: string) => {
    setDeletedVolumeIds((prev) => {
      if (prev.includes(volumeId)) return prev;
      const next = [...prev, volumeId].slice(-200);
      try { localStorage.setItem(DELETED_VOLUMES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const setServiceDeployState = useCallback(
    (serviceId: string, state: ServiceDeployState | null) => {
      setServiceDeployStates((prev) => {
        if (!state) {
          if (!(serviceId in prev)) return prev;
          const next = { ...prev };
          delete next[serviceId];
          return next;
        }
        return { ...prev, [serviceId]: { ...state, updatedAt: Date.now() } };
      });
    }, []);

  const refreshAccountMetrics = useCallback(async (
    accountId: string,
    opts?: { priorityServiceId?: string; force?: boolean },
  ) => {
    // Hidden «مصرف منابع» = zero telemetry calls: every fetch path
    // (account-open immediate fetch, 60s poll, section effect, manual
    // refresh button) funnels through here.
    if (resourcesHiddenRef.current) return;
    const acc = accountsRef.current.find((a) => a.id === accountId);
    if (!acc) return;
    const targets: { projectId: string; envId: string; srvId: string }[] = [];
    for (const proj of acc.projects || []) {
      if (proj.isDeletedOnRailway) continue;
      for (const srv of proj.services || []) {
        if (srv.status !== 'healthy' && srv.id !== opts?.priorityServiceId) continue;
        targets.push({
          projectId: proj.id,
          envId: proj.defaultEnvironmentId || '',
          srvId: srv.id,
        });
      }
    }
    targets.sort((a, b) =>
      (a.srvId === opts?.priorityServiceId ? -1 : 0) -
      (b.srvId === opts?.priorityServiceId ? -1 : 0));

    const fetchOne = (t: { projectId: string; envId: string; srvId: string }) => {
      const existing = metricsInFlightRef.current.get(t.srvId);
      if (existing) return existing;
      const fetchedAt = metricsFetchedAtRef.current.get(t.srvId) || 0;
      if (!opts?.force && Date.now() - fetchedAt < 45_000) return Promise.resolve();
      const run = (async () => {
        setServiceMetricsStatus((prev) =>
          prev[t.srvId] === 'loading' ? prev : { ...prev, [t.srvId]: 'loading' });
        try {
          const endDate = new Date();
          const startDate = new Date(endDate.getTime() - 30 * 60 * 1000);
          const res = await getRailwayServiceMetrics({
            token: accountId,
            measurements: [
              'CPU_USAGE', 'CPU_LIMIT', 'MEMORY_USAGE_GB',
              'MEMORY_LIMIT_GB', 'NETWORK_RX_GB', 'NETWORK_TX_GB',
            ],
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString(),
            serviceId: t.srvId,
            projectId: t.projectId,
            environmentId: t.envId || undefined,
            sampleRateSeconds: 120,
            priority: t.srvId === opts?.priorityServiceId,
          });
          const rows = res?.data?.metrics;
          if (!Array.isArray(rows)) throw new Error('metrics unavailable');
          metricsFetchedAtRef.current.set(t.srvId, Date.now());
          const toMs = (ts: number) => (ts > 1e12 ? ts : ts * 1000);
          const series = (m: string): { ts: number; value: number }[] => {
            const row = rows.find((r: any) => r?.measurement === m);
            const values = Array.isArray(row?.values) ? row.values : [];
            return values
              .filter((v: any) => Number.isFinite(v?.ts) && Number.isFinite(v?.value))
              .map((v: any) => ({ ts: toMs(v.ts), value: v.value as number }))
              .sort((a: any, b: any) => a.ts - b.ts);
          };
          const cpuVals = series('CPU_USAGE');
          const cpuLimitVals = series('CPU_LIMIT');
          const memVals = series('MEMORY_USAGE_GB');
          const rxVals = series('NETWORK_RX_GB');
          const txVals = series('NETWORK_TX_GB');
          const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString('en-US', {
            hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
          });
          const toPct = (usage: number, limit: number | null) => {
            const pct = limit !== null && limit > 0
              ? (usage / limit) * 100
              : usage <= 1.5 ? usage * 100 : usage;
            return Math.max(0, Math.min(100, Math.round(pct * 100) / 100));
          };
          const makeCursor = (arr: { ts: number; value: number }[]) => {
            let i = -1;
            return (ts: number) => {
              while (i + 1 < arr.length && arr[i + 1].ts <= ts) i += 1;
              return { cur: i >= 0 ? arr[i] : arr[0], prev: i > 0 ? arr[i - 1] : undefined };
            };
          };
          const cpuAt = makeCursor(cpuVals);
          const cpuLimitAt = makeCursor(cpuLimitVals);
          const memAt = makeCursor(memVals);
          const rxAt = makeCursor(rxVals);
          const txAt = makeCursor(txVals);
          const lastCpuLimit = cpuLimitVals.length
            ? cpuLimitVals[cpuLimitVals.length - 1].value : null;
          const rateKBs = (
            cur?: { ts: number; value: number }, prev?: { ts: number; value: number },
          ) => {
            if (!cur || !prev || cur.ts <= prev.ts) return 0;
            const deltaGB = cur.value - prev.value;
            if (deltaGB <= 0) return 0;
            return Math.round(((deltaGB * 1024 * 1024) / ((cur.ts - prev.ts) / 1000)) * 10) / 10;
          };
          const tsList = [...new Set([
            ...cpuVals.map((v) => v.ts), ...memVals.map((v) => v.ts),
          ])].sort((a, b) => a - b).slice(-30);
          const history: MetricDataPoint[] = tsList.map((ts) => {
            const cpu = cpuAt(ts).cur;
            const lim = cpuLimitAt(ts).cur?.value ?? lastCpuLimit;
            const mem = memAt(ts).cur;
            const rx = rxAt(ts);
            const tx = txAt(ts);
            return {
              time: fmtTime(ts),
              cpu: cpu ? toPct(cpu.value, lim) : 0,
              memory: mem ? Math.round(mem.value * 1024) : 0,
              networkIn: rateKBs(rx.cur, rx.prev),
              networkOut: rateKBs(tx.cur, tx.prev),
              requests: 0,
            };
          });
          if (history.length > 0) {
            setServiceHistoryMetrics((prev) => ({ ...prev, [t.srvId]: history }));
          }
          setServiceMetricsStatus((prev) => ({ ...prev, [t.srvId]: 'ready' }));
        } catch {
          setServiceMetricsStatus((prev) => ({ ...prev, [t.srvId]: 'error' }));
        } finally {
          metricsInFlightRef.current.delete(t.srvId);
        }
      })();
      metricsInFlightRef.current.set(t.srvId, run);
      return run;
    };

    await Promise.all(targets.map(fetchOne));
  }, []);

  // 60s visibility-gated telemetry poll, only while «مصرف منابع» is
  // shown; hiding it (or switching account, which re-hides) stops it.
  useEffect(() => {
    if (resourcesHidden || !activeAccount?.id) return;
    const accountId = activeAccount.id;
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshAccountMetrics(accountId);
      }
    }, 60_000);
    return () => window.clearInterval(t);
  }, [resourcesHidden, activeAccount?.id, refreshAccountMetrics]);

  const registerBackHandler = useCallback((handler: () => boolean | void) => {
    backHandlersRef.current.push(handler);
    return () => {
      backHandlersRef.current = backHandlersRef.current.filter((h) => h !== handler);
    };
  }, []);

  const goBack = useCallback(() => {
    const handlers = backHandlersRef.current;
    for (let i = handlers.length - 1; i >= 0; i--) {
      if (handlers[i]() !== false) return true;
    }
    return false;
  }, []);

  // Android/PWA back button: close sheets first, then exit toast.
  useEffect(() => {
    window.history.pushState({ hub: true }, '');
    let lastBack = 0;
    const onPop = () => {
      if (goBack()) {
        window.history.pushState({ hub: true }, '');
        return;
      }
      const now = Date.now();
      if (now - lastBack < 2000) return; // let it exit
      lastBack = now;
      setShowExitToast(true);
      window.setTimeout(() => setShowExitToast(false), 2000);
      window.history.pushState({ hub: true }, '');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [goBack]);

  const allServices = useMemo(
    () => accounts.flatMap((a) => (a.projects || [])
      .filter((p) => !p.isDeletedOnRailway)
      .flatMap((p) => p.services || [])),
    [accounts],
  );

  const dataValue: HubDataContextType = {
    accounts, activeAccount, alerts,
    isSyncingProjects, syncProgress,
    deployJob, setDeployJob,
    serviceDeployStates, setServiceDeployState,
    serviceHistoryMetrics, serviceMetricsStatus, refreshAccountMetrics,
    resourcesHidden, setResourcesHidden,
    syncAccountProjects, addAccount, updateAccount, deleteAccount,
    deleteProject, refreshAccountBalances, deployService,
    restartService, redeployService, updateSourceService,
    stopService, startService, deleteService,
    sendCustomAlert, clearAlerts, addLog,
    deletedVolumeIds, markVolumeDeleted,
    allServices,
    totalCreditsLimit: accounts.reduce((s, a) => s + a.creditLimit, 0),
    totalCreditsUsed: accounts.reduce((s, a) => s + a.creditUsed, 0),
    totalCreditsRemaining: accounts.reduce((s, a) => s + a.creditRemaining, 0),
    healthyServicesCount: allServices.filter((s) => s.status === 'healthy').length,
    crashedServicesCount: allServices.filter((s) => s.status === 'crashed').length,
    stoppedServicesCount: allServices.filter((s) => s.status === 'stopped').length,
  };

  const uiValue: HubUIContextType = {
    activeAccountId: activeAccount?.id || '',
    setActiveAccountId,
    activeTab, setActiveTab,
    theme: 'dark',
    toggleTheme: () => undefined,
    registerBackHandler, goBack, showExitToast,
    hasLowCreditAccount: accounts.some((a) => a.creditRemaining < 0.5),
    pendingProjectId, setPendingProjectId,
  };

  const logsValue: HubLogsContextType = {
    logs, isStreamingLogs, setIsStreamingLogs, addLog,
    clearLogs: () => setLogs([]),
  };

  return (
    <HubDataContext.Provider value={dataValue}>
      <HubUIContext.Provider value={uiValue}>
        <HubLogsContext.Provider value={logsValue}>
          {children}
        </HubLogsContext.Provider>
      </HubUIContext.Provider>
    </HubDataContext.Provider>
  );
};

export const useHubData = () => {
  const ctx = useContext(HubDataContext);
  if (!ctx) throw new Error('useHubData outside HubProvider');
  return ctx;
};

export const useHubUI = () => {
  const ctx = useContext(HubUIContext);
  if (!ctx) throw new Error('useHubUI outside HubProvider');
  return ctx;
};

export const useHubLogs = () => {
  const ctx = useContext(HubLogsContext);
  if (!ctx) throw new Error('useHubLogs outside HubProvider');
  return ctx;
};

export const useHub = (): HubContextType => ({
  ...useHubData(), ...useHubUI(), ...useHubLogs(),
});

export function useBackHandler(isOpen: boolean, onClose: () => void) {
  const { registerBackHandler } = useHubUI();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!isOpen) return;
    return registerBackHandler(() => { closeRef.current(); });
  }, [isOpen, registerBackHandler]);
}
