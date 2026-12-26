import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  RailwayAccount,
  RailwayProject,
  RailwayService,
  RailwayServiceDomain,
  AlertNotification,
  LogEntry,
  MetricDataPoint,
  ServiceStatus,
} from '../types';
import { INITIAL_ACCOUNTS, INITIAL_LOGS } from '../constants/initialData';
import { validateRailwayToken, syncRailwayProjects, deleteRailwayProject, restartRailwayService, redeployRailwayService, manualUpdateRailwayService, stopRailwayService, deleteRailwayService, getRailwayServiceMetrics, getRailwayDeployments, getRailwayBuildLogs } from '../services/railwayApi';
import { extractApiError } from '../utils/githubRepo';
import { BoundedPool } from '../utils/concurrency';
import { startVisibilityGatedPoll, saveDelayMs } from '../utils/polling';
import { ParallelSyncScheduler, SyncGate } from '../utils/parallelSync';
import { apiFetch as fetch } from '../services/authApi';
import { notifyTelegram } from '../services/telegramApi';

/** Global deploy-progress snapshot so the status survives closing DeployModal. */
export interface DeployJobState {
  status: 'running' | 'success' | 'error';
  phase: string;
  /** Live source-upload progress for the banner bar (reading/bundling/
   *  uploading/forwarding/building). Cleared when the job settles. */
  progress?: import('../components/UploadProgress').SourceProgress;
  repo?: string;
  domain?: string;
  /** Railway serviceId the job is about. */
  serviceId?: string;
  /** Stamped by setDeployJob — used to expire banners that can no longer update. */
  updatedAt?: number;
}

export interface ServiceDeployState {
  status: 'running' | 'success' | 'error';
  phase: string;
  domain?: string;
  updatedAt?: number;
  /** Real Railway deployment status right now (BUILDING / DEPLOYING / ...),
   *  refreshed on the card while the build is live. */
  railwayStatus?: string;
  /** When this build started — lets the card show elapsed time. */
  startedAt?: number;
  /** Railway deployment the logs belong to. */
  deploymentId?: string;
  /** Build log text, filled when the build fails so the reason survives the
   *  header banner expiring. */
  buildLogs?: string;
  /** When each stage was first seen, so the card can show per-stage durations
   *  the way Railway's deployment panel does. */
  stageTimestamps?: Partial<Record<DeployPhaseStep, number>>;
  /** Epoch ms when Railway reported the terminal state. */
  finishedAt?: number;
  /** 1-based attempt number when Railway retries the same deployment. */
  attempt?: number;
}

/** Persian label for each Railway build stage (mirrors NodesView's copy). */
const RAILWAY_STAGE_LABELS: Record<string, string> = {
  QUEUED: 'در صف بیلد',
  WAITING: 'در انتظار شروع',
  INITIALIZING: 'آماده‌سازی بیلد',
  BUILDING: 'در حال بیلد',
  DEPLOYING: 'در حال انتشار',
  NEEDS_APPROVAL: 'نیازمند تأیید',
  REMOVING: 'در حال حذف',
  SUCCESS: 'منتشر شد',
  FAILED: 'بیلد شکست خورد',
  CRASHED: 'اجرا کرش کرد',
};

/** The four stages Railway's own deployment panel shows, in order. The phase
 *  is derived from the raw status, which is the only stage signal the API
 *  gives us between INITIALIZING and a finished build. */
export type DeployPhaseStep = 'init' | 'build' | 'deploy' | 'post';

export function deployPhaseFor(status?: string): DeployPhaseStep | null {
  switch ((status || '').toUpperCase()) {
    case 'QUEUED':
    case 'WAITING':
    case 'INITIALIZING':
    case 'NEEDS_APPROVAL':
      return 'init';
    case 'BUILDING':
      return 'build';
    case 'DEPLOYING':
      return 'deploy';
    case 'SUCCESS':
      return 'post';
    default:
      return null;
  }
}

/** Railway statuses that mean "a build/deploy is still in progress". */
const LIVE_DEPLOY_STATUSES = new Set([
  'QUEUED',
  'WAITING',
  'INITIALIZING',
  'BUILDING',
  'DEPLOYING',
  'NEEDS_APPROVAL',
  'REMOVING',
]);

/** True once Railway's deployment for this service has reached a final state —
 *  any "still building" marker for it is stale by definition. */
function isDeploymentSettled(srv: RailwayService): boolean {
  const status = (srv.deploymentStatus || '').toUpperCase();
  // A build that is running outranks the old deployment's stopped flag: after
  // a failure the previous deployment stays stopped while the retry builds,
  // and treating that as settled deleted the live state on every poll.
  if (LIVE_DEPLOY_STATUSES.has(status)) return false;
  if (srv.deploymentStopped) return true;
  return status === 'SUCCESS' || status === 'FAILED' || status === 'CRASHED' || status === 'REMOVED';
}

/** Shallow equality for deploy states, ignoring the updatedAt stamp and
 *  comparing stageTimestamps by value. Used to skip the localStorage
 *  write + re-render when the live-deploy poll reports no change. */
function deployStateUnchanged(a: ServiceDeployState, b: ServiceDeployState): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (key === 'updatedAt') continue;
    const av = (a as unknown as Record<string, unknown>)[key];
    const bv = (b as unknown as Record<string, unknown>)[key];
    if (key === 'stageTimestamps') {
      const at = (av || {}) as Record<string, unknown>;
      const bt = (bv || {}) as Record<string, unknown>;
      const stageKeys = new Set([...Object.keys(at), ...Object.keys(bt)]);
      for (const sk of stageKeys) {
        if (at[sk] !== bt[sk]) return false;
      }
      continue;
    }
    if (av !== bv) return false;
  }
  return true;
}

/** Fingerprint of the persistable state, ignoring fields that must never
 *  trigger a save by themselves: `historyMetrics` (live telemetry, kept in
 *  non-persisted state), `lastChecked` (a sync timestamp), `envVars`
 *  (variable values are fetched lazily and never persisted) and the
 *  transient stale-section flags. Two states
 *  with the same fingerprint are identical as far as the server is
 *  concerned, so no PUT is needed. */
export function stateFingerprint(accounts: RailwayAccount[], alerts: AlertNotification[]): string {
  return JSON.stringify({ accounts, alerts }, (key, value) =>
    key === 'historyMetrics' || key === 'lastChecked' || key === 'envVars' ||
    key === 'domainsStale' || key === 'deploymentsStale'
      ? undefined
      : value
  );
}

export function accountFingerprint(account: RailwayAccount): string {
  return JSON.stringify(account, (key, value) =>
    key === 'historyMetrics' || key === 'lastChecked' || key === 'envVars' ||
    key === 'domainsStale' || key === 'deploymentsStale'
      ? undefined
      : value
  );
}

/** Remove historyMetrics from accounts (old persisted state may contain it)
 *  and collect it into the non-persisted per-service map, so telemetry
 *  history survives the move without being written back to the server. */
export function extractHistoryMetrics(accounts: RailwayAccount[]): {
  accounts: RailwayAccount[];
  history: Record<string, MetricDataPoint[]>;
} {
  const history: Record<string, MetricDataPoint[]> = {};
  let changed = false;
  const nextAccounts = accounts.map((acc) => {
    let accChanged = false;
    const projects = (acc.projects || []).map((proj) => {
      let projChanged = false;
      const services = (proj.services || []).map((srv) => {
        let next = srv;
        if (Array.isArray(srv.historyMetrics) && srv.historyMetrics.length > 0) {
          history[srv.id] = srv.historyMetrics;
          projChanged = true;
          // Keep the field present-but-empty for type/UI compatibility; the
          // real series lives in serviceHistoryMetrics state.
          next = { ...next, historyMetrics: [] };
        }
        // Legacy persisted envVars: variable values are lazy now and must
        // never be re-PUT; drop them on load (server strips them too).
        if (srv.envVars && Object.keys(srv.envVars).length > 0) {
          projChanged = true;
          next = { ...next, envVars: {} };
        }
        return next;
      });
      if (projChanged) {
        accChanged = true;
        return { ...proj, services };
      }
      return proj;
    });
    if (accChanged) {
      changed = true;
      return { ...acc, projects };
    }
    return acc;
  });
  return { accounts: changed ? nextAccounts : accounts, history };
}

/** Accounts as sent to the server: historyMetrics stripped entirely,
 *  envVars emptied (values are lazy-fetched, never persisted) and transient
 *  stale-section flags removed. */
export function stripForPersist(accounts: RailwayAccount[]): RailwayAccount[] {
  return accounts.map((acc) => ({
    ...acc,
    projects: (acc.projects || []).map((proj) => ({
      ...proj,
      services: (proj.services || []).map((srv) => {
        const {
          historyMetrics: _ignored,
          domainsStale: _domainsStale,
          deploymentsStale: _deploymentsStale,
          ...rest
        } = srv;
        return { ...rest, envVars: {} } as RailwayService;
      }),
    })),
  }));
}

/**
 * The hub state is split into three contexts so a change in one slice does
 * not re-render consumers of the others:
 *  - data: accounts/services/deploy state + actions (changes on sync)
 *  - ui:   tab/account selection, theme, back-button stack (changes rarely)
 *  - logs: the live log buffer (appends every few seconds while streaming)
 * `addLog` is also exposed from the data slice: it is a stable callback, and
 * components that only *write* logs must not subscribe to the log buffer.
 */
interface HubDataContextType {
  accounts: RailwayAccount[];
  activeAccount: RailwayAccount | null;
  alerts: AlertNotification[];
  isSyncingProjects: boolean;
  /** Manual full-refresh progress (accounts done / total), null when idle. */
  syncProgress: { done: number; total: number } | null;
  deployJob: DeployJobState | null;
  setDeployJob: React.Dispatch<React.SetStateAction<DeployJobState | null>>;
  serviceDeployStates: Record<string, ServiceDeployState>;
  setServiceDeployState: (serviceId: string, state: ServiceDeployState | null) => void;
  /** Live per-service telemetry history. Deliberately NOT part of persisted
   *  accounts: writing it there forced a full-state PUT every metrics tick. */
  serviceHistoryMetrics: Record<string, MetricDataPoint[]>;
  /** Per-service telemetry fetch state, so the resources section can show a
   *  skeleton instantly and an honest empty/error state per metric instead
   *  of a blank chart while waiting for the 60s poll. */
  serviceMetricsStatus: Record<string, 'loading' | 'ready' | 'error'>;
  /** Fetch telemetry for one account's healthy services right now (priority
   *  service first, the rest in parallel). Deduped per service and skipped
   *  when data is <45s old unless force. */
  refreshAccountMetrics: (
    accountId: string,
    opts?: { priorityServiceId?: string; force?: boolean }
  ) => Promise<void>;
  /** «مصرف منابع» section visibility. Hidden by default on every entry
   *  into account detail (not persisted); while hidden, NO telemetry is
   *  fetched at all — immediate fetch, 60s poll and manual refresh are
   *  all gated in refreshAccountMetrics. */
  resourcesHidden: boolean;
  setResourcesHidden: (hidden: boolean) => void;

  // Account Actions
  /** Manual sync. Shares an in-flight sync of the same account instead of
   *  duplicating it; pass trailing:true after a mutating action (deploy,
   *  delete) so a sync that started before the action is followed by one
   *  more that is guaranteed to see its result. */
  syncAccountProjects: (accountId?: string, opts?: { trailing?: boolean }) => Promise<void>;
  addAccount: (accountData: {
    name?: string;
    token: string;
    color?: string;
    creditLimit?: number;
    email?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  updateAccount: (id: string, updates: Partial<RailwayAccount>) => void;
  deleteAccount: (id: string) => void;
  deleteProject: (accountId: string, projectId: string) => Promise<{ success: boolean; error?: string }>;
  refreshAccountBalances: () => void;
  
  // Service & Deployment Actions
  deployService: (
    accountId: string,
    projectId: string | null,
    serviceData: {
      name: string;
      templateType: string;
      imageOrRepo?: string;
      port?: number;
      envVars?: Record<string, string>;
      region?: string;
      railwayServiceId?: string;
      domains?: RailwayServiceDomain[];
    }
  ) => Promise<{ success: boolean; error?: string }>;
  restartService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  redeployService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  updateSourceService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  stopService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  startService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  deleteService: (serviceId: string) => Promise<{ success: boolean; error?: string }>;
  
  // In-app Alerts
  sendCustomAlert: (
    title: string,
    message: string,
    severity: 'info' | 'warning' | 'critical',
    serviceName?: string
  ) => Promise<void>;
  clearAlerts: () => void;
  
  // Logs & Live Feed
  addLog: (log: Omit<LogEntry, 'id' | 'timestamp'>) => void;
  /** Volume ids this app deleted — Railway's `project.volumes` still lists them. */
  deletedVolumeIds: string[];
  markVolumeDeleted: (volumeId: string) => void;
  
  // Aggregate Metrics & Stats
  allServices: RailwayService[];
  totalCreditsLimit: number;
  totalCreditsUsed: number;
  totalCreditsRemaining: number;
  healthyServicesCount: number;
  crashedServicesCount: number;
  stoppedServicesCount: number;
}

interface HubUIContextType {
  activeAccountId: string; // specific account id ('' until accounts load)
  setActiveAccountId: (id: string) => void;
  activeTab: 'home' | 'accounts' | 'account' | 'settings';
  setActiveTab: (tab: 'home' | 'accounts' | 'account' | 'settings') => void;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  // Mobile Back Button Navigation
  registerBackHandler: (handler: () => boolean | void) => () => void;
  goBack: () => boolean;
  showExitToast: boolean;
  /** Derived badge flag for the mobile tab bar, kept here (a boolean that
   *  flips rarely) so the tab bar need not subscribe to account syncs. */
  hasLowCreditAccount: boolean;
  /** Deep-link target: Home project cards set this; NodesView selects the
   *  project as soon as it appears in its list, then clears it. */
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

const DEPLOY_JOB_STORAGE_KEY = 'railway_hub_deploy_job_v1';
const THEME_STORAGE_KEY = 'railway_hub_theme_v4';
/** Reload persistence: which account / tab the user was last on. */
const ACTIVE_ACCOUNT_STORAGE_KEY = 'railway_hub_active_account_v1';
const ACTIVE_TAB_STORAGE_KEY = 'railway_hub_active_tab_v1';
/** Volumes deleted from this app. Railway keeps returning them from
 *  `project.volumes` forever (Volume has no deletedAt), so the hub has to
 *  remember what it removed instead of trusting that query alone. */
const DELETED_VOLUME_STORAGE_KEY = 'railway_hub_deleted_volumes_v1';
/** How long a FINISHED deploy banner/strip stays on screen before it goes. */
const DEPLOY_DONE_TTL_MS = 10_000;
/** The card's live status must outlive a successful build by a beat, or the
 *  final "deployed" state would vanish the moment it is set. */
const SERVICE_DEPLOY_DONE_TTL_MS = 60_000;
/** A "running" job nobody can finish any more (tab closed mid-build) expires. */
const DEPLOY_JOB_MAX_RUNNING_MS = 30 * 60_000;
const SERVICE_DEPLOY_MAX_RUNNING_MS = 60 * 60_000;
export const HUB_TABS = ['home', 'accounts', 'account', 'settings'] as const;
/** Pre-redesign tab ids persisted in localStorage map onto the new sections. */
const LEGACY_TAB_MAP: Record<string, HubTab> = {
  dashboard: 'home',
  nodes: 'account',
  alerts: 'home',
  // Standalone resource-usage section removed: it lives in the account page.
  metrics: 'account',
};
export type HubTab = (typeof HUB_TABS)[number];

export const HubProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // 1. Accounts State (loaded from server after auth)
  const [accounts, setAccounts] = useState<RailwayAccount[]>(INITIAL_ACCOUNTS);
  const [serviceHistoryMetrics, setServiceHistoryMetrics] = useState<
    Record<string, MetricDataPoint[]>
  >({});
  const [serviceMetricsStatus, setServiceMetricsStatus] = useState<
    Record<string, 'loading' | 'ready' | 'error'>
  >({});
  // Hidden by default; AccountDetail re-hides it on every entry/account
  // switch, so telemetry only loads when the user explicitly shows it.
  const [resourcesHidden, setResourcesHiddenState] = useState<boolean>(true);
  const resourcesHiddenRef = useRef(true);
  const setResourcesHidden = useCallback((hidden: boolean) => {
    resourcesHiddenRef.current = hidden;
    setResourcesHiddenState(hidden);
  }, []);

  // Both selections restore from localStorage so a refresh lands the user back
  // on the account/tab they were on. A stale account id (deleted account) is
  // corrected by the "keep one real account selected" effect below.
  const [activeAccountId, setActiveAccountId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY);
      // Legacy 'all' selection: no all-accounts view anymore; the
      // keep-one-selected effect below falls back to the first account.
      return saved && saved !== 'all' ? saved : '';
    } catch (e) {
      return '';
    }
  });
  const [activeTab, setActiveTabState] = useState<HubTab>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
      if (saved && (HUB_TABS as readonly string[]).includes(saved)) return saved as HubTab;
      if (saved && LEGACY_TAB_MAP[saved]) return LEGACY_TAB_MAP[saved];
    } catch (e) {}
    return 'home';
  });

  // Mobile Back Button & Tab Navigation History
  const tabHistoryRef = useRef<HubTab[]>([]);
  const backHandlersRef = useRef<Array<() => boolean | void>>([]);
  const [showExitToast, setShowExitToast] = useState(false);
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null);

  const registerBackHandler = useCallback((handler: () => boolean | void) => {
    backHandlersRef.current.push(handler);
    return () => {
      backHandlersRef.current = backHandlersRef.current.filter((h) => h !== handler);
    };
  }, []);

  const setActiveTab = useCallback((nextTab: HubTab) => {
    setActiveTabState((prev) => {
      if (prev !== nextTab) {
        const last = tabHistoryRef.current[tabHistoryRef.current.length - 1];
        if (last !== prev) {
          tabHistoryRef.current.push(prev);
          if (tabHistoryRef.current.length > 25) {
            tabHistoryRef.current.shift();
          }
        }
      }
      return nextTab;
    });
  }, []);

  const goBack = useCallback(() => {
    // 1. If any modal / popup / menu has registered a back handler, close the most recent one
    if (backHandlersRef.current.length > 0) {
      const handler = backHandlersRef.current.pop();
      if (handler) {
        handler();
        return true;
      }
    }

    // 2. If no modal is open, go back to previous tab
    if (tabHistoryRef.current.length > 0) {
      const prevTab = tabHistoryRef.current.pop();
      if (prevTab) {
        setActiveTabState(prevTab);
        return true;
      }
    }

    // 3. At root tab with no modals
    return false;
  }, []);

  useEffect(() => {
    // Push an initial history entry so hardware back button can be intercepted
    try {
      window.history.pushState({ hub: 'root' }, '');
    } catch (e) {}

    let lastBackPress = 0;

    const onPopState = () => {
      const handled = goBack();
      if (handled) {
        // Re-push state so back button remains trapped and armed inside app
        try {
          window.history.pushState({ hub: 'step' }, '');
        } catch (e) {}
      } else {
        // At root screen with no open modal and no tab history
        const now = Date.now();
        if (now - lastBackPress < 2000) {
          // Double back press within 2 seconds: let user exit!
          window.history.back();
        } else {
          lastBackPress = now;
          setShowExitToast(true);
          setTimeout(() => setShowExitToast(false), 2000);
          try {
            window.history.pushState({ hub: 'root' }, '');
          } catch (e) {}
        }
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [goBack]);

  // 2. Alerts
  const [alerts, setAlerts] = useState<AlertNotification[]>([]);

  // 4. Logs
  const [logs, setLogs] = useState<LogEntry[]>(INITIAL_LOGS);
  const [isStreamingLogs, setIsStreamingLogs] = useState<boolean>(true);
  const [isSyncingProjects, setIsSyncingProjects] = useState<boolean>(false);
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number } | null>(null);

  // Global deploy job — persisted in localStorage so the progress banner in Header
  // survives browser refreshes, tab switches, and closing modals. A FINISHED job
  // is never restored (there is nothing left to show) and every write is stamped
  // so a job nobody can complete any more expires instead of lingering.
  const [deployJob, setDeployJobState] = useState<DeployJobState | null>(() => {
    try {
      const saved = localStorage.getItem(DEPLOY_JOB_STORAGE_KEY);
      const job = saved ? JSON.parse(saved) : null;
      if (job && job.status === 'running') return job as DeployJobState;
    } catch (e) {}
    return null;
  });

  const setDeployJob = useCallback<React.Dispatch<React.SetStateAction<DeployJobState | null>>>(
    (action) => {
      setDeployJobState((prev) => {
        const next =
          typeof action === 'function'
            ? (action as (p: DeployJobState | null) => DeployJobState | null)(prev)
            : action;
        return next ? { ...next, updatedAt: Date.now() } : null;
      });
    },
    []
  );

  useEffect(() => {
    try {
      if (deployJob) {
        localStorage.setItem(DEPLOY_JOB_STORAGE_KEY, JSON.stringify(deployJob));
      } else {
        localStorage.removeItem(DEPLOY_JOB_STORAGE_KEY);
      }
    } catch (e) {}
  }, [deployJob]);

  // Per-service permanent deploy states — attached directly to cards, never lost on tab change/refresh or when closing header banner
  const SERVICE_DEPLOY_STATES_STORAGE_KEY = 'railway_hub_service_deploy_states_v2';
  const [serviceDeployStates, setServiceDeployStates] = useState<Record<string, ServiceDeployState>>(() => {
    try {
      const saved = localStorage.getItem(SERVICE_DEPLOY_STATES_STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return {};
  });

  const setServiceDeployState = useCallback((serviceId: string, state: ServiceDeployState | null) => {
    setServiceDeployStates((prev) => {
      if (!state) {
        if (!(serviceId in prev)) return prev;
        const next = { ...prev };
        delete next[serviceId];
        try {
          localStorage.setItem(SERVICE_DEPLOY_STATES_STORAGE_KEY, JSON.stringify(next));
        } catch (e) {}
        return next;
      }
      // A caller that anchors the build's start (the live poller) keeps its
      // timestamp; everything else is stamped now.
      const candidate: ServiceDeployState = {
        ...state,
        updatedAt: state.updatedAt ?? Date.now(),
      };
      // The live-deploy poll calls this every 5s per live service, usually
      // with an identical state. Writing localStorage (and re-rendering,
      // and resetting the TTL timers) on no change was pure churn — keep
      // the existing object when nothing actually changed. updatedAt is
      // excluded: a fresh stamp alone is not a change worth persisting.
      const existing = prev[serviceId];
      if (existing && deployStateUnchanged(existing, candidate)) return prev;
      const next = { ...prev, [serviceId]: candidate };
      try {
        localStorage.setItem(SERVICE_DEPLOY_STATES_STORAGE_KEY, JSON.stringify(next));
      } catch (e) {}
      return next;
    });
  }, []);

  // A finished deploy is FEEDBACK, not a badge: drop the header banner a few
  // seconds after success/error instead of leaving it up until dismissed.
  useEffect(() => {
    if (!deployJob) return;
    const age = Date.now() - (deployJob.updatedAt || 0);
    const delay =
      deployJob.status !== 'running'
        ? Math.max(0, DEPLOY_DONE_TTL_MS - age)
        : Math.max(0, DEPLOY_JOB_MAX_RUNNING_MS - age);
    const t = window.setTimeout(() => setDeployJob(null), delay);
    return () => clearTimeout(t);
  }, [deployJob, setDeployJob]);

  // Same for the strip on the service card — this is what used to stay on the
  // card forever after the build ended.
  useEffect(() => {
    const entries = Object.entries(serviceDeployStates);
    if (entries.length === 0) return;
    const now = Date.now();
    const timers = entries.map(([serviceId, st]) => {
      const age = now - (st.updatedAt || 0);
      const delay =
        st.status !== 'running'
          ? Math.max(0, SERVICE_DEPLOY_DONE_TTL_MS - age)
          : Math.max(0, SERVICE_DEPLOY_MAX_RUNNING_MS - age);
      return window.setTimeout(() => setServiceDeployState(serviceId, null), delay);
    });
    return () => timers.forEach((t) => clearTimeout(t));
  }, [serviceDeployStates, setServiceDeployState]);

  // 5. Theme (UI preference — stays in localStorage)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch (e) {}
    return 'dark';
  });

  // Server-side state: ready flag + load on mount (auth cookie already set by AuthGate)
  const [stateReady, setStateReady] = useState(false);
  const lastServerVersionRef = useRef<string | null>(null);
  /** Fingerprint of the state the server is known to hold. The save effect
   *  only PUTs when the current fingerprint differs (dirty flag), which is
   *  what stops initial-load / version-poll pulls echoing back as PUTs. */
  const lastPersistedFingerprintRef = useRef<string | null>(null);
  // Track recently deleted projects to prevent them from being restored by sync/polling
  const recentlyDeletedProjectsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Persistence is enabled ONLY after a successful load. Enabling it on
      // failure used to let the debounced PUT overwrite hub-state.json with
      // empty defaults — wiping tokens/chat ids on refresh (e.g. right after
      // a server restart invalidated the session → 401 on GET).
      const maxAttempts = 3;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (cancelled) return;
        try {
          const res = await fetch('/api/state');
          if (res.status === 401) {
            if (!cancelled) {
              window.dispatchEvent(new CustomEvent('hub:session_expired'));
            }
            return;
          }
          if (!res.ok) throw new Error(`state ${res.status}`);
          const data = await res.json();
          if (cancelled) return;
          const loadedAccounts = Array.isArray(data.accounts)
            ? extractHistoryMetrics(data.accounts as RailwayAccount[])
            : null;
          const loadedAlerts = Array.isArray(data.alerts)
            ? (data.alerts as AlertNotification[])
            : [];
          if (loadedAccounts) {
            setAccounts(loadedAccounts.accounts);
            if (Object.keys(loadedAccounts.history).length > 0) {
              setServiceHistoryMetrics((prev) => ({ ...loadedAccounts.history, ...prev }));
            }
          }
          if (Array.isArray(data.alerts)) setAlerts(loadedAlerts);
          // Mark exactly what the server already has as persisted, so the
          // initial load does not echo straight back as a full-state PUT.
          lastPersistedFingerprintRef.current = stateFingerprint(
            loadedAccounts?.accounts ?? [],
            loadedAlerts
          );
          lastServerVersionRef.current = typeof data.updatedAt === 'string' ? data.updatedAt : null;
          if (!cancelled) setStateReady(true);
          return;
        } catch (e) {
          console.error(`Failed to load state from server (attempt ${attempt}/${maxAttempts})`, e);
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }
      // All attempts failed: keep stateReady=false so nothing is ever saved
      // over the real file. A reload after the server/session recovers fixes it.
      if (!cancelled) {
        console.error('State load failed — persistence DISABLED to protect hub-state.json. Reload once the server is healthy.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced persist to server (skip until initial load finishes). Sends
  // baseUpdatedAt so the server returns 409 when another writer (bot) changed
  // state since we last read it; we then merge instead of clobbering.
  //
  // Dirty-flag discipline: a PUT is scheduled only when the current state
  // fingerprint differs from what the server is known to hold. Initial load
  // and version-poll pulls set the fingerprint to the pulled state, so they
  // never echo back as a full-state PUT; a sync sweep that changed nothing
  // (fingerprint ignores lastChecked/historyMetrics) doesn't either.
  const saveInFlightRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  /** When the current unsaved change first appeared. Parallel sync can
   *  dirty the state every ~800ms for a whole 20s window — wider than
   *  the 600ms debounce, so a plain debounce would fire a full PUT
   *  between accounts. Sync-origin changes (flagged via
   *  syncOriginChangeRef) save once per 20s max-wait window instead;
   *  user edits keep the 600ms debounce. See saveDelayMs. */
  const firstDirtyAtRef = useRef<number | null>(null);
  /** Set by sync/metrics applies just before setAccounts; consumed by
   *  the save effect to pick the save delay for that change. */
  const syncOriginChangeRef = useRef(false);
  const latestStateRef = useRef({ accounts, alerts });
  latestStateRef.current = { accounts, alerts };

  const runSave = useCallback(async () => {
    // A save already in flight is not dropped: when it finishes it re-checks
    // the fingerprint and reschedules if newer changes arrived meanwhile.
    if (saveInFlightRef.current) return;
    const { accounts: curAccounts, alerts: curAlerts } = latestStateRef.current;
    const fingerprint = stateFingerprint(curAccounts, curAlerts);
    if (fingerprint === lastPersistedFingerprintRef.current) return;
    saveInFlightRef.current = true;
    try {
      const baseUpdatedAt = lastServerVersionRef.current;
      const res = await fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accounts: stripForPersist(curAccounts),
          alerts: curAlerts,
          baseUpdatedAt,
        }),
      });
      if (res.status === 409) {
        const body = await res.json();
        if (body?.code === 'STATE_CONFLICT' && body.state) {
          // Merge: keep our version for accounts we know, add unknowns from server.
          // Project-level merge: if local deleted a project, keep it deleted.
          const serverRaw: RailwayAccount[] = body.state.accounts || [];
          const { accounts: serverAccounts, history } = extractHistoryMetrics(serverRaw);
          const serverAlerts: AlertNotification[] = body.state.alerts || [];
          const local = latestStateRef.current;
          const localIds = new Set(local.accounts.map((a: any) => a.id));

          const mergedAccounts = [
            // Add server accounts that client doesn't know about
            ...serverAccounts.filter((a: any) => !localIds.has(a.id)),
            // Keep all local accounts (they have the latest changes)
            ...local.accounts.map((localAcc) => {
              const serverAcc = serverAccounts.find((sa: any) => sa.id === localAcc.id);
              if (!serverAcc) return localAcc;

              // Merge projects: local deletions win, server additions win,
              // but respect recently deleted projects - don't restore them.
              const localProjIds = new Set(localAcc.projects.map((p) => p.id));
              const mergedProjects = [
                ...localAcc.projects,
                ...(serverAcc.projects || []).filter(
                  (sp: any) =>
                    !localProjIds.has(sp.id) && !recentlyDeletedProjectsRef.current.has(sp.id)
                ),
              ];

              return { ...localAcc, projects: mergedProjects };
            }),
          ];

          const mergedAlerts = [
            ...local.alerts,
            ...serverAlerts.filter((al) => !local.alerts.some((x) => x.id === al.id)),
          ];
          if (Object.keys(history).length > 0) {
            setServiceHistoryMetrics((prev) => ({ ...history, ...prev }));
          }
          // The server holds the pre-merge state; the merged state differs
          // from it, so the save effect will PUT the merge with the new base.
          lastPersistedFingerprintRef.current = stateFingerprint(serverAccounts, serverAlerts);
          setAccounts(mergedAccounts);
          setAlerts(mergedAlerts);
          lastServerVersionRef.current =
            typeof body.state.updatedAt === 'string' ? body.state.updatedAt : null;
        }
        return;
      }
      if (res.ok) {
        const saved = await res.json();
        if (typeof saved?.updatedAt === 'string') lastServerVersionRef.current = saved.updatedAt;
        lastPersistedFingerprintRef.current = fingerprint;
      }
    } catch (e) {
      console.error('Failed to save state to server', e);
    } finally {
      saveInFlightRef.current = false;
      // Changes that arrived while this save was in flight (or a 409 merge)
      // still need persisting — reschedule instead of dropping them.
      const latest = latestStateRef.current;
      if (
        stateFingerprint(latest.accounts, latest.alerts) !==
        lastPersistedFingerprintRef.current
      ) {
        if (firstDirtyAtRef.current === null) firstDirtyAtRef.current = Date.now();
        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = window.setTimeout(
          () => void runSaveRef.current(),
          saveDelayMs(firstDirtyAtRef.current, Date.now())
        );
      } else {
        firstDirtyAtRef.current = null;
      }
    }
  }, []);

  const runSaveRef = useRef(runSave);
  runSaveRef.current = runSave;

  useEffect(() => {
    if (!stateReady) return;
    if (stateFingerprint(accounts, alerts) === lastPersistedFingerprintRef.current) {
      firstDirtyAtRef.current = null;
      syncOriginChangeRef.current = false;
      return;
    }
    if (firstDirtyAtRef.current === null) firstDirtyAtRef.current = Date.now();
    const syncOrigin = syncOriginChangeRef.current;
    syncOriginChangeRef.current = false;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(
      () => void runSave(),
      saveDelayMs(firstDirtyAtRef.current, Date.now(), syncOrigin ? 20_000 : 600)
    );
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [accounts, alerts, stateReady, runSave]);

  // The max-wait cap can hold a save for up to 20s under continuous sync
  // churn; never let that window swallow a change when the tab goes away.
  useEffect(() => {
    if (!stateReady) return;
    const flush = () => {
      const latest = latestStateRef.current;
      if (
        stateFingerprint(latest.accounts, latest.alerts) !==
        lastPersistedFingerprintRef.current
      ) {
        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
        void runSaveRef.current();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [stateReady]);

  // Poll the server state version so bot-made changes show up in the UI.
  // Visibility-gated: no polling in a hidden tab, immediate catch-up on
  // return so bot changes are never staler than the always-on loop made
  // them.
  useEffect(() => {
    if (!stateReady) return;
    const stop = startVisibilityGatedPoll(async () => {
      try {
        const res = await fetch('/api/state/version');
        if (!res.ok) return;
        const data = await res.json();
        const version = typeof data.version === 'string' ? data.version : null;
        if (version && lastServerVersionRef.current !== version) {
          // Never pull over unsaved local changes (that silently discarded
          // them). Flush the local save first: if the server moved on, the
          // PUT 409s and the existing merge keeps both sides; the pull
          // then happens on a later poll once local state is clean. If
          // the save keeps failing, the pull keeps deferring — local
          // changes are preserved instead of clobbered.
          const latest = latestStateRef.current;
          const localDirty =
            stateFingerprint(latest.accounts, latest.alerts) !==
            lastPersistedFingerprintRef.current;
          if (saveInFlightRef.current || localDirty) {
            if (localDirty && !saveInFlightRef.current) {
              if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
              void runSaveRef.current();
            }
            return;
          }
          // Refresh: pull the latest state from the server
          const stateRes = await fetch('/api/state');
          if (stateRes.ok) {
            const state = await stateRes.json();
            let pulledAccounts: RailwayAccount[] | null = null;
            let pulledAlerts: AlertNotification[] | null = null;
            if (Array.isArray(state.accounts)) {
              // Filter out recently deleted projects from server state
              const filteredAccounts = state.accounts.map((acc: any) => ({
                ...acc,
                projects: (acc.projects || []).filter((p: any) => !recentlyDeletedProjectsRef.current.has(p.id))
              }));
              const extracted = extractHistoryMetrics(filteredAccounts as RailwayAccount[]);
              pulledAccounts = extracted.accounts;
              if (Object.keys(extracted.history).length > 0) {
                setServiceHistoryMetrics((prev) => ({ ...extracted.history, ...prev }));
              }
              setAccounts(pulledAccounts);
            }
            if (Array.isArray(state.alerts)) {
              pulledAlerts = state.alerts as AlertNotification[];
              setAlerts(pulledAlerts);
            }
            // This state came FROM the server: mark it persisted so the save
            // effect doesn't echo it straight back as a full-state PUT. (If
            // the recently-deleted filter removed a project the server still
            // has, the fingerprint covers the filtered view and the next
            // real change's PUT carries the deletion, as before.)
            if (pulledAccounts && pulledAlerts) {
              lastPersistedFingerprintRef.current = stateFingerprint(pulledAccounts, pulledAlerts);
            }
            lastServerVersionRef.current = typeof state.updatedAt === 'string' ? state.updatedAt : null;
          }
        }
      } catch {
        // transient — silent
      }
    }, 20_000);
    return stop;
  }, [stateReady]);

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  // Remember the selected account/tab so a refresh (or PWA relaunch) returns
  // to the same place instead of resetting to the dashboard's first account.
  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, activeAccountId);
      localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTab);
    } catch (e) {}
  }, [activeAccountId, activeTab]);

  const [deletedVolumeIds, setDeletedVolumeIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(DELETED_VOLUME_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch (e) {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(DELETED_VOLUME_STORAGE_KEY, JSON.stringify(deletedVolumeIds));
    } catch (e) {}
  }, [deletedVolumeIds]);

  /** Records a volume the user removed so it stops being listed even though
   *  Railway's `project.volumes` keeps reporting it. */
  const markVolumeDeleted = useCallback((volumeId: string) => {
    setDeletedVolumeIds((prev) =>
      prev.includes(volumeId) ? prev : [...prev, volumeId].slice(-500)
    );
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Active Account Computation
  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) || null,
    [accounts, activeAccountId]
  );

  // Always keep one real account selected (first account as fallback).
  useEffect(() => {
    if (accounts.length === 0) return;
    if (accounts.some((a) => a.id === activeAccountId)) return;
    setActiveAccountId(accounts[0].id);
  }, [accounts, activeAccountId]);

  // Aggregate All Services (only services of real Railway projects; deleted and
  // legacy hub-local projects are excluded)
  const allServices = useMemo(() => {
    const list: RailwayService[] = [];
    accounts.forEach((acc) => {
      acc.projects.forEach((proj) => {
        if (proj.isDeletedOnRailway || !proj.isExternal) return;
        proj.services.forEach((srv) => {
          list.push(srv);
        });
      });
    });
    return list;
  }, [accounts]);

  // Reconcile with Railway: once the real deployment has settled, anything
  // still marked "running" is lying (tab closed mid-build, or a flow that
  // never reported back) — clear it rather than showing an ended build.
  // Placed after allServices: the effect reads it in its dependency array.
  useEffect(() => {
    for (const srv of allServices) {
      const st = serviceDeployStates[srv.id];
      if (st && st.status === 'running' && isDeploymentSettled(srv)) {
        setServiceDeployState(srv.id, null);
      }
    }
    if (deployJob?.status === 'running' && deployJob.serviceId) {
      const srv = allServices.find((s) => s.id === deployJob.serviceId);
      if (srv && isDeploymentSettled(srv)) setDeployJob(null);
    }
  }, [allServices, serviceDeployStates, deployJob, setServiceDeployState, setDeployJob]);

  // Stats calculation
  const totalCreditsLimit = useMemo(() => accounts.reduce((sum, a) => sum + (a.creditLimit || 0), 0), [accounts]);
  const totalCreditsUsed = useMemo(() => accounts.reduce((sum, a) => sum + (a.creditUsed || 0), 0), [accounts]);
  const totalCreditsRemaining = useMemo(() => accounts.reduce((sum, a) => sum + (a.creditRemaining || 0), 0), [accounts]);
  
  const healthyServicesCount = useMemo(() => allServices.filter((s) => s.status === 'healthy').length, [allServices]);
  const crashedServicesCount = useMemo(() => allServices.filter((s) => s.status === 'crashed').length, [allServices]);
  const stoppedServicesCount = useMemo(() => allServices.filter((s) => s.status === 'stopped' || s.status === 'sleeping').length, [allServices]);

  // Helper to add log
  const addLog = useCallback((entry: Omit<LogEntry, 'id' | 'timestamp'>) => {
    const newLog: LogEntry = {
      ...entry,
      id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      timestamp: new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };
    setLogs((prev) => [...prev.slice(-300), newLog]);
  }, []);

  // In-app alert dispatcher (alerts center + live log entry)
  const sendCustomAlert = useCallback(async (
    title: string,
    message: string,
    severity: 'info' | 'warning' | 'critical',
    serviceName?: string
  ) => {
    const account = activeAccount || accounts[0];

    const newAlert: AlertNotification = {
      id: `alert-${Date.now()}`,
      timestamp: new Date().toISOString(),
      title,
      message,
      severity,
      accountId: account ? account.id : 'global',
      accountName: account ? account.name : 'سیستم کلی',
      serviceName,
    };

    setAlerts((prev) => [newAlert, ...prev.slice(0, 99)]);
    addLog({
      level: severity === 'critical' ? 'error' : severity === 'warning' ? 'warn' : 'info',
      serviceName: serviceName || 'Railway-Alert-System',
      message: `[ALERT] ${title}: ${message}`,
    });
    // Fire-and-forget push to the Telegram bot (no-op when bot is disabled)
    notifyTelegram(title, message, severity, serviceName).catch(() => {});
  }, [activeAccount, accounts, addLog]);

  // Add Account with Token Validation
  const addAccount = useCallback(async (accountData: {
    name?: string;
    token: string;
    color?: string;
    creditLimit?: number;
    email?: string;
  }): Promise<{ success: boolean; error?: string }> => {
    const rawToken = accountData.token.trim();
    if (!rawToken) {
      return { success: false, error: 'توکن API نمی‌تواند خالی باشد.' };
    }

    // Validate with Railway API and extract real account metrics
    const validation = await validateRailwayToken(rawToken);
    if (!validation.valid || !validation.user) {
      return {
        success: false,
        error: validation.error || 'توکن وارد شده نامعتبر است یا سطح دسترسی کافی ندارد.',
      };
    }

    const accountId = `acc-${Date.now()}`;
    const colors = ['#8B5CF6', '#10B981', '#3B82F6', '#EC4899', '#F59E0B', '#06B6D4'];
    const chosenColor = accountData.color || colors[accounts.length % colors.length];

    const extractedLimit = validation.extractedInfo?.creditLimit ?? 1.0;
    const extractedUsed = validation.extractedInfo?.creditUsed ?? 0.0;
    const extractedRemaining = validation.extractedInfo?.creditRemaining ?? 1.0;
    const extractedPlan = validation.extractedInfo?.plan || 'Free';
    const extractedProjectLimit = validation.extractedInfo?.projectLimit ?? null;
    const extractedServiceLimit = validation.extractedInfo?.serviceLimitPerProject ?? null;
    const extractedIsTrialing = validation.extractedInfo?.isTrialing ?? false;
    const extractedTrialDays = validation.extractedInfo?.trialDaysRemaining ?? null;
    const extractedCreditExpiresInDays = validation.extractedInfo?.creditExpiresInDays ?? null;
    const extractedBillingPeriodEnd = validation.extractedInfo?.billingPeriodEnd ?? null;
    const extractedPreferredRegion = validation.extractedInfo?.preferredRegion ?? null;
    const accountEmail = validation.user.email || accountData.email || 'user@railway.app';
    
    // Automatically extract account display name from API user/username/email
    const accountDisplayName =
      validation.user.name ||
      validation.user.username ||
      accountData.name ||
      (validation.user.email ? validation.user.email.split('@')[0] : `Railway Account ${accounts.length + 1}`);

    const extractedWorkspaceId = validation.extractedInfo?.workspaceId || '';

    // Projects come only from Railway; the hub never fabricates local projects.
    // Validate's payload is the sync result — no second fan-out. envVars is
    // always empty from sync now (lazy per service); enforce it locally too.
    const parsedProjects: RailwayProject[] = (validation.extractedInfo?.projects || []).map(
      (p: any) => ({
        ...p,
        accountId,
        services: (p.services || []).map((srv: any) => ({ ...srv, envVars: {} })),
      })
    );

    const newAccount: RailwayAccount = {
      id: accountId,
      name: accountDisplayName,
      email: accountEmail,
      token: rawToken,
      workspaceId: extractedWorkspaceId,
      color: chosenColor,
      plan: extractedPlan,
      currency: '$',
      creditLimit: extractedLimit,
      creditUsed: extractedUsed,
      creditRemaining: extractedRemaining,
      hourlyBurnRate: 0, // computed from real Railway usage deltas after the first sync
      status: 'active',
      lastChecked: new Date().toISOString(),
      isRealVerified: true,
      projects: parsedProjects,
      projectLimit: extractedProjectLimit,
      serviceLimitPerProject: extractedServiceLimit,
      isTrialing: extractedIsTrialing,
      trialDaysRemaining: extractedTrialDays,
      creditExpiresInDays: extractedCreditExpiresInDays,
      billingPeriodEnd: extractedBillingPeriodEnd,
      preferredRegion: extractedPreferredRegion,
    };

    setAccounts((prev) => [...prev, newAccount]);
    setActiveAccountId(accountId);
    
    addLog({
      level: 'info',
      serviceName: 'AccountManager',
      message: `[ACCOUNT_CONNECTED] Account "${newAccount.name}" (${newAccount.email}) connected with API credit limit $${newAccount.creditLimit} and remaining $${newAccount.creditRemaining}.`,
    });

    sendCustomAlert('اکانت جدید اضافه شد', `اکانت ${newAccount.name} با سقف اعتبار $${newAccount.creditLimit} با موفقیت متصل شد.`, 'info');

    return { success: true };
  }, [accounts, addLog, sendCustomAlert]);

  // Update Account
  const updateAccount = useCallback((id: string, updates: Partial<RailwayAccount>) => {
    setAccounts((prev) =>
      prev.map((acc) => (acc.id === id ? { ...acc, ...updates, lastChecked: new Date().toISOString() } : acc))
    );
  }, []);

  // Delete Account
  const deleteAccount = useCallback((id: string) => {
    const deletedAcc = accounts.find((a) => a.id === id);
    setAccounts((prev) => prev.filter((acc) => acc.id !== id));
    if (activeAccountId === id) {
      // Fall back to the first remaining account (effect corrects '').
      setActiveAccountId(accounts.find((a) => a.id !== id)?.id || '');
    }
    addLog({
      level: 'warn',
      serviceName: 'AccountManager',
      message: `[ACCOUNT_DELETED] Account "${deletedAcc?.name || id}" was disconnected.`,
    });
  }, [accounts, activeAccountId, addLog]);

  // Delete Project from Railway & State
  const deleteProject = useCallback(async (accountId: string, projectId: string): Promise<{ success: boolean; error?: string }> => {
    const targetAcc = accounts.find((a) => a.id === accountId);
    if (!targetAcc) return { success: false, error: 'اکانت مورد نظر یافت نشد.' };

    const targetProj = targetAcc.projects.find((p) => p.id === projectId);
    if (!targetProj) return { success: false, error: 'پروژه مورد نظر یافت نشد.' };

    const res = await deleteRailwayProject(targetAcc.token, projectId);
    if (res.errors?.length || res.error) {
      const message = res.errors?.[0]?.message || res.error || 'خطا در حذف پروژه از ریلوی';
      // Only drop the project locally after Railway confirms the delete.
      sendCustomAlert('خطا در حذف پروژه', `حذف پروژه ${targetProj.name} از ریلوی انجام نشد: ${message}`, 'critical');
      return { success: false, error: message };
    }

    // Track this deleted project to prevent sync/polling from restoring it
    recentlyDeletedProjectsRef.current.add(projectId);
    // Auto-clear after 2 minutes (enough time for all pollers to sync)
    setTimeout(() => {
      recentlyDeletedProjectsRef.current.delete(projectId);
    }, 120_000);

    const updatedAccounts = accounts.map((acc) => {
      if (acc.id !== accountId) return acc;
      return {
        ...acc,
        projects: acc.projects.filter((p) => p.id !== projectId),
      };
    });

    setAccounts(updatedAccounts);

    // Immediate save to server (bypass debounce to prevent race condition)
    (async () => {
      try {
        const res = await fetch('/api/state', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accounts: stripForPersist(updatedAccounts),
            alerts,
            baseUpdatedAt: lastServerVersionRef.current
          }),
        });
        if (res.ok) {
          const saved = await res.json().catch(() => null);
          if (typeof saved?.updatedAt === 'string') {
            lastServerVersionRef.current = saved.updatedAt;
          }
          lastPersistedFingerprintRef.current = stateFingerprint(updatedAccounts, alerts);
        }
        // On 409/failure the debounced dirty-flag save retries with merge.
      } catch (e) {
        console.error('Failed to immediately save project deletion', e);
      }
    })();

    addLog({
      level: 'warn',
      serviceName: 'ProjectManager',
      message: `[PROJECT_DELETED] Project "${targetProj.name}" (${projectId}) deleted successfully.`,
    });

    sendCustomAlert('پروژه حذف شد', `پروژه ${targetProj.name} با موفقیت حذف گردید.`, 'warning');

    return { success: true };
  }, [accounts, alerts, addLog, sendCustomAlert]);

  // Sync Projects from Railway API for one or all accounts.
  // Kept in refs so the interval in the effect below can call it without the
  // effect re-running every time the account list changes — that restart is
  // what stopped the 30s auto-sync from ever firing.
  //
  // The ref is assigned during render (not in an effect) because the initial
  // sync fires from an effect in the same commit that loads the accounts, and
  // an effect-based assignment would land one render too late.
  const accountsRefForSync = useRef<RailwayAccount[]>(accounts);
  accountsRefForSync.current = accounts;
  /** The account on screen — its sync always goes first. */
  const activeAccountIdRef = useRef(activeAccountId);
  activeAccountIdRef.current = activeAccountId;

  // Sync engine. Every sync of an account — parallel scheduler, manual
  // refresh, post-action sync — funnels through one per-account gate (no
  // duplicate concurrent POSTs for the same account, last-started-wins
  // apply) and one shared pool: up to 8 accounts refresh in parallel,
  // the active account first (priority queue). The server additionally
  // caps total in-flight Railway calls across all accounts, so this
  // parallelism cannot burst Railway.
  const syncGateRef = useRef(new SyncGate());
  const syncPoolRef = useRef(new BoundedPool(8));
  /** Spinner shows for manual syncs only; the background cycle runs
   *  every 20s and spinning for it would be a UX regression. */
  const spinnerSyncCountRef = useRef(0);

  /** Merge one account's sync response into its current local state.
   *  Runs at apply time against the freshest account object, so local
   *  edits made during the sync are not clobbered. */
  const applySyncResult = useCallback((account: RailwayAccount, res: any): RailwayAccount => {
      const fetchedProjects = res.projects;
      const fetchedIds = new Set(fetchedProjects.map((fp: any) => fp.id));

      const existingProjs = account.projects || [];
      const projMap = new Map<string, RailwayProject>();

      // Set fetched projects (ignore recently deleted ones)
      fetchedProjects.forEach((fp: any) => {
        // Skip projects that were just deleted by user
        if (recentlyDeletedProjectsRef.current.has(fp.id)) return;

        const formattedServices: RailwayService[] = (fp.services || []).map((s: any) => ({
          ...s,
          projectId: fp.id,
          accountId: account.id,
          historyMetrics: s.historyMetrics || [],
          // Sync never carries variable values any more (lazy per service).
          envVars: {},
        }));

        projMap.set(fp.id, {
          id: fp.id,
          accountId: account.id,
          name: fp.name,
          description: fp.description || 'پروژه استخراج شده از اکانت ریلوی',
          environment: 'production',
          defaultEnvironmentId: fp.defaultEnvironmentId,
          isExternal: true,
          isDeletedOnRailway: !!fp.isDeletedOnRailway,
          createdAt: fp.createdAt || new Date().toISOString(),
          updatedAt: fp.updatedAt || new Date().toISOString(),
          services: formattedServices,
          volumes: fp.volumes || [],
        });
      });

      // Check existing projects: if any external project is missing from fetched, mark as deleted on railway.
      // Legacy hub-local projects (no isExternal) are dropped — the hub no longer owns projects.
      // Skip recently deleted projects - they should stay deleted regardless of Railway state.
      existingProjs.forEach((ep) => {
        if (recentlyDeletedProjectsRef.current.has(ep.id)) return;
        if (!fetchedIds.has(ep.id)) {
          if (ep.isExternal) {
      projMap.set(ep.id, {
        ...ep,
        isDeletedOnRailway: true,
        // A deleted project has no disks left on Railway.
        volumes: [],
      });
          }
        } else {
          const existingP = projMap.get(ep.id)!;
          const localById = new Map((ep.services || []).map((ls) => [ls.id, ls]));
          // Preserve user-chosen local icons when Railway returns none
          // (sync would otherwise wipe CDN icon URLs).
          const servicesWithIcons = existingP.services.map((fs) => {
      const local = localById.get(fs.id);
      let merged = fs;
      const railwayIcon = (fs.icon || '').trim();
      const localIcon = (local?.icon || '').trim();
      const railwayIsGeneric = !railwayIcon || railwayIcon === '⚡';
      if (railwayIsGeneric && localIcon && localIcon !== '⚡') {
        merged = { ...merged, icon: localIcon };
      }
      // Transient section failures: the server already keeps previous
      // domains/statuses from persisted state and flags the row stale;
      // fall back to the local copy too (it may be newer than persisted).
      if (fs.domainsStale && local?.domains?.length) {
        merged = { ...merged, domains: local.domains, port: local.port || merged.port };
      }
      if (fs.deploymentsStale && local) {
        merged = {
          ...merged,
          status: local.status,
          latestDeploymentId: local.latestDeploymentId,
          deploymentStatus: local.deploymentStatus,
          deploymentStatusAt: local.deploymentStatusAt,
          deploymentStopped: local.deploymentStopped,
          uptime: local.uptime,
        };
      }
      return merged;
          });
          const mergedServices = [...servicesWithIcons];
          (ep.services || []).forEach((localS) => {
      if (!mergedServices.some((s) => s.id === localS.id)) {
        mergedServices.push({ ...localS, envVars: {} });
      }
          });
          projMap.set(ep.id, { ...existingP, services: mergedServices });
        }
      });

      return {
        ...account,
        projects: Array.from(projMap.values()),
        lastChecked: new Date().toISOString(),
        projectLimit: res.projectLimit ?? account.projectLimit ?? null,
        serviceLimitPerProject: res.serviceLimitPerProject ?? account.serviceLimitPerProject ?? null,
        isTrialing: res.isTrialing ?? account.isTrialing ?? false,
        trialDaysRemaining: res.trialDaysRemaining ?? account.trialDaysRemaining ?? null,
        creditExpiresInDays: res.creditExpiresInDays ?? account.creditExpiresInDays ?? null,
        billingPeriodEnd: res.billingPeriodEnd ?? account.billingPeriodEnd ?? null,
        preferredRegion: res.preferredRegion ?? account.preferredRegion ?? null,
        // Real credit figures straight from Railway — no simulated burn.
        creditLimit: res.creditLimit ?? account.creditLimit,
        creditUsed: res.creditUsed ?? account.creditUsed,
        creditRemaining: res.creditRemaining ?? account.creditRemaining,
        // Derive an honest hourly burn rate from the real credit delta since last sync.
        hourlyBurnRate: (() => {
          if (typeof res.creditUsed !== 'number') return account.hourlyBurnRate;
          const elapsedMs = Date.now() - new Date(account.lastChecked || 0).getTime();
          const delta = res.creditUsed - (account.creditUsed || 0);
          // Sync runs every 30s, so 20s is the smallest useful window.
          if (elapsedMs < 20_000) return account.hourlyBurnRate;
          if (delta <= 0) return 0;
          return Number((delta / (elapsedMs / 3_600_000)).toFixed(4));
        })(),
      };
  }, []);

  /** Sync one account through the gate + shared pool. Applies the result
   *  per account as it lands (change detection keeps unchanged accounts
   *  referentially identical, so no re-render and no PUT for them; the
   *  save max-wait bounds PUTs under continuous parallel-sync change). */
  const syncOneAccount = useCallback(
    (
      accountId: string,
      opts: { trailing?: boolean; spinner?: boolean } = {}
    ): Promise<void> => {
      const gate = syncGateRef.current;
      const isActive = accountId === activeAccountIdRef.current;
      const promise = gate.run(
        accountId,
        async (seq) => {
          await syncPoolRef.current.run(async () => {
            const acc = accountsRefForSync.current.find((a) => a.id === accountId);
            if (!acc?.token) return;
            try {
              const res = await syncRailwayProjects(acc.token, isActive);
              // If Railway was unreachable, keep the existing projects
              // untouched instead of treating the empty result as
              // "everything was deleted". Surface it: a silent skip is
              // indistinguishable from "nothing changed".
              if (!res.projects) {
                addLog({
                  level: 'warn',
                  serviceName: 'SyncManager',
                  message: `[SYNC_SKIPPED] همگامسازی ${acc.name} انجام نشد؛ داده قبلی حفظ شد. (${res.error || res.httpStatus || 'بدون پاسخ'})`,
                });
                return;
              }
              // Last-started-wins: never let an older sync overwrite a
              // fresher applied result.
              if (!gate.shouldApply(accountId, seq)) return;
              gate.markApplied(accountId, seq);
              syncOriginChangeRef.current = true;
              setAccounts((prev) => {
                let anyChanged = false;
                const next = prev.map((account) => {
                  if (account.id !== accountId) return account;
                  const candidate = applySyncResult(account, res);
                  // Per-account change detection: if nothing but
                  // lastChecked (or historyMetrics) would change, keep
                  // the existing object — no re-render for this account
                  // and no state PUT.
                  if (accountFingerprint(candidate) === accountFingerprint(account)) {
                    return account;
                  }
                  anyChanged = true;
                  return candidate;
                });
                return anyChanged ? next : prev;
              });
            } catch (e) {
              console.error('Failed syncing projects for account', accountId, e);
            }
          }, isActive ? 1 : 0);
        },
        { trailing: opts.trailing }
      );
      if (opts.spinner) {
        spinnerSyncCountRef.current += 1;
        setIsSyncingProjects(true);
        void promise.finally(() => {
          spinnerSyncCountRef.current -= 1;
          if (spinnerSyncCountRef.current <= 0) {
            spinnerSyncCountRef.current = 0;
            setIsSyncingProjects(false);
          }
        });
      }
      return promise;
    },
    [addLog, applySyncResult]
  );
  const syncOneAccountRef = useRef(syncOneAccount);
  syncOneAccountRef.current = syncOneAccount;

  /** Parallel scheduler for automatic syncing: each 20s cycle refreshes
   *  every account in batches of 8, active account first. Created lazily
   *  so its run callback always reaches the latest syncOneAccount. */
  const schedulerRef = useRef<ParallelSyncScheduler | null>(null);
  const getScheduler = useCallback((): ParallelSyncScheduler => {
    if (!schedulerRef.current) {
      schedulerRef.current = new ParallelSyncScheduler({
        windowMs: 20_000,
        concurrency: 8,
        run: (accountId) => syncOneAccountRef.current(accountId),
      });
    }
    return schedulerRef.current;
  }, []);

  // Manual sync (refresh buttons, post-action syncs): immediate, as
  // before — a full sweep for 'all', one account otherwise. Accounts
  // already syncing via the scheduler are shared, not duplicated, unless
  // trailing was requested (post-action).
  const syncAccountProjects = useCallback(
    async (targetAccId?: string, opts: { trailing?: boolean } = {}) => {
      const allAccounts = accountsRefForSync.current;
      const isAll = !targetAccId || targetAccId === 'all';
      const selected = isAll
        ? allAccounts
        : allAccounts.filter((a) => a.id === targetAccId);
      if (selected.length === 0) return;
      // Active account first, the rest in parallel behind it (the shared
      // pool caps actual concurrency at 8 and its priority queue keeps
      // the active account ahead of any queued background syncs).
      const activeId = activeAccountIdRef.current;
      const listToSync = isAll
        ? [...selected].sort((a, b) =>
            a.id === activeId ? -1 : b.id === activeId ? 1 : 0
          )
        : selected;
      if (isAll) {
        // Phase the next automatic cycle one window after this sweep so
        // manual + automatic do not double-sync.
        getScheduler().noteExternalStarts(listToSync.map((a) => a.id));
      }
      if (listToSync.length > 1) {
        let done = 0;
        setSyncProgress({ done: 0, total: listToSync.length });
        try {
          await Promise.all(
            listToSync.map((acc) =>
              syncOneAccount(acc.id, { trailing: opts.trailing, spinner: true }).finally(
                () => {
                  done += 1;
                  setSyncProgress({ done, total: listToSync.length });
                }
              )
            )
          );
        } finally {
          setSyncProgress(null);
        }
      } else {
        await syncOneAccount(listToSync[0].id, {
          trailing: opts.trailing,
          spinner: true,
        });
      }
    },
    [syncOneAccount, getScheduler]
  );

  // Reconcile the scheduler with the account list once state is loaded.
  // The first cycle refreshes every account in parallel batches (active
  // first); persisted data shows meanwhile. Accounts added later sync
  // immediately; removed accounts are dropped from scheduler+gate.
  const schedulerIdsRef = useRef<string>('');
  useEffect(() => {
    if (!stateReady) return;
    const ids = accounts.map((a) => a.id);
    const key = ids.join('\n');
    if (key === schedulerIdsRef.current) return;
    const prevIds = schedulerIdsRef.current ? schedulerIdsRef.current.split('\n') : [];
    schedulerIdsRef.current = key;
    const idSet = new Set(ids);
    for (const id of prevIds) {
      if (!idSet.has(id)) syncGateRef.current.forget(id);
    }
    const scheduler = getScheduler();
    if (document.visibilityState !== 'visible') scheduler.pause();
    scheduler.setAccounts(ids);
  }, [stateReady, accounts, getScheduler]);

  // Continuous parallel syncing of every account on the 20s cadence.
  useEffect(() => {
    if (!stateReady) return;
    getScheduler().setContinuous(true);
  }, [stateReady, getScheduler]);

  // The account on screen is the scheduler's priority: first in every
  // cycle, and refreshed immediately when the user switches to it.
  useEffect(() => {
    if (!stateReady || !activeAccountId) return;
    getScheduler().setPriority(activeAccountId);
  }, [stateReady, activeAccountId, getScheduler]);

  // Pause new sync starts while the tab is hidden; on return, overdue
  // accounts refresh at once in parallel batches, active first.
  useEffect(() => {
    if (!stateReady) return;
    const scheduler = getScheduler();
    if (document.visibilityState !== 'visible') scheduler.pause();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') scheduler.resume();
      else scheduler.pause();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [stateReady, getScheduler]);

  // Refresh Account Balances & Check Budget Guard Triggers
  // Credit figures come from Railway via syncAccountProjects; nothing is simulated locally.
  const refreshAccountBalances = useCallback(() => {
    void syncAccountProjects('all');
  }, [syncAccountProjects]);

  // Deploy Service Wizard
  const deployService = useCallback(async (
    accountId: string,
    projectId: string | null,
    serviceData: {
      name: string;
      templateType: string;
      imageOrRepo?: string;
      port?: number;
      envVars?: Record<string, string>;
      region?: string;
      /** Real Railway serviceId from githubRepoDeploy / serviceCreate — stored
       *  as the local service id so later domain/variable calls hit Railway. */
      railwayServiceId?: string;
      /** Real domains (e.g. from serviceDomainCreate) to show instead of a placeholder. */
      domains?: RailwayServiceDomain[];
    }
  ): Promise<{ success: boolean; error?: string }> => {
    const targetAccountId = accountId === 'all' ? (accounts[0]?.id || 'acc-1') : accountId;

    // The hub only deploys into real Railway projects; it never fabricates one.
    const hostAccount = accounts.find((a) => a.id === targetAccountId);
    const realProject = hostAccount?.projects.find(
      (p) => !p.isDeletedOnRailway && p.isExternal && (!projectId || p.id === projectId)
    );
    if (!realProject) {
      return {
        success: false,
        error: 'هیچ پروژهٔ واقعی روی ریلوی برای این اکانت یافت نشد. ابتدا یک پروژه در ریلوی بسازید و همگامسازی کنید.',
      };
    }

    const newServiceId = serviceData.railwayServiceId || `srv-${Date.now()}`;

    // A deploy announces its service as soon as Railway creates it, so by the
    // time the flow ends the card already exists — update it instead of
    // adding a second copy of the same Railway service.
    const alreadyRegistered = !!serviceData.railwayServiceId &&
      !!hostAccount?.projects.some((p) => p.services.some((s) => s.id === newServiceId));
    if (alreadyRegistered) {
      setAccounts((prev) =>
        prev.map((acc) => ({
          ...acc,
          projects: acc.projects.map((p) => ({
            ...p,
            services: p.services.map((s) =>
              s.id === newServiceId
                ? {
                    ...s,
                    ...(serviceData.domains && serviceData.domains.length > 0
                      ? { domains: serviceData.domains }
                      : {}),
                    envVars: {},
                    port: serviceData.port || s.port,
                    imageOrRepo: serviceData.imageOrRepo || s.imageOrRepo,
                  }
                : s
            ),
          })),
        }))
      );
      return { success: true };
    }
    // Real Railway services start with whatever domains were just created (or
    // none — the next sync fills in live domains from Railway). Only fabricate
    // a placeholder for purely local services that have no Railway id yet.
    const defaultDomains: RailwayServiceDomain[] = serviceData.railwayServiceId
      ? []
      : [
          {
            id: `local-domain-${Date.now()}`,
            domain: `${serviceData.name.toLowerCase().replace(/\s+/g, '-')}.up.railway.app`,
            kind: 'service',
          },
        ];
    const newService: RailwayService = {
      id: newServiceId,
      projectId: realProject.id,
      accountId: targetAccountId,
      name: serviceData.name.toLowerCase().replace(/\s+/g, '-'),
      icon: '🐳',
      templateType: serviceData.templateType as any,
      imageOrRepo: serviceData.imageOrRepo || 'custom-repository',
      status: 'deploying',
      cpuUsage: 45,
      memoryUsage: 140,
      memoryLimit: 512,
      networkIn: 10,
      networkOut: 5,
      uptime: 'در حال بیلد...',
      restartsCount: 0,
      region: serviceData.region || 'eu-west-1 (Frankfurt)',
      port: serviceData.port || 80,
      healthEndpoint: '/health',
      domains: serviceData.domains && serviceData.domains.length > 0 ? serviceData.domains : defaultDomains,
      envVars: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      historyMetrics: [],
    };

    // Add service in deploying state — into the SAME project that was resolved
    // above, not into whatever project happens to come first.
    setAccounts((prev) =>
      prev.map((acc) => {
        if (acc.id !== targetAccountId) return acc;
        const targetProj = acc.projects.find((p) => p.id === realProject.id);
        if (!targetProj) {
          // The hub no longer creates local projects; deploy into a real Railway project.
          return acc;
        }
        const updatedProjects = acc.projects.map((p) =>
          p.id === targetProj.id ? { ...p, services: [newService, ...p.services] } : p
        );
        return { ...acc, projects: updatedProjects };
      })
    );

    addLog({
      level: 'info',
      serviceName: newService.name,
      message: `[DEPLOY] Triggered build container for ${newService.name}.`,
    });

    // Only a service Railway doesn't know about (no railwayServiceId → local
    // placeholder id) needs a simulated finish: a real service gets its status
    // from sync, which reports the actual deployment. Flipping every service to
    // "healthy" after 3.8s used to mark builds green while Railway was still
    // building them — and sync then flipped them back, so the pill flickered.
    if (!serviceData.railwayServiceId) {
      setTimeout(() => {
        addLog({
          level: 'info',
          serviceName: newService.name,
          message: `[CONTAINER] Port ${newService.port} bound. Health check probe /health listening.`,
        });

        // Mark healthy
        setAccounts((prev) =>
          prev.map((acc) => {
            if (acc.id !== targetAccountId) return acc;
            const updatedProjects = acc.projects.map((p) => ({
              ...p,
              services: p.services.map((s) =>
                s.id === newServiceId
                  ? {
                      ...s,
                      status: 'healthy' as ServiceStatus,
                      uptime: '1m',
                      cpuUsage: Math.floor(8 + Math.random() * 15),
                      memoryUsage: Math.floor(95 + Math.random() * 50),
                    }
                  : s
              ),
            }));
            return { ...acc, projects: updatedProjects };
          })
        );

        sendCustomAlert(
          '🚀 دپلوی با موفقیت انجام شد',
          `سرویس ${newService.name} با پورت ${newService.port} در ریجن ${newService.region} با موفقیت آنلاین شد.`,
          'info',
          newService.name
        );
      }, 3800);
    }

    return { success: true };
  }, [accounts, addLog, sendCustomAlert]);

  /** Account/project/service triple for a lifecycle action, by serviceId. */
  const findServiceRef = useCallback(
    (serviceId: string) => {
      for (const acc of accounts) {
        for (const proj of acc.projects || []) {
          const srv = (proj.services || []).find((s) => s.id === serviceId);
          if (srv) return { acc, proj, srv };
        }
      }
      return null;
    },
    [accounts]
  );

  /** Applies an optimistic patch while a lifecycle mutation is in flight. */
  const patchService = useCallback((serviceId: string, patch: Partial<RailwayService>) => {
    setAccounts((prev) =>
      prev.map((acc) => ({
        ...acc,
        projects: acc.projects.map((p) => ({
          ...p,
          services: p.services.map((s) => (s.id === serviceId ? { ...s, ...patch } : s)),
        })),
      }))
    );
  }, []);

  /** Shared flow for restart / redeploy / manual source update / stop: locate
   *  the service, call the real Railway mutation, then re-sync so the card shows
   *  actual deployment state instead of the optimistic patch. Never throws —
   *  card handlers are fire-and-forget; failures land in the log and the
   *  returned result. `successLog` may be a function so the update action can
   *  report WHICH mutation the server picked (image vs repo source). */
  const runDeploymentAction = useCallback(
    async (
      serviceId: string,
      action: 'restart' | 'redeploy' | 'update' | 'stop',
      pendingStatus: ServiceStatus,
      pendingLabel: string,
      successLog: string | ((res: any) => string)
    ): Promise<{ success: boolean; error?: string }> => {
      try {
        const ref = findServiceRef(serviceId);
        if (!ref) return { success: false, error: 'سرویس موردنظر یافت نشد.' };
        const { acc, proj, srv } = ref;
        if (!acc.token) return { success: false, error: 'توکن ریلوی برای این اکانت ثبت نشده است.' };

        const params = {
          token: acc.token,
          projectId: srv.projectId || proj.id,
          serviceId: srv.id,
          environmentId: proj.defaultEnvironmentId,
        };

        patchService(serviceId, { status: pendingStatus, uptime: pendingLabel });

        // Attach the run to the card so its build status is tracked live —
        // without this a redeploy from a card only ever changed the pill.
        setServiceDeployState(serviceId, {
          status: 'running',
          phase: pendingLabel,
          startedAt: Date.now(),
        });

        const res =
          action === 'restart'
            ? await restartRailwayService(params)
            : action === 'redeploy'
              ? await redeployRailwayService(params)
              : action === 'update'
                ? await manualUpdateRailwayService(params)
                : await stopRailwayService(params);

        const apiError = extractApiError(res, '');
        const ok =
          action === 'redeploy'
            ? !apiError && !!res?.data?.deploymentRedeploy?.id
            : action === 'update'
              ? !apiError &&
                (res?.data?.serviceInstanceRedeploy === true || res?.data?.serviceInstanceDeploy === true)
              : !apiError && res?.data?.[action === 'restart' ? 'deploymentRestart' : 'deploymentStop'] === true;

        if (!ok) {
          const message = apiError || 'درخواست به ریلوی ارسال نشد.';
          addLog({ level: 'error', serviceName: srv.name, message: `[${action.toUpperCase()}] ${message}` });
          await syncAccountProjects(acc.id, { trailing: true });
          return { success: false, error: message };
        }

        addLog({
          level: 'info',
          serviceName: srv.name,
          message: typeof successLog === 'function' ? successLog(res) : successLog,
        });
        await syncAccountProjects(acc.id, { trailing: true });
        return { success: true };
      } catch (err: any) {
        const message = err?.message || 'خطای غیرمنتظره هنگام اجرای عملیات.';
        addLog({ level: 'error', serviceName: 'ServiceManager', message: `[${action.toUpperCase()}] ${message}` });
        return { success: false, error: message };
      }
    },
    [findServiceRef, patchService, addLog, syncAccountProjects, setServiceDeployState]
  );

  // Restart Service (deploymentRestart — real container restart on Railway)
  const restartService = useCallback(
    (serviceId: string) =>
      runDeploymentAction(
        serviceId,
        'restart',
        'deploying',
        'در حال ری‌استارت...',
        '[RESTART] deploymentRestart ارسال شد؛ کنتینر در حال ری‌استارت است.'
      ),
    [runDeploymentAction]
  );

  // Redeploy Service (deploymentRedeploy — queues a fresh deployment)
  const redeployService = useCallback(
    (serviceId: string) =>
      runDeploymentAction(
        serviceId,
        'redeploy',
        'deploying',
        'در حال دیپلوی مجدد...',
        '[REDEPLOY] deploymentRedeploy ارسال شد؛ استقرار جدید در صف قرار گرفت.'
      ),
    [runDeploymentAction]
  );

  // Manual source update — the source changed upstream (new image tag, new
  // commit) but nothing told Railway about it. Image sources re-pull the tag,
  // Git sources deploy the latest commit; the server picks by reading source.
  const updateSourceService = useCallback(
    (serviceId: string) =>
      runDeploymentAction(
        serviceId,
        'update',
        'deploying',
        'در حال آپدیت از آخرین سورس...',
        (res) =>
          res?.method === 'serviceInstanceDeploy'
            ? '[UPDATE] serviceInstanceDeploy(latestCommit: true) ارسال شد؛ آخرین کامیت در صف دیپلوی قرار گرفت.'
            : '[UPDATE] serviceInstanceRedeploy ارسال شد؛ تگ ایمیج دوباره pull می‌شود.'
      ),
    [runDeploymentAction]
  );

  // Stop Service (deploymentStop — stops the running deployment)
  const stopService = useCallback(
    (serviceId: string) =>
      runDeploymentAction(
        serviceId,
        'stop',
        'stopped',
        'متوقف شده',
        '[STOP] deploymentStop ارسال شد؛ سرویس متوقف شد.'
      ),
    [runDeploymentAction]
  );

  // Start Service — a stopped deployment is revived the same way: restart it.
  const startService = useCallback(
    (serviceId: string) =>
      runDeploymentAction(
        serviceId,
        'restart',
        'deploying',
        'در حال روشن شدن...',
        '[START] deploymentRestart ارسال شد؛ سرویس در حال روشن شدن است.'
      ),
    [runDeploymentAction]
  );

  // Delete Service (serviceDelete — removes it on Railway for real)
  const deleteService = useCallback(
    async (serviceId: string): Promise<{ success: boolean; error?: string }> => {
      try {
        const ref = findServiceRef(serviceId);
        if (!ref) return { success: false, error: 'سرویس موردنظر یافت نشد.' };
        const { acc, proj, srv } = ref;
        if (!acc.token) return { success: false, error: 'توکن ریلوی برای این اکانت ثبت نشده است.' };

        const res = await deleteRailwayService({
          token: acc.token,
          serviceId: srv.id,
          environmentId: proj.defaultEnvironmentId,
        });
        const apiError = extractApiError(res, '');
        if (apiError || res?.data?.serviceDelete !== true) {
          const message = apiError || 'حذف سرویس روی ریلوی انجام نشد.';
          addLog({ level: 'error', serviceName: srv.name, message: `[DELETE] ${message}` });
          return { success: false, error: message };
        }

        setAccounts((prev) =>
          prev.map((a) => ({
            ...a,
            projects: a.projects.map((p) => ({
              ...p,
              services: p.services.filter((s) => s.id !== serviceId),
            })),
          }))
        );
        addLog({ level: 'warn', serviceName: srv.name, message: '[DELETE] سرویس روی ریلوی حذف شد.' });
        await syncAccountProjects(acc.id, { trailing: true });
        return { success: true };
      } catch (err: any) {
        const message = err?.message || 'خطای غیرمنتظره هنگام حذف سرویس.';
        addLog({ level: 'error', serviceName: 'ServiceManager', message: `[DELETE] ${message}` });
        return { success: false, error: message };
      }
    },
    [findServiceRef, addLog, syncAccountProjects]
  );

  const clearAlerts = useCallback(() => {
    setAlerts([]);
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  // Background ticker for live log generator and metrics pulse.
  // Visibility-gated (it used to generate logs in a hidden tab) with an
  // immediate catch-up line on return. Reads services via ref so sync
  // churn does not tear down and recreate the interval every few seconds.
  const allServicesRef = useRef(allServices);
  allServicesRef.current = allServices;
  useEffect(() => {
    if (!isStreamingLogs) return;

    const stop = startVisibilityGatedPoll(() => {
      const activeServices = allServicesRef.current.filter((s) => s.status === 'healthy');
      if (activeServices.length === 0) return;

      const randomService = activeServices[Math.floor(Math.random() * activeServices.length)];
      const sampleMessages = [
        `[HTTP] GET /api/v1/status 200 OK - ${(Math.random() * 12 + 2).toFixed(1)}ms`,
        `[METRICS] CPU usage steady at ${(Math.random() * 25 + 5).toFixed(1)}% | RAM ${(Math.random() * 40 + 120).toFixed(0)}MB`,
        `[HEARTBEAT] Health probe check passed (all 4 workers responsive)`,
        `[QUEUE] Background job processed in ${(Math.random() * 80 + 10).toFixed(0)}ms`,
        `[DB_POOL] Active connections: ${Math.floor(Math.random() * 8 + 2)} / 20 pool capacity`,
      ];
      const randomMsg = sampleMessages[Math.floor(Math.random() * sampleMessages.length)];

      addLog({
        level: 'info',
        serviceName: randomService.name,
        message: randomMsg,
      });
    }, 4000);

    return stop;
  }, [isStreamingLogs, addLog]);

  // Real Railway telemetry: CPU/memory/network history per healthy service
  // of the account on screen. Fetched immediately when the account is
  // opened/switched (not just on the 60s poll — waiting out the poll was
  // why the resources section looked empty for up to a minute), priority
  // service first and the rest in parallel (previously only the FIRST 6
  // healthy services were ever polled, so a selected service beyond those
  // never got data at all).
  const accountsRef = useRef(accounts);
  useEffect(() => {
    accountsRef.current = accounts;
  }, [accounts]);

  // Which account is on screen — assigned during render so the pollers below
  // always read the current value without re-running their effects.
  const activeIdRef = useRef(activeAccountId);
  activeIdRef.current = activeAccountId;

  const metricsInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const metricsFetchedAtRef = useRef<Map<string, number>>(new Map());

  const fetchServiceMetrics = useCallback(
    (
      t: { acc: RailwayAccount; projectId: string; envId: string; srvId: string },
      priority: boolean
    ): Promise<void> => {
      const existing = metricsInFlightRef.current.get(t.srvId);
      if (existing) return existing;

      const run = (async () => {
        setServiceMetricsStatus((prev) =>
          prev[t.srvId] === 'loading' ? prev : { ...prev, [t.srvId]: 'loading' }
        );
        try {
          const endDate = new Date();
          const startDate = new Date(endDate.getTime() - 30 * 60 * 1000);
          const res = await getRailwayServiceMetrics({
            token: t.acc.token,
            measurements: [
              'CPU_USAGE',
              'CPU_LIMIT',
              'MEMORY_USAGE_GB',
              'MEMORY_LIMIT_GB',
              'NETWORK_RX_GB',
              'NETWORK_TX_GB',
            ],
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString(),
            serviceId: t.srvId,
            projectId: t.projectId,
            environmentId: t.envId || undefined,
            sampleRateSeconds: 120,
            priority,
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
              .map((v: any) => ({ ts: toMs(v.ts), value: v.value }))
              .sort((a: {ts:number}, b: {ts:number}) => a.ts - b.ts);
          };
          const cpuVals = series('CPU_USAGE');
          const cpuLimitVals = series('CPU_LIMIT');
          const memVals = series('MEMORY_USAGE_GB');
          const memLimitVals = series('MEMORY_LIMIT_GB');
          const rxVals = series('NETWORK_RX_GB');
          const txVals = series('NETWORK_TX_GB');

          const fmtTime = (ms: number) =>
            new Date(ms).toLocaleTimeString('en-US', {
              hour12: false,
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
          // CPU_USAGE/CPU_LIMIT are both in vCPU: a mostly-idle service uses
          // e.g. 0.02 of an 8-vCPU limit = 0.25%. Rounding to a whole percent
          // (the old code) zeroed that out — the chart showed RAM only.
          // Keep two decimals; the chart scales to the data peak.
          const toPct = (usage: number, limit: number | null) => {
            let pct: number;
            if (limit !== null && limit > 0) pct = (usage / limit) * 100;
            else pct = usage <= 1.5 ? usage * 100 : usage;
            return Math.max(0, Math.min(100, Math.round(pct * 100) / 100));
          };
          const lastVal = (arr: { value: number }[]) =>
            arr.length ? arr[arr.length - 1].value : null;

          // Each measurement carries its OWN timestamps; joining series by
          // exact ts (the old code) dropped CPU at every memory timestamp
          // and vice versa whenever Railway aligned them differently.
          // Forward-fill instead: value at t = last sample at or before t
          // (or the first sample when t precedes the series).
          const makeCursor = (arr: { ts: number; value: number }[]) => {
            let i = -1;
            return (ts: number) => {
              while (i + 1 < arr.length && arr[i + 1].ts <= ts) i += 1;
              const cur = i >= 0 ? arr[i] : arr[0];
              const prev = i > 0 ? arr[i - 1] : undefined;
              return { cur, prev };
            };
          };
          const cpuAt = makeCursor(cpuVals);
          const cpuLimitAt = makeCursor(cpuLimitVals);
          const memAt = makeCursor(memVals);
          const rxAt = makeCursor(rxVals);
          const txAt = makeCursor(txVals);
          const lastCpuLimit = lastVal(cpuLimitVals);

          // NETWORK_*_GB are cumulative counters: chart the rate between
          // samples (KB/s), not the ever-growing total.
          const rateKBs = (
            cur: { ts: number; value: number } | undefined,
            prev: { ts: number; value: number } | undefined
          ) => {
            if (!cur || !prev || cur.ts <= prev.ts) return 0;
            const deltaGB = cur.value - prev.value;
            if (deltaGB <= 0) return 0;
            return Math.round(((deltaGB * 1024 * 1024) / ((cur.ts - prev.ts) / 1000)) * 10) / 10;
          };

          const tsSet = new Set<number>([
            ...cpuVals.map((v) => v.ts),
            ...memVals.map((v) => v.ts),
          ]);
          const tsList = [...tsSet].sort((a, b) => a - b).slice(-30);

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

          const lastCpu = lastVal(cpuVals);
          const lastMem = lastVal(memVals);
          const lastMemLimit = lastVal(memLimitVals);
          const cpuPct = lastCpu === null ? null : toPct(lastCpu, lastCpuLimit);

          if (history.length > 0) {
            setServiceHistoryMetrics((prev) => {
              const existingPts = prev[t.srvId];
              const lastNew = history[history.length - 1];
              const lastOld = existingPts?.[existingPts.length - 1];
              if (
                existingPts &&
                existingPts.length === history.length &&
                lastOld?.time === lastNew.time &&
                lastOld?.cpu === lastNew.cpu &&
                lastOld?.memory === lastNew.memory
              ) {
                return prev;
              }
              const next = { ...prev, [t.srvId]: history };
              const keys = Object.keys(next);
              if (keys.length > 300) {
                for (const key of keys.slice(0, keys.length - 300)) delete next[key];
              }
              return next;
            });
          }

          const nextCpu = cpuPct;
          const nextMem = lastMem !== null ? Math.round(lastMem * 1024) : null;
          const nextMemLimit =
            lastMemLimit !== null && lastMemLimit > 0
              ? Math.round(lastMemLimit * 1024)
              : null;
          if (nextCpu !== null || nextMem !== null || nextMemLimit !== null) {
            syncOriginChangeRef.current = true;
            setAccounts((prev) => {
              let anyChanged = false;
              const next = prev.map((acc) => {
                if (acc.id !== t.acc.id) return acc;
                let accChanged = false;
                const projects = acc.projects.map((p) => {
                  if (p.id !== t.projectId) return p;
                  let projChanged = false;
                  const services = p.services.map((srv) => {
                    if (srv.id !== t.srvId) return srv;
                    const cpuUsage = nextCpu ?? srv.cpuUsage;
                    const memoryUsage = nextMem ?? srv.memoryUsage;
                    const memoryLimit = nextMemLimit ?? srv.memoryLimit;
                    if (
                      cpuUsage === srv.cpuUsage &&
                      memoryUsage === srv.memoryUsage &&
                      memoryLimit === srv.memoryLimit
                    ) {
                      return srv;
                    }
                    projChanged = true;
                    return { ...srv, cpuUsage, memoryUsage, memoryLimit };
                  });
                  if (!projChanged) return p;
                  accChanged = true;
                  return { ...p, services };
                });
                if (!accChanged) return acc;
                anyChanged = true;
                return { ...acc, projects };
              });
              return anyChanged ? next : prev;
            });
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
    },
    []
  );

  const refreshAccountMetrics = useCallback(
    async (
      accountId: string,
      opts?: { priorityServiceId?: string; force?: boolean }
    ): Promise<void> => {
      // Hidden «مصرف منابع» = zero telemetry calls: every fetch path
      // (account-open immediate fetch, 60s poll, section effect, manual
      // refresh button) funnels through here.
      if (resourcesHiddenRef.current) return;
      const acc = accountsRef.current.find((a) => a.id === accountId);
      if (!acc?.token) return;
      const targets: { acc: RailwayAccount; projectId: string; envId: string; srvId: string }[] =
        [];
      for (const p of acc.projects || []) {
        if (p.isDeletedOnRailway || !p.isExternal) continue;
        for (const srv of p.services || []) {
          if (srv.status !== 'healthy') continue;
          targets.push({
            acc,
            projectId: p.id,
            envId: p.defaultEnvironmentId || '',
            srvId: srv.id,
          });
        }
      }
      if (targets.length === 0) return;
      // Selected service first; the rest follow in parallel (pool of 6,
      // server-side global cap still bounds total Railway calls).
      targets.sort((a, b) =>
        a.srvId === opts?.priorityServiceId ? -1 : b.srvId === opts?.priorityServiceId ? 1 : 0
      );
      const now = Date.now();
      const due = targets.filter((t) => {
        if (opts?.force) return true;
        const fetchedAt = metricsFetchedAtRef.current.get(t.srvId) || 0;
        // Priority service refreshes sooner; others ride the 45s cache so
        // opening the section repeatedly does not refetch everything.
        const ttl = t.srvId === opts?.priorityServiceId ? 15_000 : 45_000;
        return now - fetchedAt > ttl;
      });
      const pool = new BoundedPool(6);
      await Promise.all(
        due.map((t) =>
          pool.run(
            () => fetchServiceMetrics(t, t.srvId === opts?.priorityServiceId),
            t.srvId === opts?.priorityServiceId ? 1 : 0
          )
        )
      );
    },
    [fetchServiceMetrics]
  );

  // Immediate fetch when the account on screen changes (and on first load),
  // then a 60s visibility-gated poll to keep it fresh. Showing the
  // resources section re-runs this, so data loads right away; while
  // hidden, refreshAccountMetrics itself returns without any call.
  useEffect(() => {
    if (!stateReady || !activeAccountId || resourcesHidden) return;
    void refreshAccountMetrics(activeAccountId);
  }, [stateReady, activeAccountId, resourcesHidden, refreshAccountMetrics]);

  useEffect(() => {
    if (!stateReady) return;
    const stop = startVisibilityGatedPoll(
      () => {
        if (activeIdRef.current) void refreshAccountMetrics(activeIdRef.current);
      },
      60_000,
      { catchUp: 'ifMissed' }
    );
    return stop;
  }, [stateReady, refreshAccountMetrics]);

  // Live deployment status for cards: while a service's build is actually
  // running on Railway, read the real status every few seconds and attach it
  // to that service. Only services with a running deploy are polled, so an
  // idle dashboard makes no extra requests.
  const serviceDeployStatesRef = useRef(serviceDeployStates);
  useEffect(() => {
    serviceDeployStatesRef.current = serviceDeployStates;
  }, [serviceDeployStates]);

  useEffect(() => {
    if (!stateReady) return;

    let cancelled = false;

    const pollLiveDeployments = async () => {
      const live: {
        account: RailwayAccount;
        project: RailwayProject;
        serviceId: string;
        state: ServiceDeployState;
        /** Local start of this card's build, kept stable across polls. */
        anchor: number;
      }[] = [];

      for (const acc of accountsRef.current) {
        if (!acc.token) continue;
        for (const proj of acc.projects || []) {
          if (proj.isDeletedOnRailway) continue;
          for (const srv of proj.services || []) {
            const state = serviceDeployStatesRef.current[srv.id];
            const railStatus = (srv.deploymentStatus || '').toUpperCase();
            // A build started outside this session (or a redeploy straight from
            // Railway) has no local state — the synced deployment status is
            // the only hint that something is running, so it is polled too.
            const liveOnRailway = LIVE_DEPLOY_STATUSES.has(railStatus);

            if (state?.status === 'running' || liveOnRailway) {
              live.push({
                account: acc,
                project: proj,
                serviceId: srv.id,
                state:
                  state ??
                  ({
                    status: 'running',
                    phase: RAILWAY_STAGE_LABELS[railStatus] || railStatus,
                    startedAt: srv.deploymentStatusAt ? new Date(srv.deploymentStatusAt).getTime() : undefined,
                  } as ServiceDeployState),
                anchor: state?.startedAt || state?.updatedAt || Date.now(),
              });
            }
          }
        }
      }
      if (live.length === 0) return;

      // One deployments call per project is enough: the newest deployment of
      // each service appears in the project's list.
      const projects = new Map<string, { account: RailwayAccount; project: RailwayProject }>();
      for (const item of live) projects.set(item.project.id, { account: item.account, project: item.project });

      for (const [projectId, { account, project }] of projects) {
        try {
          const res = await getRailwayDeployments({ token: account.token, projectId });
          if (cancelled) return;
          if (!Array.isArray(res?.data?.deployments?.edges)) continue;

          const newestByService = new Map<string, any>();
          for (const edge of res.data.deployments.edges) {
            const node = edge?.node;
            if (!node?.serviceId || !node?.status) continue;
            const prev = newestByService.get(node.serviceId);
            if (!prev || new Date(node.createdAt || 0) >= new Date(prev.createdAt || 0)) {
              newestByService.set(node.serviceId, node);
            }
          }

          for (const item of live.filter((l) => l.project.id === projectId)) {
            const dep = newestByService.get(item.serviceId);
            if (!dep) continue;

            // Ignore a deployment that predates this deploy attempt.
            const created = new Date(dep.createdAt || 0).getTime();
            if (Number.isFinite(created) && created < item.anchor - 120_000) continue;

            const status = String(dep.status).toUpperCase();
            const failed = ['FAILED', 'CRASHED'].includes(status);
            const phaseOf = deployPhaseFor(status);
            // A new deployment (or a new attempt of the same one) starts
            // clean: the previous deployment's build log / stage stamps /
            // finish time must not carry over, or its error log masks the
            // new deployment's own failure.
            const attemptNum = Number(dep.attempt) || undefined;
            const deploymentChanged =
              (!!item.state.deploymentId && item.state.deploymentId !== dep.id) ||
              (!!attemptNum && !!item.state.attempt && attemptNum > item.state.attempt);
            const prevStageTs = deploymentChanged ? {} : item.state.stageTimestamps || {};
            // First time this stage is observed, stamp it; later polls keep
            // the original stamp so the duration is the real one.
            const stageTimestamps = phaseOf
              ? { ...prevStageTs, [phaseOf]: prevStageTs[phaseOf] ?? Date.now() }
              : prevStageTs;
            const finishedAt =
              ['SUCCESS', 'FAILED', 'CRASHED', 'REMOVED'].includes(status)
                ? (deploymentChanged ? undefined : item.state.finishedAt) ?? Date.now()
                : undefined;

            // A build that dies here never runs, so its runtime logs are
            // empty — buildLogs is the only account of what went wrong.
            let buildLogs = deploymentChanged ? undefined : item.state.buildLogs;
            if (failed && !buildLogs) {
              try {
                const logRes = await getRailwayBuildLogs({
                  token: account.token,
                  deploymentId: dep.id,
                  limit: 300,
                });
                const rows = logRes?.data?.buildLogs;
                if (Array.isArray(rows) && rows.length > 0) {
                  buildLogs = rows
                    .slice(-40)
                    .map((l: any) => (typeof l?.message === 'string' ? l.message.replace(/\r/g, '') : ''))
                    .filter(Boolean)
                    .join('')
                    .slice(-4000);
                }
              } catch {
                // The failure still shows; only its log is missing.
              }
            }

            // updatedAt is set to the anchor by the state setter, so the TTL
            // in the cleanup effect measures from the build's start and cannot
            // be reset by this poll (a stuck build still expires).
            setServiceDeployState(item.serviceId, {
              ...item.state,
              ...(deploymentChanged
                ? {
                    startedAt: Number.isFinite(created) ? created : Date.now(),
                    domain: undefined,
                  }
                : {}),
              updatedAt: deploymentChanged
                ? Number.isFinite(created)
                  ? created
                  : Date.now()
                : item.anchor,
              railwayStatus: status,
              deploymentId: dep.id,
              buildLogs,
              stageTimestamps,
              finishedAt,
              attempt: attemptNum,
              // Railway reaching a terminal state is authoritative: stop the
              // spinner even if the flow that started it is still busy.
              status:
                status === 'SUCCESS'
                  ? 'success'
                  : ['FAILED', 'CRASHED'].includes(status)
                    ? 'error'
                    : LIVE_DEPLOY_STATUSES.has(status)
                      ? 'running'
                      : item.state.status,
              phase:
                status === 'SUCCESS'
                  ? 'بیلد و دیپلوی روی ریلوی موفق شد'
                  : ['FAILED', 'CRASHED'].includes(status)
                    ? `دیپلوی روی ریلوی شکست خورد (${status})`
                    : status,
            });
          }
        } catch {
          // One project failing to answer must not stop the others.
        }
      }
    };

    pollLiveDeployments();
    // Visibility-gated: no deployment polling in a hidden tab, immediate
    // catch-up on return so a build that finished while away shows its
    // final state at once. The helper also skips overlapping ticks.
    const stop = startVisibilityGatedPoll(pollLiveDeployments, 5000);
    return () => {
      cancelled = true;
      stop();
    };
  }, [stateReady, setServiceDeployState]);

  const hasLowCreditAccount = useMemo(
    () => accounts.some((a) => a.creditRemaining < 0.2 && a.creditRemaining > 0),
    [accounts]
  );

  const dataValue = useMemo<HubDataContextType>(
    () => ({
      accounts,
      activeAccount,
      alerts,
      isSyncingProjects,
      syncProgress,
      deployJob,
      setDeployJob,
      serviceDeployStates,
      setServiceDeployState,
      serviceHistoryMetrics,
      serviceMetricsStatus,
      refreshAccountMetrics,
      resourcesHidden,
      setResourcesHidden,
      syncAccountProjects,
      addAccount,
      updateAccount,
      deleteAccount,
      deleteProject,
      refreshAccountBalances,
      deployService,
      restartService,
      redeployService,
      updateSourceService,
      stopService,
      startService,
      deleteService,
      sendCustomAlert,
      clearAlerts,
      addLog,
      deletedVolumeIds,
      markVolumeDeleted,
      allServices,
      totalCreditsLimit,
      totalCreditsUsed,
      totalCreditsRemaining,
      healthyServicesCount,
      crashedServicesCount,
      stoppedServicesCount,
    }),
    [
      accounts,
      activeAccount,
      alerts,
      isSyncingProjects,
      syncProgress,
      deployJob,
      setDeployJob,
      serviceDeployStates,
      setServiceDeployState,
      serviceHistoryMetrics,
      serviceMetricsStatus,
      refreshAccountMetrics,
      resourcesHidden,
      setResourcesHidden,
      syncAccountProjects,
      addAccount,
      updateAccount,
      deleteAccount,
      deleteProject,
      refreshAccountBalances,
      deployService,
      restartService,
      redeployService,
      updateSourceService,
      stopService,
      startService,
      deleteService,
      sendCustomAlert,
      clearAlerts,
      addLog,
      deletedVolumeIds,
      markVolumeDeleted,
      allServices,
      totalCreditsLimit,
      totalCreditsUsed,
      totalCreditsRemaining,
      healthyServicesCount,
      crashedServicesCount,
      stoppedServicesCount,
    ]
  );

  const uiValue = useMemo<HubUIContextType>(
    () => ({
      activeAccountId,
      setActiveAccountId,
      activeTab,
      setActiveTab,
      theme,
      toggleTheme,
      registerBackHandler,
      goBack,
      showExitToast,
      hasLowCreditAccount,
      pendingProjectId,
      setPendingProjectId,
    }),
    [
      activeAccountId,
      activeTab,
      setActiveTab,
      theme,
      toggleTheme,
      registerBackHandler,
      goBack,
      showExitToast,
      hasLowCreditAccount,
      pendingProjectId,
    ]
  );

  const logsValue = useMemo<HubLogsContextType>(
    () => ({
      logs,
      isStreamingLogs,
      setIsStreamingLogs,
      addLog,
      clearLogs,
    }),
    [logs, isStreamingLogs, addLog, clearLogs]
  );

  return (
    <HubDataContext.Provider value={dataValue}>
      <HubUIContext.Provider value={uiValue}>
        <HubLogsContext.Provider value={logsValue}>{children}</HubLogsContext.Provider>
      </HubUIContext.Provider>
    </HubDataContext.Provider>
  );
};

export const useHubData = () => {
  const context = useContext(HubDataContext);
  if (!context) {
    throw new Error('useHubData must be used within a HubProvider');
  }
  return context;
};

export const useHubUI = () => {
  const context = useContext(HubUIContext);
  if (!context) {
    throw new Error('useHubUI must be used within a HubProvider');
  }
  return context;
};

export const useHubLogs = () => {
  const context = useContext(HubLogsContext);
  if (!context) {
    throw new Error('useHubLogs must be used within a HubProvider');
  }
  return context;
};

/**
 * Compatibility hook returning every slice merged. Prefer the slice hooks:
 * this one re-renders on log appends and selection changes alike.
 */
export const useHub = (): HubContextType => {
  const data = useHubData();
  const ui = useHubUI();
  const logs = useHubLogs();
  return useMemo(() => ({ ...data, ...ui, ...logs }), [data, ui, logs]);
};

/**
 * Convenient declarative hook for modals, popups, and dropdown menus.
 * Automatically registers the close callback with the mobile back button stack
 * when `isOpen` is true, and unregisters when closed.
 */
export function useBackHandler(isOpen: boolean, onClose: () => void) {
  const { registerBackHandler } = useHubUI();
  useEffect(() => {
    if (!isOpen) return;
    return registerBackHandler(() => {
      onClose();
      return true;
    });
  }, [isOpen, onClose, registerBackHandler]);
}
