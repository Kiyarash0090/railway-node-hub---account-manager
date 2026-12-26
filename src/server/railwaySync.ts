/** Railway project sync fan-out, extracted from server.ts so the call count,
 *  pool cap and error semantics can be stub-tested with an injected fetch.
 *
 *  Phase 2 shape: ONE combined `me` (done by the caller, workspace ids are
 *  passed in) + per workspace (projects + auditLogs) + per project
 *  (deployments) + per service (domains). Service VARIABLES are deliberately
 *  NOT fetched here any more — they are loaded lazily per service through
 *  /api/railway/variables when a variables view opens, so a sync sweep no
 *  longer pays one GraphQL call (and one persisted copy of every secret) per
 *  service. Domains stay in sync: service cards display them without opening
 *  anything (NodesView card + OverviewDashboard).
 *
 *  Every fan-out phase shares one pool: ≤6 in flight for this account,
 *  and when the caller passes the server-wide pool, ≤GLOBAL_SYNC_POOL_LIMIT
 *  Railway calls in flight across ALL accounts syncing in parallel — so
 *  refreshing many accounts at once cannot burst Railway. The account
 *  the user is on passes priority and its calls jump the global queue.
 *
 *  Error semantics: a transient failure in one section (domains, deployments,
 *  auditLogs) never overwrites good previous data with {}/[] — the previous
 *  section is kept and the row is marked stale. A failure to list projects
 *  (or an auth failure on `me`) fails the whole sync (projects: null) so the
 *  caller keeps the previous state instead of marking everything deleted. */

import { BoundedPool } from '../utils/concurrency';

export const RAILWAY_GRAPHQL_URL = 'https://backboard.railway.app/graphql/v2';
export const SYNC_POOL_LIMIT = 6;
/** Server-wide cap on in-flight Railway calls across every account
 *  syncing in parallel (8 accounts client-side). Previously each account
 *  had its own ≤6 pool, so 5 parallel accounts could already reach ~30
 *  concurrent upstream calls; 16 shared is a lower, bounded burst while
 *  still letting ~3 accounts fan out fully at once. */
export const GLOBAL_SYNC_POOL_LIMIT = 16;

export interface SectionResult<T> {
  ok: boolean;
  value: T;
  error?: string;
}

export interface SyncProjectsResult {
  /** Null when the sync failed as a whole (unreachable / auth / projects
   *  list failed): the caller must keep previous state untouched. */
  projects: any[] | null;
  error?: string;
  /** True when Railway rejected the token — surfaced, never masked as an
   *  empty account. */
  authError?: boolean;
  stale: {
    /** Service ids whose domains fetch failed; previous domains were kept. */
    domains: string[];
    /** Project ids whose deployments fetch failed; previous statuses kept. */
    deployments: string[];
    /** Workspace ids whose auditLogs fetch failed; previous deleted flags kept. */
    auditWorkspaces: string[];
  };
}

type FetchFn = typeof fetch;

interface GraphQLResponse {
  status: number;
  data: any;
  errors: any[];
}

function firstErrorMessage(errors: any[]): string | undefined {
  const msg = errors?.[0]?.message;
  return typeof msg === 'string' && msg ? msg : undefined;
}

function looksLikeAuthError(status: number, errors: any[]): boolean {
  if (status === 401 || status === 403) return true;
  const msg = (firstErrorMessage(errors) || '').toLowerCase();
  return /not authorized|unauthorized|invalid token|authentication/.test(msg);
}

/** Maps a Railway deployment node to the hub's ServiceStatus vocabulary. */
export function mapDeploymentStatus(node: any): string {
  if (!node) return 'deploying'; // service created, first deployment not queued yet
  if (node.deploymentStopped) return 'stopped';
  switch (node.status) {
    case 'SUCCESS':
      return 'healthy';
    case 'BUILDING':
    case 'DEPLOYING':
    case 'INITIALIZING':
    case 'QUEUED':
    case 'WAITING':
    case 'NEEDS_APPROVAL':
      return 'deploying';
    case 'CRASHED':
    case 'FAILED':
      return 'crashed';
    case 'SLEEPING':
      return 'sleeping';
    case 'REMOVED':
    case 'REMOVING':
    case 'SKIPPED':
      return 'stopped';
    default:
      return 'deploying';
  }
}

export interface RailwaySync {
  fetchServiceVariablesDetailed(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId: string
  ): Promise<SectionResult<Record<string, string>>>;
  fetchServiceDomainsDetailed(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId: string
  ): Promise<SectionResult<any[]>>;
  fetchServiceDomains(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId: string
  ): Promise<any[]>;
  fetchLatestServiceDeployment(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId?: string
  ): Promise<any | null>;
  fetchAllProjectsWithDeleted(
    token: string,
    opts?: {
      /** Workspace ids from the caller's combined `me` query — skips the
       *  duplicate `me` this function used to fire itself. */
      workspaceIds?: string[];
      /** Previous synced projects for this account, used to keep good
       *  domains/statuses when a section fetch fails transiently. */
      previousProjects?: any[];
      /** Server-wide shared pool: this account's calls count against the
       *  global cap (and its own ≤6 cap). Fresh local pool if omitted. */
      pool?: BoundedPool;
      /** Higher runs first in the shared pool queue (active account). */
      priority?: number;
    }
  ): Promise<SyncProjectsResult>;
}

export function createRailwaySync(deps: { fetchFn?: FetchFn; now?: () => number } = {}): RailwaySync {
  // Default: resolve global fetch at call time so server.ts's retry/timeout
  // wrapper (installed on globalThis.fetch) applies.
  const fetchFn: FetchFn = deps.fetchFn || ((input: any, init?: any) => globalThis.fetch(input, init));
  const now = deps.now || Date.now;

  async function postGraphQL(token: string, query: string, variables?: any): Promise<GraphQLResponse> {
    const response = await fetchFn(RAILWAY_GRAPHQL_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token.trim()}`,
      },
      body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
    });
    const data = await response.json().catch(() => null);
    return {
      status: response.status,
      data,
      errors: Array.isArray(data?.errors) ? data.errors : [],
    };
  }

  /** A service's variables, minus Railway's own RAILWAY_* entries. Unlike the
   *  old sync helper this reports failure instead of returning {}: the lazy
   *  variables endpoint must distinguish "no variables" from "fetch failed"
   *  so the UI never shows an empty list (or lets an edit clobber) on error. */
  async function fetchServiceVariablesDetailed(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId: string
  ): Promise<SectionResult<Record<string, string>>> {
    if (!projectId || !serviceId || !environmentId) {
      return { ok: false, value: {}, error: 'projectId, serviceId and environmentId are required' };
    }
    try {
      const query = `
        query GetServiceVariables($projectId: String!, $environmentId: String!, $serviceId: String!) {
          variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId)
        }
      `;
      const { status, data, errors } = await postGraphQL(token, query, {
        projectId,
        environmentId,
        serviceId,
      });
      const vars = data?.data?.variables;
      if (!vars || typeof vars !== 'object' || Array.isArray(vars)) {
        // A null payload WITH GraphQL errors is a failure; a bare null with
        // no errors is Railway's empty answer and stays an empty map.
        if (errors.length > 0 || status >= 400) {
          return {
            ok: false,
            value: {},
            error: firstErrorMessage(errors) || `Railway variables request failed (HTTP ${status})`,
          };
        }
        return { ok: true, value: {} };
      }
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(vars)) {
        if (/^RAILWAY_/i.test(key)) continue;
        out[key] = value === null || value === undefined ? '' : String(value);
      }
      return { ok: true, value: out };
    } catch (err: any) {
      return { ok: false, value: {}, error: err?.message || 'Failed to fetch service variables' };
    }
  }

  /** Real domains for one service (service + custom), with Railway ids and
   *  ports. Failure is reported (ok:false) instead of swallowed into [] so
   *  sync can keep the previous domains. */
  async function fetchServiceDomainsDetailed(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId: string
  ): Promise<SectionResult<any[]>> {
    if (!projectId || !serviceId || !environmentId) {
      return { ok: false, value: [], error: 'projectId, serviceId and environmentId are required' };
    }
    try {
      const query = `
        query GetServiceDomains($projectId: String!, $serviceId: String!, $environmentId: String!) {
          domains(projectId: $projectId, serviceId: $serviceId, environmentId: $environmentId) {
            serviceDomains { id domain targetPort environmentId }
            customDomains { id domain targetPort environmentId }
          }
        }
      `;
      const { status, data, errors } = await postGraphQL(token, query, {
        projectId,
        serviceId,
        environmentId,
      });
      const d = data?.data?.domains;
      if (!d || typeof d !== 'object') {
        if (errors.length > 0 || status >= 400) {
          return {
            ok: false,
            value: [],
            error: firstErrorMessage(errors) || `Railway domains request failed (HTTP ${status})`,
          };
        }
        return { ok: true, value: [] };
      }
      const out: any[] = [];
      (d.serviceDomains || []).forEach((sd: any) => {
        if (!sd?.id || !sd?.domain) return;
        out.push({
          id: sd.id,
          domain: sd.domain,
          targetPort: sd.targetPort ?? null,
          kind: 'service',
          environmentId: sd.environmentId || environmentId,
        });
      });
      (d.customDomains || []).forEach((cd: any) => {
        if (!cd?.id || !cd?.domain) return;
        out.push({
          id: cd.id,
          domain: cd.domain,
          targetPort: cd.targetPort ?? null,
          kind: 'custom',
          environmentId: cd.environmentId || environmentId,
        });
      });
      return { ok: true, value: out };
    } catch (err: any) {
      console.error('fetchServiceDomains failed', err);
      return { ok: false, value: [], error: err?.message || 'Failed to fetch service domains' };
    }
  }

  async function fetchServiceDomains(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId: string
  ): Promise<any[]> {
    const result = await fetchServiceDomainsDetailed(token, projectId, serviceId, environmentId);
    return result.value;
  }

  /** Newest deployment per service of a project (client-side sort by createdAt,
   *  so we never depend on the connection's edge order — which is also why
   *  first:100 stays: with no orderBy in the query, a smaller page could cut
   *  off a service whose newest deployment is older than 100 newer ones from
   *  sibling services). */
  async function fetchLatestDeploymentsByServiceDetailed(
    token: string,
    projectId: string
  ): Promise<SectionResult<Map<string, any>>> {
    const map = new Map<string, any>();
    if (!projectId) return { ok: false, value: map, error: 'projectId is required' };
    try {
      const query = `
        query GetProjectDeployments($projectId: String!) {
          deployments(first: 100, input: { projectId: $projectId, includeDeleted: true }) {
            edges {
              node {
                id
                status
                statusUpdatedAt
                createdAt
                serviceId
                environmentId
                deploymentStopped
              }
            }
          }
        }
      `;
      const { status, data, errors } = await postGraphQL(token, query, { projectId });
      const edges = data?.data?.deployments?.edges;
      if (!Array.isArray(edges)) {
        if (errors.length > 0 || status >= 400) {
          return {
            ok: false,
            value: map,
            error: firstErrorMessage(errors) || `Railway deployments request failed (HTTP ${status})`,
          };
        }
        return { ok: true, value: map };
      }
      const nodes = edges
        .map((e: any) => e?.node)
        .filter((n: any) => n?.id && n?.serviceId)
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
      for (const node of nodes) {
        if (!map.has(node.serviceId)) map.set(node.serviceId, node);
      }
      return { ok: true, value: map };
    } catch (err: any) {
      console.error('fetchLatestDeploymentsByService failed', err);
      return { ok: false, value: map, error: err?.message || 'Failed to fetch deployments' };
    }
  }

  /** Newest deployment of ONE service — the target for restart/redeploy/stop.
   *  first:25 + client-side sort stays for the same ordering reason as above:
   *  nothing in the query guarantees newest-first, so first:1 could return a
   *  stale deployment and restart/stop would act on the wrong one. */
  async function fetchLatestServiceDeployment(
    token: string,
    projectId: string,
    serviceId: string,
    environmentId?: string
  ): Promise<any | null> {
    if (!projectId || !serviceId) return null;
    try {
      const query = `
        query GetServiceDeployments($input: DeploymentListInput!, $first: Int) {
          deployments(input: $input, first: $first) {
            edges {
              node {
                id
                status
                statusUpdatedAt
                createdAt
                serviceId
                environmentId
                deploymentStopped
              }
            }
          }
        }
      `;
      const input: any = { projectId, serviceId, includeDeleted: true };
      if (environmentId) input.environmentId = environmentId;
      const { data } = await postGraphQL(token, query, { input, first: 25 });
      const nodes = (data?.data?.deployments?.edges || [])
        .map((e: any) => e?.node)
        .filter((n: any) => n?.id)
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
      return nodes[0] || null;
    } catch (e) {
      console.error('fetchLatestServiceDeployment failed', e);
      return null;
    }
  }

  /** Project ids removed from a workspace, from `auditLogs` (Method 2). Cached
   *  for 5 minutes: this query costs ~5s and a project deleted seconds ago
   *  being marked a few minutes later costs nothing. Failure is reported so
   *  sync can keep previous deleted flags instead of resurrecting projects. */
  const deletedIdsCache = new Map<string, { at: number; ids: string[]; failed?: boolean }>();
  const DELETED_IDS_TTL_MS = 5 * 60_000;

  function pruneDeletedIdsCache(): void {
    const t = now();
    for (const [key, entry] of deletedIdsCache) {
      if (t - entry.at >= DELETED_IDS_TTL_MS) deletedIdsCache.delete(key);
    }
    while (deletedIdsCache.size > 512) {
      const oldest = deletedIdsCache.keys().next().value;
      if (oldest === undefined) break;
      deletedIdsCache.delete(oldest);
    }
  }

  async function fetchDeletedProjectIdsDetailed(
    token: string,
    wsId: string
  ): Promise<SectionResult<string[]>> {
    const cached = deletedIdsCache.get(wsId);
    if (cached && now() - cached.at < DELETED_IDS_TTL_MS) {
      return { ok: !cached.failed, value: cached.ids, error: cached.failed ? 'auditLogs fetch failed (cached)' : undefined };
    }
    try {
      const { status, data, errors } = await postGraphQL(
        token,
        `
            query GetAuditLogs($wsId: String!) {
              auditLogs(first: 50, workspaceId: $wsId) {
                edges {
                  node {
                    eventType
                    createdAt
                    payload
                  }
                }
              }
            }
          `,
        { wsId }
      );
      const edges = data?.data?.auditLogs?.edges;
      if (!Array.isArray(edges)) {
        throw new Error(firstErrorMessage(errors) || `auditLogs request failed (HTTP ${status})`);
      }
      const ids: string[] = [];
      for (const edge of edges) {
        const node = edge?.node;
        if (!node || node.eventType !== 'Project.deleted' || !node.payload) continue;
        // Match by unique project ID only. Railway payloads look like
        // { id, name }; names are NOT unique (auto-created projects reuse
        // names), so name-based matching falsely marks live projects as deleted.
        if (typeof node.payload === 'string') {
          ids.push(node.payload);
        } else if (node.payload.id || node.payload.projectId) {
          ids.push(node.payload.id || node.payload.projectId);
        }
      }
      pruneDeletedIdsCache();
      deletedIdsCache.set(wsId, { at: now(), ids });
      return { ok: true, value: ids };
    } catch (err: any) {
      console.error('Failed fetching auditLogs', err);
      // Negative cache: auditLogs is a ~5s query; without this a failing
      // workspace re-fires it on every sync sweep. Same 5-minute TTL — a
      // deleted project being marked a few minutes later costs nothing.
      pruneDeletedIdsCache();
      deletedIdsCache.set(wsId, { at: now(), ids: [], failed: true });
      return { ok: false, value: [], error: err?.message || 'Failed fetching auditLogs' };
    }
  }

  async function fetchAllProjectsWithDeleted(
    token: string,
    opts: {
      workspaceIds?: string[];
      previousProjects?: any[];
      pool?: BoundedPool;
      priority?: number;
    } = {}
  ): Promise<SyncProjectsResult> {
    // Two-level cap: ≤SYNC_POOL_LIMIT for this account, and (when a
    // shared pool is supplied) the global cap across all accounts.
    // Leaf fetches only — orchestrators never hold a slot while awaiting
    // sub-tasks, so the nesting cannot deadlock.
    const localPool = new BoundedPool(SYNC_POOL_LIMIT);
    const sharedPool = opts.pool;
    const priority = opts.priority ?? 0;
    const pool = {
      run: <T,>(fn: () => Promise<T>): Promise<T> =>
        localPool.run(() => (sharedPool ? sharedPool.run(fn, priority) : fn())),
    };
    const stale: SyncProjectsResult['stale'] = { domains: [], deployments: [], auditWorkspaces: [] };
    const previousByProject = new Map<string, any>();
    const previousByService = new Map<string, any>();
    for (const p of opts.previousProjects || []) {
      if (p?.id) previousByProject.set(p.id, p);
      for (const s of p?.services || []) {
        if (s?.id) previousByService.set(s.id, s);
      }
    }

    let workspaceIds = (opts.workspaceIds || []).filter(Boolean);
    if (workspaceIds.length === 0) {
      // No caller-supplied ids: one `me` to enumerate workspaces. An auth
      // failure here must surface — returning [] would mark every project
      // deleted downstream.
      try {
        const { status, data, errors } = await postGraphQL(
          token,
          `query { me { id workspaces { id } } }`
        );
        const me = data?.data?.me;
        if (!me) {
          return {
            projects: null,
            error: firstErrorMessage(errors) || `Railway request failed (HTTP ${status})`,
            authError: looksLikeAuthError(status, errors),
            stale,
          };
        }
        workspaceIds = (me.workspaces || []).map((w: any) => w?.id).filter(Boolean);
      } catch (err: any) {
        console.error('Failed fetching projects with includeDeleted', err);
        return { projects: null, error: err?.message || 'Railway unreachable', stale };
      }
    }

    const projectMap = new Map<string, any>();

    // Orchestrate every workspace concurrently; the shared pool caps the
    // actual upstream calls at the pool caps across all phases. The
    // orchestrators themselves never hold a pool slot while awaiting
    // sub-tasks, so the pool cannot deadlock.
    const workspaceResults = await Promise.all(
      workspaceIds.map(async (wsId) => {
        const projectsQuery = `
          query GetWorkspaceProjects($wsId: String!) {
            projects(includeDeleted: true, workspaceId: $wsId) {
              edges {
                node {
                  id
                  name
                  description
                  updatedAt
                  deletedAt
                  environments {
                    edges {
                      node {
                        id
                        name
                      }
                    }
                  }
                  services {
                    edges {
                      node {
                        id
                        name
                        icon
                        serviceInstances {
                          edges {
                            node {
                              source {
                                repo
                                image
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                  volumes {
                    edges {
                      node {
                        id
                        name
                      }
                    }
                  }
                }
              }
            }
          }
        `;
        // auditLogs doesn't depend on the project list; both go through the
        // same pool so their overlap counts against the one cap.
        const [projectsRes, auditRes] = await Promise.all([
          pool.run(async () => {
            try {
              const { status, data, errors } = await postGraphQL(token, projectsQuery, { wsId });
              const edges = data?.data?.projects?.edges;
              if (!Array.isArray(edges)) {
                return {
                  ok: false as const,
                  edges: [] as any[],
                  error: firstErrorMessage(errors) || `Railway projects request failed (HTTP ${status})`,
                  authError: looksLikeAuthError(status, errors),
                };
              }
              return { ok: true as const, edges, error: undefined, authError: false };
            } catch (err: any) {
              return {
                ok: false as const,
                edges: [] as any[],
                error: err?.message || 'Railway unreachable',
                authError: false,
              };
            }
          }),
          pool.run(() => fetchDeletedProjectIdsDetailed(token, wsId)),
        ]);

        if (!projectsRes.ok) return { wsId, projectsRes, auditRes, rows: null as any[] | null };

        const deletedIds = new Set(auditRes.value);
        if (!auditRes.ok) stale.auditWorkspaces.push(wsId);

        const isDeletedNode = (p: any): boolean => {
          if (p.deletedAt || deletedIds.has(p.id)) return true;
          // auditLogs failed transiently: a project we already knew was
          // deleted stays deleted instead of resurrecting as live.
          if (!auditRes.ok && previousByProject.get(p.id)?.isDeletedOnRailway) return true;
          return false;
        };

        const liveNodes = projectsRes.edges
          .map((e: any) => e?.node)
          .filter((p: any) => p?.id && !isDeletedNode(p));

        // Deployments (per project) and domains (per service) enqueue into
        // the SAME pool — one bounded fan-out, no sequential phase barriers.
        const deploymentsByProject = new Map<string, SectionResult<Map<string, any>>>();
        const domainsByService = new Map<string, SectionResult<any[]>>();
        const jobs: Promise<void>[] = [];
        for (const p of liveNodes) {
          jobs.push(
            pool.run(async () => {
              const result = await fetchLatestDeploymentsByServiceDetailed(token, p.id);
              deploymentsByProject.set(p.id, result);
              if (!result.ok) stale.deployments.push(p.id);
            })
          );
          const envId = p.environments?.edges?.[0]?.node?.id || '';
          for (const sEdge of p.services?.edges || []) {
            const s = sEdge?.node;
            if (!s?.id) continue;
            jobs.push(
              pool.run(async () => {
                const result = envId
                  ? await fetchServiceDomainsDetailed(token, p.id, s.id, envId)
                  : { ok: false, value: [], error: 'no environmentId' };
                domainsByService.set(s.id, result);
                if (!result.ok) stale.domains.push(s.id);
              })
            );
          }
        }
        await Promise.all(jobs);

        // Assemble rows (no more network calls).
        const rows: any[] = [];
        for (const edge of projectsRes.edges) {
          const pNode = edge?.node;
          if (!pNode || !pNode.id) continue;

          const isDeleted = isDeletedNode(pNode);
          const defaultEnvId = pNode.environments?.edges?.[0]?.node?.id || '';
          const deploymentsResult = deploymentsByProject.get(pNode.id);
          const deploymentsStale = !isDeleted && !!deploymentsResult && !deploymentsResult.ok;
          const latestDeployments = isDeleted
            ? new Map<string, any>()
            : deploymentsResult?.value || new Map<string, any>();

          const importedServices: any[] = [];
          for (const sEdge of pNode.services?.edges || []) {
            const sNode = sEdge?.node;
            if (!sNode?.id) continue;
            const prevService = previousByService.get(sNode.id);

            // Domains: keep the previous list on transient failure instead
            // of persisting [] over good data.
            const domainsResult = domainsByService.get(sNode.id);
            const domainsStale = !isDeleted && !!domainsResult && !domainsResult.ok;
            const domains = isDeleted
              ? []
              : domainsStale
                ? prevService?.domains || []
                : domainsResult?.value || [];

            const deployment = latestDeployments.get(sNode.id);
            // Deployments fetch failed: keep the previous status fields
            // instead of resetting every service to "deploying".
            const keepPrevStatus = deploymentsStale && !!prevService;
            // A null source means the service was created by `railway up`:
            // there is no repo or image to re-pull, so updating it means
            // uploading new code.
            const instanceSource = sNode.serviceInstances?.edges?.[0]?.node?.source;
            const sourceKind = instanceSource?.repo
              ? 'repo'
              : instanceSource?.image
                ? 'image'
                : 'upload';
            importedServices.push({
              id: sNode.id,
              name: sNode.name,
              icon: sNode.icon || '',
              templateType: 'custom',
              imageOrRepo:
                sourceKind === 'repo'
                  ? instanceSource.repo
                  : sourceKind === 'image'
                    ? instanceSource.image
                    : 'railway-hosted',
              sourceKind,
              status: isDeleted
                ? 'stopped'
                : keepPrevStatus
                  ? prevService.status || mapDeploymentStatus(deployment)
                  : mapDeploymentStatus(deployment),
              latestDeploymentId: keepPrevStatus
                ? prevService.latestDeploymentId || ''
                : deployment?.id || '',
              deploymentStatus: keepPrevStatus
                ? prevService.deploymentStatus || ''
                : deployment?.status || '',
              deploymentStatusAt: keepPrevStatus
                ? prevService.deploymentStatusAt || ''
                : deployment?.statusUpdatedAt || deployment?.createdAt || '',
              deploymentStopped: keepPrevStatus
                ? !!prevService.deploymentStopped
                : !!deployment?.deploymentStopped,
              cpuUsage: 0,
              memoryUsage: 0,
              memoryLimit: 512,
              networkIn: 0,
              networkOut: 0,
              uptime: isDeleted
                ? 'حذف شده'
                : keepPrevStatus
                  ? prevService.uptime || 'در انتظار اولین استقرار'
                  : deployment
                    ? `آخرین استقرار: ${deployment.status}`
                    : 'در انتظار اولین استقرار',
              restartsCount: 0,
              region: 'us-east-1',
              port:
                domains.find((d: any) => d.targetPort)?.targetPort ||
                (domainsStale ? prevService?.port : undefined) ||
                8080,
              healthEndpoint: '/health',
              domains,
              ...(domainsStale ? { domainsStale: true } : {}),
              ...(deploymentsStale ? { deploymentsStale: true } : {}),
              // Variables are lazy now (see header): sync never carries or
              // persists secret values.
              envVars: {},
              createdAt: pNode.updatedAt || new Date(now()).toISOString(),
              updatedAt: pNode.updatedAt || new Date(now()).toISOString(),
            });
          }

          rows.push({
            id: pNode.id,
            name: pNode.name,
            description:
              pNode.description ||
              (isDeleted ? 'پروژه حذف شده در اکانت ریلوی' : 'پروژه استخراج شده از اکانت ریلوی'),
            environment: 'production',
            defaultEnvironmentId: defaultEnvId,
            services: importedServices,
            createdAt: pNode.updatedAt || new Date(now()).toISOString(),
            updatedAt: pNode.updatedAt || new Date(now()).toISOString(),
            isExternal: true,
            isDeletedOnRailway: isDeleted,
            deletedAt: pNode.deletedAt || (isDeleted ? new Date(now()).toISOString() : undefined),
            // Persistent disks (project.volumes) — Volume type exposes only
            // id/name/createdAt/project/projectId, so nothing else is selectable.
            volumes: (pNode.volumes?.edges || [])
              .map((v: any) => v?.node)
              .filter((v: any) => v?.id)
              .map((v: any) => ({ id: v.id, name: v.name || '' })),
          });
        }
        return { wsId, projectsRes, auditRes, rows };
      })
    );

    // A workspace whose project list failed fails the whole sync: reporting
    // the other workspaces only would make the client mark this workspace's
    // projects as deleted.
    const failed = workspaceResults.find((r) => !r.projectsRes.ok);
    if (failed) {
      return {
        projects: null,
        error: failed.projectsRes.error,
        authError: failed.projectsRes.authError,
        stale,
      };
    }
    for (const r of workspaceResults) {
      for (const row of r.rows || []) {
        if (!projectMap.has(row.id)) projectMap.set(row.id, row);
      }
    }
    stale.domains.sort();
    stale.deployments.sort();
    stale.auditWorkspaces.sort();
    return { projects: Array.from(projectMap.values()), stale };
  }

  return {
    fetchServiceVariablesDetailed,
    fetchServiceDomainsDetailed,
    fetchServiceDomains,
    fetchLatestServiceDeployment,
    fetchAllProjectsWithDeleted,
  };
}
