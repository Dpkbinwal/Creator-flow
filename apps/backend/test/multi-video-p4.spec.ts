/**
 * Multi-video projects, P4 (docs/23 §4.1, ADR-013): the posting schedule and its planner, driven with a fixed clock.
 * Schedule API (defaults, blockers: no connected account, the client's daily cap from the plan); the planner makes one
 * video per slot inside the lead time (topic queue first), starts its run without the niche gate, and is idempotent;
 * over-cap slots are kept as skipped; late videos (post late / skip, late default "skip", no answer in time); team
 * approval in the app; auto-approve on a passed quality check only; three failures in a row pause the schedule.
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
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let planner: ScheduleService;
const started: { videoId: string; steps: string[] }[] = [];
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.88.${ipSeq++}`;
jest.setTimeout(180_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function tenant(key: string, overrides?: object): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `MV4 ${key}`, ...(overrides ? { limitOverrides: overrides } : {}) } });
  const now = Date.now();
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: 'agency', status: 'active', periodStart: new Date(now - DAY), periodEnd: new Date(now + 29 * DAY) } });
  const email = `mv4-${key}-${now}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `Team ${key}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws.id, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const put = (s: Session, url: string, body: object) => s.agent.put(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

async function setup(s: Session, opts: { clientId?: string; accounts?: boolean; brief?: string } = {}) {
  const clientId = opts.clientId ?? (await post(s, '/clients', { name: `DPK ${randomUUID().slice(0, 4)}`, timezone: 'UTC' })).body.id;
  const p = await post(s, '/projects', { clientId, title: 'DPK Sales & Branding', brief: opts.brief ?? 'DPK sells kitchen appliances; promote the Diwali sale.', platforms: ['youtube'] });
  if (p.status !== 201) throw new Error(`project ${p.status}: ${JSON.stringify(p.body)}`);
  if (opts.accounts !== false && !opts.clientId) {
    await prisma.socialAccount.create({ data: { workspaceId: s.workspaceId, clientId, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'DPK YouTube', scopes: [], simulated: true } });
  }
  return { clientId: clientId as string, projectId: p.body.id as string };
}
/** Monday 7 Jan 2030, UTC: far from the real clock, so nothing else plans these slots. */
const MON = '2030-01-07';
const at = (iso: string) => new Date(iso);
const schedule = (extra: object = {}) => ({
  enabled: true, timezone: 'UTC', startDate: MON, leadHours: 36,
  slots: [{ time: '09:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] }, { time: '13:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] }],
  topicQueue: ['Diwali offer: 20% off mixers', 'Customer review: the 5-in-1 mixer'], ...extra,
});

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  planner = app.get(ScheduleService);
  // The planner's run start is recorded, not executed: these tests are about planning, not about producing videos.
  jest.spyOn(planner, 'startRun').mockImplementation(async (_a, videoId, steps) => { started.push({ videoId, steps: [...steps] }); return { runId: randomUUID(), videoId }; });
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('schedule API', () => {
  it('defaults, blockers (no account; daily cap from the plan), save, pause/resume, preview', async () => {
    const s = await tenant('api', { videosPerClientPerDay: 2 });
    const { clientId, projectId } = await setup(s, { accounts: false });
    const g = await get(s, `/projects/${projectId}/schedule`);
    expect(g.status).toBe(200);
    expect(g.body.schedule).toBeNull();
    expect(g.body.defaults).toMatchObject({ timezone: 'UTC', enabled: false, approvalMode: 'team', autoApprove: false, lateDefault: 'post_late', leadHours: 36 });

    const blocked = await put(s, `/projects/${projectId}/schedule`, schedule());
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.blockers.join(' ')).toMatch(/Connect a YouTube account/);
    // Saved switched off: allowed, with the blocker shown.
    const off = await put(s, `/projects/${projectId}/schedule`, schedule({ enabled: false }));
    expect(off.status).toBe(200);
    expect(off.body.capacity).toMatchObject({ perClientPerDay: 2, clientBusiestDay: 2, perMonth: 60 });

    await prisma.socialAccount.create({ data: { workspaceId: s.workspaceId, clientId, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'DPK YouTube', scopes: [], simulated: true } });
    const on = await post(s, `/projects/${projectId}/schedule/resume`);
    expect(on.status).toBe(200);
    expect(on.body.schedule).toMatchObject({ enabled: true, pausedReason: null });

    // Another project of the same client: 2 + 1 slots a day is over the client's cap of 2.
    const other = await setup(s, { clientId });
    const over = await put(s, `/projects/${other.projectId}/schedule`, schedule({ slots: [{ time: '11:00', days: [1], platforms: ['youtube'] }] }));
    expect(over.status).toBe(409);
    expect(over.body.error.details.blockers[0]).toMatch(/can post 2 videos a day on your plan; with this schedule Monday has 3/);
    // Over 6 a day is refused by the body rules for every plan.
    const seven = Array.from({ length: 7 }, (_, i) => ({ time: `0${i + 1}:00`, days: [1], platforms: ['youtube'] }));
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ slots: seven }))).status).toBe(400);

    // The preview uses the real clock: start the schedule today.
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ enabled: false, startDate: new Date().toISOString().slice(0, 10) }))).status).toBe(200);
    const pv = await get(s, `/projects/${projectId}/schedule/preview?days=2`);
    expect(pv.status).toBe(200);
    expect(pv.body.slots.length).toBeGreaterThan(0);
    expect(pv.body.slots[0]).toMatchObject({ video: null, blockedBy: null });
    expect((await post(s, `/projects/${projectId}/schedule/pause`)).body.schedule.enabled).toBe(false);
  });
});

describe('planner', () => {
  it('one video per slot in the lead time, topic queue first, run without niche; idempotent', async () => {
    const s = await tenant('plan');
    const { projectId } = await setup(s);
    expect((await put(s, `/projects/${projectId}/schedule`, schedule())).status).toBe(200);
    await planner.tick(at(`${MON}T00:00:00Z`));
    // Lead 36 h from Monday 00:00: Mon 09:00, Mon 13:00, Tue 09:00 (Tue 13:00 is 37 h away).
    const vids = await prisma.video.findMany({ where: { projectId, origin: 'schedule' }, orderBy: { slotAt: 'asc' } });
    expect(vids.map((v) => v.slotAt!.toISOString())).toEqual([`${MON}T09:00:00.000Z`, `${MON}T13:00:00.000Z`, '2030-01-08T09:00:00.000Z']);
    expect(vids.map((v) => v.seq)).toEqual([2, 3, 4]); // #1 is the project's manual video
    expect(vids[0]!.topic).toBe('Diwali offer: 20% off mixers');
    expect(vids[1]!.topic).toBe('Customer review: the 5-in-1 mixer');
    expect(vids[2]!.topic).toBeNull(); // queue empty: its run researches ideas on the brief
    const sched = await prisma.postingSchedule.findUniqueOrThrow({ where: { projectId } });
    expect(sched.topicQueue).toEqual([]);
    for (const v of vids) {
      const steps = started.find((x) => x.videoId === v.id)!.steps;
      expect(steps).not.toContain('niche'); // the niche is decided once for the project, never a gate in a scheduled run
      expect(steps.includes('research')).toBe(!v.topic); // with a topic there is nothing to research
      expect(steps).toEqual(expect.arrayContaining(['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval', 'publish']));
    }
    await planner.tick(at(`${MON}T00:05:00Z`));
    expect(await prisma.video.count({ where: { projectId, origin: 'schedule' } })).toBe(3);
  });

  it("the client's daily cap: over-cap slots are kept as skipped videos with the reason", async () => {
    const s = await tenant('cap', { videosPerClientPerDay: 2 });
    const a = await setup(s);
    expect((await put(s, `/projects/${a.projectId}/schedule`, schedule({ topicQueue: [] }))).status).toBe(200);
    const b = await setup(s, { clientId: a.clientId });
    // Turned on behind the API's back (e.g. the plan was lowered later): the planner still enforces the cap.
    await prisma.postingSchedule.create({ data: { workspaceId: s.workspaceId, projectId: b.projectId, enabled: true, timezone: 'UTC', startDate: new Date(`${MON}T00:00:00Z`), slots: [{ time: '11:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] }], createdBy: s.userId } });
    await planner.tick(at(`${MON}T00:00:00Z`));
    const bVid = await prisma.video.findFirstOrThrow({ where: { projectId: b.projectId, origin: 'schedule', slotAt: at(`${MON}T11:00:00Z`) } });
    const aMon = await prisma.video.count({ where: { projectId: a.projectId, origin: 'schedule', slotAt: { gte: at(`${MON}T00:00:00Z`), lt: at('2030-01-08T00:00:00Z') }, status: { not: 'skipped' } } });
    // Whichever schedule planned first, Monday has 2 live videos for the client and the third slot is skipped.
    const live = aMon + (bVid.status === 'skipped' ? 0 : 1);
    expect(live).toBe(2);
    const skipped = await prisma.video.findMany({ where: { clientId: a.clientId, status: 'skipped', slotAt: { gte: at(`${MON}T00:00:00Z`), lt: at('2030-01-08T00:00:00Z') } } });
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.statusReason).toMatch(/daily cap/);
    expect(started.some((x) => x.videoId === skipped[0]!.id)).toBe(false); // a skipped slot never starts a run
    expect(await prisma.workflowRun.count({ where: { videoId: skipped[0]!.id } })).toBe(0);
  });
});

describe('late videos and approval', () => {
  it('missed slot → late; the team skips one; no answer in time → skipped; late default "skip" skips at once', async () => {
    const s = await tenant('late');
    const { projectId } = await setup(s);
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ lateMaxHours: 2 }))).status).toBe(200);
    await planner.tick(at(`${MON}T00:00:00Z`));
    const [v9, v13] = await prisma.video.findMany({ where: { projectId, origin: 'schedule' }, orderBy: { slotAt: 'asc' } });
    // Runs were stopped, so neither is approved; put them back to "in review" like a video waiting for approval.
    await prisma.video.updateMany({ where: { id: { in: [v9!.id, v13!.id] } }, data: { status: 'in_review' } });

    await planner.tick(at(`${MON}T09:30:00Z`));
    expect((await prisma.video.findUniqueOrThrow({ where: { id: v9!.id } })).status).toBe('late');
    expect((await prisma.video.findUniqueOrThrow({ where: { id: v13!.id } })).status).toBe('in_review'); // its slot is later
    const dec = await post(s, `/videos/${v9!.id}/late-decision`, { decision: 'skip' });
    expect(dec.status).toBe(200);
    expect(dec.body).toMatchObject({ status: 'skipped', lateDecision: 'skip' });
    expect((await post(s, `/videos/${v9!.id}/late-decision`, { decision: 'post_late' })).status).toBe(409);

    await planner.tick(at(`${MON}T13:30:00Z`)); // 13:00 missed → late
    expect((await prisma.video.findUniqueOrThrow({ where: { id: v13!.id } })).status).toBe('late');
    await planner.tick(at(`${MON}T15:30:00Z`)); // 2 h without an answer → skipped
    const gone = await prisma.video.findUniqueOrThrow({ where: { id: v13!.id } });
    expect(gone.status).toBe('skipped');
    expect(gone.statusReason).toMatch(/No decision within 2 hours/);

    // A schedule whose late default is "skip": the missed video is skipped at once.
    const p2 = await setup(s, { clientId: (await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).clientId });
    expect((await put(s, `/projects/${p2.projectId}/schedule`, schedule({ lateDefault: 'skip', slots: [{ time: '10:00', days: [1], platforms: ['youtube'] }] }))).status).toBe(200);
    await planner.tick(at(`${MON}T00:00:00Z`));
    const v10 = await prisma.video.findFirstOrThrow({ where: { projectId: p2.projectId, origin: 'schedule' } });
    await prisma.video.update({ where: { id: v10.id }, data: { status: 'in_review' } });
    await planner.tick(at(`${MON}T10:30:00Z`));
    expect((await prisma.video.findUniqueOrThrow({ where: { id: v10.id } })).status).toBe('skipped');
  });

  it('team approval in the app; auto-approve only on a passed quality check', async () => {
    const s = await tenant('approve');
    const { projectId } = await setup(s);
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ autoApprove: true, slots: [{ time: '09:00', days: [1], platforms: ['youtube'] }, { time: '13:00', days: [1], platforms: ['youtube'] }] }))).status).toBe(200);
    await planner.tick(at(`${MON}T00:00:00Z`));
    const [a, b] = await prisma.video.findMany({ where: { projectId, origin: 'schedule' }, orderBy: { slotAt: 'asc' } });
    const render = (videoId: string, qcStatus: string) => prisma.mediaVersion.create({ data: { workspaceId: s.workspaceId, projectId, videoId, version: 1, assetId: randomUUID(), sha256: 'a'.repeat(64), durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1, qcStatus } });
    const mvA = await render(a!.id, 'pass');
    const mvB = await render(b!.id, 'warn');
    const apA = await prisma.approval.create({ data: { workspaceId: s.workspaceId, projectId, videoId: a!.id, mediaVersionId: mvA.id, sha256: mvA.sha256 } });
    const apB = await prisma.approval.create({ data: { workspaceId: s.workspaceId, projectId, videoId: b!.id, mediaVersionId: mvB.id, sha256: mvB.sha256 } });

    await planner.tick(at(`${MON}T00:10:00Z`));
    const autoA = await prisma.approval.findUniqueOrThrow({ where: { id: apA.id } });
    expect(autoA).toMatchObject({ status: 'approved', decidedByName: 'Auto-approve (quality check passed)' });
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: apB.id } })).status).toBe('pending'); // QC warn: a person decides
    expect((await prisma.video.findUniqueOrThrow({ where: { id: a!.id } })).status).toBe('approved');

    // A team member asks for changes (comment required), then approves after a fix.
    expect((await post(s, `/approvals/${apB.id}/decision`, { decision: 'request_changes' })).status).toBe(400);
    const ch = await post(s, `/approvals/${apB.id}/decision`, { decision: 'request_changes', comment: 'Brighter first scene.' });
    expect(ch.status).toBe(200);
    expect(ch.body.status).toBe('changes_requested');
    await prisma.approval.update({ where: { id: apB.id }, data: { status: 'pending' } });
    const ok = await post(s, `/approvals/${apB.id}/decision`, { decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', decidedByName: `Team approve` });
    expect(await prisma.auditLog.count({ where: { targetId: apB.id, action: 'approval.team_approve' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { targetId: apA.id, action: 'approval.auto_approve' } })).toBe(1);
  });

  it('three scheduled videos failing in a row pause the schedule', async () => {
    const s = await tenant('fail');
    const { projectId, clientId } = await setup(s);
    expect((await put(s, `/projects/${projectId}/schedule`, schedule())).status).toBe(200);
    for (let i = 0; i < 3; i++) {
      await prisma.video.create({ data: { workspaceId: s.workspaceId, projectId, clientId, seq: 10 + i, origin: 'schedule', slotAt: new Date(at('2029-12-01T09:00:00Z').getTime() + i * DAY), status: 'failed' } });
    }
    await planner.tick(at(`${MON}T00:00:00Z`));
    const sch = await prisma.postingSchedule.findUniqueOrThrow({ where: { projectId } });
    expect(sch.enabled).toBe(false);
    expect(sch.pausedReason).toMatch(/last 3 scheduled videos failed/);
    expect(await prisma.video.count({ where: { projectId, origin: 'schedule', slotAt: { gte: at(`${MON}T00:00:00Z`) } } })).toBe(0);
  });
});
