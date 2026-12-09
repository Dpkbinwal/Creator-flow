// node --test --experimental-strip-types src/lib/*.test.ts (no device, no network: fetch is faked).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, createApi, type Tokens } from './api.ts';

function memoryStore(t: Tokens | null) {
  let cur = t;
  return { get: async () => cur, set: async (x: Tokens | null) => { cur = x; }, peek: () => cur };
}
const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

test('sends the bearer token and no CSRF header', async () => {
  const seen: Request[] = [];
  const api = createApi({ baseUrl: 'http://api.test/', store: memoryStore({ accessToken: 'cfm_a', refreshToken: 'cfr_a', expiresAt: later(3600_000) }), fetch: async (u, i) => { seen.push(new Request(u, i)); return json(200, { ok: 1 }); } });
  assert.deepEqual(await api.request('/me'), { ok: 1 });
  assert.equal(seen[0]!.url, 'http://api.test/api/v1/me');
  assert.equal(seen[0]!.headers.get('authorization'), 'Bearer cfm_a');
  assert.equal(seen[0]!.headers.get('x-csrf-token'), null);
});

test('a 401 refreshes once (shared by parallel calls) and retries with the new token', async () => {
  const store = memoryStore({ accessToken: 'cfm_old', refreshToken: 'cfr_old', expiresAt: later(3600_000) });
  let refreshes = 0;
  const api = createApi({
    baseUrl: 'http://api.test', store,
    fetch: async (u, i) => {
      const r = new Request(u, i);
      if (r.url.endsWith('/auth/token/refresh')) {
        refreshes++;
        assert.deepEqual(await r.json(), { refreshToken: 'cfr_old' });
        await new Promise((res) => setTimeout(res, 20));
        return json(200, { tokens: { accessToken: 'cfm_new', refreshToken: 'cfr_new', expiresAt: later(3600_000) }, profile: {} });
      }
      return r.headers.get('authorization') === 'Bearer cfm_new' ? json(200, { path: new URL(r.url).pathname }) : json(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } });
    },
  });
  const [a, b] = await Promise.all([api.request('/me'), api.request('/videos/attention')]);
  assert.deepEqual([a, b], [{ path: '/api/v1/me' }, { path: '/api/v1/videos/attention' }]);
  assert.equal(refreshes, 1);
  assert.equal(store.peek()!.refreshToken, 'cfr_new');
});

test('an access token about to expire is refreshed before the call', async () => {
  const calls: string[] = [];
  const api = createApi({
    baseUrl: 'http://api.test', store: memoryStore({ accessToken: 'cfm_old', refreshToken: 'cfr_old', expiresAt: later(5_000) }),
    fetch: async (u, i) => {
      const r = new Request(u, i);
      calls.push(`${new URL(r.url).pathname} ${r.headers.get('authorization') ?? '-'}`);
      return r.url.endsWith('/refresh') ? json(200, { tokens: { accessToken: 'cfm_new', refreshToken: 'cfr_new', expiresAt: later(3600_000) } }) : json(200, {});
    },
  });
  await api.request('/me');
  assert.deepEqual(calls, ['/api/v1/auth/token/refresh -', '/api/v1/me Bearer cfm_new']);
});

test('a refused refresh clears the tokens and signs out', async () => {
  const store = memoryStore({ accessToken: 'cfm_x', refreshToken: 'cfr_x', expiresAt: later(3600_000) });
  let out = 0;
  const api = createApi({ baseUrl: 'http://api.test', store, onSignedOut: () => out++, fetch: async () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'no' } }) });
  await assert.rejects(api.request('/me'), (e: unknown) => e instanceof ApiError && e.status === 401);
  assert.equal(store.peek(), null);
  assert.equal(out, 1);
});

test('API errors keep code, message and details; sign-in stores the tokens', async () => {
  const store = memoryStore(null);
  const api = createApi({
    baseUrl: 'http://api.test', store,
    fetch: async (u, i) => {
      const r = new Request(u, i);
      if (r.url.endsWith('/auth/token')) return json(200, { tokens: { accessToken: 'cfm_1', refreshToken: 'cfr_1', expiresAt: later(3600_000), refreshExpiresAt: later(86_400_000), sessionId: 's' }, profile: { name: 'Mo' } });
      return json(402, { error: { code: 'CREDITS_NEEDED', message: 'Top up', details: { needed: 400 } } });
    },
  });
  const v = await api.signIn<{ name: string }>('mo@test.local', 'pw', 'Pixel');
  assert.equal(v.profile.name, 'Mo');
  assert.equal(store.peek()!.accessToken, 'cfm_1');
  await assert.rejects(api.request('/runs', { method: 'POST', body: {} }), (e: unknown) => e instanceof ApiError && e.code === 'CREDITS_NEEDED' && (e.details as { needed: number }).needed === 400);
});
