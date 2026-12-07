/**
 * docs/29 Stage 1 batch 3 (publishing + analytics):
 * - B4: a container the platform reports PUBLISHED without the live id (Instagram, Threads) is finished with the id
 *   found by our tag, never with null, and never published twice.
 * - B5: only a refusal by the platform marks an account needs_reconnect; a network blip keeps it connected; parallel
 *   refreshes of one account call the platform once.
 * - B12: the recovery scan pages back until posts are older than the attempt.
 * - B3: the catch-up takes today's snapshot for real (non-simulated) accounts.
 * - B13: editing a post records the whole package in the audit log.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { PermanentError, TransientError } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { AnalyticsService } from '../src/modules/analytics/internal/analytics.service';
import { AccountsService } from '../src/modules/publishing/internal/accounts.service';
import { FacebookAdapter } from '../src/modules/publishing/internal/facebook';
import { InstagramAdapter } from '../src/modules/publishing/internal/instagram';
import type { AccountRef, PlatformAdapter } from '../src/modules/publishing/internal/platforms';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let accounts: AccountsService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.78.${ipSeq++}`;
jest.setTimeout(300_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Run { id: string; status: string; gateReason: string | null }
interface PostV { id: string; status: string; externalPostId: string | null; attempt: { state: string } | null }

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `S1 pub ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `s1p-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Pia', passwordHash: await hashPassword(PW) } });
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

async function connect(s: Session, clientId: string, platform: string) {
  const r1 = await get(s, `/social-accounts/connect/${platform}?clientId=${clientId}&returnTo=/social`);
  const consent = await request(app.getHttpServer()).get(r1.headers.location!);
  const allow = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec(consent.text)![1]!;
  const r3 = await s.agent.get(allow);
  return new URL(r3.headers.location!, 'http://x').searchParams.get('account')!;
}

// ───────────────────────── B12: recovery scan (no app needed) ─────────────────────────

interface Req { url: URL }
function fakeGraph(route: (r: Req) => unknown) {
  const requests: Req[] = [];
  const f: typeof fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    requests.push({ url });
    return new Response(JSON.stringify(route({ url }) ?? { error: { message: 'no route', code: 100 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: f, requests };
}
const ref = (externalId: string): AccountRef => ({ platform: 'instagram', externalId, displayName: 'x', simConfig: null, accessToken: 'tok' });
const igCfg = { appId: 'a', appSecret: 's', redirectUri: 'https://cf.test/cb', version: 'v21.0', graphBase: 'https://graph.facebook.com' };
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

describe('B12: recovery scan pages back by time', () => {
  it('Instagram: finds the tag on the second page (the old scan stopped at 50 items)', async () => {
    const fake = fakeGraph((r) => {
      if (!r.url.searchParams.get('after')) return { data: Array.from({ length: 50 }, (_, i) => ({ id: `m${i}`, caption: 'other', timestamp: iso(60_000) })), paging: { cursors: { after: 'c2' }, next: 'https://graph.facebook.com/next' } };
      return { data: [{ id: 'hit-1', caption: 'Hello\ncf:tag777', permalink: 'https://www.instagram.com/reel/X/', timestamp: iso(120_000) }] };
    });
    const ig = new InstagramAdapter(igCfg, fake.fetch);
    expect(await ig.findByTag(ref('ig-1'), 'cf:tag777', new Date(Date.now() - 600_000))).toBe('hit-1');
    expect(fake.requests).toHaveLength(2);
    expect(ig.permalink('hit-1')).toBe('https://www.instagram.com/reel/X/');
  });

  it('stops at posts older than the attempt (minus an hour of slack) instead of paging further', async () => {
    const fake = fakeGraph(() => ({ data: [{ id: 'old', description: 'other', created_time: iso(3 * 3600_000) }], paging: { cursors: { after: 'c2' }, next: 'https://graph.facebook.com/next' } }));
    const fb = new FacebookAdapter({ ...igCfg, dailyReels: 30 }, null, fake.fetch);
    expect(await fb.findByTag(ref('page-1'), 'cf:none', new Date(Date.now() - 600_000))).toBeNull();
    expect(fake.requests).toHaveLength(1);
  });

  it('without a start time it gives up after a bounded number of pages', async () => {
    const fake = fakeGraph(() => ({ data: [{ id: 'x', caption: 'other' }], paging: { cursors: { after: 'c' }, next: 'https://n' } }));
    expect(await new InstagramAdapter(igCfg, fake.fetch).findByTag(ref('ig-2'), 'cf:none')).toBeNull();
    expect(fake.requests).toHaveLength(6);
  });
});

// ───────────────────────── with the app ─────────────────────────

let s: Session;
let clientId: string;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  accounts = app.get(AccountsService);
  s = await workspace('main');
  clientId = (await send(s, 'post', '/clients', { name: `S1 Brewline ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['instagram'] })).body.id;
});
afterAll(async () => {
  jest.restoreAllMocks();
  await app?.close();
  await prisma?.$disconnect();
});

/** The account's real adapter, with one method replaced. */
function withAdapter(accountId: string, patch: (real: PlatformAdapter) => Partial<PlatformAdapter>) {
  const orig = accounts.adapterFor.bind(accounts);
  return jest.spyOn(accounts, 'adapterFor').mockImplementation((acc) => {
    // A "real" account in these tests is still served by the simulated platform underneath.
    const real = orig({ ...acc, simulated: true } as typeof acc);
    // adapterFor is also called with bare { platform, simulated } rows (no id): patch those too.
    const id = (acc as { id?: string }).id;
    return !id || id === accountId ? Object.assign(Object.create(real), patch(real)) : orig(acc);
  });
}

describe('B5: token refresh errors', () => {
  const expired = () => new Date(Date.now() - 1000);
  const row = (id: string) => prisma.socialAccount.findUniqueOrThrow({ where: { id } });

  it('a network blip with a still-valid token: the account stays connected and the current token is used', async () => {
    const id = await connect(s, clientId, 'youtube');
    const spy = withAdapter(id, () => ({ refresh: async () => { throw TransientError('YouTube token refresh: network error (timed out)'); } }));
    const acc = await row(id);
    const tok = await accounts.accessToken(acc, true);
    spy.mockRestore();
    expect(tok).toMatch(/^sim-at-/);
    expect((await row(id)).status).toBe('connected');
  });

  it('a network blip with an expired token: throws a retryable error and the account stays connected', async () => {
    const id = await connect(s, clientId, 'facebook');
    await prisma.socialAccount.update({ where: { id }, data: { expiresAt: expired() } });
    const spy = withAdapter(id, () => ({ refresh: async () => { throw TransientError('Graph: HTTP 503'); } }));
    await expect(accounts.accessToken(await row(id))).rejects.toMatchObject({ errorClass: 'TransientError' });
    spy.mockRestore();
    expect((await row(id)).status).toBe('connected');
  });

  it('a refusal (invalid_grant) marks the account needs_reconnect', async () => {
    const id = await connect(s, clientId, 'threads');
    await prisma.socialAccount.update({ where: { id }, data: { expiresAt: expired() } });
    const spy = withAdapter(id, () => ({ refresh: async () => { throw PermanentError('invalid_grant: Token has been expired or revoked.'); } }));
    expect(await accounts.accessToken(await row(id))).toBeNull();
    spy.mockRestore();
    expect((await row(id))).toMatchObject({ status: 'needs_reconnect', statusReason: expect.stringMatching(/invalid_grant/) });
  });

  it('parallel refreshes of one account call the platform once and all get the new token', async () => {
    const id = await connect(s, clientId, 'instagram');
    await prisma.socialAccount.update({ where: { id }, data: { expiresAt: expired() } });
    let calls = 0;
    const spy = withAdapter(id, () => ({
      refresh: async () => { calls++; await sleep(800); return { accessToken: 'sim-at-fresh-one', refreshToken: 'sim-rt-x', expiresAt: new Date(Date.now() + 3600_000), scopes: [] }; },
    }));
    const acc = await row(id);
    const toks = await Promise.all([accounts.accessToken(acc), accounts.accessToken(acc), accounts.accessToken(acc)]);
    spy.mockRestore();
    expect(calls).toBe(1);
    expect(toks).toEqual(['sim-at-fresh-one', 'sim-at-fresh-one', 'sim-at-fresh-one']);
    expect((await row(id)).status).toBe('connected');
  });

  it('"Check connection" during a platform outage answers 503 and keeps the account connected', async () => {
    const id = (await prisma.socialAccount.findFirstOrThrow({ where: { workspaceId: s.workspaceId, platform: 'facebook' } })).id;
    await prisma.socialAccount.update({ where: { id }, data: { expiresAt: expired() } });
    const spy = withAdapter(id, () => ({ refresh: async () => { throw TransientError('Graph: HTTP 500'); } }));
    const r = await send(s, 'post', `/social-accounts/${id}/refresh`);
    spy.mockRestore();
    expect(r.status).toBe(503);
    expect((await row(id)).status).toBe('connected');
  });
});

describe('B4 + B13 (needs an approved video)', () => {
  let versionId = '';
  let igId = '';

  beforeAll(async () => {
    igId = (await prisma.socialAccount.findFirstOrThrow({ where: { workspaceId: s.workspaceId, platform: 'instagram' } })).id;
    await prisma.socialAccount.update({ where: { id: igId }, data: { expiresAt: new Date(Date.now() + 3600_000) } });
    const projectId = (await send(s, 'post', '/projects', { clientId, title: 'B4 approved', targetSeconds: 15, videoMode: 'cheap' })).body.id as string;
    const nodes = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'];
    const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes, topic: 'Five AI tools for cafés', targetSeconds: 15 });
    expect(r.status).toBe(201);
    const runId = r.body.runId as string;
    await until('approval gate', () => get(s, `/runs/${runId}`).then((x) => x.body as Run), (x) => x.status === 'failed' || (x.status === 'waiting' && x.gateReason === 'client_approval'), 240_000);
    expect((await send(s, 'post', `/runs/${runId}/gates/approval`, { decision: 'approved' })).status).toBeLessThan(300);
    versionId = (await prisma.mediaVersion.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } })).id;
  });

  it('B4: PUBLISHED without an id (as Instagram reports it) is finished with the id found by tag; one post on the platform', async () => {
    const ig = await prisma.socialAccount.findUniqueOrThrow({ where: { id: igId } });
    const before = await prisma.simPlatformPost.count({ where: { accountExternalId: ig.externalId, status: 'published' } });
    let misses = 1; // the first lookup finds nothing yet (the platform has not listed it), the next one does
    const spy = withAdapter(igId, (real) => ({
      status: async (a, h) => ({ ...(await real.status(a, h)), externalId: null }),
      findByTag: async (a, tag, since) => (misses-- > 0 ? null : real.findByTag(a, tag, since)),
    }));
    const r = await send(s, 'post', `/versions/${versionId}/posts`, { targets: [{ accountId: igId, caption: 'Save ten hours a week.', hashtags: ['#cafe'] }], simulate: { crashAfterAccept: true } });
    expect(r.status).toBe(201);
    const p = await waitPost(s, r.body.items[0].id, (x) => x.status === 'published' || x.status === 'failed');
    spy.mockRestore();
    expect(p.status).toBe('published');
    expect(p.externalPostId).toMatch(/^ig_/);
    expect(await prisma.simPlatformPost.count({ where: { accountExternalId: ig.externalId, status: 'published' } })).toBe(before + 1);
    const ev = (await get(s, `/posts/${p.id}/attempts`)).body.items[0].events.map((e: { message: string }) => e.message).join(' | ');
    expect(ev).toMatch(/has not listed it yet.*already published \(recovered\)/);
  });

  it('B13: editing a scheduled post records the whole package (before and after) in the audit log', async () => {
    const fbId = (await prisma.socialAccount.findFirstOrThrow({ where: { workspaceId: s.workspaceId, platform: 'facebook' } })).id;
    await prisma.socialAccount.update({ where: { id: fbId }, data: { expiresAt: new Date(Date.now() + 3600_000) } });
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const r = await send(s, 'post', `/versions/${versionId}/posts`, { targets: [{ accountId: fbId, title: 'T', caption: 'Approved words', hashtags: ['#a'], publishAt: at }] });
    expect(r.status).toBe(201);
    const id = r.body.items[0].id as string;
    expect((await send(s, 'patch', `/posts/${id}`, { caption: 'Changed words', hashtags: ['#b'] })).status).toBe(200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { targetId: id, action: 'post.update' } });
    expect(log.before).toMatchObject({ caption: 'Approved words', hashtags: ['#a'] });
    expect(log.after).toMatchObject({ caption: 'Changed words', hashtags: ['#b'] });
    await send(s, 'delete', `/posts/${id}`);
  });
});

describe('B3: real accounts get a snapshot from the catch-up', () => {
  it('a real (non-simulated) post gets today\'s snapshot without anyone pressing Sync', async () => {
    const yt = await prisma.socialAccount.findFirstOrThrow({ where: { workspaceId: s.workspaceId, platform: 'youtube' } });
    // Pretend this account is real; its adapter answers like a platform does (current lifetime totals).
    await prisma.socialAccount.update({ where: { id: yt.id }, data: { simulated: false, expiresAt: new Date(Date.now() + 3600_000) } });
    const projectId = (await prisma.project.findFirstOrThrow({ where: { workspaceId: s.workspaceId } })).id;
    const v = await prisma.mediaVersion.findFirstOrThrow({ where: { projectId } });
    const post = await prisma.post.create({ data: {
      workspaceId: s.workspaceId, projectId, videoId: v.videoId, clientId, mediaVersionId: v.id, accountId: yt.id, platform: 'youtube',
      caption: 'x', status: 'published', externalPostId: 'yt_real_1', publishedAt: new Date(Date.now() - 2 * 86_400_000), publishAt: new Date(Date.now() - 2 * 86_400_000),
    } });
    const spy = withAdapter(yt.id, () => ({ metrics: async () => ({ views: 1234, likes: 50, comments: 4, shares: 2, watchTimeS: 0, retention: null }) }));
    // The background catch-up may be mid-run (it skips overlapping runs), so try a few times.
    const snaps = await until('the snapshot for today', async () => {
      await app.get(AnalyticsService).catchUp(s.workspaceId);
      return prisma.analyticsSnapshot.findMany({ where: { postId: post.id } });
    }, (x) => x.length > 0, 60_000);
    spy.mockRestore();
    expect(snaps).toHaveLength(1); // only today: no invented back-fill of past days
    expect(snaps[0]).toMatchObject({ views: 1234, likes: 50 });
    expect(snaps[0]!.day.toISOString().slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
  });
});
