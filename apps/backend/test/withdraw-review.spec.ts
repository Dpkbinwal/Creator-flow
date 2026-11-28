/**
 * Withdrawing a video from client review (real renders, S3, Redis): stopping the run closes the open approval and
 * revokes its review links; POST /videos/:id/withdraw stops the run, closes the review and cancels the video in one
 * step; the team and the client are told the video was withdrawn (not "replaced").
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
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
const nextIp = () => `10.${ipBase}.67.${ipSeq++}`;
jest.setTimeout(300_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Run { id: string; status: string; gateReason: string | null; videoId: string; steps: { node: string; status: string; errorMessage: string | null }[] }
interface Sent { runId: string; approvalId: string; token: string; videoId: string; projectId: string }

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Withdraw ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `wd-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Rae', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id, userId: user.id };
}
const send = (s: Session, method: 'post', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const portal = (token: string) => ({
  get: () => request(app.getHttpServer()).get(`${API}/review`).set('X-Forwarded-For', nextIp()).set('Authorization', `Review ${token}`),
  post: (url: string, body: object) => request(app.getHttpServer()).post(`${API}/review${url}`).set('X-Forwarded-For', nextIp()).set('Authorization', `Review ${token}`).send(body),
});
const tokenOf = (url: string) => url.split('/review/')[1]!;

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
const NODES = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'];

/** A run waiting at Client approval, sent for review: the approval, its one-time link token, the video. */
async function inReview(s: Session): Promise<Sent> {
  const c = await send(s, 'post', '/clients', { name: `Brewline ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Cafe tools', targetSeconds: 15, videoMode: 'cheap' });
  expect(p.status).toBe(201);
  const projectId = p.body.id as string;
  const start = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: NODES, topic: 'Three AI tools for cafés', targetSeconds: 15 });
  expect(start.status).toBe(201);
  const runId = start.body.runId as string;
  const run = await waitRun(s, runId, waitingForClient);
  expect(run.status).toBe('waiting');
  const v = await prisma.mediaVersion.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } });
  const r = await send(s, 'post', `/versions/${v.id}/approvals`, {});
  expect(r.status).toBe(201);
  const token = tokenOf(r.body.link.url);
  expect((await portal(token).get()).status).toBe(200);
  return { runId, approvalId: r.body.approval.id, token, videoId: run.videoId, projectId };
}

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

describe('withdraw a video from client review', () => {
  let s: Session;
  beforeAll(async () => { s = await workspace('main'); });

  it('stopping the run voids the open approval, revokes its link, and says "withdrawn"', async () => {
    const x = await inReview(s);
    expect((await send(s, 'post', `/runs/${x.runId}/commands`, { command: 'stop' })).status).toBe(201);

    const a = await prisma.approval.findUniqueOrThrow({ where: { id: x.approvalId }, include: { links: true } });
    expect(a.status).toBe('void');
    expect(a.voidedAt).not.toBeNull();
    expect(a.links.length).toBeGreaterThan(0);
    expect(a.links.every((l) => l.revokedAt)).toBe(true);
    expect((await portal(x.token).get()).status).toBe(401);
    expect((await portal(x.token).post('/decision', { decision: 'approve', authorName: 'Maya' })).status).toBe(401);

    expect((await get(s, `/approvals/${x.approvalId}`)).body).toMatchObject({ status: 'void', newerVersion: null });
    const team = await send(s, 'post', `/approvals/${x.approvalId}/decision`, { decision: 'approve' });
    expect(team.status).toBe(409);
    expect(JSON.stringify(team.body)).toContain('withdrew this video');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: s.workspaceId, action: 'run.stop', targetId: x.runId } });
    expect(audit.after).toMatchObject({ withdrawnApprovals: [x.approvalId] });
  });

  it('POST /videos/:id/withdraw stops the run, closes the review and cancels the video in one step', async () => {
    const x = await inReview(s);
    const r = await send(s, 'post', `/videos/${x.videoId}/withdraw`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: x.videoId, status: 'cancelled' });
    expect(r.body.statusReason).toMatch(/^Withdrawn from review by /);

    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: x.runId } })).status).toBe('cancelled');
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: x.approvalId } })).status).toBe('void');
    expect((await portal(x.token).get()).status).toBe(401);
    const audits = () => prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: 'video.withdraw' } });
    expect(await audits()).toBe(1);

    // Again: nothing more to do, nothing more audited.
    expect((await send(s, 'post', `/videos/${x.videoId}/withdraw`)).body.status).toBe('cancelled');
    expect(await audits()).toBe(1);
  });

  it('another workspace cannot withdraw it', async () => {
    const x = await inReview(s);
    const other = await workspace('other');
    expect((await send(other, 'post', `/videos/${x.videoId}/withdraw`)).status).toBe(404);
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: x.approvalId } })).status).toBe('pending');
  });
});
