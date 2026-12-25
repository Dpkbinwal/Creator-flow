/**
 * docs/38 §3.5 Autopilot series, on the posting schedule and its planner (fixed clock, runs recorded not executed):
 * an intel opportunity becomes the topic when the queue is empty and is never reused within 60 days (then the backlog);
 * the best-time tip from the learning loop (none without enough posts; dismiss; apply moves the posting time, audited);
 * the two-week view with each slot's status and predicted topics; "approve the week" approves only that week's drafts
 * through the team approval path (each audited); role limits (editor, API key) and other workspaces refused.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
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
const nextIp = () => `10.${ipBase}.104.${ipSeq++}`;
jest.setTimeout(180_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function login(email: string, workspaceId: string, userId: string): Promise<Session> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId };
}
async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor', key: string): Promise<Session> {
  const email = `ap-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `Team ${key}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  return login(email, workspaceId, user.id);
}
async function tenant(key: string): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `AP ${key}` } });
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: 'agency', status: 'active', periodStart: new Date(Date.now() - DAY), periodEnd: new Date(Date.now() + 29 * DAY) } });
  return member(ws.id, 'owner', key);
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const put = (s: Session, url: string, body: object) => s.agent.put(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

async function setup(s: Session, timezone = 'UTC') {
  const clientId = (await post(s, '/clients', { name: `Cafe ${randomUUID().slice(0, 4)}`, timezone })).body.id as string;
  const p = await post(s, '/projects', { clientId, title: 'Weekly cafe growth tips', brief: 'A cafe chain; practical growth tips for owners.', platforms: ['youtube'] });
  if (p.status !== 201) throw new Error(`project ${p.status}: ${JSON.stringify(p.body)}`);
  await prisma.socialAccount.create({ data: { workspaceId: s.workspaceId, clientId, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'Cafe YouTube', scopes: [], simulated: true } });
  return { clientId, projectId: p.body.id as string };
}
/** Monday 7 Jan 2030, UTC: far from the real clock, so nothing else plans these slots. */
const MON = '2030-01-07';
const at = (iso: string) => new Date(iso);
const schedule = (extra: object = {}) => ({
  enabled: true, timezone: 'UTC', startDate: MON, leadHours: 36, slots: [{ time: '09:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] }], topicQueue: [], ...extra,
});
const scheduleId = async (projectId: string) => (await prisma.postingSchedule.findUniqueOrThrow({ where: { projectId } })).id;
const opportunity = (s: Session, clientId: string, title: string, score: number) => prisma.intelOpportunity.create({
  data: { workspaceId: s.workspaceId, clientId, clusterKey: `k-${randomUUID()}`, title, angle: `Why ${title.toLowerCase()} works`, format: 'list', lengthS: 30, score, relevance: 0.8, velocity: 0.5, novelty: 0.6, prior: 0.1, mentions: 3, sources: 2, itemIds: [] },
});
const idea = (s: Session, projectId: string, hook: string) => prisma.contentIdea.create({
  data: { workspaceId: s.workspaceId, projectId, setVersion: 1, rank: 1, hook, angle: 'a', format: 'list', whyNow: 'now', score: 80, source: {}, sourceKey: `sk-${randomUUID()}` },
});
async function draft(s: Session, projectId: string, videoId: string) {
  const mv = await prisma.mediaVersion.create({ data: { workspaceId: s.workspaceId, projectId, videoId, version: 1, assetId: randomUUID(), sha256: 'a'.repeat(64), durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1, qcStatus: 'pass' } });
  await prisma.video.update({ where: { id: videoId }, data: { status: 'in_review' } });
  return prisma.approval.create({ data: { workspaceId: s.workspaceId, projectId, videoId, mediaVersionId: mv.id, sha256: mv.sha256 } });
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  planner = app.get(ScheduleService);
  jest.spyOn(planner, 'startRun').mockImplementation(async (_a, videoId, steps) => { started.push({ videoId, steps: [...steps] }); return { runId: randomUUID(), videoId }; });
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('topics from intel opportunities', () => {
  it('the best open opportunity is the topic when the queue is empty; never reused within 60 days; then the backlog', async () => {
    const s = await tenant('opp');
    const { clientId, projectId } = await setup(s);
    const o1 = await opportunity(s, clientId, 'Price coffee by the hour', 90);
    const o2 = await opportunity(s, clientId, 'Three photos that sell a pastry', 70);
    const o3 = await opportunity(s, clientId, 'Reply to a bad review in 30 seconds', 50);
    await opportunity(s, clientId, 'Dismissed idea', 99).then((o) => prisma.intelOpportunity.update({ where: { id: o.id }, data: { status: 'dismissed' } }));
    const saved = await put(s, `/projects/${projectId}/schedule`, schedule({ topicSource: 'opportunities' }));
    expect(saved.status).toBe(200);
    expect(saved.body.schedule.topicSource).toBe('opportunities');

    await planner.tick(at(`${MON}T00:00:00Z`)); // lead 36 h: Mon 09:00 and Tue 09:00
    const vids = await prisma.video.findMany({ where: { projectId, origin: 'schedule' }, orderBy: { slotAt: 'asc' } });
    expect(vids.map((v) => [v.topic, v.opportunityId])).toEqual([[o1.title, o1.id], [o2.title, o2.id]]);
    for (const v of vids) expect(started.find((x) => x.videoId === v.id)!.steps).not.toContain('research'); // a topic: nothing to research
    expect((await prisma.intelOpportunity.findUniqueOrThrow({ where: { id: o1.id } })).status).toBe('used');
    expect(await prisma.auditLog.count({ where: { targetId: o1.id, action: 'intel.opportunity.status' } })).toBe(1);

    // Someone reopens o1: it was used by this client within 60 days, so the planner still skips it.
    await prisma.intelOpportunity.update({ where: { id: o1.id }, data: { status: 'new' } });
    await planner.tick(at('2030-01-08T00:00:00Z')); // Wed 09:00
    const wed = await prisma.video.findFirstOrThrow({ where: { projectId, slotAt: at('2030-01-09T09:00:00Z') } });
    expect(wed).toMatchObject({ topic: o3.title, opportunityId: o3.id });

    // No open opportunity left: the backlog idea is used.
    const i1 = await idea(s, projectId, 'Batch your week of posts in an hour');
    await planner.tick(at('2030-01-09T00:00:00Z')); // Thu 09:00
    const thu = await prisma.video.findFirstOrThrow({ where: { projectId, slotAt: at('2030-01-10T09:00:00Z') } });
    expect(thu).toMatchObject({ ideaId: i1.id, opportunityId: null, topic: null });
    expect(await prisma.video.count({ where: { projectId, opportunityId: o1.id } })).toBe(1);
  });

  it('"both" takes turns between opportunities and the backlog; the default stays the backlog', async () => {
    const s = await tenant('both');
    const { clientId, projectId } = await setup(s);
    const o1 = await opportunity(s, clientId, 'Turn regulars into reviewers', 80);
    const i1 = await idea(s, projectId, 'Cut milk waste by a third');
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ topicSource: 'both' }))).status).toBe(200);
    await planner.tick(at(`${MON}T00:00:00Z`));
    const vids = await prisma.video.findMany({ where: { projectId, origin: 'schedule' }, orderBy: { slotAt: 'asc' } });
    expect(vids.map((v) => [v.opportunityId, v.ideaId])).toEqual([[o1.id, null], [null, i1.id]]);

    const other = await setup(s);
    const o2 = await opportunity(s, other.clientId, 'Not taken by a backlog schedule', 95);
    const def = await put(s, `/projects/${other.projectId}/schedule`, schedule());
    expect(def.body.schedule.topicSource).toBe('backlog');
    await planner.tick(at(`${MON}T00:00:00Z`));
    expect((await prisma.intelOpportunity.findUniqueOrThrow({ where: { id: o2.id } })).status).toBe('new');
  });
});

describe('best-time tip', () => {
  async function posts(s: Session, clientId: string, projectId: string, utcTime: string, n: number, views: number, score: number) {
    const acc = await prisma.socialAccount.findFirstOrThrow({ where: { clientId } });
    for (let i = 0; i < n; i++) {
      const seq = 100 + Math.floor(Math.random() * 1_000_000);
      const video = await prisma.video.create({ data: { workspaceId: s.workspaceId, projectId, clientId, seq } });
      const mv = await prisma.mediaVersion.create({ data: { workspaceId: s.workspaceId, projectId, videoId: video.id, version: 1, assetId: randomUUID(), sha256: 'e'.repeat(64), durationMs: 30_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
      const day = new Date(Date.now() - (3 + i * 2) * DAY).toISOString().slice(0, 10);
      const p = await prisma.post.create({ data: { workspaceId: s.workspaceId, projectId, videoId: video.id, clientId, mediaVersionId: mv.id, accountId: acc.id, platform: 'youtube', caption: 'Tip', hashtags: [], status: 'published', externalPostId: `yt_${randomUUID().slice(0, 8)}`, publishedAt: new Date(`${day}T${utcTime}:00Z`) } });
      await prisma.postOutcome.create({ data: { workspaceId: s.workspaceId, clientId, accountId: acc.id, postId: p.id, platform: 'youtube', window: '7d', asOfDay: new Date(`${day}T00:00:00Z`), views: views + i, likes: 10, comments: 1, shares: 1, watchTimeS: 100, engagementRate: 0.01, shareRate: 0.001, watchPerView: 5, score, baselineN: 5, goal: 'reach', metricDef: 'm1' } });
    }
  }

  it('none without enough posts; with enough, the best hour; dismiss hides it; apply moves the posting time (audited)', async () => {
    const s = await tenant('best');
    const { clientId, projectId } = await setup(s, 'Asia/Kolkata');
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ enabled: false, timezone: 'Asia/Kolkata', slots: [{ time: '18:00', days: [1, 3, 5], platforms: ['youtube'] }] }))).status).toBe(200);
    const id = await scheduleId(projectId);

    const none = await get(s, `/schedules/${id}/best-time`);
    expect(none.status).toBe(200);
    expect(none.body.hint).toBeNull();
    expect(none.body.why).toMatch(/at least 6 scored posts/);

    // 18:00 IST = 12:30 UTC (weaker), 19:30 IST = 14:00 UTC (stronger), 4 posts each in the last 3 weeks.
    await posts(s, clientId, projectId, '12:30', 4, 1000, -0.4);
    await posts(s, clientId, projectId, '14:00', 4, 1400, 0.9);
    const tip = await get(s, `/schedules/${id}/best-time`);
    expect(tip.body.hint).toMatchObject({ hour: 19, minute: 30, time: '19:30', fromTime: '18:00', sample: 8, bucketSample: 4, fromSample: 4 });
    expect(tip.body.hint.lift).toBe(1.4);

    const dis = await post(s, `/schedules/${id}/best-time/dismiss`);
    expect(dis.status).toBe(200);
    expect(dis.body).toMatchObject({ hint: null, state: { status: 'dismissed', time: '19:30' } });
    expect(dis.body.why).toMatch(/dismissed/);
    expect((await post(s, `/schedules/${id}/best-time/apply`)).status).toBe(409);

    await prisma.postingSchedule.update({ where: { id }, data: { bestTimeState: Prisma.DbNull } });
    const before = (await prisma.postingSchedule.findUniqueOrThrow({ where: { id } })).version;
    const ok = await post(s, `/schedules/${id}/best-time/apply`);
    expect(ok.status).toBe(200);
    expect(ok.body.slots).toEqual([{ time: '19:30', days: [1, 3, 5], platforms: ['youtube'] }]);
    expect(ok.body.view).toMatchObject({ hint: null, state: { status: 'applied', time: '19:30', from: '18:00' } });
    const after = await prisma.postingSchedule.findUniqueOrThrow({ where: { id } });
    expect(after.version).toBe(before + 1);
    expect(after.timezone).toBe('Asia/Kolkata'); // wall-clock time in the client's zone
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { targetId: projectId, action: 'schedule.best_time_apply' } });
    expect(audit).toMatchObject({ before: { time: '18:00' }, after: { time: '19:30', timezone: 'Asia/Kolkata' } });
    // The schedule's own view keeps the moved time.
    expect((await get(s, `/projects/${projectId}/schedule`)).body.schedule.slots[0].time).toBe('19:30');
  });
});

describe('week view and approve the week', () => {
  it('statuses per slot over two weeks; approve-week approves only that week\'s waiting drafts, each audited', async () => {
    const s = await tenant('week');
    const { clientId, projectId } = await setup(s);
    const topics = ['Mon topic', 'Tue topic', 'Wed topic', 'Thu topic', 'Fri topic', 'Sat topic', 'Sun topic', 'Next Mon topic'];
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ leadHours: 168, topicQueue: topics }))).status).toBe(200);
    await planner.tick(at(`${MON}T00:00:00Z`)); // the whole first week (next Monday 09:00 is 177 h away)
    const w1 = await prisma.video.findMany({ where: { projectId, origin: 'schedule' }, orderBy: { slotAt: 'asc' } });
    expect(w1).toHaveLength(7);
    const [mon, tue, wed, thu, fri, sat, sun] = w1 as [typeof w1[0], typeof w1[0], typeof w1[0], typeof w1[0], typeof w1[0], typeof w1[0], typeof w1[0]];
    await prisma.video.update({ where: { id: mon.id }, data: { status: 'published' } });
    await prisma.video.update({ where: { id: tue.id }, data: { status: 'approved' } });
    const apWed = await draft(s, projectId, wed.id);
    const apThu = await draft(s, projectId, thu.id);
    await prisma.video.update({ where: { id: fri.id }, data: { status: 'skipped', statusReason: 'Skipped by Team' } });
    await prisma.video.update({ where: { id: sat.id }, data: { status: 'producing' } });
    const apSun = await draft(s, projectId, sun.id);
    // A draft in week 2 (Tuesday 15 Jan), outside the week being approved.
    const next = await prisma.video.create({ data: { workspaceId: s.workspaceId, projectId, clientId, seq: 99, origin: 'schedule', slotAt: at('2030-01-15T09:00:00Z'), topic: 'Week two draft' } });
    const apNext = await draft(s, projectId, next.id);
    const id = await scheduleId(projectId);

    const list = await get(s, '/schedules');
    expect(list.status).toBe(200);
    expect(list.body.items.find((x: { id: string }) => x.id === id)).toMatchObject({ projectId, waiting: 4, topicSource: 'backlog' });

    const wk = await get(s, `/schedules/${id}/weeks?from=2030-01-09&weeks=2`);
    expect(wk.status).toBe(200);
    expect(wk.body).toMatchObject({ from: MON, to: '2030-01-20', timezone: 'UTC' });
    expect(wk.body.weeks).toHaveLength(2);
    const [week1, week2] = wk.body.weeks;
    expect(week1.days.map((d: { date: string }) => d.date)).toEqual(['2030-01-07', '2030-01-08', '2030-01-09', '2030-01-10', '2030-01-11', '2030-01-12', '2030-01-13']);
    expect(week1.days.map((d: { slots: { status: string }[] }) => d.slots[0]!.status)).toEqual(['posted', 'scheduled', 'draft_ready', 'draft_ready', 'skipped', 'topic_picked', 'draft_ready']);
    expect(week1.days[2].slots[0]).toMatchObject({ time: '09:00', topic: 'Wed topic', topicFrom: 'queue', predicted: false, video: { id: wed.id, approvalId: apWed.id, title: 'Wed topic' } });
    expect(week1).toMatchObject({ weekStart: MON, weekEnd: '2030-01-13', waiting: 3, scheduled: 1, posted: 1, skipped: 1 });
    expect(week2.waiting).toBe(1);
    // Week 2 Monday is not planned yet: the next queued topic is shown as the predicted one.
    expect(week2.days[0].slots[0]).toMatchObject({ status: 'topic_picked', topic: 'Next Mon topic', topicFrom: 'queue', predicted: true, video: null });
    expect(week2.days[1].slots[0]).toMatchObject({ status: 'draft_ready', video: { id: next.id } });
    expect(week2.days[2].slots[0]).toMatchObject({ status: 'topic_picked', topic: null, topicFrom: 'research', predicted: true });

    // An editor may look but not approve (approving is an admin's call, as for one video).
    const editor = await member(s.workspaceId, 'editor', 'ed');
    expect((await get(editor, `/schedules/${id}/weeks`)).status).toBe(200);
    expect((await post(editor, `/schedules/${id}/approve-week`, { weekStart: MON })).status).toBe(403);
    expect((await post(s, `/schedules/${id}/approve-week`, { weekStart: '7 Jan' })).status).toBe(400);

    const r = await post(s, `/schedules/${id}/approve-week`, { weekStart: MON });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ weekStart: MON, approved: 3, failed: [], late: 0, notReady: 1 });
    for (const ap of [apWed, apThu, apSun]) {
      expect((await prisma.approval.findUniqueOrThrow({ where: { id: ap.id } })).status).toBe('approved');
      expect(await prisma.auditLog.count({ where: { targetId: ap.id, action: 'approval.team_approve' } })).toBe(1);
    }
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: apNext.id } })).status).toBe('pending');
    expect((await prisma.video.findUniqueOrThrow({ where: { id: wed.id } })).status).toBe('approved');
    expect(await prisma.auditLog.count({ where: { targetId: projectId, action: 'schedule.approve_week' } })).toBe(1);

    // Approved drafts show as scheduled; the week no longer waits. Approving again approves nothing.
    const again = await get(s, `/schedules/${id}/weeks?from=${MON}&weeks=1`);
    expect(again.body.weeks[0]).toMatchObject({ waiting: 0, scheduled: 4 });
    expect((await post(s, `/schedules/${id}/approve-week`, { weekStart: MON })).body).toMatchObject({ approved: 0, notReady: 1 });
  });
});

describe('access', () => {
  it('other workspaces get 404; API keys cannot approve or tune; signed-out callers get 401', async () => {
    const s = await tenant('own');
    const { projectId } = await setup(s);
    expect((await put(s, `/projects/${projectId}/schedule`, schedule({ enabled: false }))).status).toBe(200);
    const id = await scheduleId(projectId);
    const other = await tenant('other');
    expect((await get(other, `/schedules/${id}/weeks`)).status).toBe(404);
    expect((await get(other, `/schedules/${id}/best-time`)).status).toBe(404);
    expect((await post(other, `/schedules/${id}/best-time/apply`)).status).toBe(404);
    expect((await post(other, `/schedules/${id}/approve-week`, { weekStart: MON })).status).toBe(404);
    expect((await get(other, '/schedules')).body.items.some((x: { id: string }) => x.id === id)).toBe(false);
    expect((await request(app.getHttpServer()).get(`${API}/schedules/${id}/weeks`)).status).toBe(401);

    const key = `cfk_${randomBytes(32).toString('base64url')}`;
    await prisma.apiKey.create({ data: { workspaceId: s.workspaceId, createdBy: s.userId, name: 'autopilot test', prefix: key.slice(0, 12), tokenHash: createHash('sha256').update(key).digest('hex'), scopes: ['read', 'write', 'spend', 'publish'] } });
    const bearer = (r: request.Test) => r.set('Authorization', `Bearer ${key}`);
    expect((await bearer(request(app.getHttpServer()).get(`${API}/schedules/${id}/weeks`))).status).toBe(200);
    expect((await bearer(request(app.getHttpServer()).post(`${API}/schedules/${id}/approve-week`)).send({ weekStart: MON })).status).toBe(403);
    expect((await bearer(request(app.getHttpServer()).post(`${API}/schedules/${id}/best-time/apply`))).status).toBe(403);
  });
});
