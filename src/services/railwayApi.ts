/**
 * Railway API integration helper
 * Connects to the server-side proxy which interfaces with Railway's GraphQL API
 */
import { apiFetch as fetch, clearStoredToken, getStoredToken } from './authApi';

export interface ValidateTokenResponse {
  valid: boolean;
  user?: {
    id: string;
    name: string;
    email: string;
    username?: string;
    avatar?: string;
    projects?: {
      edges: Array<{
        node: {
          id: string;
          name: string;
          description?: string;
          updatedAt: string;
          services?: {
            edges: Array<{
              node: {
                id: string;
                name: string;
              };
            }>;
          };
        };
      }>;
    };
  };
  extractedInfo?: {
    workspaceId?: string;
    plan: 'Pro' | 'Hobby' | 'Free' | 'Trial';
    basePlan?: string;
    isTrialing?: boolean;
    trialDaysRemaining?: number | null;
    creditExpiresInDays?: number | null;
    billingPeriodEnd?: string | null;
    preferredRegion?: string | null;
    projectLimit?: number | null;
    serviceLimitPerProject?: number | null;
    creditLimit: number;
    creditUsed: number;
    creditRemaining: number;
    projectsCount: number;
    servicesCount: number;
    projects?: any[];
    /** True when validate's project sync failed; projects is empty and the
     *  regular sync sweep will fill them in. */
    projectsSyncFailed?: boolean;
  };
  error?: string;
}

export async function validateRailwayToken(token: string): Promise<ValidateTokenResponse> {
  try {
    const res = await fetch('/api/railway/validate-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token.trim() }),
    });
    return await res.json();
  } catch (err: any) {
    return {
      valid: false,
      error: err.message || 'Network error communicating with Railway validation service',
    };
  }
}

export async function syncRailwayProjects(token: string, priority = false): Promise<{
  projects?: any[];
  count?: number;
  error?: string;
  projectLimit?: number | null;
  serviceLimitPerProject?: number | null;
  isTrialing?: boolean;
  trialDaysRemaining?: number | null;
  creditExpiresInDays?: number | null;
  billingPeriodEnd?: string | null;
  preferredRegion?: string | null;
  creditLimit?: number | null;
  creditUsed?: number | null;
  creditRemaining?: number | null;
  plan?: string | null;
  staleSections?: { domains: string[]; deployments: string[]; auditWorkspaces: string[] };
  httpStatus?: number;
}> {
  try {
    const res = await fetch('/api/railway/sync-projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token.trim(), priority }),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { error: err.message || 'Failed to sync projects from Railway' };
  }
}

export async function executeRailwayGraphQL(token: string, query: string, variables = {}) {
  try {
    const res = await fetch('/api/railway/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token.trim(), query, variables }),
    });
    return await res.json();
  } catch (err: any) {
    return {
      errors: [{ message: err.message || 'GraphQL execution failed' }],
    };
  }
}

export async function createRailwayProject(
  token: string,
  name: string,
  description?: string,
  workspaceId?: string
) {
  try {
    const res = await fetch('/api/railway/project/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // workspaceId lets the server skip its workspace enumeration call.
      body: JSON.stringify({ token, name, description, workspaceId: workspaceId || undefined }),
    });
    const data = await res.json();
    // Preserve the HTTP status and our own limit-reached error code so callers can react
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Project creation failed' }] };
  }
}

export async function deleteRailwayProject(token: string, projectId: string) {
  try {
    const res = await fetch('/api/railway/project/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, projectId }),
    });
    const data = await res.json();
    // GraphQL errors come back as { errors: [...] }; server/network failures
    // come back as { error: "..." } — normalize both so callers can rely on
    // a single check and never mistake a failed delete for success.
    if (Array.isArray(data?.errors) && data.errors.length > 0) return data;
    if (!res.ok || data?.error) {
      return { errors: [{ message: data?.error || `Railway delete request failed (HTTP ${res.status})` }] };
    }
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Project deletion failed' }] };
  }
}

export async function deployGitHubRepoRailway(params: {
  token: string;
  projectId: string;
  /** Name for the auto-created project when the account has none. */
  projectName?: string;
  repo: string;
  branch?: string;
  environmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/deploy/github', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'GitHub repo deploy failed' }] };
  }
}

/** Checks Railway's access to a GitHub repo and returns its real default branch. */
export async function getGitHubRepoInfo(params: { token: string; repo: string }) {
  try {
    const res = await fetch('/api/railway/github/repo-info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'GitHub repo check failed' }] };
  }
}

export async function deployDockerComposeRailway(params: {
  token: string;
  projectId: string;
  projectName?: string;
  environmentId?: string;
  yaml: string;
}) {
  try {
    const res = await fetch('/api/railway/deploy/docker-compose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Docker compose import failed' }] };
  }
}

/** Response of Railway's private /up endpoint (the one `railway up` uses). */
export interface SourceUploadResult {
  deploymentId?: string;
  url?: string;
  logsUrl?: string;
  deploymentDomain?: string;
  /** Recovered from logsUrl — /up creates the service but does not return its id. */
  serviceId?: string | null;
  resolvedProjectId?: string;
  resolvedEnvironmentId?: string;
  error?: string;
  httpStatus?: number;
  /** The user cancelled the upload; not a failure to report as an error. */
  cancelled?: boolean;
}

/**
 * Uploads a locally built source archive (gzipped tar) so Railway builds and
 * deploys it with no GitHub repo involved. The archive is forwarded raw to
 * backboard's /up endpoint — the token goes in a header, not the URL.
 *
 * XHR instead of fetch: fetch still cannot report upload progress, and for a
 * 100MB archive on a slow uplink the user needs a real bar (bytes sent /
 * total), speed and a working cancel. The hub streams the body straight to
 * Railway with backpressure, so bytes leaving the browser track bytes
 * reaching Railway closely; once everything is sent, `onForwarding` fires
 * and the remaining wait (Railway accepting + queueing the build) is
 * indeterminate. Aborting `signal` aborts the XHR, which drops the hub
 * connection and in turn the hub's upstream request.
 */
export async function uploadRailwaySource(params: {
  token: string;
  projectId: string;
  environmentId?: string;
  serviceId?: string;
  message?: string;
  /** Applied after the upload — /up names the service itself. */
  name?: string;
  /** Name for the auto-created project when the account has none. */
  projectName?: string;
  archive: Blob;
  onProgress?: (loaded: number, total: number) => void;
  onForwarding?: () => void;
  signal?: AbortSignal;
}): Promise<SourceUploadResult> {
  const query = new URLSearchParams({ projectId: params.projectId });
  if (params.environmentId) query.set('environmentId', params.environmentId);
  if (params.serviceId) query.set('serviceId', params.serviceId);
  if (params.message) query.set('message', params.message);
  if (params.name) query.set('name', params.name);
  if (params.projectName) query.set('projectName', params.projectName);

  return new Promise<SourceUploadResult>((resolve) => {
    if (params.signal?.aborted) {
      resolve({ error: 'آپلود لغو شد.', cancelled: true });
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (result: SourceUploadResult) => {
      if (settled) return;
      settled = true;
      params.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      xhr.abort();
      finish({ error: 'آپلود لغو شد.', cancelled: true });
    };
    params.signal?.addEventListener('abort', onAbort);

    xhr.open('POST', `/api/railway/deploy/source-upload?${query.toString()}`);
    xhr.withCredentials = true;
    // Same ceiling apiFetch gives this route: a slow 200MB upload is
    // legitimate and must not be cut off client-side.
    xhr.timeout = 600_000;
    xhr.setRequestHeader('Content-Type', 'application/gzip');
    xhr.setRequestHeader('x-railway-token', params.token.trim());
    const hubToken = getStoredToken();
    if (hubToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${hubToken}`);
      xhr.setRequestHeader('x-hub-token', hubToken);
    }

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) params.onProgress?.(e.loaded, e.total);
    };
    xhr.upload.onload = () => params.onForwarding?.();
    xhr.onload = () => {
      // Mirror apiFetch: a 401 here means OUR session expired.
      if (xhr.status === 401) {
        clearStoredToken();
        window.dispatchEvent(new CustomEvent('hub:session_expired'));
      }
      let data: any = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (!data || typeof data !== 'object') {
        finish({
          error: `پاسخ نامعتبر از سرور (HTTP ${xhr.status}). دوباره تلاش کنید.`,
          httpStatus: xhr.status,
        });
        return;
      }
      data.httpStatus = xhr.status;
      finish(data);
    };
    xhr.onerror = () => finish({ error: 'آپلود سورس به ریلوی ناموفق بود (خطای شبکه).' });
    xhr.ontimeout = () =>
      finish({ error: 'آپلود بیش از حد طول کشید و متوقف شد. اتصال اینترنت را بررسی و دوباره تلاش کنید.' });
    xhr.onabort = () => finish({ error: 'آپلود لغو شد.', cancelled: true });
    xhr.send(params.archive);
  });
}

export async function createServiceRailway(params: {
  token: string;
  projectId: string;
  /** Name for the auto-created project when the account has none. */
  projectName?: string;
  name: string;
  icon?: string;
  image?: string;
  variables?: Record<string, string>;
}) {
  try {
    const res = await fetch('/api/railway/deploy/service-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Service creation failed' }] };
  }
}

/** Restarts the latest deployment of a service (deploymentRestart). */
export async function restartRailwayService(params: {
  token: string;
  projectId: string;
  serviceId: string;
  environmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/service/restart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Service restart failed' }] };
  }
}

/** Manual source update — re-pulls the current image tag (serviceInstanceRedeploy)
 *  or deploys the latest commit (serviceInstanceDeploy + latestCommit). Unlike
 *  redeployRailwayService, this resolves the source again instead of replaying
 *  the old deployment, which is what actually picks up a new `:latest` image. */
export async function manualUpdateRailwayService(params: {
  token: string;
  projectId: string;
  serviceId: string;
  environmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/service/manual-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Manual source update failed' }] };
  }
}

/** Queues a new deployment from the same source (deploymentRedeploy). */
export async function redeployRailwayService(params: {
  token: string;
  projectId: string;
  serviceId: string;
  environmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/service/redeploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Service redeploy failed' }] };
  }
}

/** Stops the latest deployment of a service (deploymentStop). */
export async function stopRailwayService(params: {
  token: string;
  projectId: string;
  serviceId: string;
  environmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/service/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Service stop failed' }] };
  }
}

/** Deletes a service on Railway for real (serviceDelete). */
export async function deleteRailwayService(params: {
  token: string;
  serviceId: string;
  environmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/service/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Service deletion failed' }] };
  }
}

/* ------------------------------------------------ lazy service variables
 * Sync no longer carries env vars; they are fetched per service when a
 * variables view opens. This bounded in-memory cache (64 services, 60s TTL)
 * makes reopening a modal instant without persisting secret values anywhere.
 * Entries are invalidated after upsert/delete and on manual refresh; a
 * forced fetch always bypasses it. Concurrent opens share one request. */
const VARIABLES_CACHE_MAX = 64;
const VARIABLES_CACHE_TTL_MS = 60_000;
const variablesCache = new Map<string, { vars: Record<string, string>; at: number }>();
const variablesInFlight = new Map<string, Promise<{ variables?: Record<string, string>; error?: string }>>();

export function peekCachedServiceVariables(serviceId: string): Record<string, string> | null {
  const entry = variablesCache.get(serviceId);
  if (!entry || Date.now() - entry.at >= VARIABLES_CACHE_TTL_MS) return null;
  return entry.vars;
}

export function setCachedServiceVariables(serviceId: string, vars: Record<string, string>): void {
  variablesCache.delete(serviceId);
  variablesCache.set(serviceId, { vars, at: Date.now() });
  while (variablesCache.size > VARIABLES_CACHE_MAX) {
    const oldest = variablesCache.keys().next().value;
    if (oldest === undefined) break;
    variablesCache.delete(oldest);
  }
}

export function invalidateServiceVariables(serviceId?: string): void {
  if (serviceId) variablesCache.delete(serviceId);
  else variablesCache.clear();
}

/** Fetches one service's real variables (RAILWAY_* already stripped
 *  server-side). Returns { error } on failure — never a false-empty map. */
export async function getRailwayServiceVariables(
  params: { token: string; projectId: string; serviceId: string; environmentId?: string },
  opts: { force?: boolean } = {}
): Promise<{ variables?: Record<string, string>; environmentId?: string; error?: string }> {
  if (!opts.force) {
    const cached = peekCachedServiceVariables(params.serviceId);
    if (cached) return { variables: cached };
    const inFlight = variablesInFlight.get(params.serviceId);
    if (inFlight) return inFlight;
  }
  let request!: Promise<{ variables?: Record<string, string>; environmentId?: string; error?: string }>;
  request = (async () => {
    try {
      const res = await fetch('/api/railway/variables', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.error || !data?.variables || typeof data.variables !== 'object') {
        return { error: data?.error || `دریافت متغیرها از ریلوی ناموفق بود (HTTP ${res.status})` };
      }
      setCachedServiceVariables(params.serviceId, data.variables);
      return { variables: data.variables as Record<string, string>, environmentId: data.environmentId };
    } catch (err: any) {
      return { error: err.message || 'دریافت متغیرها از ریلوی ناموفق بود' };
    } finally {
      if (variablesInFlight.get(params.serviceId) === request) {
        variablesInFlight.delete(params.serviceId);
      }
    }
  })();
  variablesInFlight.set(params.serviceId, request);
  return request;
}

export async function upsertRailwayVariable(params: {
  token: string;
  projectId: string;
  environmentId?: string;
  serviceId?: string;
  name: string;
  value: string;
  skipDeploys?: boolean;
}) {
  try {
    const res = await fetch('/api/railway/variables/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Variable upsert failed' }] };
  }
}

export async function deleteRailwayVariable(params: {
  token: string;
  projectId: string;
  environmentId?: string;
  /** Scopes the delete to one service instead of the whole environment. */
  serviceId?: string;
  name: string;
}) {
  try {
    const res = await fetch('/api/railway/variables/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Variable delete failed' }] };
  }
}

export async function createRailwaySubdomain(params: {
  token: string;
  projectId: string;
  environmentId?: string;
  serviceId: string;
  targetPort?: number;
}) {
  try {
    const res = await fetch('/api/railway/domain/create-subdomain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Subdomain creation failed' }] };
  }
}

export async function createRailwayCustomDomain(params: {
  token: string;
  projectId: string;
  environmentId?: string;
  serviceId: string;
  domain: string;
  targetPort?: number;
}) {
  try {
    const res = await fetch('/api/railway/domain/create-custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Custom domain creation failed' }] };
  }
}

/** Sets the ACCOUNT-level default region (workspace.preferredRegion).
 *  Applies to new services/volumes — not existing ones. */
export async function setRailwayRegion(params: {
  token: string;
  region: string;
  workspaceId?: string;
}) {
  try {
    const res = await fetch('/api/railway/workspace/region', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Failed to update account region' }] };
  }
}

/** Lists real domains (service + custom) for a Railway service. */
export async function getRailwayServiceDomains(params: {
  token: string;
  projectId: string;
  serviceId: string;
  environmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/domains', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Failed to list domains' }] };
  }
}

/** Deletes a domain on Railway: kind 'service' → serviceDomainDelete, 'custom' → customDomainDelete. */
export async function deleteRailwayDomain(params: {
  token: string;
  id: string;
  kind: 'service' | 'custom';
}) {
  try {
    const res = await fetch('/api/railway/domain/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Domain deletion failed' }] };
  }
}

/** Real service telemetry (CPU/memory/network) from Railway's metrics query. */
export async function getRailwayServiceMetrics(params: {
  token: string;
  measurements: string[];
  startDate: string;
  endDate?: string;
  serviceId?: string;
  projectId?: string;
  environmentId?: string;
  sampleRateSeconds?: number;
  /** Selected service: jump the server-side upstream queue. */
  priority?: boolean;
}) {
  try {
    const res = await fetch('/api/railway/metrics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(20_000),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Failed to fetch metrics' }] };
  }
}

/** Lists recent deployments for a project — used to poll githubRepoDeploy. */
export async function getRailwayDeployments(params: { token: string; projectId: string }) {
  try {
    const res = await fetch('/api/railway/deployments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Failed to list deployments' }] };
  }
}

/** Build logs — where a failed build explains itself. Runtime `deploymentLogs`
 *  is empty for a deployment that never got to run. */
export async function getRailwayBuildLogs(params: {
  token: string;
  deploymentId: string;
  limit?: number;
}) {
  try {
    const res = await fetch('/api/railway/build-logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Failed to fetch build logs' }] };
  }
}

/** Build/run logs for a deployment (direct array — no edges). */
export async function getRailwayDeploymentLogs(params: {
  token: string;
  deploymentId: string;
  limit?: number;
}) {
  try {
    const res = await fetch('/api/railway/deployment-logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Failed to fetch deployment logs' }] };
  }
}

/** Fixes targetPort on an existing *.up.railway.app domain (serviceDomainUpdate). */
export async function updateRailwaySubdomainPort(params: {
  token: string;
  projectId?: string;
  environmentId?: string;
  serviceId: string;
  serviceDomainId: string;
  domain: string;
  targetPort: number;
}) {
  try {
    const res = await fetch('/api/railway/domain/update-subdomain-port', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Subdomain port update failed' }] };
  }
}

/** Issues the TLS certificate for a custom domain after DNS is pointed at Railway. */
export async function issueRailwayCustomDomainCert(params: {
  token: string;
  customDomainId: string;
}) {
  try {
    const res = await fetch('/api/railway/domain/issue-custom-cert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Certificate issuance failed' }] };
  }
}

/** Rename the workspace on Railway itself (workspaceUpdate). */
export async function renameRailwayWorkspace(params: {
  token: string;
  workspaceId?: string;
  name: string;
}): Promise<{ ok?: boolean; error?: string }> {
  try {
    const res = await fetch('/api/railway/account/rename-workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return { error: data.error || 'تغییر اسم ورک‌اسپیس در ریلوی ناموفق بود.' };
    }
    return data;
  } catch (err: any) {
    return { error: err.message || 'تغییر اسم ورک‌اسپیس در ریلوی ناموفق بود.' };
  }
}

/** Convert an expired-Trial account to the Free plan via Railway's API. */
export async function convertRailwayAccountToFree(params: {
  token: string;
  workspaceId?: string;
}): Promise<{ ok?: boolean; planBefore?: string | null; planAfter?: string | null; error?: string }> {
  try {
    const res = await fetch('/api/railway/account/convert-to-free', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return { error: data.error || 'تبدیل به پلن Free ناموفق بود.' };
    }
    return data;
  } catch (err: any) {
    return { error: err.message || 'تبدیل به پلن Free ناموفق بود.' };
  }
}

export interface RailwayInstanceConfig {
  builder: string | null;
  buildCommand: string | null;
  startCommand: string | null;
  rootDirectory: string | null;
  healthcheckPath: string | null;
}

/** Current build/run config of a service, straight from Railway. */
export async function fetchRailwayServiceInstanceConfig(params: {
  token: string;
  projectId?: string;
  serviceId: string;
  environmentId?: string;
}): Promise<{ config?: RailwayInstanceConfig; error?: string }> {
  try {
    const res = await fetch('/api/railway/service/instance-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return { error: data.error || 'خواندن تنظیمات بیلد از ریلوی ناموفق بود.' };
    }
    return { config: data.config };
  } catch (err: any) {
    return { error: err.message || 'خواندن تنظیمات بیلد از ریلوی ناموفق بود.' };
  }
}

export async function updateRailwayServiceInstance(params: {
  token: string;
  serviceId: string;
  environmentId?: string;
  buildCommand?: string;
  startCommand?: string;
  builder?: string;
  rootDirectory?: string;
  healthcheckPath?: string;
  region?: string;
}) {
  try {
    const res = await fetch('/api/railway/service/instance-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Service instance update failed' }] };
  }
}

export async function createRailwayVolume(params: {
  token: string;
  projectId: string;
  environmentId?: string;
  serviceId: string;
  mountPath?: string;
  region?: string;
}) {
  try {
    const res = await fetch('/api/railway/volume/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Volume creation failed' }] };
  }
}

/** Deletes a persistent volume (volumeDelete). The data on the disk goes with it. */
export async function deleteRailwayVolume(params: { token: string; volumeId: string }) {
  try {
    const res = await fetch('/api/railway/volume/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Volume deletion failed' }] };
  }
}

/** Volume instances of an environment (state / serviceId / isPendingDeletion /
 *  mountPath / size) — `project.volumes` carries none of that. */
export async function getRailwayVolumeInstances(params: {
  token: string;
  environmentId: string;
}) {
  try {
    const res = await fetch('/api/railway/volume/instances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    data.httpStatus = res.status;
    return data;
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Failed to fetch volume instances' }] };
  }
}

export async function createRailwayEnvironment(params: {
  token: string;
  projectId: string;
  name: string;
  sourceEnvironmentId?: string;
}) {
  try {
    const res = await fetch('/api/railway/environment/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return await res.json();
  } catch (err: any) {
    return { errors: [{ message: err.message || 'Environment creation failed' }] };
  }
}
