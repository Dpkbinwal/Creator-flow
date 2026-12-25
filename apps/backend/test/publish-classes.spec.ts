// docs/33 Phase 1 step 1 (docs/29 §10.1 #1): typed publish outcomes. Adapters map platform answers into retry,
// unconfirmed, reconnect, quota_hold and bad_content, and the publisher handles each one its own way: a quota waits
// for the reset without using up retries, a revoked token pauses only that account, and a publish call that went
// unanswered is looked up by its tag before anything is posted again (and asks a person if it can't be confirmed).
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { TransientError } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { AccountsService } from '../src/modules/publishing/internal/accounts.service';
import { graphError } from '../src/modules/publishing/internal/meta-graph';
import type { PlatformAdapter } from '../src/modules/publishing/internal/platforms';
import { publishClassOf, retryAfterMs, untilPacificMidnightMs } from '../src/modules/publishing/internal/publish-errors';
import { YouTubeAdapter } from '../src/modules/publishing/internal/youtube';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let accounts: AccountsService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.79.${ipSeq++}`;
jest.setTimeout(300_000);

// ───────────────────────── mapping (no app needed) ─────────────────────────

describe('adapters map platform answers to publish classes', () => {
  const h = (o: Record<string, string>) => new Headers(o);

  it('Meta: 190 → reconnect; rate limits → quota_hold for the usage header’s wait; IG 24 h cap → quota_hold; 5xx → retry; bad parameter → bad_content', () => {
    const revoked = graphError('IG', 400, { message: 'Error validating access token', code: 190 });
    expect(publishClassOf(revoked)).toBe('reconnect');
    expect(revoked).toMatchObject({ errorClass: 'AuthError', message: expect.stringMatching(/reconnect the account/) });

    const throttled = graphError('IG', 400, { message: 'Application request limit reached', code: 4 }, h({ 'x-business-use-case-usage': JSON.stringify({ '123': [{ type: 'instagram', estimated_time_to_regain_access: 7 }] }) }));
    expect(publishClassOf(throttled)).toBe('quota_hold');
    expect(throttled).toMatchObject({ errorClass: 'QuotaError', retryAfterMs: 7 * 60_000 });
    expect(graphError('IG', 400, { message: 'limit', code: 17 })).toMatchObject({ retryAfterMs: 15 * 60_000 }); // no header: 15 min

    expect(publishClassOf(graphError('IG', 400, { message: 'max posts', code: 9, error_subcode: 2207042 }))).toBe('quota_hold');
    const down = graphError('IG', 503, { message: 'Unknown', code: 1, is_transient: true }, h({ 'retry-after': '30' }));
    expect(publishClassOf(down)).toBe('retry');
    expect(down).toMatchObject({ errorClass: 'TransientError', retryAfterMs: 30_000 });
    expect(publishClassOf(graphError('IG', 400, { message: 'Invalid parameter', code: 100 }))).toBe('bad_content');
  });

  it('YouTube: quotaExceeded waits for midnight Pacific; 401 → reconnect; 429 honours Retry-After; a revoked refresh token stays a refusal', async () => {
    const answers: Record<string, { status: number; body: unknown; headers?: Record<string, string> }> = {
      QUOTA: { status: 403, body: { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } } },
      AUTH: { status: 401, body: { error: { message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } } },
      SLOW: { status: 429, body: { error: { message: 'slow down', errors: [{ reason: 'rateLimitExceeded' }] } }, headers: { 'retry-after': '12' } },
      SCOPE: { status: 403, body: { error: { message: 'scope', errors: [{ reason: 'insufficientPermissions' }] } } },
    };
    const http: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), { status: 400 });
      const a = answers[Object.keys(answers).find((k) => url.includes(`id=${k}`)) ?? ''] ?? { status: 404, body: { error: { message: 'none' } } };
      return new Response(JSON.stringify(a.body), { status: a.status, headers: a.headers });
    };
    const yt = new YouTubeAdapter({ clientId: 'c', clientSecret: 's', redirectUri: 'https://cf.test/cb', dailyUploads: 6 }, null, http);
    const account = { platform: 'youtube' as const, externalId: 'UC1', displayName: 'Brewline', simConfig: null, accessToken: 'tok' };
    const quota = await yt.metrics(account, 'QUOTA').catch((e: unknown) => e);
    expect(publishClassOf(quota)).toBe('quota_hold');
    expect((quota as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(60_000);
    expect((quota as { retryAfterMs: number }).retryAfterMs).toBeLessThanOrEqual(25 * 3600_000);
    expect(publishClassOf(await yt.metrics(account, 'AUTH').catch((e: unknown) => e))).toBe('reconnect');
    expect(publishClassOf(await yt.metrics(account, 'SCOPE').catch((e: unknown) => e))).toBe('reconnect');
    await expect(yt.metrics(account, 'SLOW')).rejects.toMatchObject({ errorClass: 'TransientError', retryAfterMs: 12_000 });
    // Token refresh: invalid_grant (HTTP 400 from the token endpoint) is a refusal → needs_reconnect upstream, as before.
    await expect(yt.refresh(account, 'rt')).rejects.toMatchObject({ errorClass: 'PermanentError' });
    expect(publishClassOf(await yt.metrics({ ...account, accessToken: null }, 'X').catch((e: unknown) => e))).toBe('reconnect');
  });

  it('helpers: Retry-After as seconds or a date; the next Pacific midnight is within a day', () => {
    expect(retryAfterMs(new Headers({ 'retry-after': '5' }))).toBe(5000);
    const now = Date.parse('2026-12-09T10:00:00Z');
    expect(retryAfterMs(new Headers({ 'retry-after': 'Wed, 09 Dec 2026 10:01:00 GMT' }), now)).toBe(60_000);
    expect(retryAfterMs(new Headers({}))).toBeNull();
    // 10:00 UTC on 9 Dec = 02:00 PST, so the reset is 22 h away (plus the minute of slack).
    expect(untilPacificMidnightMs(new Date(now))).toBe(22 * 3600_000 + 60_000);
  });

  it('untyped errors keep their old meaning', () => {
    expect(publishClassOf(TransientError('network'))).toBe('retry');
    expect(publishClassOf(new Error('boom'))).toBe('bad_content');
  });
});

// ───────────────────────── with the app ─────────────────────────

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Run { id: string; status: string; gateReason: string | null }
interface PostV { id: string; status: string; externalPostId: string | null; holdReason: string | null; nextTryAt: string | null }

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Pub classes ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `pc-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Pia', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id, userId: user.id };
}
const send = (s: Session, method: 'post' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T>, ok: (v: T) => boolean, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await fn();
    if (ok(last)) return last;
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${what}; last: ${JSON.stringify(last)?.slice(0, 600)}`);
}
const waitPost = (s: Session, id: string, ok: (p: PostV) => boolean) => until(`post ${id}`, () => get(s, `/posts/${id}`).then((r) => r.body as PostV), ok);
const events = async (s: Session, postId: string) => (await get(s, `/posts/${postId}/attempts`)).body.items[0].events.map((e: { message: string }) => e.message).join(' | ') as string;
const attempt = (postId: string) => prisma.publishAttempt.findFirstOrThrow({ where: { postId } });

async function connect(s: Session, clientId: string, platform: string) {
  const r1 = await get(s, `/social-accounts/connect/${platform}?clientId=${clientId}&returnTo=/social`);
  const consent = await request(app.getHttpServer()).get(r1.headers.location!);
  const allow = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec(consent.text)![1]!;
  const r3 = await s.agent.get(allow);
  return new URL(r3.headers.location!, 'http://x').searchParams.get('account')!;
}

/** The account's simulated adapter, with some methods replaced (same idea as stage1-publishing.spec). */
function withAdapter(accountId: string, patch: (real: PlatformAdapter) => Partial<PlatformAdapter>) {
  const orig = accounts.adapterFor.bind(accounts);
  return jest.spyOn(accounts, 'adapterFor').mockImplementation((acc) => {
    const real = orig(acc);
    const id = (acc as { id?: string }).id;
    return id === accountId ? Object.assign(Object.create(real), patch(real)) : real;
  });
}

let s: Session;
let clientId: string;
let versionId = '';
const acc: Record<string, string> = {};
const simPosts = async (accountId: string) => {
  const a = await prisma.socialAccount.findUniqueOrThrow({ where: { id: accountId } });
  return prisma.simPlatformPost.count({ where: { accountExternalId: a.externalId, status: 'published' } });
};
const target = (accountId: string) => ({ accountId, title: 'Five AI tools for cafés', caption: 'Save ten hours a week.', hashtags: ['#cafe'] });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  accounts = app.get(AccountsService);
  s = await workspace('main');
  clientId = (await send(s, 'post', '/clients', { name: `PC Brewline ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] })).body.id;
  for (const p of ['youtube', 'facebook', 'instagram', 'threads']) acc[p] = await connect(s, clientId, p);
  const projectId = (await send(s, 'post', '/projects', { clientId, title: 'Publish classes', targetSeconds: 15, videoMode: 'cheap' })).body.id as string;
  const nodes = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'];
  const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes, topic: 'Five AI tools for cafés', targetSeconds: 15 });
  expect(r.status).toBe(201);
  await until('approval gate', () => get(s, `/runs/${r.body.runId}`).then((x) => x.body as Run), (x) => x.status === 'failed' || (x.status === 'waiting' && x.gateReason === 'client_approval'), 240_000);
  expect((await send(s, 'post', `/runs/${r.body.runId}/gates/approval`, { decision: 'approved' })).status).toBeLessThan(300);
  versionId = (await prisma.mediaVersion.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } })).id;
});
afterAll(async () => {
  jest.restoreAllMocks();
  await app?.close();
  await prisma?.$disconnect();
});

describe('the publisher handles each class its own way', () => {
  it('quota_hold: held until the reset without using a retry; the account stays connected; it posts once the hold ends', async () => {
    const r = await send(s, 'post', `/versions/${versionId}/posts`, { targets: [target(acc.youtube!)], simulate: { failUpload: 'quota' } });
    expect(r.status).toBe(201);
    const id = r.body.items[0].id as string;
    const held = await waitPost(s, id, (x) => x.status === 'held');
    expect(held.holdReason).toMatch(/^YouTube quota or rate limit reached, will post at \d{4}-/);
    expect(Math.abs(new Date(held.nextTryAt!).getTime() - (Date.now() + 3600_000))).toBeLessThan(60_000);
    expect(await prisma.post.findUniqueOrThrow({ where: { id } })).toMatchObject({ dispatchSeq: 0 });
    expect(await attempt(id)).toMatchObject({ errorClass: 'quota_hold' });
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.youtube! } })).status).toBe('connected');
    // The quota resets: the post goes out on its own.
    await prisma.post.update({ where: { id }, data: { nextTryAt: new Date() } });
    const p = await waitPost(s, id, (x) => x.status === 'published' || x.status === 'failed');
    expect(p.status).toBe('published');
  });

  it('reconnect: only that account is flagged and its post held; reconnecting publishes it', async () => {
    const r = await send(s, 'post', `/versions/${versionId}/posts`, { targets: [target(acc.facebook!)], simulate: { failUpload: 'reconnect' } });
    const id = r.body.items[0].id as string;
    const held = await waitPost(s, id, (x) => x.status === 'held');
    expect(held.holdReason).toMatch(/^Reconnect /);
    expect(await attempt(id)).toMatchObject({ errorClass: 'reconnect' });
    expect(await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.facebook! } })).toMatchObject({ status: 'needs_reconnect', statusReason: expect.stringMatching(/code 190/) });
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.youtube! } })).status).toBe('connected');
    expect(await prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: 'social_account.needs_reconnect', targetId: acc.facebook! } })).toBe(1);
    await connect(s, clientId, 'facebook');
    const p = await waitPost(s, id, (x) => x.status === 'published' || x.status === 'failed');
    expect(p.status).toBe('published');
  });

  it('unconfirmed: a publish call that went unanswered is looked up by tag first; it did not post, so it publishes once', async () => {
    const before = await simPosts(acc.instagram!);
    let publishes = 0, lookups = 0;
    const spy = withAdapter(acc.instagram!, (real) => ({
      // The first publish call dies on the way (nothing posted); the next goes through.
      publish: async (a, h, o, post) => { if (publishes++ === 0) throw TransientError('Instagram publish: network error (timed out)'); return real.publish(a, h, o, post); },
      findByTag: async (a, tag, since) => { lookups++; return real.findByTag(a, tag, since); },
    }));
    const r = await send(s, 'post', `/versions/${versionId}/posts`, { targets: [target(acc.instagram!)] });
    const id = r.body.items[0].id as string;
    const p = await waitPost(s, id, (x) => x.status === 'published' || x.status === 'failed' || x.status === 'needs_decision');
    spy.mockRestore();
    expect(p.status).toBe('published');
    expect(publishes).toBe(2);
    expect(lookups).toBeGreaterThanOrEqual(1);
    expect(await simPosts(acc.instagram!)).toBe(before + 1);
    expect(await events(s, id)).toMatch(/Unconfirmed, will check before retrying: Could not confirm the publish.*the earlier publish did not go through; publishing again/);
    expect(await attempt(id)).toMatchObject({ state: 'published', errorClass: null });
  });

  it('unconfirmed: when every try goes unanswered it asks a person instead of failing; their retry looks first and posts once', async () => {
    const before = await simPosts(acc.threads!);
    let blocked = true;
    const spy = withAdapter(acc.threads!, (real) => ({
      publish: async (a, h, o, post) => { if (blocked) throw TransientError('Threads publish: HTTP 502'); return real.publish(a, h, o, post); },
    }));
    const r = await send(s, 'post', `/versions/${versionId}/posts`, { targets: [target(acc.threads!)] });
    const id = r.body.items[0].id as string;
    const p = await waitPost(s, id, (x) => x.status === 'needs_decision' || x.status === 'failed' || x.status === 'published');
    expect(p.status).toBe('needs_decision');
    expect(p.holdReason).toMatch(/^Could not confirm whether this posted to .* after 5 tries/);
    expect(await attempt(id)).toMatchObject({ errorClass: 'unconfirmed' });
    expect(await simPosts(acc.threads!)).toBe(before);
    blocked = false;
    expect((await send(s, 'post', `/posts/${id}/retry`)).status).toBe(200);
    const done = await waitPost(s, id, (x) => x.status === 'published' || x.status === 'failed' || x.status === 'needs_decision');
    spy.mockRestore();
    expect(done.status).toBe('published');
    expect(await simPosts(acc.threads!)).toBe(before + 1);
    expect(await events(s, id)).toMatch(/Needs a decision.*the earlier publish did not go through; publishing again/);
  });
});
