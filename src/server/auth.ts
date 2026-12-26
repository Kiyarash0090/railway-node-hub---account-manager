import { scrypt, randomBytes, timingSafeEqual, createHmac } from 'crypto';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import type { Express, NextFunction, Request, Response } from 'express';

const SESSION_COOKIE = 'hub_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface Credentials {
  username: string;
  passwordHash: string;
  salt: string;
  createdAt: string;
  /** Random HMAC signing secret, persisted with the credentials (same file,
   *  same volume) so tokens survive restarts/redeploys. Absent in auth.json
   *  files written before Phase 5 — generated and persisted on first use.
   *  Older builds ignore the extra field, so rollback stays safe. */
  sessionSecret?: string;
}

interface TokenPayload {
  u: string;
  exp: number;
  rnd: string;
}

/** Revoked (logged-out / rotated) tokens. HMAC tokens are self-contained, so
 *  revocation needs this denylist — but bounded: an LRU capped at 2000
 *  entries evicting the OLDEST revocation. The previous implementation
 *  cleared the whole set past 2000, resurrecting every revoked token at
 *  once. Entries also carry the token's own expiry so dead revocations can
 *  be pruned instead of occupying the budget. */
const MAX_REVOKED_TOKENS = 2000;
const revokedTokens = new Map<string, number>();

export function revokedTokenCount(): number {
  return revokedTokens.size;
}

/** Per-IP login failure limiter: 10 failures per 15 minutes → 429 until the
 *  oldest failure leaves the window. A successful login resets the IP.
 *  In-memory and bounded (oldest IPs evicted past the cap); a restart resets
 *  it, which is the safe direction for the legitimate owner. */
export class LoginRateLimiter {
  private failures = new Map<string, number[]>();

  constructor(
    private readonly maxFailures = 10,
    private readonly windowMs = 15 * 60_000,
    private readonly maxIps = 10_000
  ) {}

  /** Seconds until this IP may try again, or 0 if it may try now. */
  retryAfterSeconds(ip: string, now = Date.now()): number {
    const list = this.prune(ip, now);
    if (!list || list.length < this.maxFailures) return 0;
    return Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000));
  }

  recordFailure(ip: string, now = Date.now()): void {
    const list = this.prune(ip, now) ?? [];
    list.push(now);
    // Keep only the newest maxFailures stamps: older ones can no longer
    // affect the window math once this many newer failures exist.
    this.failures.set(ip, list.slice(-this.maxFailures));
    while (this.failures.size > this.maxIps) {
      const oldest = this.failures.keys().next().value;
      if (oldest === undefined) break;
      this.failures.delete(oldest);
    }
  }

  recordSuccess(ip: string): void {
    this.failures.delete(ip);
  }

  get size(): number {
    return this.failures.size;
  }

  private prune(ip: string, now: number): number[] | null {
    const list = this.failures.get(ip);
    if (!list) return null;
    const kept = list.filter((t) => now - t < this.windowMs);
    if (kept.length === 0) {
      this.failures.delete(ip);
      return null;
    }
    if (kept.length !== list.length) this.failures.set(ip, kept);
    return kept;
  }
}

const loginRateLimiter = new LoginRateLimiter();

export function authFilePath(): string {
  return process.env.AUTH_FILE_PATH || path.resolve(process.cwd(), 'data', 'auth.json');
}

// Credentials cache: authGuard runs on every /api request and used to do a
// synchronous disk read + JSON.parse of auth.json each time (getSecretKey).
// Single-process deployment, so cache in-process and invalidate on the only
// two writers (setup, change-password). External edits to auth.json while
// the process runs are not picked up until restart.
let credCache: Credentials | null = null;
let credLoadedForPath: string | null = null;

function readCredentials(): Credentials | null {
  const file = authFilePath();
  if (credLoadedForPath === file) return credCache;
  credLoadedForPath = file;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    credCache =
      data?.username && data?.passwordHash && data?.salt ? (data as Credentials) : null;
  } catch {
    credCache = null;
  }
  return credCache;
}

function cacheCredentials(cred: Credentials): void {
  credCache = cred;
  credLoadedForPath = authFilePath();
}

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: string,
  keylen: number
) => Promise<Buffer>;

/** Async scrypt: the sync version blocked the event loop ~50-100ms per login
 *  attempt (stalling sync polls and bot updates). Same parameters and hex
 *  format as before, so existing stored hashes verify unchanged. */
async function hashPassword(password: string, salt: string): Promise<string> {
  return (await scryptAsync(password, salt, 64)).toString('hex');
}

async function verifyPassword(password: string, cred: Credentials): Promise<boolean> {
  const hash = await hashPassword(password, cred.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(cred.passwordHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Signing keys accepted for verification, newest first. The persisted
 *  random secret is what new tokens are signed with; the credential-derived
 *  key is still accepted so sessions issued before Phase 5 (7-day TTL) keep
 *  working across the upgrade. Before setup completes there is NO key and no
 *  token verifies — previously a hardcoded fallback secret meant anyone
 *  could forge a valid token for a not-yet-set-up install. */
function getSecretKeys(): string[] {
  const cred = readCredentials();
  if (!cred) return [];
  const keys: string[] = [];
  const persisted = ensureSessionSecret(cred);
  if (persisted) keys.push(persisted);
  keys.push(`${cred.username}:${cred.passwordHash}:${cred.salt}`);
  return keys;
}

/** Returns the persisted random signing secret, generating and writing it
 *  into auth.json on first use for pre-Phase-5 files. If the write fails
 *  (read-only volume), returns null and issuance falls back to the
 *  credential-derived key — login must never break over this. */
function ensureSessionSecret(cred: Credentials): string | null {
  if (cred.sessionSecret) return cred.sessionSecret;
  const secret = randomBytes(32).toString('hex');
  const updated: Credentials = { ...cred, sessionSecret: secret };
  try {
    fs.writeFileSync(authFilePath(), JSON.stringify(updated, null, 2), { mode: 0o600 });
    cacheCredentials(updated);
    return secret;
  } catch {
    return null;
  }
}

function createSignedToken(username: string): string {
  const keys = getSecretKeys();
  if (keys.length === 0) {
    // Only reachable if called before setup; every route creates/loads
    // credentials first, so this is a programming error, not a user state.
    throw new Error('Cannot issue a session token before setup');
  }
  const payload: TokenPayload = {
    u: username,
    exp: Date.now() + SESSION_TTL_MS,
    rnd: randomBytes(16).toString('hex'),
  };
  const payloadStr = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', keys[0]).update(payloadStr).digest('base64url');
  return `${payloadStr}.${signature}`;
}

export function revokeToken(token: string): void {
  // Record the token's own expiry when parseable so the entry can be pruned
  // once the token would be rejected as expired anyway.
  let expiresAt = Date.now() + SESSION_TTL_MS;
  try {
    const payload: TokenPayload = JSON.parse(
      Buffer.from(token.slice(0, token.indexOf('.')), 'base64url').toString('utf8')
    );
    if (typeof payload?.exp === 'number') expiresAt = payload.exp;
  } catch {
    // Unparseable token: keep the default retention.
  }
  revokedTokens.delete(token);
  revokedTokens.set(token, expiresAt);
  const now = Date.now();
  for (const [t, exp] of revokedTokens) {
    if (exp <= now) revokedTokens.delete(t);
  }
  while (revokedTokens.size > MAX_REVOKED_TOKENS) {
    const oldest = revokedTokens.keys().next().value;
    if (oldest === undefined) break;
    revokedTokens.delete(oldest);
  }
}

export function verifySessionToken(token: string): string | null {
  if (!token || typeof token !== 'string') return null;
  if (revokedTokens.has(token)) return null;

  // HMAC-signed tokens are self-contained; there is no server-side session
  // table to consult (the old in-memory map only ever mirrored tokens this
  // same function already accepted, and grew without bound).
  const dotIndex = token.indexOf('.');
  if (dotIndex <= 0) return null;
  const payloadB64 = token.slice(0, dotIndex);
  const signature = token.slice(dotIndex + 1);
  const sigBuf = Buffer.from(signature);
  for (const key of getSecretKeys()) {
    const expectedSignature = createHmac('sha256', key).update(payloadB64).digest('base64url');
    const expBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) continue;
    try {
      const payload: TokenPayload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (payload && payload.u && typeof payload.exp === 'number' && payload.exp > Date.now()) {
        return payload.u;
      }
    } catch {
      // invalid payload JSON or format
    }
    return null;
  }
  return null;
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function extractAuthToken(req: Request): string | null {
  // Authorization header: "Bearer <token>"
  const authHeader = req.headers.authorization;
  if (authHeader && typeof authHeader === 'string') {
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length === 2 && /^Bearer$/i.test(parts[0])) {
      return parts[1].trim();
    }
  }

  // Custom headers
  const xHub = req.headers['x-hub-token'];
  if (typeof xHub === 'string' && xHub.trim()) {
    return xHub.trim();
  }
  const xSession = req.headers['x-session-token'];
  if (typeof xSession === 'string' && xSession.trim()) {
    return xSession.trim();
  }

  // Cookie fallback
  const cookieToken = parseCookies(req)[SESSION_COOKIE];
  if (cookieToken && cookieToken.trim()) {
    return cookieToken.trim();
  }

  return null;
}

export function getSessionUser(req: Request): string | null {
  const token = extractAuthToken(req);
  if (!token) return null;
  return verifySessionToken(token);
}

function sessionCookie(token: string, maxAgeSec: number, req?: Request): string {
  const isHttps = req ? (req.secure || req.headers['x-forwarded-proto'] === 'https') : true;
  if (isHttps) {
    return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=None; Secure; Partitioned; Path=/; Max-Age=${maxAgeSec}`;
  }
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
}

function startSession(res: Response, username: string, req?: Request): string {
  const token = createSignedToken(username);
  res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), req));
  return token;
}

function clearSession(req: Request, res: Response): void {
  const token = extractAuthToken(req);
  if (token) {
    revokeToken(token);
  }
  const isHttps = req ? (req.secure || req.headers['x-forwarded-proto'] === 'https') : true;
  const secureAttrs = isHttps ? '; SameSite=None; Secure; Partitioned' : '; SameSite=Lax';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly${secureAttrs}; Path=/; Max-Age=0`);
}

export function mountAuthRoutes(app: Express): void {
  app.get('/api/auth/status', (req, res) => {
    const cred = readCredentials();
    const setupRequired = cred === null;
    const user = getSessionUser(req);
    const authenticated = user !== null;
    res.json({
      setupRequired,
      authenticated,
      username: user || undefined,
    });
  });

  app.post('/api/auth/setup', async (req, res) => {
    if (readCredentials()) {
      return res.status(409).json({ error: 'Setup already completed' });
    }

    const { username, password } = req.body || {};
    if (typeof username !== 'string' || username.trim().length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const salt = randomBytes(16).toString('hex');
    const cred: Credentials = {
      username: username.trim(),
      passwordHash: await hashPassword(password, salt),
      salt,
      createdAt: new Date().toISOString(),
      sessionSecret: randomBytes(32).toString('hex'),
    };

    const file = authFilePath();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // wx: fail if file already exists (race protection between check and write)
      fs.writeFileSync(file, JSON.stringify(cred, null, 2), { mode: 0o600, flag: 'wx' });
      cacheCredentials(cred);
    } catch (err: any) {
      if (err?.code === 'EEXIST') {
        return res.status(409).json({ error: 'Setup already completed' });
      }
      return res.status(500).json({ error: err.message || 'Failed to save credentials' });
    }

    const token = startSession(res, cred.username, req);
    res.json({ success: true, username: cred.username, token });
  });

  app.post('/api/auth/login', async (req, res) => {
    const cred = readCredentials();
    if (!cred) {
      return res.status(400).json({ error: 'Setup required' });
    }

    // req.ip honors the app's trust-proxy setting (one Railway edge hop), so
    // this keys on the real client, not the shared proxy address.
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const retryAfter = loginRateLimiter.retryAfterSeconds(ip);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'تلاش‌های ناموفق زیاد بوده است؛ چند دقیقه بعد دوباره تلاش کنید',
        retryAfterSeconds: retryAfter,
      });
    }

    const { username, password } = req.body || {};
    const usernameOk = typeof username === 'string' && username.trim() === cred.username;
    // Always run scrypt when a password was supplied, even for a wrong
    // username, so response timing does not reveal which part was wrong.
    const passwordOk = typeof password === 'string' && (await verifyPassword(password, cred));
    if (!usernameOk || !passwordOk) {
      loginRateLimiter.recordFailure(ip);
      return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است' });
    }

    loginRateLimiter.recordSuccess(ip);
    const token = startSession(res, cred.username, req);
    res.json({ success: true, username: cred.username, token });
  });

  // Authenticated Change Password Endpoint
  app.post('/api/auth/change-password', async (req, res) => {
    const user = getSessionUser(req);
    if (!user) {
      return res.status(401).json({ error: 'برای تغییر رمز عبور ابتدا باید وارد حساب کاربری شوید' });
    }

    const cred = readCredentials();
    if (!cred) {
      return res.status(400).json({ error: 'حسابی تعریف نشده است' });
    }

    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || !(await verifyPassword(currentPassword, cred))) {
      return res.status(400).json({ error: 'رمز عبور فعلی اشتباه است' });
    }

    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({ error: 'رمز عبور جدید باید حداقل ۶ کاراکتر باشد' });
    }

    const salt = randomBytes(16).toString('hex');
    const updatedCred: Credentials = {
      username: cred.username,
      passwordHash: await hashPassword(newPassword, salt),
      salt,
      createdAt: cred.createdAt,
      // Rotate the signing secret too: a password change must invalidate
      // sessions on other devices, as the credential-derived key did before.
      sessionSecret: randomBytes(32).toString('hex'),
    };

    const file = authFilePath();
    try {
      fs.writeFileSync(file, JSON.stringify(updatedCred, null, 2), { mode: 0o600 });
      cacheCredentials(updatedCred);
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'ذخیره رمز عبور جدید با خطا مواجه شد' });
    }

    // Revoke old session token and issue a fresh signed token
    const oldToken = extractAuthToken(req);
    if (oldToken) revokeToken(oldToken);

    const token = startSession(res, updatedCred.username, req);
    res.json({ success: true, message: 'رمز عبور با موفقیت بروزرسانی شد', token });
  });

  app.post('/api/auth/logout', (req, res) => {
    clearSession(req, res);
    res.json({ success: true });
  });
}

/** Per-process secret used by the in-process Telegram bot to call /api routes
 *  over loopback without a browser session. Set once at boot via
 *  setInternalBotSecret(); never persisted. */
let internalBotSecret: string | null = null;

export function setInternalBotSecret(secret: string): void {
  internalBotSecret = secret;
}

export function getInternalBotSecret(): string | null {
  return internalBotSecret;
}

function isLoopback(req: Request): boolean {
  // Socket address only, never req.ip: with trust proxy enabled req.ip comes
  // from X-Forwarded-For, which an external caller can spoof as 127.0.0.1.
  const ip = req.socket?.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function verifyInternalBotHeader(req: Request): boolean {
  if (!internalBotSecret) return false;
  const header = req.headers['x-internal-bot'];
  if (typeof header !== 'string' || !header) return false;
  if (!isLoopback(req)) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(internalBotSecret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authGuard(req: Request, res: Response, next: NextFunction): void {
  const fullPath = req.originalUrl?.split('?')[0] || req.path;
  // /api/telegram/test is deliberately NOT public: its only caller is the
  // signed-in UI (TelegramBackupModal via apiFetch, which attaches the
  // session token), and leaving it open let anyone make the server send
  // messages with the stored bot token. The in-process bot never calls it.
  if (
    fullPath === '/health' ||
    fullPath === '/api/health' ||
    fullPath.startsWith('/auth/') ||
    fullPath.startsWith('/api/auth/')
  ) {
    next();
    return;
  }
  if (verifyInternalBotHeader(req)) {
    (req as any).user = '__bot__';
    next();
    return;
  }
  const user = getSessionUser(req);
  if (!user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  (req as any).user = user;
  next();
}
