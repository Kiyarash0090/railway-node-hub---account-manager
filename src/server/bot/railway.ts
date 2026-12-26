/** Loopback client for the bot: every /api/railway/* route already exists in
 *  server.ts; we just call them over http://127.0.0.1:PORT with the internal
 *  secret header instead of a browser session.
 *
 *  After a mutating op we either patch the affected slice of state directly
 *  (when the mutation result carries enough data: deletes, domain/volume
 *  changes, project/service creation, variable edits) or mark the account
 *  stale and re-sync through the same single-flight sync-projects path the
 *  web UI uses (deploy/lifecycle flows whose resulting status only Railway
 *  knows). Either way the web UI and the bot never diverge. */

import { getInternalBotSecret } from '../auth';
import {
  mutateState,
  readRawState,
  writeState,
  readState,
  restoreState,
  readTelegram,
  writeTelegram,
} from '../stateStore';
import type { RailwayAccount } from '../../types';
import { createSingleFlight } from '../singleFlight';
import { mapWithLimitSettled } from '../../utils/concurrency';
import { pollDelayMs } from '../../utils/pollBackoff';
import { monitorSyncBackoff } from './monitorBackoff';

let PORT: number = Number(process.env.PORT) || 3000;

export function setBotPort(port: number): void {
  PORT = port;
}

function base(): string {
  return `http://127.0.0.1:${PORT}`;
}

function headers(): Record<string, string> {
  return { 'x-internal-bot': getInternalBotSecret() || '' };
}

/** Loopback calls inherit the server route's own duration: a full
 *  sync-projects fan-out or a deploy can legitimately take minutes, so those
 *  get a long timeout instead of the 60s default for quick mutations. */
function loopbackTimeoutMs(path: string): number {
  if (path.includes('/sync-projects') || path.includes('/validate-token')) return 300_000;
  if (path.includes('/deploy/') || path.includes('/manual-update')) return 300_000;
  if (path.includes('/telegram/backup') || path.includes('/telegram/restore')) return 180_000;
  return 60_000;
}

/** Generic POST to a hub /api route using the internal bot header. */
export async function apiPost<T = any>(path: string, body?: any): Promise<T> {
  const res = await fetch(base() + path, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(loopbackTimeoutMs(path)),
  });
  const text = await res.text();
  let data: T;
  try {
    data = text ? (JSON.parse(text) as T) : ({} as T);
  } catch {
    data = text as unknown as T;
  }
  if (!res.ok && typeof data !== 'string') {
    const err = new Error(
      (data as any)?.error || `HTTP ${res.status}`
    );
    (err as any).status = res.status;
    (err as any).body = data;
    throw err;
  }
  return data;
}

export function getAccounts(): RailwayAccount[] {
  const raw = readRawState();
  const accounts = raw?.accounts;
  return Array.isArray(accounts) ? (accounts as RailwayAccount[]) : [];
}

export function findAccount(accountId: string): RailwayAccount | undefined {
  return getAccounts().find((a) => a.id === accountId);
}

/** Accounts whose state is known-stale after a mutation that could not be
 *  patched locally; cleared by the next successful sync. */
const staleAccounts = new Set<string>();
export function markAccountStale(accountId: string): void {
  staleAccounts.add(accountId);
  // Bounded: ids of deleted accounts would otherwise linger forever. The
  // set only ever holds real account ids, so this cap is pure backstop.
  while (staleAccounts.size > 512) {
    const oldest = staleAccounts.values().next().value;
    if (oldest === undefined) break;
    staleAccounts.delete(oldest);
  }
}
export function isAccountStale(accountId: string): boolean {
  return staleAccounts.has(accountId);
}

/** Bot-side single-flight: concurrent sync requests for one account (monitor
 *  tick + post-mutation sync + manual sync) share one fan-out. The server's
 *  sync-projects single-flight additionally dedups against web sweeps. */
const syncAccountFlight = createSingleFlight<RailwayAccount | null>();

/** Sync a single account's projects/credits from Railway and persist them.
 *  Manual/post-action syncs (the default) always run immediately and
 *  reset the monitor's failure backoff for the account; the monitor
 *  passes { monitor: true } so its own retries stay on the backoff
 *  schedule it manages. */
export function syncAccount(
  accountId: string,
  opts: { monitor?: boolean } = {}
): Promise<RailwayAccount | null> {
  if (!opts.monitor) monitorSyncBackoff.reset(accountId);
  return syncAccountFlight(accountId, () => syncAccountOnce(accountId));
}

async function syncAccountOnce(accountId: string): Promise<RailwayAccount | null> {
  const account = findAccount(accountId);
  if (!account) return null;
  try {
    const result = await apiPost<{
      projects?: any[];
      creditLimit?: number;
      creditUsed?: number;
      creditRemaining?: number;
      plan?: string;
      projectLimit?: number | null;
      serviceLimitPerProject?: number | null;
      isTrialing?: boolean;
      trialDaysRemaining?: number | null;
      creditExpiresInDays?: number | null;
      preferredRegion?: string | null;
    }>('/api/railway/sync-projects', { token: account.token });

    await mutateState((raw) => {
      const accounts = Array.isArray(raw.accounts) ? (raw.accounts as RailwayAccount[]) : [];
      const idx = accounts.findIndex((a) => a.id === accountId);
      if (idx !== -1) {
        accounts[idx] = {
          ...accounts[idx],
          ...(result.projects ? { projects: result.projects } : {}),
          ...(typeof result.creditLimit === 'number' ? { creditLimit: result.creditLimit } : {}),
          ...(typeof result.creditUsed === 'number' ? { creditUsed: result.creditUsed } : {}),
          ...(typeof result.creditRemaining === 'number'
            ? { creditRemaining: result.creditRemaining }
            : {}),
          ...(result.plan ? { plan: result.plan as RailwayAccount['plan'] } : {}),
          projectLimit: result.projectLimit ?? accounts[idx].projectLimit,
          serviceLimitPerProject:
            result.serviceLimitPerProject ?? accounts[idx].serviceLimitPerProject,
          isTrialing: result.isTrialing ?? accounts[idx].isTrialing,
          trialDaysRemaining:
            result.trialDaysRemaining !== undefined ? result.trialDaysRemaining : accounts[idx].trialDaysRemaining,
          creditExpiresInDays:
            result.creditExpiresInDays !== undefined
              ? result.creditExpiresInDays
              : accounts[idx].creditExpiresInDays,
          preferredRegion:
            result.preferredRegion !== undefined
              ? result.preferredRegion
              : accounts[idx].preferredRegion,
          lastChecked: new Date().toISOString(),
        };
        return accounts;
      }
      return accounts;
    });

    staleAccounts.delete(accountId);
    return findAccount(accountId) || null;
  } catch (err: any) {
    if (err?.body?.code === 'RAILWAY_UNREACHABLE') return null;
    throw err;
  }
}

/** Add a new account from a raw Railway token. */
export async function addAccountFromToken(
  token: string
): Promise<RailwayAccount & { projectsSyncFailed: boolean }> {
  const result = await apiPost<{
    valid: boolean;
    error?: string;
    user?: any;
    extractedInfo?: any;
  }>('/api/railway/validate-token', { token });

  if (!result.valid) {
    throw new Error(result.error || 'Railway token نامعتبر است');
  }

  const user = result.user;
  const info = result.extractedInfo;
  const projects = info?.projects || [];

  const newAccount: RailwayAccount = {
    id: crypto.randomUUID(),
    name: user?.name || user?.username || 'Railway User',
    email: user?.email || '',
    token: token,
    workspaceId: info?.workspaceId || '',
    color: '#3b82f6',
    plan: info?.plan || 'Free',
    currency: '$',
    creditLimit: info?.creditLimit ?? 1.0,
    creditUsed: info?.creditUsed ?? 0,
    creditRemaining: info?.creditRemaining ?? 0,
    hourlyBurnRate: 0,
    status: 'active',
    lastChecked: new Date().toISOString(),
    projects,
    isRealVerified: true,
    projectLimit: info?.projectLimit ?? null,
    serviceLimitPerProject: info?.serviceLimitPerProject ?? null,
    isTrialing: info?.isTrialing ?? false,
    trialDaysRemaining: info?.trialDaysRemaining ?? null,
    creditExpiresInDays: info?.creditExpiresInDays ?? null,
    billingPeriodEnd: info?.billingPeriodEnd ?? null,
    preferredRegion: info?.preferredRegion ?? null,
  };

  await mutateState((raw) => {
    const accounts = Array.isArray(raw.accounts) ? [...(raw.accounts as RailwayAccount[])] : [];
    accounts.push(newAccount);
    return accounts;
  });

  // Validate's payload already IS the synced account — callers must not
  // re-sync. Only when that sync failed (projects empty) is a follow-up
  // sync worthwhile; the flag rides on the returned copy, never persisted.
  return { ...newAccount, projectsSyncFailed: !!info?.projectsSyncFailed } as RailwayAccount & {
    projectsSyncFailed: boolean;
  };
}

/** Remove an account by id. */
export async function deleteAccount(accountId: string): Promise<void> {
  await mutateState((raw) => {
    const accounts = Array.isArray(raw.accounts)
      ? (raw.accounts as RailwayAccount[])
      : [];
    const filtered = accounts.filter((a) => a.id !== accountId);
    return filtered;
  });
}

/** Update account tags. */
export async function updateAccountTags(
  accountId: string,
  tags: string[]
): Promise<void> {
  await mutateState((raw) => {
    const accounts = Array.isArray(raw.accounts) ? [...(raw.accounts as RailwayAccount[])] : [];
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx !== -1) accounts[idx] = { ...accounts[idx], tags };
    return accounts;
  });
}

/** Set the account's preferred region on Railway. */
export async function setAccountRegion(
  accountId: string,
  region: string
): Promise<void> {
  const account = findAccount(accountId);
  if (!account) return;
  await apiPost('/api/railway/workspace/region', {
    token: account.token,
    region,
    workspaceId: account.workspaceId,
  });
  await patchAccount(accountId, (acc) => ({ ...acc, preferredRegion: region }));
}

/* -------------------------------------------------------------------------
 * Project / service read + write helpers used by the bot menus.
 * Each one resolves the account token here so menus never handle tokens.
 * ---------------------------------------------------------------------- */

export interface ServiceRef {
  accountId: string;
  projectId: string;
  serviceId: string;
  environmentId?: string;
}

export function listProjects(accountId: string) {
  const account = findAccount(accountId);
  if (!account) return [];
  return (account.projects || []).filter((p: any) => !p.isDeletedOnRailway);
}

export function findProject(accountId: string, projectId: string) {
  return listProjects(accountId).find((p: any) => p.id === projectId);
}

export function findService(ref: ServiceRef) {
  const project = findProject(ref.accountId, ref.projectId);
  return project?.services?.find((s: any) => s.id === ref.serviceId);
}

export function servicesOfAccount(accountId: string) {
  const out: {
    ref: ServiceRef;
    name: string;
    status: string;
    projectName: string;
    port?: number;
    domains: string[];
  }[] = [];
  for (const p of listProjects(accountId)) {
    for (const s of p.services || []) {
      out.push({
        ref: {
          accountId,
          projectId: p.id,
          serviceId: s.id,
          environmentId: p.defaultEnvironmentId || undefined,
        },
        name: s.name || 'بدون نام',
        status: s.status || 'unknown',
        projectName: p.name || 'بدون نام',
        port: s.port,
        domains: (s.domains || []).map((d: any) => (typeof d === 'string' ? d : d.domain)),
      });
    }
  }
  return out;
}


/* ------------------------------------------------- targeted state patches
 * Post-mutation freshness without a full account re-sync: when the mutation
 * result carries enough data, patch just that slice of persisted state.
 * Menus read state, so a patch is exactly as fresh as a sync for the fields
 * it covers — at zero upstream calls. */

export async function patchAccount(
  accountId: string,
  fn: (account: RailwayAccount) => RailwayAccount
): Promise<void> {
  await mutateState((raw) => {
    const accounts = Array.isArray(raw.accounts) ? [...(raw.accounts as RailwayAccount[])] : [];
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx !== -1) accounts[idx] = fn(accounts[idx]);
    return accounts;
  });
}

function mapService(
  account: RailwayAccount,
  ref: ServiceRef,
  fn: (service: any) => any | null
): RailwayAccount {
  return {
    ...account,
    projects: (account.projects || []).map((proj: any) => {
      if (proj.id !== ref.projectId) return proj;
      const services = (proj.services || [])
        .map((srv: any) => (srv.id === ref.serviceId ? fn(srv) : srv))
        .filter(Boolean);
      return { ...proj, services };
    }),
  };
}

/** Remove one service from state (after serviceDelete). */
export async function patchRemoveService(ref: ServiceRef): Promise<void> {
  await patchAccount(ref.accountId, (acc) => mapService(acc, ref, () => null));
}

/** Mark one project deleted in state (after projectDelete), mirroring what
 *  the next sync would report. */
export async function patchMarkProjectDeleted(accountId: string, projectId: string): Promise<void> {
  await patchAccount(accountId, (acc) => ({
    ...acc,
    projects: (acc.projects || []).map((proj: any) =>
      proj.id === projectId
        ? {
            ...proj,
            isDeletedOnRailway: true,
            deletedAt: new Date().toISOString(),
            volumes: [],
            services: (proj.services || []).map((srv: any) => ({ ...srv, status: 'stopped' })),
          }
        : proj
    ),
  }));
}

/** Add/replace one domain entry on a service (after domain creation). */
export async function patchAddServiceDomain(
  ref: ServiceRef,
  domain: { id: string; domain: string; targetPort?: number | null; kind: 'service' | 'custom'; environmentId?: string }
): Promise<void> {
  if (!domain.id || !domain.domain) return;
  await patchAccount(ref.accountId, (acc) =>
    mapService(acc, ref, (srv) => ({
      ...srv,
      domains: [domain, ...(srv.domains || []).filter((d: any) => d?.id !== domain.id)],
      ...(domain.targetPort ? { port: domain.targetPort } : {}),
    }))
  );
}

/** Remove one domain entry from a service (after domain deletion). */
export async function patchRemoveServiceDomain(ref: ServiceRef, domainId: string): Promise<void> {
  await patchAccount(ref.accountId, (acc) =>
    mapService(acc, ref, (srv) => ({
      ...srv,
      domains: (srv.domains || []).filter((d: any) => d?.id !== domainId),
    }))
  );
}

/** Add/remove a project volume entry (detail-screen count freshness; the
 *  volumes screen itself always fetches live instances). */
export async function patchProjectVolume(
  accountId: string,
  projectId: string,
  volume: { id: string; name: string } | null,
  removeVolumeId?: string
): Promise<void> {
  await patchAccount(accountId, (acc) => ({
    ...acc,
    projects: (acc.projects || []).map((proj: any) => {
      if (proj.id !== projectId) return proj;
      let volumes = (proj.volumes || []).filter((v: any) => v?.id !== removeVolumeId);
      if (volume?.id && !volumes.some((v: any) => v.id === volume.id)) {
        volumes = [...volumes, volume];
      }
      return { ...proj, volumes };
    }),
  }));
}

/** Create an empty project. Returns the project id. */
export async function createProject(accountId: string, name: string): Promise<string> {
  const account = findAccount(accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/project/create', {
    token: account.token,
    workspaceId: account.workspaceId,
    name,
  });
  const created = data?.data?.projectCreate;
  const id = created?.id;
  if (!id) throw new Error(data?.errors?.[0]?.message || 'ساخت پروژه ناموفق بود');
  // Targeted patch: the mutation result carries everything a sync would
  // report for a brand-new empty project.
  await patchAccount(accountId, (acc) => ({
    ...acc,
    projects: [
      ...(acc.projects || []).filter((proj: any) => proj.id !== id),
      {
        id,
        accountId,
        name: created.name || name,
        description: created.description || '',
        environment: 'production',
        defaultEnvironmentId: created.environments?.edges?.[0]?.node?.id || '',
        services: [],
        volumes: [],
        createdAt: created.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        isExternal: true,
        isDeletedOnRailway: false,
      } as any,
    ],
  }));
  return id;
}

/** Create a service from a Docker image (or empty service when image is null). */
export async function createService(
  accountId: string,
  projectId: string,
  opts: { name: string; image?: string; port?: number; variables?: Record<string, string> }
): Promise<{ serviceId: string | null; projectId: string }> {
  const account = findAccount(accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const project = findProject(accountId, projectId);
  const data = await apiPost<any>('/api/railway/deploy/service-create', {
    token: account.token,
    projectId,
    environmentId: project?.defaultEnvironmentId,
    name: opts.name,
    image: opts.image || undefined,
    variables: opts.variables,
  });
  if (data?.errors?.length) {
    throw new Error(data.errors[0]?.message || 'ساخت سرویس ناموفق بود');
  }
  const serviceId = data?.data?.serviceCreate?.id || null;
  const resolvedProjectId = data?.resolvedProjectId || projectId;
  // Targeted patch when the project is known locally; if Railway resolved a
  // different (auto-created/replacement) project we do not have, fall back
  // to a stale-mark + sync through the shared single-flight path.
  const knownProject = findProject(accountId, resolvedProjectId);
  if (serviceId && knownProject) {
    const nowIso = new Date().toISOString();
    await patchAccount(accountId, (acc) => ({
      ...acc,
      projects: (acc.projects || []).map((proj: any) => {
        if (proj.id !== resolvedProjectId) return proj;
        const existing = (proj.services || []).find((srv: any) => srv.id === serviceId);
        const row = {
          ...(existing || {}),
          id: serviceId,
          projectId: resolvedProjectId,
          accountId,
          name: data?.data?.serviceCreate?.name || opts.name,
          icon: existing?.icon || '',
          templateType: 'custom',
          imageOrRepo: opts.image || 'railway-hosted',
          sourceKind: opts.image ? 'image' : 'upload',
          status: existing?.status || 'deploying',
          latestDeploymentId: existing?.latestDeploymentId || '',
          deploymentStatus: existing?.deploymentStatus || '',
          deploymentStatusAt: existing?.deploymentStatusAt || '',
          deploymentStopped: false,
          cpuUsage: 0,
          memoryUsage: 0,
          memoryLimit: 512,
          networkIn: 0,
          networkOut: 0,
          uptime: existing?.uptime || 'در انتظار اولین استقرار',
          restartsCount: 0,
          region: 'us-east-1',
          port: opts.port || existing?.port || 8080,
          healthEndpoint: '/health',
          domains: existing?.domains || [],
          envVars: {},
          createdAt: existing?.createdAt || nowIso,
          updatedAt: nowIso,
          historyMetrics: [],
        };
        return {
          ...proj,
          services: existing
            ? proj.services.map((srv: any) => (srv.id === serviceId ? row : srv))
            : [...(proj.services || []), row],
        };
      }),
    }));
  } else {
    markAccountStale(accountId);
    await syncAccount(accountId).catch(() => {});
  }
  return { serviceId, projectId: resolvedProjectId };
}

/** Attach a free *.up.railway.app subdomain to a service. */
export async function createSubdomain(ref: ServiceRef, targetPort: number): Promise<string> {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/domain/create-subdomain', {
    token: account.token,
    projectId: ref.projectId,
    environmentId: ref.environmentId,
    serviceId: ref.serviceId,
    targetPort,
  });
  if (data?.errors?.length) {
    throw new Error(data.errors[0]?.message || 'ساخت دامنه ناموفق بود');
  }
  const created = data?.data?.serviceDomainCreate;
  if (created?.id && created?.domain) {
    await patchAddServiceDomain(ref, {
      id: created.id,
      domain: created.domain,
      targetPort,
      kind: 'service',
      environmentId: ref.environmentId,
    });
  }
  return created?.domain || '';
}

export async function listDomains(ref: ServiceRef) {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/domains', {
    token: account.token,
    projectId: ref.projectId,
    serviceId: ref.serviceId,
    environmentId: ref.environmentId,
  });
  return Array.isArray(data?.domains) ? data.domains : [];
}

export async function deleteDomain(
  accountId: string,
  id: string,
  kind: 'service' | 'custom',
  ref?: ServiceRef
) {
  const account = findAccount(accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/domain/delete', { token: account.token, id, kind });
  if (data?.errors?.length) throw new Error(data.errors[0]?.message || 'حذف دامنه ناموفق بود');
  if (ref) await patchRemoveServiceDomain(ref, id);
}

export async function upsertVariable(ref: ServiceRef, name: string, value: string) {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/variables/upsert', {
    token: account.token,
    projectId: ref.projectId,
    environmentId: ref.environmentId,
    serviceId: ref.serviceId,
    name,
    value,
    skipDeploys: true,
  });
  if (data?.errors?.length) throw new Error(data.errors[0]?.message || 'ذخیره متغیر ناموفق بود');
}

export async function deleteVariable(ref: ServiceRef, name: string) {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/variables/delete', {
    token: account.token,
    projectId: ref.projectId,
    environmentId: ref.environmentId,
    serviceId: ref.serviceId,
    name,
  });
  if (data?.errors?.length) throw new Error(data.errors[0]?.message || 'حذف متغیر ناموفق بود');
}

/** Live variables for one service, fetched on demand (sync no longer carries
 *  them). Concurrent opens for the same service share one request; there is
 *  deliberately no result cache, so the vars screen is always fresh. */
const listVariablesFlight = createSingleFlight<Record<string, string>>();
export function listVariables(ref: ServiceRef): Promise<Record<string, string>> {
  const key = `${ref.accountId}:${ref.projectId}:${ref.serviceId}`;
  return listVariablesFlight(key, async () => {
    const account = findAccount(ref.accountId);
    if (!account) throw new Error('اکانت یافت نشد');
    const project = findProject(ref.accountId, ref.projectId);
    const data = await apiPost<any>('/api/railway/variables', {
      token: account.token,
      projectId: ref.projectId,
      serviceId: ref.serviceId,
      environmentId: ref.environmentId || project?.defaultEnvironmentId,
    });
    if (!data?.variables || typeof data.variables !== 'object') {
      throw new Error(data?.error || 'دریافت متغیرها ناموفق بود');
    }
    return data.variables as Record<string, string>;
  });
}

/** Batch variable upserts with bounded concurrency (≤4). Every entry is
 *  attempted; returns the names that failed. */
export async function upsertVariables(
  ref: ServiceRef,
  entries: [string, string][]
): Promise<string[]> {
  const results = await mapWithLimitSettled(entries, 4, async ([name, value]) => {
    await upsertVariable(ref, name, value);
  });
  return results
    .map((r, i) => (r.status === 'rejected' ? entries[i][0] : null))
    .filter(Boolean) as string[];
}

export async function listVolumes(ref: ServiceRef) {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const project = findProject(ref.accountId, ref.projectId);
  const envId = ref.environmentId || project?.defaultEnvironmentId;
  if (!envId) return [];
  const data = await apiPost<any>('/api/railway/volume/instances', {
    token: account.token,
    environmentId: envId,
  });
  const instances = Array.isArray(data?.instances) ? data.instances : [];
  return instances.filter((v: any) => !v.serviceId || v.serviceId === ref.serviceId);
}

export async function createVolume(ref: ServiceRef, mountPath: string) {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/volume/create', {
    token: account.token,
    projectId: ref.projectId,
    serviceId: ref.serviceId,
    environmentId: ref.environmentId,
    mountPath,
  });
  if (data?.errors?.length) throw new Error(data.errors[0]?.message || 'ساخت ولوم ناموفق بود');
  const created = data?.data?.volumeCreate;
  if (created?.id) {
    await patchProjectVolume(ref.accountId, ref.projectId, {
      id: created.id,
      name: created.name || '',
    });
  }
}

export async function deleteVolume(accountId: string, volumeId: string, projectId?: string) {
  const account = findAccount(accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/volume/delete', { token: account.token, volumeId });
  if (data?.errors?.length) throw new Error(data.errors[0]?.message || 'حذف ولوم ناموفق بود');
  if (projectId) await patchProjectVolume(accountId, projectId, null, volumeId);
}

export async function updateServiceSettings(
  ref: ServiceRef,
  input: {
    buildCommand?: string;
    startCommand?: string;
    rootDirectory?: string;
    healthcheckPath?: string;
    builder?: string;
  }
) {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const data = await apiPost<any>('/api/railway/service/instance-update', {
    token: account.token,
    serviceId: ref.serviceId,
    environmentId: ref.environmentId,
    ...input,
  });
  if (data?.errors?.length) throw new Error(data.errors[0]?.message || 'ذخیره تنظیمات ناموفق بود');
}

export async function fetchLogs(
  ref: ServiceRef,
  kind: 'deploy' | 'build'
): Promise<string> {
  const account = findAccount(ref.accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const service = findService(ref);
  const deploymentId = service?.latestDeploymentId;
  if (!deploymentId) return 'استقراری برای این سرویس ثبت نشده است.';

  const endpoint = kind === 'deploy' ? 'deployment-logs' : 'build-logs';
  const data = await apiPost<any>(`/api/railway/${endpoint}`, {
    token: account.token,
    deploymentId,
    limit: 300,
  });
  const logs = data?.data?.deploymentLogs || data?.data?.buildLogs || [];
  if (!Array.isArray(logs) || logs.length === 0) return 'لاگی یافت نشد.';
  return logs
    .map((l: any) => `[${l?.severity || 'info'}] ${l?.message ?? ''}`)
    .join('\n');
}

/** Deploy a GitHub repo into a project and poll until the deployment settles. */
export async function deployGithub(
  accountId: string,
  projectId: string,
  repo: string,
  branch: string
): Promise<{ ok: boolean; serviceId?: string | null; status?: string; error?: string }> {
  const account = findAccount(accountId);
  if (!account) return { ok: false, error: 'اکانت یافت نشد' };

  const data = await apiPost<any>('/api/railway/deploy/github', {
    token: account.token,
    projectId,
    repo,
    branch,
  });
  if (data?.errors?.length) {
    return { ok: false, error: data.errors[0]?.message || 'دیپلوی GitHub ناموفق بود' };
  }

  const realProjectId = data?.resolvedProjectId || projectId;
  let serviceId: string | null = null;
  // githubRepoDeploy returns no service id; read it from the newest deployment.
  // Backoff 3s→8s→15s (cap), still ≤10 attempts: a slow-appearing service is
  // found instead of giving up after ~30s of flat 3s polling.
  for (let i = 0; i < 10 && !serviceId; i++) {
    const dep = await apiPost<any>('/api/railway/deployments', {
      token: account.token,
      projectId: realProjectId,
    }).catch(() => null);
    const edges = dep?.data?.deployments?.edges || [];
    const newest = edges
      .map((e: any) => e?.node)
      .filter((n: any) => n?.id)
      .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
    serviceId = newest?.serviceId || null;
    if (!serviceId && i < 9) await new Promise((r) => setTimeout(r, pollDelayMs(i)));
  }

  const settled = await waitForDeployment(accountId, realProjectId, serviceId);
  // New service/status only Railway knows: stale-mark + sync via the shared
  // single-flight path (dedups against web sweeps and the monitor).
  markAccountStale(accountId);
  await syncAccount(accountId).catch(() => {});
  return { ok: true, serviceId, status: settled.status, error: settled.failed ? settled.status : undefined };
}

/** Poll the newest deployment of a service until it leaves the "deploying"
 *  states. Backoff 3s→8s→15s (cap): quick builds are noticed sooner than the
 *  old flat 8s loop, long builds cost about half the requests.
 *
 *  If NO deployment object for the service ever appears in successful list
 *  responses for 3 minutes, stop early with UNKNOWN (not a failure verdict):
 *  the deployments endpoint returns only the project's 5 newest, so a service
 *  pushed out of that window would otherwise be polled blindly for the full
 *  8 minutes and still report QUEUED. A deployment that HAS appeared is
 *  always waited out to the full timeout exactly as before. */
export async function waitForDeployment(
  accountId: string,
  projectId: string,
  serviceId: string | null,
  timeoutMs = 8 * 60_000
): Promise<{ status: string; failed: boolean }> {
  const account = findAccount(accountId);
  if (!account || !serviceId) return { status: 'UNKNOWN', failed: false };

  const started = Date.now();
  const pending = new Set(['BUILDING', 'DEPLOYING', 'INITIALIZING', 'QUEUED', 'WAITING', 'NEEDS_APPROVAL']);
  const NEVER_APPEARS_MS = 3 * 60_000;
  let status = 'QUEUED';
  let seenDeployment = false;
  let attempt = 0;

  while (Date.now() - started < timeoutMs) {
    const data = await apiPost<any>('/api/railway/deployments', {
      token: account.token,
      projectId,
    }).catch(() => null);
    const edges = data?.data?.deployments?.edges;
    if (Array.isArray(edges)) {
      const mine = edges
        .map((e: any) => e?.node)
        .filter((n: any) => n?.serviceId === serviceId)
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
      if (mine?.status) {
        seenDeployment = true;
        status = String(mine.status);
        if (!pending.has(status)) break;
      } else if (!seenDeployment && Date.now() - started >= NEVER_APPEARS_MS) {
        return { status: 'UNKNOWN', failed: false };
      }
    }
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(pollDelayMs(attempt++), remaining)));
  }

  return { status, failed: status === 'FAILED' || status === 'CRASHED' };
}

export async function deployDockerCompose(
  accountId: string,
  projectId: string,
  yaml: string
): Promise<{ ok: boolean; error?: string }> {
  const account = findAccount(accountId);
  if (!account) return { ok: false, error: 'اکانت یافت نشد' };
  const data = await apiPost<any>('/api/railway/deploy/docker-compose', {
    token: account.token,
    projectId,
    yaml,
  });
  const errors = data?.data?.dockerComposeImport?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    return { ok: false, error: errors.join(' | ') };
  }
  markAccountStale(accountId);
  await syncAccount(accountId).catch(() => {});
  return { ok: true };
}

/** Upload a .tar.gz source archive; returns the service id Railway created. */
export async function deploySourceUpload(
  accountId: string,
  projectId: string,
  archive: Buffer,
  name?: string
): Promise<{ ok: boolean; serviceId?: string | null; status?: string; error?: string }> {
  const account = findAccount(accountId);
  if (!account) throw new Error('اکانت یافت نشد');
  const project = findProject(accountId, projectId);

  const params = new URLSearchParams({ projectId });
  if (project?.defaultEnvironmentId) params.set('environmentId', project.defaultEnvironmentId);
  if (name) params.set('name', name);

  const res = await fetch(`${base()}/api/railway/deploy/source-upload?${params.toString()}`, {
    method: 'POST',
    headers: {
      ...headers(),
      'Content-Type': 'application/gzip',
      'x-railway-token': account.token,
    },
    body: new Uint8Array(archive),
    // Source archives can be large and Railway's /up is slow to accept them.
    signal: AbortSignal.timeout(600_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: (data as any)?.error || `HTTP ${res.status}` };
  }
  const payload = data as any;
  const serviceId = payload?.serviceId || null;
  const realProjectId = payload?.resolvedProjectId || projectId;
  const settled = await waitForDeployment(accountId, realProjectId, serviceId);
  markAccountStale(accountId);
  await syncAccount(accountId).catch(() => {});
  return {
    ok: true,
    serviceId,
    status: settled.status,
    error: settled.failed ? settled.status : undefined,
  };
}
/* ------------------------------------------------------------- backups */

/** Full state payload as sent for a backup (accounts + alerts + telegram). */
export function buildBackupPayload(): string {
  const state = readState() || { accounts: [], alerts: [], updatedAt: null };
  const telegram = readTelegram();
  return JSON.stringify(
    {
      accounts: state.accounts,
      alerts: state.alerts,
      ...(telegram ? { telegram } : {}),
      exportedAt: new Date().toISOString(),
    },
    null,
    2
  );
}

/** Record where the last backup lives, so "restore last" works after a restart. */
export function rememberBackup(fileId: string, fileName: string, messageId: number): void {
  const cfg = readTelegram();
  if (!cfg) return;
  writeTelegram({
    ...cfg,
    lastBackupAt: new Date().toISOString(),
    lastBackupFileId: fileId,
    lastBackupFileName: fileName,
    lastBackupMessageId: messageId,
  });
}

export function lastBackupRecord() {
  const cfg = readTelegram();
  if (!cfg?.lastBackupFileId) return null;
  return {
    fileId: cfg.lastBackupFileId,
    fileName: cfg.lastBackupFileName || 'backup.json',
    at: cfg.lastBackupAt || null,
  };
}

export type RestoreResult = { ok: true; accounts: number; alerts: number } | { ok: false; error: string };

/** Validate + apply a backup JSON payload (same rules as the web restore). */
export function applyBackupJson(raw: string): RestoreResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'فایل JSON معتبر نیست' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'فایل بکاپ باید یک آبجکت JSON باشد' };
  }
  const body = parsed as Record<string, unknown>;
  if (!Array.isArray(body.accounts) || !Array.isArray(body.alerts)) {
    return { ok: false, error: 'فایل بکاپ معتبر نیست (accounts/alerts پیدا نشد)' };
  }
  restoreState({
    accounts: body.accounts,
    alerts: body.alerts,
    telegram: body.telegram,
  });
  return { ok: true, accounts: body.accounts.length, alerts: body.alerts.length };
}
