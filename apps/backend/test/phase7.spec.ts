/**
 * Phase 7 — publishing against the real app with the simulated platforms (they keep their own records, so "one post"
 * is checked on the platform side): OAuth connect, E2E-06 via the run's Publish step, TC-PUB-01..06, CH-09 (crash right
 * after the platform accepted), CH-12 (system off across a slot), field limits, retry with the same key, isolation.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.77.${ipSeq++}`;
jest.setTimeout(300_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Run { id: string; status: string; gateReason: string | null; steps: { node: string; status: string; errorMessage: string | null; output?: { data?: Record<string, unknown> } | null }[] }
interface PostV { id: string; status: string; platform: string; externalPostId: string | null; permalink: string | null; holdReason: string | null; error: string | null; editable: boolean; attempt: { state: string } | null }

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Pub ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `p-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Pia', passwordHash: await hashPassword(PW) } });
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
const post = (s: Session, id: string) => get(s, `/posts/${id}`).then((r) => r.body as PostV);
const waitPost = (s: Session, id: string, ok: (p: PostV) => boolean, ms?: number) => until(`post ${id}`, () => post(s, id), ok, ms);
const simPosts = (externalAccountId: string) => prisma.simPlatformPost.count({ where: { accountExternalId: externalAccountId, status: 'published' } });

async function connect(s: Session, clientId: string, platform: string) {
  const r1 = await get(s, `/social-accounts/connect/${platform}?clientId=${clientId}&returnTo=/social`);
  expect(r1.status).toBe(302);
  const consent = await request(app.getHttpServer()).get(r1.headers.location!);
  expect(consent.status).toBe(200);
  const allow = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec(consent.text)![1]!;
  const r3 = await s.agent.get(allow);
  expect(r3.status).toBe(302);
  expect(r3.headers.location).toMatch(new RegExp(`^/social\\?connected=${platform}&account=`));
  return new URL(r3.headers.location!, 'http://x').searchParams.get('account')!;
}

async function project(s: Session, clientId: string, title: string) {
  const p = await send(s, 'post', '/projects', { clientId, title, targetSeconds: 15, videoMode: 'cheap' });
  expect(p.status).toBe(201);
  return p.body.id as string;
}
async function runToApproval(s: Session, projectId: string, withPublish: boolean) {
  const nodes = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval', ...(withPublish ? ['publish'] : [])];
  const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes, topic: 'Five AI tools for cafés', targetSeconds: 15 });
  expect(r.status).toBe(201);
  const runId = r.body.runId as string;
  await until('client approval gate', () => get(s, `/runs/${runId}`).then((x) => x.body as Run), (x) => x.status === 'failed' || (x.status === 'waiting' && x.gateReason === 'client_approval'), 240_000);
  const version = await prisma.mediaVersion.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } });
  return { runId, versionId: version.id };
}
const approve = async (s: Session, runId: string) => expect((await send(s, 'post', `/runs/${runId}/gates/approval`, { decision: 'approved' })).status).toBeLessThan(300);

const target = (accountId: string, extra: object = {}) => ({ accountId, title: 'Five AI tools for cafés', caption: 'Save ten hours a week.', hashtags: ['#cafe', 'ai'], ...extra });

let s: Session;
let other: Session;
let clientId: string;
const acc: Record<string, string> = {};
let A: { runId: string; versionId: string; projectId: string };
let B: { runId: string; versionId: string; projectId: string };
let C: { runId: string; versionId: string; projectId: string };

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  s = await workspace('main');
  other = await workspace('other');
  const c = await send(s, 'post', '/clients', { name: `Brewline ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube', 'instagram'] });
  clientId = c.body.id;
  const [pa, pb, pc] = await Promise.all([project(s, clientId, 'A: pipeline publish'), project(s, clientId, 'B: chaos'), project(s, clientId, 'C: schedule')]);
  const [ra, rb, rc] = await Promise.all([runToApproval(s, pa, true), runToApproval(s, pb, false), runToApproval(s, pc, false)]);
  A = { ...ra, projectId: pa }; B = { ...rb, projectId: pb }; C = { ...rc, projectId: pc };
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('accounts (FR-PUB-01)', () => {
  it('connects through OAuth; tokens are stored encrypted and never returned', async () => {
    for (const p of ['youtube', 'instagram', 'facebook', 'threads']) acc[p] = await connect(s, clientId, p);
    const rows = await prisma.socialAccount.findMany({ where: { clientId } });
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.accessTokenEnc).toBeTruthy();
      expect(r.accessTokenEnc).not.toContain('sim-at-');
      expect(r.refreshTokenEnc).not.toContain('sim-rt-');
    }
    const list = await get(s, `/social-accounts?clientId=${clientId}`);
    expect(list.body.items).toHaveLength(4);
    expect(JSON.stringify(list.body)).not.toMatch(/sim-at-|sim-rt-|TokenEnc/);
    expect(list.body.items[0]).toMatchObject({ status: 'connected', simulated: true, clientId });
    expect(await prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: 'social_account.connect' } })).toBe(4);
  });

  it('Cancel on the consent page, a reused state and a foreign session are refused', async () => {
    const r1 = await get(s, `/social-accounts/connect/youtube?clientId=${clientId}`);
    const consent = await request(app.getHttpServer()).get(r1.headers.location!);
    const deny = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+error=access_denied)"/.exec(consent.text)![1]!;
    expect((await s.agent.get(deny)).headers.location).toMatch(/error=access_denied/);
    expect((await s.agent.get(deny)).headers.location).toMatch(/error=expired/); // one-time state
    const r2 = await get(s, `/social-accounts/connect/youtube?clientId=${clientId}`);
    const allow = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec((await request(app.getHttpServer()).get(r2.headers.location!)).text)![1]!;
    expect((await other.agent.get(allow)).headers.location).toMatch(/error=mismatch/);
    expect((await get(other, `/social-accounts/connect/youtube?clientId=${clientId}`)).status).toBe(404);
    // An open redirect is not possible through returnTo.
    const r3 = await get(s, `/social-accounts/connect/youtube?clientId=${clientId}&returnTo=//evil.test`);
    const allow3 = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec((await request(app.getHttpServer()).get(r3.headers.location!)).text)![1]!;
    expect((await s.agent.get(allow3)).headers.location).toMatch(/^\/social\?connected=youtube/);
  });
});

describe('E2E-06 / TC-PUB-02: the run publishes to YouTube + Instagram, Published only with the platform id', () => {
  it('approving the run makes its Publish step create posts that end Published with permalinks', async () => {
    await approve(s, A.runId);
    const run = await until('run A completes', () => get(s, `/runs/${A.runId}`).then((x) => x.body as Run), (x) => ['completed', 'failed'].includes(x.status), 120_000);
    expect(run.status).toBe('completed');
    const posts = await until('two posts', () => get(s, `/posts?projectId=${A.projectId}`).then((r) => r.body.items as PostV[]), (x) => x.length === 2 && x.every((p) => p.status === 'published'), 120_000);
    expect(posts.map((p) => p.platform).sort()).toEqual(['instagram', 'youtube']);
    for (const p of posts) {
      expect(p.externalPostId).toBeTruthy();
      expect(p.attempt?.state).toBe('published');
      expect(p.permalink).toMatch(new RegExp(`/api/v1/sim-platform/${p.platform}/${p.externalPostId}$`));
      const page = await request(app.getHttpServer()).get(new URL(p.permalink!).pathname);
      expect(page.status).toBe(200);
      expect(page.text).toContain(p.externalPostId!);
      const attempts = (await get(s, `/posts/${p.id}/attempts`)).body.items;
      expect(attempts[0].idempotencyKey).toBe(`${A.versionId}:${p.platform}:${acc[p.platform]}`);
      expect(attempts[0].events.map((e: { message: string }) => e.message).join(' | ')).toMatch(/Upload session created.*Upload accepted.*Published/);
    }
    const yt = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.youtube } });
    expect(await simPosts(yt.externalId)).toBe(1);
    const dash = (await get(s, '/dashboard')).body;
    expect(dash.published.total).toBeGreaterThanOrEqual(2);
  });

  it('TC-PUB-01: a post for an unapproved version → 409 APPROVAL_REQUIRED', async () => {
    const r = await send(s, 'post', `/versions/${B.versionId}/posts`, { targets: [target(acc.youtube)] });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'APPROVAL_REQUIRED', details: { mediaVersionId: B.versionId, approvalStatus: 'pending' } });
    const setup = (await get(s, `/versions/${B.versionId}/publish-setup`)).body;
    expect(setup).toMatchObject({ approved: false, approvalStatus: 'pending', clientId });
    expect(setup.accounts).toHaveLength(4);
    expect(setup.defaults.title).toBeTruthy();
  });

  it('FR-PUB-02: per-platform field limits are enforced with field paths', async () => {
    await approve(s, B.runId);
    await approve(s, C.runId);
    const r = await send(s, 'post', `/versions/${B.versionId}/posts`, { targets: [target(acc.threads, { caption: 'x'.repeat(520) }), target(acc.youtube, { title: '' })] });
    expect(r.status).toBe(400);
    const paths = (r.body.error.details as { path: (string | number)[] }[]).map((d) => d.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['targets.0.caption', 'targets.0.hashtags', 'targets.1.title']));
    expect((await send(other, 'post', `/versions/${B.versionId}/posts`, { targets: [target(acc.youtube)] })).status).toBe(404);
  });
});

describe('reliability (FR-PUB-06..08)', () => {
  it('CH-09: the worker "crashes" right after the platform accepted; recovery marks it published; the platform shows ONE post', async () => {
    const yt = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.youtube } });
    const before = await simPosts(yt.externalId);
    const r = await send(s, 'post', `/versions/${B.versionId}/posts`, { targets: [target(acc.youtube)], simulate: { crashAfterAccept: true } });
    expect(r.status).toBe(201);
    const p = await waitPost(s, r.body.items[0].id, (x) => x.status === 'published');
    expect(p.externalPostId).toBeTruthy();
    expect(await simPosts(yt.externalId)).toBe(before + 1);
    const ev = (await get(s, `/posts/${p.id}/attempts`)).body.items[0].events.map((e: { message: string }) => e.message).join(' | ');
    expect(ev).toMatch(/already published \(recovered\)/);
    expect(await prisma.publishAttempt.count({ where: { mediaVersionId: B.versionId, platform: 'youtube', accountId: acc.youtube, state: 'published' } })).toBe(1);
  });

  it('TC-PUB-04: the publish call times out although the platform posted; the retry reconciles to one post', async () => {
    const fb = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.facebook } });
    const r = await send(s, 'post', `/versions/${B.versionId}/posts`, { targets: [target(acc.facebook)], simulate: { timeoutAfterAccept: true } });
    const p = await waitPost(s, r.body.items[0].id, (x) => x.status === 'published');
    expect(await simPosts(fb.externalId)).toBe(1);
    const ev = (await get(s, `/posts/${p.id}/attempts`)).body.items[0].events.map((e: { message: string }) => e.message).join(' | ');
    expect(ev).toMatch(/Unconfirmed, will check before retrying: Could not confirm the publish: Timed out.*already published \(recovered\)/);
  });

  it('TC-PUB-03: Instagram daily limit reached → held with the reason and the next slot', async () => {
    await prisma.socialAccount.update({ where: { id: acc.instagram }, data: { simConfig: { dailyLimit: 1 } } }); // A already posted once today
    const r = await send(s, 'post', `/versions/${B.versionId}/posts`, { targets: [target(acc.instagram)] });
    const p = await waitPost(s, r.body.items[0].id, (x) => x.status === 'held');
    expect(p.holdReason).toMatch(/^Daily limit reached \(1\/1\), will post at \d{4}-/);
    const view = (await get(s, `/posts/${p.id}`)).body;
    const aPost = (await get(s, `/posts?projectId=${A.projectId}&platform=instagram`)).body.items[0];
    expect(Math.abs(new Date(view.nextTryAt).getTime() - (new Date(aPost.publishedAt).getTime() + 86_400_000))).toBeLessThan(5000);
    const accs = (await get(s, `/social-accounts?clientId=${clientId}`)).body.items as { platform: string; limit: { used: number; max: number } }[];
    expect(accs.find((x) => x.platform === 'instagram')!.limit).toMatchObject({ used: 1, max: 1 });
  });

  it('TC-PUB-05: a failed token refresh → that account needs_reconnect and its post is held; other accounts are unaffected; reconnecting resumes it', async () => {
    await prisma.socialAccount.update({ where: { id: acc.threads }, data: { simConfig: { refreshFails: true }, expiresAt: new Date(Date.now() - 1000) } });
    const r = await send(s, 'post', `/versions/${C.versionId}/posts`, { targets: [target(acc.threads, { caption: 'Short and sweet', hashtags: ['#cafe'] }), target(acc.facebook)] });
    const [th, fb] = r.body.items as PostV[];
    const heldTh = await waitPost(s, th!.id, (x) => x.status === 'held');
    expect(heldTh.holdReason).toMatch(/^Reconnect /);
    await waitPost(s, fb!.id, (x) => x.status === 'published');
    const a = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.threads } });
    expect(a.status).toBe('needs_reconnect');
    expect(a.statusReason).toMatch(/refresh failed/i);
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.youtube } })).status).toBe('connected');
    expect((await send(s, 'post', `/posts/${th!.id}/retry`)).status).toBe(409); // reconnect first
    await prisma.socialAccount.update({ where: { id: acc.threads }, data: { simConfig: {} } });
    await connect(s, clientId, 'threads');
    await waitPost(s, th!.id, (x) => x.status === 'published');
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.threads } })).status).toBe('connected');
  });

  it('TC-PUB-06: the file changed after approval (hash mismatch at upload time) → aborted with APPROVAL_REQUIRED; nothing uploaded', async () => {
    const v = await prisma.mediaVersion.findUniqueOrThrow({ where: { id: C.versionId } });
    const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: v.assetId } });
    const thumb = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: v.thumbAssetId! } });
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { storageKey: thumb.storageKey } }); // the stored file is now different bytes
    try {
      const yt = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.youtube } });
      const before = await prisma.simPlatformPost.count({ where: { accountExternalId: yt.externalId } });
      const r = await send(s, 'post', `/versions/${C.versionId}/posts`, { targets: [target(acc.youtube)] });
      const p = await waitPost(s, r.body.items[0].id, (x) => x.status === 'failed');
      expect(p.error).toMatch(/hash mismatch/);
      const att = (await get(s, `/posts/${p.id}/attempts`)).body.items[0];
      expect(att).toMatchObject({ state: 'failed', errorClass: 'APPROVAL_REQUIRED' });
      expect(await prisma.simPlatformPost.count({ where: { accountExternalId: yt.externalId } })).toBe(before);
    } finally {
      await prisma.mediaAsset.update({ where: { id: asset.id }, data: { storageKey: asset.storageKey } });
    }
  });

  it('retry of a failed post reuses the same idempotency key and publishes once', async () => {
    const failed = (await get(s, `/posts?projectId=${C.projectId}&platform=youtube`)).body.items[0] as PostV;
    expect(failed.status).toBe('failed');
    const key = (await get(s, `/posts/${failed.id}/attempts`)).body.items[0].idempotencyKey;
    expect((await send(s, 'post', `/posts/${failed.id}/retry`)).status).toBe(200);
    const p = await waitPost(s, failed.id, (x) => x.status === 'published');
    const att = (await get(s, `/posts/${p.id}/attempts`)).body.items[0];
    expect(att.idempotencyKey).toBe(key);
    expect(await prisma.publishAttempt.count({ where: { idempotencyKey: key } })).toBe(1);
  });
});

describe('scheduling (FR-PUB-04, FR-CAL-02)', () => {
  it('CH-12: a slot missed beyond the grace window asks a person; inside the window it publishes', async () => {
    await prisma.socialAccount.update({ where: { id: acc.instagram }, data: { simConfig: {} } });
    const later = new Date(Date.now() + 3600_000).toISOString();
    const held = (await get(s, `/posts?projectId=${B.projectId}&platform=instagram`)).body.items[0] as PostV;
    expect((await send(s, 'delete', `/posts/${held.id}`)).status).toBe(200); // cancel the limit-held one; frees the key
    const r = await send(s, 'post', `/versions/${B.versionId}/posts`, { targets: [target(acc.instagram, { publishAt: later })] });
    const ig = r.body.items[0] as PostV;
    expect(ig.status).toBe('scheduled');
    // "The system was off" across the slot: three hours ago, beyond the 60-minute grace.
    await prisma.post.update({ where: { id: ig.id }, data: { publishAt: new Date(Date.now() - 3 * 3600_000) } });
    const nd = await waitPost(s, ig.id, (x) => x.status === 'needs_decision');
    expect(nd.holdReason).toMatch(/^Missed its slot/);
    expect((await send(s, 'post', `/posts/${ig.id}/publish-now`)).status).toBe(200);
    await waitPost(s, ig.id, (x) => x.status === 'published');

    const r2 = await send(s, 'post', `/versions/${C.versionId}/posts`, { targets: [target(acc.instagram, { publishAt: later })] });
    const ig2 = r2.body.items[0] as PostV;
    await prisma.post.update({ where: { id: ig2.id }, data: { publishAt: new Date(Date.now() - 10 * 60_000) } }); // within the grace window
    await waitPost(s, ig2.id, (x) => x.status === 'published');
  });

  it('reschedule and edit before publishing; published posts are locked; cancel frees the slot', async () => {
    const inAnHour = new Date(Date.now() + 3600_000).toISOString();
    const r = await send(s, 'post', `/versions/${A.versionId}/posts`, { targets: [target(acc.facebook, { publishAt: inAnHour })] });
    expect(r.status).toBe(201);
    const p = r.body.items[0] as PostV;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const u = await send(s, 'patch', `/posts/${p.id}`, { publishAt: tomorrow, caption: 'New caption' });
    expect(u.status).toBe(200);
    expect(u.body).toMatchObject({ status: 'scheduled', caption: 'New caption', publishAt: tomorrow });
    expect((await send(s, 'patch', `/posts/${p.id}`, { publishAt: new Date(Date.now() - 3600_000).toISOString() })).status).toBe(400);
    const published = (await get(s, `/posts?projectId=${A.projectId}&platform=youtube`)).body.items[0] as PostV;
    expect(published.editable).toBe(false);
    expect((await send(s, 'patch', `/posts/${published.id}`, { caption: 'nope' })).status).toBe(409);
    expect((await send(s, 'delete', `/posts/${published.id}`)).status).toBe(409);
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const cal = (await get(s, `/posts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&clientId=${clientId}`)).body.items as PostV[];
    expect(cal.some((x) => x.id === p.id)).toBe(true);
    expect((await send(s, 'delete', `/posts/${p.id}`)).body.status).toBe('cancelled');
    expect((await get(other, `/posts/${p.id}`)).status).toBe(404);
    expect((await get(other, '/posts')).body.items).toHaveLength(0);
  });

  it('disconnect wipes tokens and pauses that account', async () => {
    const r = await send(s, 'delete', `/social-accounts/${acc.facebook}`);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('disconnected');
    const row = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.facebook } });
    expect(row.accessTokenEnc).toBeNull();
    expect((await send(s, 'post', `/versions/${C.versionId}/posts`, { targets: [target(acc.facebook)] })).status).toBe(400);
  });
});

describe('the Publish step without connected accounts', () => {
  it('finishes with a "nothing published" note and the run completes', async () => {
    const c = await send(s, 'post', '/clients', { name: `No accounts ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube', 'threads'] });
    const pid = await project(s, c.body.id, 'D: no accounts');
    const { runId } = await runToApproval(s, pid, true);
    await approve(s, runId);
    const run = await until('run D completes', () => get(s, `/runs/${runId}`).then((x) => x.body as Run), (x) => ['completed', 'failed'].includes(x.status), 120_000);
    expect(run.status).toBe('completed');
    const step = await prisma.workflowStep.findUniqueOrThrow({ where: { runId_node: { runId, node: 'publish' } } });
    const out = await prisma.stepOutput.findUniqueOrThrow({ where: { id: step.outputId! } });
    expect(out.data).toMatchObject({ postIds: [], skipped: expect.stringMatching(/^Nothing was published: connect YouTube, Threads for this client/) });
    expect((await get(s, `/posts?projectId=${pid}`)).body.items).toHaveLength(0);
  });
});
