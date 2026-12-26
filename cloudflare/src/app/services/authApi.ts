// CF adapter: same interface as the Railway version's authApi, backed by
// the Worker's cookie session (HttpOnly) instead of a stored bearer token.
export interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  username?: string;
  token?: string;
}

export function getStoredToken(): string | null { return null; }
export function setStoredToken(_token: string): void { /* cookie session */ }
export function clearStoredToken(): void { /* cookie session */ }

function timeoutForUrl(url: string): number {
  if (url.includes('source-upload')) return 600_000;
  if (url.includes('/railway') || url.includes('/sync')) return 300_000;
  if (url.includes('/backup/telegram')) return 180_000;
  return 60_000;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const opts: RequestInit = init ? { ...init } : {};
  if (!opts.signal) {
    const url = typeof input === 'string' ? input
      : input instanceof URL ? input.toString() : input.url;
    opts.signal = AbortSignal.timeout(timeoutForUrl(url));
  }
  if (!opts.credentials) opts.credentials = 'include';
  const res = await window.fetch(input, opts);
  if (res.status === 401) {
    const url = typeof input === 'string' ? input : '';
    if (!url.includes('/api/auth/')) {
      window.dispatchEvent(new CustomEvent('hub:session_expired'));
    }
  }
  return res;
}

async function jsonOrThrow(res: Response, fallback: string): Promise<any> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || fallback);
  return data;
}

export async function getAuthStatus(): Promise<AuthStatus> {
  const res = await apiFetch('/api/auth/status');
  const data = await jsonOrThrow(res, 'دریافت وضعیت ورود ناموفق بود');
  return {
    setupRequired: Boolean(data.setupRequired),
    authenticated: Boolean(data.authenticated),
    username: data.username || undefined,
  };
}

export async function setupAuth(
  username: string, password: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await apiFetch('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    await jsonOrThrow(res, 'راه‌اندازی اولیه ناموفق بود');
    return { success: true };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'راه‌اندازی اولیه ناموفق بود' };
  }
}

export async function loginAuth(
  username: string, password: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await apiFetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    await jsonOrThrow(res, 'ورود ناموفق بود');
    return { success: true };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'ورود ناموفق بود' };
  }
}

export async function changePassword(
  currentPassword: string, newPassword: string,
): Promise<{ success: boolean; error?: string; message?: string }> {
  try {
    const res = await apiFetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    await jsonOrThrow(res, 'تغییر رمز ناموفق بود');
    return { success: true, message: 'رمز عبور با موفقیت تغییر یافت' };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'تغییر رمز ناموفق بود' };
  }
}

export async function logoutAuth(): Promise<void> {
  await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
}
