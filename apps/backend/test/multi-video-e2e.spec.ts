/**
 * Multi-video projects, P7 end-to-end (docs/23): ONE scheduled video goes all the way, with nothing stubbed.
 * A posting schedule (topic queue, auto-approve, a slot a few minutes ahead) → the planner creates the video and starts
 * its run → script, storyboard, voice, images, clips, edit & render (tiny real renders), quality check → approval
 * (auto-approved on a passed check, else a team member approves in the app) → the publish step books the post at the
 * slot → the publisher posts it to the simulated YouTube channel at the slot → the video is Published.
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
jest.setTimeout(600_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function tenant(): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: 'MV E2E' } });
  const now = Date.now();
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: 'agency', status: 'active', periodStart: new Date(now - DAY), periodEnd: new Date(now + 29 * DAY) } });
  const email = `mve2e-${now}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: 'Team E2E', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.250.${Math.floor(Math.random() * 200)}.9`).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws.id, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const put = (s: Session, url: string, body: object) => s.agent.put(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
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

it('a scheduled video is planned, made, approved and posted at its slot with nothing stubbed', async () => {
  const s = await tenant();
  const c = await post(s, '/clients', { name: 'DPK', timezone: 'UTC' });
  // Connect the channel through the (simulated) sign-in flow, like a person would: the account gets real tokens.
  const r1 = await get(s, `/social-accounts/connect/youtube?clientId=${c.body.id}&returnTo=/social`);
  expect(r1.status).toBe(302);
  const consent = await request(app.getHttpServer()).get(r1.headers.location!);
  const allow = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec(consent.text)![1]!;
  const r3 = await s.agent.get(allow);
  expect(r3.status).toBe(302);
  const acc = await prisma.socialAccount.findUniqueOrThrow({ where: { id: new URL(r3.headers.location!, 'http://x').searchParams.get('account')! } });
  expect(acc.status).toBe('connected');
  const p = await post(s, '/projects', { clientId: c.body.id, title: 'DPK Sales & Branding', brief: 'DPK sells kitchen appliances; promote the Diwali sale.', platforms: ['youtube'], targetSeconds: 15 });
  const projectId = p.body.id as string;

  // A slot 5 minutes from now (UTC, whole minute), every day; the planner starts the video at once (lead 2 h).
  const slot = new Date(Math.ceil((Date.now() + 5 * 60_000) / 60_000) * 60_000);
  const hhmm = slot.toISOString().slice(11, 16);
  const sched = await put(s, `/projects/${projectId}/schedule`, {
    enabled: true, timezone: 'UTC', startDate: slot.toISOString().slice(0, 10), leadHours: 2, autoApprove: true, accountIds: [acc.id],
    slots: [{ time: hhmm, days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube'] }], topicQueue: ['Diwali offer: 20% off mixers this week'],
  });
  expect(sched.status).toBe(200);

  const planner = app.get(ScheduleService);
  await planner.tick(new Date());
  const video = await prisma.video.findFirstOrThrow({ where: { projectId, origin: 'schedule', slotAt: slot } });
  expect(video).toMatchObject({ topic: 'Diwali offer: 20% off mixers this week', status: 'producing' });
  const run = await prisma.workflowRun.findFirstOrThrow({ where: { videoId: video.id } });

  // The whole pipeline runs for real (tiny renders) up to client approval.
  const gate = (want?: string) => until(`the run to wait${want ? ` at ${want}` : ''}`, async () => {
    const r = (await get(s, `/runs/${run.id}`)).body as { status: string; gateReason: string | null; steps: { node: string; status: string; errorMessage?: string }[] };
    if (r.status === 'failed') throw new Error(`run failed: ${r.steps.filter((x) => x.status === 'failed').map((x) => `${x.node}: ${x.errorMessage}`).join('; ')}`);
    return r.status === 'waiting' && r.gateReason && (!want || r.gateReason === want) ? r : null;
  }, 360_000);
  const first = await gate();
  let final = await prisma.mediaVersion.findFirstOrThrow({ where: { videoId: video.id }, orderBy: { version: 'desc' } });
  if (first.gateReason === 'qc_review') {
    // Tiny test renders can fail a check (e.g. loudness): override with a reason, as an editor would.
    expect((await post(s, `/versions/${final.id}/qc/override`, { reason: 'Tiny test render: the finding is expected.' })).status).toBeLessThan(300);
    await gate('client_approval');
    final = await prisma.mediaVersion.findUniqueOrThrow({ where: { id: final.id } });
  }
  const approval = await prisma.approval.findFirstOrThrow({ where: { mediaVersionId: final.id, status: { not: 'void' } } });
  expect((await prisma.video.findUniqueOrThrow({ where: { id: video.id } })).status).toBe('in_review');

  // QC passed → the next planner pass auto-approves; otherwise a team member approves in the app.
  await planner.tick(new Date());
  const decided = await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } });
  if (decided.status !== 'approved') {
    expect(final.qcStatus).not.toBe('pass'); // auto-approve only skips a video whose check did not pass
    expect((await post(s, `/approvals/${approval.id}/decision`, { decision: 'approve' })).status).toBe(200);
  } else {
    expect(decided.decidedByName).toBe('Auto-approve (quality check passed)');
  }

  // The run continues: the publish step books the post at the slot on the schedule's account.
  await until('the run to complete', async () => ((await get(s, `/runs/${run.id}`)).body.status === 'completed' ? true : null), 120_000);
  const booked = await prisma.post.findFirstOrThrow({ where: { videoId: video.id } });
  expect(booked).toMatchObject({ accountId: acc.id, platform: 'youtube' });
  if (Date.now() < slot.getTime() - 5_000) {
    expect(booked.status).toBe('scheduled');
    expect(booked.publishAt?.toISOString()).toBe(slot.toISOString());
    expect((await prisma.video.findUniqueOrThrow({ where: { id: video.id } })).status).toBe('scheduled');
  }

  // At the slot the publisher posts it to the simulated YouTube channel.
  const done = await until('the post to be published', async () => {
    const x = await prisma.post.findUniqueOrThrow({ where: { id: booked.id } });
    if (x.status === 'failed') throw new Error(`post failed: ${x.error}`);
    return x.status === 'published' ? x : null;
  }, Math.max(60_000, slot.getTime() - Date.now() + 90_000));
  expect(done.publishedAt!.getTime()).toBeGreaterThanOrEqual(slot.getTime() - 1000);
  expect(await prisma.simPlatformPost.count({ where: { platform: 'youtube', accountExternalId: acc.externalId, status: 'published' } })).toBe(1);
  await until('the video to be Published', async () => ((await prisma.video.findUniqueOrThrow({ where: { id: video.id } })).status === 'published' ? true : null), 10_000);
  // eslint-disable-next-line no-console
  console.log(`e2e: slot ${slot.toISOString()}, approved ${decided.status === 'approved' ? 'automatically' : 'by the team'}, published ${done.publishedAt!.toISOString()}`);
});
