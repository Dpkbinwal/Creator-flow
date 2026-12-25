// The app's API client (docs/35 B1). Framework-free on purpose, so it runs under `node --test` too:
// - every call sends `Authorization: Bearer <access token>` (no cookies, no CSRF);
// - an access token about to expire, or a 401, triggers ONE refresh (shared by concurrent calls), then a retry;
// - a refused refresh clears the tokens and signs the app out.
import type { MobileAuthView, MobileTokensView } from '@cf/shared';

export type Tokens = Pick<MobileTokensView, 'accessToken' | 'refreshToken' | 'expiresAt'>;
export interface TokenStore { get(): Promise<Tokens | null>; set(t: Tokens | null): Promise<void> }

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiOptions {
  baseUrl: string;
  store: TokenStore;
  fetch?: typeof fetch;
  onSignedOut?: () => void;
  now?: () => number;
  /** Refresh this long before the access token expires. */
  skewMs?: number;
}
export interface RequestOptions { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; auth?: boolean; ifMatch?: string }

export function createApi(o: ApiOptions) {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const skew = o.skewMs ?? 30_000;
  const root = `${o.baseUrl.replace(/\/+$/, '')}/api/v1`;
  let refreshing: Promise<Tokens | null> | null = null;

  async function raw(path: string, r: RequestOptions, access: string | null) {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (r.body !== undefined) headers['Content-Type'] = 'application/json';
    if (access) headers.Authorization = `Bearer ${access}`;
    if (r.ifMatch) headers['If-Match'] = r.ifMatch;
    return f(`${root}${path}`, { method: r.method ?? 'GET', headers, body: r.body === undefined ? undefined : JSON.stringify(r.body) });
  }

  async function fail(res: Response): Promise<never> {
    const b = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
    throw new ApiError(res.status, b?.error?.code ?? `HTTP_${res.status}`, b?.error?.message ?? `Request failed (${res.status}).`, b?.error?.details);
  }

  async function signedOut() {
    await o.store.set(null);
    o.onSignedOut?.();
  }

  /** One refresh at a time; concurrent callers wait for the same result. */
  function refresh(current: Tokens): Promise<Tokens | null> {
    refreshing ??= (async () => {
      try {
        const res = await raw('/auth/token/refresh', { method: 'POST', body: { refreshToken: current.refreshToken } }, null);
        if (!res.ok) { await signedOut(); return null; }
        const t = ((await res.json()) as MobileAuthView).tokens;
        const next = { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt };
        await o.store.set(next);
        return next;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function request<T>(path: string, r: RequestOptions = {}): Promise<T> {
    if (r.auth === false) {
      const res = await raw(path, r, null);
      if (!res.ok) await fail(res);
      return (res.status === 204 ? undefined : await res.json()) as T;
    }
    let t = await o.store.get();
    if (!t) { await signedOut(); throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in first.'); }
    if (new Date(t.expiresAt).getTime() - skew <= now()) t = await refresh(t);
    if (!t) throw new ApiError(401, 'UNAUTHENTICATED', 'Your session ended. Sign in again.');
    let res = await raw(path, r, t.accessToken);
    if (res.status === 401) {
      const again = await refresh(t);
      if (!again) throw new ApiError(401, 'UNAUTHENTICATED', 'Your session ended. Sign in again.');
      res = await raw(path, r, again.accessToken);
    }
    if (!res.ok) await fail(res);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  return {
    request,
    async signIn<P>(email: string, password: string, deviceName?: string): Promise<MobileAuthView<P>> {
      const v = await request<MobileAuthView<P>>('/auth/token', { method: 'POST', auth: false, body: { email, password, ...(deviceName ? { deviceName } : {}) } });
      await o.store.set({ accessToken: v.tokens.accessToken, refreshToken: v.tokens.refreshToken, expiresAt: v.tokens.expiresAt });
      return v;
    },
    async signOut() {
      try { await request<void>('/auth/token', { method: 'DELETE' }); } catch { /* signed out locally either way */ }
      await o.store.set(null);
    },
  };
}
export type Api = ReturnType<typeof createApi>;
