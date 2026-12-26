// Railway GraphQL sync for the free-plan Worker.
//
// Call budget is the design center. The Railway-hosted hub fans out
// (me + projects/workspace + auditLogs/workspace + deployments/project +
// domains/service ≈ 8+ calls/account). Here GraphQL aliases collapse the
// fan-out into at most THREE subrequests per account:
//   1. combined `me` (identity, workspaces, plan, credit)
//   2. aliased projects per workspace (+ auditLogs only when due, see below)
//   3. aliased deployments per project + domains per service (skipped when
//      the account has no live projects/services)
// Env vars are never fetched in sync (lazy, Phase 3) — same as the
// Railway version. Partial failures keep previous domains/statuses instead
// of overwriting good cache with empty data, also mirroring the original.
//
// auditLogs (deleted-project detection) is a slow (~5s) query in the
// original and was cached 5 minutes in process memory there. A Worker has
// no reliable process memory, so the deleted-id list + timestamp live in
// sync_cache and auditLogs is re-fetched at most every 30 minutes, piggy-
// backed on call 2 (no extra subrequest). Tradeoff: a project deleted on
// Railway can take up to ~30min to be marked deleted here (its deletedAt
// field, when Railway sets it, is still honored immediately).

export const RAILWAY_GRAPHQL_URL = 'https://backboard.railway.app/graphql/v2';
export const AUDIT_TTL_MS = 30 * 60 * 1000;
const GQL_TIMEOUT_MS = 20_000;

export type RailwayErrorKind = 'auth' | 'rate' | 'network' | 'graphql';

export class RailwayError extends Error {
  kind: RailwayErrorKind;
  upstreamCalls: number;
  constructor(kind: RailwayErrorKind, message: string, upstreamCalls = 0) {
    super(message);
    this.kind = kind;
    this.upstreamCalls = upstreamCalls;
  }
}

const FA: Record<RailwayErrorKind, string> = {
  auth: 'توکن Railway نامعتبر است یا دسترسی کافی ندارد',
  rate: 'Railway موقتاً محدودیت نرخ اعمال کرده؛ کمی بعد دوباره تلاش می‌شود',
  network: 'ارتباط با Railway برقرار نشد',
  graphql: 'Railway پاسخ نامعتبر برگرداند',
};

export interface CallCounter { calls: number }
type FetchFn = typeof fetch;

interface GqlResult { status: number; data: any; errors: any[] }

export function firstGraphqlError(errors: any[]): string {
  const m = errors?.[0]?.message;
  return typeof m === 'string' ? m : '';
}

function looksAuth(status: number, errors: any[]): boolean {
  if (status === 401 || status === 403) return true;
  return /not authorized|unauthorized|invalid token|authentication/i.test(firstGraphqlError(errors));
}

/** One GraphQL POST with timeout. Retries exactly once on network failure
 *  or HTTP 5xx (queries are idempotent); never retries auth/429/GraphQL
 *  errors, so a bad token or a rate limit is never hammered. */
export async function gql(
  token: string,
  query: string,
  variables: Record<string, unknown> | undefined,
  counter: CallCounter,
  fetchFn: FetchFn = fetch,
  opts: { retry?: boolean } = {},
): Promise<GqlResult> {
  // Mutations pass retry:false — a blind retry could double-create.
  const maxAttempts = opts.retry === false ? 1 : 2;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 300));
    counter.calls++;
    try {
      const res = await fetchFn(RAILWAY_GRAPHQL_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
        signal: AbortSignal.timeout(GQL_TIMEOUT_MS),
      });
      const data: any = await res.json().catch(() => null);
      if (res.status >= 500 && attempt < maxAttempts - 1) { lastErr = new Error(`HTTP ${res.status}`); continue; }
      return {
        status: res.status,
        data,
        errors: Array.isArray(data?.errors) ? data.errors : [],
      };
    } catch (e) {
      lastErr = e;
      if (attempt === maxAttempts - 1) break;
    }
  }
  throw new RailwayError('network', FA.network, counter.calls);
}

export function classifyRailwayError(status: number, errors: any[], counter: CallCounter): RailwayError {
  if (status === 429) return new RailwayError('rate', FA.rate, counter.calls);
  if (looksAuth(status, errors)) return new RailwayError('auth', FA.auth, counter.calls);
  const detail = firstGraphqlError(errors);
  return new RailwayError('graphql', detail ? `${FA.graphql}: ${detail}`.slice(0, 300) : FA.graphql, counter.calls);
}

// --- combined me ------------------------------------------------------------

export const ME_QUERY = `
  query {
    me {
      id
      name
      email
      username
      avatar
      workspaces {
        id
        name
        plan
        preferredRegion
        subscriptionPlanLimit
        customer {
          id
          creditBalance
          currentUsage
          remainingUsageCreditBalance
          appliedCredits
          state
          isTrialing
          trialDaysRemaining
          hasExhaustedFreePlan
          billingPeriod { start end }
          usageLimit { hardLimit softLimit isOverLimit }
        }
      }
    }
  }
`;

export async function fetchMe(
  token: string, counter: CallCounter, fetchFn: FetchFn = fetch,
): Promise<any> {
  const { status, data, errors } = await gql(token, ME_QUERY, undefined, counter, fetchFn);
  const me = data?.data?.me;
  if (!me) throw classifyRailwayError(status, errors, counter);
  return me;
}

// --- credit/plan derivation (ported from the Railway version) ---------------

export function computeCreditExpiresInDays(customer: any, nowMs = Date.now()): number | null {
  if (typeof customer?.trialDaysRemaining === 'number' && customer.trialDaysRemaining > 0) {
    return customer.trialDaysRemaining;
  }
  if (customer?.isTrialing) return 0;
  const end = customer?.billingPeriod?.end;
  if (end) {
    const ms = new Date(end).getTime() - nowMs;
    if (Number.isFinite(ms)) return Math.max(0, Math.ceil(ms / 86_400_000));
  }
  if (typeof customer?.trialDaysRemaining === 'number' && customer.trialDaysRemaining === 0) return 0;
  return null;
}

/** Total credit pool. Railway reports no original grant and
 *  used+remaining drifts down as usage settles, so the pool never drops
 *  below the plan's nominal grant or the highest total already stored.
 *  Explicit usage hard limit / applied credits stay authoritative. */
export function computeCreditLimit(args: {
  customer: any;
  plan: string | null | undefined;
  creditUsed: number | null;
  creditRemaining: number | null;
  storedLimit?: number | null;
}): number | null {
  const { customer, plan, creditUsed, creditRemaining, storedLimit } = args;
  if (customer?.appliedCredits && customer.appliedCredits > 0) {
    return Number(customer.appliedCredits.toFixed(2));
  }
  if (customer?.usageLimit?.hardLimit) {
    return Number(customer.usageLimit.hardLimit.toFixed(2));
  }
  const computed =
    creditUsed !== null && creditRemaining !== null && creditUsed + creditRemaining > 0
      ? creditUsed + creditRemaining : 0;
  const nominalFloor =
    customer?.isTrialing || plan === 'HOBBY' ? 5
      : plan === 'FREE' && computed > 1.5 ? 5
        : plan === 'FREE' ? 1 : 0;
  const limit = Math.max(computed, nominalFloor, storedLimit || 0);
  return limit > 0 ? Number(limit.toFixed(2)) : null;
}

export function planDisplayName(plan: string | null | undefined, isTrialing: boolean): string {
  if (isTrialing) return 'Trial';
  switch ((plan || 'FREE').toUpperCase()) {
    case 'FREE': return 'Free';
    case 'HOBBY': return 'Hobby';
    case 'PRO': return 'Pro';
    default: return plan || 'Free';
  }
}

export interface AccountFields {
  email: string;
  workspaceId: string;
  workspaceName: string;
  customerId: string;
  plan: string;
  basePlan: string;
  creditLimit: number;
  creditUsed: number;
  creditRemaining: number;
  isTrialing: boolean;
  trialDaysRemaining: number | null;
  creditExpiresInDays: number | null;
  billingPeriodEnd: string | null;
  projectLimit: number | null;
  serviceLimitPerProject: number | null;
  preferredRegion: string;
}

export function fieldsFromMe(me: any, storedCreditLimit: number | null): AccountFields {
  const ws = me?.workspaces?.[0] || {};
  const customer = ws.customer || {};
  const planName = ws.plan || 'FREE';
  const creditUsed = typeof customer.currentUsage === 'number'
    ? Number(customer.currentUsage.toFixed(4)) : 0;
  const creditRemaining = typeof customer.remainingUsageCreditBalance === 'number'
    ? Number(customer.remainingUsageCreditBalance.toFixed(4))
    : typeof customer.creditBalance === 'number'
      ? Number(customer.creditBalance.toFixed(4)) : 0;
  const creditLimit = computeCreditLimit({
    customer, plan: planName, creditUsed, creditRemaining, storedLimit: storedCreditLimit,
  }) ?? (planName === 'FREE' ? 1 : 5);
  const isTrialing = !!customer.isTrialing;
  return {
    email: typeof me?.email === 'string' ? me.email : '',
    workspaceId: ws.id || '',
    workspaceName: ws.name || '',
    customerId: customer.id || '',
    plan: planDisplayName(planName, isTrialing),
    basePlan: planName,
    creditLimit,
    creditUsed,
    creditRemaining,
    isTrialing,
    trialDaysRemaining: typeof customer.trialDaysRemaining === 'number'
      ? customer.trialDaysRemaining : null,
    creditExpiresInDays: computeCreditExpiresInDays(customer),
    billingPeriodEnd: customer.billingPeriod?.end ?? null,
    projectLimit: typeof ws.subscriptionPlanLimit?.projects === 'number'
      ? ws.subscriptionPlanLimit.projects : null,
    serviceLimitPerProject: typeof ws.subscriptionPlanLimit?.project?.services === 'number'
      ? ws.subscriptionPlanLimit.project.services : null,
    // Raw Railway region code (e.g. "ams"). The Railway version resolves it
    // to a slug with an extra upstream call; not worth a subrequest here.
    preferredRegion: typeof ws.preferredRegion === 'string' ? ws.preferredRegion : '',
  };
}

// --- projects/services mapping ----------------------------------------------

export function mapDeploymentStatus(node: any): string {
  if (!node) return 'deploying';
  if (node.deploymentStopped) return 'stopped';
  switch (node.status) {
    case 'SUCCESS': return 'healthy';
    case 'BUILDING': case 'DEPLOYING': case 'INITIALIZING':
    case 'QUEUED': case 'WAITING': case 'NEEDS_APPROVAL': return 'deploying';
    case 'CRASHED': case 'FAILED': return 'crashed';
    case 'SLEEPING': return 'sleeping';
    case 'REMOVED': case 'REMOVING': case 'SKIPPED': return 'stopped';
    default: return 'deploying';
  }
}

const PROJECT_FIELDS = `
  id name description updatedAt deletedAt
  environments { edges { node { id name } } }
  services {
    edges { node {
      id name icon
      serviceInstances { edges { node { source { repo image } } } }
    } }
  }
  volumes { edges { node { id name } } }
`;

export interface Snapshot {
  fields: AccountFields;
  projects: any[];
  projectCount: number;
  serviceCount: number;
  onlineCount: number;
  deletedIds: string[];
  auditAt: number;
  stale: { domains: string[]; deployments: string[]; audit: boolean };
  upstreamCalls: number;
}

export interface SnapshotOpts {
  me?: any;
  previousProjects?: any[];
  previousDeletedIds?: string[];
  previousAuditAt?: number;
  storedCreditLimit?: number | null;
  fetchFn?: FetchFn;
  nowMs?: number;
  forceAudit?: boolean;
}

/** Full per-account snapshot in ≤3 upstream calls (see header). Throws
 *  RailwayError when `me` or the project list fails — callers keep the
 *  previous cache in that case. Section failures (domains/deployments/
 *  audit) degrade to previous data + stale markers, never to empty. */
export async function fetchSnapshot(token: string, opts: SnapshotOpts = {}): Promise<Snapshot> {
  const fetchFn = opts.fetchFn || fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const counter: CallCounter = { calls: 0 };
  const me = opts.me ?? await fetchMe(token, counter, fetchFn);
  const fields = fieldsFromMe(me, opts.storedCreditLimit ?? null);
  const workspaces: any[] = Array.isArray(me.workspaces) ? me.workspaces : [];
  const stale = { domains: [] as string[], deployments: [] as string[], audit: false };

  const prevProject = new Map<string, any>();
  const prevService = new Map<string, any>();
  for (const p of opts.previousProjects || []) {
    if (p?.id) prevProject.set(p.id, p);
    for (const s of p?.services || []) if (s?.id) prevService.set(s.id, s);
  }

  if (workspaces.length === 0) {
    return {
      fields, projects: [], projectCount: 0, serviceCount: 0, onlineCount: 0,
      deletedIds: opts.previousDeletedIds || [], auditAt: opts.previousAuditAt || 0,
      stale, upstreamCalls: counter.calls,
    };
  }

  // Call 2: aliased projects (+ auditLogs when due) for every workspace.
  const auditDue = opts.forceAudit ||
    !opts.previousAuditAt || nowMs - opts.previousAuditAt >= AUDIT_TTL_MS;
  const varDefs: string[] = [];
  const selections: string[] = [];
  const variables: Record<string, unknown> = {};
  workspaces.forEach((ws, i) => {
    varDefs.push(`$ws${i}: String!`);
    variables[`ws${i}`] = ws.id;
    selections.push(
      `p${i}: projects(includeDeleted: true, workspaceId: $ws${i}) ` +
      `{ edges { node { ${PROJECT_FIELDS} } } }`);
    if (auditDue) {
      selections.push(
        `a${i}: auditLogs(first: 50, workspaceId: $ws${i}) ` +
        `{ edges { node { eventType createdAt payload } } }`);
    }
  });
  const projectsRes = await gql(
    token, `query (${varDefs.join(', ')}) { ${selections.join('\n')} }`,
    variables, counter, fetchFn);
  const data2 = projectsRes.data?.data;
  const projectNodes: any[] = [];
  let deletedIds = [...(opts.previousDeletedIds || [])];
  let auditAt = opts.previousAuditAt || 0;
  const auditIds: string[] = [];
  let auditOk = false;
  for (let i = 0; i < workspaces.length; i++) {
    const edges = data2?.[`p${i}`]?.edges;
    if (!Array.isArray(edges)) throw classifyRailwayError(projectsRes.status, projectsRes.errors, counter);
    for (const e of edges) if (e?.node?.id) projectNodes.push(e.node);
    if (auditDue) {
      const auditEdges = data2?.[`a${i}`]?.edges;
      if (Array.isArray(auditEdges)) {
        const ids: string[] = [];
        for (const e of auditEdges) {
          const node = e?.node;
          if (!node || node.eventType !== 'Project.deleted' || !node.payload) continue;
          if (typeof node.payload === 'string') ids.push(node.payload);
          else if (node.payload.id || node.payload.projectId) {
            ids.push(node.payload.id || node.payload.projectId);
          }
        }
        auditIds.push(...ids);
        auditOk = true;
      } else {
        stale.audit = true; // keep previous deletedIds
      }
    }
  }
  if (auditDue && auditOk && !stale.audit) {
    deletedIds = [...new Set(auditIds)];
    auditAt = nowMs;
  } else if (auditDue && auditOk) {
    // Some workspace's audit failed: merge what we learned, keep the rest.
    deletedIds = [...new Set([...deletedIds, ...auditIds])];
  }
  const deletedSet = new Set(deletedIds);
  const isDeleted = (p: any): boolean =>
    Boolean(p.deletedAt || deletedSet.has(p.id) ||
      (stale.audit && prevProject.get(p.id)?.isDeletedOnRailway));

  const liveNodes = projectNodes.filter((p) => !isDeleted(p));

  // Call 3: aliased deployments per live project + domains per service.
  const deploymentsByProject = new Map<string, Map<string, any> | null>();
  const domainsByService = new Map<string, any[] | null>();
  const serviceJobs: { projectId: string; serviceId: string; envId: string }[] = [];
  for (const p of liveNodes) {
    const envId = p.environments?.edges?.[0]?.node?.id || '';
    for (const e of p.services?.edges || []) {
      if (e?.node?.id && envId) {
        serviceJobs.push({ projectId: p.id, serviceId: e.node.id, envId });
      }
    }
  }
  if (liveNodes.length > 0) {
    const defs: string[] = [];
    const sels: string[] = [];
    const vars: Record<string, unknown> = {};
    liveNodes.forEach((p, i) => {
      defs.push(`$dp${i}: String!`);
      vars[`dp${i}`] = p.id;
      sels.push(
        `d${i}: deployments(first: 100, input: { projectId: $dp${i}, includeDeleted: true }) ` +
        `{ edges { node { id status statusUpdatedAt createdAt serviceId environmentId deploymentStopped } } }`);
    });
    serviceJobs.forEach((job, i) => {
      defs.push(`$sp${i}: String!`, `$ss${i}: String!`, `$se${i}: String!`);
      vars[`sp${i}`] = job.projectId;
      vars[`ss${i}`] = job.serviceId;
      vars[`se${i}`] = job.envId;
      sels.push(
        `m${i}: domains(projectId: $sp${i}, serviceId: $ss${i}, environmentId: $se${i}) ` +
        `{ serviceDomains { id domain targetPort environmentId } ` +
        `customDomains { id domain targetPort environmentId } }`);
    });
    try {
      const res3 = await gql(
        token, `query (${defs.join(', ')}) { ${sels.join('\n')} }`, vars, counter, fetchFn);
      const data3 = res3.data?.data;
      liveNodes.forEach((p, i) => {
        const edges = data3?.[`d${i}`]?.edges;
        if (!Array.isArray(edges)) {
          deploymentsByProject.set(p.id, null);
          stale.deployments.push(p.id);
          return;
        }
        const nodes = edges.map((e: any) => e?.node)
          .filter((n: any) => n?.id && n?.serviceId)
          .sort((a: any, b: any) =>
            new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
        const byService = new Map<string, any>();
        for (const n of nodes) if (!byService.has(n.serviceId)) byService.set(n.serviceId, n);
        deploymentsByProject.set(p.id, byService);
      });
      serviceJobs.forEach((job, i) => {
        const d = data3?.[`m${i}`];
        if (!d || typeof d !== 'object') {
          domainsByService.set(job.serviceId, null);
          stale.domains.push(job.serviceId);
          return;
        }
        const out: any[] = [];
        for (const sd of d.serviceDomains || []) {
          if (sd?.id && sd?.domain) {
            out.push({
              id: sd.id, domain: sd.domain, targetPort: sd.targetPort ?? null,
              kind: 'service', environmentId: sd.environmentId || job.envId,
            });
          }
        }
        for (const cd of d.customDomains || []) {
          if (cd?.id && cd?.domain) {
            out.push({
              id: cd.id, domain: cd.domain, targetPort: cd.targetPort ?? null,
              kind: 'custom', environmentId: cd.environmentId || job.envId,
            });
          }
        }
        domainsByService.set(job.serviceId, out);
      });
    } catch {
      // Whole section call failed (network/429): keep previous statuses and
      // domains for everything; the projects list itself is fresh.
      for (const p of liveNodes) {
        deploymentsByProject.set(p.id, null);
        stale.deployments.push(p.id);
      }
      for (const job of serviceJobs) {
        domainsByService.set(job.serviceId, null);
        stale.domains.push(job.serviceId);
      }
    }
  }

  // Assemble rows in the hub's existing project/service shape.
  const projects: any[] = [];
  let serviceCount = 0;
  let onlineCount = 0;
  const seenProjects = new Set<string>();
  for (const p of projectNodes) {
    if (seenProjects.has(p.id)) continue;
    seenProjects.add(p.id);
    const deleted = isDeleted(p);
    const envId = p.environments?.edges?.[0]?.node?.id || '';
    const deployments = deploymentsByProject.get(p.id);
    const deploymentsStale = !deleted && deployments === null;
    const services: any[] = [];
    for (const e of p.services?.edges || []) {
      const s = e?.node;
      if (!s?.id) continue;
      const prev = prevService.get(s.id);
      const domainsResult = domainsByService.get(s.id);
      const domainsStale = !deleted && domainsResult === null;
      const domains = deleted ? [] : domainsStale ? (prev?.domains || []) : (domainsResult || []);
      const deployment = deployments?.get(s.id);
      const keepPrev = deploymentsStale && !!prev;
      const source = s.serviceInstances?.edges?.[0]?.node?.source;
      const sourceKind = source?.repo ? 'repo' : source?.image ? 'image' : 'upload';
      const status = deleted ? 'stopped'
        : keepPrev ? (prev.status || mapDeploymentStatus(deployment))
          : mapDeploymentStatus(deployment);
      if (!deleted) {
        serviceCount++;
        if (status === 'healthy') onlineCount++;
      }
      services.push({
        id: s.id,
        name: s.name || '',
        icon: s.icon || '',
        templateType: 'custom',
        imageOrRepo: sourceKind === 'repo' ? source.repo
          : sourceKind === 'image' ? source.image : 'railway-hosted',
        sourceKind,
        status,
        latestDeploymentId: keepPrev ? (prev.latestDeploymentId || '') : (deployment?.id || ''),
        deploymentStatus: keepPrev ? (prev.deploymentStatus || '') : (deployment?.status || ''),
        deploymentStatusAt: keepPrev
          ? (prev.deploymentStatusAt || '')
          : (deployment?.statusUpdatedAt || deployment?.createdAt || ''),
        deploymentStopped: keepPrev ? !!prev.deploymentStopped : !!deployment?.deploymentStopped,
        cpuUsage: 0,
        memoryUsage: 0,
        memoryLimit: 512,
        networkIn: 0,
        networkOut: 0,
        uptime: deleted ? 'حذف شده'
          : keepPrev ? (prev.uptime || 'در انتظار اولین استقرار')
            : deployment ? `آخرین استقرار: ${deployment.status}` : 'در انتظار اولین استقرار',
        restartsCount: 0,
        region: '',
        port: domains.find((d: any) => d.targetPort)?.targetPort ?? prev?.port ?? null,
        healthEndpoint: '/health',
        domains,
        ...(domainsStale ? { domainsStale: true } : {}),
        ...(deploymentsStale ? { deploymentsStale: true } : {}),
        envVars: {},
        createdAt: p.updatedAt || new Date(nowMs).toISOString(),
        updatedAt: p.updatedAt || new Date(nowMs).toISOString(),
      });
    }
    projects.push({
      id: p.id,
      name: p.name || '',
      description: p.description ||
        (deleted ? 'پروژه حذف شده در اکانت ریلوی' : 'پروژه استخراج شده از اکانت ریلوی'),
      environment: 'production',
      defaultEnvironmentId: envId,
      services,
      createdAt: p.updatedAt || new Date(nowMs).toISOString(),
      updatedAt: p.updatedAt || new Date(nowMs).toISOString(),
      isExternal: true,
      isDeletedOnRailway: deleted,
      deletedAt: p.deletedAt || (deleted ? new Date(nowMs).toISOString() : undefined),
      volumes: (p.volumes?.edges || [])
        .map((v: any) => v?.node)
        .filter((v: any) => v?.id)
        .map((v: any) => ({ id: v.id, name: v.name || '' })),
    });
  }

  return {
    fields,
    projects,
    projectCount: projects.filter((p) => !p.isDeletedOnRailway).length,
    serviceCount,
    onlineCount,
    deletedIds,
    auditAt,
    stale,
    upstreamCalls: counter.calls,
  };
}

/** Backoff after a failed sync, by error kind and consecutive failures.
 *  Invalid tokens are retried at most hourly; rate limits cool down;
 *  transient failures back off exponentially to a 30-minute cap. */
export function backoffMs(kind: RailwayErrorKind, failCount: number): number {
  switch (kind) {
    case 'auth': return 60 * 60 * 1000;
    case 'rate': return 15 * 60 * 1000;
    default: return Math.min(30, 2 ** Math.min(failCount, 5)) * 60 * 1000;
  }
}
