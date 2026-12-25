/**
 * docs/38 §3.7 Hook lab.
 *  - Pure: the score (arm base + named heuristics) and its one-sentence why, the opening rewrite of scene 1, the
 *    simulated test numbers (deterministic, growing with time), what a decided test teaches the hook arms.
 *  - End to end (simulated AI): a video without a script is refused; three openings are written on the worker and come
 *    back ordered by score, each with a why; the client's own hook arm drives the base when it has one; an edit is
 *    scored again; a live test (simulated, labelled so) gathers numbers, refuses a second test and new openings while it
 *    runs; "Make B the main post" writes script v+1 with the new line 1, the video's features and the playbook's arms;
 *    auto-pick decides a due test on its own and leaves a fresh one alone.
 *  - Covers: YouTube thumbnails.set request; the simulated platform records the cover; the publisher sets the post's
 *    cover after publishing and a refused cover leaves the post published (logged and audited).
 *  - Limits: a read-only API key may read but not write; another workspace gets 404s.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { HOOK_SIM_TIME_SCALE, type HookLabView, type PickHookWinnerResult } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { HookLabService } from '../src/modules/learning/public/hook-lab';
import { withOpening } from '../src/modules/learning/internal/hook-lab.service';
import { baseScore, leaderOf, scoreHook, simulateMetrics, testObservations, turnWords } from '../src/modules/learning/internal/hook-score';
import { MediaService } from '../src/modules/media/public';
import { PublisherService } from '../src/modules/publishing/public';
import { YouTubeAdapter } from '../src/modules/publishing/internal/youtube';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const MIN = 60_000;
jest.setTimeout(180_000);
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);

let app: INestApplication;
let prisma: PrismaClient;

interface S { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function login(workspaceId: string, role: 'owner' | 'admin' | 'editor' = 'owner'): Promise<S> {
  const u = await prisma.user.create({ data: { email: `hooks-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: role, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.96.${ipSeq++}`).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId: u.id };
}
const post = (s: S, url: string, body?: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const patch = (s: S, url: string, body?: object) => s.agent.patch(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);

const HOOK = 'Most cafés waste money on this.';
/** A client, an Instagram project, a video with script v1 (scene 1 opens with the hook) and a master render. */
async function seedVideo(workspaceId: string, opts: { script?: boolean } = {}) {
  const client = await prisma.client.create({ data: { workspaceId, name: `Café ${randomUUID().slice(0, 4)}` } });
  const project = await prisma.project.create({ data: { workspaceId, clientId: client.id, title: 'Café tips', topic: 'AI tools for small cafés', platforms: ['instagram'] } });
  const video = await prisma.video.create({ data: { workspaceId, projectId: project.id, clientId: client.id, seq: 1 } });
  if (opts.script !== false) {
    await prisma.script.create({
      data: {
        workspaceId, projectId: project.id, videoId: video.id, version: 1, language: 'en', title: 'AI tools for cafés', hook: HOOK, hookType: 'bold_claim',
        body: 'Three tools that save time every morning.', cta: 'Follow for more.',
        scenes: [{ sceneNo: 1, text: `${HOOK} Here is what to do instead.`, caption: 'Stop wasting' }, { sceneNo: 2, text: 'Tool one books tables.', caption: 'Bookings' }, { sceneNo: 3, text: 'Tool two orders stock.', caption: 'Stock' }],
        estDurationMs: 20_000, targetMs: 30_000, source: 'generated', bannedFound: [],
      },
    });
  }
  const mv = await prisma.mediaVersion.create({ data: { workspaceId, projectId: project.id, videoId: video.id, version: 1, assetId: randomUUID(), sha256: 'e'.repeat(64), durationMs: 21_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
  return { client, project, video, mv };
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('scoring and simulation (pure)', () => {
  it('base from the arm, named heuristics, one sentence why', () => {
    expect(baseScore(0)).toBe(62);
    expect(baseScore(1.2)).toBeGreaterThan(80);
    expect(baseScore(-1.2)).toBeLessThan(44);
    expect(turnWords('Your café is losing 2 hours a day to this')).toBe(10);
    expect(turnWords('I replaced my manager with three apps. Here is what broke')).toBe(7);

    const prior = { source: 'prior' as const, n: 0, mean: 0 };
    const short = scoreHook({ hookText: 'Your café loses 2 hours a day', coverText: 'LOSING 2 HOURS', hookType: 'statistic' }, prior);
    expect(short.factors.map((f) => f.key)).toEqual(['base', 'turn', 'number', 'cover']);
    expect(short.score).toBe(62 + 6 + 5 + 4);
    expect(short.why).toMatch(/^No results for statistic hooks yet/);
    expect(short.why.split('. ').length).toBe(1); // one sentence

    const long = scoreHook({ hookText: 'I replaced the manager of my small corner café with three different apps and here is what broke', coverText: 'WHAT BROKE WHEN I REPLACED MY MANAGER', hookType: 'story' }, prior);
    expect(long.score).toBeLessThan(short.score);
    expect(long.why).toMatch(/words before the turn; try cutting it to 7/);

    const client = scoreHook({ hookText: 'Why do cafés lose money?', coverText: 'WHY?', hookType: 'question' }, { source: 'client', n: 6, mean: 0.6 });
    expect(client.why).toMatch(/^Question hooks did clearly better than usual for this client \(6 posts\)/);
  });

  it('rewrites the opening of scene 1: the old hook where it appears, else the first sentence', () => {
    expect(withOpening(`${HOOK} Here is what to do.`, HOOK, 'Why do cafés lose money?')).toBe('Why do cafés lose money? Here is what to do.');
    expect(withOpening('Something else first. Then more.', HOOK, 'New line')).toBe('New line. Then more.');
  });

  it('simulated numbers are repeatable, grow with time and usually follow the prediction; a decided test teaches the arms', () => {
    const v = [
      { label: 'A' as const, score: 60, hookText: 'a', coverText: 'A', hookType: 'statistic' as const, shownAs: 'Main post' },
      { label: 'B' as const, score: 85, hookText: 'b', coverText: 'B', hookType: 'question' as const, shownAs: 'Trial reel' },
      { label: 'C' as const, score: 70, hookText: 'c', coverText: 'C', hookType: 'story' as const, shownAs: 'Trial reel' },
    ];
    expect(simulateMetrics('t1', v, 0).every((r) => r.views === 0)).toBe(true);
    const at10 = simulateMetrics('t1', v, 10);
    const at40 = simulateMetrics('t1', v, 40);
    expect(simulateMetrics('t1', v, 40)).toEqual(at40);
    expect(at40.every((r, i) => r.views > at10[i]!.views && r.hold3s === at10[i]!.hold3s)).toBe(true);
    expect(leaderOf(simulateMetrics('t1', v, 0))).toBeNull();
    // Over many tests the best-predicted opening leads most of the time, not always.
    const leaders = Array.from({ length: 200 }, (_, i) => leaderOf(simulateMetrics(`seed-${i}`, v, 30)));
    const b = leaders.filter((l) => l === 'B').length;
    expect(b).toBeGreaterThan(120);
    expect(b).toBeLessThan(200);
    const obs = testObservations(at40);
    expect(obs).toHaveLength(3);
    const lead = at40.find((r) => r.label === leaderOf(at40))!;
    expect(obs.find((o) => o.hookType === lead.hookType)!.score).toBe(Math.max(...obs.map((o) => o.score)));
    expect(Math.max(...obs.map((o) => Math.abs(o.score)))).toBeLessThanOrEqual(1);
    expect(testObservations([{ hookType: 'question', views: 10, hold3s: 0.5 }])).toEqual([]);
  });
});

describe('Hook lab end to end', () => {
  let ws: string;
  let owner: S;
  let seed: Awaited<ReturnType<typeof seedVideo>>;

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: 'Hooks', defaultVideoMode: 'cheap' } })).id;
    owner = await login(ws, 'owner');
    seed = await seedVideo(ws);
  });

  it('refuses a video without a script', async () => {
    const bare = await seedVideo(ws, { script: false });
    const v = (await get(owner, `/videos/${bare.video.id}/hooks`)).body as HookLabView;
    expect(v.blocked).toMatch(/script first/);
    const r = await post(owner, `/videos/${bare.video.id}/hooks`, {});
    expect(r.status).toBe(409);
    expect(r.body.error.details).toEqual({ reason: 'no_script' });
  });

  it('writes three openings on the worker, ordered by predicted score, each with a why', async () => {
    const before = await prisma.aiUsage.count({ where: { workspaceId: ws } });
    const empty = (await get(owner, `/videos/${seed.video.id}/hooks`)).body as HookLabView;
    expect(empty).toMatchObject({ variants: [], test: null, blocked: null, currentHook: HOOK, scriptVersion: 1, simulatedTests: true });
    const r = await post(owner, `/videos/${seed.video.id}/hooks`, {});
    expect(r.status).toBe(200);
    const v = r.body as HookLabView;
    expect(v.variants).toHaveLength(3);
    expect(v.variants.map((x) => x.label).sort()).toEqual(['A', 'B', 'C']);
    expect(new Set(v.variants.map((x) => x.hookType))).toEqual(new Set(['statistic', 'question', 'story']));
    for (let i = 1; i < 3; i++) expect(v.variants[i - 1]!.score).toBeGreaterThanOrEqual(v.variants[i]!.score);
    for (const x of v.variants) {
      expect(x.why.length).toBeGreaterThan(20);
      expect(x.basis.source).toBe('prior');
      expect(x.factors[0]!.key).toBe('base');
      expect(x.score).toBe(Math.max(5, Math.min(97, x.factors.reduce((s, f) => s + f.points, 0))));
      expect(x.simulated).toBe(true);
      expect(x.scriptVersion).toBe(1);
    }
    expect(v.variants.find((x) => x.hookType === 'question')!.hookText).toMatch(/AI tools for small cafés\?$/);
    expect(await prisma.aiUsage.count({ where: { workspaceId: ws } })).toBe(before + 1);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'hooks.generate' } })).toBe(1);
  });

  it("uses the client's own hook arm when it has one", async () => {
    const q0 = ((await get(owner, `/videos/${seed.video.id}/hooks`)).body as HookLabView).variants.find((x) => x.hookType === 'question')!;
    await prisma.clientPlaybook.create({
      data: { workspaceId: ws, clientId: seed.client.id, version: 1, status: 'not_enough_data', goal: 'reach', sampleSize: 8, arms: [{ hookType: 'question', mean: 1.2, n: 8 }, { hookType: 'statistic', mean: 0, n: 0 }, { hookType: 'story', mean: 0, n: 0 }] },
    });
    const v = (await post(owner, `/videos/${seed.video.id}/hooks`, {})).body as HookLabView;
    const q = v.variants.find((x) => x.hookType === 'question')!;
    expect(q.basis).toEqual({ source: 'client', n: 8, mean: 1.2 });
    expect(q.score).toBeGreaterThan(q0.score);
    expect(q.why).toMatch(/for this client \(8 posts\)/);
    expect(v.variants[0]!.hookType).toBe('question'); // now the best
    expect(v.variants.find((x) => x.hookType === 'story')!.basis.source).toBe('prior');
  });

  it('an edited opening is scored again', async () => {
    const v0 = (await get(owner, `/videos/${seed.video.id}/hooks`)).body as HookLabView;
    const c0 = v0.variants.find((x) => x.label === 'C')!;
    const r = await patch(owner, `/videos/${seed.video.id}/hooks/C`, { hookText: 'I spent a whole month replacing every single part of my small café with apps and this broke', coverText: 'EVERYTHING THAT BROKE IN MY CAFE THIS MONTH' });
    expect(r.status).toBe(200);
    const c = (r.body as HookLabView).variants.find((x) => x.label === 'C')!;
    expect(c.score).toBeLessThan(c0.score);
    expect(c.why).toMatch(/words before the turn/);
    expect((await patch(owner, `/videos/${seed.video.id}/hooks/D`, { coverText: 'X' })).status).toBe(400);
    // Put it back to a short one for the test below.
    await patch(owner, `/videos/${seed.video.id}/hooks/C`, { hookText: c0.hookText, coverText: c0.coverText });
  });

  it('live test (simulated) → numbers → "Make B the main post" → script v2, video features, playbook arms', async () => {
    const start = await post(owner, `/videos/${seed.video.id}/hooks/test`, { autoPick: false });
    expect(start.status).toBe(201);
    const t0 = (start.body as HookLabView).test!;
    expect(t0).toMatchObject({ status: 'running', simulated: true, autoPick: false, totalViews: 0, leader: null, winnerLabel: null, autoPickAt: null });
    expect(t0.metrics.map((m) => m.shownAs)).toEqual(['Main post', 'Trial reel', 'Trial reel']);
    expect((await post(owner, `/videos/${seed.video.id}/hooks/test`, {})).status).toBe(409);
    expect((await post(owner, `/videos/${seed.video.id}/hooks`, {})).status).toBe(409);
    expect((await patch(owner, `/videos/${seed.video.id}/hooks/A`, { coverText: 'NOPE' })).status).toBe(409);

    // 30 real minutes = 30 hours on the simulated test's clock.
    await prisma.hookTest.updateMany({ where: { videoId: seed.video.id, status: 'running' }, data: { startedAt: new Date(Date.now() - 30 * MIN) } });
    const live = (await get(owner, `/videos/${seed.video.id}/hooks`)).body as HookLabView;
    expect(live.test!.hoursIn).toBeGreaterThanOrEqual(29.9);
    expect(live.test!.totalViews).toBeGreaterThan(500);
    expect(live.test!.leader).toMatch(/^[ABC]$/);
    expect(live.test!.metrics.every((m) => m.hold3s > 0 && m.hold3s < 1 && m.avgWatched > 0 && m.shares >= 0)).toBe(true);
    expect(await patch(owner, `/videos/${seed.video.id}/hooks/test`, { autoPick: true }).then((r) => (r.body as HookLabView).test!.autoPick)).toBe(true);
    await patch(owner, `/videos/${seed.video.id}/hooks/test`, { autoPick: false });

    const b = live.variants.find((x) => x.label === 'B')!;
    const armsBefore = (await prisma.clientPlaybook.findFirst({ where: { clientId: seed.client.id }, orderBy: { version: 'desc' } }))!;
    const r = await post(owner, `/videos/${seed.video.id}/hooks/winner`, { label: 'B' });
    expect(r.status).toBe(200);
    const res = r.body as PickHookWinnerResult;
    expect(res.applied).toEqual({ scriptVersion: 2, note: null });
    expect(res.rerender).toBeNull();
    expect(res.view.test).toMatchObject({ status: 'decided', winnerLabel: 'B', decidedBy: 'manual', appliedScriptVersion: 2 });
    expect(res.view.currentHook).toBe(b.hookText);

    const v2 = await prisma.script.findFirstOrThrow({ where: { videoId: seed.video.id, version: 2 } });
    expect(v2.hook).toBe(b.hookText);
    expect((v2.scenes as { text: string }[])[0]!.text).toBe(`${b.hookText} Here is what to do instead.`);
    expect((v2.scenes as { text: string }[])[1]!.text).toBe('Tool one books tables.');
    expect(v2.basedOnVersion).toBe(1);

    const vf = await prisma.videoFeature.findUniqueOrThrow({ where: { mediaVersionId: seed.mv.id } });
    expect(vf).toMatchObject({ hookText: b.hookText, hookType: b.hookType, hookTypeSource: 'hook_lab', videoId: seed.video.id });

    // The decided test reached the hook arms: a playbook version with one more observation per variant's hook type.
    const pb = (await prisma.clientPlaybook.findFirst({ where: { clientId: seed.client.id }, orderBy: { version: 'desc' } }))!;
    expect(pb.version).toBeGreaterThan(armsBefore.version);
    const arms = pb.arms as { hookType: string; n: number; mean: number }[];
    for (const t of ['statistic', 'question', 'story']) expect(arms.find((a) => a.hookType === t)!.n).toBe(1);
    const decided = await prisma.hookTest.findFirstOrThrow({ where: { videoId: seed.video.id } });
    expect((decided.metrics as unknown[]).length).toBe(3);
    // No PostOutcome is invented for a test.
    expect(await prisma.postOutcome.count({ where: { clientId: seed.client.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'hooks.winner' } })).toBe(1);

    // The same openings can be tested again (auto-pick on by default): used by the next case.
    expect((await post(owner, `/videos/${seed.video.id}/hooks/test`, {})).status).toBe(201);
  });

  it('auto-pick decides a due test on its own (48 h or 2,000 views) and leaves a fresh one alone', async () => {
    const hooks = app.get(HookLabService);
    // The test started at the end of the previous case is fresh: not decided.
    expect(await hooks.tick()).toEqual([]);
    const running = await prisma.hookTest.findFirstOrThrow({ where: { videoId: seed.video.id, status: 'running' } });
    expect(running.autoPick).toBe(true);
    await prisma.hookTest.update({ where: { id: running.id }, data: { startedAt: new Date(Date.now() - (48 * 60 * MIN) / HOOK_SIM_TIME_SCALE - MIN) } });
    const decided = await hooks.tick();
    expect(decided).toContain(running.id);
    const t = await prisma.hookTest.findUniqueOrThrow({ where: { id: running.id } });
    expect(t).toMatchObject({ status: 'decided', decidedBy: 'auto' });
    const view = (await get(owner, `/videos/${seed.video.id}/hooks`)).body as HookLabView;
    expect(view.test!.winnerLabel).toBe(view.test!.leader);
    const winner = view.variants.find((x) => x.label === t.winnerLabel)!;
    const latest = await prisma.script.findFirstOrThrow({ where: { videoId: seed.video.id }, orderBy: { version: 'desc' } });
    expect(latest.hook).toBe(winner.hookText);
    expect(t.appliedScriptVersion).toBe(latest.version);
    // New openings after a decided test start without a test.
    const fresh = (await post(owner, `/videos/${seed.video.id}/hooks`, {})).body as HookLabView;
    expect(fresh.test).toBeNull();
  });

  it('"Apply and re-render" says why it cannot start without a run', async () => {
    const r = await post(owner, `/videos/${seed.video.id}/hooks/winner`, { label: 'C', rerender: true });
    expect(r.status).toBe(200);
    const res = r.body as PickHookWinnerResult;
    expect(res.view.test).toMatchObject({ status: 'decided', winnerLabel: 'C', decidedBy: 'manual', simulated: false, metrics: [] });
    expect(res.rerender).toMatchObject({ started: false });
    expect(res.rerender!.message).toMatch(/no run yet/);
  });

  it('a read-only API key may read but not write; another workspace gets 404s', async () => {
    const admin = await login(ws, 'admin');
    const k = await post(admin, '/api-keys', { name: 'hooks read', scopes: ['read'] });
    expect(k.status).toBe(201);
    const bearer = { Authorization: `Bearer ${k.body.key as string}` };
    const server = app.getHttpServer();
    expect((await request(server).get(`${API}/videos/${seed.video.id}/hooks`).set(bearer)).status).toBe(200);
    expect((await request(server).post(`${API}/videos/${seed.video.id}/hooks`).set(bearer).send({})).status).toBe(403);
    expect((await request(server).post(`${API}/videos/${seed.video.id}/hooks/winner`).set(bearer).send({ label: 'A' })).status).toBe(403);
    expect((await request(server).post(`${API}/videos/${seed.video.id}/hooks/test`).set(bearer).send({})).status).toBe(403);

    const otherWs = (await prisma.workspace.create({ data: { name: 'Other', defaultVideoMode: 'cheap' } })).id;
    const other = await login(otherWs, 'owner');
    expect((await get(other, `/videos/${seed.video.id}/hooks`)).status).toBe(404);
    expect((await post(other, `/videos/${seed.video.id}/hooks`, {})).status).toBe(404);
    expect((await post(other, `/videos/${seed.video.id}/hooks/test`, {})).status).toBe(404);
    expect((await post(other, `/videos/${seed.video.id}/hooks/winner`, { label: 'A' })).status).toBe(404);
    expect((await patch(other, `/videos/${seed.video.id}/hooks/A`, { coverText: 'X' })).status).toBe(404);
  });
});

describe('covers', () => {
  it('YouTube: thumbnails.set with the picture after the upload; refuses other formats and pictures over 2 MB', async () => {
    const calls: { url: string; method: string; headers: Record<string, string>; bytes: number }[] = [];
    const http = (async (input: string | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers).entries()), bytes: (init.body as Uint8Array | undefined)?.length ?? 0 });
      return new Response(JSON.stringify({ items: [{ default: { url: 'https://i.ytimg.com/x.jpg' } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const yt = new YouTubeAdapter({ clientId: 'c', clientSecret: 's', redirectUri: 'https://app.example/cb', dailyUploads: 6 }, null, http);
    const account = { platform: 'youtube' as const, externalId: 'UC1', displayName: 'Acme', simConfig: null, accessToken: 'ya29.t' };
    await yt.setCover(account, 'vid123', { assetId: 'a', bytes: Buffer.alloc(1234, 1), mime: 'image/png' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=vid123&uploadType=media', method: 'POST', bytes: 1234 });
    expect(calls[0]!.headers).toMatchObject({ authorization: 'Bearer ya29.t', 'content-type': 'image/png' });
    await expect(yt.setCover(account, 'vid123', { assetId: 'a', bytes: Buffer.alloc(10), mime: 'image/webp' })).rejects.toThrow(/JPEG or PNG/);
    await expect(yt.setCover(account, 'vid123', { assetId: 'a', bytes: Buffer.alloc(2 * 1024 * 1024 + 1), mime: 'image/jpeg' })).rejects.toThrow(/over 2 MB/);
    expect(calls).toHaveLength(1);
  });

  it('the publisher sets the cover of a published post (simulated YouTube); a refused cover leaves the post published', async () => {
    const ws = (await prisma.workspace.create({ data: { name: 'Covers', defaultVideoMode: 'cheap' } })).id;
    const s = await seedVideo(ws);
    const media = app.get(MediaService);
    // A 1×1 PNG.
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
    const cover = await media.put({ workspaceId: ws, projectId: s.project.id, videoId: s.video.id, kind: 'image', body: png, mime: 'image/png', idempotencyKey: `cover-${randomUUID()}` });
    const publisher = app.get(PublisherService) as unknown as { applyCover(p: unknown, externalId: string): Promise<void> };

    for (const coverFails of [false, true]) {
      const acc = await prisma.socialAccount.create({ data: { workspaceId: ws, clientId: s.client.id, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'yt', scopes: [], simulated: true, status: 'connected', simConfig: coverFails ? { coverFails: true } : undefined } });
      const externalId = `yt_${randomUUID().slice(0, 8)}`;
      await prisma.simPlatformPost.create({ data: { platform: 'youtube', accountExternalId: acc.externalId, containerId: `ytc_${randomUUID()}`, externalId, tag: 'cf:x', status: 'published', publishedAt: new Date() } });
      const p = await prisma.post.create({ data: { workspaceId: ws, projectId: s.project.id, videoId: s.video.id, clientId: s.client.id, mediaVersionId: s.mv.id, accountId: acc.id, platform: 'youtube', status: 'published', externalPostId: externalId, publishedAt: new Date(), coverAssetId: cover.id } });
      await prisma.publishAttempt.create({ data: { workspaceId: ws, postId: p.id, idempotencyKey: `${s.mv.id}:youtube:${acc.id}`, mediaVersionId: s.mv.id, platform: 'youtube', accountId: acc.id, state: 'published', tag: 'cf:x', externalPostId: externalId, events: [] } });
      await publisher.applyCover(p, externalId);
      const sim = await prisma.simPlatformPost.findUniqueOrThrow({ where: { externalId } });
      const events = ((await prisma.publishAttempt.findUniqueOrThrow({ where: { postId: p.id } })).events as { message: string }[]).map((e) => e.message);
      expect((await prisma.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('published');
      if (!coverFails) {
        expect(sim.coverAssetId).toBe(cover.id);
        expect(events).toContain('Cover set');
      } else {
        expect(sim.coverAssetId).toBeNull();
        expect(events.some((m) => /Published, but the cover was not set: .*custom thumbnails/.test(m))).toBe(true);
        expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'post.cover_failed', targetId: p.id } })).toBe(1);
      }
    }
  });

  it('a winning opening with a cover picture puts it on the posts that have not gone out', async () => {
    const ws = (await prisma.workspace.create({ data: { name: 'Cover winner', defaultVideoMode: 'cheap' } })).id;
    const o = await login(ws, 'owner');
    const s = await seedVideo(ws);
    const media = app.get(MediaService);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
    const cover = await media.put({ workspaceId: ws, projectId: s.project.id, kind: 'image', body: png, mime: 'image/png', idempotencyKey: `cover-${randomUUID()}` });
    const acc = await prisma.socialAccount.create({ data: { workspaceId: ws, clientId: s.client.id, platform: 'instagram', externalId: `sim-ig-${randomUUID()}`, displayName: 'ig', scopes: [], simulated: true, status: 'connected' } });
    const later = await prisma.post.create({ data: { workspaceId: ws, projectId: s.project.id, videoId: s.video.id, clientId: s.client.id, mediaVersionId: s.mv.id, accountId: acc.id, platform: 'instagram', status: 'scheduled', publishAt: new Date(Date.now() + 86_400_000) } });
    const acc2 = await prisma.socialAccount.create({ data: { workspaceId: ws, clientId: s.client.id, platform: 'instagram', externalId: `sim-ig-${randomUUID()}`, displayName: 'ig 2', scopes: [], simulated: true, status: 'connected' } });
    const out = await prisma.post.create({ data: { workspaceId: ws, projectId: s.project.id, videoId: s.video.id, clientId: s.client.id, mediaVersionId: s.mv.id, accountId: acc2.id, platform: 'instagram', status: 'published', externalPostId: `ig_${randomUUID().slice(0, 8)}`, publishedAt: new Date() } });
    expect((await post(o, `/videos/${s.video.id}/hooks`, {})).status).toBe(200);
    const bad = await patch(o, `/videos/${s.video.id}/hooks/A`, { coverAssetId: randomUUID() });
    expect(bad.status).toBe(404);
    expect((await patch(o, `/videos/${s.video.id}/hooks/A`, { coverAssetId: cover.id })).status).toBe(200);
    const r = await post(o, `/videos/${s.video.id}/hooks/winner`, { label: 'A' });
    expect(r.status).toBe(200);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: later.id } })).coverAssetId).toBe(cover.id);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: out.id } })).coverAssetId).toBeNull();
  });
});
