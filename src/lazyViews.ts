import { lazy } from 'react';
import type { HubTab } from './context/HubContext';

/**
 * Code-split views/modals. Each loader is shared between React.lazy and the
 * preload helpers so hovering a nav item (or idle time after first paint)
 * warms the exact chunk a tab switch will need — switching stays instant
 * once warmed, and the service worker precaches every chunk for offline.
 */
const loadHome = () =>
  import('./components/HomeView').then((m) => ({ default: m.HomeView }));
const loadSettings = () =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }));
const loadAccounts = () =>
  import('./components/AccountsManager').then((m) => ({ default: m.AccountsManager }));
const loadNodes = () =>
  import('./components/AccountDetail').then((m) => ({ default: m.AccountDetail }));
const loadMetrics = () =>
  import('./components/MetricsDashboard').then((m) => ({ default: m.MetricsDashboard }));
const loadDeployModal = () =>
  import('./components/DeployModal').then((m) => ({ default: m.DeployModal }));
const loadTelegramBackupModal = () =>
  import('./components/TelegramBackupModal').then((m) => ({
    default: m.TelegramBackupModal,
  }));
const loadAccountMenuModal = () =>
  import('./components/AccountMenuModal').then((m) => ({ default: m.AccountMenuModal }));

export const HomeViewLazy = lazy(loadHome);
export const SettingsViewLazy = lazy(loadSettings);
export const AccountsManagerLazy = lazy(loadAccounts);
export const NodesViewLazy = lazy(loadNodes);
export const MetricsDashboardLazy = lazy(loadMetrics);
export const DeployModalLazy = lazy(loadDeployModal);
export const TelegramBackupModalLazy = lazy(loadTelegramBackupModal);
export const AccountMenuModalLazy = lazy(loadAccountMenuModal);

const TAB_LOADERS: Partial<Record<HubTab, () => Promise<unknown>>> = {
  home: loadHome,
  accounts: loadAccounts,
  account: loadNodes,
  settings: loadSettings,
  metrics: loadMetrics,
};

/** Warm a tab's chunk (nav hover/focus/touch). Fire-and-forget. */
export function preloadTab(tab: HubTab): void {
  void TAB_LOADERS[tab]?.().catch(() => {});
}

export function preloadDeployModal(): void {
  void loadDeployModal().catch(() => {});
}

export function preloadTelegramBackupModal(): void {
  void loadTelegramBackupModal().catch(() => {});
}

export function preloadAccountMenuModal(): void {
  void loadAccountMenuModal().catch(() => {});
}

/** Warm every lazy chunk during idle time after first paint. */
export function preloadAllViewsIdle(): void {
  const warm = () => {
    preloadTab('home');
    preloadTab('accounts');
    preloadTab('account');
    preloadTab('settings');
    preloadTab('metrics');
    preloadDeployModal();
    preloadTelegramBackupModal();
    preloadAccountMenuModal();
  };
  const ric = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  if (ric) ric(warm, { timeout: 4000 });
  else window.setTimeout(warm, 1500);
}
