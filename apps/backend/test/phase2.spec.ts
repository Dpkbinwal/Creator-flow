/**
 * Phase 2 integration tests: the orchestrator end to end with fake providers
 * (real NestJS app + BullMQ workers + Postgres + Redis, all in-process).
 * Covers docs/12 TC-ORC-01…10, gates, isolation and live status over the WebSocket.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import { io as ioClient } from 'socket.io-client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { QueueService } from '../src/platform/queues';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let port: number;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.9.${ipSeq++}`;

interface Session { agent: TestAgent; csrf: string; userId: string; cookie: string }
interface Step { id: string; node: string; status: string; attempt: number; errorClass: string | null; errorMessage: string | null; outputVersions: number; costUsd: number; output: any; tasks: { sceneNo: number; status: string; attempt: number }[] }
interface Run { id: string; status: string; gateReason: string | null; costActual: number; steps: Step[] }

async function makeWorkspace(key: string) {
  // Premium video: scene clips are paid AI calls, so the cost assertions below have something to check.
  const ws = await prisma.workspace.create({ data: { name: `Orch ${key}`, defaultVideoMode: 'premium' } });
  const user = await prisma.user.create({ data: { email: `orch-${key}-${Date.now()}@test.local`, name: 'Orch', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'admin' } });
  return user.email;
}

async function login(email: string): Promise<Session> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  return { agent, csrf: r.body.csrfToken, userId: r.body.id, cookie };
}

// These are orchestration tests: every run uses the instant media fakes (real renders are covered by phase5/render specs).
const withFakeMedia = (url: string, body: object) =>
  /\/projects\/[^/]+\/runs$/.test(url) ? { ...body, simulate: { fakeMedia: true, ...((body as { simulate?: object }).simulate ?? {}) } } : body;
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(withFakeMedia(url, body));
const getRun = async (s: Session, id: string): Promise<Run> => (await s.agent.get(`${API}/runs/${id}`)).body;
const step = (r: Run, node: string) => r.steps.find((x) => x.node === node)!;

async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 30_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = await getRun(s, id);
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, 60));
  }
  const scenes = (x: Step) => (x.tasks.length ? `[${x.tasks.map((t) => `${t.sceneNo}:${t.status}/a${t.attempt}`).join(',')}]` : '');
  throw new Error(`timeout; last state: ${last?.status} ${last?.steps.map((x) => `${x.node}:${x.status}${scenes(x)}`).join(' ')}`);
}

async function newProject(s: Session, title = 'Orch project') {
  const c = await post(s, '/clients', { name: `Client ${title}`, defaultPlatforms: ['youtube'] });
  const p = await post(s, '/projects', { clientId: c.body.id, title });
  return p.body.id as string;
}

async function startRun(s: Session, body: object, title?: string) {
  const projectId = await newProject(s, title);
  const r = await post(s, `/projects/${projectId}/runs`, body);
  expect(r.status).toBe(201);
  return { runId: r.body.runId as string, projectId };
}

const usageCount = (runId: string, extra: object = {}) => prisma.aiUsage.count({ where: { runId, ...extra } });

let s: Session;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.listen(0); // a real port for the WebSocket tests
  port = (app.getHttpServer().address() as AddressInfo).port;
  s = await login(await makeWorkspace('main'));
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('templates', () => {
  it('lists the four templates; scriptvoice has no approval/publish', async () => {
    const r = await s.agent.get(`${API}/templates`);
    expect(r.body.items.map((t: { key: string }) => t.key)).toEqual(['full', 'scriptvoice', 'topic', 'custom']);
    const sv = r.body.items.find((t: { key: string }) => t.key === 'scriptvoice');
    expect(sv.nodes).toEqual(['start', 'niche', 'research', 'script', 'voice']);
  });

  it('TC-ORC-08: turning Publish on in Custom forces Approval on', async () => {
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'publish'] }, 'custom publish');
    const r = await getRun(s, runId);
    expect(step(r, 'approval').status).not.toBe('disabled');
    expect(step(r, 'research').status).toBe('disabled');
    await post(s, `/runs/${runId}/commands`, { command: 'stop' });
  });
});

describe('TC-ORC-01: full run with fakes, gates wait correctly', () => {
  it('runs all 13 steps; waits at both gates; fans out 8 scenes; charges each call once', async () => {
    const { runId } = await startRun(s, { templateKey: 'full' }, 'full run');

    let r = await waitRun(s, runId, (x) => x.status === 'waiting');
    expect(r.gateReason).toBe('pick_niche');
    expect(step(r, 'niche').output.niches).toHaveLength(10);
    expect(step(r, 'research').status).toBe('pending'); // nothing runs past a gate

    expect((await post(s, `/runs/${runId}/gates/niche`, { nicheIndex: 2 })).status).toBe(201);
    r = await waitRun(s, runId, (x) => x.status === 'waiting' && x.gateReason === 'client_approval');
    expect(step(r, 'publish').status).toBe('pending');
    expect(step(r, 'image').tasks).toHaveLength(8);

    expect((await post(s, `/runs/${runId}/gates/approval`, { decision: 'approved' })).status).toBe(201);
    r = await waitRun(s, runId, (x) => x.status === 'completed');

    expect(r.steps.every((x) => x.status === 'succeeded')).toBe(true);
    for (const n of ['image', 'video']) expect(step(r, n).tasks.every((t) => t.status === 'succeeded' && t.attempt === 1)).toBe(true);
    // 11 non-fan-out steps + 1 extra for Voice (speech + word timings) + 16 scene calls, each recorded exactly once.
    expect(await usageCount(runId)).toBe(28);
    expect(r.costActual).toBeGreaterThan(0);
    // Per-step spend (from ai_usage, scenes included) adds up to the run total.
    const perStep = r.steps.reduce((sum, x) => sum + x.costUsd, 0);
    expect(perStep).toBeCloseTo(r.costActual, 4);
    expect(step(r, 'video').costUsd).toBeGreaterThan(0);
    expect(step(r, 'niche').output.niches[2]).toBeTruthy();
  });

  it('TC-ORC-05: a second run on the same project → 409 RUN_ALREADY_ACTIVE', async () => {
    const { runId, projectId } = await startRun(s, { templateKey: 'full' }, 'one active');
    await waitRun(s, runId, (x) => x.status === 'waiting');
    const r = await post(s, `/projects/${projectId}/runs`, { templateKey: 'full' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('RUN_ALREADY_ACTIVE');
    await post(s, `/runs/${runId}/commands`, { command: 'stop' });
    expect((await post(s, `/projects/${projectId}/runs`, { templateKey: 'scriptvoice' })).status).toBe(201); // allowed once stopped
  });
});

describe('failures, retries and commands', () => {
  it('TC-ORC-03: a failed scene fails the run; Retry reruns only that scene', async () => {
    const { runId } = await startRun(s, { templateKey: 'topic', simulate: { failScene: { node: 'video', sceneNo: 5, kind: 'permanent', times: 1 } } }, 'scene 5');
    // Scenes already running finish; scenes still queued when the run failed are deferred. Wait until none is running.
    let r = await waitRun(s, runId, (x) => x.status === 'failed' && !step(x, 'video').tasks.some((t) => ['running', 'failed_retryable'].includes(t.status)));
    const video = step(r, 'video');
    expect(video.status).toBe('failed');
    expect(video.errorMessage).toMatch(/Scene 5/);
    expect(video.tasks.filter((t) => t.status === 'failed').map((t) => t.sceneNo)).toEqual([5]);

    expect((await post(s, `/runs/${runId}/steps/video/commands`, { command: 'retry', sceneNo: 5 })).status).toBe(201);
    r = await waitRun(s, runId, (x) => x.status === 'waiting' && x.gateReason === 'client_approval');
    const tasks = step(r, 'video').tasks;
    expect(tasks.find((t) => t.sceneNo === 5)!.attempt).toBe(2);
    expect(tasks.filter((t) => t.sceneNo !== 5).every((t) => t.attempt === 1)).toBe(true); // others untouched
    const videoStep = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'video' } });
    expect(await usageCount(runId, { stepId: videoStep.id })).toBe(8); // not 15
    expect((await prisma.stepEvent.findMany({ where: { runId, type: 'reconciler.requeued' }, select: { message: true, at: true } })).map((e) => `${e.at.toISOString()} ${e.message}`)).toEqual([]); // Retry restarted deferred scenes itself
  });

  it('Retry also restarts sibling scenes whose jobs were deferred while the run was failed (no reconciler wait)', async () => {
    const { runId } = await startRun(s, { templateKey: 'topic', simulate: { failScene: { node: 'video', sceneNo: 5, kind: 'permanent', times: 1 } } }, 'deferred siblings');
    await waitRun(s, runId, (x) => x.status === 'failed' && !step(x, 'video').tasks.some((t) => ['running', 'failed_retryable'].includes(t.status)));
    // Recreate what the browser test exposed: scene 8's job was delivered while the run was failed, so the worker
    // deferred it. The task is still "queued" but its job no longer exists.
    const videoStep = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'video' } });
    await prisma.stepTask.updateMany({ where: { stepId: videoStep.id, sceneNo: 8 }, data: { status: 'queued', jobId: randomUUID() } });

    expect((await post(s, `/runs/${runId}/steps/video/commands`, { command: 'retry', sceneNo: 5 })).status).toBe(201);
    const r = await waitRun(s, runId, (x) => x.gateReason === 'client_approval');
    expect(step(r, 'video').tasks.every((t) => t.status === 'succeeded')).toBe(true);
    expect(step(r, 'video').tasks.find((t) => t.sceneNo === 5)!.attempt).toBe(2);
    // Retry re-issued scene 8 itself; the reconciler never had to rescue it.
    expect((await prisma.stepEvent.findMany({ where: { runId, type: 'reconciler.requeued' }, select: { message: true, at: true } })).map((e) => `${e.at.toISOString()} ${e.message}`)).toEqual([]);
  });

  it('transient errors retry automatically with backoff', async () => {
    const { runId } = await startRun(s, { templateKey: 'topic', simulate: { failScene: { node: 'image', sceneNo: 3, kind: 'transient', times: 2 } } }, 'transient');
    const r = await waitRun(s, runId, (x) => x.gateReason === 'client_approval');
    expect(step(r, 'image').tasks.find((t) => t.sceneNo === 3)!.attempt).toBe(3);
    expect(await prisma.stepEvent.count({ where: { runId, type: 'task.retrying' } })).toBe(2);
  });

  it('TC-ORC-04: Regenerate creates a new version and keeps the old one', async () => {
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'voice'] }, 'regen');
    let r = await waitRun(s, runId, (x) => x.status === 'completed');
    const first = step(r, 'script').output.hook;
    expect((await post(s, `/runs/${runId}/steps/script/commands`, { command: 'regenerate', guidance: 'punchier' })).status).toBe(201);
    r = await waitRun(s, runId, (x) => x.status === 'completed' && step(x, 'script').outputVersions === 2);
    expect(step(r, 'script').output.hook).not.toBe(first);
    const scriptStep = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'script' } });
    expect((await prisma.stepOutput.findMany({ where: { stepId: scriptStep.id } })).map((o) => o.version).sort()).toEqual([1, 2]);
  });

  it('TC-ORC-02: pause/resume racing step completion never loses or duplicates work', async () => {
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['niche', 'research', 'script', 'story', 'voice', 'edit', 'qc'] }, 'race');
    await waitRun(s, runId, (x) => x.status === 'waiting');
    await post(s, `/runs/${runId}/gates/niche`, { nicheIndex: 0 });
    for (let i = 0; i < 6; i++) {
      await post(s, `/runs/${runId}/commands`, { command: 'pause' });
      await new Promise((res) => setTimeout(res, 15 + i * 7));
      await post(s, `/runs/${runId}/commands`, { command: 'resume' });
      await new Promise((res) => setTimeout(res, 10));
    }
    const r = await waitRun(s, runId, (x) => x.status === 'completed');
    const enabled = r.steps.filter((x) => x.status !== 'disabled');
    expect(enabled.every((x) => x.status === 'succeeded' && x.outputVersions === 1)).toBe(true);
    expect(await usageCount(runId)).toBe(enabled.length + enabled.filter((x) => x.node === 'voice').length); // voice = TTS + alignment
  });

  it('TC-ORC-06: Stop cancels the run and aborts in-flight work quickly', async () => {
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script'], simulate: { hangNode: 'script' } }, 'stop');
    await waitRun(s, runId, (x) => step(x, 'script').status === 'running');
    const scriptStep = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'script' } });
    const t0 = Date.now();
    expect((await post(s, `/runs/${runId}/commands`, { command: 'stop' })).status).toBe(201);
    const r = await getRun(s, runId);
    expect(r.status).toBe('cancelled');
    expect(step(r, 'script').status).toBe('cancelled');
    const job = await app.get(QueueService).queue('orchestration').getJob(scriptStep.jobId!);
    const end = Date.now() + 10_000; // docs: killed ≤ 10 s
    while ((await job!.getState()) === 'active' && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
    expect(await job!.getState()).not.toBe('active');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(await usageCount(runId, { stepId: scriptStep.id })).toBe(0);
  });

  it('TC-ORC-09: a step over its timeout is killed by the watchdog, classified Transient, retried', async () => {
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['research'], simulate: { hangNode: 'research' } }, 'watchdog');
    const r = await waitRun(s, runId, (x) => x.status === 'failed', 45_000);
    const research = step(r, 'research');
    expect(research.errorClass).toBe('TransientError');
    expect(research.errorMessage).toMatch(/watchdog/);
    expect(research.attempt).toBe(6); // 1 try + 5 retries
    expect(await prisma.stepEvent.count({ where: { runId, type: 'step.retrying' } })).toBe(5);
  }, 60_000);

  it('Skip continues the run; Approval cannot be skipped while Publish is on', async () => {
    const { runId } = await startRun(s, { templateKey: 'topic' }, 'skip');
    await waitRun(s, runId, (x) => x.gateReason === 'client_approval');
    const r = await post(s, `/runs/${runId}/steps/approval/commands`, { command: 'skip' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INVALID_TRANSITION');
    await post(s, `/runs/${runId}/commands`, { command: 'stop' });
  });
});

describe('exactly-once execution', () => {
  it('TC-ORC-07 / TC-ORC-10: duplicate deliveries and re-relayed outbox rows execute nothing twice', async () => {
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'story'] }, 'dupes');
    await waitRun(s, runId, (x) => x.status === 'completed');
    const before = await usageCount(runId);
    const started = await prisma.stepEvent.count({ where: { runId, type: 'step.started' } });
    const steps = await prisma.workflowStep.findMany({ where: { runId, status: 'succeeded' } });
    const q = app.get(QueueService).queue('orchestration');
    for (const st of steps) {
      // a duplicate delivery under a different job id (e.g. a stale copy) …
      await q.add('step.execute', { runId, stepId: st.id, taskId: null, workspaceId: st.workspaceId, data: { node: st.node } });
      // … and the same outbox row relayed again (same job id).
      await prisma.outboxEvent.update({ where: { id: st.jobId! }, data: { sentAt: null } });
    }
    await new Promise((res) => setTimeout(res, 1500));
    expect(await usageCount(runId)).toBe(before);
    expect(await prisma.stepEvent.count({ where: { runId, type: 'step.started' } })).toBe(started);
    expect((await getRun(s, runId)).status).toBe('completed');
  });
});

describe('isolation and live status', () => {
  it("another workspace cannot see or control a run (404)", async () => {
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] }, 'private');
    const other = await login(await makeWorkspace('other'));
    expect((await other.agent.get(`${API}/runs/${runId}`)).status).toBe(404);
    expect((await post(other, `/runs/${runId}/commands`, { command: 'stop' })).status).toBe(404);
  });

  it('pushes step.status events to an authorised socket in the run room', async () => {
    const { runId } = await startRun(s, { templateKey: 'full' }, 'live');
    await waitRun(s, runId, (x) => x.status === 'waiting');
    const sock = ioClient(`http://localhost:${port}`, { path: '/ws', transports: ['websocket'], extraHeaders: { cookie: s.cookie, origin: 'http://localhost:3000' } });
    const seen: string[] = [];
    sock.on('step.status', (e: { node: string; status: string }) => seen.push(`${e.node}:${e.status}`));
    const joined = await new Promise<{ ok: boolean }>((res) => sock.emit('join', { room: `run:${runId}` }, res));
    expect(joined.ok).toBe(true);
    await post(s, `/runs/${runId}/gates/niche`, { nicheIndex: 1 });
    await waitRun(s, runId, (x) => x.gateReason === 'client_approval');
    await new Promise((res) => setTimeout(res, 200));
    sock.close();
    expect(seen).toEqual(expect.arrayContaining(['niche:succeeded', 'research:running', 'video:succeeded']));
    await post(s, `/runs/${runId}/commands`, { command: 'stop' });
  });

  it('rejects sockets without a session or from a foreign origin', async () => {
    const attempt = (headers: Record<string, string>) =>
      new Promise<string>((res) => {
        const c = ioClient(`http://localhost:${port}`, { path: '/ws', transports: ['websocket'], extraHeaders: headers, reconnection: false, timeout: 3000 });
        c.on('connect', () => { c.close(); res('connected'); });
        c.on('connect_error', () => { c.close(); res('rejected'); });
      });
    expect(await attempt({ origin: 'http://localhost:3000' })).toBe('rejected');
    expect(await attempt({ cookie: s.cookie, origin: 'https://evil.example' })).toBe('rejected');
    expect(await attempt({ cookie: s.cookie, origin: 'http://localhost:3000' })).toBe('connected');
  });
});
