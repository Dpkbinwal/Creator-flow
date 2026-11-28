/**
 * Phase 5 — visuals and render against the real app: real Chromium (Motion validation + frame capture, still images),
 * real FFmpeg (Ken Burns, assembly, QC analysis), real S3, at a small render size for speed (RENDER_WIDTH/HEIGHT in
 * setup-env). Covers E2E-01/02/03, TC-MOT-03/04 + CH-11 through the pipeline, FR-VID/REN/QC/MED acceptance criteria.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const W = Number(process.env.RENDER_WIDTH);
const H = Number(process.env.RENDER_HEIGHT);
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.55.${ipSeq++}`;
jest.setTimeout(240_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Step { id: string; node: string; status: string; gateReason: string | null; errorMessage: string | null; output: any; tasks: { sceneNo: number; status: string; attempt: number; error: string | null }[] }
interface Run { id: string; status: string; gateReason: string | null; costActual: number; steps: Step[] }

async function workspace(key: string, ws?: { defaultVideoMode?: 'cheap' | 'motion' | 'premium'; defaultRunMode?: 'hybrid' | 'all_cloud' }): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Video ${key}`, ...(ws ?? {}) } });
  const user = await prisma.user.create({ data: { email: `v-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Vee', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id, userId: user.id };
}
const send = (s: Session, method: 'post' | 'put' | 'patch', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const step = (r: Run, node: string) => r.steps.find((x) => x.node === node)!;

async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 200_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (pred(last!)) return last!;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`timeout; last: ${summary(last)}`);
}
function summary(r?: Run) {
  const tasks = (x: Step) => (x.tasks?.length ? `[${x.tasks.map((t) => `${t.sceneNo}:${t.status}`).join(',')}]` : '');
  return `${r?.status}/${r?.gateReason} ${r?.steps.map((x) => `${x.node}:${x.status}${tasks(x)}${x.errorMessage ? `(${x.errorMessage.slice(0, 160)})` : ''}`).join(' ')}`;
}
/** expect(run.status).toBe(want), but a mismatch shows every step's state and error. */
function expectStatus(r: Run, want: string) {
  if (r.status !== want) throw new Error(`expected run ${want}, got ${summary(r)}`);
}

async function project(s: Session, opts: { videoMode?: 'cheap' | 'motion' | 'premium' } = {}) {
  const c = await send(s, 'post', '/clients', { name: `Lumen ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Video project', targetSeconds: 15, ...(opts.videoMode ? { videoMode: opts.videoMode } : {}) });
  expect(p.status).toBe(201);
  return { projectId: p.body.id as string, clientId: c.body.id as string };
}

/** Script → storyboard → voice → images → clips → edit → QC (no gates), 15 s → 3 scenes. */
const PRODUCTION = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'];
async function produce(s: Session, projectId: string, extra: object = {}) {
  const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: PRODUCTION, topic: 'Three habits for better sleep', targetSeconds: 15, ...extra });
  expect(r.status).toBe(201);
  return r.body.runId as string;
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('E2E-01: Hybrid, Cheap mode', () => {
  let s: Session;
  let projectId: string;
  let runId: string;
  let run: Run;
  beforeAll(async () => {
    s = await workspace('cheap');
    ({ projectId } = await project(s, { videoMode: 'cheap' }));
    runId = await produce(s, projectId);
    run = await waitRun(s, runId, (x) => x.status === 'completed' || x.status === 'failed' || x.status === 'waiting');
  });

  it('produces a final MP4 (H.264 + AAC, configured size, 30 fps) at an AI cost of $0', async () => {
    expectStatus(run, 'completed');
    expect(run.costActual).toBe(0);
    const v = (await get(s, `/projects/${projectId}/video`)).body;
    expect(v.final).toMatchObject({ version: 1, width: W, height: H, fps: 30 });
    expect(v.scenes).toHaveLength(3);
    for (const sc of v.scenes) expect(sc).toMatchObject({ mode: 'cheap', clip: { stage: 'done' }, image: { stage: 'done' } });
    const media = app.get(MediaService);
    const render = app.get(RenderService);
    const mv = await prisma.mediaVersion.findFirstOrThrow({ where: { projectId } });
    const probe = await render.probe(await media.getBuffer(mv.assetId));
    expect(probe).toMatchObject({ width: W, height: H, videoCodec: 'h264', audioCodec: 'aac' });
    expect(Math.round(probe.fps)).toBe(30);
    expect((await get(s, v.final.url.replace(API, ''))).status).toBe(302);
  });

  it('FR-VID-02: every scene clip matches its storyboard duration within one frame', async () => {
    const sb = (await get(s, `/projects/${projectId}/storyboard`)).body;
    const render = app.get(RenderService);
    const media = app.get(MediaService);
    const videoStep = step(run, 'video');
    const tasks = await prisma.stepTask.findMany({ where: { stepId: videoStep.id }, orderBy: { sceneNo: 'asc' } });
    for (const t of tasks) {
      const clip = await render.probe(await media.getBuffer((t.output as { clipAssetId: string }).clipAssetId));
      const want = sb.scenes.find((x: { sceneNo: number }) => x.sceneNo === t.sceneNo).durationMs;
      expect(Math.abs(clip.durationMs - want)).toBeLessThanOrEqual(34);
    }
  });

  it('FR-QC-01: the QC report covers every check; FR-REN-03: the render is a version with its checksum', async () => {
    const v = (await get(s, `/projects/${projectId}/video`)).body;
    const ids = v.qc.checks.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['duration', 'resolution', 'fps', 'codecs', 'loudness', 'silence', 'black', 'frozen', 'captions', 'banned', 'safe_area', 'size']));
    expect(['pass', 'warn']).toContain(v.qc.overall);
    expect(v.qc.checks.find((c: { id: string }) => c.id === 'loudness').result).toBe('pass'); // −14 LUFS ±1
    expect(v.qc.checks.find((c: { id: string }) => c.id === 'captions').result).toBe('pass');
    expect(v.final.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(v.final.qcStatus).toBe(v.qc.overall);
  });

  it('FR-REN-03: regenerating the edit makes v2; v1 stays downloadable; QC re-runs on v2', async () => {
    expect((await send(s, 'post', `/runs/${runId}/steps/edit/commands`, { command: 'regenerate' })).status).toBe(201);
    await waitRun(s, runId, (x) => x.status === 'completed' && step(x, 'qc').status === 'succeeded' && step(x, 'edit').output?.mediaVersionId !== step(run, 'edit').output?.mediaVersionId);
    const versions = (await get(s, `/projects/${projectId}/versions`)).body.items;
    expect(versions.map((x: { version: number }) => x.version)).toEqual([2, 1]);
    expect((await get(s, versions[1].downloadUrl.replace(API, ''))).status).toBe(302);
    const reports = await prisma.qcReport.count({ where: { mediaVersionId: { in: versions.map((x: { id: string }) => x.id) } } });
    expect(reports).toBe(2);
  });
});

describe('E2E-02: All Cloud, Premium mode', () => {
  it('completes on cloud providers and logs their costs', async () => {
    const s = await workspace('cloud', { defaultRunMode: 'all_cloud' });
    const { projectId } = await project(s, { videoMode: 'premium' });
    const runId = await produce(s, projectId);
    const run = await waitRun(s, runId, (x) => ['completed', 'failed', 'waiting'].includes(x.status));
    expectStatus(run, 'completed');
    const usage = await prisma.aiUsage.findMany({ where: { runId } });
    const providers = new Set(usage.map((u) => u.providerId));
    for (const p of ['gemini-flash', 'gemini-tts', 'cloudflare-flux', 'replicate-wan']) expect(providers.has(p)).toBe(true);
    expect(providers.has('kokoro')).toBe(false); // All Cloud: no local voice
    const paid = usage.filter((u) => u.providerId === 'replicate-wan');
    expect(paid).toHaveLength(3);
    expect(run.costActual).toBeCloseTo(paid.reduce((n, u) => n + Number(u.cost), 0), 6);
    expect(run.costActual).toBeGreaterThan(0);
  });
});

describe('E2E-03: Motion mode', () => {
  let s: Session;
  let projectId: string;
  let runId: string;
  beforeAll(async () => {
    s = await workspace('motion');
    ({ projectId } = await project(s, { videoMode: 'motion' }));
    runId = await produce(s, projectId);
    await waitRun(s, runId, (x) => ['completed', 'failed', 'waiting'].includes(x.status));
  });

  it('every scene is written as valid Motion HTML, rendered, and assembled into the final video', async () => {
    const r: Run = (await get(s, `/runs/${runId}`)).body;
    expectStatus(r, 'completed');
    const v = (await get(s, `/projects/${projectId}/video`)).body;
    for (const sc of v.scenes) {
      expect(sc.mode).toBe('motion');
      expect(sc.image.stage).toBe('done'); // skipped: no still needed
      expect(sc.clip.stage).toBe('done');
      expect(sc.motion).toMatchObject({ version: 1, status: 'valid', problems: [] });
      expect(sc.motion.previewUrl).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):9000\//); // storage origin, not the app's (TC-MOT-06)
    }
    expect(v.final).toMatchObject({ width: W, height: H, fps: 30 });
    expect(v.qc.checks.find((c: { id: string }) => c.id === 'captions').result).toBe('pass'); // voice in sync
    // No image calls in Motion mode; the writer is billed per scene.
    const usage = await prisma.aiUsage.findMany({ where: { runId } });
    expect(usage.filter((u) => u.providerId === 'cloudflare-flux')).toHaveLength(0);
    expect(usage.filter((u) => u.providerId === 'claude-sonnet-5-5')).toHaveLength(3);
  });

  it('FR-MOT-05: the downloadable HTML is exactly what was rendered; the preview copy only adds the player driver', async () => {
    const mv = await prisma.motionVersion.findFirstOrThrow({ where: { projectId, sceneNo: 1 } });
    const media = app.get(MediaService);
    const html = (await media.getBuffer(mv.htmlAssetId)).toString('utf8');
    const preview = (await media.getBuffer(mv.previewAssetId!)).toString('utf8');
    expect(html).toContain('window.__cf');
    expect(html).not.toContain('data-cf-preview');
    expect(preview.replace(/<script data-cf-preview>[\s\S]*?<\/script>/, '')).toBe(html);
    const check = await app.get(RenderService).validateMotion(html, { width: W, height: H }, AbortSignal.timeout(30_000));
    expect(check.ok).toBe(true);
  });

  it('FR-MOT-07: regenerating one scene with instructions makes a new Motion version and keeps the old one', async () => {
    expect((await send(s, 'post', `/runs/${runId}/steps/video/commands`, { command: 'regenerate', sceneNo: 2, guidance: 'Use bigger text' })).status).toBe(201);
    await waitRun(s, runId, (x) => x.status === 'completed' && step(x, 'video').status === 'succeeded');
    const versions = await prisma.motionVersion.findMany({ where: { projectId, sceneNo: 2 }, orderBy: { version: 'asc' } });
    expect(versions.map((x) => x.version)).toEqual([1, 2]);
    const usage = await prisma.aiUsage.findMany({ where: { runId, providerId: 'claude-sonnet-5-5' } });
    expect(usage).toHaveLength(4); // 3 scenes + 1 regenerate
  });
});

describe('Motion contract failures through the pipeline (TC-MOT-03/04, CH-11)', () => {
  it('TC-MOT-03: HTML that calls the network is blocked, repaired once, and the scene renders', async () => {
    const s = await workspace('mot03');
    const { projectId } = await project(s, { videoMode: 'motion' });
    const runId = await produce(s, projectId, { simulate: { motionFault: 'network' } });
    const r = await waitRun(s, runId, (x) => ['completed', 'failed', 'waiting'].includes(x.status));
    expectStatus(r, 'completed');
    const mv = await prisma.motionVersion.findMany({ where: { projectId } });
    expect(mv.every((x) => x.status === 'repaired')).toBe(true);
    expect(mv[0].problems.join(' ')).toMatch(/network|request/i);
    expect(await prisma.stepEvent.count({ where: { runId, type: 'ai.repaired' } })).toBe(3);
  });

  it('CH-11: an infinite loop is killed by the validation timeout, then repaired', async () => {
    const s = await workspace('ch11');
    const { projectId } = await project(s, { videoMode: 'motion' });
    const runId = await produce(s, projectId, { simulate: { motionFault: 'loop' } });
    const r = await waitRun(s, runId, (x) => ['completed', 'failed', 'waiting'].includes(x.status));
    expectStatus(r, 'completed');
    const mv = await prisma.motionVersion.findMany({ where: { projectId } });
    expect(mv.every((x) => x.status === 'repaired')).toBe(true);
  });

  it('TC-MOT-04: missing __cf twice → the scene fails for good with the reason shown; the failed HTML is kept', async () => {
    const s = await workspace('mot04');
    const { projectId } = await project(s, { videoMode: 'motion' });
    const runId = await produce(s, projectId, { simulate: { motionFault: 'no_cf', motionFaultTwice: true } });
    const r = await waitRun(s, runId, (x) => x.status === 'failed');
    expect(step(r, 'video').status).toBe('failed');
    const failedTasks = step(r, 'video').tasks.filter((t) => t.status === 'failed');
    expect(failedTasks.length).toBeGreaterThan(0);
    expect(failedTasks[0].error).toMatch(/Motion HTML failed the contract checks twice/);
    const mv = await prisma.motionVersion.findFirstOrThrow({ where: { projectId, status: 'failed' } });
    expect(mv.problems.join(' ')).toMatch(/__cf/);
  });
});

describe('QC gate (FR-QC-02)', () => {
  it('a black segment fails QC → the run waits for review → an override with a reason continues it, audited', async () => {
    const s = await workspace('qc');
    const { projectId } = await project(s, { videoMode: 'cheap' });
    const runId = await produce(s, projectId, { simulate: { qcFault: 'black' } });
    const r = await waitRun(s, runId, (x) => x.gateReason === 'qc_review' || ['completed', 'failed'].includes(x.status));
    expect(r.gateReason).toBe('qc_review');
    expect(step(r, 'qc').errorMessage).toMatch(/Black frames/);
    const v = (await get(s, `/projects/${projectId}/video`)).body;
    expect(v.qc.overall).toBe('fail');
    expect(v.final.qcStatus).toBe('fail');
    expect(v.qc.checks.find((c: { id: string }) => c.id === 'black').result).toBe('fail');

    expect((await send(s, 'post', `/versions/${v.final.id}/qc/override`, { reason: 'short' })).status).toBe(400);
    const ok = await send(s, 'post', `/versions/${v.final.id}/qc/override`, { reason: 'Intentional black intro card for the brand reveal.' });
    expect(ok.status).toBe(200);
    await waitRun(s, runId, (x) => x.status === 'completed');
    const after = (await get(s, `/projects/${projectId}/video`)).body;
    expect(after.final.qcStatus).toBe('overridden');
    expect(after.qc.override).toMatchObject({ by: 'Vee', reason: 'Intentional black intro card for the brand reveal.' });
    expect(await prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: 'qc.override' } })).toBe(1);
    expect((await send(s, 'post', `/versions/${v.final.id}/qc/override`, { reason: 'Second override attempt here.' })).status).toBe(409);
  });

  it('a long silence fails the silence check', async () => {
    const s = await workspace('qc2');
    const { projectId } = await project(s, { videoMode: 'cheap' });
    const runId = await produce(s, projectId, { simulate: { qcFault: 'silence' } });
    await waitRun(s, runId, (x) => x.gateReason === 'qc_review' || ['completed', 'failed'].includes(x.status));
    const v = (await get(s, `/projects/${projectId}/video`)).body;
    expect(v.qc.checks.find((c: { id: string }) => c.id === 'silence').result).toBe('fail');
  });
});

describe('modes, estimate and media', () => {
  it('FR-MOT-08: a Motion scene override inside a Cheap project; FR-VID-04: the estimate follows the mode', async () => {
    const s = await workspace('mixed');
    const { projectId } = await project(s, { videoMode: 'cheap' });
    // Make the storyboard first, then switch scene 2 to Motion, then render.
    const r1 = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice'], topic: 'Mixed modes', targetSeconds: 15 });
    await waitRun(s, r1.body.runId, (x) => x.status === 'completed');
    const sb = (await get(s, `/projects/${projectId}/storyboard`)).body;
    expect((await send(s, 'patch', `/scenes/${sb.scenes[1].id}`, { videoModeOverride: 'motion' })).status).toBe(200);
    const r2 = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['image', 'video', 'edit', 'qc'] });
    const run = await waitRun(s, r2.body.runId, (x) => ['completed', 'failed', 'waiting'].includes(x.status));
    expectStatus(run, 'completed');
    const v = (await get(s, `/projects/${projectId}/video`)).body;
    expect(v.scenes.map((x: { mode: string }) => x.mode)).toEqual(['cheap', 'motion', 'cheap']);
    expect(v.scenes[1].modeOverridden).toBe(true);
    expect(v.scenes[1].motion.status).toBe('valid');
    expect(v.final).toBeTruthy();

    const est = async (mode: string) => (await get(s, `/runs/estimate?templateKey=full&videoMode=${mode}`)).body.costUsd;
    expect(await est('cheap')).toBe(0);
    expect(await est('premium')).toBeGreaterThan(await est('motion'));
    expect(await est('motion')).toBeGreaterThan(0);
    expect((await send(s, 'put', `/projects/${projectId}/video-mode`, { videoMode: 'premium' })).body).toEqual({ videoMode: 'premium' });
  });

  it('FR-MED-01/02: upload streams to storage with a checksum; the library filters; other workspaces cannot see it', async () => {
    const s = await workspace('media');
    const { projectId } = await project(s);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const up = await s.agent.post(`${API}/media/uploads?filename=logo.png&projectId=${projectId}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'image/png').send(png);
    expect(up.status).toBe(201);
    expect(up.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(up.body.bytes).toBe(png.length);
    const bad = await s.agent.post(`${API}/media/uploads?filename=x.exe`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'application/x-msdownload').send(Buffer.from('MZ'));
    expect(bad.status).toBe(415);

    const list = (await get(s, `/media?projectId=${projectId}`)).body;
    expect(list.items[0]).toMatchObject({ id: up.body.id, kind: 'upload', name: 'logo.png', projectTitle: 'Video project' });
    expect((await get(s, '/media?kind=render')).body.items).toHaveLength(0);
    const other = await workspace('media-other');
    expect((await get(other, `/media/${up.body.id}/file`)).status).toBe(404);
    expect((await get(other, '/media')).body.items).toHaveLength(0);
    expect(await prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: 'media.upload' } })).toBe(1);
  });
});
