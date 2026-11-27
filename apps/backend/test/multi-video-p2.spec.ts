/**
 * Multi-video projects, P2 (docs/23, ADR-013): a project holds many videos and the backend works per video.
 * Videos API; per-video version numbers; old project routes = the newest video; one active run per video (two
 * videos of one project run side by side); a video's settings override the project's; ideas are a project backlog
 * (one idea serves one video); billing counts videos, not projects; video status follows its runs.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { EntitlementsService } from '../src/modules/billing/public/entitlements';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.77.${ipSeq++}`;
jest.setTimeout(180_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function tenant(key: string): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `MV2 ${key}` } });
  const now = Date.now();
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: 'agency', status: 'active', periodStart: new Date(now - DAY), periodEnd: new Date(now + 29 * DAY) } });
  const email = `mv2-${key}-${now}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `MV2 ${key}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws.id, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const patch = (s: Session, url: string, body: object, etag: string) => s.agent.patch(`${API}${url}`).set('X-CSRF-Token', s.csrf).set('If-Match', etag).send(body);

type Run = { status: string; videoId: string; steps: { node: string; status: string; output: Record<string, unknown> | null }[] };
async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 60_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (pred(last!)) return last!;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`timeout; last: ${last?.status} ${last?.steps.map((x) => `${x.node}:${x.status}`).join(' ')}`);
}

/** A client + project through the API (so Video #1 is created the way the app does it). */
async function project(s: Session, extra: object = {}) {
  const c = await post(s, '/clients', { name: `DPK ${randomUUID().slice(0, 4)}` });
  expect(c.status).toBe(201);
  const p = await post(s, '/projects', { clientId: c.body.id, title: 'DPK Sales & Branding', topic: 'Diwali sale on kitchen appliances', targetSeconds: 45, platforms: ['youtube', 'instagram'], ...extra });
  expect(p.status).toBe(201);
  return { clientId: c.body.id as string, projectId: p.body.id as string };
}
const script = (title: string) => ({
  language: 'en', basedOnVersion: 0, title, hook: 'Stop scrolling, this is the deal of the year.', body: 'Body text for the video.', cta: 'Visit the store today.',
  scenes: [{ sceneNo: 1, text: 'First scene narration for the test.', caption: 'Scene one' }, { sceneNo: 2, text: 'Second scene narration here.', caption: 'Scene two' }, { sceneNo: 3, text: 'Third and last scene narration.', caption: 'Scene three' }],
});
const quickRun = (hang = false) => ({ templateKey: 'custom', nodes: ['script'], simulate: { fakeMedia: true, ...(hang ? { hangNode: 'script' } : {}) } });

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

describe('videos API', () => {
  it('a new project has Video #1 that follows the project; more videos get #2, #3 with their own settings', async () => {
    const s = await tenant('api');
    const { projectId } = await project(s);
    const list = await get(s, `/projects/${projectId}/videos`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ seq: 1, title: 'DPK Sales & Branding', status: 'planned', origin: 'manual', targetSeconds: 45, platforms: ['youtube', 'instagram'] });
    expect(list.body.counts).toEqual({ planned: 1 });

    const v2 = await post(s, `/projects/${projectId}/videos`, { topic: 'Customer review: the 5-in-1 mixer', targetSeconds: 30, platforms: ['instagram'], slotAt: '2026-12-01T03:30:00Z' });
    expect(v2.status).toBe(201);
    expect(v2.body).toMatchObject({ seq: 2, title: 'DPK Sales & Branding #2', topic: 'Customer review: the 5-in-1 mixer', targetSeconds: 30, platforms: ['instagram'], slotAt: '2026-12-01T03:30:00.000Z' });
    expect(v2.body.overrides.sort()).toEqual(['platforms', 'slotAt', 'targetSeconds', 'topic']);
    expect(v2.body.settings).toMatchObject({ language: 'en', videoMode: 'cheap', targetSeconds: 30 });
    // Same slot twice in one project → 409.
    expect((await post(s, `/projects/${projectId}/videos`, { slotAt: '2026-12-01T03:30:00Z' })).status).toBe(409);

    // A project edit reaches videos that do not override that setting, not the ones that do.
    const proj = await get(s, `/projects/${projectId}`);
    expect((await patch(s, `/projects/${projectId}`, { targetSeconds: 60 }, proj.headers.etag)).status).toBe(200);
    const after = (await get(s, `/projects/${projectId}/videos`)).body.items;
    expect(after.find((v: { seq: number }) => v.seq === 1).targetSeconds).toBe(60);
    expect(after.find((v: { seq: number }) => v.seq === 2).targetSeconds).toBe(30);

    // PATCH with If-Match; null = back to the project's value.
    const d = await get(s, `/videos/${v2.body.id}`);
    const up = await patch(s, `/videos/${v2.body.id}`, { targetSeconds: null, title: 'Mixer review' }, d.headers.etag);
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ title: 'Mixer review', targetSeconds: 60 });
    expect((await patch(s, `/videos/${v2.body.id}`, { title: 'stale' }, d.headers.etag)).status).toBe(412);

    // Another workspace cannot see it.
    const other = await tenant('api-other');
    expect((await get(other, `/videos/${v2.body.id}`)).status).toBe(404);
    expect((await get(other, `/projects/${projectId}/videos`)).status).toBe(404);

    // Cancel: allowed while nothing is running or scheduled.
    const c = await post(s, `/videos/${v2.body.id}/cancel`);
    expect(c.status).toBe(200);
    expect(c.body.status).toBe('cancelled');
    expect((await post(s, `/videos/${v2.body.id}/runs`, quickRun())).status).toBe(409);
  });
});

describe('content per video', () => {
  it('script versions are numbered per video; project routes show the newest video', async () => {
    const s = await tenant('content');
    const { projectId } = await project(s);
    const v1 = (await get(s, `/projects/${projectId}/videos`)).body.items[0].id as string;
    const a = await post(s, `/videos/${v1}/scripts`, script('Diwali offer'));
    expect([a.status, JSON.stringify(a.body.error ?? null)]).toEqual([201, "null"]);
    expect(a.body.version).toBe(1);
    const v2 = (await post(s, `/projects/${projectId}/videos`, { topic: 'Founder story' })).body.id as string;
    const b = await post(s, `/videos/${v2}/scripts`, script('Founder story'));
    expect(b.status).toBe(201);
    expect(b.body.version).toBe(1); // per video, not per project
    expect((await get(s, `/videos/${v1}/scripts`)).body.current.title).toBe('Diwali offer');
    expect((await get(s, `/videos/${v2}/scripts`)).body.current.title).toBe('Founder story');
    // The original project route = the newest video.
    expect((await get(s, `/projects/${projectId}/scripts`)).body.current.title).toBe('Founder story');
    const rows = await prisma.script.findMany({ where: { projectId }, select: { videoId: true, version: true } });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.videoId))).toEqual(new Set([v1, v2]));
  });

  it('ideas are a project backlog: one idea serves one video', async () => {
    const s = await tenant('ideas');
    const { projectId } = await project(s);
    const v1 = (await get(s, `/projects/${projectId}/videos`)).body.items[0].id as string;
    const v2 = (await post(s, `/projects/${projectId}/videos`, {})).body.id as string;
    await prisma.contentIdea.createMany({
      data: [1, 2, 3].map((rank) => ({ workspaceId: s.workspaceId, projectId, setVersion: 1, rank, hook: `Idea ${rank}`, angle: 'a', format: 'listicle', whyNow: 'w', score: 90 - rank, source: {}, sourceKey: `t-${projectId}` })),
    });
    const ideas = (await get(s, `/videos/${v1}/ideas`)).body.items as { id: string; rank: number }[];
    const first = ideas.find((i) => i.rank === 1)!.id;
    const r1 = await post(s, `/videos/${v1}/ideas/${first}/choose`);
    expect(r1.status).toBe(200);
    expect(r1.body.items.find((i: { id: string }) => i.id === first)).toMatchObject({ chosen: true, chosenBy: 'user', usedByVideoId: v1 });
    // Video 2 sees it as used by video 1, not chosen by itself, and cannot take it.
    expect((await get(s, `/videos/${v2}/ideas`)).body.items.find((i: { id: string }) => i.id === first)).toMatchObject({ chosen: false, usedByVideoId: v1 });
    const clash = await post(s, `/videos/${v2}/ideas/${first}/choose`);
    expect(clash.status).toBe(409);
    expect(clash.body.error.message).toMatch(/already used by video #1/);
    const second = ideas.find((i) => i.rank === 2)!.id;
    expect((await post(s, `/videos/${v2}/ideas/${second}/choose`)).status).toBe(200);
    // Video 1 switching ideas gives its old one back to the backlog.
    const third = ideas.find((i) => i.rank === 3)!.id;
    await post(s, `/videos/${v1}/ideas/${third}/choose`);
    const backlog = await prisma.contentIdea.findMany({ where: { projectId }, orderBy: { rank: 'asc' }, select: { videoId: true, chosen: true } });
    expect(backlog.map((x) => x.videoId)).toEqual([null, v2, v1]);
    expect((await prisma.video.findUniqueOrThrow({ where: { id: v1 } })).ideaId).toBe(third);
  });
});

describe('runs per video', () => {
  it('two videos of one project run side by side; one active run per video; status follows the run', async () => {
    const s = await tenant('runs');
    const { projectId } = await project(s);
    const v1 = (await get(s, `/projects/${projectId}/videos`)).body.items[0].id as string;
    const v2 = (await post(s, `/projects/${projectId}/videos`, { topic: 'Behind the scenes at the DPK warehouse' })).body.id as string;

    const r1 = await post(s, `/videos/${v1}/runs`, quickRun(true));
    expect(r1.status).toBe(201);
    expect(r1.body.videoId).toBe(v1);
    expect((await get(s, `/videos/${v1}`)).body.status).toBe('producing');
    // Same video again → 409; the other video → fine.
    const again = await post(s, `/videos/${v1}/runs`, quickRun());
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('RUN_ALREADY_ACTIVE');
    const r2 = await post(s, `/videos/${v2}/runs`, quickRun());
    expect(r2.status).toBe(201);
    const done = await waitRun(s, r2.body.runId, (x) => x.status === 'completed');
    expect(done.videoId).toBe(v2);

    // The run wrote video 2's script (topic from the video), not video 1's.
    const sc = await prisma.script.findFirstOrThrow({ where: { runId: r2.body.runId } });
    expect(sc.videoId).toBe(v2);
    expect((await get(s, `/videos/${v2}/scripts`)).body.current.version).toBe(1);
    expect((await get(s, `/videos/${v1}/scripts`)).body.current).toBeNull();

    // Lists filter by video; the old project route starts a run on the newest video.
    expect((await get(s, `/videos/${v1}/runs`)).body.items.map((x: { id: string }) => x.id)).toEqual([r1.body.runId]);
    expect((await get(s, `/projects/${projectId}/runs`)).body.items).toHaveLength(2);
    await post(s, `/runs/${r1.body.runId}/commands`, { command: 'stop' });
    await waitRun(s, r1.body.runId, (x) => x.status === 'cancelled');
    const viaProject = await post(s, `/projects/${projectId}/runs`, quickRun());
    expect(viaProject.status).toBe(201);
    expect(viaProject.body.videoId).toBe(v2);
    await waitRun(s, viaProject.body.runId, (x) => x.status === 'completed');
    expect((await get(s, `/videos/${v2}/scripts`)).body.current.version).toBe(2);
  });
});

describe('billing per video (ADR-013)', () => {
  it('two videos in one project are two videos; a re-render of the same video is not', async () => {
    const s = await tenant('billing');
    const { projectId } = await project(s);
    const v1 = (await get(s, `/projects/${projectId}/videos`)).body.items[0].id as string;
    const v2 = (await post(s, `/projects/${projectId}/videos`, {})).body.id as string;
    const render = (videoId: string, version: number) =>
      prisma.mediaVersion.create({ data: { workspaceId: s.workspaceId, projectId, videoId, version, assetId: randomUUID(), sha256: 'x'.repeat(64), durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
    await render(v1, 1);
    await render(v1, 2);
    await render(v2, 1);
    const ent = app.get(EntitlementsService);
    expect(await ent.usage(s.workspaceId, 'video')).toBe(2);
    // A third render of video 1 is not a new video.
    await render(v1, 3);
    expect(await ent.usage(s.workspaceId, 'video')).toBe(2);
  });
});
