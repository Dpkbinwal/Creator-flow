/**
 * SaaS plan, Phase C: plan enforcement as a soft block (402 PLAN_LIMIT with {resource, used, limit, plan, upgradeTo})
 * for new videos, clients, social accounts and seats; super-admin limit overrides; the past-due grace period; work
 * already running is never touched; and per-workspace fairness (maxConcurrentRuns) on the shared orchestration queue.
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
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.66.${ipSeq++}`;
jest.setTimeout(180_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
/** A verified owner of a new workspace on `plan` (active subscription for the current month). */
async function tenant(key: string, plan: 'free' | 'starter' | 'agency' = 'free', overrides?: object): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `Ent ${key}`, ...(overrides ? { limitOverrides: overrides } : {}) } });
  const now = Date.now();
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: plan, status: 'active', periodStart: new Date(now - DAY), periodEnd: new Date(now + 29 * DAY) } });
  const email = `e-${key}-${now}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `Ent ${key}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws.id, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

/** A client + project made directly (does not consume the client limit through the API). */
async function project(ws: string, clientId?: string) {
  const cid = clientId ?? (await prisma.client.create({ data: { workspaceId: ws, name: `C ${randomUUID().slice(0, 5)}` } })).id;
  const p = await prisma.project.create({ data: { workspaceId: ws, clientId: cid, title: `P ${randomUUID().slice(0, 5)}` } });
  return { clientId: cid, projectId: p.id };
}
const video = async (ws: string, projectId: string) =>
  prisma.mediaVersion.create({ data: { workspaceId: ws, projectId: projectId, videoId: await videoOf(prisma, projectId), version: 1, assetId: randomUUID(), sha256: 'x'.repeat(64), durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
/** Starts a quick fake run (or a hanging one), as the orchestration tests do. */
const run = (s: Session, projectId: string, hang = false) =>
  post(s, `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script'], simulate: { fakeMedia: true, ...(hang ? { hangNode: 'script' } : {}) } });
const stop = (s: Session, runId: string) => post(s, `/runs/${runId}/commands`, { command: 'stop' });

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

describe('soft block at 100% (402 PLAN_LIMIT)', () => {
  it('videos: the 4th project on Free is refused; re-running a counted project is fine; overrides lift it', async () => {
    const s = await tenant('videos');
    const counted: string[] = [];
    for (let i = 0; i < 3; i++) { const p = await project(s.workspaceId); await video(s.workspaceId, p.projectId); counted.push(p.projectId); }
    const fresh = await project(s.workspaceId);
    const r = await run(s, fresh.projectId);
    expect(r.status).toBe(402);
    expect(r.body.error).toMatchObject({ code: 'PLAN_LIMIT', details: { resource: 'video', used: 3, limit: 3, plan: 'free', upgradeTo: 'Starter' } });
    expect(r.body.error.message).toMatch(/Free plan includes 3 videos this period/);
    // A project already counted this period (a re-render, an edit) does not use up another video.
    const again = await run(s, counted[0]!);
    expect(again.status).toBe(201);
    await stop(s, again.body.runId);
    // Super-admin override: a higher limit, then unlimited.
    await prisma.workspace.update({ where: { id: s.workspaceId }, data: { limitOverrides: { videos: 4 } } });
    const ok = await run(s, fresh.projectId);
    expect(ok.status).toBe(201);
    await stop(s, ok.body.runId);
    await video(s.workspaceId, fresh.projectId);
    const p5 = await project(s.workspaceId);
    expect((await run(s, p5.projectId)).status).toBe(402);
    await prisma.workspace.update({ where: { id: s.workspaceId }, data: { limitOverrides: { videos: null } } });
    const unl = await run(s, p5.projectId);
    expect(unl.status).toBe(201);
    await stop(s, unl.body.runId);
  });

  it('clients: Free allows 1; the 2nd is refused with an upgrade suggestion; archived clients free the slot', async () => {
    const s = await tenant('clients');
    const c1 = await post(s, '/clients', { name: 'First', defaultPlatforms: ['youtube'] });
    expect(c1.status).toBe(201);
    const c2 = await post(s, '/clients', { name: 'Second', defaultPlatforms: ['youtube'] });
    expect(c2.status).toBe(402);
    expect(c2.body.error.details).toMatchObject({ resource: 'client', used: 1, limit: 1, upgradeTo: 'Starter' });
    await prisma.client.update({ where: { id: c1.body.id }, data: { archivedAt: new Date() } });
    expect((await post(s, '/clients', { name: 'Second', defaultPlatforms: ['youtube'] })).status).toBe(201);
  });

  it('social accounts: a new connection over the limit is refused; reconnecting an existing one is not', async () => {
    const s = await tenant('accounts');
    const { clientId } = await project(s.workspaceId);
    await prisma.socialAccount.create({ data: { workspaceId: s.workspaceId, clientId, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'YT', scopes: [], status: 'needs_reconnect' } });
    const fresh = await get(s, `/social-accounts/connect/instagram?clientId=${clientId}`);
    expect(fresh.status).toBe(402);
    expect(fresh.body.error.details).toMatchObject({ resource: 'social_account', used: 1, limit: 1 });
    const reconnect = await get(s, `/social-accounts/connect/youtube?clientId=${clientId}`);
    expect(reconnect.status).toBe(302);
  });

  it('seats: members + pending invites count; re-inviting the same email is not an extra seat', async () => {
    const s = await tenant('seats', 'free', { seats: 2 });
    const a = await post(s, '/team/invites', { email: `inv-a-${Date.now()}@test.local`, role: 'editor' });
    expect(a.status).toBe(201);
    const b = await post(s, '/team/invites', { email: `inv-b-${Date.now()}@test.local`, role: 'editor' });
    expect(b.status).toBe(402);
    expect(b.body.error.details).toMatchObject({ resource: 'seat', used: 2, limit: 2 });
    expect((await post(s, '/team/invites', { email: a.body.email, role: 'admin' })).status).toBe(201); // replaces its own invite
  });

  it('past due: new runs keep working during the 7-day grace, then are refused (resource past_due)', async () => {
    const s = await tenant('pastdue', 'agency');
    await prisma.subscription.update({ where: { workspaceId: s.workspaceId }, data: { status: 'past_due' } });
    const inv = await prisma.invoice.create({ data: { workspaceId: s.workspaceId, number: `T-${randomUUID().slice(0, 8)}`, kind: 'renewal', status: 'failed', planId: 'agency', periodStart: new Date(), periodEnd: new Date(Date.now() + 30 * DAY), subtotal: 249, total: 249, idempotencyKey: randomUUID(), issuedAt: new Date(Date.now() - 3 * DAY) } });
    const p = await project(s.workspaceId);
    const inGrace = await run(s, p.projectId);
    expect(inGrace.status).toBe(201);
    await stop(s, inGrace.body.runId);
    await prisma.invoice.update({ where: { id: inv.id }, data: { issuedAt: new Date(Date.now() - 8 * DAY) } });
    const late = await run(s, (await project(s.workspaceId)).projectId);
    expect(late.status).toBe(402);
    expect(late.body.error.details).toMatchObject({ resource: 'past_due', used: 8, limit: 7 });
    expect(late.body.error.message).toMatch(/overdue for 8 days/);
  });

  it('work already running is never stopped when the limit is reached', async () => {
    const s = await tenant('running');
    const p = await project(s.workspaceId);
    const r = await run(s, p.projectId, true);
    expect(r.status).toBe(201);
    for (let i = 0; i < 3; i++) await video(s.workspaceId, (await project(s.workspaceId)).projectId);
    expect((await run(s, (await project(s.workspaceId)).projectId)).status).toBe(402);
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: r.body.runId } })).status).toBe('running');
    await stop(s, r.body.runId);
  });
});

describe('fairness (maxConcurrentRuns per workspace)', () => {
  const runningRuns = async (ws: string) =>
    (await prisma.$queryRaw<{ run_id: string }[]>`SELECT DISTINCT run_id FROM workflow_steps WHERE workspace_id = ${ws}::uuid AND status = 'running'`).length;
  const stepStatus = async (runId: string) => (await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'script' } })).status;
  const until = async (fn: () => Promise<boolean>, ms = 20_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
    return false;
  };

  it('with a cap of 1, a second run waits until the first finishes; another workspace is not delayed', async () => {
    const a = await tenant('fair-a', 'agency', { maxConcurrentRuns: 1 });
    const b = await tenant('fair-b', 'agency');
    const r1 = (await run(a, (await project(a.workspaceId)).projectId, true)).body.runId;
    expect(await until(async () => (await stepStatus(r1)) === 'running')).toBe(true);
    const r2 = (await run(a, (await project(a.workspaceId)).projectId, true)).body.runId;
    // Another tenant starts promptly while A is at its cap.
    const rb = (await run(b, (await project(b.workspaceId)).projectId, true)).body.runId;
    expect(await until(async () => (await stepStatus(rb)) === 'running', 10_000)).toBe(true);
    // A never has more than 1 run executing, and r2 never runs while r1 does (one SQL snapshot of both steps, so no
    // race between two reads). The test watchdog may time r1's hanging step out, which frees the slot legitimately.
    const snap = async () => {
      const rows = await prisma.$queryRaw<{ run_id: string; status: string }[]>`
        SELECT run_id, status::text FROM workflow_steps WHERE run_id IN (${r1}::uuid, ${r2}::uuid) AND node = 'script'`;
      return { s1: rows.find((r) => r.run_id === r1)?.status, s2: rows.find((r) => r.run_id === r2)?.status };
    };
    let held = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 2_500) {
      const { s1, s2 } = await snap();
      if (s1 === 'running') { expect(s2).not.toBe('running'); held++; }
      expect(await runningRuns(a.workspaceId)).toBeLessThanOrEqual(1);
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(held).toBeGreaterThan(0); // r2 was observed waiting while r1 held the only slot
    // When the first run ends, the second one gets its turn.
    await stop(a, r1);
    expect(await until(async () => (await stepStatus(r2)) === 'running')).toBe(true);
    expect(await runningRuns(a.workspaceId)).toBeLessThanOrEqual(1);
    await stop(a, r2);
    await stop(b, rb);
  });
});

describe('docs/29 B6: limits hold under concurrent requests', () => {
  const until = async (fn: () => Promise<boolean>, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 200)); }
    return false;
  };
  it('videos: 5 runs started at once on a 2-video limit, before anything renders: exactly 2 start', async () => {
    const s = await tenant('race-v', 'agency', { videos: 2, maxConcurrentRuns: 10 });
    const projects = await Promise.all([1, 2, 3, 4, 5].map(() => project(s.workspaceId)));
    const res = await Promise.all(projects.map((p) => run(s, p.projectId, true)));
    const ok = res.filter((r) => r.status === 201 || r.status === 200);
    expect(ok).toHaveLength(2);
    expect(res.filter((r) => r.status === 402)).toHaveLength(3);
    expect(res.find((r) => r.status === 402)!.body.error.details).toMatchObject({ resource: 'video', used: 2, limit: 2 });
    // Active runs count without any render; stopping one gives its slot back (a failed or stopped run used nothing).
    await stop(s, ok[0]!.body.runId);
    expect(await until(async () => (await run(s, projects[4]!.projectId, true)).status !== 402, 5_000)).toBe(true);
    for (const r of await prisma.workflowRun.findMany({ where: { workspaceId: s.workspaceId, status: { in: ['running', 'waiting', 'paused'] } } })) await stop(s, r.id);
  });

  it('clients: 4 created at once on a 1-client limit: exactly 1 is created', async () => {
    const s = await tenant('race-c', 'agency', { clients: 1 });
    const res = await Promise.all([1, 2, 3, 4].map((i) => post(s, '/clients', { name: `Race ${i}` })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(res.filter((r) => r.status === 402)).toHaveLength(3);
    expect(await prisma.client.count({ where: { workspaceId: s.workspaceId } })).toBe(1);
  });
});
