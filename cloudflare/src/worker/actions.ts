// Phase 3: Railway service-management operations, ported from the
// Railway-hosted hub's /api/railway/* routes (server.ts) with the same
// GraphQL operations, variable construction and error nuances. Differences
// forced by the free plan: the token comes from D1 (never the request
// body), mutations are never retried (double-create risk), and errors are
// short Persian messages (detail kept in the message tail for the admin).
//
// Every op is 1-few upstream calls. Read-only ops (variables/domains/
// config/metrics/logs/deployments) never trigger a re-sync; mutations do
// (handled by the router) so the D1 cache reflects reality.

import {
  gql, RailwayError, classifyRailwayError, firstGraphqlError,
  type CallCounter,
} from './railway.ts';

type FetchFn = typeof fetch;
type Params = Record<string, any>;

const UUID_RE = /^[0-9a-f-]{36}$/i;
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && UUID_RE.test(v);

function badRequest(message: string): RailwayError {
  const e = new RailwayError('graphql', message);
  (e as any).httpStatus = 400;
  return e;
}
function conflict(message: string, code: string): RailwayError {
  const e = new RailwayError('graphql', message);
  (e as any).httpStatus = 409;
  (e as any).code = code;
  return e;
}

function need(p: Params, ...fields: string[]): void {
  for (const f of fields) {
    if (p[f] === undefined || p[f] === null || p[f] === '') {
      throw badRequest(`فیلد ${f} لازم است`);
    }
  }
}

interface Ctx { token: string; counter: CallCounter; fetchFn: FetchFn }

/** GraphQL call that throws a classified Persian error on failure.
 *  `field` names the expected data field; a missing field with errors is
 *  a failure, a missing field without errors is returned as null data
 *  (some queries legitimately return null). */
async function call(
  ctx: Ctx, query: string, variables: Record<string, unknown> | undefined,
  opts: { mutation?: boolean; field?: string } = {},
): Promise<any> {
  const { status, data, errors } = await gql(
    ctx.token, query, variables, ctx.counter, ctx.fetchFn,
    { retry: !opts.mutation });
  const payload = data?.data;
  if (errors.length || status >= 400) {
    // Partial data with errors: only usable when the field we need came
    // back (e.g. one aliased section failed). Callers that need strictness
    // check the field themselves.
    if (!opts.field || payload?.[opts.field] === undefined || payload?.[opts.field] === null) {
      throw classifyRailwayError(status, errors, ctx.counter);
    }
  }
  return payload ?? {};
}

const clampLimit = (value: unknown, fallback: number, max: number): number => {
  const n = Math.floor(Number(value));
  return !Number.isFinite(n) || n <= 0 ? fallback : Math.min(n, max);
};

export function normalizeGitHubRepo(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim()
    .replace(/^git@github\.com:/i, '')
    .replace(/^ssh:\/\/git@github\.com\//i, '')
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s) ? s : null;
}

const sanitizeProjectName = (name: unknown): string =>
  typeof name === 'string' ? name.trim().replace(/[^\w\- ]+/g, '').slice(0, 60) : '';

// --- target resolution (workspace/project/environment) ----------------------

interface Targets {
  workspaceId: string; projectId: string; environmentId: string;
  requestedProjectMissing: boolean;
}

async function resolveTargets(
  ctx: Ctx,
  opts: {
    projectId?: string; environmentId?: string; skipAutoCreate?: boolean;
    autoProjectName?: string; knownEnvironmentId?: string;
  } = {},
): Promise<Targets> {
  // Skip-if-UUID: caller already knows both ids; no upstream call.
  if (opts.projectId && isUuid(opts.knownEnvironmentId)) {
    return {
      workspaceId: '', projectId: opts.projectId,
      environmentId: opts.knownEnvironmentId, requestedProjectMissing: false,
    };
  }
  const data = await call(ctx, `query { me { id workspaces { id name projects {
    edges { node { id name environments { edges { node { id name } } } } } } } } }`,
    undefined, { field: 'me' });
  const ws = data.me?.workspaces?.[0];
  const workspaceId = ws?.id || '';
  const projects: any[] = (ws?.projects?.edges || []).map((e: any) => e?.node).filter(Boolean);
  const requestedProjectMissing = Boolean(
    opts.projectId && !projects.some((p) => p.id === opts.projectId));
  let project = projects.find((p) => p.id === opts.projectId) || projects[0] || null;
  let projectId = project?.id || opts.projectId || '';
  let environmentId = project?.environments?.edges?.[0]?.node?.id || '';

  if (!opts.skipAutoCreate && !projectId && workspaceId) {
    // Empty account: auto-create a project named after the service.
    try {
      const created = await call(ctx,
        `mutation CreateProject($input: ProjectCreateInput!) {
           projectCreate(input: $input) { id environments { edges { node { id } } } } }`,
        { input: { workspaceId, name: sanitizeProjectName(opts.autoProjectName) || 'Hub-Auto-Project' } },
        { mutation: true, field: 'projectCreate' });
      if (created.projectCreate?.id) {
        projectId = created.projectCreate.id;
        environmentId = created.projectCreate.environments?.edges?.[0]?.node?.id || '';
      }
    } catch { /* silent: caller 400s when still unresolved, like original */ }
  }
  return { workspaceId, projectId, environmentId, requestedProjectMissing };
}

async function fetchProjectQuota(ctx: Ctx, wsId: string): Promise<{ limit: number | null; current: number }> {
  try {
    const data = await call(ctx,
      `query GetQuota($wsId: String!) {
         workspace(workspaceId: $wsId) { subscriptionPlanLimit }
         projects(includeDeleted: false, workspaceId: $wsId) { edges { node { id } } } }`,
      { wsId });
    const limit = data.workspace?.subscriptionPlanLimit?.projects;
    return {
      limit: typeof limit === 'number' ? limit : null,
      current: Array.isArray(data.projects?.edges) ? data.projects.edges.length : 0,
    };
  } catch { return { limit: null, current: 0 }; }
}

async function createReplacementProject(
  ctx: Ctx, wsId: string, projectName?: string,
): Promise<{ projectId: string; environmentId: string }> {
  if (!wsId) throw conflict('ورک‌اسپیس این اکانت مشخص نیست', 'WORKSPACE_UNRESOLVED');
  const { limit, current } = await fetchProjectQuota(ctx, wsId);
  if (limit !== null && current >= limit) {
    throw conflict(
      `سقف پروژه این اکانت پر شده است (${current} از ${limit})`, 'PROJECT_LIMIT_REACHED');
  }
  const data = await call(ctx,
    `mutation CreateProject($input: ProjectCreateInput!) {
       projectCreate(input: $input) { id environments { edges { node { id } } } } }`,
    {
      input: {
        workspaceId: wsId,
        name: sanitizeProjectName(projectName) || 'Hub-Auto-Project',
        description: 'Created automatically during deploy — the requested project no longer exists',
      },
    },
    { mutation: true, field: 'projectCreate' });
  const id = data.projectCreate?.id;
  if (!id) throw conflict('ساخت پروژه جایگزین ناموفق بود', 'PROJECT_CREATE_FAILED');
  return {
    projectId: id,
    environmentId: data.projectCreate.environments?.edges?.[0]?.node?.id || '',
  };
}

/** Deploy target resolution shared by github/compose/service-create. */
export async function resolveDeployTarget(
  ctx: Ctx, p: Params,
): Promise<{ projectId: string; environmentId: string }> {
  const targets = await resolveTargets(ctx, {
    projectId: p.projectId || undefined,
    knownEnvironmentId: p.environmentId || undefined,
    autoProjectName: p.projectName || p.name,
  });
  if (p.projectId && targets.requestedProjectMissing) {
    const replacement = await createReplacementProject(
      ctx, targets.workspaceId, p.projectName || p.name);
    return replacement;
  }
  const environmentId =
    (typeof p.environmentId === 'string' && p.environmentId !== 'production' && p.environmentId)
    || targets.environmentId;
  if (!targets.projectId) throw badRequest('پروژه‌ای برای دیپلوی پیدا نشد');
  return { projectId: targets.projectId, environmentId };
}

async function latestDeployment(
  ctx: Ctx, projectId: string, serviceId: string, environmentId?: string,
): Promise<any | null> {
  try {
    const data = await call(ctx,
      `query GetServiceDeployments($input: DeploymentListInput!, $first: Int) {
         deployments(input: $input, first: $first) { edges { node {
           id status statusUpdatedAt createdAt serviceId environmentId deploymentStopped } } } }`,
      {
        input: {
          projectId, serviceId, includeDeleted: true,
          ...(environmentId ? { environmentId } : {}),
        },
        first: 25,
      });
    const nodes = (data.deployments?.edges || []).map((e: any) => e?.node).filter(Boolean);
    nodes.sort((a: any, b: any) =>
      new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    return nodes[0] || null;
  } catch { return null; }
}

async function deploymentTarget(ctx: Ctx, p: Params): Promise<any> {
  need(p, 'projectId', 'serviceId');
  const dep = await latestDeployment(ctx, p.projectId, p.serviceId, p.environmentId || undefined);
  if (!dep) throw conflict('هنوز استقراری برای این سرویس وجود ندارد', 'NO_DEPLOYMENT');
  return dep;
}

async function resolveEnvId(
  ctx: Ctx, p: Params, opts: { skipAutoCreate?: boolean } = {},
): Promise<string> {
  if (isUuid(p.environmentId)) return p.environmentId;
  const targets = await resolveTargets(ctx, {
    projectId: p.projectId || undefined,
    skipAutoCreate: opts.skipAutoCreate ?? true,
  });
  return targets.environmentId;
}

const KNOWN_REGIONS = ['iad', 'pdx', 'sfo', 'ams', 'sin'];
async function resolveRegionCode(ctx: Ctx, raw: string): Promise<string> {
  if (KNOWN_REGIONS.includes(raw)) return raw;
  try {
    const data = await call(ctx, 'query { regions { id name } }', undefined);
    const match = (data.regions || []).find((r: any) => r?.name === raw);
    return match?.id || raw;
  } catch { return raw; }
}

// --- operations ---------------------------------------------------------------

export interface OpResult { data: any; mutating: boolean }

type OpFn = (ctx: Ctx, p: Params) => Promise<OpResult>;
const mut = (data: any): OpResult => ({ data, mutating: true });
const read = (data: any): OpResult => ({ data, mutating: false });

export const OPS: Record<string, OpFn> = {
  async workspaceRegion(ctx, p) {
    need(p, 'region');
    if (!KNOWN_REGIONS.includes(p.region)) throw badRequest('ریجن معتبر نیست');
    let wsId = p.workspaceId || '';
    if (!wsId) {
      const data = await call(ctx, 'query { me { workspaces { id } } }', undefined, { field: 'me' });
      wsId = data.me?.workspaces?.[0]?.id || '';
    }
    if (!wsId) throw badRequest('ورک‌اسپیس این اکانت مشخص نیست');
    const data = await call(ctx,
      'mutation UpdateWorkspace($id: String!, $input: WorkspaceUpdateInput!) { workspaceUpdate(id: $id, input: $input) }',
      { id: wsId, input: { preferredRegion: p.region } }, { mutation: true });
    return mut({ ok: data.workspaceUpdate === true, region: p.region, workspaceId: wsId });
  },

  async projectCreate(ctx, p) {
    let wsId = p.workspaceId || '';
    if (!wsId) {
      wsId = (await resolveTargets(ctx, { skipAutoCreate: true })).workspaceId;
    }
    if (!wsId) throw badRequest('ورک‌اسپیس این اکانت مشخص نیست');
    const { limit, current } = await fetchProjectQuota(ctx, wsId);
    if (limit !== null && current >= limit) {
      throw conflict(`سقف پروژه این اکانت پر شده است (${current} از ${limit})`, 'PROJECT_LIMIT_REACHED');
    }
    const data = await call(ctx,
      `mutation CreateProject($input: ProjectCreateInput!) {
         projectCreate(input: $input) { id name description createdAt
           environments { edges { node { id name } } } } }`,
      {
        input: {
          workspaceId: wsId,
          name: p.name || 'New Railway Project',
          description: p.description || 'Created from Railway Hub Manager',
          isPublic: Boolean(p.isPublic),
        },
      },
      { mutation: true, field: 'projectCreate' });
    return mut({ project: data.projectCreate });
  },

  async projectDelete(ctx, p) {
    need(p, 'projectId');
    const data = await call(ctx,
      'mutation ProjectDelete($id: String!) { projectDelete(id: $id) }',
      { id: p.projectId }, { mutation: true });
    return mut({ ok: data.projectDelete === true });
  },

  async deployGithub(ctx, p) {
    const repo = normalizeGitHubRepo(p.repo);
    if (!repo) throw badRequest('آدرس ریپوی گیت‌هاب معتبر نیست (owner/repo)');
    const { projectId, environmentId } = await resolveDeployTarget(ctx, p);
    const branch = typeof p.branch === 'string' && p.branch.trim() ? p.branch.trim() : 'main';
    const data = await call(ctx,
      'mutation GitHubDeploy($input: GitHubRepoDeployInput!) { githubRepoDeploy(input: $input) }',
      {
        input: {
          projectId, repo, branch,
          ...(environmentId ? { environmentId } : {}),
        },
      },
      { mutation: true });
    return mut({
      ok: data.githubRepoDeploy === true,
      resolvedProjectId: projectId, resolvedEnvironmentId: environmentId, repo,
    });
  },

  async githubRepoInfo(ctx, p) {
    const repo = normalizeGitHubRepo(p.repo);
    if (!repo) throw badRequest('آدرس ریپوی گیت‌هاب معتبر نیست (owner/repo)');
    const [accessRes, repoRes] = await Promise.all([
      gql(ctx.token,
        'query GetRepoAccess($fullRepoName: String!) { gitHubRepoAccessAvailable(fullRepoName: $fullRepoName) { hasAccess isPublic } }',
        { fullRepoName: repo }, ctx.counter, ctx.fetchFn),
      gql(ctx.token,
        'query GetRepo($fullRepoName: String!) { githubRepo(fullRepoName: $fullRepoName) { fullName defaultBranch isPrivate name description } }',
        { fullRepoName: repo }, ctx.counter, ctx.fetchFn),
    ]);
    const githubRepo = repoRes.data?.data?.githubRepo ?? null;
    const access = accessRes.data?.data?.gitHubRepoAccessAvailable ?? null;
    return read({
      repo,
      githubRepo,
      gitHubRepoAccessAvailable: access,
      githubRepoError: firstGraphqlError(repoRes.errors) || null,
    });
  },

  async deployCompose(ctx, p) {
    need(p, 'yaml');
    const { projectId, environmentId } = await resolveDeployTarget(ctx, p);
    if (!environmentId) throw badRequest('محیط پروژه مشخص نیست');
    const data = await call(ctx,
      `mutation ImportCompose($projectId: String!, $environmentId: String!, $yaml: String!) {
         dockerComposeImport(projectId: $projectId, environmentId: $environmentId, yaml: $yaml) { errors patch } }`,
      { projectId, environmentId, yaml: String(p.yaml) },
      { mutation: true, field: 'dockerComposeImport' });
    const importErrors = data.dockerComposeImport?.errors;
    if (Array.isArray(importErrors) && importErrors.length) {
      throw badRequest(`خطای ایمپورت کامپوز: ${String(importErrors[0]?.message || importErrors[0]).slice(0, 200)}`);
    }
    return mut({
      ok: true, resolvedProjectId: projectId, resolvedEnvironmentId: environmentId,
    });
  },

  async deployServiceCreate(ctx, p) {
    const { projectId, environmentId } = await resolveDeployTarget(ctx, p);
    const variables = p.variables && typeof p.variables === 'object' && !Array.isArray(p.variables)
      ? Object.fromEntries(Object.entries(p.variables)
        .filter(([k, v]) => k && typeof v === 'string').slice(0, 100))
      : undefined;
    const data = await call(ctx,
      'mutation CreateService($input: ServiceCreateInput!) { serviceCreate(input: $input) { id name createdAt } }',
      {
        input: {
          projectId,
          environmentId,
          name: p.name || 'new-service',
          icon: p.icon || '⚡',
          ...(p.image ? { source: { image: String(p.image) } } : {}),
          ...(variables && Object.keys(variables).length ? { variables } : {}),
        },
      },
      { mutation: true, field: 'serviceCreate' });
    return mut({
      service: data.serviceCreate,
      resolvedProjectId: projectId, resolvedEnvironmentId: environmentId,
    });
  },

  async serviceRename(ctx, p) {
    need(p, 'serviceId', 'name');
    const data = await call(ctx,
      'mutation Rename($id: String!, $input: ServiceUpdateInput!) { serviceUpdate(id: $id, input: $input) { id name } }',
      { id: p.serviceId, input: { name: String(p.name).trim() } },
      { mutation: true, field: 'serviceUpdate' });
    return mut({ service: data.serviceUpdate });
  },

  async serviceRestart(ctx, p) {
    const dep = await deploymentTarget(ctx, p);
    const data = await call(ctx,
      'mutation RestartDeployment($id: String!) { deploymentRestart(id: $id) }',
      { id: dep.id }, { mutation: true });
    return mut({ ok: data.deploymentRestart === true, deploymentId: dep.id, previousStatus: dep.status });
  },

  async serviceRedeploy(ctx, p) {
    const dep = await deploymentTarget(ctx, p);
    const data = await call(ctx,
      `mutation RedeployDeployment($id: String!) {
         deploymentRedeploy(id: $id) { id status createdAt serviceId environmentId } }`,
      { id: dep.id }, { mutation: true, field: 'deploymentRedeploy' });
    return mut({
      deployment: data.deploymentRedeploy,
      previousDeploymentId: dep.id, previousStatus: dep.status,
    });
  },

  async serviceManualUpdate(ctx, p) {
    need(p, 'projectId', 'serviceId');
    let envId = typeof p.environmentId === 'string' && p.environmentId !== 'production'
      ? p.environmentId : '';
    if (!envId) {
      const dep = await latestDeployment(ctx, p.projectId, p.serviceId);
      envId = dep?.environmentId || '';
    }
    if (!envId) throw conflict('محیط سرویس مشخص نیست', 'NO_ENVIRONMENT');
    const src = await call(ctx,
      `query GetServiceSource($serviceId: String!, $environmentId: String!) {
         serviceInstance(serviceId: $serviceId, environmentId: $environmentId) { source { repo image } } }`,
      { serviceId: p.serviceId, environmentId: envId }, { field: 'serviceInstance' });
    const repo = src.serviceInstance?.source?.repo || null;
    const image = src.serviceInstance?.source?.image || null;
    if (!repo && !image) {
      throw conflict('این سرویس سورس خارجی ندارد؛ فقط با آپلود دوباره آپدیت می‌شود', 'NO_EXTERNAL_SOURCE');
    }
    if (repo) {
      await call(ctx,
        `mutation ManualUpdate($serviceId: String!, $environmentId: String!, $latestCommit: Boolean) {
           serviceInstanceDeploy(serviceId: $serviceId, environmentId: $environmentId, latestCommit: $latestCommit) }`,
        { serviceId: p.serviceId, environmentId: envId, latestCommit: true }, { mutation: true });
      return mut({ ok: true, method: 'serviceInstanceDeploy', environmentId: envId, source: { repo, image } });
    }
    await call(ctx,
      `mutation ManualUpdate($serviceId: String!, $environmentId: String!) {
         serviceInstanceRedeploy(serviceId: $serviceId, environmentId: $environmentId) }`,
      { serviceId: p.serviceId, environmentId: envId }, { mutation: true });
    return mut({ ok: true, method: 'serviceInstanceRedeploy', environmentId: envId, source: { repo, image } });
  },

  async serviceStop(ctx, p) {
    const dep = await deploymentTarget(ctx, p);
    const data = await call(ctx,
      'mutation StopDeployment($id: String!) { deploymentStop(id: $id) }',
      { id: dep.id }, { mutation: true });
    return mut({ ok: data.deploymentStop === true, deploymentId: dep.id });
  },

  async serviceDelete(ctx, p) {
    need(p, 'serviceId');
    const data = await call(ctx,
      'mutation DeleteService($id: String!, $environmentId: String) { serviceDelete(id: $id, environmentId: $environmentId) }',
      { id: p.serviceId, environmentId: p.environmentId || null }, { mutation: true });
    return mut({ ok: data.serviceDelete === true });
  },

  async variablesList(ctx, p) {
    need(p, 'projectId', 'serviceId');
    const envId = await resolveEnvId(ctx, p);
    if (!envId) throw badRequest('محیط سرویس مشخص نیست');
    const { status, data, errors } = await gql(ctx.token,
      `query GetServiceVariables($projectId: String!, $environmentId: String!, $serviceId: String!) {
         variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId) }`,
      { projectId: p.projectId, environmentId: envId, serviceId: p.serviceId },
      ctx.counter, ctx.fetchFn);
    const raw = data?.data?.variables;
    // Failure must never look like "no variables" (UI would clobber on edit).
    if ((raw === null || raw === undefined || typeof raw !== 'object') &&
        (errors.length || status >= 400)) {
      throw classifyRailwayError(status, errors, ctx.counter);
    }
    const variables: Record<string, string> = {};
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (/^RAILWAY_/i.test(k)) continue;
        variables[k] = v === null || v === undefined ? '' : String(v);
      }
    }
    return read({ variables, environmentId: envId });
  },

  async variableUpsert(ctx, p) {
    need(p, 'name');
    const targets = await resolveTargets(ctx, {
      projectId: p.projectId || undefined,
      knownEnvironmentId: p.environmentId,
    });
    const envId = (isUuid(p.environmentId) ? p.environmentId : '') || targets.environmentId;
    if (!targets.projectId || !envId) throw badRequest('پروژه یا محیط مشخص نیست');
    const data = await call(ctx,
      'mutation UpsertVar($input: VariableUpsertInput!) { variableUpsert(input: $input) }',
      {
        input: {
          projectId: targets.projectId,
          environmentId: envId,
          name: String(p.name),
          value: typeof p.value === 'string' ? p.value : '',
          skipDeploys: Boolean(p.skipDeploys),
          ...(p.serviceId ? { serviceId: p.serviceId } : {}),
        },
      },
      { mutation: true });
    return mut({ ok: data.variableUpsert === true, environmentId: envId });
  },

  async variableDelete(ctx, p) {
    need(p, 'name');
    const targets = await resolveTargets(ctx, {
      projectId: p.projectId || undefined,
      knownEnvironmentId: p.environmentId,
    });
    const envId = (isUuid(p.environmentId) ? p.environmentId : '') || targets.environmentId;
    if (!targets.projectId || !envId) throw badRequest('پروژه یا محیط مشخص نیست');
    const data = await call(ctx,
      'mutation DeleteVar($input: VariableDeleteInput!) { variableDelete(input: $input) }',
      {
        input: {
          projectId: targets.projectId,
          environmentId: envId,
          name: String(p.name),
          ...(p.serviceId ? { serviceId: p.serviceId } : {}),
        },
      },
      { mutation: true });
    return mut({ ok: data.variableDelete === true, environmentId: envId });
  },

  async domainsList(ctx, p) {
    need(p, 'projectId', 'serviceId');
    const envId = await resolveEnvId(ctx, p);
    if (!envId) throw badRequest('محیط سرویس مشخص نیست');
    const { status, data, errors } = await gql(ctx.token,
      `query GetServiceDomains($projectId: String!, $serviceId: String!, $environmentId: String!) {
         domains(projectId: $projectId, serviceId: $serviceId, environmentId: $environmentId) {
           serviceDomains { id domain targetPort environmentId }
           customDomains { id domain targetPort environmentId } } }`,
      { projectId: p.projectId, serviceId: p.serviceId, environmentId: envId },
      ctx.counter, ctx.fetchFn);
    const raw = data?.data?.domains;
    if ((!raw || typeof raw !== 'object') && (errors.length || status >= 400)) {
      throw classifyRailwayError(status, errors, ctx.counter);
    }
    const domains: any[] = [];
    for (const sd of raw?.serviceDomains || []) {
      if (sd?.id && sd?.domain) {
        domains.push({
          id: sd.id, domain: sd.domain, targetPort: sd.targetPort ?? null,
          kind: 'service', environmentId: sd.environmentId || envId,
        });
      }
    }
    for (const cd of raw?.customDomains || []) {
      if (cd?.id && cd?.domain) {
        domains.push({
          id: cd.id, domain: cd.domain, targetPort: cd.targetPort ?? null,
          kind: 'custom', environmentId: cd.environmentId || envId,
        });
      }
    }
    return read({ domains, environmentId: envId });
  },

  async domainCreateSubdomain(ctx, p) {
    need(p, 'serviceId');
    const envId = await resolveEnvId(ctx, p);
    if (!envId) throw badRequest('محیط سرویس مشخص نیست');
    // ServiceDomainCreateInput has NO projectId field.
    const data = await call(ctx,
      'mutation CreateServiceDomain($input: ServiceDomainCreateInput!) { serviceDomainCreate(input: $input) { id domain } }',
      {
        input: {
          environmentId: envId,
          serviceId: p.serviceId,
          targetPort: Number(p.targetPort ?? 3000),
        },
      },
      { mutation: true, field: 'serviceDomainCreate' });
    return mut({ domain: data.serviceDomainCreate, environmentId: envId });
  },

  async domainUpdatePort(ctx, p) {
    need(p, 'serviceDomainId', 'domain', 'targetPort');
    const envId = await resolveEnvId(ctx, p);
    if (!envId) throw badRequest('محیط سرویس مشخص نیست');
    const data = await call(ctx,
      'mutation UpdateServiceDomain($input: ServiceDomainUpdateInput!) { serviceDomainUpdate(input: $input) }',
      {
        input: {
          domain: p.domain,
          environmentId: envId,
          serviceDomainId: p.serviceDomainId,
          serviceId: p.serviceId,
          targetPort: Number(p.targetPort),
        },
      },
      { mutation: true });
    return mut({ ok: data.serviceDomainUpdate === true, environmentId: envId });
  },

  async domainCreateCustom(ctx, p) {
    need(p, 'serviceId', 'domain');
    const targets = await resolveTargets(ctx, {
      projectId: p.projectId || undefined,
      skipAutoCreate: true,
      knownEnvironmentId: p.environmentId,
    });
    const projectId = p.projectId || targets.projectId;
    const envId = (isUuid(p.environmentId) ? p.environmentId : '') || targets.environmentId;
    if (!projectId || !envId) throw badRequest('پروژه یا محیط مشخص نیست');
    const data = await call(ctx,
      `mutation CreateCustomDomain($input: CustomDomainCreateInput!) {
         customDomainCreate(input: $input) { id domain status { dnsRecords { type name value } } } }`,
      {
        input: {
          projectId, environmentId: envId, serviceId: p.serviceId,
          domain: String(p.domain).trim(),
          targetPort: Number(p.targetPort ?? 3000),
        },
      },
      { mutation: true, field: 'customDomainCreate' });
    return mut({ domain: data.customDomainCreate, environmentId: envId });
  },

  async domainIssueCert(ctx, p) {
    need(p, 'customDomainId');
    const data = await call(ctx,
      'mutation IssueCustomDomainCertificate($input: CustomDomainIssueCertificateInput!) { customDomainIssueCertificate(input: $input) }',
      { input: { customDomainId: p.customDomainId } }, { mutation: true });
    return mut({ ok: data.customDomainIssueCertificate === true });
  },

  async domainDelete(ctx, p) {
    need(p, 'id');
    const query = p.kind === 'custom'
      ? 'mutation DeleteCustomDomain($id: String!) { customDomainDelete(id: $id) }'
      : 'mutation DeleteServiceDomain($id: String!) { serviceDomainDelete(id: $id) }';
    const data = await call(ctx, query, { id: p.id }, { mutation: true });
    return mut({ ok: (p.kind === 'custom' ? data.customDomainDelete : data.serviceDomainDelete) === true });
  },

  async deploymentsList(ctx, p) {
    need(p, 'projectId');
    const data = await call(ctx,
      `query GetDeployments($projectId: String!) {
         deployments(first: 5, input: { projectId: $projectId }) {
           edges { node { id status createdAt serviceId } } } }`,
      { projectId: p.projectId }, { field: 'deployments' });
    const deployments = (data.deployments?.edges || [])
      .map((e: any) => e?.node).filter(Boolean);
    return read({ deployments });
  },

  async deploymentLogs(ctx, p) {
    need(p, 'deploymentId');
    const data = await call(ctx,
      `query GetDeploymentLogs($deploymentId: String!, $limit: Int) {
         deploymentLogs(deploymentId: $deploymentId, limit: $limit) { timestamp message severity } }`,
      { deploymentId: p.deploymentId, limit: clampLimit(p.limit, 50, 1000) },
      { field: 'deploymentLogs' });
    return read({ logs: Array.isArray(data.deploymentLogs) ? data.deploymentLogs : [] });
  },

  async buildLogs(ctx, p) {
    need(p, 'deploymentId');
    const data = await call(ctx,
      `query GetBuildLogs($deploymentId: String!, $limit: Int) {
         buildLogs(deploymentId: $deploymentId, limit: $limit) { timestamp message severity } }`,
      { deploymentId: p.deploymentId, limit: clampLimit(p.limit, 300, 1000) },
      { field: 'buildLogs' });
    return read({ logs: Array.isArray(data.buildLogs) ? data.buildLogs : [] });
  },

  async metrics(ctx, p) {
    const ALLOWED = new Set([
      'CPU_USAGE', 'CPU_LIMIT', 'MEMORY_USAGE_GB', 'MEMORY_LIMIT_GB',
      'NETWORK_RX_GB', 'NETWORK_TX_GB', 'DISK_USAGE_GB',
    ]);
    const measurements = (Array.isArray(p.measurements) ? p.measurements : [])
      .filter((m: any) => typeof m === 'string' && ALLOWED.has(m));
    if (!measurements.length) throw badRequest('معیار معتبری درخواست نشده است');
    const endMs = p.endDate ? new Date(p.endDate).getTime() : Date.now();
    let startMs = p.startDate ? new Date(p.startDate).getTime() : endMs - 30 * 60 * 1000;
    const MAX_WINDOW = 90 * 24 * 3600 * 1000;
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs - startMs > MAX_WINDOW) {
      startMs = endMs - MAX_WINDOW;
    }
    const data = await call(ctx,
      `query GetServiceMetrics($measurements: [MetricMeasurement!]!, $startDate: DateTime!,
         $endDate: DateTime, $serviceId: String, $projectId: String,
         $environmentId: String, $sampleRateSeconds: Int) {
         metrics(measurements: $measurements, startDate: $startDate, endDate: $endDate,
           serviceId: $serviceId, projectId: $projectId,
           environmentId: $environmentId, sampleRateSeconds: $sampleRateSeconds) {
           measurement values { ts value } } }`,
      {
        measurements,
        startDate: new Date(startMs).toISOString(),
        ...(p.endDate ? { endDate: p.endDate } : {}),
        ...(p.serviceId ? { serviceId: p.serviceId } : {}),
        ...(p.projectId ? { projectId: p.projectId } : {}),
        ...(p.environmentId ? { environmentId: p.environmentId } : {}),
        ...(p.sampleRateSeconds
          ? { sampleRateSeconds: clampLimit(p.sampleRateSeconds, 120, 86400) } : {}),
      },
      { field: 'metrics' });
    return read({ metrics: Array.isArray(data.metrics) ? data.metrics : [] });
  },

  async instanceConfig(ctx, p) {
    need(p, 'serviceId');
    let envId = typeof p.environmentId === 'string' && p.environmentId !== 'production'
      ? p.environmentId : '';
    if (!envId && p.projectId) {
      const dep = await latestDeployment(ctx, p.projectId, p.serviceId);
      envId = dep?.environmentId || '';
    }
    if (!envId) throw conflict('محیط سرویس مشخص نیست', 'NO_ENVIRONMENT');
    const data = await call(ctx,
      `query GetInstanceConfig($serviceId: String!, $environmentId: String!) {
         serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
           builder buildCommand startCommand rootDirectory healthcheckPath } }`,
      { serviceId: p.serviceId, environmentId: envId }, { field: 'serviceInstance' });
    const inst = data.serviceInstance;
    if (!inst) throw conflict('سرویس در این محیط پیدا نشد', 'NOT_FOUND');
    return read({
      environmentId: envId,
      config: {
        builder: inst.builder ?? null,
        buildCommand: inst.buildCommand ?? null,
        startCommand: inst.startCommand ?? null,
        rootDirectory: inst.rootDirectory ?? null,
        healthcheckPath: inst.healthcheckPath ?? null,
      },
    });
  },

  async instanceUpdate(ctx, p) {
    need(p, 'serviceId');
    const input: Record<string, unknown> = {};
    // undefined = unchanged (key omitted); empty = clear (null).
    for (const f of ['buildCommand', 'startCommand', 'builder', 'rootDirectory', 'healthcheckPath']) {
      if (p[f] !== undefined) input[f] = p[f] ? String(p[f]) : null;
    }
    if (p.region) input.region = String(p.region);
    const data = await call(ctx,
      `mutation UpdateInstance($serviceId: String!, $environmentId: String, $input: ServiceInstanceUpdateInput!) {
         serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: $input) }`,
      {
        serviceId: p.serviceId,
        ...(p.environmentId ? { environmentId: p.environmentId } : {}),
        input,
      },
      { mutation: true });
    return mut({ ok: data.serviceInstanceUpdate === true });
  },

  async volumeCreate(ctx, p) {
    need(p, 'projectId', 'serviceId');
    let envId = typeof p.environmentId === 'string' && p.environmentId !== 'production'
      ? p.environmentId : '';
    if (!envId) {
      const dep = await latestDeployment(ctx, p.projectId, p.serviceId);
      envId = dep?.environmentId || '';
    }
    if (!envId) throw conflict('محیط سرویس مشخص نیست', 'NO_ENVIRONMENT');
    let region = p.region ? await resolveRegionCode(ctx, String(p.region)) : '';
    if (!region) {
      const data = await call(ctx,
        `query ServiceVolumeRegion($serviceId: String!, $environmentId: String!) {
           serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
             region latestDeployment { meta } } }`,
        { serviceId: p.serviceId, environmentId: envId }, { field: 'serviceInstance' });
      const inst = data.serviceInstance;
      const manifestRegion = inst?.latestDeployment?.meta?.serviceManifest
        ?.deploy?.multiRegionConfig;
      const rawRegion = inst?.region
        || (manifestRegion && typeof manifestRegion === 'object'
          ? Object.keys(manifestRegion)[0] : '');
      if (rawRegion) region = await resolveRegionCode(ctx, String(rawRegion));
    }
    if (!region) {
      throw conflict('ریجن سرویس مشخص نیست؛ سرویس باید یک بار دیپلوی شده باشد', 'NO_REGION');
    }
    const data = await call(ctx,
      'mutation CreateVolume($input: VolumeCreateInput!) { volumeCreate(input: $input) { id name } }',
      {
        input: {
          projectId: p.projectId,
          environmentId: envId,
          serviceId: p.serviceId,
          mountPath: p.mountPath || '/app/data',
          region,
        },
      },
      { mutation: true, field: 'volumeCreate' });
    return mut({ volume: data.volumeCreate, region, environmentId: envId });
  },

  async volumeDelete(ctx, p) {
    need(p, 'volumeId');
    const data = await call(ctx,
      'mutation DeleteVolume($volumeId: String!) { volumeDelete(volumeId: $volumeId) }',
      { volumeId: p.volumeId }, { mutation: true });
    return mut({ ok: data.volumeDelete === true, volumeId: p.volumeId });
  },

  async volumeInstances(ctx, p) {
    need(p, 'environmentId');
    const data = await call(ctx,
      `query EnvironmentVolumeInstances($id: String!) {
         environment(id: $id) { id name volumeInstances { edges { node {
           id state mountPath serviceId environmentId deletedAt isPendingDeletion
           currentSizeMB sizeMB region volume { id name } } } } } }`,
      { id: p.environmentId }, { field: 'environment' });
    const instances = (data.environment?.volumeInstances?.edges || [])
      .map((e: any) => e?.node)
      .filter((n: any) => n && (n.volume?.id || n.id));
    return read({ instances });
  },

  async environmentCreate(ctx, p) {
    need(p, 'projectId');
    const data = await call(ctx,
      'mutation CreateEnv($input: EnvironmentCreateInput!) { environmentCreate(input: $input) { id name } }',
      {
        input: {
          projectId: p.projectId,
          name: p.name === undefined ? 'staging' : p.name,
          ...(p.sourceEnvironmentId ? { sourceEnvironmentId: p.sourceEnvironmentId } : {}),
        },
      },
      { mutation: true, field: 'environmentCreate' });
    return mut({ environment: data.environmentCreate });
  },

  async renameWorkspace(ctx, p) {
    need(p, 'name');
    const name = String(p.name).trim();
    let wsId = p.workspaceId || '';
    if (!wsId) {
      const data = await call(ctx, 'query { me { workspaces { id } } }', undefined, { field: 'me' });
      const workspaces = data.me?.workspaces || [];
      if (workspaces.length === 1) wsId = workspaces[0].id;
    }
    if (!wsId) throw conflict('ورک‌اسپیس این اکانت مشخص نیست', 'WORKSPACE_UNRESOLVED');
    const data = await call(ctx,
      'mutation RenameWorkspace($id: String!, $input: WorkspaceUpdateInput!) { workspaceUpdate(id: $id, input: $input) }',
      { id: wsId, input: { name } }, { mutation: true });
    return mut({ ok: data.workspaceUpdate === true, name, workspaceId: wsId });
  },

  async convertFree(ctx, p) {
    const meData = await call(ctx,
      'query { me { workspaces { id plan customer { id } } } }',
      undefined, { field: 'me' });
    const workspaces: any[] = meData.me?.workspaces || [];
    const ws = p.workspaceId
      ? workspaces.find((w) => w.id === p.workspaceId)
      : workspaces.length === 1 ? workspaces[0] : null;
    if (!ws) throw conflict('ورک‌اسپیس این اکانت مشخص نیست', 'WORKSPACE_UNRESOLVED');
    const customerId = ws.customer?.id;
    if (!customerId) throw conflict('شناسه مشتری این ورک‌اسپیس پیدا نشد', 'NO_CUSTOMER');
    const planBefore = ws.plan || null;
    try {
      await call(ctx,
        'mutation ConvertToFree($id: String!) { customerCreateFreePlanSubscription(id: $id) }',
        { id: customerId }, { mutation: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (/already admin of another free workspace/i.test(msg)) {
        throw conflict(
          'این ادمین قبلاً یک ورک‌اسپیس Free دارد؛ هر ادمین فقط یک ورک‌اسپیس رایگان می‌تواند داشته باشد',
          'ALREADY_FREE');
      }
      throw e;
    }
    let planAfter: string | null = null;
    try {
      const after = await call(ctx,
        'query { me { workspaces { id plan } } }', undefined, { field: 'me' });
      planAfter = (after.me?.workspaces || []).find((w: any) => w.id === ws.id)?.plan || null;
    } catch { /* confirmation is best-effort; sync will show the plan */ }
    return mut({ ok: true, planBefore, planAfter });
  },
};

export async function runOp(
  token: string, op: string, params: Params,
  counter: CallCounter, fetchFn: FetchFn = fetch,
): Promise<OpResult> {
  const fn = OPS[op];
  if (!fn) throw badRequest('عملیات نامعتبر است');
  return fn({ token, counter, fetchFn }, params || {});
}
