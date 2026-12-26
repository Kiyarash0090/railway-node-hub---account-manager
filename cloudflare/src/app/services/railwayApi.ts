// CF adapter: same function signatures as the Railway version's
// railwayApi, but the `token` argument is the ACCOUNT ID — the real
// Railway token stays encrypted in D1 and is injected by the Worker
// (POST /api/accounts/:id/railway). It never reaches the browser.
import { apiFetch as fetch } from './authApi';

export interface ValidateTokenResponse {
  valid: boolean;
  user?: { id: string; name: string; email: string };
  extractedInfo?: Record<string, unknown>;
  error?: string;
}

async function op(accountId: string, name: string, params: Record<string, unknown> = {}): Promise<any> {
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/railway`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: name, params }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) {
      return {
        error: data?.error || `درخواست ناموفق بود (HTTP ${res.status})`,
        errors: [{ message: data?.error || `درخواست ناموفق بود (HTTP ${res.status})` }],
        code: data?.code,
        httpStatus: res.status,
      };
    }
    const out = (data?.data ?? {}) as Record<string, any>;
    out.httpStatus = res.status;
    // Reference components read GraphQL-shaped nests (data.serviceCreate,
    // data.deployments.edges, data.deploymentLogs...); alias them.
    const nested: Record<string, unknown> = { ...out };
    if (out.project) nested.projectCreate = out.project;
    if (out.service) nested.serviceCreate = out.service;
    if (out.domain) {
      nested.serviceDomainCreate = out.domain;
      nested.customDomainCreate = out.domain;
    }
    if (Array.isArray(out.deployments)) {
      nested.deployments = { edges: out.deployments.map((node: unknown) => ({ node })) };
    }
    if (Array.isArray(out.logs)) {
      nested.deploymentLogs = out.logs;
      nested.buildLogs = out.logs;
    }
    if (out.ok !== undefined) {
      nested.variableUpsert = out.ok;
      nested.volumeDelete = out.ok;
      nested.githubRepoDeploy = out.ok;
    }
    out.data = nested;
    return out;
  } catch (err: any) {
    const message = err?.message || 'ارتباط با سرور برقرار نشد';
    return { error: message, errors: [{ message }] };
  }
}

const strip = (params: Record<string, unknown>) => {
  const { token: _t, ...rest } = params;
  return rest;
};

export async function validateRailwayToken(_token: string): Promise<ValidateTokenResponse> {
  // Account creation validates + syncs server-side in one call.
  return { valid: false, error: 'اعتبارسنجی هنگام افزودن اکانت انجام می‌شود' };
}

export async function syncRailwayProjects(_token: string, _priority = false): Promise<any> {
  return { error: 'سینک از مسیر اختصاصی انجام می‌شود' };
}

export async function executeRailwayGraphQL(_token: string, _query: string, _variables = {}) {
  return { errors: [{ message: 'GraphQL مستقیم در نسخه کلودفلر در دسترس نیست' }] };
}

export async function createRailwayProject(
  accountId: string, name: string, description?: string, workspaceId?: string,
) {
  return op(accountId, 'projectCreate', { name, description, workspaceId });
}

export async function deleteRailwayProject(accountId: string, projectId: string) {
  return op(accountId, 'projectDelete', { projectId });
}

export async function deployGitHubRepoRailway(params: {
  token: string; projectId: string; projectName?: string;
  repo: string; branch?: string; environmentId?: string;
}) {
  return op(params.token, 'deployGithub', strip(params));
}

export async function getGitHubRepoInfo(params: { token: string; repo: string }) {
  return op(params.token, 'githubRepoInfo', strip(params));
}

export async function deployDockerComposeRailway(params: {
  token: string; projectId: string; projectName?: string;
  environmentId?: string; yaml: string;
}) {
  return op(params.token, 'deployCompose', strip(params));
}

export interface SourceUploadResult {
  deploymentId?: string;
  url?: string;
  logsUrl?: string;
  deploymentDomain?: string;
  serviceId?: string | null;
  resolvedProjectId?: string;
  resolvedEnvironmentId?: string;
  error?: string;
  httpStatus?: number;
  cancelled?: boolean;
}

/** Browser-built tar.gz streams through the Worker to Railway /up.
 *  CF caps (Phase 5): 90MB compressed / 120MB uncompressed / 10k files. */
export async function uploadRailwaySource(params: {
  token: string;
  projectId: string;
  environmentId?: string;
  serviceId?: string;
  message?: string;
  name?: string;
  projectName?: string;
  archive: Blob;
  onProgress?: (loaded: number, total: number) => void;
  onForwarding?: () => void;
  signal?: AbortSignal;
}): Promise<SourceUploadResult> {
  const query = new URLSearchParams();
  if (params.projectId) query.set('projectId', params.projectId);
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
    xhr.open('POST',
      `/api/accounts/${encodeURIComponent(params.token)}/source-upload?${query.toString()}`);
    xhr.withCredentials = true;
    xhr.timeout = 600_000;
    xhr.setRequestHeader('Content-Type', 'application/gzip');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) params.onProgress?.(e.loaded, e.total);
    };
    xhr.upload.onload = () => params.onForwarding?.();
    xhr.onload = () => {
      if (xhr.status === 401) {
        window.dispatchEvent(new CustomEvent('hub:session_expired'));
      }
      let data: any = null;
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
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
    xhr.ontimeout = () => finish({
      error: 'آپلود بیش از حد طول کشید و متوقف شد. اتصال اینترنت را بررسی و دوباره تلاش کنید.',
    });
    xhr.onabort = () => finish({ error: 'آپلود لغو شد.', cancelled: true });
    xhr.send(params.archive);
  });
}

export async function createServiceRailway(params: {
  token: string; projectId: string; projectName?: string;
  name: string; icon?: string; image?: string;
  variables?: Record<string, string>;
}) {
  return op(params.token, 'deployServiceCreate', strip(params));
}

type ServiceParams = {
  token: string; projectId: string; serviceId: string; environmentId?: string;
};

export async function restartRailwayService(params: ServiceParams) {
  return op(params.token, 'serviceRestart', strip(params));
}
export async function manualUpdateRailwayService(params: ServiceParams) {
  return op(params.token, 'serviceManualUpdate', strip(params));
}
export async function redeployRailwayService(params: ServiceParams) {
  return op(params.token, 'serviceRedeploy', strip(params));
}
export async function stopRailwayService(params: ServiceParams) {
  return op(params.token, 'serviceStop', strip(params));
}
export async function deleteRailwayService(params: {
  token: string; serviceId: string; environmentId?: string;
}) {
  return op(params.token, 'serviceDelete', strip(params));
}

/* Lazy service variables cache (same discipline as the reference). */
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

export async function getRailwayServiceVariables(
  params: { token: string; projectId: string; serviceId: string; environmentId?: string },
  opts: { force?: boolean } = {},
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
      const r = await op(params.token, 'variablesList', strip(params));
      if (r?.error || !r?.variables || typeof r.variables !== 'object') {
        return { error: r?.error || 'دریافت متغیرها از ریلوی ناموفق بود' };
      }
      setCachedServiceVariables(params.serviceId, r.variables);
      return { variables: r.variables, environmentId: r.environmentId };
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
  token: string; projectId: string; environmentId?: string;
  serviceId?: string; name: string; value: string; skipDeploys?: boolean;
}) {
  return op(params.token, 'variableUpsert', strip(params));
}

export async function deleteRailwayVariable(params: {
  token: string; projectId: string; environmentId?: string;
  serviceId?: string; name: string;
}) {
  return op(params.token, 'variableDelete', strip(params));
}

export async function createRailwaySubdomain(params: {
  token: string; projectId: string; environmentId?: string;
  serviceId: string; targetPort?: number;
}) {
  return op(params.token, 'domainCreateSubdomain', strip(params));
}

export async function createRailwayCustomDomain(params: {
  token: string; projectId: string; environmentId?: string;
  serviceId: string; domain: string; targetPort?: number;
}) {
  return op(params.token, 'domainCreateCustom', strip(params));
}

export async function setRailwayRegion(params: {
  token: string; region: string; workspaceId?: string;
}) {
  return op(params.token, 'workspaceRegion', strip(params));
}

export async function getRailwayServiceDomains(params: {
  token: string; projectId: string; serviceId: string; environmentId?: string;
}) {
  return op(params.token, 'domainsList', strip(params));
}

export async function deleteRailwayDomain(params: {
  token: string; id: string; kind: 'service' | 'custom';
}) {
  return op(params.token, 'domainDelete', strip(params));
}

export async function getRailwayServiceMetrics(params: {
  token: string; measurements: string[]; startDate: string; endDate?: string;
  serviceId?: string; projectId?: string; environmentId?: string;
  sampleRateSeconds?: number; priority?: boolean;
}) {
  return op(params.token, 'metrics', strip(params));
}

export async function getRailwayDeployments(params: { token: string; projectId: string }) {
  return op(params.token, 'deploymentsList', strip(params));
}

export async function getRailwayBuildLogs(params: {
  token: string; deploymentId: string; limit?: number;
}) {
  return op(params.token, 'buildLogs', strip(params));
}

export async function getRailwayDeploymentLogs(params: {
  token: string; deploymentId: string; limit?: number;
}) {
  return op(params.token, 'deploymentLogs', strip(params));
}

export async function updateRailwaySubdomainPort(params: {
  token: string; projectId?: string; environmentId?: string;
  serviceId: string; serviceDomainId: string; domain: string; targetPort: number;
}) {
  return op(params.token, 'domainUpdatePort', strip(params));
}

export async function issueRailwayCustomDomainCert(params: {
  token: string; customDomainId: string;
}) {
  return op(params.token, 'domainIssueCert', strip(params));
}

export async function renameRailwayWorkspace(params: {
  token: string; workspaceId?: string; name: string;
}) {
  // Panel + workspace rename together, server-side.
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(params.token)}/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: params.name }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data?.error || 'تغییر نام ناموفق بود' };
    return { ok: true, warning: data?.warning };
  } catch (err: any) {
    return { error: err?.message || 'تغییر نام ناموفق بود' };
  }
}

export async function convertRailwayAccountToFree(params: {
  token: string; workspaceId?: string;
}) {
  return op(params.token, 'convertFree', strip(params));
}

export interface RailwayInstanceConfig {
  builder: string | null;
  buildCommand: string | null;
  startCommand: string | null;
  rootDirectory: string | null;
  healthcheckPath: string | null;
}

export async function fetchRailwayServiceInstanceConfig(params: {
  token: string; projectId?: string; serviceId: string; environmentId?: string;
}): Promise<{ config?: RailwayInstanceConfig; environmentId?: string; error?: string; code?: string }> {
  const r = await op(params.token, 'instanceConfig', strip(params));
  if (r?.error) return { error: r.error, code: r.code };
  return { config: r.config, environmentId: r.environmentId };
}

export async function updateRailwayServiceInstance(params: {
  token: string; serviceId: string; environmentId?: string;
  buildCommand?: string; startCommand?: string; builder?: string;
  rootDirectory?: string; healthcheckPath?: string; region?: string;
}) {
  return op(params.token, 'instanceUpdate', strip(params));
}

export async function createRailwayVolume(params: {
  token: string; projectId: string; environmentId?: string;
  serviceId: string; mountPath: string; region?: string;
}) {
  return op(params.token, 'volumeCreate', strip(params));
}

export async function deleteRailwayVolume(params: { token: string; volumeId: string }) {
  return op(params.token, 'volumeDelete', strip(params));
}

export async function getRailwayVolumeInstances(params: {
  token: string; environmentId: string;
}) {
  return op(params.token, 'volumeInstances', strip(params));
}

export async function createRailwayEnvironment(params: {
  token: string; projectId: string; name?: string;
}) {
  return op(params.token, 'environmentCreate', strip(params));
}
