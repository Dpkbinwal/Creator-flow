/**
 * docs/29 §7 V7 + V8: QC blames scenes, and a scene-content failure regenerates only the failing scene (its image,
 * its clip, then a new render and a new check); every other scene keeps its media. After SCENE_QC_MAX_AUTO automatic
 * tries the run waits for a person at the QC gate, as before. Real FFmpeg/Chromium renders, the simulated vision judge.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { SCENE_QC_MAX_AUTO, sceneChecks } from '../src/modules/production/internal/scene-qc';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
jest.setTimeout(600_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Run { id: string; status: string; gateReason: string | null; steps: { node: string; status: string; errorMessage: string | null }[] }

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `SceneQC ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `sqc-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Q', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.66.${ipSeq++}`).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id };
}
const send = (s: Session, url: string, body?: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);

async function produce(s: Session, simulate: object) {
  const c = await send(s, '/clients', { name: `Scene ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, '/projects', { clientId: c.body.id, title: 'Scene QC', targetSeconds: 15, videoMode: 'cheap' });
  expect(p.status).toBe(201);
  const r = await send(s, `/projects/${p.body.id}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Three habits for better sleep', targetSeconds: 15, simulate });
  expect(r.status).toBe(201);
  return { projectId: p.body.id as string, runId: r.body.runId as string };
}
async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 500_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (pred(last!)) return last!;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout; last: ${last?.status} ${last?.steps.map((x) => `${x.node}:${x.status}`).join(' ')}`);
}
const settled = (x: Run) => x.status === 'completed' || x.status === 'failed' || x.gateReason === 'qc_review';
async function regens(runId: string, node: 'image' | 'video') {
  const step = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node }, include: { tasks: { orderBy: { sceneNo: 'asc' } } } });
  return step.tasks.map((t) => t.regen);
}

it('turns the judge into a scene-blaming check (fail beats warn; clean scenes are not named)', () => {
  const out = sceneChecks({ scenes: [
    { sceneNo: 1, issues: [], note: '' },
    { sceneNo: 2, issues: ['caption_collision'], note: '' },
    { sceneNo: 3, issues: ['garbled_text'], note: 'a sign' },
  ] });
  expect(out.check).toMatchObject({ id: 'scene_content', result: 'fail', scenes: [3, 2] });
  expect(out.failing).toEqual([3]);
  expect(out.notes.get(3)).toMatch(/garbled text.*a sign/);
  expect(sceneChecks({ scenes: [{ sceneNo: 1, issues: ['caption_collision'], note: '' }] }).check.result).toBe('warn');
  expect(sceneChecks({ scenes: [{ sceneNo: 1, issues: [], note: '' }] }).check).toMatchObject({ result: 'pass', scenes: [] });
});

it('V8: a QC failure in scene 2 regenerates only scene 2, renders again and completes', async () => {
  const s = await workspace('one');
  const { projectId, runId } = await produce(s, { sceneQcFail: [2] });
  const run = await waitRun(s, runId, settled);
  expect(run.status).toBe('completed');

  // Only scene 2's image and clip were remade; scenes 1 and 3 kept theirs.
  expect(await regens(runId, 'image')).toEqual([0, 1, 0]);
  expect(await regens(runId, 'video')).toEqual([0, 1, 0]);
  const events = await prisma.stepEvent.findMany({ where: { runId, type: 'qc.auto_regenerate' } });
  expect(events).toHaveLength(1);
  expect(events[0]!.payload).toMatchObject({ scenes: [2] });
  expect(events[0]!.message).toMatch(/scene 2: garbled text/);

  // Two renders: the first failed on scene 2, the second passed every scene.
  const versions = await prisma.mediaVersion.findMany({ where: { projectId, format: '9x16' }, orderBy: { version: 'asc' }, include: { qc: true } });
  expect(versions.map((v) => v.qcStatus)).toEqual(['fail', expect.stringMatching(/pass|warn/)]);
  const first = (versions[0]!.qc!.checks as { id: string; result: string; scenes?: number[] }[]).find((c) => c.id === 'scene_content');
  expect(first).toMatchObject({ result: 'fail', scenes: [2] });
  const v = (await get(s, `/projects/${projectId}/video`)).body;
  expect(v.final.version).toBe(2);
  expect(v.qc.checks.find((c: { id: string }) => c.id === 'scene_content')).toMatchObject({ result: 'pass' });
  // V7 audio: the mix stays under −1 dBTP.
  expect(v.qc.checks.find((c: { id: string }) => c.id === 'true_peak')).toMatchObject({ result: 'pass' });

  // The edit step knows where each scene sits in the render (what QC samples).
  const edit = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'edit' }, select: { outputId: true } });
  const timeline = ((await prisma.stepOutput.findUniqueOrThrow({ where: { id: edit.outputId! } })).data as { sceneTimeline: { sceneNo: number; startMs: number; endMs: number }[] }).sceneTimeline;
  expect(timeline.map((x) => x.sceneNo)).toEqual([1, 2, 3]);
  expect(timeline[1]!.startMs).toBe(timeline[0]!.endMs);
});

it(`V8: a scene that keeps failing gets ${SCENE_QC_MAX_AUTO} automatic tries, then the run waits for a person`, async () => {
  const s = await workspace('stuck');
  const { projectId, runId } = await produce(s, { sceneQcFail: [2], sceneQcFailTimes: 5 });
  const run = await waitRun(s, runId, settled);
  expect(run.gateReason).toBe('qc_review');
  expect(run.steps.find((x) => x.node === 'qc')!.errorMessage).toMatch(/Scene content: scene 2/);
  expect(await prisma.stepEvent.count({ where: { runId, type: 'qc.auto_regenerate' } })).toBe(SCENE_QC_MAX_AUTO);
  expect(await regens(runId, 'image')).toEqual([0, SCENE_QC_MAX_AUTO, 0]);
  const v = (await get(s, `/projects/${projectId}/video`)).body;
  expect(v.final.version).toBe(SCENE_QC_MAX_AUTO + 1);
  expect(v.qc.overall).toBe('fail');
  expect(v.qc.checks.find((c: { id: string }) => c.id === 'scene_content')).toMatchObject({ result: 'fail', scenes: [2] });
});
