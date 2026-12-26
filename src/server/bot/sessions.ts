/** Per-chat session state for the Telegram bot.
 *
 *  Keeps:
 *  - callback_data ref table (short id → real Railway id + params)
 *  - awaiting-text state machine (token, repo, var name/value, ...)
 *  - last screen for /cancel and back navigation
 *
 *  All in-memory; restarts reset conversations but not persisted config. */

export interface CallbackRef {
  kind: string;
  id?: string;
  accountId?: string;
  projectId?: string;
  serviceId?: string;
  environmentId?: string;
  deploymentId?: string;
  volumeId?: string;
  domainId?: string;
  domainKind?: 'service' | 'custom';
  page?: number;
  extra?: Record<string, string>;
}

export interface AwaitingInput {
  kind:
    | 'account-token'
    | 'project-name'
    | 'env-name'
    | 'service-name'
    | 'github-repo'
    | 'github-branch'
    | 'image-name'
    | 'compose-file'
    | 'source-tar'
    | 'var-name'
    | 'var-value'
    | 'domain-custom'
    | 'domain-port'
    | 'volume-mount'
    | 'setting-build'
    | 'setting-start'
    | 'setting-root'
    | 'setting-health'
    | 'setting-builder'
    | 'setting-admin-add'
    | 'setting-monitor-interval'
    | 'setting-credit-threshold'
    | 'backup-json';
  payload?: Record<string, string>;
  messageId?: number;
}

/** Which project / service the chat is currently looking at — lets paged
 *  screens (project services, service detail) stay scoped without encoding
 *  long ids into callback_data. */
export interface ViewContext {
  projectId?: string;
  serviceRef?: { accountId: string; projectId: string; serviceId: string; environmentId?: string };
}

export interface ChatSession {
  refs: Map<string, CallbackRef>;
  refSeq: number;
  awaiting: AwaitingInput | null;
  lastScreen?: string;
  confirmPending?: {
    action: string;
    params: Record<string, string>;
    expiresAt: number;
    messageId?: number;
  };
  selectedAccountId?: string;
  view?: ViewContext;
  /** Last activity, for the idle TTL sweep. Refreshed on every access so an
   *  active flow never expires mid-use. */
  lastActivityAt: number;
}

const sessions = new Map<number, ChatSession>();
const MAX_REFS = 500;
/** Idle sessions are dropped after 24h and the map is capped, evicting the
 *  least-recently-active chat. Previously sessions were never deleted, so
 *  every chat that ever touched the bot (admins only, but still) stayed in
 *  memory for the life of the process. */
export const SESSION_IDLE_TTL_MS = 24 * 60 * 60_000;
const MAX_SESSIONS = 1000;

function touch(chatId: number, s: ChatSession): void {
  s.lastActivityAt = Date.now();
  // Re-insert so map order is least-recently-active first (eviction order).
  sessions.delete(chatId);
  sessions.set(chatId, s);
}

export function getSession(chatId: number): ChatSession {
  let s = sessions.get(chatId);
  if (!s) {
    s = { refs: new Map(), refSeq: 0, awaiting: null, lastActivityAt: Date.now() };
    sessions.set(chatId, s);
    while (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined || oldest === chatId) break;
      sessions.delete(oldest);
    }
    return s;
  }
  touch(chatId, s);
  return s;
}

/** Drop sessions idle past the TTL. Returns how many were removed. */
export function sweepIdleSessions(now = Date.now()): number {
  let removed = 0;
  for (const [chatId, s] of sessions) {
    if (now - s.lastActivityAt > SESSION_IDLE_TTL_MS) {
      sessions.delete(chatId);
      removed++;
    }
  }
  return removed;
}

export function sessionCount(): number {
  return sessions.size;
}

const sweepTimer = setInterval(() => sweepIdleSessions(), 60 * 60_000);
sweepTimer.unref?.();

function peek(chatId: number): ChatSession | undefined {
  const s = sessions.get(chatId);
  if (s) touch(chatId, s);
  return s;
}

export function setSelectedAccount(chatId: number, accountId: string | null): void {
  const s = getSession(chatId);
  s.selectedAccountId = accountId || undefined;
  // Switching account invalidates any project/service the chat was looking at.
  s.view = undefined;
}

export function getSelectedAccount(chatId: number): string | undefined {
  return peek(chatId)?.selectedAccountId;
}

export function clearSelectedAccount(chatId: number): void {
  const s = getSession(chatId);
  if (s) {
    s.selectedAccountId = undefined;
    s.view = undefined;
  }
}

export function setViewProject(chatId: number, projectId: string | null): void {
  const s = getSession(chatId);
  s.view = projectId ? { projectId } : undefined;
}

export function setViewService(
  chatId: number,
  ref: ViewContext['serviceRef'] | null
): void {
  const s = getSession(chatId);
  if (!ref) {
    s.view = s.view?.projectId ? { projectId: s.view.projectId } : undefined;
    return;
  }
  s.view = { projectId: ref.projectId, serviceRef: ref };
}

export function getViewProject(chatId: number): string | undefined {
  return peek(chatId)?.view?.projectId;
}

export function getViewService(chatId: number): ViewContext['serviceRef'] | undefined {
  return peek(chatId)?.view?.serviceRef;
}

export function registerRef(chatId: number, ref: CallbackRef): string {
  const s = getSession(chatId);
  if (s.refs.size >= MAX_REFS) {
    const first = s.refs.keys().next().value;
    if (first !== undefined) s.refs.delete(first);
  }
  const key = `${ref.kind[0]}:${++s.refSeq}`;
  s.refs.set(key, ref);
  return key;
}

export function resolveRef(chatId: number, key: string): CallbackRef | null {
  const s = peek(chatId);
  return s?.refs.get(key) || null;
}

export function setAwaiting(chatId: number, awaiting: AwaitingInput | null): void {
  const s = getSession(chatId);
  s.awaiting = awaiting;
}

export function getAwaiting(chatId: number): AwaitingInput | null {
  return peek(chatId)?.awaiting || null;
}

export function setConfirmPending(
  chatId: number,
  pending: ChatSession['confirmPending'] | null
): void {
  const s = getSession(chatId);
  s.confirmPending = pending || undefined;
}

export function getConfirmPending(chatId: number): ChatSession['confirmPending'] | null {
  const p = peek(chatId)?.confirmPending;
  if (!p) return null;
  if (Date.now() > p.expiresAt) {
    sessions.get(chatId)!.confirmPending = undefined;
    return null;
  }
  return p;
}

export function setLastScreen(chatId: number, screen: string): void {
  getSession(chatId).lastScreen = screen;
}

export function getLastScreen(chatId: number): string | undefined {
  return peek(chatId)?.lastScreen;
}