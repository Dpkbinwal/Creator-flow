/**
 * docs/35 batch 3 against the real app (simulated AI, real renders at test size, real S3 and Redis):
 * G11 client comments land on scenes, G13 the batch review link takes comments and shows live posts,
 * G21 a stopped run can be restarted keeping finished work, G22 estimates follow length and per-scene modes,
 * G24 run lists page on the server with filters and SQL totals, G27 account security (email, password,
 * sessions, leaving a workspace), G30 the help library by role, G38 projects made from an opportunity.
 * G28 (installation-wide launch checklist) is covered in launch.spec.ts.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { opportunityDefaults, sceneAt, type SceneSpan } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { estimateScenes } from '../src/modules/ai-gateway/internal/gateway.service';
import { hashPassword } from '../src/modules/auth/public';
import { IntelService } from '../src/modules/intel/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.37.${ipSeq++}`;
jest.setTimeout(480_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string; email: string }
interface Step { id: string; node: string; status: string; outputId?: string | null; errorMessage: string | null }
interface Run { id: string; status: string; gateReason: string | null; videoId: string; projectId: string; options?: { restartedFrom?: string }; steps: Step[] }

async function login(email: string, workspaceId: string, userId: string): Promise<Session> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId, email };
}
async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor', key: string): Promise<Session> {
  const user = await prisma.user.create({ data: { email: `g37-${key}-${randomUUID().slice(0, 8)}@test.local`, name: `${key} Person`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date(), lastWorkspaceId: workspaceId } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  return login(user.email, workspaceId, user.id);
}
async function workspace(key: string, role: 'owner' | 'admin' = 'admin') {
  const w = await prisma.workspace.create({ data: { name: `Gaps3 ${key}`, defaultVideoMode: 'cheap' } });
  return member(w.id, role, key);
}
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
  s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).set('X-Forwarded-For', nextIp()).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`).set('X-Forwarded-For', nextIp());
const reviewer = (token: string) => ({
  view: () => request(app.getHttpServer()).get(`${API}/review`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()),
  comment: (body: object) => request(app.getHttpServer()).post(`${API}/review/comments`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()).send(body),
});
const batch = (token: string) => ({
  view: () => request(app.getHttpServer()).get(`${API}/review/batch`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()),
  post: (p: string, body: object) => request(app.getHttpServer()).post(`${API}/review/batch${p}`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()).send(body),
});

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
const mid = (s: SceneSpan) => Math.round((s.startMs + s.endMs) / 2);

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

describe('one video through review, then stopped and restarted', () => {
  let s: Session;
  let run: Run;
  let projectId: string;
  let clientId: string;

  beforeAll(async () => {
    s = await workspace('review');
    const c = await send(s, 'post', '/clients', { name: `Brewline ${randomUUID().slice(0, 6)}`, defaultPlatforms: ['youtube'] });
    expect(c.status).toBe(201);
    clientId = c.body.id;
    const p = await send(s, 'post', '/projects', { clientId, title: `Cafe tools ${randomUUID().slice(0, 4)}`, targetSeconds: 15, videoMode: 'cheap' });
    projectId = p.body.id;
    const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'], topic: 'Three AI tools for cafés', targetSeconds: 15 });
    expect(r.status).toBe(201);
    run = await waitRun(s, r.body.runId, atClient);
    expect(run.status).toBe('waiting');
  });

  it('G11: a client comment carries the scene it was made on; the portal and the team view get the scene timeline', async () => {
    const v = await prisma.mediaVersion.findFirstOrThrow({ where: { videoId: run.videoId, master: true }, orderBy: { version: 'desc' } });
    const sent = await send(s, 'post', `/versions/${v.id}/approvals`, {});
    expect(sent.status).toBe(201);
    const token = (sent.body.link.url as string).split('/review/')[1]!;
    const portal = await reviewer(token).view();
    expect(portal.status).toBe(200);
    const scenes = portal.body.scenes as SceneSpan[];
    expect(scenes.length).toBeGreaterThanOrEqual(3);
    expect(scenes.map((x) => x.sceneNo)).toEqual(scenes.map((_, i) => i + 1));

    const at = mid(scenes[1]!);
    expect((await reviewer(token).comment({ atMs: at, body: 'Swap this shot', authorName: 'Dana' })).status).toBe(201);
    const again = await reviewer(token).view();
    const c = (again.body.comments as { body: string; sceneNo?: number }[]).find((x) => x.body === 'Swap this shot');
    expect(c?.sceneNo).toBe(2);
    expect(sceneAt(scenes, at)).toBe(2);

    const team = await get(s, `/approvals/${sent.body.approval.id}`);
    expect(team.status).toBe(200);
    expect(team.body.scenes).toHaveLength(scenes.length);
    expect((team.body.comments as { body: string; sceneNo?: number }[]).find((x) => x.body === 'Swap this shot')?.sceneNo).toBe(2);
  });

  it('G13: the batch link shows scenes and comments, takes a comment on one video, and lists its posts', async () => {
    const link = await send(s, 'post', `/projects/${projectId}/review-links`, {});
    expect(link.status).toBe(201);
    const token = (link.body.url as string).split('/review/batch/')[1]!;
    const v = await batch(token).view();
    expect(v.status).toBe(200);
    const item = (v.body.items as { approval: { id: string; scenes: SceneSpan[]; comments: { body: string }[] } | null; posts: unknown[] }[]).find((i) => i.approval);
    expect(item?.approval?.scenes.length).toBeGreaterThanOrEqual(3);
    expect(item?.approval?.comments.map((x) => x.body)).toContain('Swap this shot');
    expect(item?.posts).toEqual([]);

    const at = mid(item!.approval!.scenes[0]!);
    expect((await batch(token).post(`/approvals/${item!.approval!.id}/comments`, { atMs: at, body: 'Brighter please', authorName: 'Priya' })).status).toBe(201);
    expect((await batch(token).post(`/approvals/${randomUUID()}/comments`, { atMs: 0, body: 'x', authorName: 'Priya' })).status).toBe(404);
    const after = await batch(token).view();
    const mine = after.body.items.find((i: { approval: { id: string } | null }) => i.approval?.id === item!.approval!.id);
    expect(mine.approval.comments.find((x: { body: string }) => x.body === 'Brighter please')).toMatchObject({ authorName: 'Priya', sceneNo: 1 });
    const row = await prisma.reviewComment.findFirstOrThrow({ where: { approvalId: item!.approval!.id, body: 'Brighter please' } });
    expect(row.authorKind).toBe('client');
  });

  it('G22: the estimate follows the storyboard, or the length asked for', async () => {
    const nodes = 'script,story,voice,image,video,edit';
    const board = await get(s, `/runs/estimate?nodes=${nodes}&projectId=${projectId}&videoMode=cheap`);
    expect(board.status).toBe(200);
    const sb = await prisma.storyboard.findFirstOrThrow({ where: { videoId: run.videoId }, orderBy: { createdAt: 'desc' }, include: { scenes: true } });
    expect(board.body.scenes).toBe(sb.scenes.length);

    // Premium: clips are priced per second (Cheap is free on the simulated routes)
    const short = await get(s, `/runs/estimate?nodes=${nodes}&videoMode=premium&targetSeconds=30`);
    const long = await get(s, `/runs/estimate?nodes=${nodes}&videoMode=premium&targetSeconds=120`);
    expect([short.body.scenes, short.body.seconds]).toEqual([4, 30]);
    expect([long.body.scenes, long.body.seconds]).toEqual([12, 120]);
    expect(long.body.costUsd).toBeGreaterThan(short.body.costUsd);
    expect((await get(s, `/runs/estimate?nodes=${nodes}&targetSeconds=5`)).status).toBe(400);
  });

  it('G24: run lists page by cursor and filter on the server; totals come from SQL', async () => {
    // a second, finished run in another project so there is something to page over
    const p2 = await send(s, 'post', '/projects', { clientId, title: 'Second project', targetSeconds: 15 });
    const r2 = await send(s, 'post', `/projects/${p2.body.id}/runs`, { templateKey: 'custom', nodes: ['script'], topic: 'Latte art in 15 seconds' });
    await waitRun(s, r2.body.runId, (r) => ['completed', 'failed'].includes(r.status));

    const first = await get(s, '/runs?limit=1');
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await get(s, `/runs?limit=1&cursor=${first.body.nextCursor}`);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.items[0].id).not.toBe(first.body.items[0].id);

    expect((await get(s, '/runs?status=active')).body.items.map((r: { id: string }) => r.id)).toEqual([run.id]);
    expect((await get(s, `/runs?projectId=${p2.body.id}`)).body.items.map((r: { id: string }) => r.id)).toEqual([r2.body.runId]);
    expect((await get(s, '/runs?q=second')).body.items.map((r: { id: string }) => r.id)).toEqual([r2.body.runId]);
    expect((await get(s, `/runs?clientId=${clientId}`)).body.items).toHaveLength(2);

    const stats = await get(s, '/runs/stats');
    expect(stats.status).toBe(200);
    expect(stats.body).toMatchObject({ runs: 2, live: 1 });
    expect(stats.body.byProject).toHaveLength(2);
    expect(typeof stats.body.spendUsd).toBe('number');
    expect((await get(s, `/runs/stats?projectId=${projectId}`)).body.runs).toBe(1);
  });

  it('G21: a stopped run says so on step commands, and Restart keeps every finished step', async () => {
    const failed = await prisma.workflowRun.create({ data: { workspaceId: s.workspaceId, projectId, videoId: run.videoId, status: 'failed', templateKey: 'custom', runMode: 'hybrid', videoMode: 'cheap', options: {}, createdBy: s.userId, finishedAt: new Date() } });
    const r = await send(s, 'post', `/runs/${failed.id}/restart`);
    expect([r.status, r.body.error.message]).toEqual([409, 'This run failed: retry or skip the failed step instead.']);
    await prisma.workflowRun.delete({ where: { id: failed.id } });
    expect((await send(s, 'post', `/runs/${run.id}/restart`)).status).toBe(409); // still waiting, not stopped

    expect((await send(s, 'post', `/runs/${run.id}/commands`, { command: 'stop' })).status).toBe(201);
    const blocked = await send(s, 'post', `/runs/${run.id}/steps/script/commands`, { command: 'regenerate' });
    expect([blocked.status, blocked.body.error.message]).toEqual([409, 'This run was stopped. Restart it to continue: finished steps are kept.']);

    const old = (await get(s, `/runs/${run.id}`)).body as Run;
    const restarted = await send(s, 'post', `/runs/${run.id}/restart`);
    expect(restarted.status).toBe(201);
    expect(restarted.body).toMatchObject({ videoId: run.videoId, restartedFrom: run.id });
    const fresh = await waitRun(s, restarted.body.runId, atClient);
    expect(fresh.status).toBe('waiting');
    expect(fresh.options?.restartedFrom).toBe(run.id);
    for (const node of ['script', 'story', 'voice', 'edit']) {
      const was = old.steps.find((x) => x.node === node)!;
      const now = fresh.steps.find((x) => x.node === node)!;
      expect([node, now.status, now.outputId]).toEqual([node, 'succeeded', was.outputId]);
    }
    const ev = await prisma.stepEvent.findFirst({ where: { runId: fresh.id, message: { startsWith: 'Restarted from a stopped run' } } });
    expect(ev?.message).toMatch(/finished steps kept/);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'run.restart', targetId: fresh.id } });
    expect((audit.after as { restartedFrom?: string }).restartedFrom).toBe(run.id);
    expect((await send(s, 'post', `/runs/${run.id}/restart`)).status).toBe(409); // one active run per video
  });
});

describe('G22: per-scene modes in the estimate', () => {
  it('prices each scene in its own mode and length; a scene with its own picture skips the image', () => {
    const scenes = estimateScenes('cheap', 60, [
      { durationMs: 4000, videoModeOverride: null, assetId: null },
      { durationMs: 6000, videoModeOverride: 'premium', assetId: null },
      { durationMs: 5000, videoModeOverride: null, assetId: randomUUID() },
    ]);
    expect(scenes).toEqual([
      { mode: 'cheap', seconds: 4, asset: false },
      { mode: 'premium', seconds: 6, asset: false },
      { mode: 'cheap', seconds: 5, asset: true },
    ]);
    expect(estimateScenes('motion', 15)).toHaveLength(3);
    expect(estimateScenes('cheap', 180)).toHaveLength(12);
  });
});

describe('G27: account security', () => {
  it('changing the password needs the current one, keeps this device and signs out the others', async () => {
    const s = await workspace('pw');
    const other = await login(s.email, s.workspaceId, s.userId);
    const wrong = await send(s, 'post', '/me/password', { currentPassword: 'not it', newPassword: 'another long password 1' });
    expect([wrong.status, wrong.body.error.message]).toEqual([403, 'Your current password is incorrect.']);
    expect((await send(s, 'post', '/me/password', { currentPassword: PW, newPassword: 'short' })).status).toBe(400);

    const ok = await send(s, 'post', '/me/password', { currentPassword: PW, newPassword: 'another long password 1' });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, signedOut: 1 });
    expect((await get(s, '/me')).status).toBe(200);
    expect((await get(other, '/me')).status).toBe(401);
    expect(await prisma.outboundMessage.count({ where: { to: s.email, kind: 'auth.password_changed' } })).toBe(1);
    const relog = await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: s.email, password: 'another long password 1' });
    expect(relog.status).toBe(200);
  });

  it('a new sign-in email changes only after the link sent to it is clicked; the old address is told', async () => {
    const s = await workspace('mail');
    const taken = await workspace('taken');
    expect((await send(s, 'post', '/me/email', { newEmail: taken.email, password: PW })).status).toBe(409);
    expect((await send(s, 'post', '/me/email', { newEmail: s.email, password: PW })).status).toBe(409);
    expect((await send(s, 'post', '/me/email', { newEmail: 'x@test.local', password: 'wrong' })).status).toBe(403);

    const next = `g37-new-${randomUUID().slice(0, 8)}@test.local`;
    const r = await send(s, 'post', '/me/email', { newEmail: next.toUpperCase(), password: PW });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ sent: true, newEmail: next });
    expect(r.body.devLink).toMatch(/\/verify-email\?token=/);
    const msg = await prisma.outboundMessage.findFirstOrThrow({ where: { to: next, kind: 'auth.change_email' } });
    const token = decodeURIComponent((r.body.devLink as string).split('token=')[1]!);
    expect(msg.body).not.toContain(token);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: s.userId } })).email).toBe(s.email); // not yet

    const v = await request(app.getHttpServer()).post(`${API}/auth/verify-email`).set('X-Forwarded-For', nextIp()).send({ token });
    expect(v.status).toBe(200);
    expect(v.body).toEqual({ verified: true, emailChanged: true, email: next });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: s.userId } })).email).toBe(next);
    expect(await prisma.outboundMessage.count({ where: { to: s.email, kind: 'auth.email_changed' } })).toBe(1);
    expect((await request(app.getHttpServer()).post(`${API}/auth/verify-email`).set('X-Forwarded-For', nextIp()).send({ token })).status).toBe(410); // single use
    expect((await get(s, '/me')).body.email).toBe(next);
  });

  it('lists sessions with this device marked; signs out one or all the others, never this one', async () => {
    const s = await workspace('sess');
    const b = await login(s.email, s.workspaceId, s.userId);
    const c = await login(s.email, s.workspaceId, s.userId);
    const list = await get(s, '/me/sessions');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(3);
    const current = list.body.filter((x: { current: boolean }) => x.current);
    expect(current).toHaveLength(1);
    expect((await send(s, 'delete', `/me/sessions/${current[0].id}`)).status).toBe(409);

    const bId = (await get(b, '/me/sessions')).body.find((x: { current: boolean }) => x.current).id;
    expect((await send(s, 'delete', `/me/sessions/${bId}`)).status).toBe(200);
    expect((await get(b, '/me')).status).toBe(401);
    expect((await send(s, 'delete', `/me/sessions/${bId}`)).status).toBe(404);

    const out = await send(s, 'post', '/me/sessions/revoke-others');
    expect(out.body).toEqual({ revoked: 1 });
    expect((await get(c, '/me')).status).toBe(401);
    expect((await get(s, '/me/sessions')).body).toHaveLength(1);
  });

  it('leaving a workspace: not the only owner, not the last workspace; the session moves to another one', async () => {
    const owner = await workspace('leave-owner', 'owner');
    const solo = await send(owner, 'post', '/me/leave-workspace');
    expect(solo.status).toBe(409);
    expect(solo.body.error.message).toMatch(/only workspace/);
    const second = await prisma.workspace.create({ data: { name: 'Gaps3 other' } });
    await prisma.workspaceMember.create({ data: { workspaceId: second.id, userId: owner.userId, role: 'editor' } });
    const sole = await send(owner, 'post', '/me/leave-workspace');
    expect([sole.status, sole.body.error.message]).toEqual([409, 'You are the only owner. Transfer ownership to someone else first (Settings → Team).']);

    const ed = await member(owner.workspaceId, 'editor', 'leaver');
    await prisma.workspaceMember.create({ data: { workspaceId: second.id, userId: ed.userId, role: 'editor' } });
    const otherDevice = await login(ed.email, owner.workspaceId, ed.userId);
    const left = await send(ed, 'post', '/me/leave-workspace');
    expect(left.status).toBe(200);
    expect(left.body.workspace.id).toBe(second.id);
    expect(left.body.workspaces.map((w: { id: string }) => w.id)).toEqual([second.id]);
    expect(await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: owner.workspaceId, userId: ed.userId } } })).toBeNull();
    expect((await get(otherDevice, '/me')).status).toBe(401);
    // the session's CSRF token rotated with the switch
    expect((await ed.agent.get(`${API}/me`)).body.workspace.id).toBe(second.id);
    expect(await prisma.auditLog.count({ where: { workspaceId: owner.workspaceId, action: 'team.leave', targetId: ed.userId } })).toBe(1);
  });
});

describe('G30: help library', () => {
  it('editors see what they can do; admins also see admin articles; search ranks the best match first', async () => {
    const admin = await workspace('help');
    const editor = await member(admin.workspaceId, 'editor', 'help-ed');
    const ed = await get(editor, '/assistant/help');
    expect(ed.status).toBe(200);
    expect(ed.body.items.length).toBeGreaterThan(8);
    expect(ed.body.items.every((a: { adminOnly: boolean }) => !a.adminOnly)).toBe(true);
    expect(ed.body.items.map((a: { id: string }) => a.id)).not.toContain('ai-budgets-caps');
    const ad = await get(admin, '/assistant/help');
    expect(ad.body.items.map((a: { id: string }) => a.id)).toContain('ai-budgets-caps');
    expect(ad.body.items.every((a: { topic: string }) => a.topic && a.topic !== 'More')).toBe(true);
    const q = await get(editor, '/assistant/help?q=change my password');
    expect(q.body.items[0].id).toBe('account-security');
  });
});

describe('G38: a project made from an opportunity', () => {
  it('fills length, platforms, topic and a brief from it, remembers it, marks it used; research reads its passages', async () => {
    const s = await workspace('opp');
    const c = await send(s, 'post', '/clients', { name: `Roastery ${randomUUID().slice(0, 4)}`, defaultPlatforms: ['youtube'] });
    const c2 = await send(s, 'post', '/clients', { name: `Other ${randomUUID().slice(0, 4)}` });
    const opp = await prisma.intelOpportunity.create({
      data: {
        workspaceId: s.workspaceId, clientId: c.body.id, clusterKey: `k-${randomUUID()}`, title: 'Cold brew at home', angle: 'Cafés sell it for 4x what it costs',
        hooks: [{ type: 'question', text: 'Why is cold brew so expensive?' }], format: 'explainer', lengthS: 45, platform: 'instagram',
        score: 80, relevance: 0.8, velocity: 0.5, novelty: 0.5, prior: 1, mentions: 3, sources: 2, itemIds: [],
        citations: [{ itemId: randomUUID(), chunkId: null, url: 'https://example.test/cold-brew', title: 'Cold brew guide', quote: 'Cold brew steeps for 12 hours.', publishedAt: null }],
      },
    });
    expect((await send(s, 'post', '/projects', { clientId: c2.body.id, title: 'Wrong client', opportunityId: opp.id })).status).toBe(404);

    const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Cold brew', opportunityId: opp.id });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ targetSeconds: 45, platforms: ['instagram'], topic: 'Cold brew at home', opportunityId: opp.id });
    expect(p.body.brief).toContain('Angle: Cafés sell it for 4x what it costs');
    expect(p.body.brief).toContain('- Why is cold brew so expensive?');
    expect(p.body.brief).toContain('https://example.test/cold-brew');
    expect(p.body.brief).toBe(opportunityDefaults({ ...opp, lengthSeconds: opp.lengthS }).brief); // the form shows the same
    expect((await prisma.intelOpportunity.findUniqueOrThrow({ where: { id: opp.id } })).status).toBe('used');

    const own = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Own length', opportunityId: opp.id, targetSeconds: 30, platforms: ['youtube'], brief: 'Mine' });
    expect(own.body).toMatchObject({ targetSeconds: 30, platforms: ['youtube'], brief: 'Mine' });
    expect((await send(s, 'patch', `/projects/${p.body.id}`, { opportunityId: opp.id })).status).toBe(400); // set once, at creation

    const passages = await app.get(IntelService).opportunityPassages(c.body.id, opp.id);
    expect(passages).toEqual([expect.objectContaining({ url: 'https://example.test/cold-brew', text: 'Cold brew steeps for 12 hours.', title: 'Cold brew guide' })]);
    expect(await app.get(IntelService).opportunityPassages(c2.body.id, opp.id)).toEqual([]);
  });
});
