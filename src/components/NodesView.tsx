import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Server,
  Plus,
  RotateCw,
  Play,
  Square,
  Terminal,
  Trash2,
  ExternalLink,
  Search,
  Globe,
  Sliders,
  FolderGit2,
  X,
  CheckCircle2,
  AlertTriangle,
  HardDrive,
  Wrench,
  Shield,
  Layers,
  Copy,
  Check,
  Zap,
  Rocket,
  DownloadCloud,
  ChevronDown,
  ScrollText,
  KeyRound,
  UploadCloud,
} from 'lucide-react';
import {
  useHubData,
  useHubUI,
  useBackHandler,
  type DeployJobState,
  type ServiceDeployState,
  type DeployPhaseStep,
  deployPhaseFor,
} from '../context/HubContext';
import { SlidingPill } from './SlidingPill';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { RailwayService, RailwayProject, RailwayServiceDomain, domainLabel } from '../types';
import { buildSourceTarball, formatBytes, stripCommonRoot } from '../utils/sourceBundle';
import {
  collectIgnorePatterns,
  extractEnvFromEntries,
  isRailwayManagedVariable,
  readSourceSelection,
  LARGE_SOURCE_WARN_BYTES,
  MANY_FILES_WARN_COUNT,
  MAX_SOURCE_BYTES,
  SourceEntry,
} from '../utils/sourceFiles';
import { SpeedMeter, UploadProgressBar, type SourceProgress } from './UploadProgress';
import {
  createRailwayProject,
  upsertRailwayVariable,
  deleteRailwayVariable,
  createRailwaySubdomain,
  createRailwayCustomDomain,
  getRailwayServiceDomains,
  deleteRailwayDomain,
  updateRailwayServiceInstance,
  fetchRailwayServiceInstanceConfig,
  RailwayInstanceConfig,
  createRailwayVolume,
  createRailwayEnvironment,
  uploadRailwaySource,
  getRailwayServiceVariables,
  peekCachedServiceVariables,
  setCachedServiceVariables,
  invalidateServiceVariables,
  getRailwayDeploymentLogs,
  getRailwayBuildLogs,
  deleteRailwayVolume,
  getRailwayVolumeInstances,
} from '../services/railwayApi';
import { extractApiError } from '../utils/githubRepo';
import { mapWithLimitSettled } from '../utils/concurrency';
import { ServiceIcon } from './ServiceIcon';
import { serviceDotTone, StatusDot } from './glass';

/** "۲ دقیقه پیش" for a Railway statusUpdatedAt timestamp. */
function railTimeAgo(iso?: string): string {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'همین حالا';
  if (mins < 60) return `${mins} دقیقه پیش`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} ساعت پیش`;
  return `${Math.floor(hours / 24)} روز پیش`;
}

/** Persian label for each Railway build stage, shown on the service card. */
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

/** Build stages in order — drives the progress bar under the status. */
const LIVE_STAGE_ORDER = ['QUEUED', 'WAITING', 'INITIALIZING', 'BUILDING', 'DEPLOYING'];

/** The four-step list Railway's own deployment panel shows. */
const DEPLOY_STEPS: { key: DeployPhaseStep; label: string }[] = [
  { key: 'init', label: 'Initialization' },
  { key: 'build', label: 'Build > Building the image...' },
  { key: 'deploy', label: 'Deploy' },
  { key: 'post', label: 'Post-deploy' },
];

const STEP_ORDER: DeployPhaseStep[] = ['init', 'build', 'deploy', 'post'];

/** `m:ss`, the duration format Railway uses on this panel. */
function stepClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `(${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')})`;
}

/** Tailwind text color for a raw Railway deployment status word. */
function railStatusColor(srv: RailwayService): string {
  if (srv.deploymentStopped) return 'text-slate-500';
  switch (srv.deploymentStatus) {
    case 'SUCCESS':
      return 'text-emerald-400';
    case 'BUILDING':
    case 'DEPLOYING':
    case 'INITIALIZING':
    case 'QUEUED':
    case 'WAITING':
    case 'NEEDS_APPROVAL':
      return 'text-sky-400';
    case 'CRASHED':
    case 'FAILED':
      return 'text-rose-400';
    case 'SLEEPING':
      return 'text-slate-400';
    default:
      return 'text-slate-500';
  }
}

interface NodesViewProps {
  onOpenDeploy: () => void;
  /** Embedded inside the account detail page: hide the standalone title. */
  embedded?: boolean;
}

/** Status label for one volume, from `environment.volumeInstances`.
 *  `source: 'record'` means only `project.volumes` knew about it — no state. */
function volumeStatusBadge(vol: any): { label: string; cls: string } {
  if (vol?.source !== 'instance') {
    return { label: 'وضعیت نامشخص', cls: 'border-white/[0.14] bg-white/[0.05] text-slate-300' };
  }
  // Railway purges 48h after `deletedAt` is set — surface it before health.
  if (vol.isPendingDeletion) {
    return { label: 'در صف حذف', cls: 'border-amber-400/35 bg-amber-500/10 text-amber-300' };
  }
  if (vol.state && vol.state !== 'READY') {
    return { label: vol.state, cls: 'border-rose-400/35 bg-rose-500/10 text-rose-300' };
  }
  return vol.serviceId
    ? { label: 'متصل', cls: 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300' }
    : { label: 'جدا شده', cls: 'border-sky-400/30 bg-sky-500/10 text-sky-300' };
}

/** Tailwind color for a Railway `deploymentLogs.severity` value. */
function deployLogSeverityClass(severity?: string | null): string {
  const s = (severity || '').toUpperCase();
  if (s === 'ERROR' || s === 'CRITICAL' || s === 'FATAL') return 'text-rose-400';
  if (s === 'WARN' || s === 'WARNING') return 'text-amber-300';
  if (s === 'DEBUG') return 'text-slate-500';
  return 'text-slate-200';
}

/** Railway sends log timestamps as ISO strings or epoch numbers — render both. */
function deployLogTime(ts: any): string {
  if (ts === null || ts === undefined || ts === '') return '';
  const d = new Date(typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString('fa-IR');
}


/** 1s elapsed clock for a running deploy — a leaf so the tick re-renders
 *  only this span, not the whole NodesView (it used to). */
const ElapsedClock: React.FC<{ startedAt: number }> = ({ startedAt }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <span className="shrink-0 font-mono text-[10px] tabular-nums text-sky-300" dir="ltr">
      {`${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`}
    </span>
  );
};

/** Per-stage duration; ticks only for the currently-running stage. */
const StepDuration: React.FC<{
  liveStart?: number;
  text: string;
  className?: string;
}> = ({ liveStart, text, className }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!liveStart) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [liveStart]);
  return (
    <span className={className} dir="ltr">
      {liveStart ? stepClock(now - liveStart) : text}
    </span>
  );
};

interface ServiceCardHandlers {
  onEnv: (srv: RailwayService) => void;
  onDomain: (srv: RailwayService) => void;
  onBuildConfig: (srv: RailwayService) => void;
  onVolume: (srv: RailwayService) => void;
  onLogs: (srv: RailwayService) => void;
  onRestart: (srv: RailwayService) => void;
  onRedeploy: (srv: RailwayService) => void;
  onUpdateSource: (srv: RailwayService, isManualSource: boolean) => void;
  onStop: (srv: RailwayService) => void;
  onStart: (srv: RailwayService) => void;
  onDeleteClick: (srv: RailwayService) => void;
  onLoadBuildLogs: (srv: RailwayService) => void;
}

interface ServiceCardProps {
  srv: RailwayService;
  idx: number;
  accountName?: string;
  accountColor?: string;
  deployState: ServiceDeployState | DeployJobState | null;
  confirmDelete: boolean;
  buildLogEntry?: { loading?: boolean; text?: string; error?: string; deploymentId?: string };
  handlers: ServiceCardHandlers;
}

/** Memoized service card: unchanged services (identity preserved by the
 *  per-account sync) skip re-rendering when a sibling account updates. */
const ServiceCard = React.memo<ServiceCardProps>(
  ({ srv, idx, accountName, accountColor, deployState, confirmDelete, buildLogEntry, handlers }) => {
    const isHealthy = srv.status === 'healthy';
    const isManualSource = srv.sourceKind
      ? srv.sourceKind === 'upload'
      : (srv.imageOrRepo || '').startsWith('source-upload') ||
        srv.imageOrRepo === 'railway-hosted';
    const isStopped = srv.status === 'stopped';
    const isCrashed = srv.status === 'crashed';
    const isDeploying = srv.status === 'deploying';
    const isSleeping = srv.status === 'sleeping';

    // One icon action button, reused by every cluster spread over the card
    // (power by the status, config in the title corner, domains by the
    // domain line, logs/deploy by the Railway status line, delete alone
    // in the bottom corner). Same dialogs/flows as the old ⋯ menu.
    const actBtn = ({
      label,
      Icon,
      onClick,
      primary,
      danger,
      armed,
      small,
    }: {
      label: string;
      Icon: React.ComponentType<{ className?: string }>;
      onClick: () => void;
      primary?: boolean;
      danger?: boolean;
      armed?: boolean;
      small?: boolean;
    }) => (
      <button
        type="button"
        title={label}
        aria-label={label}
        onClick={onClick}
        className={`flex ${small ? 'h-7 w-7' : 'h-8 w-8'} shrink-0 items-center justify-center rounded-full transition btn-press ${
          armed
            ? 'bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/60'
            : danger
              ? 'text-slate-400/80 hover:bg-rose-500/15 hover:text-rose-300'
              : primary
                ? 'btn-glass-primary'
                : 'text-slate-300/80 hover:bg-white/10 hover:text-white'
        }`}
      >
        <Icon className={small ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      </button>
    );

    return (
      <div
        style={{ animationDelay: `${Math.min(idx, 8) * 35}ms` }}
        className="relative mb-7 flex max-w-full flex-col glass-lite-hover item-enter"
      >
        <div className="glass-lite rounded-[20px] p-4 flex flex-1 flex-col justify-between max-w-full overflow-hidden">
          <div>
            {/* Top Bar Account & Status */}
            <div className="flex items-center justify-between gap-1 mb-2.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <div
                  className="h-2 w-2 rounded-full shrink-0 ring-1 ring-white/25"
                  style={{ backgroundColor: accountColor || '#8fb347' }}
                />
                <span className="text-[10px] text-slate-400 truncate max-w-[110px]">
                  {accountName || 'حذف شده'}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
              {isHealthy && (
                <span className="text-[10px] font-semibold text-emerald-400 shrink-0">
                  آنلاین
                </span>
              )}
              {isDeploying && (
                <span className="text-[10px] font-semibold text-sky-400 flex items-center gap-1 shrink-0">
                  <RotateCw className="h-2.5 w-2.5 animate-spin" />
                  در حال بیلد
                </span>
              )}
              {isStopped && (
                <span className="text-[10px] font-medium text-slate-500 shrink-0">
                  متوقف
                </span>
              )}
              {isCrashed && (
                <span className="text-[10px] font-bold text-rose-400 flex items-center gap-1 shrink-0">
                  <AlertTriangle className="h-2.5 w-2.5" />
                  خطای اجرا
                </span>
              )}
              {isSleeping && (
                <span className="text-[10px] font-semibold text-slate-400 shrink-0">
                  خواب
                </span>
              )}
              {/* Power controls sit with the status they change. */}
              {actBtn({
                label: 'ری‌استارت',
                Icon: RotateCw,
                primary: isHealthy || isCrashed || isDeploying,
                onClick: () => handlers.onRestart(srv),
              })}
              {isHealthy
                ? actBtn({ label: 'توقف سرویس', Icon: Square, onClick: () => handlers.onStop(srv) })
                : actBtn({
                    label: isSleeping ? 'بیدار کردن سرویس' : 'روشن کردن سرویس',
                    Icon: Play,
                    primary: isSleeping || isStopped,
                    onClick: () => handlers.onStart(srv),
                  })}
              </div>
            </div>

            {/* Real Railway deployment status */}
            <div className="flex items-center gap-1.5 mb-2.5 -mt-1 text-[9px] font-mono text-slate-500">
              <span>railway:</span>
              <span className={`font-bold ${railStatusColor(srv)}`}>
                {srv.deploymentStopped ? 'STOPPED' : srv.deploymentStatus || '—'}
              </span>
              {srv.deploymentStatusAt && <span>· {railTimeAgo(srv.deploymentStatusAt)}</span>}
            </div>

            {/* Live deploy state */}
            {(() => {
              const cardState = deployState;
              const railStatus = (srv.deploymentStatus || '').toUpperCase();
              const failedOnRailway = railStatus === 'FAILED' || railStatus === 'CRASHED';
              const buildingOnRailway = deployPhaseFor(railStatus) !== null && railStatus !== 'SUCCESS';
              const synthesized = !cardState && (failedOnRailway || buildingOnRailway);

              if (!cardState && !synthesized) return null;

              const effective = cardState ?? {
                status: (buildingOnRailway ? 'running' : 'error') as 'running' | 'error',
                phase: buildingOnRailway
                  ? RAILWAY_STAGE_LABELS[railStatus] || railStatus
                  : `دیپلوی روی ریلوی شکست خورد (${railStatus})`,
                railwayStatus: railStatus,
                startedAt: srv.deploymentStatusAt ? new Date(srv.deploymentStatusAt).getTime() : undefined,
              };

              const isRunning = effective.status === 'running';
              const isSuccess = effective.status === 'success';
              const liveStatus = (effective as ServiceDeployState).railwayStatus;
              const startedAt = (effective as ServiceDeployState).startedAt;

        

              const stage = liveStatus
                ? RAILWAY_STAGE_LABELS[liveStatus] || liveStatus
                : effective.phase;

              return (
                <div
                  className={`mb-2.5 rounded-xl border px-2.5 py-2 ${
                    isRunning
                      ? 'bg-sky-500/10 border-sky-400/30'
                      : isSuccess
                        ? 'bg-emerald-500/10 border-emerald-400/30'
                        : 'bg-rose-500/10 border-rose-400/30'
                  }`}
                >
                  <div className="flex items-center gap-2 text-[11px] font-medium">
                    {isRunning ? (
                      <RotateCw className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                    ) : isSuccess ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    )}
                    <span
                      className={`truncate flex-1 font-mono ${
                        isRunning ? 'text-sky-200' : isSuccess ? 'text-emerald-200' : 'text-rose-200'
                      }`}
                      title={effective.phase}
                    >
                      {stage}
                    </span>
                    {isRunning && startedAt && <ElapsedClock startedAt={startedAt} />}
                    {(effective as ServiceDeployState).domain && (
                      <a
                        href={`https://${(effective as ServiceDeployState).domain}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-[9px] bg-slate-100 text-slate-950 px-2 py-0.5 rounded-lg font-bold shrink-0 hover:bg-white transition"
                      >
                        دامنه
                      </a>
                    )}
                  </div>
                  {/* Four-stage list, mirroring Railway's deployment panel. */}
                  {(() => {
                    const currentPhase = deployPhaseFor(liveStatus);
                    const stamps = (effective as ServiceDeployState).stageTimestamps || {};
                    const finishedAt = (effective as ServiceDeployState).finishedAt;
                    const isFailed = !isRunning && !isSuccess;
                    const attempt = (effective as ServiceDeployState).attempt;

                    // FAILED/CRASHED name no stage. The furthest stage the
                    // build is known to have reached comes from the stamps
                    // collected while it ran, so the list still shows where
                    // it stopped instead of "Not started" everywhere.
                    // The synced deployment time is the honest anchor when this session never
      // saw the build: Railway reports when the deployment last changed state,
      // which is the stage that just finished.
                    const syncedAt = srv.deploymentStatusAt
                      ? new Date(srv.deploymentStatusAt).getTime()
                      : undefined;

                    // A build that failed on Railway must have got past
                    // initialization and into the build itself. Without
                    // this, a failure witnessed only by sync shows every
                    // stage as "Not started".
                    const fallbackStamps: Partial<Record<DeployPhaseStep, number>> =
                      isFailed && syncedAt && !stamps.init
                        ? { init: syncedAt, build: syncedAt }
                        : {};

                    const effectiveStamps = Object.keys(stamps).length > 0 ? stamps : fallbackStamps;

                    const furthestStamp = STEP_ORDER.reduce(
                      (max, key, i) => (effectiveStamps[key] ? i : max),
                      -1
                    );
                    const currentIdx = currentPhase
                      ? STEP_ORDER.indexOf(currentPhase)
                      : isFailed
                        ? furthestStamp
                        : -1;

                    // Timestamps come from local observation, which only
                    // starts when this session noticed the build. If the
                    // first stamp is missing there is nothing honest to
                    // show, so durations are omitted rather than guessed.
                    const canShowTimes = !!stamps.init;

                    return (
                      <div className="mt-2 space-y-1">
                        {attempt && attempt > 1 && (
                          <div className="text-[10px] font-mono text-white/55" dir="ltr">
                            Attempt #{attempt}
                          </div>
                        )}
                        {DEPLOY_STEPS.map((step, i) => {
                          const reached = currentIdx >= 0 && i <= currentIdx;
                          const isCurrent = i === currentIdx && isRunning;
                          const startedAtStep = effectiveStamps[step.key];
                          const nextStepStart = STEP_ORDER[i + 1]
                            ? effectiveStamps[STEP_ORDER[i + 1]]
                            : undefined;
                          const stepEnd = nextStepStart ?? (isCurrent ? undefined : finishedAt);
                          const duration =
                                          canShowTimes && startedAtStep && stepEnd
                                            ? stepClock(stepEnd - startedAtStep)
                                            : '';
                                        // The current step's clock ticks in a leaf so the
                                        // 1s timer never re-renders the whole view.
                                        const liveStepStart =
                                          isCurrent && canShowTimes && startedAtStep && !nextStepStart
                                            ? startedAtStep
                                            : undefined;

                          // Railway itself reports no per-stage time; when
                          // this session did not witness the stage, say so
                          // rather than inventing a duration.
                          const unknownTime = reached && !duration && !liveStepStart;

                          // A failed build stops at the stage it died in;
                          // the rest never ran.
                          const failedHere = isFailed && i === currentIdx;
                          const notStarted = currentIdx < 0 ? i > 0 : i > currentIdx;

                          return (
                            <div
                              key={step.key}
                              className={`flex items-center gap-2 text-[10px] font-mono ${
                                reached
                                  ? failedHere
                                    ? 'text-rose-300'
                                    : 'text-white/90'
                                  : 'text-white/45'
                              }`}
                            >
                              <span className="w-3 shrink-0 flex items-center justify-center">
                                {isCurrent ? (
                                  <RotateCw className="h-2.5 w-2.5 animate-spin text-white" />
                                ) : reached && !failedHere ? (
                                  <Check className="h-2.5 w-2.5 text-emerald-400" />
                                ) : failedHere ? (
                                  <AlertTriangle className="h-2.5 w-2.5 text-rose-400" />
                                ) : (
                                  <span className="h-2 w-2 rounded-full border border-white/30" />
                                )}
                              </span>
                              <span className="truncate flex-1" dir="ltr">
                                {step.label}
                              </span>
                              <StepDuration
                                          liveStart={liveStepStart}
                                          text={
                                            duration ||
                                            (unknownTime
                                              ? '—'
                                              : notStarted || (!reached && !isCurrent)
                                                ? 'Not started'
                                                : '')
                                          }
                                          className={`shrink-0 tabular-nums ${reached ? 'opacity-70' : 'opacity-40'}`}
                                        />
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {/* The build's own log, kept on the card after the run
                      fails — the banner would be gone by now. A failure
                      this session did not start has no stored log, so it
                      is fetched the first time the details are opened. */}
                  {(() => {
                    // Logs belong to one deployment: a stored/fetched log
                    // from a previous deployment must never mask the new
                    // deployment's own error.
                    const stored =
                      !(effective as ServiceDeployState).deploymentId ||
                      !srv.latestDeploymentId ||
                      (effective as ServiceDeployState).deploymentId === srv.latestDeploymentId
                        ? (effective as ServiceDeployState).buildLogs
                        : undefined;
                    const fetched =
                      buildLogEntry?.deploymentId === srv.latestDeploymentId
                        ? buildLogEntry
                        : undefined;
                    const logs = stored || fetched?.text;
                    if (!isRunning && !logs) {
                      return (
                        <div className="mt-2">
                          <button
                            type="button"
                            onClick={() => handlers.onLoadBuildLogs(srv)}
                            disabled={fetched?.loading}
                            className="flex items-center gap-1 text-[10px] font-semibold text-rose-300/80 hover:text-rose-200 disabled:opacity-60"
                          >
                            {fetched?.loading ? (
                              <RotateCw className="h-3 w-3 animate-spin" />
                            ) : (
                              <DownloadCloud className="h-3 w-3" />
                            )}
                            <span>
                              {fetched?.loading ? 'در حال دریافت لاگ...' : 'نمایش لاگ بیلد (دلیل شکست)'}
                            </span>
                          </button>
                          {fetched?.error && !fetched.loading && (
                            <p className="mt-1 text-[10px] leading-relaxed text-white/65">{fetched.error}</p>
                          )}
                        </div>
                      );
                    }
                    if (!logs) return null;
                    return (
                      <details className="mt-2 group" open={!stored && !!fetched?.text}>
                        <summary className="cursor-pointer list-none text-[10px] font-semibold text-rose-300/80 hover:text-rose-200 flex items-center gap-1">
                          <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                          <span>لاگ بیلد (دلیل شکست)</span>
                        </summary>
                        <pre
                          dir="ltr"
                          className="mt-1.5 max-h-56 overflow-auto rounded-lg bg-black/60 border border-rose-400/25 p-2 text-[10px] leading-relaxed text-white/85 font-mono whitespace-pre-wrap break-words"
                        >
                          {logs}
                        </pre>
                      </details>
                    );
                  })()}
                </div>
              );
            })()}

            {/* Title & Domain */}
            <div className="flex items-start gap-2.5 mb-3">
              <div className="text-2xl p-2 rounded-xl bg-white/[0.04] border border-white/[0.1] shrink-0">
                <ServiceIcon icon={srv.icon} alt={srv.name} imgClassName="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-extrabold text-slate-100 text-sm truncate">{srv.name}</h3>
                <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                  {srv.imageOrRepo}
                </div>
                <div className="mt-0.5 flex items-center gap-1 min-w-0">
                  {srv.domains && srv.domains.length > 0 ? (
                    <a
                      href={`https://${domainLabel(srv.domains[0])}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-w-0 items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300 truncate"
                    >
                      <Globe className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{domainLabel(srv.domains[0])}</span>
                      {srv.domains.length > 1 && (
                        <span className="text-slate-500 shrink-0">+{srv.domains.length - 1}</span>
                      )}
                      <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                    </a>
                  ) : (
                    <span className="text-[10px] text-slate-500">بدون دامنه</span>
                  )}
                  {actBtn({ label: 'دامنه‌ها', Icon: Globe, small: true, onClick: () => handlers.onDomain(srv) })}
                </div>
              </div>
            </div>

            {/* Live Metrics Gauge Bars */}
            <div className="space-y-2.5 my-3 pt-3 border-t border-white/[0.08] text-[11px]">
              <div>
                <div className="flex justify-between text-slate-400 mb-1 text-[10px]">
                  <span>مصرف CPU</span>
                  <span className="font-mono tabular-nums text-sky-300 font-bold">{srv.cpuUsage.toFixed(srv.cpuUsage < 10 ? 2 : 1)}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-sky-400 transition-all duration-300"
                    style={{ width: `${Math.min(100, srv.cpuUsage)}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-slate-400 mb-1 text-[10px]">
                  <span>رم (RAM)</span>
                  <span className="font-mono tabular-nums text-slate-200 font-bold">{srv.memoryUsage}MB / {srv.memoryLimit}MB</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-slate-300 transition-all duration-300"
                    style={{ width: `${Math.min(100, (srv.memoryUsage / srv.memoryLimit) * 100)}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Status line; delete sits alone in the far corner, away
              from the frequent actions spread over the card. */}
          <div className="pt-3 border-t border-white/[0.08]">
            <div className="flex items-center gap-2">
              <StatusDot tone={serviceDotTone(srv)} />
              <span className="min-w-0 flex-1 truncate text-[11px] text-slate-300/70">
                {isHealthy
                  ? 'آنلاین'
                  : isDeploying
                    ? 'در حال بیلد'
                    : isCrashed
                      ? 'خطای اجرا'
                      : isSleeping
                        ? 'خوابیده'
                        : 'متوقف'}
                {accountName ? ` · ${accountName}` : ''}
              </span>
              {confirmDelete && (
                <span className="shrink-0 text-[11px] font-bold text-rose-300">
                  تأیید حذف قطعی از ریلوی؟
                </span>
              )}
              {actBtn({
                label: confirmDelete ? 'تأیید حذف قطعی از ریلوی؟' : 'حذف سرویس',
                Icon: Trash2,
                danger: true,
                armed: confirmDelete,
                onClick: () => handlers.onDeleteClick(srv),
              })}
            </div>
          </div>
        </div>

        {/* Attached docks hanging from the card's bottom edge, outside
            its frame: deploy actions bottom-left, config bottom-right.
            The wrapper's bottom margin reserves room so the docks never
            overlap the next card. */}
        <div
          dir="ltr"
          role="group"
          aria-label="لاگ و دیپلوی سرویس"
          className="service-dock absolute -bottom-6 left-3 z-10 flex items-center gap-0.5 rounded-full px-1.5 py-1"
        >
          {actBtn({ label: 'دیپلوی مجدد', Icon: Rocket, onClick: () => handlers.onRedeploy(srv) })}
          {actBtn({
            label: isManualSource ? 'آپدیت با آپلود سورس جدید' : 'آپدیت دستی از آخرین سورس',
            Icon: UploadCloud,
            onClick: () => handlers.onUpdateSource(srv, isManualSource),
          })}
          {actBtn({ label: 'لاگ‌ها', Icon: ScrollText, onClick: () => handlers.onLogs(srv) })}
        </div>
        <div
          dir="ltr"
          role="group"
          aria-label="تنظیمات سرویس"
          className="service-dock absolute -bottom-6 right-3 z-10 flex items-center gap-0.5 rounded-full px-1.5 py-1"
        >
          {actBtn({ label: 'دیسک پایدار (Volume)', Icon: HardDrive, onClick: () => handlers.onVolume(srv) })}
          {actBtn({ label: 'متغیرهای محیطی', Icon: KeyRound, onClick: () => handlers.onEnv(srv) })}
          {actBtn({ label: 'تنظیمات بیلد و اجرا', Icon: Wrench, onClick: () => handlers.onBuildConfig(srv) })}
        </div>
      </div>
    );
  }
);

export const NodesView: React.FC<NodesViewProps> = ({ onOpenDeploy, embedded = false }) => {
  const {
    accounts,
    allServices,
    restartService,
    redeployService,
    updateSourceService,
    stopService,
    startService,
    deleteService,
    addLog,
    deletedVolumeIds,
    markVolumeDeleted,
    sendCustomAlert,
    updateAccount,
    syncAccountProjects,
    deleteProject,
    deployJob,
    serviceDeployStates,
    setServiceDeployState,
  } = useHubData();
  const { activeAccountId, setActiveTab, pendingProjectId, setPendingProjectId } = useHubUI();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedProjectId, setSelectedProjectId] = useState<string>('all');
  // Transient feedback for card lifecycle actions (restart/redeploy/stop/delete)
  const [cardActionToast, setCardActionToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  // Two-click confirm — delete now removes the service on Railway for real.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // «همگام‌سازی پروژه‌ها» cooldown: pressable once every 5s, independent of
  // other accounts' syncs (the global spinner no longer locks this button).
  const [syncCooldown, setSyncCooldown] = useState(0);
  const [localSyncCount, setLocalSyncCount] = useState(0);
  useEffect(() => {
    if (syncCooldown <= 0) return;
    const t = window.setTimeout(() => setSyncCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [syncCooldown]);

  // Build log pulled onto a failed service's card (keyed by service id).
  // Capped: only the most recently fetched few are kept, so expanding many
  // failed cards over a long session cannot grow this without bound. The
  // visible (most recent) entries are always retained.
  const [cardBuildLogs, setCardBuildLogsState] = useState<
    Record<string, { loading?: boolean; text?: string; error?: string; deploymentId?: string }>
  >({});
  const setCardBuildLogs = useCallback(
    (
      updater: (
        prev: Record<string, { loading?: boolean; text?: string; error?: string; deploymentId?: string }>
      ) => Record<string, { loading?: boolean; text?: string; error?: string; deploymentId?: string }>
    ) => {
      setCardBuildLogsState((prev) => {
        const next = updater(prev);
        const keys = Object.keys(next);
        if (keys.length <= 8) return next;
        const trimmed: typeof next = {};
        for (const k of keys.slice(-8)) trimmed[k] = next[k];
        return trimmed;
      });
    },
    []
  );
  // Which stream the deploy-logs modal is showing.
  const [logSource, setLogSource] = useState<'runtime' | 'build'>('runtime');

  // Manual-source update: pick a folder/zip and upload it into an existing
  // service. After the first `railway up` there is no repo or image to pull
  // from, so re-uploading the code is the only way to move it forward.
  const [sourceUpdateService, setSourceUpdateService] = useState<RailwayService | null>(null);
  const [updateSourceMode, setUpdateSourceMode] = useState<'folder' | 'zip'>('folder');
  const [updateSourceEntries, setUpdateSourceEntries] = useState<SourceEntry[] | null>(null);
  const [updateSourceLabel, setUpdateSourceLabel] = useState('');
  const [updateSourceError, setUpdateSourceError] = useState<string | null>(null);
  const [isUpdatingSource, setIsUpdatingSource] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<SourceProgress | null>(null);
  const updateAbortRef = useRef<AbortController | null>(null);
  // Variables read from the picked .env and from the service's current set.
  const [updateDetectedEnv, setUpdateDetectedEnv] = useState<{
    vars: Record<string, string>;
    fileName: string | null;
  }>({ vars: {}, fileName: null });
  const [updateVars, setUpdateVars] = useState<Record<string, string>>({});
  const [envFromFileEnabled, setEnvFromFileEnabled] = useState(true);
  const updateFolderRef = useRef<HTMLInputElement>(null);
  const updateZipRef = useRef<HTMLInputElement>(null);

  // The 1s deploy clocks live in leaf components on the cards
  // (ElapsedClock/StepDuration) so ticking never re-renders this view.

  const flashCardToast = (kind: 'ok' | 'error', text: string) => {
    setCardActionToast({ kind, text });
    setTimeout(() => setCardActionToast(null), 4500);
  };

  /** Runs a lifecycle action and reports the outcome on a card toast. */
  const runCardAction = async (
    srv: RailwayService,
    fn: (id: string) => Promise<{ success: boolean; error?: string }>,
    successText: string
  ) => {
    const res = await fn(srv.id);
    if (res.success) flashCardToast('ok', successText);
    else flashCardToast('error', res.error || 'عملیات روی ریلوی انجام نشد.');
  };

  /** Reads the service's real variables from Railway via the lazy variables
   *  endpoint (sync no longer carries them). Silent on failure: the form then
   *  keeps whatever it already had. */
  const loadServiceVariables = async (srv: RailwayService) => {
    const acc = accountForService(srv);
    if (!acc?.token) return;
    const res = await getRailwayServiceVariables({
      token: acc.token,
      projectId: srv.projectId,
      serviceId: srv.id,
      environmentId: acc.projects.find((p) => p.id === srv.projectId)?.defaultEnvironmentId || undefined,
    });
    if (res.variables) {
      setUpdateVars((prev) => ({ ...res.variables, ...prev }));
    }
  };

  /** Loads a picked folder/zip for the manual-source update modal. */
  const handleUpdateSourceSelection = async (
    kind: 'directory' | 'zip',
    files?: FileList | File[],
    zip?: File
  ) => {
    setUpdateSourceError(null);
    const abort = new AbortController();
    updateAbortRef.current = abort;
    setUpdateProgress({ stage: 'reading', loaded: 0, total: 0, filesDone: 0, filesTotal: 0 });
    try {
      const raw = await readSourceSelection(
        { kind, files, zip },
        {
          signal: abort.signal,
          onProgress: (pr) =>
            setUpdateProgress({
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
      setUpdateSourceEntries(entries);
      setUpdateSourceLabel(zip?.name || entries[0]?.path.split('/')[0] || '');

      // Show what the project's .env says before anything is uploaded.
      const detected = extractEnvFromEntries(entries);
      setUpdateDetectedEnv(detected);
      if (detected.fileName) {
        setEnvFromFileEnabled(true);
        setUpdateVars((prev) => ({ ...detected.vars, ...prev }));
      }
    } catch (err: any) {
      setUpdateSourceEntries(null);
      setUpdateSourceLabel('');
      setUpdateSourceError(err.message || 'خواندن سورس انتخاب‌شده ناموفق بود.');
    } finally {
      setUpdateProgress(null);
      updateAbortRef.current = null;
    }
  };

  /**
   * Uploads code into an EXISTING service. The service came from `railway up`,
   * so it has no repo/image to pull from — re-uploading is its update path.
   */
  const handleUpdateSourceSubmit = async () => {
    const srv = sourceUpdateService;
    if (!srv || !updateSourceEntries) return;
    const acc = accountForService(srv);
    if (!acc?.token) {
      setUpdateSourceError('توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }

    setIsUpdatingSource(true);
    setUpdateSourceError(null);
    const startedAt = Date.now();
    const abort = new AbortController();
    updateAbortRef.current = abort;
    try {
      setUpdateProgress({ stage: 'bundling', loaded: 0, total: 0 });
      const bundle = await buildSourceTarball(
        updateSourceEntries,
        collectIgnorePatterns(updateSourceEntries),
        {
          signal: abort.signal,
          onProgress: (pr) =>
            setUpdateProgress({
              stage: 'bundling',
              loaded: pr.bytesDone,
              total: pr.bytesTotal,
              filesDone: pr.filesDone,
              filesTotal: pr.filesTotal,
            }),
        }
      );

      const meter = new SpeedMeter();
      let lastReport = 0;
      setUpdateProgress({ stage: 'uploading', loaded: 0, total: bundle.blob.size });
      const upload = await uploadRailwaySource({
        token: acc.token,
        projectId: srv.projectId,
        environmentId: acc.projects.find((p) => p.id === srv.projectId)?.defaultEnvironmentId,
        serviceId: srv.id,
        archive: bundle.blob,
        signal: abort.signal,
        onProgress: (loaded, total) => {
          const now = Date.now();
          if (now - lastReport < 200 && loaded < total) return;
          lastReport = now;
          setUpdateProgress({
            stage: 'uploading',
            loaded,
            total,
            bytesPerSec: meter.sample(loaded),
          });
        },
        onForwarding: () =>
          setUpdateProgress({
            stage: 'forwarding',
            loaded: bundle.blob.size,
            total: bundle.blob.size,
          }),
      });
      if (upload.cancelled) throw new Error('آپلود توسط شما لغو شد.');
      if (upload.error) throw new Error(upload.error);
      setUpdateProgress({ stage: 'building' });

      // Push the variables onto the service before it builds, so the new code
      // starts with the .env values rather than an empty environment.
      const envFileKeys = new Set(Object.keys(updateDetectedEnv.vars));
      const varEntries = Object.entries(updateVars).filter(
        ([k]) =>
          k.trim() &&
          !isRailwayManagedVariable(k) &&
          (envFromFileEnabled || !envFileKeys.has(k))
      );
      if (varEntries.length > 0) {
        const targetProject = acc.projects.find((p) => p.id === srv.projectId);
        // Bounded concurrency (≤4): variables are independent upserts.
        // Every entry is attempted; failures are named instead of swallowed.
        const results = await mapWithLimitSettled(varEntries, 4, async ([name, value]) => {
          const res = await upsertRailwayVariable({
            token: acc.token,
            projectId: srv.projectId,
            environmentId: targetProject?.defaultEnvironmentId,
            serviceId: srv.id,
            name,
            value,
            // The upload above already queued the build; a second one per
            // variable would restart it repeatedly.
            skipDeploys: true,
          });
          const apiError = extractApiError(res, '');
          if (apiError) throw new Error(apiError);
          if (res?.data?.variableUpsert === false) {
            throw new Error('ریلوی ثبت این متغیر را تأیید نکرد.');
          }
        });
        invalidateServiceVariables(srv.id);
        const failedNames = results
          .map((r, i) => (r.status === 'rejected' ? varEntries[i][0] : null))
          .filter(Boolean) as string[];
        if (failedNames.length > 0) {
          flashCardToast('error', `ثبت این متغیرها ناموفق بود: ${failedNames.join('، ')}`);
          addLog({
            level: 'error',
            serviceName: srv.name,
            message: `[VAR_UPSERT_FAILED] ${failedNames.join(', ')}`,
          });
        }
      }

      setServiceDeployState(srv.id, {
        status: 'running',
        phase: 'در حال بیلد',
        startedAt,
        stageTimestamps: { init: startedAt },
      });

      setSourceUpdateService(null);
      setUpdateSourceEntries(null);
      setUpdateSourceLabel('');
      flashCardToast('ok', 'سورس آپلود شد؛ بیلد روی ریلوی شروع شد.');
    } catch (err: any) {
      setUpdateSourceError(err.message || 'آپلود سورس ناموفق بود.');
    } finally {
      setIsUpdatingSource(false);
      setUpdateProgress(null);
      updateAbortRef.current = null;
    }
  };

  // Modals state
  const [isNewProjectModalOpen, setIsNewProjectModalOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [createProjectError, setCreateProjectError] = useState('');

  // 1. Env Vars Modal State
  // Holds only the id: the modal reads the live service so a background sync
// updating its variables is reflected immediately, instead of the modal
// freezing on whatever snapshot it happened to open with.
  const [selectedEnvServiceId, setSelectedEnvService] = useState<string | null>(null);
  const selectedEnvService = useMemo(
    () => (selectedEnvServiceId ? allServices.find((s) => s.id === selectedEnvServiceId) ?? null : null),
    [selectedEnvServiceId, allServices]
  );
  // Lazy variables for the open modal: fetched on open (bounded cache in
  // railwayApi), never read from synced/persisted state.
  const [envVarsView, setEnvVarsView] = useState<{
    serviceId: string;
    vars: Record<string, string> | null;
    loading: boolean;
    error: string | null;
  }>({ serviceId: '', vars: null, loading: false, error: null });
  const [varKeyInput, setVarKeyInput] = useState('');
  const [varValInput, setVarValInput] = useState('');
  const [skipDeploysToggle, setSkipDeploysToggle] = useState(true);
  const [isSavingVar, setIsSavingVar] = useState(false);

  // 2. Domain Modal State
  const [selectedDomainService, setSelectedDomainService] = useState<RailwayService | null>(null);
  const [customDomainInput, setCustomDomainInput] = useState('');
  const [targetPortInput, setTargetPortInput] = useState(3000);
  const [isCreatingDomain, setIsCreatingDomain] = useState(false);
  const [isRefreshingDomains, setIsRefreshingDomains] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [dnsRecordsInfo, setDnsRecordsInfo] = useState<any[] | null>(null);

  // 3. Build & Run Config Modal State. Fields start empty and are filled
  // from Railway when the modal opens — never from client-side defaults,
  // which saving untouched would write over the service's real config.
  const [selectedBuildConfigService, setSelectedBuildConfigService] = useState<RailwayService | null>(null);
  const [builder, setBuilder] = useState('');
  const [buildCommand, setBuildCommand] = useState('');
  const [startCommand, setStartCommand] = useState('');
  const [rootDirectory, setRootDirectory] = useState('');
  const [healthcheckPath, setHealthcheckPath] = useState('');
  const [isSavingConfig, setIsSavingEnvConfig] = useState(false);
  const [buildConfigLoading, setBuildConfigLoading] = useState(false);
  const [buildConfigError, setBuildConfigError] = useState<string | null>(null);
  // Snapshot of what Railway reported; save sends only fields that changed.
  const loadedBuildConfigRef = useRef<RailwayInstanceConfig | null>(null);

  // 4. Volume Modal State
  const [selectedVolumeService, setSelectedVolumeService] = useState<RailwayService | null>(null);
  const [mountPathInput, setMountPathInput] = useState('/app/data');
  const [isCreatingVolume, setIsCreatingVolume] = useState(false);

  // 5. Deploy Logs Modal State (real Railway deploymentLogs for one service)
  const [selectedLogService, setSelectedLogService] = useState<RailwayService | null>(null);
  const [deployLogs, setDeployLogs] = useState<any[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const logsScrollRef = useRef<HTMLDivElement>(null);
  const logsNearBottomRef = useRef(true);
  const logsLoadingRef = useRef(false);
  const logsDeploymentIdRef = useRef<string | null>(null);
  const allServicesRef = useRef(allServices);
  allServicesRef.current = allServices;

  // 6. Project Volumes Modal State (list + volumeDelete)
  const [volumeProjectId, setVolumeProjectId] = useState<string | null>(null);
  const [confirmDeleteVolumeId, setConfirmDeleteVolumeId] = useState<string | null>(null);
  const [isDeletingVolume, setIsDeletingVolume] = useState(false);
  const [volumeError, setVolumeError] = useState<string | null>(null);
  // Live status from environment.volumeInstances (null = not fetched yet).
  const [volumeInstances, setVolumeInstances] = useState<any[] | null>(null);
  const [isLoadingInstances, setIsLoadingInstances] = useState(false);
  const [instancesError, setInstancesError] = useState<string | null>(null);

  // Mobile Back Button: close active modal/drawer before navigating back or exiting
  useBackHandler(isNewProjectModalOpen, () => setIsNewProjectModalOpen(false));
  useBackHandler(Boolean(selectedEnvService), () => setSelectedEnvService(null));
  useBackHandler(Boolean(selectedDomainService), () => setSelectedDomainService(null));
  useBackHandler(Boolean(selectedBuildConfigService), () => setSelectedBuildConfigService(null));
  useBackHandler(Boolean(selectedVolumeService), () => { setSelectedVolumeService(null); setVolumeProjectId(null); });
  useBackHandler(Boolean(selectedLogService), () => setSelectedLogService(null));
  useBackHandler(Boolean(confirmDeleteId), () => setConfirmDeleteId(null));

  // Target Account & Project
  const targetAccount = accounts.find((a) => a.id === activeAccountId) || accounts[0];

  // Aggregate Projects List — only real Railway projects (deleted, and any legacy
// hub-local ones, are hidden). Volumes this app already removed are filtered
  // here (single choke point) because Railway's `project.volumes` keeps
  // returning them after a successful volumeDelete.
  const allProjects = useMemo(() => {
    const list: RailwayProject[] = [];
    accounts.forEach((acc) => {
      if (activeAccountId === 'all' || acc.id === activeAccountId) {
        acc.projects.forEach((p) => {
          if (!p.isDeletedOnRailway && p.isExternal) {
            list.push(
              p.volumes && p.volumes.length > 0
                ? { ...p, volumes: p.volumes.filter((v) => !deletedVolumeIds.includes(v.id)) }
                : p
            );
          }
        });
      }
    });
    return list;
  }, [accounts, activeAccountId, deletedVolumeIds]);

  // Active Selected Project Object
  const selectedProject = useMemo(() => {
    if (selectedProjectId === 'all') return null;
    return allProjects.find((p) => p.id === selectedProjectId) || null;
  }, [allProjects, selectedProjectId]);

  // Resolved live from state (not a snapshot) so the volume list drops a disk
  // as soon as the post-delete sync returns.
  const volumeProject = useMemo(
    () => (volumeProjectId ? allProjects.find((p) => p.id === volumeProjectId) || null : null),
    [allProjects, volumeProjectId]
  );

  /** Rows for the modal: live instances (status, mount, size) plus any bare
   *  record `project.volumes` still reports. Volumes this app deleted are
   *  filtered out — Railway keeps returning them for the 48h purge window. */
  const volumeRows = useMemo(() => {
    if (!volumeProject) return [];
    const rows = new Map<string, any>();
    for (const inst of volumeInstances || []) {
      const id = inst?.volume?.id || inst?.id;
      if (!id || deletedVolumeIds.includes(id)) continue;
      rows.set(id, { id, name: inst.volume?.name || '', source: 'instance', ...inst });
    }
    for (const rec of volumeProject.volumes || []) {
      if (rows.has(rec.id)) continue;
      rows.set(rec.id, { id: rec.id, name: rec.name, source: 'record' });
    }
    return Array.from(rows.values());
  }, [volumeProject, volumeInstances, deletedVolumeIds]);

  // The "all projects" option was removed — always keep exactly one project
  // selected (auto-selects the first one when the list changes).
  useEffect(() => {
    if (allProjects.length === 0) return;
    if (selectedProjectId !== 'all' && allProjects.some((p) => p.id === selectedProjectId)) return;
    setSelectedProjectId(allProjects[0].id);
  }, [allProjects, selectedProjectId]);

  // Deep-link from a Home project card: select that project and scroll its
  // card into view, so the tap lands on the project, not the account top.
  useEffect(() => {
    if (!pendingProjectId) return;
    if (!allProjects.some((p) => p.id === pendingProjectId)) return;
    setSelectedProjectId(pendingProjectId);
    setPendingProjectId(null);
    const t = window.setTimeout(() => {
      document
        .getElementById('nodes-project-card')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 350);
    return () => window.clearTimeout(t);
  }, [pendingProjectId, allProjects, setPendingProjectId]);

  const debouncedSearchQuery = useDebouncedValue(searchQuery);
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  // Filtered Services List
  const filteredServices = useMemo(() => {
    return allServices.filter((srv) => {
      if (activeAccountId !== 'all' && srv.accountId !== activeAccountId) {
        return false;
      }
      if (selectedProjectId !== 'all' && srv.projectId !== selectedProjectId) {
        return false;
      }
      if (statusFilter !== 'all' && srv.status !== statusFilter) {
        return false;
      }
      if (
        debouncedSearchQuery &&
        !srv.name.toLowerCase().includes(debouncedSearchQuery.toLowerCase()) &&
        !srv.imageOrRepo.toLowerCase().includes(debouncedSearchQuery.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [allServices, activeAccountId, selectedProjectId, statusFilter, debouncedSearchQuery]);

  // Handle Project Creation
  const handleCreateProjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim() || !targetAccount) return;

    setCreateProjectError('');
    setIsCreatingProject(true);

    try {
      const res = await createRailwayProject(targetAccount.token, newProjectName.trim(), newProjectDesc.trim(), targetAccount.workspaceId);

      // The server returns our own limit error (403) or the raw Railway GraphQL errors.
      if (res.error || res.errors?.length) {
        const apiMessage = res.error || res.errors?.[0]?.message || 'خطا در ساخت پروژه در ریلوی';
        setCreateProjectError(apiMessage);
        addLog({
          level: 'error',
          serviceName: 'ProjectManager',
          message: `[PROJECT_CREATE_FAILED] ${apiMessage}`,
        });
        setIsCreatingProject(false);
        return;
      }

      const created = res.data?.projectCreate;
      if (!created?.id) {
        setCreateProjectError('ریلوی پروژه را نساخت (پاسخ نامعتبر). دوباره تلاش کنید.');
        setIsCreatingProject(false);
        return;
      }

      const newProjObj: RailwayProject = {
        id: created.id,
        accountId: targetAccount.id,
        name: created.name || newProjectName.trim(),
        description: created.description || newProjectDesc.trim() || 'پروژه ایجاد شده از پنل مدیریت',
        environment: 'production',
        defaultEnvironmentId: created.environments?.edges?.[0]?.node?.id,
        isExternal: true,
        isDeletedOnRailway: false,
        createdAt: created.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        services: [],
      };

      updateAccount(targetAccount.id, {
        projects: [...targetAccount.projects, newProjObj],
      });

      addLog({
        level: 'info',
        serviceName: 'ProjectManager',
        message: `[PROJECT_CREATED] New Railway project "${newProjObj.name}" (${newProjObj.id}) created on account ${targetAccount.name}.`,
      });

      sendCustomAlert('پروژه جدید ساخته شد', `پروژه ${newProjObj.name} با موفقیت در ریلوی ایجاد گردید.`, 'info');

      setIsCreatingProject(false);
      setIsNewProjectModalOpen(false);
      setNewProjectName('');
      setNewProjectDesc('');
    } catch (err: any) {
      setCreateProjectError(err?.message || 'خطای غیرمنتظره در ساخت پروژه');
      setIsCreatingProject(false);
    }
  };

  // Whether the active account has reached its Railway project limit
  const liveProjectsCount = targetAccount
    ? targetAccount.projects.filter((p) => !p.isDeletedOnRailway).length
    : 0;
  const atProjectLimit =
    !!targetAccount?.projectLimit && liveProjectsCount >= targetAccount.projectLimit;

  /** Fetches the open modal's variables from Railway (cache-aware; force
   *  bypasses the cache for the manual refresh button). On failure the
   *  previous/cached list stays visible with an error note — never a
   *  false-empty list. */
  const loadEnvVars = async (service: RailwayService, force = false) => {
    const owner = accountForService(service);
    if (!owner?.token) {
      setEnvVarsView({
        serviceId: service.id,
        vars: peekCachedServiceVariables(service.id),
        loading: false,
        error: 'توکن ریلوی برای اکانت این سرویس ثبت نشده است.',
      });
      return;
    }
    setEnvVarsView((prev) => ({
      serviceId: service.id,
      vars:
        prev.serviceId === service.id && prev.vars
          ? prev.vars
          : peekCachedServiceVariables(service.id),
      loading: true,
      error: null,
    }));
    const res = await getRailwayServiceVariables(
      {
        token: owner.token,
        projectId: service.projectId,
        serviceId: service.id,
        environmentId: resolveServiceEnvId(service) || undefined,
      },
      { force }
    );
    setEnvVarsView((prev) => {
      if (prev.serviceId !== service.id) return prev; // modal moved on
      if (res.variables) {
        return { serviceId: service.id, vars: res.variables, loading: false, error: null };
      }
      return {
        serviceId: service.id,
        vars: prev.vars ?? peekCachedServiceVariables(service.id),
        loading: false,
        error: res.error || 'دریافت متغیرها از ریلوی ناموفق بود.',
      };
    });
  };

  // Opening the variables modal loads that service's variables lazily.
  useEffect(() => {
    if (selectedEnvService) void loadEnvVars(selectedEnvService);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEnvServiceId]);

  const displayedEnvVars: Record<string, string> | null =
    selectedEnvService && envVarsView.serviceId === selectedEnvService.id
      ? envVarsView.vars
      : null;

  // Handle Variable Upsert (variableUpsert)
  const handleAddVariable = async () => {
    if (!selectedEnvService || !varKeyInput.trim()) return;
    const k = varKeyInput.trim();
    const v = varValInput.trim();

    // Railway manages its own RAILWAY_* variables; writing one back either
    // fails or duplicates what it already injects.
    if (isRailwayManagedVariable(k)) {
      flashCardToast('error', 'متغیرهای RAILWAY_* را خودِ ریلوی مدیریت می‌کند و قابل تنظیم نیستند.');
      return;
    }

    const owner = accountForService(selectedEnvService);
    if (!owner?.token) {
      flashCardToast('error', 'توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }

    setIsSavingVar(true);
    try {
      const res = await upsertRailwayVariable({
        token: owner.token,
        projectId: selectedEnvService.projectId,
        // Without environmentId the mutation targets no environment and the
        // variable silently never lands on the service.
        environmentId: resolveServiceEnvId(selectedEnvService),
        serviceId: selectedEnvService.id,
        name: k,
        value: v,
        skipDeploys: skipDeploysToggle,
      });

      const apiError = extractApiError(res, '');
      if (apiError) throw new Error(apiError);
      // variableUpsert returns a boolean; a false means nothing was written.
      if (res?.data?.variableUpsert === false) {
        throw new Error('ریلوی ثبت این متغیر را تأیید نکرد.');
      }

      if (displayedEnvVars) {
        const nextVars = { ...displayedEnvVars, [k]: v };
        setCachedServiceVariables(selectedEnvService.id, nextVars);
        setEnvVarsView({ serviceId: selectedEnvService.id, vars: nextVars, loading: false, error: null });
      } else {
        invalidateServiceVariables(selectedEnvService.id);
        void loadEnvVars(selectedEnvService, true);
      }
      addLog({
        level: 'info',
        serviceName: selectedEnvService.name,
        message: `[VAR_UPSERT] Variable ${k} set (skipDeploys: ${skipDeploysToggle}).`,
      });
      flashCardToast('ok', `متغیر ${k} ثبت شد.`);
      setVarKeyInput('');
      setVarValInput('');
    } catch (err: any) {
      flashCardToast('error', err?.message || 'ثبت متغیر روی ریلوی ناموفق بود.');
    } finally {
      setIsSavingVar(false);
    }
  };

  // Handle Variable Delete (variableDelete)
  const handleDeleteVariable = async (keyToDelete: string) => {
    if (!selectedEnvService) return;
    const owner = accountForService(selectedEnvService);
    if (!owner?.token) {
      flashCardToast('error', 'توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }

    try {
      const res = await deleteRailwayVariable({
        token: owner.token,
        projectId: selectedEnvService.projectId,
        environmentId: resolveServiceEnvId(selectedEnvService),
        serviceId: selectedEnvService.id,
        name: keyToDelete,
      });

      const apiError = extractApiError(res, '');
      if (apiError) throw new Error(apiError);

      if (displayedEnvVars) {
        const updatedVars = { ...displayedEnvVars };
        delete updatedVars[keyToDelete];
        setCachedServiceVariables(selectedEnvService.id, updatedVars);
        setEnvVarsView({ serviceId: selectedEnvService.id, vars: updatedVars, loading: false, error: null });
      } else {
        invalidateServiceVariables(selectedEnvService.id);
        void loadEnvVars(selectedEnvService, true);
      }

      addLog({
        level: 'warn',
        serviceName: selectedEnvService.name,
        message: `[VAR_DELETE] Variable ${keyToDelete} removed.`,
      });
      flashCardToast('ok', `متغیر ${keyToDelete} حذف شد.`);
    } catch (err: any) {
      flashCardToast('error', err?.message || 'حذف متغیر از ریلوی ناموفق بود.');
    }
  };

  /** Resolves the environment UUID for a service's project (needed by domain APIs). */
  const resolveServiceEnvId = (service: RailwayService): string => {
    for (const acc of accounts) {
      const proj = acc.projects.find((p) => p.id === service.projectId);
      if (proj?.defaultEnvironmentId) return proj.defaultEnvironmentId;
    }
    return '';
  };

  /** The account that OWNS a service — Railway rejects a token from another
   *  account, so never fall back to the globally selected one silently. */
  const accountForService = (service: RailwayService) =>
    accounts.find((a) => a.id === service.accountId) || targetAccount;

  /** Pulls real build/run logs for a service's latest deployment.
   *  Silent refreshes (the 5s modal poll) keep the current lines on screen
   *  and never wipe them on a transient error; a changed deployment id
   *  always resets, so a new deploy's error replaces the previous one. */
  const loadDeployLogs = async (
    service: RailwayService,
    opts: { silent?: boolean } = {}
  ) => {
    if (logsLoadingRef.current) return;
    const depChanged = logsDeploymentIdRef.current !== (service.latestDeploymentId || null);
    const silent = !!opts.silent && !depChanged;
    const acc = accountForService(service);
    if (!acc?.token || !service.latestDeploymentId) {
      if (!silent) {
        setDeployLogs([]);
        setLogsError(
          !acc?.token
            ? 'توکن ریلوی برای اکانت این سرویس ثبت نشده است.'
            : 'هنوز استقراری برای این سرویس روی ریلوی ثبت نشده است.'
        );
        setIsLoadingLogs(false);
      }
      return;
    }
    logsLoadingRef.current = true;
    logsDeploymentIdRef.current = service.latestDeploymentId;
    if (!silent) {
      setIsLoadingLogs(true);
      setLogsError(null);
    }
    try {
      const res = await getRailwayDeploymentLogs({
        token: acc.token,
        deploymentId: service.latestDeploymentId,
        limit: 200,
      });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);
      const list = res?.data?.deploymentLogs;
      if (Array.isArray(list) && list.length > 0) {
        setLogSource('runtime');
        setDeployLogs(list);
        setLogsError(null);
        return;
      }
      // A deployment that failed during the build never ran, so its runtime
      // log is empty — the reason only exists in buildLogs.
      const buildRes = await getRailwayBuildLogs({
        token: acc.token,
        deploymentId: service.latestDeploymentId,
        limit: 400,
      });
      const buildErr = extractApiError(buildRes, '');
      if (buildErr) throw new Error(buildErr);
      const buildList = buildRes?.data?.buildLogs;
      if (Array.isArray(buildList) && buildList.length > 0) {
        setLogSource('build');
        setDeployLogs(buildList);
      } else {
        setLogSource('runtime');
        setDeployLogs([]);
      }
      setLogsError(null);
    } catch (e: any) {
      if (!silent) {
        setDeployLogs([]);
        setLogsError(e.message || 'دریافت لاگ از ریلوی ناموفق بود.');
      }
    } finally {
      logsLoadingRef.current = false;
      if (!silent) setIsLoadingLogs(false);
    }
  };

  const openDeployLogs = async (service: RailwayService) => {
    setSelectedLogService(service);
    setDeployLogs([]);
    setLogsError(null);
    logsNearBottomRef.current = true;
    logsDeploymentIdRef.current = null;
    await loadDeployLogs(service);
  };

  // While the deploy-logs modal is open, refresh every 5s (visible tab
  // only). The service is re-resolved from live state each tick, so a new
  // deployment created while the modal is open is picked up — its logs
  // replace the previous deployment's instead of going stale.
  const selectedLogServiceId = selectedLogService?.id;
  useEffect(() => {
    if (!selectedLogServiceId) return;
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      const fresh =
        allServicesRef.current.find((srv) => srv.id === selectedLogServiceId) ||
        selectedLogService;
      if (fresh) void loadDeployLogs(fresh, { silent: true });
    };
    const iv = window.setInterval(tick, 5000);
    return () => window.clearInterval(iv);
    // loadDeployLogs reads refs/state setters only; re-arming per render
    // would reset the 5s cadence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLogServiceId]);

  /** Fetches the build log of a failed deployment onto the service's card, so
   *  it is readable without opening the logs modal.
   *
   *  Deliberately NOT a useCallback: memoizing it on `cardBuildLogs` pinned the
   *  closure to the first render, where `accounts` is still empty — the early
   *  return then meant the state never changed, so the stale closure was never
   *  replaced and the button did nothing forever. */
  const loadCardBuildLogs = async (service: RailwayService) => {
      const acc = accountForService(service);
      if (!acc?.token || !service.latestDeploymentId) {
        setCardBuildLogs((prev) => ({
          ...prev,
          [service.id]: {
            loading: false,
            deploymentId: service.latestDeploymentId,
            text:
              prev[service.id]?.deploymentId === service.latestDeploymentId
                ? prev[service.id]?.text
                : undefined,
            error: !acc?.token
              ? 'توکن ریلوی برای اکانت این سرویس در دسترس نیست.'
              : 'این سرویس هنوز استقراری روی ریلوی ندارد.',
          },
        }));
        return;
      }
      if (cardBuildLogs[service.id]?.loading && cardBuildLogs[service.id]?.deploymentId === service.latestDeploymentId) return;

      setCardBuildLogs((prev) => ({
        ...prev,
        [service.id]: {
          loading: true,
          deploymentId: service.latestDeploymentId,
          text:
            prev[service.id]?.deploymentId === service.latestDeploymentId
              ? prev[service.id]?.text
              : undefined,
        },
      }));
      try {
        const res = await getRailwayBuildLogs({
          token: acc.token,
          deploymentId: service.latestDeploymentId,
          limit: 300,
        });

        const apiError = extractApiError(res, '');
        const rows = res?.data?.buildLogs;
        const text = Array.isArray(rows)
          ? rows
              .slice(-80)
              .map((l: any) => (typeof l?.message === 'string' ? l.message.replace(/\r/g, '') : ''))
              .filter(Boolean)
              .join('')
              .slice(-6000)
          : '';

        // An empty result is a real answer, not a reason to show nothing: the
        // card says why instead of silently doing nothing when clicked.
        const error = apiError
          ? apiError
          : !Array.isArray(rows)
            ? 'ریلوی لاگی برای این استقرار برنگرداند.'
            : text
              ? undefined
              : 'لاگ بیلدی برای این استقرار ثبت نشده است.';

        setCardBuildLogs((prev) => ({ ...prev, [service.id]: { loading: false, text, error, deploymentId: service.latestDeploymentId } }));
      } catch (e: any) {
        setCardBuildLogs((prev) => ({
          ...prev,
          [service.id]: { loading: false, text: '', error: e?.message || 'دریافت لاگ ناموفق بود.', deploymentId: service.latestDeploymentId },
        }));
      }
  };

  // Keep the newest log line in view only if the reader is already at the
  // bottom — the 5s refresh must not yank the scroll away mid-read.
  useEffect(() => {
    if (isLoadingLogs || !logsNearBottomRef.current) return;
    logsScrollRef.current?.scrollTo({ top: logsScrollRef.current.scrollHeight });
  }, [deployLogs, isLoadingLogs]);

  /** Writes a domains array onto a service in local hub state. */
  const applyServiceDomains = (serviceId: string, domains: RailwayServiceDomain[]) => {
    accounts.forEach((acc) => {
      const updatedProjects = acc.projects.map((p) => ({
        ...p,
        services: p.services.map((s) => (s.id === serviceId ? { ...s, domains } : s)),
      }));
      updateAccount(acc.id, { projects: updatedProjects });
    });
    setSelectedDomainService((prev) =>
      prev && prev.id === serviceId ? { ...prev, domains } : prev
    );
  };

  /** Pulls live domains from Railway for the open modal's service. */
  const handleRefreshDomains = async () => {
    if (!selectedDomainService) return;
    // Owner account's token — in 'all' view targetAccount is just the first
    // account, which Railway rejects for another account's service.
    const owner = accountForService(selectedDomainService);
    if (!owner?.token) {
      setDomainError('توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }
    setIsRefreshingDomains(true);
    setDomainError(null);
    try {
      const res = await getRailwayServiceDomains({
        token: owner.token,
        projectId: selectedDomainService.projectId,
        serviceId: selectedDomainService.id,
        environmentId: resolveServiceEnvId(selectedDomainService) || undefined,
      });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);
      const domains: RailwayServiceDomain[] = res.domains || [];
      applyServiceDomains(selectedDomainService.id, domains);
      if (domains[0]?.targetPort) setTargetPortInput(Number(domains[0].targetPort));
    } catch (e: any) {
      setDomainError(e.message || 'دریافت دامنه‌ها از ریلوی ناموفق بود');
    } finally {
      setIsRefreshingDomains(false);
    }
  };

  // When the domain modal opens, pull live domains from Railway and seed the
  // target-port field from the first domain that has one.
  useEffect(() => {
    if (!selectedDomainService) return;
    setDomainError(null);
    const firstPort = (selectedDomainService.domains || []).find((d) => d.targetPort)?.targetPort;
    if (firstPort) setTargetPortInput(Number(firstPort));
    // Auto-fetch so the list always reflects Railway, not stale local state.
    void handleRefreshDomains();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDomainService?.id]);

  /** Deletes a domain on Railway (serviceDomainDelete / customDomainDelete). */
  const handleDeleteDomain = async (dom: RailwayServiceDomain) => {
    if (!selectedDomainService) return;
    const owner = accountForService(selectedDomainService);
    if (!owner?.token) {
      setDomainError('توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }
    if (!window.confirm(`دامنه «${dom.domain}» از ریلوی حذف شود؟`)) return;

    setIsCreatingDomain(true);
    setDomainError(null);
    try {
      const res = await deleteRailwayDomain({
        token: owner.token,
        id: dom.id,
        kind: dom.kind,
      });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);
      // Boolean! success → drop locally and refresh from Railway.
      const remaining = (selectedDomainService.domains || []).filter((d) => d.id !== dom.id);
      applyServiceDomains(selectedDomainService.id, remaining);

      addLog({
        level: 'warn',
        serviceName: selectedDomainService.name,
        message: `[DOMAIN_DELETED] Removed domain ${dom.domain} (${dom.kind}).`,
      });
      sendCustomAlert('دامنه حذف شد', `دامنه ${dom.domain} از سرویس حذف گردید.`, 'warning');

      await handleRefreshDomains();
    } catch (e: any) {
      setDomainError(e.message || 'حذف دامنه از ریلوی ناموفق بود');
    } finally {
      setIsCreatingDomain(false);
    }
  };

  // Handle Free Subdomain Creation (*.up.railway.app)
  const handleCreateFreeSubdomain = async () => {
    if (!selectedDomainService) return;
    const owner = accountForService(selectedDomainService);
    if (!owner?.token) {
      setDomainError('توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }
    if (!Number.isInteger(targetPortInput) || targetPortInput < 1 || targetPortInput > 65535) {
      setDomainError('پورت مقصد باید عددی بین ۱ تا ۶۵۵۳۵ باشد.');
      return;
    }
    setIsCreatingDomain(true);
    setDomainError(null);

    try {
      const envId = resolveServiceEnvId(selectedDomainService);
      const res = await createRailwaySubdomain({
        token: owner.token,
        projectId: selectedDomainService.projectId,
        environmentId: envId || undefined,
        serviceId: selectedDomainService.id,
        targetPort: targetPortInput,
      });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);

      const created = res.data?.serviceDomainCreate || res.serviceDomainCreate;
      const generatedDomain = created?.domain || `${selectedDomainService.name}.up.railway.app`;
      const newEntry: RailwayServiceDomain = {
        id: created?.id || `dom-${Date.now()}`,
        domain: generatedDomain,
        targetPort: targetPortInput,
        kind: 'service',
        environmentId: envId || undefined,
      };
      const next = [newEntry, ...(selectedDomainService.domains || [])];
      applyServiceDomains(selectedDomainService.id, next);

      addLog({
        level: 'info',
        serviceName: selectedDomainService.name,
        message: `[SUBDOMAIN_CREATED] Assigned domain ${generatedDomain}.`,
      });
    } catch (e: any) {
      setDomainError(e.message || 'ساخت زیردامنه ناموفق بود');
    } finally {
      setIsCreatingDomain(false);
    }
  };

  // Handle Custom Domain Attachment (customDomainCreate)
  const handleCreateCustomDomain = async () => {
    if (!selectedDomainService || !customDomainInput.trim()) return;
    const owner = accountForService(selectedDomainService);
    if (!owner?.token) {
      setDomainError('توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }
    if (!Number.isInteger(targetPortInput) || targetPortInput < 1 || targetPortInput > 65535) {
      setDomainError('پورت مقصد باید عددی بین ۱ تا ۶۵۵۳۵ باشد.');
      return;
    }
    setIsCreatingDomain(true);
    setDomainError(null);

    try {
      const envId = resolveServiceEnvId(selectedDomainService);
      const res = await createRailwayCustomDomain({
        token: owner.token,
        projectId: selectedDomainService.projectId,
        environmentId: envId || undefined,
        serviceId: selectedDomainService.id,
        domain: customDomainInput.trim(),
        targetPort: targetPortInput,
      });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);

      const created = res.data?.customDomainCreate || res.customDomainCreate;
      const dnsRecords = created?.status?.dnsRecords || [
        { type: 'CNAME', name: customDomainInput.trim(), value: `${selectedDomainService.name}.up.railway.app` },
      ];
      setDnsRecordsInfo(dnsRecords);

      const newEntry: RailwayServiceDomain = {
        id: created?.id || `cdom-${Date.now()}`,
        domain: customDomainInput.trim(),
        targetPort: targetPortInput,
        kind: 'custom',
        environmentId: envId || undefined,
      };
      const next = [newEntry, ...(selectedDomainService.domains || [])];
      applyServiceDomains(selectedDomainService.id, next);
      setCustomDomainInput('');
    } catch (e: any) {
      setDomainError(e.message || 'اتصال دامنه اختصاصی ناموفق بود');
    } finally {
      setIsCreatingDomain(false);
    }
  };

  // Open the build/run config modal with the service's CURRENT settings
  // fetched from Railway. Save stays disabled until they load, so defaults
  // can never be written over a real config by accident.
  const openBuildConfig = async (srv: RailwayService) => {
    setSelectedBuildConfigService(srv);
    setBuilder('');
    setBuildCommand('');
    setStartCommand('');
    setRootDirectory('');
    setHealthcheckPath('');
    setBuildConfigError(null);
    loadedBuildConfigRef.current = null;
    const owner = accountForService(srv);
    if (!owner?.token) {
      setBuildConfigError('توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }
    setBuildConfigLoading(true);
    const res = await fetchRailwayServiceInstanceConfig({
      token: owner.token,
      projectId: srv.projectId,
      serviceId: srv.id,
      environmentId: resolveServiceEnvId(srv) || undefined,
    });
    setBuildConfigLoading(false);
    if (!res.config) {
      setBuildConfigError(res.error || 'خواندن تنظیمات فعلی از ریلوی ناموفق بود.');
      return;
    }
    loadedBuildConfigRef.current = res.config;
    setBuilder(res.config.builder || '');
    setBuildCommand(res.config.buildCommand || '');
    setStartCommand(res.config.startCommand || '');
    setRootDirectory(res.config.rootDirectory || '');
    setHealthcheckPath(res.config.healthcheckPath || '');
  };

  // Handle Build/Run Config Update (serviceInstanceUpdate). Only changed
  // fields are sent (empty string clears a field), and a Railway error is
  // shown in the modal instead of closing it as if the save worked.
  const handleSaveInstanceConfig = async () => {
    if (!selectedBuildConfigService) return;
    const owner = accountForService(selectedBuildConfigService);
    if (!owner?.token) {
      setBuildConfigError('توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }
    const loaded = loadedBuildConfigRef.current;
    if (!loaded) return; // current config never loaded; nothing safe to save

    const changes: Record<string, string> = {};
    if (builder !== (loaded.builder || '')) changes.builder = builder;
    if (buildCommand.trim() !== (loaded.buildCommand || '')) changes.buildCommand = buildCommand.trim();
    if (startCommand.trim() !== (loaded.startCommand || '')) changes.startCommand = startCommand.trim();
    if (rootDirectory.trim() !== (loaded.rootDirectory || '')) changes.rootDirectory = rootDirectory.trim();
    if (healthcheckPath.trim() !== (loaded.healthcheckPath || '')) changes.healthcheckPath = healthcheckPath.trim();
    if (Object.keys(changes).length === 0) {
      setSelectedBuildConfigService(null);
      return;
    }

    setIsSavingEnvConfig(true);
    setBuildConfigError(null);
    const res = await updateRailwayServiceInstance({
      token: owner.token,
      serviceId: selectedBuildConfigService.id,
      environmentId: resolveServiceEnvId(selectedBuildConfigService) || undefined,
      ...changes,
    });
    setIsSavingEnvConfig(false);

    const apiError = extractApiError(res, '');
    if (apiError) {
      setBuildConfigError(`ذخیره در ریلوی ناموفق بود: ${apiError}`);
      return;
    }

    addLog({
      level: 'info',
      serviceName: selectedBuildConfigService.name,
      message: `[BUILD_CONFIG_UPDATED] ${Object.keys(changes).join(', ')} updated on Railway.`,
    });
    flashCardToast('ok', 'تنظیمات بیلد و اجرا در ریلوی ذخیره شد.');
    setSelectedBuildConfigService(null);
  };

  // Handle Persistent Volume Creation (volumeCreate). Region is NOT guessed
  // here: Railway requires a region that matches the service and answers a
  // wrong/missing one with a bare `Not Authorized`, so the server resolves it
  // from the service's own deployment. Only the environment UUID is needed.
  const handleCreateVolumeSubmit = async () => {
    if (!selectedVolumeService) return;
    const owner = accountForService(selectedVolumeService);
    if (!owner?.token) {
      flashCardToast('error', 'توکن ریلوی برای اکانت این سرویس ثبت نشده است.');
      return;
    }
    setIsCreatingVolume(true);

    const res = await createRailwayVolume({
      token: owner.token,
      projectId: selectedVolumeService.projectId,
      environmentId: resolveServiceEnvId(selectedVolumeService) || undefined,
      serviceId: selectedVolumeService.id,
      mountPath: mountPathInput,
    });
    const err = extractApiError(res, '');
    if (err) {
      flashCardToast('error', err);
      setIsCreatingVolume(false);
      return;
    }

    const region = res?.region ? ` in region ${res.region}` : '';
    addLog({
      level: 'info',
      serviceName: selectedVolumeService.name,
      message: `[VOLUME_CREATED] Persistent disk mounted at ${mountPathInput}${region}.`,
    });

    setIsCreatingVolume(false);
    flashCardToast('ok', 'دیسک پایدار Volume ساخته شد.');
    const proj = allProjects.find((pr) => pr.id === selectedVolumeService.projectId);
    if (proj) void loadVolumeInstances(proj);
    const ownerAcc = accountForService(selectedVolumeService);
    if (ownerAcc) void syncAccountProjects(ownerAcc.id, { trailing: true });
  };

  // Handle Volume Deletion (volumeDelete) — erases everything on the disk, so
  // the caller (the row) only reaches this after a second confirming click.
  /** Live volume status (state / attached / pending deletion) from the
   *  environment — `project.volumes` reports none of it. */
  const loadVolumeInstances = async (project: RailwayProject) => {
    const acc = accounts.find((a) => a.id === project.accountId) || targetAccount;
    if (!acc?.token) {
      setVolumeInstances(null);
      setInstancesError('توکن ریلوی برای اکانت این پروژه ثبت نشده است.');
      return;
    }
    if (!project.defaultEnvironmentId) {
      setVolumeInstances(null);
      setInstancesError('محیط این پروژه مشخص نیست؛ وضعیت Volume قابل خواندن نیست.');
      return;
    }

    setIsLoadingInstances(true);
    setInstancesError(null);
    try {
      const res = await getRailwayVolumeInstances({
        token: acc.token,
        environmentId: project.defaultEnvironmentId,
      });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);
      setVolumeInstances(Array.isArray(res.instances) ? res.instances : []);
    } catch (e: any) {
      setVolumeInstances(null);
      setInstancesError(e.message || 'دریافت وضعیت Volume از ریلوی ناموفق بود.');
    } finally {
      setIsLoadingInstances(false);
    }
  };

  const openVolumeModal = (project: RailwayProject) => {
    setVolumeProjectId(project.id);
    setVolumeError(null);
    setConfirmDeleteVolumeId(null);
    setInstancesError(null);
    setVolumeInstances(null);
    void loadVolumeInstances(project);
  };

  const handleDeleteVolume = async (volumeId: string) => {
    if (!volumeProject) return;
    const acc = accounts.find((a) => a.id === volumeProject.accountId) || targetAccount;
    if (!acc?.token) {
      setVolumeError('توکن ریلوی برای اکانت این پروژه ثبت نشده است.');
      return;
    }

    setIsDeletingVolume(true);
    setVolumeError(null);
    try {
      const res = await deleteRailwayVolume({ token: acc.token, volumeId });
      const err = extractApiError(res, '');
      if (err) throw new Error(err);
      if (res?.data?.volumeDelete !== true) throw new Error('ریلوی حذف Volume را نپذیرفت.');

      // Railway keeps returning the volume from `project.volumes` after a
      // successful delete, so remember it here or the next sync brings it back.
      markVolumeDeleted(volumeId);

      addLog({
        level: 'info',
        serviceName: volumeProject.name,
        message: `[VOLUME_DELETED] Volume ${volumeId} deleted — its data is gone.`,
      });
      flashCardToast('ok', 'Volume روی ریلوی حذف شد.');
      await syncAccountProjects(acc.id, { trailing: true });
    } catch (e: any) {
      const message = e.message || 'حذف Volume روی ریلوی انجام نشد.';
      setVolumeError(message);
      flashCardToast('error', message);
    } finally {
      setIsDeletingVolume(false);
      setConfirmDeleteVolumeId(null);
    }
  };

  // Stable handler bundle for memoized cards; delegates to latest closures.
  const cardHandlersRef = useRef<ServiceCardHandlers>(null as unknown as ServiceCardHandlers);
  cardHandlersRef.current = {
    onEnv: (srv) => setSelectedEnvService(srv.id),
    onDomain: (srv) => {
      setSelectedDomainService(srv);
      const firstPort = (srv.domains || []).find((d) => d.targetPort)?.targetPort;
      if (firstPort) setTargetPortInput(Number(firstPort));
    },
    onBuildConfig: (srv) => void openBuildConfig(srv),
    onVolume: (srv) => {
      setSelectedVolumeService(srv);
      const proj = allProjects.find((pr) => pr.id === srv.projectId);
      if (proj) openVolumeModal(proj);
      else setVolumeProjectId(null);
    },
    onLogs: (srv) => void openDeployLogs(srv),
    onRestart: (srv) => void runCardAction(srv, restartService, 'درخواست ری‌استارت به ریلوی ارسال شد.'),
    onRedeploy: (srv) => void runCardAction(srv, redeployService, 'دیپلوی مجدد در ریلوی صف شد.'),
    onUpdateSource: (srv, isManualSource) => {
      if (isManualSource) {
        setSourceUpdateService(srv);
        setUpdateSourceEntries(null);
        setUpdateSourceLabel('');
        setUpdateSourceError(null);
        setUpdateDetectedEnv({ vars: {}, fileName: null });
        setUpdateVars({ ...(peekCachedServiceVariables(srv.id) || {}) });
        void loadServiceVariables(srv);
      } else {
        void runCardAction(srv, updateSourceService, 'آپدیت از آخرین سورس در ریلوی صف شد.');
      }
    },
    onStop: (srv) => void runCardAction(srv, stopService, 'سرویس روی ریلوی متوقف شد.'),
    onStart: (srv) => void runCardAction(srv, startService, 'روشن کردن سرویس در ریلوی ارسال شد.'),
    onDeleteClick: (srv) => {
      if (confirmDeleteId !== srv.id) {
        setConfirmDeleteId(srv.id);
        setTimeout(() => setConfirmDeleteId((cur) => (cur === srv.id ? null : cur)), 3000);
        return;
      }
      setConfirmDeleteId(null);
      void runCardAction(srv, deleteService, 'سرویس روی ریلوی حذف شد.');
    },
    onLoadBuildLogs: (srv) => void loadCardBuildLogs(srv),
  };
  const cardHandlers = useMemo<ServiceCardHandlers>(
    () => ({
      onEnv: (srv) => cardHandlersRef.current.onEnv(srv),
      onDomain: (srv) => cardHandlersRef.current.onDomain(srv),
      onBuildConfig: (srv) => cardHandlersRef.current.onBuildConfig(srv),
      onVolume: (srv) => cardHandlersRef.current.onVolume(srv),
      onLogs: (srv) => cardHandlersRef.current.onLogs(srv),
      onRestart: (srv) => cardHandlersRef.current.onRestart(srv),
      onRedeploy: (srv) => cardHandlersRef.current.onRedeploy(srv),
      onUpdateSource: (srv, m) => cardHandlersRef.current.onUpdateSource(srv, m),
      onStop: (srv) => cardHandlersRef.current.onStop(srv),
      onStart: (srv) => cardHandlersRef.current.onStart(srv),
      onDeleteClick: (srv) => cardHandlersRef.current.onDeleteClick(srv),
      onLoadBuildLogs: (srv) => cardHandlersRef.current.onLoadBuildLogs(srv),
    }),
    []
  );

  return (
    <div className="space-y-5 pb-20 lg:pb-8 w-full max-w-full overflow-hidden">

      {/* Top Header & Actions */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        {!embedded && (
          <div>
            <h1 className="text-base sm:text-xl font-black text-slate-100 flex items-center gap-2">
              <Server className="h-5 w-5 sm:h-6 sm:w-6 text-sky-400 shrink-0" />
              <span>مدیریت نودها، سرویس‌ها و پروژه‌ها</span>
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              ساخت پروژه جدید، تنظیمات بیلد، دامنه‌های اختصاصی، متغیرهای محیطی و دیسک پایدار Volume
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            onClick={() => {
              if (syncCooldown > 0) return;
              setSyncCooldown(5);
              invalidateServiceVariables();
              // Only this account, separately from other accounts' syncs;
              // trailing queues one fresh run if a sync is already in
              // flight instead of sharing its (older) result.
              const accId = targetAccount?.id || activeAccountId;
              setLocalSyncCount((c) => c + 1);
              void syncAccountProjects(accId, { trailing: true }).finally(() =>
                setLocalSyncCount((c) => Math.max(0, c - 1))
              );
            }}
            disabled={syncCooldown > 0}
            className="btn-glass flex-1 sm:flex-none flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold disabled:opacity-50"
            title="فقط پروژه‌ها و سرویس‌های همین اکانت از ریلیوی همگام می‌شود؛ هر ۵ ثانیه یک بار"
          >
            <RotateCw className={`h-3.5 w-3.5 text-sky-400 ${localSyncCount > 0 ? 'animate-spin' : ''}`} />
            <span>
              همگام‌سازی پروژه‌ها از ریلیوی
              {syncCooldown > 0 ? ` (${syncCooldown.toLocaleString('fa-IR')})` : ''}
            </span>
          </button>

          <button
            onClick={() => setIsNewProjectModalOpen(true)}
            className="btn-glass-primary flex-1 sm:flex-none flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold"
          >
            <FolderGit2 className="h-4 w-4" />
            <span>پروژه جدید</span>
          </button>
        </div>
      </div>

      {/* Projects Ribbon Bar */}
      <SlidingPill
        activeKey={selectedProjectId}
        pillClassName="rounded-xl bg-gradient-to-br from-[#d2f0a5] to-[#96c855] shadow-[inset_0_1px_0_rgba(255,255,255,0.7)]"
        className="flex items-center gap-2 overflow-x-auto pb-1 max-w-full no-scrollbar"
      >
        <span className="text-xs font-semibold text-slate-400 shrink-0">پروژه‌ها:</span>
        {allProjects.map((proj) => {
          const isSelected = selectedProjectId === proj.id;
          return (
            <button
              key={proj.id}
              data-pill-key={proj.id}
              onClick={() => setSelectedProjectId(proj.id)}
              className={`relative rounded-xl px-3 py-1.5 text-xs shrink-0 transition flex items-center gap-1.5 border btn-press ${
                isSelected
                  ? 'border-transparent text-[#16210a] font-bold'
                  : 'bg-white/[0.03] border-white/[0.1] text-slate-300 hover:border-white/25 hover:text-white font-medium'
              }`}
            >
              <span className="relative z-10">{proj.name}</span>
              <span className={`relative z-10 text-[10px] ${isSelected ? 'text-[#3d5216]/80' : 'text-slate-500'}`}>
                · ریلوی
              </span>
              {proj.volumes && proj.volumes.length > 0 && (
                <span
                  className={`relative z-10 flex items-center gap-0.5 text-[10px] font-mono tabular-nums ${
                    isSelected ? 'text-[#3d5216]/80' : 'text-slate-300'
                  }`}
                  title={`Volume ها: ${proj.volumes.map((v) => v.name).join('، ')}`}
                >
                  <HardDrive className="h-2.5 w-2.5" />
                  {proj.volumes.length}
                </span>
              )}
              <span className={`relative z-10 text-[10px] font-mono tabular-nums ${isSelected ? 'text-[#3d5216]/80' : 'text-slate-400'}`}>
                ({proj.services?.length || 0})
              </span>
            </button>
          );
        })}
      </SlidingPill>

      {/* Selected Project Detailed Info Card */}
      {selectedProject && (
        <div id="nodes-project-card" className="scroll-mt-24 rounded-[20px] glass-lite p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl border bg-sky-500/10 border-sky-400/25 text-sky-400 flex items-center justify-center shrink-0">
              <FolderGit2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-slate-100 truncate">{selectedProject.name}</h3>
                <span className="text-[11px] text-slate-400 font-medium">
                  · همگام‌سازی‌شده از ریلوی
                </span>
              </div>
              <p className="text-xs text-slate-400 truncate mt-0.5">
                {selectedProject.description || 'بدون توضیحات'} · <span className="font-mono tabular-nums text-slate-200">{selectedProject.services?.length || 0}</span> سرویس فعال
                {(selectedProject.volumes?.length || 0) > 0 && (
                  <span
                    className="text-slate-300"
                    title={selectedProject.volumes!.map((v) => v.name).join('، ')}
                  >
                    {' '}
                    · <span className="font-mono tabular-nums">{selectedProject.volumes!.length}</span> Volume
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto justify-end flex-wrap">
            <button
              onClick={onOpenDeploy}
              className="flex items-center gap-1.5 rounded-xl btn-primary-olive px-3 py-1.5 text-xs font-bold btn-press"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>افزودن سرویس</span>
            </button>

            <button
              onClick={() => {
                // Owner account of the project — in 'all' view targetAccount
                // may be a different account than the project's.
                const ownerId = selectedProject.accountId || targetAccount?.id;
                if (ownerId) {
                  if (window.confirm(`آیا از حذف پروژه "${selectedProject.name}" اطمینان دارید؟`)) {
                    deleteProject(ownerId, selectedProject.id).then((res) => {
                      if (res.success) setSelectedProjectId('all');
                    });
                  }
                }
              }}
              className="flex items-center gap-1.5 rounded-xl bg-rose-500/10 border border-rose-400/30 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 transition btn-press"
              title="حذف کامل پروژه"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>حذف پروژه</span>
            </button>
          </div>
        </div>
      )}

      {/* Search and Status Filters */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 rounded-[20px] glass-lite p-2.5 max-w-full overflow-hidden">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute right-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            type="text"
            placeholder="جستجوی نود بر اساس نام سرویس یا ایمیج..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-xl glass-input pr-9 pl-3 py-1.5 text-xs"
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full sm:w-auto rounded-xl glass-input px-2.5 py-1.5 text-xs cursor-pointer truncate"
          >
            <option value="all">همه وضعیت‌ها</option>
            <option value="healthy">آنلاین و فعال</option>
            <option value="deploying">در حال دپلوی/بیلد</option>
            <option value="stopped">متوقف شده</option>
            <option value="crashed">دارای خطا</option>
            <option value="sleeping">خواب (SLEEPING)</option>
          </select>
        </div>
      </div>

      {/* Services Cards List */}
      {filteredServices.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-white/[0.14] bg-white/[0.02] p-8 sm:p-12 text-center max-w-full">
          <div className="h-12 w-12 rounded-2xl bg-sky-500/10 border border-sky-400/25 text-sky-400 flex items-center justify-center mx-auto mb-3">
            <Server className="h-6 w-6" />
          </div>
          <h3 className="text-sm font-bold text-slate-100 mb-1">هیچ سرویسی در این نما یافت نشد</h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto mb-4">
            می‌توانید با استفاده از روش‌های رسمی API ریلوی سرویس جدید دیپلوی کنید.
          </p>
          <button
            onClick={onOpenDeploy}
            className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-white transition btn-press"
          >
            دیپلوی اولین سرویس
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 max-w-full overflow-hidden">
          {filteredServices.map((srv, idx) => {
            const parentAccount = accountById.get(srv.accountId);
            return (
              <ServiceCard
                key={srv.id}
                srv={srv}
                idx={idx}
                accountName={parentAccount?.name}
                accountColor={parentAccount?.color}
                deployState={
                  serviceDeployStates[srv.id] ||
                  (deployJob?.serviceId === srv.id ? deployJob : null)
                }
                confirmDelete={confirmDeleteId === srv.id}
                buildLogEntry={cardBuildLogs[srv.id]}
                handlers={cardHandlers}
              />
            );
          })}
        </div>
      )}

      {/* Lifecycle action toast */}
      {cardActionToast && (
        <div
          className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[2500] rounded-xl glass-modal px-4 py-2.5 text-xs font-semibold max-w-[90vw] toast-anim ${
            cardActionToast.kind === 'ok'
              ? 'border-sky-400/35 text-slate-100'
              : 'border-rose-400/40 text-rose-300'
          }`}
          role="status"
        >
          {cardActionToast.text}
        </div>
      )}

      {/* 1. Environment Variables Modal */}
      {selectedEnvService && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-3 backdrop-blur-md modal-backdrop-anim overflow-y-auto">
          <div className="w-[94vw] max-w-xl rounded-3xl glass-modal p-5 overflow-y-auto max-h-[90vh] modal-content-anim">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-4">
              <div className="flex items-center gap-2">
                <Sliders className="h-5 w-5 text-sky-400" />
                <div>
                  <h3 className="text-sm font-bold text-slate-100">متغیرهای محیطی {selectedEnvService.name}</h3>
                  <p className="text-[10px] text-slate-400 font-mono">variableUpsert & variableDelete API</p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void loadEnvVars(selectedEnvService, true)}
                  disabled={envVarsView.loading}
                  className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition disabled:opacity-50"
                  title="بازخوانی متغیرها از ریلوی"
                >
                  <RotateCw className={`h-4 w-4 ${envVarsView.loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  onClick={() => setSelectedEnvService(null)}
                  className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="کلید (مثال: DATABASE_URL)"
                  value={varKeyInput}
                  onChange={(e) => setVarKeyInput(e.target.value)}
                  className="rounded-xl glass-input px-3 py-1.5 font-mono text-xs"
                />
                <input
                  type="text"
                  placeholder="مقدار (مثال: postgres://...)"
                  value={varValInput}
                  onChange={(e) => setVarValInput(e.target.value)}
                  className="rounded-xl glass-input px-3 py-1.5 font-mono text-xs"
                />
              </div>

              <div className="flex items-center justify-between glass-well p-2.5 rounded-xl text-xs">
                <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={skipDeploysToggle}
                    onChange={(e) => setSkipDeploysToggle(e.target.checked)}
                    className="rounded accent-sky-400"
                  />
                  <span>skipDeploys (اعمال متغیر بدون ری‌استارت فوری)</span>
                </label>

                <button
                  onClick={handleAddVariable}
                  disabled={isSavingVar || !varKeyInput.trim()}
                  className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-white transition disabled:opacity-50 btn-press"
                >
                  افزودن متغیر
                </button>
              </div>

              <div className="rounded-2xl glass-well p-3 space-y-2 max-h-56 overflow-y-auto">
                <span className="text-[11px] font-bold text-slate-400 block mb-1">لیست متغیرهای فعال:</span>
                {envVarsView.error && (
                  <p className="text-xs text-rose-300 text-center py-2">
                    {envVarsView.error}
                    {displayedEnvVars ? ' (لیست قبلی نمایش داده می‌شود)' : ''}
                  </p>
                )}
                {displayedEnvVars === null ? (
                  <p className="text-xs text-slate-500 text-center py-4">
                    {envVarsView.loading ? 'در حال دریافت متغیرها از ریلوی…' : 'متغیرها دریافت نشدند.'}
                  </p>
                ) : Object.entries(displayedEnvVars).length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-4">هیچ متغیری هنوز ست نشده است.</p>
                ) : (
                  Object.entries(displayedEnvVars).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between bg-white/[0.03] p-2 rounded-xl text-xs font-mono border border-white/[0.08]">
                      <div className="truncate min-w-0 mr-2">
                        <span className="text-sky-300 font-bold">{k}</span>
                        <span className="text-slate-500 mx-1.5">=</span>
                        <span className="text-slate-200">{v}</span>
                      </div>
                      <button
                        onClick={() => handleDeleteVariable(k)}
                        className="text-slate-400 hover:text-rose-400 shrink-0 transition"
                        title="حذف متغیر"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. Domain Management Modal */}
      {selectedDomainService && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-3 backdrop-blur-md modal-backdrop-anim overflow-y-auto">
          <div className="w-[94vw] max-w-lg rounded-3xl glass-modal p-5 modal-content-anim">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-4">
              <div className="flex items-center gap-2">
                <Globe className="h-5 w-5 text-sky-400" />
                <div>
                  <h3 className="text-sm font-bold text-slate-100">مدیریت دامنه‌ها و SSL {selectedDomainService.name}</h3>
                  <p className="text-[10px] text-slate-400 font-mono">serviceDomainCreate & customDomainCreate API</p>
                </div>
              </div>
              <button
                onClick={() => { setSelectedDomainService(null); setDnsRecordsInfo(null); }}
                className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="rounded-2xl glass-well p-3.5 space-y-2.5">
                <span className="text-xs font-bold text-slate-100 block">۱. ایجاد زیردامنه رایگان (*.up.railway.app)</span>
                <div className="flex items-center gap-2">
                  <label className="text-[11px] text-slate-300 shrink-0" htmlFor="domain-target-port">پورت مقصد سرویس</label>
                  <input
                    id="domain-target-port"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={65535}
                    step={1}
                    value={Number.isFinite(targetPortInput) ? targetPortInput : ''}
                    onChange={(e) => setTargetPortInput(e.target.value === '' ? NaN : Number(e.target.value))}
                    className="w-28 rounded-xl glass-input px-3 py-1.5 font-mono text-xs text-center"
                    dir="ltr"
                  />
                  <button
                    onClick={handleCreateFreeSubdomain}
                    disabled={isCreatingDomain || !Number.isInteger(targetPortInput) || targetPortInput < 1 || targetPortInput > 65535}
                    className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-white transition disabled:opacity-50 shrink-0 btn-press"
                  >
                    ساخت زیردامنه رایگان
                  </button>
                </div>
                <p className="text-[10px] text-slate-500">پورتی که سرویس روی آن گوش می‌دهد (مثلاً ۳۰۰۰ یا ۸۰۸۰)؛ دامنه به همین پورت وصل می‌شود. همین پورت برای دامنه اختصاصی بخش ۲ هم استفاده می‌شود.</p>
              </div>

              <div className="rounded-2xl glass-well p-3.5 space-y-2.5">
                <span className="text-xs font-bold text-slate-100 block">۲. اتصال دامنه اختصاصی (Custom Domain)</span>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="مثال: api.example.com"
                    value={customDomainInput}
                    onChange={(e) => setCustomDomainInput(e.target.value)}
                    className="flex-1 rounded-xl glass-input px-3 py-1.5 font-mono text-xs"
                  />
                  <button
                    onClick={handleCreateCustomDomain}
                    disabled={isCreatingDomain || !customDomainInput.trim()}
                    className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-white transition disabled:opacity-50 shrink-0 btn-press"
                  >
                    اتصال دامنه
                  </button>
                </div>

                {dnsRecordsInfo && (
                  <div className="mt-3 bg-white/[0.03] rounded-xl p-3 border border-white/[0.08] text-[11px] font-mono space-y-1">
                    <span className="text-sky-300 font-bold block mb-1">تنظیمات CNAME در DNS Provider:</span>
                    {dnsRecordsInfo.map((r, i) => (
                      <div key={i} className="text-slate-300">
                        Type: <span className="text-slate-100">{r.type}</span> | Name: <span className="text-slate-100">{r.name}</span> | Value: <span className="text-sky-300">{r.value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-2xl glass-well p-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-bold text-slate-400">
                    دامنه‌های متصل فعال ({selectedDomainService.domains?.length || 0})
                  </span>
                  <button
                    onClick={handleRefreshDomains}
                    disabled={isRefreshingDomains}
                    className="flex items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.03] px-2 py-1 text-[10px] text-slate-300 hover:text-white hover:border-white/25 transition disabled:opacity-50"
                    title="بازخوانی دامنه‌ها از ریلوی"
                  >
                    <RotateCw className={`h-3 w-3 ${isRefreshingDomains ? 'animate-spin' : ''}`} />
                    بروزرسانی
                  </button>
                </div>

                {domainError && (
                  <div className="mb-2 rounded-xl bg-rose-500/10 border border-rose-400/35 p-2 text-[11px] text-rose-300">
                    {domainError}
                  </div>
                )}

                {!selectedDomainService.domains?.length && !isRefreshingDomains && (
                  <p className="text-[11px] text-slate-500 py-2 text-center">
                    دامنه‌ای روی این سرویس ثبت نشده است.
                  </p>
                )}

                {selectedDomainService.domains?.map((d) => {
                  const entry = typeof d === 'string' ? null : d;
                  const label = domainLabel(d);
                  return (
                    <div
                      key={entry?.id || label}
                      className="flex items-center justify-between gap-2 text-xs font-mono bg-white/[0.03] p-2 rounded-xl border border-white/[0.08] mb-1"
                    >
                      <div className="min-w-0 flex-1">
                        <a
                          href={`https://${label}`}
                          target="_blank"
                          rel="noreferrer"
                          className="block truncate text-sky-300 hover:underline"
                        >
                          {label}
                        </a>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-slate-400">
                          <span>{entry?.kind === 'custom' ? 'Custom' : 'Railway'}</span>
                          {entry?.targetPort ? (
                            <span>· port {entry.targetPort}</span>
                          ) : null}
                        </div>
                      </div>
                      {entry?.id && (
                        <button
                          onClick={() => handleDeleteDomain(entry)}
                          disabled={isCreatingDomain}
                          className="shrink-0 rounded-lg border border-rose-400/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20 transition disabled:opacity-50"
                          title="حذف دامنه از ریلوی"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Build & Run Config Modal */}
      {selectedBuildConfigService && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-3 backdrop-blur-md modal-backdrop-anim overflow-y-auto">
          <div className="w-[94vw] max-w-lg rounded-3xl glass-modal p-5 overflow-y-auto max-h-[90vh] modal-content-anim">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-4">
              <div className="flex items-center gap-2">
                <Wrench className="h-5 w-5 text-sky-400" />
                <div>
                  <h3 className="text-sm font-bold text-slate-100">تنظیمات بیلد و اجرای {selectedBuildConfigService.name}</h3>
                  <p className="text-[10px] text-slate-400 font-mono">serviceInstanceUpdate API</p>
                </div>
              </div>
              <button
                onClick={() => setSelectedBuildConfigService(null)}
                className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {buildConfigLoading && (
                <div className="rounded-xl border border-sky-400/20 bg-sky-500/10 px-3 py-2 text-sky-200">
                  در حال خواندن تنظیمات فعلی سرویس از ریلوی…
                </div>
              )}
              {buildConfigError && (
                <div className="rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-rose-200">
                  {buildConfigError}
                </div>
              )}
              <div>
                <label className="block text-slate-300 font-medium mb-1">انتخاب موتور بیلد (Builder)</label>
                <select
                  value={builder}
                  onChange={(e) => setBuilder(e.target.value)}
                  className="w-full rounded-xl glass-input px-3 py-2 font-mono"
                >
                  <option value="">پیش‌فرض (Railway خودش انتخاب می‌کند)</option>
                  <option value="NIXPACKS">NIXPACKS (توصیه شده)</option>
                  <option value="RAILPACK">RAILPACK</option>
                  <option value="DOCKERFILE">DOCKERFILE</option>
                  <option value="HEROKU">HEROKU BUILDPACKS</option>
                  <option value="PAKETO">PAKETO</option>
                  {builder && !['NIXPACKS', 'RAILPACK', 'DOCKERFILE', 'HEROKU', 'PAKETO'].includes(builder) && (
                    <option value={builder}>{builder}</option>
                  )}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">دستور بیلد (Build Command)</label>
                  <input
                    type="text"
                    value={buildCommand}
                    onChange={(e) => setBuildCommand(e.target.value)}
                    placeholder="خالی = پیش‌فرض Railway"
                    className="w-full rounded-xl glass-input px-3 py-2 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">دستور اجرا (Start Command)</label>
                  <input
                    type="text"
                    value={startCommand}
                    onChange={(e) => setStartCommand(e.target.value)}
                    placeholder="خالی = پیش‌فرض Railway"
                    className="w-full rounded-xl glass-input px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">مسیر Healthcheck</label>
                  <input
                    type="text"
                    value={healthcheckPath}
                    onChange={(e) => setHealthcheckPath(e.target.value)}
                    placeholder="خالی = بدون Healthcheck"
                    className="w-full rounded-xl glass-input px-3 py-2 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Root Directory (Monorepo)</label>
                  <input
                    type="text"
                    value={rootDirectory}
                    onChange={(e) => setRootDirectory(e.target.value)}
                    placeholder="apps/web"
                    className="w-full rounded-xl glass-input px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-white/[0.08]">
                <button
                  onClick={() => setSelectedBuildConfigService(null)}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.03] px-3.5 py-1.5 text-slate-300 hover:text-white transition"
                >
                  انصراف
                </button>
                <button
                  onClick={handleSaveInstanceConfig}
                  disabled={isSavingConfig || buildConfigLoading || !loadedBuildConfigRef.current}
                  className="rounded-xl bg-slate-100 px-4 py-1.5 font-bold text-slate-950 hover:bg-white transition disabled:opacity-50 btn-press"
                >
                  {buildConfigLoading ? 'در حال خواندن…' : isSavingConfig ? 'در حال ذخیره…' : 'ذخیره تنظیمات بیلد'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4. Persistent Volume Modal */}
      {selectedVolumeService && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-3 backdrop-blur-md modal-backdrop-anim overflow-y-auto">
          <div className="w-[94vw] max-w-lg rounded-3xl glass-modal p-5 modal-content-anim max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-4">
              <div className="flex items-center gap-2">
                <HardDrive className="h-5 w-5 text-sky-400" />
                <h3 className="text-sm font-bold text-slate-100">ایجاد دیسک پایدار Volume</h3>
              </div>
              <button
                onClick={() => { setSelectedVolumeService(null); setVolumeProjectId(null); }}
                className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 text-xs">
              <div>
                <label className="block text-slate-300 font-medium mb-1">مسیر Mount Path روی کانتینر</label>
                <input
                  type="text"
                  value={mountPathInput}
                  onChange={(e) => setMountPathInput(e.target.value)}
                  placeholder="/app/data"
                  className="w-full rounded-xl glass-input px-3 py-2 font-mono"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  پیش‌فرض <span className="font-mono text-slate-200">/app/data</span> — باید با مسیری که اپ
                  رویش می‌نویسد یکی باشد (مثلاً <span className="font-mono text-slate-200">/data</span> یا{' '}
                  <span className="font-mono text-slate-200">/var/lib/app</span>).
                </p>
              </div>

            {/* Project volumes live here now (moved from the project
                header): list, live status and delete, next to adding. */}
            <div className="border-t border-white/[0.08] pt-3">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-[11px] font-bold text-slate-200">
                  Volumeهای پروژه{volumeProject ? ` ${volumeProject.name}` : ''}
                  {volumeRows.length > 0 ? ` (${volumeRows.length.toLocaleString('fa-IR')})` : ''}
                </h4>
                <button
                  onClick={async () => {
                    if (volumeProject) await loadVolumeInstances(volumeProject);
                    const acc = volumeProject
                      ? accounts.find((a) => a.id === volumeProject.accountId) || targetAccount
                      : targetAccount;
                    if (acc) await syncAccountProjects(acc.id, { trailing: true });
                  }}
                  title="تازه‌سازی وضعیت Volume از ریلوی"
                  className="rounded-lg border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
                >
                  <RotateCw className={`h-3.5 w-3.5 ${isLoadingInstances ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <p className="text-[10px] text-slate-400 mb-2">حذف Volume = پاک شدن کل داده‌های روی دیسک</p>
          {volumeError && (
            <div className="mb-3 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
              {volumeError}
            </div>
          )}

          {instancesError && (
            <div className="mb-3 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
              {instancesError} — وضعیت از روی لیست پروژه نمایش داده می‌شود.
            </div>
          )}

          {isLoadingInstances && volumeRows.length === 0 ? (
            <div className="rounded-2xl glass-well px-4 py-8 text-center text-xs text-slate-400">
              در حال دریافت وضعیت Volume از ریلوی...
            </div>
          ) : volumeRows.length === 0 ? (
            <div className="rounded-2xl glass-well px-4 py-8 text-center text-xs text-slate-500">
              Volume فعالی در این پروژه نیست.
            </div>
          ) : (
            <>
              {volumeRows.some((r) => r.isPendingDeletion) && (
                <div className="mb-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[10px] leading-relaxed text-amber-200">
                  ریلوی حذف را نرم انجام می‌دهد: رکوردِ حذف‌شده تا ۴۸ ساعت دیده می‌شود و بعد از تاریخ
                  مندرج برای همیشه پاک می‌شود.
                </div>
              )}

              <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-0.5">
                {volumeRows.map((vol) => {
                  const isConfirming = confirmDeleteVolumeId === vol.id;
                  const pending = !!vol.isPendingDeletion;
                  const badge = volumeStatusBadge(vol);
                  const purgeDate = pending && vol.deletedAt
                    ? new Date(vol.deletedAt).toLocaleDateString('fa-IR')
                    : null;
                  return (
                    <div
                      key={vol.id}
                      className="rounded-xl glass-well px-3 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-slate-100 truncate">{vol.name}</span>
                            <span
                              className={`shrink-0 rounded border px-1.5 py-px text-[9px] font-semibold ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <div className="truncate text-[10px] text-slate-500 font-mono" dir="ltr">
                            {vol.id}
                          </div>
                        </div>

                        <button
                          onClick={() => {
                            if (isConfirming) {
                              void handleDeleteVolume(vol.id);
                              return;
                            }
                            setConfirmDeleteVolumeId(vol.id);
                            setTimeout(
                              () => setConfirmDeleteVolumeId((cur) => (cur === vol.id ? null : cur)),
                              3000
                            );
                          }}
                          disabled={isDeletingVolume || pending}
                          className={
                            isConfirming
                              ? 'shrink-0 rounded-lg border border-rose-400/60 bg-rose-500/20 px-2.5 py-1.5 text-[11px] font-bold text-rose-200 transition'
                              : 'shrink-0 rounded-lg border border-white/[0.12] px-2 py-1.5 text-slate-400 hover:border-rose-400/45 hover:text-rose-400 transition disabled:opacity-40'
                          }
                          title={
                            pending
                              ? 'قبلاً در صف حذف است — تا ۴۸ ساعت دیگر پاک می‌شود'
                              : isConfirming
                                ? 'کلیک دوباره = حذف قطعی Volume و همه داده‌هایش'
                                : 'حذف Volume (volumeDelete)'
                          }
                        >
                          {isConfirming ? (
                            'حذف قطعی؟'
                          ) : isDeletingVolume ? (
                            <RotateCw className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-400 font-mono">
                        {vol.mountPath && (
                          <span dir="ltr">
                            {vol.mountPath}
                          </span>
                        )}
                        {typeof vol.sizeMB === 'number' && (
                          <span dir="ltr" className="tabular-nums">
                            {vol.currentSizeMB ?? 0}MB / {vol.sizeMB}MB
                          </span>
                        )}
                        {vol.region && <span dir="ltr">{vol.region}</span>}
                        {purgeDate && <span className="font-sans">حذف نهایی: {purgeDate}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
            </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.08]">
                <button
                  onClick={() => { setSelectedVolumeService(null); setVolumeProjectId(null); }}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.03] px-3.5 py-1.5 text-slate-300 hover:text-white transition"
                >
                  انصراف
                </button>
                <button
                  onClick={handleCreateVolumeSubmit}
                  disabled={isCreatingVolume}
                  className="rounded-xl bg-slate-100 px-4 py-1.5 font-bold text-slate-950 hover:bg-white transition btn-press"
                >
                  ایجاد دیسک Volume
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4b. Manual source update */}
      {sourceUpdateService && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-3 backdrop-blur-md modal-backdrop-anim overflow-y-auto">
          <div className="w-[96vw] max-w-lg rounded-3xl glass-modal p-4 sm:p-5 max-h-[90vh] overflow-y-auto modal-content-anim">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-3 mb-3">
              <div className="flex items-center gap-2 min-w-0">
                <DownloadCloud className="h-5 w-5 text-sky-400 shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-100 truncate">آپدیت سورس {sourceUpdateService.name}</h3>
                  <p className="text-[10px] text-slate-400">
                    این سرویس با آپلود دستی ساخته شده؛ برای به‌روزرسانی، سورس جدید را انتخاب کنید.
                  </p>
                </div>
              </div>
              <button
                onClick={() => { setSourceUpdateService(null); setUpdateSourceEntries(null); setUpdateSourceLabel(''); }}
                className="rounded-lg border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-1.5 rounded-xl glass-well p-1">
                <button
                  type="button"
                  onClick={() => setUpdateSourceMode('folder')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] font-medium transition ${
                    updateSourceMode === 'folder' ? 'bg-slate-100 text-slate-950 font-bold' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <FolderGit2 className="h-3.5 w-3.5" />
                  <span>انتخاب پوشه</span>
                </button>
                <button
                  type="button"
                  onClick={() => setUpdateSourceMode('zip')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] font-medium transition ${
                    updateSourceMode === 'zip' ? 'bg-slate-100 text-slate-950 font-bold' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>فایل zip</span>
                </button>
              </div>

              <input
                ref={updateFolderRef}
                type="file"
                className="hidden"
                webkitdirectory=""
                directory=""
                multiple
                onChange={(e) => {
                  const files = e.target.files;
                  if (files && files.length > 0) handleUpdateSourceSelection('directory', files);
                  e.target.value = '';
                }}
              />
              <input
                ref={updateZipRef}
                type="file"
                className="hidden"
                accept=".zip,application/zip"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleUpdateSourceSelection('zip', undefined, file);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                onClick={() =>
                  updateSourceMode === 'folder' ? updateFolderRef.current?.click() : updateZipRef.current?.click()
                }
                className="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.2] bg-white/[0.02] px-3 py-4 text-xs text-slate-300 hover:border-sky-400/50 hover:text-white transition"
              >
                {updateSourceEntries ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    <span className="truncate" dir="ltr">
                      {updateSourceLabel || 'سورس انتخاب شد'}
                    </span>
                  </>
                ) : (
                  <>
                    <DownloadCloud className="h-4 w-4 text-sky-400" />
                    <span>{updateSourceMode === 'folder' ? 'انتخاب پوشه پروژه' : 'انتخاب فایل zip'}</span>
                  </>
                )}
              </button>

              {updateSourceEntries && (
                <div className="text-[10px] text-slate-400 text-center font-mono tabular-nums">
                  {updateSourceEntries.filter((e) => !e.directory).length.toLocaleString('fa-IR')} فایل ·{' '}
                  {formatBytes(updateSourceEntries.reduce((s, e) => s + (e.data ? e.data.length : 0), 0))}
                </div>
              )}

              {updateSourceEntries &&
                !updateProgress &&
                (() => {
                  const bytes = updateSourceEntries.reduce(
                    (sum, e) => sum + (e.data ? e.data.length : 0),
                    0
                  );
                  const count = updateSourceEntries.filter((e) => !e.directory).length;
                  return bytes > LARGE_SOURCE_WARN_BYTES || count > MANY_FILES_WARN_COUNT ? (
                    <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 border border-amber-400/30 p-2.5 text-[11px] text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">
                        سورس بزرگی انتخاب شده ({formatBytes(bytes)} · {count.toLocaleString('fa-IR')} فایل).
                        آپلود بسته به سرعت اینترنت ممکن است چند دقیقه طول بکشد؛ سقف مجاز سورس{' '}
                        {formatBytes(MAX_SOURCE_BYTES)} است.
                      </span>
                    </div>
                  ) : null;
                })()}

              {updateProgress && (
                <UploadProgressBar
                  progress={updateProgress}
                  onCancel={
                    updateProgress.stage === 'building'
                      ? undefined
                      : () => updateAbortRef.current?.abort()
                  }
                />
              )}

              {Object.keys(updateVars).length > 0 && (
                <div className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-100">
                      {Object.keys(updateVars).length.toLocaleString('fa-IR')} متغیر محیطی
                      {updateDetectedEnv.fileName && (
                        <>
                          {' '}
                          (از{' '}
                          <span className="font-mono" dir="ltr">
                            {updateDetectedEnv.fileName}
                          </span>
                          )
                        </>
                      )}
                    </span>
                    {updateDetectedEnv.fileName && (
                      <button
                        type="button"
                        onClick={() => setEnvFromFileEnabled((v) => !v)}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold border transition ${
                          envFromFileEnabled
                            ? 'border-slate-100 bg-slate-100 text-slate-950'
                            : 'border-white/[0.12] bg-white/[0.04] text-slate-400'
                        }`}
                      >
                        {envFromFileEnabled ? 'اعمال می‌شود' : 'اعمال نشود'}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                    {Object.entries(updateVars).map(([key, value]) => (
                      <span
                        key={key}
                        title={`${key}=${value}`}
                        className="rounded-md bg-black/50 border border-white/[0.08] px-1.5 py-0.5 font-mono text-[9px] text-slate-200"
                        dir="ltr"
                      >
                        {key}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {updateSourceError && (
                <div className="flex items-start gap-2 rounded-xl bg-rose-500/10 border border-rose-400/35 p-2.5 text-[11px] text-rose-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span className="whitespace-pre-wrap break-words leading-relaxed">{updateSourceError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.08]">
                <button
                  onClick={() => {
                    if (updateProgress) {
                      updateAbortRef.current?.abort();
                      return;
                    }
                    setSourceUpdateService(null);
                    setUpdateSourceEntries(null);
                    setUpdateSourceLabel('');
                  }}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.03] px-3.5 py-1.5 text-slate-300 hover:text-white transition"
                >
                  {updateProgress ? 'لغو آپلود' : 'انصراف'}
                </button>
                <button
                  onClick={handleUpdateSourceSubmit}
                  disabled={isUpdatingSource || !updateSourceEntries || Boolean(updateProgress)}
                  className="rounded-xl bg-slate-100 px-4 py-1.5 font-bold text-slate-950 hover:bg-white transition disabled:opacity-50 flex items-center gap-1.5 btn-press"
                >
                  {isUpdatingSource && <RotateCw className="h-3.5 w-3.5 animate-spin" />}
                  آپلود و دیپلوی مجدد
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 5. Deploy Logs Modal */}
      {selectedLogService && (() => {
        const liveLogService =
          allServices.find((srv) => srv.id === selectedLogService.id) || selectedLogService;
        return (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-3 backdrop-blur-md modal-backdrop-anim overflow-y-auto">
          <div className="w-[94vw] max-w-3xl rounded-3xl glass-modal p-4 sm:p-5 flex flex-col max-h-[85vh] modal-content-anim">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-3 mb-3">
              <div className="flex items-center gap-2 min-w-0">
                <Terminal className="h-5 w-5 text-sky-400 shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-100 truncate">
                    لاگ‌های {logSource === 'build' ? 'بیلد' : 'اجرای'} دیپلوی {liveLogService.name}
                  </h3>
                  <p className="text-[10px] text-slate-400 font-mono truncate" dir="ltr">
                    {liveLogService.latestDeploymentId || 'no deployment'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`text-[10px] font-mono font-semibold ${railStatusColor(liveLogService)}`}
                >
                  {liveLogService.deploymentStatus || 'نامشخص'}
                </span>
                <button
                  onClick={() => loadDeployLogs(liveLogService)}
                  disabled={isLoadingLogs}
                  title="تازه‌سازی لاگ"
                  className="rounded-lg border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:border-white/25 transition disabled:opacity-50"
                >
                  <RotateCw className={`h-3.5 w-3.5 ${isLoadingLogs ? 'animate-spin' : ''}`} />
                </button>
                <button
                  onClick={() => setSelectedLogService(null)}
                  title="بستن"
                  className="rounded-lg border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:border-white/25 transition"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div
              ref={logsScrollRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                logsNearBottomRef.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
              className="flex-1 min-h-0 overflow-y-auto rounded-2xl glass-well p-3 font-mono text-[11px] space-y-1"
            >
              {isLoadingLogs ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  در حال دریافت لاگ از ریلوی...
                </div>
              ) : logsError ? (
                <div className="py-10 text-center text-xs text-amber-300 px-4 leading-relaxed">
                  {logsError}
                </div>
              ) : deployLogs.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  لاگی برای این استقرار برگردانده نشد.
                </div>
              ) : (
                deployLogs.map((log: any, i: number) => (
                  <div key={i} className="flex items-start gap-2 leading-relaxed">
                    <span className="shrink-0 select-none text-slate-500 tabular-nums">
                      {deployLogTime(log?.timestamp)}
                    </span>
                    <span
                      className={`w-[54px] shrink-0 text-[9px] font-bold uppercase pt-[3px] ${deployLogSeverityClass(
                        log?.severity
                      )}`}
                    >
                      {log?.severity || ''}
                    </span>
                    <span className="min-w-0 whitespace-pre-wrap break-all text-slate-200">
                      {log?.message ?? ''}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* New Project Modal */}
      {isNewProjectModalOpen && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#050811]/55 p-3 backdrop-blur-md modal-backdrop-anim overflow-y-auto">
          <div className="w-[92vw] max-w-md rounded-3xl glass-modal p-5 modal-content-anim">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 mb-4">
              <div className="flex items-center gap-2">
                <FolderGit2 className="h-5 w-5 text-sky-400" />
                <h3 className="text-sm font-bold text-slate-100">ایجاد پروژه جدید در Railway</h3>
              </div>
              <button
                onClick={() => setIsNewProjectModalOpen(false)}
                className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.08] transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateProjectSubmit} className="space-y-3.5">
              {targetAccount?.projectLimit != null && (
                <div className="flex items-center justify-between rounded-xl glass-well px-3 py-2 text-[11px]">
                  <span className="text-slate-400">سقف پروژه این پلن</span>
                  <span className={`font-mono tabular-nums font-semibold ${atProjectLimit ? 'text-rose-400' : 'text-slate-100'}`}>
                    {liveProjectsCount} از {targetAccount.projectLimit}
                    {targetAccount.isTrialing ? ' (Trial)' : ''}
                  </span>
                </div>
              )}

              {atProjectLimit && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>
                    این اکانت به سقف پروژه پلن
                    {targetAccount.isTrialing ? ' تریال' : ' خود'} رسیده است. برای ساخت پروژه بیشتر باید پلن را ارتقا دهید.
                  </span>
                </div>
              )}

              {createProjectError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{createProjectError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  نام پروژه <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  placeholder="مثال: Production Telegram Bots"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  className="w-full rounded-xl glass-input px-3 py-2 text-xs"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  توضیحات (اختیاری)
                </label>
                <input
                  type="text"
                  placeholder="پروژه مدیریت رباتها و سرورهای بکاند"
                  value={newProjectDesc}
                  onChange={(e) => setNewProjectDesc(e.target.value)}
                  className="w-full rounded-xl glass-input px-3 py-2 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setIsNewProjectModalOpen(false)}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.03] px-3.5 py-1.5 text-xs text-slate-300 hover:text-white transition"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={isCreatingProject || atProjectLimit}
                  className="flex items-center gap-1.5 rounded-xl bg-slate-100 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-white transition disabled:opacity-50 disabled:cursor-not-allowed btn-press"
                >
                  {isCreatingProject ? (
                    <>
                      <RotateCw className="h-3.5 w-3.5 animate-spin" />
                      در حال ساخت پروژه...
                    </>
                  ) : (
                    <>
                      <Plus className="h-3.5 w-3.5" />
                      ساخت پروژه
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};
