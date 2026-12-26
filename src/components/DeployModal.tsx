import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Zap,
  CheckCircle2,
  AlertCircle,
  RotateCw,
  FolderGit2,
  Container,
  FileCode2,
  Terminal,
  Webhook,
  Bot,
  Plus,
  Copy,
  Check,
  FolderUp,
  FileArchive,
  Loader2,
} from 'lucide-react';
import { useHubData, useHubUI, useBackHandler } from '../context/HubContext';
import { SlidingPill } from './SlidingPill';
import { SpeedMeter, UploadProgressBar, type SourceProgress } from './UploadProgress';
import { registerDeployCancel } from '../utils/deployControl';
import { normalizeGitHubRepo, extractApiError } from '../utils/githubRepo';
import { mapWithLimitSettled } from '../utils/concurrency';
import { RailwayServiceDomain } from '../types';
import { buildSourceTarball, formatBytes, stripCommonRoot } from '../utils/sourceBundle';
import {
  collectIgnorePatterns,
  extractEnvFromEntries,
  isRailwayManagedVariable,
  isSensitiveFile,
  readSourceSelection,
  LARGE_SOURCE_WARN_BYTES,
  MANY_FILES_WARN_COUNT,
  MAX_SOURCE_BYTES,
  SourceEntry,
  findAndParseDockerfile,
  type DockerfileConfig,
} from '../utils/sourceFiles';
import {
  deployGitHubRepoRailway,
  deployDockerComposeRailway,
  createServiceRailway,
  getGitHubRepoInfo,
  getRailwayDeployments,
  getRailwayDeploymentLogs,
  getRailwayBuildLogs,
  createRailwaySubdomain,
  uploadRailwaySource,
  upsertRailwayVariable,
  invalidateServiceVariables,
  updateRailwayServiceInstance,
} from '../services/railwayApi';

interface DeployModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const DeployModalInner: React.FC<DeployModalProps> = ({ isOpen, onClose }) => {
  useBackHandler(isOpen, onClose);

  const {
    accounts,
    deployService,
    syncAccountProjects,
    setDeployJob,
    setServiceDeployState,
  } = useHubData();
  const { activeAccountId } = useHubUI();

  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    activeAccountId !== 'all' ? activeAccountId : accounts[0]?.id || ''
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [activeDeployTab, setActiveTabMethod] = useState<
    'github' | 'registry' | 'docker-compose' | 'cli' | 'webhook' | 'agent'
  >('github');

  // GitHub Repo Tab
  const [githubRepo, setGithubRepo] = useState<string>('');
  const [githubBranch, setGithubBranch] = useState<string>('');
  const [branchTouched, setBranchTouched] = useState<boolean>(false);

  // Docker Registry Tab
  const [registryImage, setRegistryImage] = useState<string>('nginx:alpine');
  const [registryPort, setRegistryPort] = useState<number>(80);

  // Docker Compose Tab
  const [composeYaml, setComposeYaml] = useState<string>(
    `version: '3.8'\nservices:\n  web:\n    image: node:20-alpine\n    ports:\n      - "3000:3000"\n    environment:\n      NODE_ENV: production\n  db:\n    image: postgres:16-alpine\n    environment:\n      POSTGRES_PASSWORD: secret123`
  );

  // Common Fields
  const [serviceName, setServiceName] = useState<string>('my-app-node');
  const [port, setPort] = useState<number>(3000);
  const [envVarsText, setEnvVarsText] = useState<string>('PORT=3000\nNODE_ENV=production');
  // Build/Run config (for CLI/Source deployments)
  const [builder, setBuilder] = useState<string>('NIXPACKS');
  const [buildCommand, setBuildCommand] = useState<string>('');
  const [startCommand, setStartCommand] = useState<string>('');
  const [rootDirectory, setRootDirectory] = useState<string>('');
  const [healthcheckPath, setHealthcheckPath] = useState<string>('/');

  // CLI / Source Upload Tab — the archive is built in the browser and posted
  // to Railway's /up endpoint, so no GitHub repo is involved.
  const [sourceMode, setSourceMode] = useState<'folder' | 'zip'>('folder');
  const [sourceEntries, setSourceEntries] = useState<SourceEntry[] | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [isReadingSource, setIsReadingSource] = useState<boolean>(false);
  const [readProgress, setReadProgress] = useState<SourceProgress | null>(null);
  const readAbortRef = useRef<AbortController | null>(null);
  // Variables read out of the picked .env, shown before the deploy runs.
  const [detectedEnv, setDetectedEnv] = useState<{ vars: Record<string, string>; fileName: string | null }>({
    vars: {},
    fileName: null,
  });
  const [envFromFileEnabled, setEnvFromFileEnabled] = useState(true);
  // Dockerfile configuration detected from source
  const [dockerfileConfig, setDockerfileConfig] = useState<DockerfileConfig | null>(null);
  const [dockerfileApplied, setDockerfileApplied] = useState(false);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  /** When the current deploy attempt began — the card uses it to ignore an
   *  older deployment of the same service. */
  const deployStartedAt = useRef<number | null>(null);

  // Deploy status
  const [isDeploying, setIsDeploying] = useState<boolean>(false);
  const [deploySuccess, setDeploySuccess] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedCli, setCopiedCli] = useState<boolean>(false);
  // Live progress while the Railway build/domain flow runs
  const [deployPhase, setDeployPhase] = useState<string | null>(null);
  const [deployedDomain, setDeployedDomain] = useState<string | null>(null);

  /** Mirrors progress into the global deployJob so the status stays visible
   *  in the header banner. */
  const reportPhase = (
    phase: string,
    extra?: { repo?: string; domain?: string; serviceId?: string; progress?: SourceProgress }
  ) => {
    setDeployPhase(phase);
    setDeployJob((prev) => ({
      status: 'running',
      phase,
      repo: extra?.repo ?? prev?.repo,
      domain: extra?.domain ?? prev?.domain,
      serviceId: extra?.serviceId ?? prev?.serviceId,
      progress: extra?.progress ?? prev?.progress,
    }));
    if (extra?.serviceId) {
      // Preserve startedAt/railwayStatus: the live poller owns those.
      setServiceDeployState(extra.serviceId, {
        status: 'running',
        phase,
        domain: extra.domain,
        startedAt: deployStartedAt.current ?? Date.now(),
      });
    }
  };

  const targetAccount = accounts.find((a) => a.id === selectedAccountId) || accounts[0];
  // Projects that exist on Railway (deleted and legacy hub-local ones excluded)
  const deployableProjects = (targetAccount?.projects || []).filter(
    (p) => !p.isDeletedOnRailway && p.isExternal
  );

  const wasOpenRef = useRef(isOpen);
  useEffect(() => {
    if (wasOpenRef.current && !isOpen) {
      setSourceEntries(null);
      setSourceLabel('');
      setSourceError(null);
      setDetectedEnv({ vars: {}, fileName: null });
      setDockerfileConfig(null);
      setDockerfileApplied(false);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  // Follow the globally active account when it changes elsewhere in the app.
  useEffect(() => {
    if (activeAccountId !== 'all' && accounts.some((a) => a.id === activeAccountId)) {
      setSelectedAccountId(activeAccountId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccountId]);

  // Always keep a valid target project selected for the chosen account.
  useEffect(() => {
    if (deployableProjects.length === 0) {
      setSelectedProjectId('');
      return;
    }
    if (!deployableProjects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(deployableProjects[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId, accounts]);

  if (!isOpen) return null;

  // A stale selectedProjectId from another account must never leak into a
  // deploy (it would send the service to the wrong account's project).
  const targetProjectId = deployableProjects.some((p) => p.id === selectedProjectId)
    ? selectedProjectId
    : deployableProjects[0]?.id || '';
  const targetProject = deployableProjects.find((p) => p.id === targetProjectId);

  /** Throws the first real Railway/proxy error contained in a response. */
  const throwApiError = (res: any, fallback: string) => {
    const msg = extractApiError(res, fallback);
    if (msg) throw new Error(msg);
  };

  /**
   * Real GitHub deploy: normalizes any pasted URL to `owner/repo`, checks the
   * account's access to the repo (and its real default branch), then calls
   * githubRepoDeploy. Returns the serviceId Railway assigned (the mutation's
   * string output) plus resolved project/environment ids for domain creation.
   *
   * Note: when the connected GitHub App account is suspended, the `githubRepo`
   * metadata query fails with "Sorry. Your account was suspended" — but PUBLIC
   * repos still deploy fine via githubRepoDeploy (same as the Railway
   * dashboard). That error must not block the deploy; we only lose the
   * default-branch hint and fall back to the user branch or `main`.
   */
  const deployFromGitHub = async (
    repoInput: string,
    opts: { token: string; projectId: string; projectName?: string; branch?: string; preferDefaultBranch: boolean }
  ) => {
    const repo = normalizeGitHubRepo(repoInput);
    if (!repo) {
      throw new Error(
        'آدرس ریپوی گیت‌هاب معتبر نیست. نمونه درست: https://github.com/Kiyarash0090/terminal.git یا owner/repository'
      );
    }

    const info = await getGitHubRepoInfo({ token: opts.token, repo });

    // Access check uses gitHubRepoAccessAvailable — reliable for public repos
    // even when the GitHub App account is suspended.
    const access = info?.githubRepoAccessAvailable || info?.data?.gitHubRepoAccessAvailable || null;
    const ghMetaError: string | null = info?.githubRepoError || null;

    if (access && access.hasAccess === false) {
      throw new Error(
        ghMetaError ||
          'ریلوی به این ریپو دسترسی ندارد. ریپو باید عمومی باشد یا GitHub App اکانت ریلوی به اکانت گیت‌هاب شما وصل باشد.'
      );
    }

    // No access data at all AND a real failure — surface it.
    if (!access && !info?.data?.githubRepo) {
      const msg = ghMetaError || extractApiError(info, '');
      if (msg) throw new Error(msg);
    }

    // Default branch is best-effort: githubRepo dies when the GitHub App
    // account is suspended, but public-repo deploys still work.
    const defaultBranch: string | undefined =
      info?.githubRepo?.defaultBranch || info?.data?.githubRepo?.defaultBranch;
    const branch =
      (!opts.preferDefaultBranch && opts.branch?.trim()) ||
      defaultBranch ||
      opts.branch?.trim() ||
      'main';

    const ghRes = await deployGitHubRepoRailway({
      token: opts.token,
      projectId: opts.projectId,
      projectName: opts.projectName,
      repo,
      branch,
    });
    throwApiError(ghRes, 'ریلوی دیپلوی از این ریپو را نپذیرفت');

    // githubRepoDeploy returns a plain string = the new serviceId (not deploymentId).
    const serviceId: string | undefined =
      typeof ghRes?.data?.githubRepoDeploy === 'string' ? ghRes.data.githubRepoDeploy : undefined;

    return {
      repo,
      branch,
      serviceId,
      projectId: ghRes?.resolvedProjectId || opts.projectId,
      environmentId: ghRes?.resolvedEnvironmentId || '',
    };
  };

  /**
   * Polls deployments(input:{projectId}) until Railway reports a terminal
   * status (SUCCESS / FAILED / CRASHED / REMOVED) or the deadline passes.
   * Build times vary (~2 min for small TypeScript apps, up to 5–10 min for
   * larger ones), so we allow 5 minutes and surface status transitions.
   */
  const pollDeploymentUntilSettled = async (opts: {
    token: string;
    projectId: string;
    /** Set for source uploads: the service's OUR deploy must be polled, not
     *  whichever deployment of the project happens to be newest. */
    serviceId?: string | null;
    /** Only deployments created at/after this moment count — otherwise the
     *  project's previous deployment would be mistaken for this deploy. */
    notBefore?: number;
  }): Promise<{ id: string; status: string } | null> => {
    const deadline = Date.now() + 5 * 60 * 1000;
    let lastStatus = '';

    while (Date.now() < deadline) {
      const res = await getRailwayDeployments({ token: opts.token, projectId: opts.projectId });
      throwApiError(res, 'دریافت وضعیت دیپلوی از ریلوی ناموفق بود');

      const edges = res?.data?.deployments?.edges || [];
      const candidates = edges
        .map((edge: any) => edge?.node)
        .filter((node: any) => {
          if (!node?.id || !node?.status) return false;
          if (opts.serviceId && node.serviceId && node.serviceId !== opts.serviceId) return false;
          if (opts.notBefore) {
            const created = new Date(node.createdAt || 0).getTime();
            if (Number.isFinite(created) && created < opts.notBefore) return false;
          }
          return true;
        });
      // Newest deployment first: without this, an old failed deployment can be
      // returned as "latest" and mask the result of a fresh redeploy (the user
      // keeps seeing the previous error instead of the new one).
      candidates.sort(
        (a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime(),
      );
      const latest = candidates[0];
      if (latest?.status && latest.status !== lastStatus) {
        lastStatus = latest.status;
        reportPhase(`وضعیت دیپلوی روی ریلوی: ${latest.status}`);
      }

      if (latest && ['SUCCESS', 'FAILED', 'CRASHED', 'REMOVED'].includes(latest.status)) {
        return latest;
      }

      await new Promise((r) => setTimeout(r, 8000));
    }
    return null;
  };

  /** Fetches the BUILD log tail — the only stream that explains a failed build.
   *  Falls back to the runtime deploymentLogs, which is where a crash after a
   *  successful build writes instead. */
  const fetchDeploymentLogTail = async (token: string, deploymentId: string) => {
    const buildRes = await getRailwayBuildLogs({ token, deploymentId, limit: 300 });
    const buildLogs = buildRes?.data?.buildLogs;

    if (Array.isArray(buildLogs) && buildLogs.length > 0) {
      return buildLogs
        .slice(-40)
        .map((l: any) => (typeof l?.message === 'string' ? l.message.replace(/\r/g, '') : ''))
        .filter(Boolean)
        .join('')
        .slice(-4000);
    }

    const res = await getRailwayDeploymentLogs({ token, deploymentId, limit: 60 });
    const logs = res?.data?.deploymentLogs || [];
    if (!Array.isArray(logs) || logs.length === 0) return '';
    return logs
      .slice(-30)
      .map((l: any) => (typeof l?.message === 'string' ? l.message.replace(/\r/g, '') : ''))
      .filter(Boolean)
      .join('\n');
  };

  /**
   * Full guided flow from the Railway service/domain guide:
   * githubRepoDeploy → poll deployments → on SUCCESS create the free
   * subdomain with the app's targetPort (Railway defaults to 8080; wrong
   * port = deploy SUCCESS but domain 502).
   * Local hub-state update is the caller's job.
   */
  const runGitHubDeployFlow = async (
    repoInput: string,
    opts: { token: string; projectId: string; projectName?: string; branch?: string; preferDefaultBranch: boolean; port: number }
  ) => {
    reportPhase('ارسال githubRepoDeploy به ریلوی...');
    const { repo, branch, serviceId, projectId, environmentId } = await deployFromGitHub(repoInput, opts);

    reportPhase('در انتظار بیلد و دیپلوی (INITIALIZING → BUILDING → DEPLOYING)...', {
      repo,
      serviceId,
    });
    const deployment = await pollDeploymentUntilSettled({ token: opts.token, projectId });

    let domain: string | null = null;

    if (!deployment) {
      // Timed out waiting — the deploy may still finish on Railway's side.
      reportPhase('زمان انتظار تمام شد؛ دیپلوی ممکن است هنوز در جریان باشد.');
    } else if (deployment.status !== 'SUCCESS') {
      reportPhase(`دیپلوی با وضعیت ${deployment.status} شکست خورد؛ دریافت لاگ...`);
      const logTail = await fetchDeploymentLogTail(opts.token, deployment.id);
      const detail = logTail ? `\n\n--- لاگ بیلد ---\n${logTail}` : '';
      throw new Error(`دیپلوی روی ریلوی با وضعیت ${deployment.status} شکست خورد.${detail}`);
    } else if (serviceId) {
      reportPhase('ساخت دامنه رایگان (*.up.railway.app) با پورت انتخابی...');
      const domainRes = await createRailwaySubdomain({
        token: opts.token,
        projectId,
        environmentId,
        serviceId,
        targetPort: opts.port,
      });
      throwApiError(domainRes, 'ساخت دامنه روی ریلوی ناموفق بود');
      domain = domainRes?.data?.serviceDomainCreate?.domain || null;
    }

    return { repo, branch, serviceId, projectId, environmentId, domain };
  };

  /** Creates a real (empty) service on Railway — used by the CLI / Webhook /
   *  Agent flows. */
  const createRealService = async (opts: {
    token: string;
    projectId: string;
    name: string;
    image?: string;
    variables: Record<string, string>;
  }) => {
    const res = await createServiceRailway({
      token: opts.token,
      projectId: opts.projectId,
      projectName: opts.projectId ? undefined : opts.name,
      name: opts.name,
      image: opts.image,
      variables: opts.variables,
    });
    throwApiError(res, 'ساخت سرویس روی ریلوی ناموفق بود');
    return res;
  };

  /** Loads the picked folder / zip into memory so its size can be reported
   *  before the user commits to an upload. */
  const handleSourceSelection = async (
    kind: 'directory' | 'zip',
    files?: FileList | File[],
    zip?: File
  ) => {
    setSourceError(null);
    setIsReadingSource(true);
    setDockerfileConfig(null);
    setDockerfileApplied(false);
    const abort = new AbortController();
    readAbortRef.current = abort;
    setReadProgress({ stage: 'reading', loaded: 0, total: 0, filesDone: 0, filesTotal: 0 });
    try {
      const raw = await readSourceSelection(
        { kind, files, zip },
        {
          signal: abort.signal,
          onProgress: (pr) =>
            setReadProgress({
              stage: 'reading',
              loaded: pr.bytesDone,
              total: pr.bytesTotal,
              filesDone: pr.filesDone,
              filesTotal: pr.filesTotal,
            }),
        }
      );
      const entries = stripCommonRoot(raw);
      const total = entries.reduce((sum, e) => sum + (e.data ? e.data.length : 0), 0);
      if (total === 0) throw new Error('فایل یا پوشه‌ای برای آپلود پیدا نشد.');
      setSourceEntries(entries);
      setSourceLabel(zip?.name || (entries[0]?.path.split('/')[0] ?? ''));

      // The project's own .env is what actually configures it — fill the
      // variables from it so the user sees them before deploying.
      const detected = extractEnvFromEntries(entries);
      setDetectedEnv(detected);
      if (detected.fileName && Object.keys(detected.vars).length > 0) {
        setEnvFromFileEnabled(true);
        mergeDetectedEnv(detected.vars);
      }

      // Parse Dockerfile if present to extract build/start commands, root directory, healthcheck
      const dockerConfig = findAndParseDockerfile(entries);
      if (dockerConfig) {
        setDockerfileConfig(dockerConfig);
        // Auto-apply the detected config to form fields
        if (dockerConfig.startCommand) setStartCommand(dockerConfig.startCommand);
        if (dockerConfig.rootDirectory) setRootDirectory(dockerConfig.rootDirectory);
        if (dockerConfig.healthcheckPath) setHealthcheckPath(dockerConfig.healthcheckPath);
        setDockerfileApplied(true);
      }
    } catch (err: any) {
      setSourceEntries(null);
      setSourceLabel('');
      setSourceError(err.message || 'خواندن سورس انتخاب‌شده ناموفق بود.');
    } finally {
      setIsReadingSource(false);
      setReadProgress(null);
      readAbortRef.current = null;
    }
  };

  /** Writes the .env values into the variables editor without removing
   *  anything the user typed by hand. */
  const mergeDetectedEnv = (vars: Record<string, string>) => {
    setEnvVarsText((prev) => {
      const current = new Map<string, string>();
      prev.split('\n').forEach((line) => {
        const idx = line.indexOf('=');
        if (idx > 0) current.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
      });
      for (const [key, value] of Object.entries(vars)) {
        // An explicit edit in the box beats the file.
        if (!current.has(key)) current.set(key, value);
      }
      return [...current.entries()].map(([k, v]) => `${k}=${v}`).join('\n');
    });
  };

  const selectedSourceBytes =
    sourceEntries?.reduce((sum, e) => sum + (e.data ? e.data.length : 0), 0) ?? 0;
  const sensitiveFiles = (sourceEntries || [])
    .filter((e) => !e.directory && isSensitiveFile(e.path))
    .map((e) => e.path);

  /**
   * Uploads the archive to Railway's /up endpoint, which creates the service
   * and queues the build. Polling reuses the GitHub flow's deployment list.
   */
  const runSourceDeployFlow = async (opts: {
    token: string;
    projectId: string;
    environmentId?: string;
    serviceId?: string;
    archive: Blob;
    port: number;
    serviceName: string;
    envVars?: Record<string, string>;
    signal?: AbortSignal;
    /** Name for the auto-created project when the account has none. */
    projectName?: string;
    /** Called as soon as Railway has created the service, so its card exists
     *  while the build runs — not only after the whole flow finishes. */
    onServiceCreated?: (info: { serviceId: string; projectId: string; environmentId: string }) => void;
  }) => {
    reportPhase('آپلود آرشیو سورس به ریلوی...', {
      progress: { stage: 'uploading', loaded: 0, total: opts.archive.size },
    });
    // Clock starts before the upload: any deployment listed afterwards belongs
    // to this run, so a previous one can never be mistaken for it.
    const startedAt = Date.now();
    const meter = new SpeedMeter();
    let lastReport = 0;
    const upload = await uploadRailwaySource({
      token: opts.token,
      projectId: opts.projectId,
      environmentId: opts.environmentId,
      serviceId: opts.serviceId,
      name: opts.serviceName,
      projectName: opts.projectName,
      archive: opts.archive,
      signal: opts.signal,
      onProgress: (loaded, total) => {
        const now = Date.now();
        if (now - lastReport < 200 && loaded < total) return;
        lastReport = now;
        reportPhase('آپلود آرشیو سورس به ریلوی...', {
          progress: { stage: 'uploading', loaded, total, bytesPerSec: meter.sample(loaded) },
        });
      },
      onForwarding: () =>
        reportPhase('ارسال به Railway و در انتظار پاسخ...', {
          progress: { stage: 'forwarding', loaded: opts.archive.size, total: opts.archive.size },
        }),
    });
    if (upload.cancelled) throw new Error('آپلود توسط شما لغو شد.');
    if (upload.error) throw new Error(upload.error);

    const projectId = upload.resolvedProjectId || opts.projectId;
    const environmentId = upload.resolvedEnvironmentId || opts.environmentId || '';
    const serviceId = upload.serviceId || opts.serviceId || null;

    // The build starts now. Register the card immediately so the user can
    // watch it instead of seeing nothing until the flow ends.
    if (serviceId) {
      opts.onServiceCreated?.({ serviceId, projectId, environmentId });
    }

    // /up creates the service itself, so the form's variables have to be set
    // on it afterwards. skipDeploys keeps them from restarting the build that
    // this upload just queued.
    // RAILWAY_* is Railway's own ("added by Railway") — sending it back
      // duplicates what Railway already manages.
      const variableEntries = Object.entries(opts.envVars || {}).filter(
        ([key]) => key.trim() && !isRailwayManagedVariable(key)
      );
    if (serviceId && variableEntries.length > 0) {
      reportPhase(`اعمال ${variableEntries.length} متغیر محیطی روی سرویس...`);
      // Bounded concurrency (≤4): independent upserts. All entries are
      // attempted (the old sequential loop stopped at the first failure);
      // failures are aggregated and named in the thrown error.
      const results = await mapWithLimitSettled(variableEntries, 4, async ([name, value]) => {
        const varRes = await upsertRailwayVariable({
          token: opts.token,
          projectId,
          environmentId,
          serviceId,
          name,
          value,
          skipDeploys: true,
        });
        throwApiError(varRes, `ثبت متغیر محیطی ${name} روی ریلوی ناموفق بود`);
        if (varRes?.data?.variableUpsert === false) {
          throw new Error(`ثبت متغیر محیطی ${name} روی ریلوی تأیید نشد`);
        }
      });
      invalidateServiceVariables(serviceId);
      const failures = results
        .map((r, i) =>
          r.status === 'rejected'
            ? `${variableEntries[i][0]}: ${(r.reason as any)?.message || r.reason}`
            : null
        )
        .filter(Boolean) as string[];
      if (failures.length > 0) {
        throw new Error(`ثبت این متغیرهای محیطی ناموفق بود: ${failures.join(' | ')}`);
      }
    }

    reportPhase('آپلود انجام شد؛ در انتظار بیلد و دیپلوی (INITIALIZING → BUILDING → DEPLOYING)...', {
      serviceId: serviceId || undefined,
      progress: { stage: 'building' },
    });
    const deployment = await pollDeploymentUntilSettled({
      token: opts.token,
      projectId,
      serviceId,
      // Allow for clock skew between this machine and Railway.
      notBefore: startedAt - 120_000,
    });

    let domain: string | null = upload.deploymentDomain || null;

    if (!deployment) {
      reportPhase('زمان انتظار تمام شد؛ دیپلوی ممکن است هنوز در جریان باشد.');
    } else if (deployment.status !== 'SUCCESS') {
      reportPhase(`دیپلوی با وضعیت ${deployment.status} شکست خورد؛ دریافت لاگ بیلد...`);
      const logTail = await fetchDeploymentLogTail(opts.token, deployment.id);

      // Attach the failure to the card itself. The header banner expires, so
      // without this the reason a build died would be lost seconds later.
      if (serviceId) {
        setServiceDeployState(serviceId, {
          status: 'error',
          phase: `دیپلوی روی ریلوی شکست خورد (${deployment.status})`,
          railwayStatus: deployment.status,
          deploymentId: deployment.id,
          buildLogs: logTail || undefined,
          startedAt: startedAt,
          updatedAt: Date.now(),
        });
      }

      const detail = logTail ? `\n\n--- لاگ بیلد ---\n${logTail}` : '';
      throw new Error(`دیپلوی سورس روی ریلوی با وضعیت ${deployment.status} شکست خورد.${detail}`);
    } else if (serviceId && !domain) {
      reportPhase('ساخت دامنه رایگان (*.up.railway.app) با پورت انتخابی...');
      const domainRes = await createRailwaySubdomain({
        token: opts.token,
        projectId,
        environmentId,
        serviceId,
        targetPort: opts.port,
      });
      domain = domainRes?.data?.serviceDomainCreate?.domain || null;
    }

    return { projectId, environmentId, serviceId, deployment, domain };
  };

  const handleDeploySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetAccount) {
      setErrorMsg('لطفاً ابتدا یک اکانت Railway اضافه کنید.');
      return;
    }

    // Capture current form values
    const chosenAccount = targetAccount;
    const chosenProjectId = targetProjectId;
    const chosenServiceName = serviceName;
    const chosenPort = port;
    const chosenGithubRepo = githubRepo;
    const chosenGithubBranch = githubBranch;
    const chosenBranchTouched = branchTouched;
    const chosenTab = activeDeployTab;
    const chosenComposeYaml = composeYaml;
    const chosenRegistryImage = registryImage;
    const chosenRegistryPort = registryPort;
    const chosenSourceEntries = sourceEntries;

    // Parse env vars
    const envVars: Record<string, string> = {};
    envVarsText.split('\n').forEach((line) => {
      const idx = line.indexOf('=');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        if (key) envVars[key] = val;
      }
    });

    // A source deploy cannot start without a source, and the modal is about to
    // close — so fail here, while the message can still be seen.
    if (chosenTab === 'cli' && (!chosenSourceEntries || chosenSourceEntries.length === 0)) {
      setErrorMsg('ابتدا پوشه پروژه یا فایل zip سورس را انتخاب کنید.');
      return;
    }

    // No project yet is fine: the server auto-creates one (named after the
    // service) inside every deploy endpoint and returns its id, which the
    // flows below record. The modal shows a notice about this up front.

    // Close the popup immediately as requested
    setIsDeploying(false);
    setErrorMsg(null);
    onClose();

    // Run deployment in the background and update global deployJob
    (async () => {
      try {
        deployStartedAt.current = Date.now();
        setDeployJob({
          status: 'running',
          phase: 'شروع دپلوی روی ریلوی...',
        });

        if (chosenTab === 'cli') {
          if (!chosenSourceEntries) return;

          const abort = new AbortController();
          registerDeployCancel(() => abort.abort());
          setDeployJob({
            status: 'running',
            phase: 'ساخت آرشیو gzip از سورس انتخابی...',
            progress: { stage: 'bundling', loaded: 0, total: selectedSourceBytes },
          });

          // The new service's id only exists after the upload, so its card has
          // nothing to show during bundling. The running job itself carries the
          // status until then.
          setDeployJob((prev) => (prev ? { ...prev, repo: chosenServiceName } : prev));

          const bundle = await buildSourceTarball(
            chosenSourceEntries,
            collectIgnorePatterns(chosenSourceEntries),
            {
              signal: abort.signal,
              onProgress: (pr) =>
                reportPhase('ساخت آرشیو gzip از سورس انتخابی...', {
                  progress: {
                    stage: 'bundling',
                    loaded: pr.bytesDone,
                    total: pr.bytesTotal,
                    filesDone: pr.filesDone,
                    filesTotal: pr.filesTotal,
                  },
                }),
            }
          );

          const flow = await runSourceDeployFlow({
            token: chosenAccount.token,
            projectId: chosenProjectId,
            environmentId: targetProject?.defaultEnvironmentId,
            archive: bundle.blob,
            port: chosenPort,
            serviceName: chosenServiceName,
            envVars,
            signal: abort.signal,
            projectName: chosenProjectId ? undefined : chosenServiceName || undefined,
            onServiceCreated: async ({ serviceId, projectId, environmentId }) => {
              // Show the card now, with the build running, instead of waiting
              // for the whole flow to end.
              void deployService(chosenAccount.id, projectId, {
                name: chosenServiceName || 'source-app',
                templateType: 'custom',
                imageOrRepo: `source-upload (${bundle.fileCount} files)`,
                port: chosenPort,
                envVars,
                railwayServiceId: serviceId,
                domains: undefined,
              });
              setServiceDeployState(serviceId, {
                status: 'running',
                phase: 'در حال بیلد',
                startedAt: deployStartedAt.current ?? Date.now(),
                stageTimestamps: { init: Date.now() },
              });

              // Apply build/run config from Dockerfile or manual input
              const instanceUpdates: {
                buildCommand?: string;
                startCommand?: string;
                rootDirectory?: string;
                healthcheckPath?: string;
                builder?: string;
              } = {};
              if (builder) instanceUpdates.builder = builder;
              if (buildCommand) instanceUpdates.buildCommand = buildCommand;
              if (startCommand) instanceUpdates.startCommand = startCommand;
              if (rootDirectory) instanceUpdates.rootDirectory = rootDirectory;
              if (healthcheckPath) instanceUpdates.healthcheckPath = healthcheckPath;

              if (Object.keys(instanceUpdates).length > 0) {
                reportPhase('اعمال تنظیمات بیلد/اجرا روی سرویس...', { serviceId });
                await updateRailwayServiceInstance({
                  token: chosenAccount.token,
                  serviceId,
                  environmentId,
                  ...instanceUpdates,
                });
              }
              void environmentId;
            },
          });

          await deployService(chosenAccount.id, flow.projectId || chosenProjectId, {
            name: chosenServiceName || 'source-app',
            templateType: 'custom',
            imageOrRepo: `source-upload (${bundle.fileCount} files)`,
            port: chosenPort,
            envVars,
            railwayServiceId: flow.serviceId || undefined,
            domains: flow.domain
              ? [
                  {
                    id: `deploy-domain-${Date.now()}`,
                    domain: flow.domain,
                    targetPort: chosenPort,
                    kind: 'service',
                    environmentId: flow.environmentId || undefined,
                  } as RailwayServiceDomain,
                ]
              : undefined,
          });

          await syncAccountProjects(chosenAccount.id, { trailing: true });

          if (flow.serviceId) {
            setServiceDeployState(flow.serviceId, {
              status: 'success',
              phase: 'دیپلوی موفق',
              domain: flow.domain || undefined,
            });
          }

          setDeployJob({
            status: 'success',
            phase: flow.domain
              ? `دیپلوی سورس موفق — دامنه: ${flow.domain}`
              : 'سورس با موفقیت آپلود و دیپلوی شد',
            domain: flow.domain || undefined,
            serviceId: flow.serviceId || undefined,
          });
        } else if (chosenTab === 'github') {
          setDeployJob({
            status: 'running',
            phase: 'ارسال درخواست دپلوی ریپوزیتوری گیت‌هاب به ریلوی...',
            repo: chosenGithubRepo,
          });

          const flow = await runGitHubDeployFlow(chosenGithubRepo, {
            token: chosenAccount.token,
            projectId: chosenProjectId,
            projectName: chosenProjectId ? undefined : chosenServiceName || undefined,
            branch: chosenGithubBranch,
            preferDefaultBranch: !chosenBranchTouched,
            port: chosenPort,
          });

          await deployService(chosenAccount.id, flow.projectId || chosenProjectId, {
            name: chosenServiceName || flow.repo.split('/')[1] || 'github-app',
            templateType: 'custom',
            imageOrRepo: `${flow.repo} @ ${flow.branch}`,
            port: chosenPort,
            envVars,
            railwayServiceId: flow.serviceId,
            domains: flow.domain
              ? [
                  {
                    id: `deploy-domain-${Date.now()}`,
                    domain: flow.domain,
                    targetPort: chosenPort,
                    kind: 'service',
                    environmentId: flow.environmentId || undefined,
                  } as RailwayServiceDomain,
                ]
              : undefined,
          });

          await syncAccountProjects(chosenAccount.id, { trailing: true });

          if (flow.serviceId) {
            setServiceDeployState(flow.serviceId, {
              status: 'success',
              phase: 'دیپلوی موفق',
              domain: flow.domain || undefined,
            });
          }

          setDeployJob({
            status: 'success',
            phase: flow.domain
              ? `دیپلوی موفق — دامنه: ${flow.domain}`
              : 'دیپلوی سرویس با موفقیت انجام شد',
            domain: flow.domain || undefined,
            repo: flow.repo,
            serviceId: flow.serviceId,
          });
        } else if (chosenTab === 'docker-compose') {
          setDeployJob({
            status: 'running',
            phase: 'در حال وارد کردن و ساخت سرویس‌های Docker Compose...',
          });

          const dcRes = await deployDockerComposeRailway({
            token: chosenAccount.token,
            projectId: chosenProjectId,
            projectName: chosenProjectId ? undefined : chosenServiceName || undefined,
            yaml: chosenComposeYaml,
          });
          throwApiError(dcRes, 'وارد کردن Docker Compose توسط ریلوی نپذیرفته شد');

          const srvRes = await deployService(chosenAccount.id, dcRes?.resolvedProjectId || chosenProjectId, {
            name: chosenServiceName || 'docker-compose-stack',
            templateType: 'docker',
            imageOrRepo: 'docker-compose.yml',
            port: chosenPort,
            envVars,
          });

          await syncAccountProjects(chosenAccount.id, { trailing: true });

          setDeployJob({
            status: 'success',
            phase: 'سرویس Docker Compose با موفقیت ساخته شد',
          });
        } else if (chosenTab === 'registry') {
          setDeployJob({
            status: 'running',
            phase: `در حال ساخت سرویس با ایمیج ${chosenRegistryImage}...`,
          });

          const svcRes = await createRealService({
            token: chosenAccount.token,
            projectId: chosenProjectId,
            name: chosenServiceName || 'registry-service',
            image: chosenRegistryImage,
            variables: envVars,
          });

          const svcId = svcRes?.data?.serviceCreate?.id;

          await deployService(chosenAccount.id, svcRes?.resolvedProjectId || chosenProjectId, {
            name: chosenServiceName || 'registry-service',
            templateType: 'docker',
            imageOrRepo: chosenRegistryImage,
            port: chosenRegistryPort,
            envVars,
            railwayServiceId: svcId,
          });

          await syncAccountProjects(chosenAccount.id, { trailing: true });

          if (svcId) {
            setServiceDeployState(svcId, {
              status: 'success',
              phase: `سرویس با ایمیج ${chosenRegistryImage} با موفقیت ساخته شد`,
            });
          }

          setDeployJob({
            status: 'success',
            phase: `سرویس با ایمیج ${chosenRegistryImage} با موفقیت ساخته شد`,
            serviceId: svcId,
          });
        } else {
          setDeployJob({
            status: 'running',
            phase: 'در حال ساخت سرویس جدید روی ریلوی...',
          });

          const svcRes = await createRealService({
            token: chosenAccount.token,
            projectId: chosenProjectId,
            name: chosenServiceName || 'empty-service',
            variables: envVars,
          });

          const svcId = svcRes?.data?.serviceCreate?.id;

          await deployService(chosenAccount.id, svcRes?.resolvedProjectId || chosenProjectId, {
            name: chosenServiceName || 'empty-service',
            templateType: 'custom',
            imageOrRepo: 'empty-service',
            port: chosenPort,
            envVars,
            railwayServiceId: svcId,
          });

          await syncAccountProjects(chosenAccount.id, { trailing: true });

          if (svcId) {
            setServiceDeployState(svcId, {
              status: 'success',
              phase: 'سرویس روی ریلوی با موفقیت ساخته شد',
            });
          }

          setDeployJob({
            status: 'success',
            phase: 'سرویس روی ریلوی با موفقیت ساخته شد',
            serviceId: svcId,
          });
        }
      } catch (err: any) {
        setDeployJob({
          status: 'error',
          phase: err.message || 'دیپلوی ناموفق بود',
        });
      } finally {
        registerDeployCancel(null);
      }
    })();
  };

  const cliTargetProjectId = targetProjectId || 'project-id';
  const copyCliCommand = () => {
    navigator.clipboard.writeText(`railway link -p ${cliTargetProjectId} && railway up`);
    setCopiedCli(true);
    setTimeout(() => setCopiedCli(false), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center p-0 sm:p-6 bg-black/65 backdrop-blur-[3px] modal-backdrop-anim"
      onClick={onClose}
    >
      <div
        className="glass-modal w-full sm:w-[96vw] max-w-3xl rounded-t-[28px] sm:rounded-[28px] overflow-hidden max-h-[92vh] max-h-[92dvh] sm:max-h-[88dvh] pb-[env(safe-area-inset-bottom)] sm:pb-0 modal-content-anim flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >

        {/* Pinned Modal Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 bg-white/[0.02] border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-sky-400/25 bg-sky-500/10 text-sky-400 shrink-0">
              <Zap className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-black text-slate-100">مرکز دپلوی و ساخت سرویس جدید در Railway</h2>
              <p className="text-[11px] text-slate-400">
                پشتیبانی از ۶ روش رسمی دیپلوی مستقیم API ریلوی (گیت‌هاب، کامپوز، داکر رجستری و CLI)
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:border-white/25 hover:bg-white/[0.08] transition shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Modal Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1 custom-scrollbar">
          {/* Success Screen */}
        {deploySuccess ? (
          <div className="py-12 text-center space-y-3 item-enter">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border border-emerald-400/35 bg-emerald-500/10 text-emerald-400">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <h3 className="text-base sm:text-xl font-black text-slate-100">دیپلوی سرویس با موفقیت انجام شد!</h3>
            {deployedDomain ? (
              <div className="mx-auto max-w-md space-y-1.5">
                <p className="text-xs text-slate-400">دامنه سرویس شما:</p>
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(`https://${deployedDomain}`)}
                  className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 font-mono text-xs text-emerald-300 hover:bg-emerald-500/20 transition btn-press"
                  title="کپی آدرس"
                >
                  <span dir="ltr">{deployedDomain}</span>
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <p className="text-[11px] text-slate-400">
                  برای تست: <span className="font-mono text-slate-200" dir="ltr">GET / → 200</span> و{' '}
                  <span className="font-mono text-slate-200" dir="ltr">GET /api/health</span> (اگر اپ سلامتی داشته باشد).
                  پاسخ 502 یعنی پورت دامنه با پورت واقعی اپ هم‌خوان نیست.
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                وضعیت نهایی دیپلوی مشخص نشد یا دامنه ساخته نشد. در تب نودها وضعیت سرویس را بررسی کنید.
              </p>
            )}
          </div>
        ) : (
          <form onSubmit={handleDeploySubmit} className="space-y-4">

            {/* Account Selector */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  اکانت مقصد Railway <span className="text-rose-400">*</span>
                </label>
                <select
                  value={selectedAccountId}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs cursor-pointer truncate font-mono"
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.email}) — باقی‌مانده: ${acc.creditRemaining.toFixed(2)}
                      {typeof acc.creditExpiresInDays === 'number' ? ` · ${acc.creditExpiresInDays} روز تا انقضا` : ''}
                      {acc.billingPeriodEnd ? ` · ریست: ${new Date(acc.billingPeriodEnd).toLocaleDateString('fa-IR')}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Project Selector — deploy into ANY project of the account */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  پروژه مقصد روی ریلوی
                </label>
                <select
                  value={targetProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs cursor-pointer truncate font-mono"
                  disabled={deployableProjects.length === 0}
                >
                  {deployableProjects.length === 0 ? (
                    <option value="">— پروژه‌ای موجود نیست؛ هنگام دپلوی ساخته می‌شود —</option>
                  ) : (
                    deployableProjects.map((proj) => (
                      <option key={proj.id} value={proj.id}>
                        {proj.name}
                      </option>
                    ))
                  )}
                </select>
                {deployableProjects.length === 0 && (
                  <p className="mt-1.5 rounded-xl border border-sky-400/25 bg-sky-500/[0.07] px-2.5 py-1.5 text-[11px] leading-relaxed text-sky-200">
                    این اکانت هنوز پروژه‌ای ندارد؛ هنگام دیپلوی یک پروژه
                    {serviceName.trim() ? (
                      <>
                        {' '}با نام <span className="font-mono font-bold" dir="ltr">{serviceName.trim()}</span>
                      </>
                    ) : (
                      ' به‌صورت خودکار'
                    )}{' '}
                    ساخته می‌شود و سرویس داخل آن قرار می‌گیرد.
                  </p>
                )}
              </div>
            </div>

            {/* Deployment Method Tabs */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                روش دیپلوی سرویس
              </label>
              <SlidingPill
                activeKey={activeDeployTab}
                pillClassName="rounded-xl bg-gradient-to-br from-[#d2f0a5] to-[#96c855] shadow-[inset_0_1px_0_rgba(255,255,255,0.7)]"
                className="glass-well grid grid-cols-2 sm:grid-cols-3 gap-1.5 rounded-2xl p-1.5"
              >
                {[
                  { id: 'github' as const, label: 'GitHub Repo', Icon: FolderGit2 },
                  { id: 'registry' as const, label: 'Docker Image', Icon: Container },
                  { id: 'docker-compose' as const, label: 'Docker Compose', Icon: FileCode2 },
                  { id: 'cli' as const, label: 'CLI / Source', Icon: Terminal },
                  { id: 'webhook' as const, label: 'Webhook / CI', Icon: Webhook },
                  { id: 'agent' as const, label: 'Cloud Agent Auto-Deploy', Icon: Bot },
                ].map(({ id, label, Icon }) => {
                  const isActive = activeDeployTab === id;
                  return (
                    <button
                      key={id}
                      data-pill-key={id}
                      type="button"
                      onClick={() => setActiveTabMethod(id)}
                      className={`relative flex items-center justify-center gap-1.5 rounded-xl py-2 px-2 text-[11px] transition ${
                        isActive
                          ? 'text-slate-950 font-bold'
                          : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] font-medium'
                      }`}
                    >
                      <Icon className="relative z-10 h-3.5 w-3.5 shrink-0" />
                      <span className="relative z-10 truncate">{label}</span>
                    </button>
                  );
                })}
              </SlidingPill>
            </div>

            {/* TAB CONTENT 1: GitHub Repo */}
            {activeDeployTab === 'github' && (
              <div className="glass-well space-y-3 rounded-2xl p-3.5 item-enter">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <FolderGit2 className="h-4 w-4 text-sky-400" />
                  <span>دیپلوی از ریپوزیتوری گیت‌هاب (githubRepoDeploy)</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  می‌توانید کامل‌ترین آدرس ریپو را جای‌گذاری کنید؛ آدرس‌هایی مثل
                  <span className="font-mono text-sky-300"> https://github.com/owner/repo.git</span> به‌صورت خودکار
                  به فرمت <span className="font-mono text-slate-200">owner/repo</span> تبدیل می‌شوند. ریپوهای عمومی هم پشتیبانی می‌شوند.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">
                      آدرس یا نام ریپو (GitHub Repo)
                    </label>
                    <input
                      type="text"
                      placeholder="مثال: https://github.com/Kiyarash0090/terminal.git"
                      value={githubRepo}
                      onChange={(e) => setGithubRepo(e.target.value)}
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">
                      شاخه (Branch) — خالی = شاخه پیش‌فرض ریپو
                    </label>
                    <input
                      type="text"
                      placeholder="خالی بگذارید تا شاخه پیشفرض خودکار انتخاب شود"
                      value={githubBranch}
                      onChange={(e) => {
                        setGithubBranch(e.target.value);
                        setBranchTouched(true);
                      }}
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB CONTENT 2: Docker Registry Image */}
            {activeDeployTab === 'registry' && (
              <div className="glass-well space-y-3 rounded-2xl p-3.5 item-enter">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <Container className="h-4 w-4 text-sky-400" />
                  <span>دیپلوی مستقیم ایمیج داکر (registryCredentials / source)</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">
                      نام ایمیج (Image Repository Name)
                    </label>
                    <input
                      type="text"
                      placeholder="nginx:alpine یا ghcr.io/user/app:v1"
                      value={registryImage}
                      onChange={(e) => setRegistryImage(e.target.value)}
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">
                      پورت listening کانتینر
                    </label>
                    <input
                      type="number"
                      value={registryPort}
                      onChange={(e) => setRegistryPort(Number(e.target.value))}
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs tabular-nums"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB CONTENT 3: Docker Compose Import */}
            {activeDeployTab === 'docker-compose' && (
              <div className="glass-well space-y-3 rounded-2xl p-3.5 item-enter">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <FileCode2 className="h-4 w-4 text-sky-400" />
                  <span>وارد کردن فایل Docker Compose (dockerComposeImport)</span>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    محتوای فایل docker-compose.yml
                  </label>
                  <textarea
                    rows={6}
                    value={composeYaml}
                    onChange={(e) => setComposeYaml(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 font-mono text-[11px] text-emerald-300 leading-relaxed"
                    required
                  />
                </div>
              </div>
            )}

            {/* TAB CONTENT 4: CLI / Source Upload */}
            {activeDeployTab === 'cli' && (
              <div className="glass-well space-y-3 rounded-2xl p-3.5 item-enter">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <FolderUp className="h-4 w-4 text-sky-400" />
                  <span>آپلود مستقیم سورس کد بدون ریپوی گیتهاب</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  سورس پروژه از دستگاه شما خوانده، در مرورگر به آرشیو gzip تبدیل می‌شود و مستقیم به ریلوی ارسال می‌شود؛
                  ریلوی خودش بیلد و دیپلوی را انجام می‌دهد. مسیر <span className="font-mono text-slate-200">node_modules</span> و{' '}
                  <span className="font-mono text-slate-200">.git</span> و فایل‌های داخل{' '}
                  <span className="font-mono text-slate-200">.gitignore</span> /{' '}
                  <span className="font-mono text-slate-200">.railwayignore</span> خودکار حذف می‌شوند.
                </p>

                {/* Source mode switch */}
                <SlidingPill activeKey={sourceMode} className="glass-lite grid grid-cols-2 gap-1.5 rounded-xl p-1">
                  <button
                    type="button"
                    data-pill-key="folder"
                    onClick={() => setSourceMode('folder')}
                    className={`relative flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] transition ${
                      sourceMode === 'folder'
                        ? 'text-slate-950 font-bold'
                        : 'text-slate-400 hover:text-white font-medium'
                    }`}
                  >
                    <FolderUp className="relative z-10 h-3.5 w-3.5" />
                    <span className="relative z-10">انتخاب پوشه پروژه</span>
                  </button>
                  <button
                    type="button"
                    data-pill-key="zip"
                    onClick={() => setSourceMode('zip')}
                    className={`relative flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] transition ${
                      sourceMode === 'zip'
                        ? 'text-slate-950 font-bold'
                        : 'text-slate-400 hover:text-white font-medium'
                    }`}
                  >
                    <FileArchive className="relative z-10 h-3.5 w-3.5" />
                    <span className="relative z-10">آپلود فایل zip</span>
                  </button>
                </SlidingPill>

                <input
                  ref={folderInputRef}
                  type="file"
                  className="hidden"
                  webkitdirectory=""
                  directory=""
                  multiple
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files && files.length > 0) handleSourceSelection('directory', files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={zipInputRef}
                  type="file"
                  className="hidden"
                  accept=".zip,application/zip"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleSourceSelection('zip', undefined, file);
                    e.target.value = '';
                  }}
                />

                <button
                  type="button"
                  disabled={isReadingSource}
                  onClick={() =>
                    sourceMode === 'folder' ? folderInputRef.current?.click() : zipInputRef.current?.click()
                  }
                  className="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.18] bg-white/[0.02] px-3 py-4 text-xs font-medium text-slate-300 hover:border-sky-400/50 hover:bg-white/[0.05] hover:text-white transition disabled:opacity-50"
                >
                  {isReadingSource ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                      <span>در حال خواندن فایل‌ها...</span>
                    </>
                  ) : sourceEntries ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      <span className="truncate" dir="ltr">
                        {sourceLabel || 'سورس انتخاب شد'}
                      </span>
                      <span className="text-[10px] text-slate-400">— تغییر انتخاب</span>
                    </>
                  ) : (
                    <>
                      <FolderUp className="h-4 w-4 text-sky-400" />
                      <span>{sourceMode === 'folder' ? 'انتخاب پوشه پروژه' : 'انتخاب فایل zip'}</span>
                    </>
                  )}
                </button>

                {isReadingSource && readProgress && (
                  <UploadProgressBar
                    progress={readProgress}
                    onCancel={() => readAbortRef.current?.abort()}
                  />
                )}

                {sourceEntries && (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="glass-lite rounded-xl px-2 py-1.5">
                      <div className="text-[10px] text-slate-400">تعداد فایل</div>
                      <div className="text-xs font-bold text-slate-100 tabular-nums">
                        {sourceEntries.filter((e) => !e.directory).length.toLocaleString('fa-IR')}
                      </div>
                    </div>
                    <div className="glass-lite rounded-xl px-2 py-1.5">
                      <div className="text-[10px] text-slate-400">حجم سورس</div>
                      <div className="text-xs font-bold text-slate-100 tabular-nums">{formatBytes(selectedSourceBytes)}</div>
                    </div>
                    <div className="glass-lite rounded-xl px-2 py-1.5">
                      <div className="text-[10px] text-slate-400">فشرده‌سازی</div>
                      <div className="text-xs font-bold text-emerald-400">gzip</div>
                    </div>
                  </div>
                )}

                {sourceEntries &&
                  (selectedSourceBytes > LARGE_SOURCE_WARN_BYTES ||
                    sourceEntries.filter((e) => !e.directory).length > MANY_FILES_WARN_COUNT) && (
                    <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 border border-amber-400/30 p-2.5 text-[11px] text-amber-300">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">
                        سورس بزرگی انتخاب شده ({formatBytes(selectedSourceBytes)} ·{' '}
                        {sourceEntries.filter((e) => !e.directory).length.toLocaleString('fa-IR')} فایل).
                        آپلود آن بسته به سرعت اینترنت ممکن است چند دقیقه طول بکشد؛ سقف مجاز سورس{' '}
                        {formatBytes(MAX_SOURCE_BYTES)} است. پوشه‌های dist/build/node_modules خودکار حذف می‌شوند.
                      </span>
                    </div>
                  )}

                {detectedEnv.fileName && (
                  <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-300">
                        <FileCode2 className="h-3.5 w-3.5" />
                        <span>
                          {Object.keys(detectedEnv.vars).length.toLocaleString('fa-IR')} متغیر از{' '}
                          <span className="font-mono" dir="ltr">
                            {detectedEnv.fileName}
                          </span>{' '}
                          خوانده شد
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !envFromFileEnabled;
                          setEnvFromFileEnabled(next);
                          if (next) {
                            mergeDetectedEnv(detectedEnv.vars);
                          } else {
                            const keys = new Set(Object.keys(detectedEnv.vars));
                            setEnvVarsText((prev) =>
                              prev
                                .split('\n')
                                .filter((line) => {
                                  const idx = line.indexOf('=');
                                  return idx <= 0 || !keys.has(line.slice(0, idx).trim());
                                })
                                .join('\n')
                            );
                          }
                        }}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold border transition ${
                          envFromFileEnabled
                            ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                            : 'border-white/[0.12] bg-white/[0.04] text-slate-400'
                        }`}
                      >
                        {envFromFileEnabled ? 'اعمال می‌شود' : 'اعمال نشود'}
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(detectedEnv.vars).slice(0, 12).map(([key, value]) => (
                        <span
                          key={key}
                          title={`${key}=${value}`}
                          className="rounded-md bg-black/50 border border-white/[0.08] px-1.5 py-0.5 font-mono text-[9px] text-emerald-300"
                          dir="ltr"
                        >
                          {key}
                        </span>
                      ))}
                      {Object.keys(detectedEnv.vars).length > 12 && (
                        <span className="text-[9px] text-slate-400">
                          +{(Object.keys(detectedEnv.vars).length - 12).toLocaleString('fa-IR')} دیگر
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {sensitiveFiles.length > 0 && (
                  <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 border border-amber-400/30 p-2.5 text-[11px] text-amber-300">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">
                      این فایل‌ها محتوای حساس دارند و داخل آرشیو رفتند:{' '}
                      <span className="font-mono" dir="ltr">
                        {sensitiveFiles.slice(0, 5).join(', ')}
                        {sensitiveFiles.length > 5 ? ` +${sensitiveFiles.length - 5}` : ''}
                      </span>
                    </span>
                  </div>
                )}

                {sourceError && (
                  <div className="flex items-start gap-2 rounded-xl bg-rose-500/10 border border-rose-400/30 p-2.5 text-[11px] text-rose-300">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span className="whitespace-pre-wrap break-words leading-relaxed">{sourceError}</span>
                  </div>
                )}

                {/* Dockerfile Configuration Display */}
                {dockerfileConfig && (
                  <div className="rounded-xl border border-sky-400/25 bg-sky-500/[0.06] p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-[11px] font-bold text-slate-100">
                        <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
                        <span>تنظیمات از Dockerfile استخراج شد</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (dockerfileConfig.startCommand) setStartCommand(dockerfileConfig.startCommand);
                          if (dockerfileConfig.rootDirectory) setRootDirectory(dockerfileConfig.rootDirectory);
                          if (dockerfileConfig.healthcheckPath) setHealthcheckPath(dockerfileConfig.healthcheckPath);
                          setDockerfileApplied(true);
                        }}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold border transition ${
                          dockerfileApplied
                            ? 'border-transparent bg-gradient-to-br from-[#d2f0a5] to-[#96c855] text-[#16210a]'
                            : 'border-white/[0.15] bg-white/[0.06] text-slate-200'
                        }`}
                      >
                        {dockerfileApplied ? 'اعمال شده' : 'اعمال کن'}
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[10px]">
                      {dockerfileConfig.startCommand && (
                        <div className="rounded-md bg-black/50 border border-white/[0.08] p-1.5">
                          <div className="text-slate-400">دستور اجرا (Start Command)</div>
                          <div className="font-mono text-slate-100 truncate" dir="ltr" title={dockerfileConfig.startCommand}>
                            {dockerfileConfig.startCommand}
                          </div>
                        </div>
                      )}
                      {dockerfileConfig.rootDirectory && (
                        <div className="rounded-md bg-black/50 border border-white/[0.08] p-1.5">
                          <div className="text-slate-400">Root Directory</div>
                          <div className="font-mono text-slate-100 truncate" dir="ltr" title={dockerfileConfig.rootDirectory}>
                            {dockerfileConfig.rootDirectory}
                          </div>
                        </div>
                      )}
                      {dockerfileConfig.healthcheckPath && (
                        <div className="rounded-md bg-black/50 border border-white/[0.08] p-1.5">
                          <div className="text-slate-400">Healthcheck Path</div>
                          <div className="font-mono text-slate-100 truncate" dir="ltr" title={dockerfileConfig.healthcheckPath}>
                            {dockerfileConfig.healthcheckPath}
                          </div>
                        </div>
                      )}
                      {dockerfileConfig.buildCommand && (
                        <div className="rounded-md bg-black/50 border border-white/[0.08] p-1.5">
                          <div className="text-slate-400">دستور بیلد (Build Command)</div>
                          <div className="font-mono text-slate-100 truncate" dir="ltr" title={dockerfileConfig.buildCommand}>
                            {dockerfileConfig.buildCommand}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <details className="glass-lite rounded-xl px-2.5 py-2">
                  <summary className="cursor-pointer text-[10px] text-slate-400 hover:text-white">
                    یا با CLI خودتان آپلود کنید (railway up)
                  </summary>
                  <div className="mt-2 flex items-center justify-between rounded-lg bg-black/60 p-2 border border-white/[0.08] font-mono text-[11px] text-slate-100">
                    <code className="truncate">railway link -p {cliTargetProjectId} && railway up</code>
                    <button
                      type="button"
                      onClick={copyCliCommand}
                      className="flex items-center gap-1 rounded-md border border-white/[0.15] bg-white/[0.08] px-2 py-1 text-[10px] text-slate-100 hover:bg-white/[0.16] shrink-0"
                    >
                      {copiedCli ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedCli ? 'کپی شد' : 'کپی'}</span>
                    </button>
                  </div>
                </details>
              </div>
            )}

            {/* TAB CONTENT 5: Webhook / CI Trigger */}
            {activeDeployTab === 'webhook' && (
              <div className="glass-well space-y-3 rounded-2xl p-3.5 item-enter">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <Webhook className="h-4 w-4 text-sky-400" />
                  <span>اتصال CI/CD خارجی (ساخت سرویس واقعی + تریگر)</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  با ثبت این فرم یک سرویس واقعی روی پروژه انتخاب‌شده ساخته می‌شود؛ سپس می‌توانید در داشبورد ریلوی برای آن
                  سرویس یک Webhook Trigger (deploymentTriggerCreate) متصل کنید تا با ارسال request از GitLab CI، Jenkins یا
                  GitHub Actions دپلوی خودکار تریگر شود.
                </p>
              </div>
            )}

            {/* TAB CONTENT 6: Cloud Agent */}
            {activeDeployTab === 'agent' && (
              <div className="glass-well space-y-3 rounded-2xl p-3.5 item-enter">
                <div className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                  <Bot className="h-4 w-4 text-sky-400" />
                  <span>عامل هوشمند ابری (ساخت سرویس واقعی برای استقرار خودکار)</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  با ثبت این فرم یک سرویس واقعی روی پروژه انتخاب‌شده ساخته می‌شود تا عامل ابری ریلوی بتواند ساختار سورس کد
                  را آنالیز کرده، dependencies را تشخیص دهد و کانتینر اپتیمایز شده را روی همین سرویس دپلوی کند.
                </p>
              </div>
            )}

            {/* Common Config: Name & Env Vars */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  نام سرویس در ریلوی
                </label>
                <input
                  type="text"
                  value={serviceName}
                  onChange={(e) => setServiceName(e.target.value)}
                  placeholder="my-app-node"
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs placeholder:text-slate-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  پورت برنامه (Port)
                </label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs tabular-nums"
                  required
                />
              </div>
            </div>

            {/* Environment Variables Editor */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                متغیرهای محیطی (Environment Variables - KEY=VALUE)
              </label>
              <textarea
                rows={3}
                value={envVarsText}
                onChange={(e) => setEnvVarsText(e.target.value)}
                placeholder="PORT=3000&#10;NODE_ENV=production"
                className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs text-emerald-300 leading-relaxed"
              />
            </div>

            {/* Build & Run Configuration (applied after source upload / service creation) */}
            <details className="glass-well rounded-xl p-3">
              <summary className="flex items-center gap-2 cursor-pointer text-sm font-semibold text-slate-100 hover:text-white">
                <FileCode2 className="h-4 w-4 text-sky-400" />
                <span>تنظیمات بیلد و اجرا (Build & Run Config)</span>
                <span className="ml-auto text-[10px] text-slate-400">اختیاری — برای سرویس‌های source-upload / CLI</span>
              </summary>
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1 text-xs">Builder</label>
                    <select
                      value={builder}
                      onChange={(e) => setBuilder(e.target.value)}
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                    >
                      <option value="NIXPACKS">NIXPACKS (پیش‌فرض)</option>
                      <option value="DOCKERFILE">DOCKERFILE</option>
                      <option value="HEROKU">HEROKU BUILDPACKS</option>
                      <option value="PAKETO">PAKETO</option>
                      <option value="RAILPACK">RAILPACK</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1 text-xs">دستور بیلد (Build Command)</label>
                    <input
                      type="text"
                      value={buildCommand}
                      onChange={(e) => setBuildCommand(e.target.value)}
                      placeholder="npm run build"
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1 text-xs">دستور اجرا (Start Command)</label>
                    <input
                      type="text"
                      value={startCommand}
                      onChange={(e) => setStartCommand(e.target.value)}
                      placeholder="npm start"
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-medium mb-1 text-xs">Root Directory (Monorepo)</label>
                    <input
                      type="text"
                      value={rootDirectory}
                      onChange={(e) => setRootDirectory(e.target.value)}
                      placeholder="apps/web"
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1 text-xs">مسیر Healthcheck</label>
                    <input
                      type="text"
                      value={healthcheckPath}
                      onChange={(e) => setHealthcheckPath(e.target.value)}
                      placeholder="/health"
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>
            </details>

            {deployPhase && isDeploying && (
              <div className="flex items-center gap-2 rounded-xl bg-sky-500/10 border border-sky-400/30 p-3 text-xs text-sky-200">
                <RotateCw className="h-4 w-4 shrink-0 animate-spin text-sky-400" />
                <span>{deployPhase}</span>
              </div>
            )}

            {errorMsg && (
              <div className="flex items-start gap-2 rounded-xl bg-rose-500/10 border border-rose-400/30 p-3 text-xs text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">{errorMsg}</span>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-2 text-xs font-medium text-slate-300 hover:border-white/25 hover:text-white transition"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={isDeploying || isReadingSource || (activeDeployTab === 'cli' && !sourceEntries)}
                className="flex items-center gap-1.5 rounded-xl btn-primary-olive px-5 py-2 text-xs font-bold disabled:opacity-50 btn-press"
              >
                {isDeploying ? (
                  <>
                    <RotateCw className="h-4 w-4 animate-spin" />
                    {deployPhase || 'در حال ارسال به API ریلوی...'}
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4" />
                    راه‌اندازی و دیپلوی سرویس
                  </>
                )}
              </button>
            </div>

          </form>
        )}

        </div>
      </div>
    </div>
  );
};

/**
 * Memoized shell. The modal stays mounted after first open so its form
 * draft survives close/reopen; while closed it subscribes only to the data
 * slice (not logs/UI ticks) and its render is just hooks + `return null`.
 */
export const DeployModal = React.memo(DeployModalInner);
