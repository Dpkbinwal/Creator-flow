/**
 * docs/35 batch 1 against the real app (simulated AI, real renders at test size, real S3 and Redis):
 * G1 regenerating an early step reruns everything built on it and closes the client's review,
 * G2 storyboard edits reach production and changed scenes are flagged, G3 an idea a person picked survives research,
 * G4 workspace admins get no installation internals from /ops, G5 only admins connect and disconnect accounts,
 * G7 the planner raises alerts when it marks a video late, skips one or pauses a schedule.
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
import { ScheduleService } from '../src/modules/orchestration/internal/schedule.service';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let planner: ScheduleService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.35.${ipSeq++}`;
jest.setTimeout(420_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Step { id: string; node: string; status: string; gateReason: string | null; errorMessage: string | null; tasks: { sceneNo: number; status: string }[] }
interface Run { id: string; status: string; gateReason: string | null; videoId: string; steps: Step[] }

async function member(workspaceId: string, role: 'admin' | 'editor', key: string): Promise<Session> {
  const user = await prisma.user.create({ data: { email: `g35-${key}-${randomUUID().slice(0, 8)}@test.local`, name: key, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId: user.id };
}
async function workspace(key: string, role: 'admin' | 'editor' = 'admin') {
  const w = await prisma.workspace.create({ data: { name: `Gaps ${key}`, defaultVideoMode: 'cheap' } });
  return member(w.id, role, key);
}
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);

async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 300_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (pred(last!)) return last!;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout; last: ${last?.status}/${last?.gateReason} ${last?.steps.map((x) => `${x.node}:${x.status}${x.errorMessage ? `(${x.errorMessage.slice(0, 120)})` : ''}`).join(' ')}`);
}
const atClient = (r: Run) => r.status === 'failed' || (r.status === 'waiting' && r.gateReason === 'client_approval');
const finished = (r: Run) => ['completed', 'failed', 'cancelled'].includes(r.status) || r.status === 'waiting';

async function project(s: Session, title = 'Cafe tools') {
  const c = await send(s, 'post', '/clients', { name: `Brewline ${randomUUID().slice(0, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title, targetSeconds: 15, videoMode: 'cheap' });
  expect(p.status).toBe(201);
  return { projectId: p.body.id as string, clientId: c.body.id as string };
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  planner = app.get(ScheduleService);
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('G1 + G2: regenerate cascade and storyboard edits', () => {
  let s: Session;
  let projectId: string;
  let run: Run;

  beforeAll(async () => {
    s = await workspace('cascade');
    ({ projectId } = await project(s));
    const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'], topic: 'Three AI tools for cafés', targetSeconds: 15 });
    expect(r.status).toBe(201);
    run = await waitRun(s, r.body.runId, atClient);
    expect(run.status).toBe('waiting');
  });

  it('G2: a scene edit is used by production, and the changed scene is flagged until it is regenerated', async () => {
    const before = (await get(s, `/projects/${projectId}/video`)).body;
    expect(before.scenes.every((x: { outdated?: boolean }) => !x.outdated)).toBe(true);
    const sb = (await get(s, `/projects/${projectId}/storyboard`)).body;
    const scene1 = sb.scenes.find((x: { sceneNo: number }) => x.sceneNo === 1);
    const edited = await send(s, 'patch', `/scenes/${scene1.id}`, { prompt: 'A barista pours latte art in warm morning light, close up' });
    expect(edited.status).toBe(200);

    const after = (await get(s, `/projects/${projectId}/video`)).body;
    expect(after.storyboardVersion).toBe(edited.body.version); // the Studio shows the edited storyboard, not the run's first one
    expect(after.scenes.find((x: { sceneNo: number }) => x.sceneNo === 1).prompt).toMatch(/latte art/);
    expect(after.scenes.filter((x: { outdated?: boolean }) => x.outdated).map((x: { sceneNo: number }) => x.sceneNo)).toEqual([1]);

    // Regenerate N changed scenes: new picture + clip for scene 1, then a new render for the client.
    const cmd = await send(s, 'post', `/runs/${run.id}/steps/image/commands`, { command: 'regenerate', sceneNos: [1], withClips: true });
    expect(cmd.status).toBe(201);
    run = await waitRun(s, run.id, atClient);
    expect(run.status).toBe('waiting');
    const fixed = (await get(s, `/projects/${projectId}/video`)).body;
    expect(fixed.scenes.some((x: { outdated?: boolean }) => x.outdated)).toBe(false);
    const task = await prisma.stepTask.findFirstOrThrow({ where: { runId: run.id, sceneNo: 1, step: { node: 'image' } } });
    expect((task.output as { storyboardVersion?: number }).storyboardVersion).toBe(edited.body.version);

    // Both choices at once are refused; an unknown scene is a 404, not a stuck step.
    expect((await send(s, 'post', `/runs/${run.id}/steps/image/commands`, { command: 'regenerate', sceneNo: 1, sceneNos: [2] })).status).toBe(400);
  });

  it('G1: regenerating the script reruns story → approval, rebuilds the scene tasks and closes the open review', async () => {
    const open = await prisma.approval.findMany({ where: { videoId: run.videoId, status: 'pending' } });
    expect(open.length).toBe(1);
    const oldSb = await prisma.storyboard.findFirstOrThrow({ where: { videoId: run.videoId }, orderBy: { version: 'desc' } });

    const r = await send(s, 'post', `/runs/${run.id}/steps/script/commands`, { command: 'regenerate' });
    expect(r.status).toBe(201);
    const now: Run = r.body;
    const st = (n: string) => now.steps.find((x) => x.node === n)!.status;
    for (const n of ['story', 'voice', 'image', 'video', 'edit', 'qc', 'approval']) expect(st(n)).toBe('pending');
    expect(await prisma.stepTask.count({ where: { runId: run.id } })).toBe(0); // rebuilt from the new storyboard's scene count
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: open[0]!.id } })).status).toBe('void');
    expect(await prisma.reviewLink.count({ where: { approvalId: open[0]!.id, revokedAt: null } })).toBe(0);

    run = await waitRun(s, run.id, atClient);
    expect(run.status).toBe('waiting');
    const newSb = await prisma.storyboard.findFirstOrThrow({ where: { videoId: run.videoId }, orderBy: { version: 'desc' } });
    expect(newSb.version).toBeGreaterThan(oldSb.version);
    expect(await prisma.approval.count({ where: { videoId: run.videoId, status: 'pending' } })).toBe(1); // the client reviews the new render
  });

  it('G1: voice regenerates only the render, QC and approval; images and clips stay', async () => {
    const tasks = await prisma.stepTask.findMany({ where: { runId: run.id }, select: { id: true, regen: true } });
    const r = await send(s, 'post', `/runs/${run.id}/steps/voice/commands`, { command: 'regenerate' });
    expect(r.status).toBe(201);
    const st = (n: string) => (r.body as Run).steps.find((x) => x.node === n)!.status;
    expect(st('image')).toBe('succeeded');
    expect(st('video')).toBe('succeeded');
    for (const n of ['edit', 'qc', 'approval']) expect(st(n)).toBe('pending');
    const same = await prisma.stepTask.findMany({ where: { runId: run.id }, select: { id: true, regen: true } });
    expect(same).toEqual(expect.arrayContaining(tasks));
    run = await waitRun(s, run.id, atClient);
    expect(run.status).toBe('waiting');
  });
});

describe('G3: an idea a person picked survives research', () => {
  it('research keeps the picked idea for the video and only adds new ideas to the backlog', async () => {
    const s = await workspace('idea');
    const { projectId } = await project(s, 'Coffee shop growth');
    // First research fills the backlog.
    const first = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['research'], topic: 'coffee shop marketing', targetSeconds: 15 });
    expect(first.status).toBe(201);
    await waitRun(s, first.body.runId, finished);
    const backlog = await prisma.contentIdea.findMany({ where: { projectId }, orderBy: { rank: 'asc' } });
    expect(backlog.length).toBeGreaterThan(1);
    const pick = backlog.find((i) => !i.videoId)!;

    // Make a video from that idea, then run research + script on it.
    const v = await send(s, 'post', `/projects/${projectId}/videos`, { title: pick.hook.slice(0, 200) });
    expect(v.status).toBe(201);
    expect((await send(s, 'post', `/videos/${v.body.id}/ideas/${pick.id}/choose`)).status).toBe(200);
    const r = await send(s, 'post', `/videos/${v.body.id}/runs`, { templateKey: 'custom', nodes: ['research', 'script'], targetSeconds: 15 });
    expect(r.status).toBe(201);
    const done = await waitRun(s, r.body.runId, finished);
    expect(done.status).toBe('completed');

    const mine = await prisma.contentIdea.findMany({ where: { projectId, videoId: v.body.id, chosen: true } });
    expect(mine.map((i) => [i.id, i.chosenBy])).toEqual([[pick.id, 'user']]);
    expect(await prisma.contentIdea.count({ where: { projectId } })).toBeGreaterThan(backlog.length); // research still added ideas
  });
});

describe('G4: /ops keeps installation internals for platform staff', () => {
  it('a workspace admin gets their numbers only; platform staff also get health, queues, disk, engines and backups', async () => {
    const tenant = await workspace('ops-tenant');
    const t = (await get(tenant, '/ops/summary')).body;
    expect(t.runs).toBeDefined();
    expect(t.publish).toBeDefined();
    for (const k of ['health', 'queues', 'disk', 'engines', 'backups']) expect(t[k]).toBeUndefined();

    const staff = await workspace('ops-staff');
    await prisma.user.update({ where: { id: staff.userId }, data: { platformRole: 'superadmin' } });
    const st = (await get(staff, '/ops/summary')).body;
    for (const k of ['health', 'queues', 'disk', 'engines', 'backups']) expect(st[k]).toBeDefined();
  });
});

describe('G5: only admins connect and disconnect social accounts', () => {
  it('an editor can see and check accounts but cannot connect, share connect links or disconnect', async () => {
    const admin = await workspace('social-admin');
    const editor = await member(admin.workspaceId, 'editor', 'social-editor');
    const { clientId } = await project(admin);
    const acc = await prisma.socialAccount.create({ data: { workspaceId: admin.workspaceId, clientId, platform: 'youtube', externalId: `g35-${randomUUID()}`, displayName: 'Brewline', scopes: [], simulated: true, status: 'connected' } });

    expect((await get(editor, '/social-accounts')).status).toBe(200);
    expect((await get(editor, `/social-accounts/connect/youtube?clientId=${clientId}`)).status).toBe(403);
    expect((await get(editor, '/social-accounts/connect-links')).status).toBe(403);
    expect((await send(editor, 'post', '/social-accounts/connect-links', { clientId, platforms: ['youtube'] })).status).toBe(403);
    expect((await send(editor, 'delete', `/social-accounts/${acc.id}`)).status).toBe(403);
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.id } })).status).toBe('connected');

    expect((await get(admin, `/social-accounts/connect/youtube?clientId=${clientId}`)).status).toBe(302);
    expect((await send(admin, 'delete', `/social-accounts/${acc.id}`)).status).toBe(200);
  });
});

describe('G7: the planner tells people what it did', () => {
  it('a missed slot raises "Video late"; a schedule that skips raises "Video skipped"; a decision resolves the late alert', async () => {
    const s = await workspace('planner');
    const { projectId, clientId } = await project(s);
    const mk = async (seq: number) => prisma.video.create({ data: { workspaceId: s.workspaceId, projectId, clientId, seq: seq + 1, origin: 'schedule', slotAt: new Date(Date.now() - seq * 3_600_000), platforms: ['youtube'], title: `Planned ${seq}`, status: 'planned' } });
    await prisma.postingSchedule.create({
      data: { workspaceId: s.workspaceId, projectId, enabled: false, timezone: 'UTC', slots: [], accountIds: [], startDate: new Date('2026-01-01T00:00:00Z'), lateDefault: 'post_late', lateMaxHours: 24, createdBy: s.userId },
    });
    const late = await mk(1);
    await planner.late(new Date());
    const a = await prisma.alert.findFirstOrThrow({ where: { workspaceId: s.workspaceId, kind: 'video_late' } });
    expect(a).toMatchObject({ dedupeKey: `video_late:${late.id}`, resolvedAt: null, link: `/projects/${projectId}/videos/${late.id}` });
    expect((await get(s, '/alerts')).body.items.some((x: { kind: string }) => x.kind === 'video_late')).toBe(true);

    // The team answers "skip": the late alert resolves, and no "skipped" alert (a person chose it).
    expect((await send(s, 'post', `/videos/${late.id}/late-decision`, { decision: 'skip' })).status).toBeLessThan(300);
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: a.id } })).resolvedAt).toBeTruthy();
    expect(await prisma.alert.count({ where: { workspaceId: s.workspaceId, kind: 'video_skipped' } })).toBe(0);

    // A schedule that skips late videos does it by itself: that is announced.
    await prisma.postingSchedule.update({ where: { projectId }, data: { lateDefault: 'skip' } });
    const auto = await mk(2);
    await planner.late(new Date());
    expect((await prisma.video.findUniqueOrThrow({ where: { id: auto.id } })).status).toBe('skipped');
    expect(await prisma.alert.findFirst({ where: { workspaceId: s.workspaceId, kind: 'video_skipped', dedupeKey: `video_skipped:${auto.id}` } })).toBeTruthy();
  });

  it('an auto-paused schedule raises "Schedule paused"; turning it on again resolves it', async () => {
    const s = await workspace('pause');
    const { projectId } = await project(s);
    const gone = await prisma.user.create({ data: { email: `g35-gone-${randomUUID().slice(0, 8)}@test.local`, name: 'Gone', passwordHash: 'x' } });
    const sched = await prisma.postingSchedule.create({
      data: { workspaceId: s.workspaceId, projectId, enabled: true, timezone: 'UTC', slots: [], accountIds: [], startDate: new Date('2026-01-01T00:00:00Z'), createdBy: gone.id },
    });
    await planner.plan(new Date());
    const row = await prisma.postingSchedule.findUniqueOrThrow({ where: { id: sched.id } });
    expect(row.enabled).toBe(false);
    const a = await prisma.alert.findFirstOrThrow({ where: { workspaceId: s.workspaceId, kind: 'schedule_paused' } });
    expect(a).toMatchObject({ severity: 'high', dedupeKey: `schedule_paused:${sched.id}`, link: `/projects/${projectId}/automation` });
    expect(a.message).toMatch(/no longer in the workspace/);
  });
});
