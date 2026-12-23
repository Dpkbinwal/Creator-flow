/**
 * Phase 6 — client approval portal against the real app (real renders at test size, real S3, real Redis):
 * TC-APR-01..04, E2E-05 at the API level (comment at a timestamp → request changes → re-render → approve the new
 * version → the run continues), void-on-new-version (FR-APR-05), link revocation/expiry, token scope, rate limit,
 * audit of client decisions, and tenant isolation.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.66.${ipSeq++}`;
jest.setTimeout(300_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Step { id: string; node: string; status: string; gateReason: string | null; errorMessage: string | null; tasks: { sceneNo: number; status: string }[] }
interface Run { id: string; status: string; gateReason: string | null; steps: Step[] }

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Review ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `r-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Rae', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id, userId: user.id };
}
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
/** The portal: no cookies at all, only the review token. */
const portal = (token: string | null) => ({
  get: (url = '') => { const r = request(app.getHttpServer()).get(`${API}/review${url}`).set('X-Forwarded-For', nextIp()); return token ? r.set('Authorization', `Review ${token}`) : r; },
  post: (url: string, body: object) => request(app.getHttpServer()).post(`${API}/review${url}`).set('X-Forwarded-For', nextIp()).set('Authorization', `Review ${token}`).send(body),
});
const tokenOf = (url: string) => url.split('/review/')[1]!;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 240_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (pred(last!)) return last!;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout; last: ${last?.status}/${last?.gateReason} ${last?.steps.map((x) => `${x.node}:${x.status}${x.errorMessage ? `(${x.errorMessage.slice(0, 120)})` : ''}`).join(' ')}`);
}
const waitingForClient = (r: Run) => r.status === 'failed' || (r.status === 'waiting' && r.gateReason === 'client_approval');

async function project(s: Session) {
  const c = await send(s, 'post', '/clients', { name: `Brewline ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube', 'instagram'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Cafe tools', targetSeconds: 15, videoMode: 'cheap' });
  expect(p.status).toBe(201);
  return p.body.id as string;
}
const NODES = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'];
async function startRun(s: Session, projectId: string) {
  const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: NODES, topic: 'Three AI tools for cafés', targetSeconds: 15 });
  expect(r.status).toBe(201);
  return r.body.runId as string;
}
const latestVersion = (projectId: string) => prisma.mediaVersion.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } });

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

describe('E2E-05: client review, request changes, approve the new version', () => {
  let s: Session;
  let projectId: string;
  let runId: string;
  let v1: { id: string; sha256: string; version: number };
  let token1: string;

  beforeAll(async () => {
    s = await workspace('e2e05');
    projectId = await project(s);
    runId = await startRun(s, projectId);
    const r = await waitRun(s, runId, waitingForClient);
    expect(r.status).toBe('waiting');
    v1 = await latestVersion(projectId);
  });

  it('the Client approval step opens a pending approval bound to the rendered version and its SHA-256', async () => {
    const q = await get(s, '/approvals');
    expect(q.status).toBe(200);
    expect(q.body.items).toHaveLength(1);
    const a = q.body.items[0];
    expect(a).toMatchObject({ status: 'pending', projectId, mediaVersionId: v1.id, version: 1, sha256: v1.sha256, runId, links: [] });
    const run = (await get(s, `/runs/${runId}`)).body as Run;
    expect(run.steps.find((x) => x.node === 'approval')!.status).toBe('waiting_gate');
    const dash = (await get(s, '/dashboard')).body;
    expect(dash.awaitingApproval.count).toBe(1);
  });

  it('FR-APR-01: send for review returns a one-time link; only the token hash is stored; email is honest about not sending', async () => {
    const due = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const r = await send(s, 'post', `/versions/${v1.id}/approvals`, { dueAt: due, message: 'Please check the hook', clientEmail: 'owner@brewline.test' });
    expect(r.status).toBe(201);
    expect(r.body.link.url).toMatch(/\/review\/[A-Za-z0-9_-]{43}$/);
    expect(r.body.emailed).toBe(false);
    expect(r.body.emailNote).toMatch(/not set up/i);
    expect(r.body.approval).toMatchObject({ status: 'pending', message: 'Please check the hook', clientEmail: 'owner@brewline.test', dueAt: due });
    token1 = tokenOf(r.body.link.url);
    const rows = await prisma.reviewLink.findMany({ where: { approval: { projectId } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(sha(token1));
    expect(JSON.stringify(rows)).not.toContain(token1);
  });

  it('FR-APR-02: the portal shows the video, captions, platforms and history, with no session', async () => {
    const r = await portal(token1).get();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'pending', version: 1, sha256: v1.sha256, clientName: expect.stringMatching(/^Brewline/), projectTitle: 'Cafe tools', message: 'Please check the hook' });
    expect(r.body.videoUrl).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):9000\//); // the storage origin (S3_ENDPOINT)
    expect(r.body.captions.length).toBeGreaterThan(0);
    expect(r.body.captions[0]).toEqual({ startMs: expect.any(Number), endMs: expect.any(Number), text: expect.any(String) });
    expect(r.body.platforms).toEqual(['youtube', 'instagram']);
    expect(r.body.history).toEqual([expect.objectContaining({ version: 1, current: true, status: 'pending' })]);
    // The video plays from the signed URL.
    const u = new URL(r.body.videoUrl);
    const head = await fetch(u, { headers: { Range: 'bytes=0-15' } });
    expect([200, 206]).toContain(head.status);
  });

  it('TC-APR-03 (shape): no token, a malformed token or an unknown token → 401 REVIEW_LINK_INVALID', async () => {
    for (const t of [null, 'short', 'x'.repeat(43)]) {
      const r = await portal(t).get();
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('REVIEW_LINK_INVALID');
    }
    // A team session alone does not open the portal.
    expect((await s.agent.get(`${API}/review`)).status).toBe(401);
  });

  it('TC-APR-04: the token reads only its own version', async () => {
    expect((await portal(token1).get('/versions/1')).status).toBe(200);
    expect((await portal(token1).get('/versions/2')).status).toBe(404);
  });

  it('FR-APR-03: the client comments at a timestamp; the team replies and resolves', async () => {
    const c = await portal(token1).post('/comments', { atMs: 1200, body: 'Make the hook text bigger', authorName: 'Maya (Brewline)' });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ atMs: 1200, authorKind: 'client', authorName: 'Maya (Brewline)', isDecision: false });
    const approvalId = (await get(s, '/approvals')).body.items[0].id;
    const reply = await send(s, 'post', `/approvals/${approvalId}/comments`, { atMs: 1200, body: 'On it', parentId: c.body.id });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ authorKind: 'team', authorName: 'Rae', parentId: c.body.id });
    const res = await send(s, 'post', `/approvals/${approvalId}/comments/${reply.body.id}/resolve`);
    expect(res.status).toBe(200);
    expect(res.body.resolvedAt).toBeTruthy();
    const detail = (await get(s, `/approvals/${approvalId}`)).body;
    expect(detail.comments.map((x: { body: string }) => x.body)).toEqual(['Make the hook text bigger', 'On it']);
    expect(detail.commentCount).toBe(2);
    expect(detail.openCommentCount).toBe(1);
    expect((await portal(token1).get()).body.comments).toHaveLength(2);
  });

  it('FR-APR-04: request changes needs a comment; it moves the run to "changes requested" and is audited with the IP', async () => {
    const bad = await portal(token1).post('/decision', { decision: 'request_changes', authorName: 'Maya' });
    expect(bad.status).toBe(400);
    const r = await portal(token1).post('/decision', { decision: 'request_changes', comment: 'Hook text too small; use the brand orange', atMs: 1500, authorName: 'Maya (Brewline)' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'changes_requested', decidedByName: 'Maya (Brewline)', decisionComment: 'Hook text too small; use the brand orange' });
    expect(r.body.comments.find((c: { isDecision: boolean }) => c.isDecision)).toMatchObject({ atMs: 1500, authorKind: 'client' });
    const run = await waitRun(s, runId, (x) => x.gateReason === 'changes_requested');
    expect(run.status).toBe('waiting');
    expect(run.steps.find((x) => x.node === 'approval')!.gateReason).toBe('changes_requested');
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: s.workspaceId, action: 'approval.request_changes' } });
    expect(audit).toMatchObject({ actorKind: 'client' });
    expect(audit!.ip).toBeTruthy();
    expect((await portal(token1).post('/decision', { decision: 'request_changes', comment: 'again please', authorName: 'Maya' })).status).toBe(409);
  });

  let token2: string;
  it('FR-APR-05 / TC-APR-02: re-rendering voids the old approval; the run waits for the client again on v2', async () => {
    const regen = await send(s, 'post', `/runs/${runId}/steps/edit/commands`, { command: 'regenerate' });
    expect(regen.status).toBe(201);
    const run = await waitRun(s, runId, (x) => waitingForClient(x) && x.steps.find((y) => y.node === 'approval')!.status === 'waiting_gate' && x.steps.find((y) => y.node === 'edit')!.status === 'succeeded');
    expect(run.status).toBe('waiting');
    const v2 = await latestVersion(projectId);
    expect(v2.version).toBe(2);
    const all = (await get(s, `/approvals?status=all&projectId=${projectId}`)).body.items as { status: string; version: number; newerVersion: number | null }[];
    expect(all.map((x) => [x.version, x.status]).sort()).toEqual([[1, 'void'], [2, 'pending']]);
    expect(all.find((x) => x.version === 1)!.newerVersion).toBe(2);
    // The old link now explains that the version was replaced, and refuses decisions and comments.
    const old = await portal(token1).get();
    expect(old.status).toBe(200);
    expect(old.body).toMatchObject({ status: 'void', newerVersion: 2 });
    expect((await portal(token1).post('/decision', { decision: 'approve', authorName: 'Maya' })).status).toBe(409);
    expect((await portal(token1).post('/comments', { atMs: 0, body: 'hello?', authorName: 'Maya' })).status).toBe(409);
    // Sending the replaced version is refused.
    expect((await send(s, 'post', `/versions/${v1.id}/approvals`, {})).status).toBe(409);
    const sent = await send(s, 'post', `/versions/${v2.id}/approvals`, { message: 'Bigger hook, brand orange' });
    expect(sent.status).toBe(201);
    token2 = tokenOf(sent.body.link.url);
    // docs/35 G12: the new link opens the earlier reviewed version read-only (to compare); the old link cannot see v2.
    const v1view = await portal(token2).get('/versions/1');
    expect(v1view.status).toBe(200);
    expect(v1view.body).toMatchObject({ version: 1, readOnly: true });
    expect((await portal(token1).get('/versions/2')).status).toBe(404);
    expect((await portal(token2).get('/versions/3')).status).toBe(404);
  });

  it('TC-APR-01: approving v2 binds the approval to its SHA-256, and the run continues to completion', async () => {
    const v2 = await latestVersion(projectId);
    const r = await portal(token2).post('/decision', { decision: 'approve', authorName: 'Maya (Brewline)' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'approved', version: 2, sha256: v2.sha256, decidedByName: 'Maya (Brewline)' });
    const a = await prisma.approval.findFirstOrThrow({ where: { mediaVersionId: v2.id, status: 'approved' } });
    expect(a.sha256).toBe(v2.sha256);
    const run = await waitRun(s, runId, (x) => x.status === 'completed' || x.status === 'failed');
    expect(run.status).toBe('completed');
    expect((await portal(token2).post('/decision', { decision: 'approve', authorName: 'Maya' })).status).toBe(409);
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: s.workspaceId, action: 'approval.approve' } });
    expect(audit).toMatchObject({ actorKind: 'client' });
    const q = (await get(s, '/approvals?status=approved')).body.items;
    expect(q).toHaveLength(1);
    expect((await get(s, '/dashboard')).body.awaitingApproval.count).toBe(0);
  });

  it('TC-APR-02: re-rendering after approval voids the approval; the new version is pending', async () => {
    const regen = await send(s, 'post', `/runs/${runId}/steps/edit/commands`, { command: 'regenerate' });
    expect(regen.status).toBe(201);
    await waitRun(s, runId, (x) => waitingForClient(x) && x.steps.find((y) => y.node === 'edit')!.status === 'succeeded');
    const all = (await get(s, `/approvals?status=all&projectId=${projectId}`)).body.items as { status: string; version: number }[];
    expect(all.map((x) => [x.version, x.status]).sort()).toEqual([[1, 'void'], [2, 'void'], [3, 'pending']]);
    expect((await portal(token2).get()).body).toMatchObject({ status: 'void', newerVersion: 3 });
  });
});

describe('links: revoke, expiry, isolation, rate limit', () => {
  let s: Session;
  let other: Session;
  let versionId: string;
  let approvalId: string;
  beforeAll(async () => {
    s = await workspace('links');
    other = await workspace('other');
    const projectId = await project(s);
    const runId = await startRun(s, projectId);
    await waitRun(s, runId, waitingForClient);
    versionId = (await latestVersion(projectId)).id;
  });

  it('TC-APR-03: a revoked link → 401; an expired link → 401', async () => {
    const a = await send(s, 'post', `/versions/${versionId}/approvals`, {});
    approvalId = a.body.approval.id;
    const t = tokenOf(a.body.link.url);
    expect((await portal(t).get()).status).toBe(200);
    const rv = await send(s, 'delete', `/review-links/${a.body.link.id}`);
    expect(rv.status).toBe(200);
    expect(rv.body.status).toBe('revoked');
    const r1 = await portal(t).get();
    expect(r1.status).toBe(401);
    expect(r1.body.error.code).toBe('REVIEW_LINK_INVALID');
    expect(await prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: 'review_link.revoke' } })).toBe(1);

    const b = await send(s, 'post', `/versions/${versionId}/approvals`, { expiresInDays: 1 });
    expect(b.body.approval.id).toBe(approvalId); // same live approval, a second link
    const t2 = tokenOf(b.body.link.url);
    await prisma.reviewLink.update({ where: { id: b.body.link.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await portal(t2).get()).status).toBe(401);
    const detail = (await get(s, `/approvals/${approvalId}`)).body;
    expect(detail.links.map((l: { status: string }) => l.status).sort()).toEqual(['expired', 'revoked']);
  });

  it('another workspace can not see, comment on or revoke anything (404)', async () => {
    expect((await get(other, `/approvals/${approvalId}`)).status).toBe(404);
    expect((await get(other, '/approvals')).body.items).toHaveLength(0);
    expect((await send(other, 'post', `/versions/${versionId}/approvals`, {})).status).toBe(404);
    expect((await send(other, 'post', `/approvals/${approvalId}/comments`, { atMs: 0, body: 'hi' })).status).toBe(404);
    const link = await prisma.reviewLink.findFirstOrThrow({ where: { approvalId } });
    expect((await send(other, 'delete', `/review-links/${link.id}`)).status).toBe(404);
  });

  it('the portal is rate limited per token (60/min)', async () => {
    const a = await send(s, 'post', `/versions/${versionId}/approvals`, {});
    const t = tokenOf(a.body.link.url);
    const codes: number[] = [];
    for (let i = 0; i < 62; i++) codes.push((await portal(t).get()).status);
    expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
    expect(codes[61]).toBe(429);
  });
});
