/**
 * docs/35 batch 2 against the real app (simulated AI, real renders at test size, real S3 and Redis):
 * G9 the team hears about client comments and decisions, G10 posts that need a decision or went live,
 * G15 "Client approval due" fires and clears, G23 a regeneration limit per step and run,
 * G37 editors list their own connected apps, G40 planned videos carry their client's timezone,
 * G43 source fetch errors read as plain sentences.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { ApprovalService } from '../src/modules/approval/internal/approval.service';
import { hashPassword } from '../src/modules/auth/public';
import { plainFetchError } from '../src/modules/intel/internal/fetch-errors';
import { AlertsService } from '../src/modules/ops/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let approvals: ApprovalService;
let alerts: AlertsService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.36.${ipSeq++}`;
jest.setTimeout(420_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Step { id: string; node: string; status: string; regenerations?: number; errorMessage: string | null }
interface Run { id: string; status: string; gateReason: string | null; videoId: string; projectId: string; regenLimit?: number; steps: Step[] }

async function member(workspaceId: string, role: 'admin' | 'editor', key: string): Promise<Session> {
  const user = await prisma.user.create({ data: { email: `g36-${key}-${randomUUID().slice(0, 8)}@test.local`, name: key, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId: user.id };
}
async function workspace(key: string) {
  const w = await prisma.workspace.create({ data: { name: `Gaps2 ${key}`, defaultVideoMode: 'cheap' } });
  return member(w.id, 'admin', key);
}
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const portal = (token: string) => ({
  comment: (body: object) => request(app.getHttpServer()).post(`${API}/review/comments`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()).send(body),
  decide: (body: object) => request(app.getHttpServer()).post(`${API}/review/decision`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()).send(body),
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

/** The alert scan is periodic too; a call made while a scan runs is skipped, so scan until the condition holds. */
async function scanUntil<T>(probe: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await alerts.scan();
    const v = await probe();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('scan condition not met');
}
const openAlert = (workspaceId: string, kind: string) => prisma.alert.findFirst({ where: { workspaceId, kind, resolvedAt: null } });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  approvals = app.get(ApprovalService);
  alerts = app.get(AlertsService);
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('one video through client review', () => {
  let s: Session;
  let run: Run;
  let projectId: string;
  let clientId: string;

  beforeAll(async () => {
    s = await workspace('review');
    const c = await send(s, 'post', '/clients', { name: `Brewline ${randomUUID().slice(0, 6)}`, defaultPlatforms: ['youtube'], contactEmail: 'owner@brewline.test', timezone: 'Asia/Kolkata' });
    expect(c.status).toBe(201);
    clientId = c.body.id;
    const p = await send(s, 'post', '/projects', { clientId, title: 'Cafe tools', targetSeconds: 15, videoMode: 'cheap' });
    projectId = p.body.id;
    const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'], topic: 'Three AI tools for cafés', targetSeconds: 15 });
    expect(r.status).toBe(201);
    run = await waitRun(s, r.body.runId, atClient);
    expect(run.status).toBe('waiting');
  });

  it('G9: a decision made in the app does not notify the person who made it', async () => {
    const a = await prisma.approval.findFirstOrThrow({ where: { videoId: run.videoId, status: 'pending' } });
    const r = await send(s, 'post', `/approvals/${a.id}/decision`, { decision: 'request_changes', comment: 'Tighter intro' });
    expect(r.status).toBe(200);
    expect(await prisma.alert.count({ where: { workspaceId: s.workspaceId, kind: { in: ['approval_approved', 'approval_changes_requested'] } } })).toBe(0);
  });

  it('G15 + G9: due and overdue reviews, client comments and decisions reach the team; each clears when handled', async () => {
    const v = await prisma.mediaVersion.findFirstOrThrow({ where: { videoId: run.videoId, master: true }, orderBy: { version: 'desc' } });
    const sent = await send(s, 'post', `/versions/${v.id}/approvals`, { dueAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(sent.status).toBe(201);
    expect(sent.body.approval.status).toBe('pending'); // reopened after the team's own change request
    const approvalId: string = sent.body.approval.id;
    const token = (sent.body.link.url as string).split('/review/')[1]!;

    // G15: due within a day → "Client approval due"; once overdue the same alert says so.
    await approvals.dueAlerts();
    const due = await prisma.alert.findUniqueOrThrow({ where: { dedupeKey: `approval_due:${approvalId}` } });
    expect(due).toMatchObject({ kind: 'approval_due', resolvedAt: null, link: `/projects/${projectId}/videos/${run.videoId}/video` });
    await prisma.approval.update({ where: { id: approvalId }, data: { dueAt: new Date(Date.now() - 60_000) } });
    await approvals.dueAlerts();
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: due.id } })).message).toMatch(/was due/);

    // G9: client comments → one notice that counts them.
    expect((await portal(token).comment({ atMs: 1200, body: 'Can the logo be bigger?', authorName: 'Dana' })).status).toBe(201);
    expect((await portal(token).comment({ atMs: 4000, body: 'Love the music', authorName: 'Dana' })).status).toBe(201);
    const c = await prisma.alert.findUniqueOrThrow({ where: { dedupeKey: `review_comment:${approvalId}` } });
    expect(c).toMatchObject({ kind: 'review_comment', resolvedAt: null, count: 2 });
    expect(c.message).toMatch(/2 open comments/);
    expect((await get(s, '/alerts')).body.items.map((x: { kind: string }) => x.kind)).toEqual(expect.arrayContaining(['review_comment', 'approval_due']));

    // The client asks for changes: the team is told (medium: emailed by default); comments and "due" are handled.
    expect((await portal(token).decide({ decision: 'request_changes', comment: 'Bigger logo please', authorName: 'Dana' })).status).toBe(200);
    const ch = await prisma.alert.findUniqueOrThrow({ where: { dedupeKey: `approval_changes:${approvalId}` } });
    expect(ch).toMatchObject({ kind: 'approval_changes_requested', severity: 'medium', resolvedAt: null });
    expect(ch.message).toMatch(/Dana asked for changes .*Bigger logo please/);
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: c.id } })).resolvedAt).toBeTruthy();
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: due.id } })).resolvedAt).toBeTruthy();

    // The team sends the same version again (they stand by it): the change request is handled.
    const again = await send(s, 'post', `/versions/${v.id}/approvals`, {});
    expect(again.status).toBe(201);
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: ch.id } })).resolvedAt).toBeTruthy();

    // The client approves: good news, once.
    const token2 = (again.body.link.url as string).split('/review/')[1]!;
    expect((await portal(token2).decide({ decision: 'approve', authorName: 'Dana' })).status).toBe(200);
    const ok = await prisma.alert.findUniqueOrThrow({ where: { dedupeKey: `approval_approved:${approvalId}` } });
    expect(ok).toMatchObject({ kind: 'approval_approved', severity: 'info', resolvedAt: null });
    expect(ok.message).toMatch(/Dana approved/);
  });

  it('G10: a post that needs a decision raises an alert until it moves on; a live post is announced once', async () => {
    const v = await prisma.mediaVersion.findFirstOrThrow({ where: { videoId: run.videoId, master: true }, orderBy: { version: 'desc' } });
    const account = (name: string) => prisma.socialAccount.create({ data: { workspaceId: s.workspaceId, clientId, platform: 'youtube', externalId: `g36-${randomUUID()}`, displayName: name, scopes: [], simulated: true, status: 'connected' } });
    const [acc1, acc2] = [await account('Brewline Shorts'), await account('Brewline YT')];
    const base = { workspaceId: s.workspaceId, projectId, videoId: run.videoId, clientId, mediaVersionId: v.id, platform: 'youtube' as const, caption: 'Three AI tools for cafés\nmore' };
    const stuck = await prisma.post.create({ data: { ...base, accountId: acc1.id, status: 'needs_decision', holdReason: 'The posting time was missed by 3 h', publishAt: new Date(Date.now() - 3 * 3_600_000) } });
    const live = await prisma.post.create({ data: { ...base, accountId: acc2.id, status: 'published', publishedAt: new Date(), permalink: 'https://youtube.com/shorts/g36', externalPostId: 'g36' } });

    const d = await scanUntil(() => openAlert(s.workspaceId, 'publish_needs_decision'));
    expect(d).toMatchObject({ severity: 'high', dedupeKey: `publish_decision:${stuck.id}`, link: `/calendar?post=${stuck.id}` });
    const pub = await scanUntil(() => openAlert(s.workspaceId, 'post_published'));
    expect(pub).toMatchObject({ severity: 'info', link: 'https://youtube.com/shorts/g36', dedupeKey: `post_published:${live.id}` });
    expect(pub.message).toMatch(/Three AI tools for cafés is live on Brewline YT/);

    // Rescheduled → the decision alert clears. A resolved "live" notice is never raised again.
    await prisma.post.update({ where: { id: stuck.id }, data: { status: 'scheduled', publishAt: new Date(Date.now() + 3_600_000) } });
    await scanUntil(async () => !!(await prisma.alert.findUniqueOrThrow({ where: { id: d.id } })).resolvedAt);
    await prisma.alert.update({ where: { id: pub.id }, data: { resolvedAt: new Date() } });
    await alerts.scan();
    await new Promise((r) => setTimeout(r, 300));
    await alerts.scan();
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: pub.id } })).resolvedAt).toBeTruthy();
  });

  it('G40: planned videos carry their client timezone for the calendar', async () => {
    await prisma.video.create({ data: { workspaceId: s.workspaceId, projectId, clientId, seq: 50, origin: 'schedule', slotAt: new Date(Date.now() + 86_400_000), platforms: ['youtube'], title: 'Planned', status: 'planned' } });
    const from = new Date().toISOString();
    const to = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const r = await get(s, `/videos?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThan(0);
    for (const x of r.body.items) expect(x.clientTimezone).toBe('Asia/Kolkata');
  });
});

describe('G23: regeneration limit', () => {
  it('a step can be regenerated up to the workspace limit; reruns caused by an earlier step do not count', async () => {
    const s = await workspace('regen');
    const c = await send(s, 'post', '/clients', { name: `Brewline ${randomUUID().slice(0, 6)}`, defaultPlatforms: ['youtube'] });
    const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Cafe tools', targetSeconds: 15, videoMode: 'cheap' });
    const done = (r: Run) => ['completed', 'failed'].includes(r.status);
    const started = await send(s, 'post', `/projects/${p.body.id}/runs`, { templateKey: 'custom', nodes: ['script', 'story'], topic: 'Three AI tools for cafés', targetSeconds: 15 });
    expect([started.status, started.body?.error]).toEqual([201, undefined]);
    let run = await waitRun(s, started.body.runId, done);
    expect(run.status).toBe('completed');
    expect(run.regenLimit).toBe(10); // the default

    const ws = await get(s, '/workspace');
    expect(ws.body.maxRegenerations).toBe(10);
    expect((await s.agent.patch(`${API}/workspace`).set('X-CSRF-Token', s.csrf).set('If-Match', ws.headers.etag).send({ maxRegenerations: 1 })).status).toBe(200);

    expect((await send(s, 'post', `/runs/${run.id}/steps/script/commands`, { command: 'regenerate' })).status).toBe(201);
    run = await waitRun(s, run.id, done);
    expect(run.regenLimit).toBe(1);
    expect(run.steps.find((x) => x.node === 'script')!.regenerations).toBe(1);
    expect(run.steps.find((x) => x.node === 'story')!.regenerations).toBe(0); // reran because the script changed: not counted

    const again = await send(s, 'post', `/runs/${run.id}/steps/script/commands`, { command: 'regenerate' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('LIMIT_REACHED');
    const story = await send(s, 'post', `/runs/${run.id}/steps/story/commands`, { command: 'regenerate' });
    expect([story.status, story.body?.error?.message]).toEqual([201, undefined]); // its own allowance
    run = await waitRun(s, run.id, done);

    const ws2 = await get(s, '/workspace');
    expect((await s.agent.patch(`${API}/workspace`).set('X-CSRF-Token', s.csrf).set('If-Match', ws2.headers.etag).send({ maxRegenerations: 0 })).status).toBe(200);
    expect((await send(s, 'post', `/runs/${run.id}/steps/script/commands`, { command: 'regenerate' })).status).toBe(201); // 0 = no limit
  });
});

describe('G37: connected apps', () => {
  it('an editor can list (and so revoke) the apps they connected', async () => {
    const admin = await workspace('apps');
    const editor = await member(admin.workspaceId, 'editor', 'apps-editor');
    const r = await get(editor, '/oauth/connections');
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([]);
  });
});

describe('G43: source fetch errors', () => {
  const err = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});
  it('turns socket, certificate and parser errors into plain sentences and keeps our own messages', () => {
    expect(plainFetchError(err('connect ECONNREFUSED 203.0.113.9:443', 'ECONNREFUSED'))).toMatch(/refused the connection/);
    expect(plainFetchError(err('certificate has expired', 'CERT_HAS_EXPIRED'))).toMatch(/security certificate is not valid/);
    expect(plainFetchError(err("Hostname/IP does not match certificate's altnames: Host: a.test", 'ERR_TLS_CERT_ALTNAME_INVALID'))).toMatch(/security certificate/);
    expect(plainFetchError(err('Parse Error: Invalid header value char', 'HPE_INVALID_HEADER_TOKEN'))).toMatch(/could not be read as a page or a feed/);
    expect(plainFetchError(err('socket hang up', 'ECONNRESET'))).toMatch(/closed the connection/);
    expect(plainFetchError(err('getaddrinfo ENOTFOUND nope.test', 'ENOTFOUND'))).toMatch(/does not exist/);
    expect(plainFetchError(err('The site answered 404.'))).toBe('The site answered 404.');
    expect(plainFetchError(err("The site's robots.txt does not allow fetching this address."))).toMatch(/robots\.txt/);
    expect(plainFetchError(err('weird.lib internal failure 0x1f'))).toBe('The source could not be read. We try again later.');
  });
});
