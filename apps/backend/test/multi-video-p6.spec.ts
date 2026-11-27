/**
 * Multi-video projects, P6 (docs/23): the schedule's daily AI budget (the planner waits, the preview says why), the fair
 * YouTube queue (the workspace with the fewest YouTube uploads in the last 24 h goes first), and a planner scale check
 * (24 schedules × 4 slots a day across 6 workspaces: one pass plans every slot once, a second pass plans nothing).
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
import { PublisherService } from '../src/modules/publishing/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let planner: ScheduleService;
const started: string[] = [];
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.111.${ipSeq++}`;
jest.setTimeout(240_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function tenant(key: string): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `MV6 ${key}` } });
  const now = Date.now();
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: 'agency', status: 'active', periodStart: new Date(now - DAY), periodEnd: new Date(now + 29 * DAY) } });
  const email = `mv6-${key}-${now}-${Math.random().toString(36).slice(2, 6)}@test.local`;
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

async function project(s: Session, clientId?: string) {
  const cid = clientId ?? (await post(s, '/clients', { name: `C ${randomUUID().slice(0, 4)}`, timezone: 'UTC' })).body.id;
  if (!clientId) await prisma.socialAccount.create({ data: { workspaceId: s.workspaceId, clientId: cid, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'YT', scopes: [], simulated: true } });
  const p = await post(s, '/projects', { clientId: cid, title: `Stream ${randomUUID().slice(0, 4)}`, platforms: ['youtube'] });
  return { clientId: cid as string, projectId: p.body.id as string };
}
const fourADay = (extra: object = {}) => ({
  enabled: true, timezone: 'UTC', startDate: '2030-01-07', leadHours: 36,
  slots: ['08:00', '11:00', '15:00', '19:00'].map((time) => ({ time, days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] })), ...extra,
});

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  planner = app.get(ScheduleService);
  jest.spyOn(planner, 'startRun').mockImplementation(async (_a, videoId) => { started.push(videoId); return { runId: randomUUID(), videoId }; });
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('daily AI budget', () => {
  it("today's spend at the cap: the planner starts nothing and the preview says why; under it, planning resumes", async () => {
    const s = await tenant('budget');
    const { clientId, projectId } = await project(s);
    const today = new Date().toISOString().slice(0, 10);
    expect((await put(s, `/projects/${projectId}/schedule`, fourADay({ startDate: today, dailyBudgetCap: 1, leadHours: 48 }))).status).toBe(200);
    // A scheduled video of this project already spent $1.20 today.
    const v = await prisma.video.create({ data: { workspaceId: s.workspaceId, projectId, clientId, seq: 9, origin: 'schedule', status: 'producing', slotAt: new Date(Date.now() - 3_600_000) } });
    const run = await prisma.workflowRun.create({ data: { workspaceId: s.workspaceId, projectId, videoId: v.id, templateKey: 'custom', runMode: 'hybrid', videoMode: 'cheap', createdBy: s.userId, status: 'completed' } });
    await prisma.aiUsage.create({ data: { workspaceId: s.workspaceId, runId: run.id, providerId: 'sim', model: 'sim', cost: 1.2, latencyMs: 1, idempotencyKey: randomUUID() } });
    await planner.tick(new Date());
    expect(await prisma.video.count({ where: { projectId, origin: 'schedule', id: { not: v.id } } })).toBe(0);
    const pv = await get(s, `/projects/${projectId}/schedule/preview?days=1`);
    expect(pv.body.slots.some((x: { blockedBy: string | null }) => /Today's AI budget is used \(\$1\.20 of \$1\.00\)/.test(x.blockedBy ?? ''))).toBe(true);
    // Raise the cap: the next pass plans the slots.
    expect((await put(s, `/projects/${projectId}/schedule`, fourADay({ startDate: today, dailyBudgetCap: 5, leadHours: 48 }))).status).toBe(200);
    await planner.tick(new Date());
    expect(await prisma.video.count({ where: { projectId, origin: 'schedule', id: { not: v.id } } })).toBeGreaterThan(0);
  });
});

describe('fair YouTube queue', () => {
  it('the workspace with fewer YouTube uploads in the last 24 h is claimed first, even with a later slot', async () => {
    const publisher = app.get(PublisherService) as unknown as { stopped: boolean; claim: () => Promise<string | null>; drain: () => Promise<void> };
    publisher.stopped = true; // the background loop stays out; this test calls claim() itself
    await publisher.drain();
    const busy = await tenant('yt-busy');
    const quiet = await tenant('yt-quiet');
    const mk = async (s: Session, publishAt: Date) => {
      const { clientId, projectId } = await project(s);
      const acc = await prisma.socialAccount.findFirstOrThrow({ where: { clientId } });
      const video = await prisma.video.findFirstOrThrow({ where: { projectId } });
      const mv = await prisma.mediaVersion.create({ data: { workspaceId: s.workspaceId, projectId, videoId: video.id, version: 1, assetId: randomUUID(), sha256: 'b'.repeat(64), durationMs: 1, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
      const p = await prisma.post.create({ data: { workspaceId: s.workspaceId, projectId, videoId: video.id, clientId, mediaVersionId: mv.id, accountId: acc.id, platform: 'youtube', status: 'queued', publishAt } });
      return { post: p, acc, mv, projectId, videoId: video.id, clientId };
    };
    const a = await mk(busy, new Date(Date.now() - 60 * 60_000)); // due an hour ago
    const b = await mk(quiet, new Date(Date.now() - 5 * 60_000)); // due 5 minutes ago
    // The busy workspace already uploaded 3 YouTube videos in the last 24 h.
    for (let i = 0; i < 3; i++) {
      // One post per version and account: each earlier upload is its own render.
      const mv = await prisma.mediaVersion.create({ data: { workspaceId: busy.workspaceId, projectId: a.projectId, videoId: a.videoId, version: i + 2, assetId: randomUUID(), sha256: 'c'.repeat(64), durationMs: 1, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
      const done = await prisma.post.create({ data: { workspaceId: busy.workspaceId, projectId: a.projectId, videoId: a.videoId, clientId: a.clientId, mediaVersionId: mv.id, accountId: a.acc.id, platform: 'youtube', status: 'published', externalPostId: `yt_done_${randomUUID().slice(0, 8)}`, publishedAt: new Date(Date.now() - (i + 2) * 3_600_000), publishAt: new Date(Date.now() - (i + 2) * 3_600_000) } });
      await prisma.publishAttempt.create({ data: { workspaceId: busy.workspaceId, postId: done.id, idempotencyKey: randomUUID(), mediaVersionId: mv.id, platform: 'youtube', accountId: a.acc.id, state: 'published', externalPostId: done.externalPostId, tag: `t${i}`, containerId: `c${randomUUID()}`, startedAt: new Date(Date.now() - (i + 2) * 3_600_000) } });
    }
    const first = await publisher.claim();
    const second = await publisher.claim();
    expect([first, second]).toEqual([b.post.id, a.post.id]);
    await prisma.post.updateMany({ where: { id: { in: [a.post.id, b.post.id] } }, data: { status: 'cancelled', leaseUntil: null, leaseOwner: null } });
    publisher.stopped = false;
  });
});

describe('planner at scale', () => {
  it('24 schedules × 4 a day in 6 workspaces: every slot planned once, the second pass plans nothing', async () => {
    const projects: string[] = [];
    for (let w = 0; w < 6; w++) {
      const s = await tenant(`scale-${w}`);
      for (let c = 0; c < 2; c++) {
        const first = await project(s);
        const second = await project(s, first.clientId);
        for (const p of [first, second]) {
          // Two projects per client at 4 a day would be 8: over the cap of 6. Give the second one 2 slots (6 a day per client).
          const body = p === first ? fourADay() : fourADay({ slots: [{ time: '09:30', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] }, { time: '17:30', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] }] });
          const r = await put(s, `/projects/${p.projectId}/schedule`, body);
          expect(r.status).toBe(200);
          projects.push(p.projectId);
        }
      }
    }
    started.length = 0;
    const t0 = Date.now();
    await planner.tick(new Date('2030-01-07T00:00:00Z'));
    const firstMs = Date.now() - t0;
    // Lead 36 h from Monday 00:00 UTC: 4-a-day projects get Mon ×4 + Tue 08:00 & 11:00 = 6; 2-a-day get Mon ×2 + Tue 09:30 = 3.
    const ids = (await prisma.video.findMany({ where: { projectId: { in: projects }, origin: 'schedule' }, select: { id: true } })).map((v) => v.id);
    const made = ids.length;
    expect(made).toBe(12 * 6 + 12 * 3);
    // Every planned video started exactly one run (other tests' schedules may plan too: count only ours).
    const mine = () => started.filter((x) => ids.includes(x));
    expect(mine()).toHaveLength(made);
    expect(new Set(mine()).size).toBe(made);
    const t1 = Date.now();
    await planner.tick(new Date('2030-01-07T00:05:00Z'));
    const secondMs = Date.now() - t1;
    expect(await prisma.video.count({ where: { projectId: { in: projects }, origin: 'schedule' } })).toBe(made);
    expect(mine()).toHaveLength(made);
    // eslint-disable-next-line no-console
    console.log(`planner scale: ${projects.length} schedules, ${made} videos planned in ${firstMs} ms; idempotent pass ${secondMs} ms`);
    expect(firstMs).toBeLessThan(120_000);
    expect(secondMs).toBeLessThan(30_000);
  });
});
