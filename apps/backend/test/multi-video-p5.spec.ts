/**
 * Multi-video projects, P5 (docs/23 §4.3, ADR-013): the project review link. The team creates one link per project
 * (token shown once, only its hash stored); the client, with no login, sees every video waiting for review and every
 * late video of THAT project, approves / requests changes per video and answers late videos (post late / skip).
 * Scoping (other projects' approvals are 404), revoke / bad token → 401, and the daily e-mail in client-approval mode.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { ScheduleService } from '../src/modules/orchestration/internal/schedule.service';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.99.${ipSeq++}`;
jest.setTimeout(120_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function tenant(key: string): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `MV5 ${key}` } });
  const now = Date.now();
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: 'agency', status: 'active', periodStart: new Date(now - DAY), periodEnd: new Date(now + 29 * DAY) } });
  const email = `mv5-${key}-${now}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `Team ${key}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws.id, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const del = (s: Session, url: string) => s.agent.delete(`${API}${url}`).set('X-CSRF-Token', s.csrf);
/** The client: no cookies, only the token. */
const client = (token: string) => ({
  get: (p: string) => request(app.getHttpServer()).get(`${API}/review/batch${p}`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()),
  post: (p: string, body: object) => request(app.getHttpServer()).post(`${API}/review/batch${p}`).set('Authorization', `Review ${token}`).set('X-Forwarded-For', nextIp()).send(body),
});
const tokenOf = (url: string) => url.split('/review/batch/')[1]!;

/** A project with: video #2 waiting for review (pending approval of a real render) and video #3 late. */
async function scene(s: Session, contactEmail?: string) {
  const c = await post(s, '/clients', { name: `DPK ${randomUUID().slice(0, 4)}`, ...(contactEmail ? { contactEmail } : {}) });
  const p = await post(s, '/projects', { clientId: c.body.id, title: 'DPK Sales & Branding', platforms: ['youtube'] });
  const projectId = p.body.id as string;
  const media = app.get(MediaService);
  const mk = async (seq: number, status: 'in_review' | 'late', slotAt: string) =>
    prisma.video.create({ data: { workspaceId: s.workspaceId, projectId, clientId: c.body.id, seq, origin: 'schedule', status, slotAt: new Date(slotAt), topic: `Topic ${seq}` } });
  const review = await mk(2, 'in_review', '2030-01-07T09:00:00Z');
  const late = await mk(3, 'late', '2026-01-01T09:00:00Z');
  const body = Buffer.from(`fake mp4 ${randomUUID()}`);
  const asset = await media.put({ workspaceId: s.workspaceId, projectId, videoId: review.id, kind: 'render', body, mime: 'video/mp4', idempotencyKey: `t-${randomUUID()}` });
  const sha = createHash('sha256').update(body).digest('hex');
  const mv = await prisma.mediaVersion.create({ data: { workspaceId: s.workspaceId, projectId, videoId: review.id, version: 1, assetId: asset.id, sha256: sha, durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: body.length, qcStatus: 'pass' } });
  const ap = await prisma.approval.create({ data: { workspaceId: s.workspaceId, projectId, videoId: review.id, mediaVersionId: mv.id, sha256: sha } });
  return { projectId, clientId: c.body.id as string, review, late, approvalId: ap.id };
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

describe('project review link', () => {
  it('team creates a link (hash stored); the client sees this project\'s waiting and late videos', async () => {
    const s = await tenant('link');
    const x = await scene(s);
    const r = await post(s, `/projects/${x.projectId}/review-links`, { expiresInDays: 7, message: 'Please review this week\'s videos.' });
    expect(r.status).toBe(201);
    expect(r.body.url).toMatch(/\/review\/batch\/[A-Za-z0-9_-]{40,}$/);
    expect(r.body.link).toMatchObject({ status: 'active', clientEmail: null });
    const token = tokenOf(r.body.url);
    const row = await prisma.projectReviewLink.findUniqueOrThrow({ where: { id: r.body.link.id } });
    expect(row.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect((await get(s, `/projects/${x.projectId}/review-links`)).body.items).toHaveLength(1);

    const v = await client(token).get('');
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ projectTitle: 'DPK Sales & Branding', message: 'Please review this week\'s videos.', counts: { toReview: 1, late: 1 } });
    const it2 = v.body.items.find((i: { seq: number }) => i.seq === 2);
    expect(it2).toMatchObject({ videoStatus: 'in_review', topic: 'Topic 2', approval: { id: x.approvalId, status: 'pending', version: 1 } });
    expect(it2.approval.videoUrl).toMatch(/^https?:\/\//);
    expect(v.body.items.find((i: { seq: number }) => i.seq === 3)).toMatchObject({ videoStatus: 'late', lateDecision: null, approval: null });
  });

  it('the client approves one video and skips a late one; decisions are audited with the link', async () => {
    const s = await tenant('decide');
    const x = await scene(s);
    const token = tokenOf((await post(s, `/projects/${x.projectId}/review-links`, {})).body.url);
    expect((await client(token).post(`/approvals/${x.approvalId}/decision`, { decision: 'request_changes', authorName: 'Priya (DPK)' })).status).toBe(400); // comment required
    const ok = await client(token).post(`/approvals/${x.approvalId}/decision`, { decision: 'approve', authorName: 'Priya (DPK)' });
    expect(ok.status).toBe(200);
    expect(ok.body.counts.toReview).toBe(0);
    expect(await prisma.approval.findUniqueOrThrow({ where: { id: x.approvalId } })).toMatchObject({ status: 'approved', decidedByName: 'Priya (DPK)' });
    expect((await prisma.video.findUniqueOrThrow({ where: { id: x.review.id } })).status).toBe('approved');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { targetId: x.approvalId, action: 'approval.approve' } });
    expect(audit.actorKind).toBe('client');
    expect((audit.after as { projectLinkId?: string }).projectLinkId).toBeTruthy();
    expect((await client(token).post(`/approvals/${x.approvalId}/decision`, { decision: 'approve', authorName: 'Priya' })).status).toBe(409); // already approved

    const sk = await client(token).post(`/videos/${x.late.id}/late-decision`, { decision: 'skip', authorName: 'Priya (DPK)' });
    expect(sk.status).toBe(200);
    expect(await prisma.video.findUniqueOrThrow({ where: { id: x.late.id } })).toMatchObject({ status: 'skipped', lateDecision: 'skip', lateDecidedBy: 'client' });
    expect(await prisma.auditLog.count({ where: { action: 'review_batch.late_skip', targetId: x.projectId } })).toBe(1);
  });

  it('post late keeps the video for publishing after approval', async () => {
    const s = await tenant('postlate');
    const x = await scene(s);
    const token = tokenOf((await post(s, `/projects/${x.projectId}/review-links`, {})).body.url);
    const r = await client(token).post(`/videos/${x.late.id}/late-decision`, { decision: 'post_late', authorName: 'Priya' });
    expect(r.status).toBe(200);
    expect(await prisma.video.findUniqueOrThrow({ where: { id: x.late.id } })).toMatchObject({ status: 'late', lateDecision: 'post_late' });
    expect(r.body.counts.late).toBe(0);
  });

  it('scope: another project\'s approval or video is 404; bad, revoked and expired tokens are 401', async () => {
    const s = await tenant('scope');
    const a = await scene(s);
    const b = await scene(s);
    const created = (await post(s, `/projects/${a.projectId}/review-links`, {})).body;
    const token = tokenOf(created.url);
    expect((await client(token).post(`/approvals/${b.approvalId}/decision`, { decision: 'approve', authorName: 'X' })).status).toBe(404);
    expect((await client(token).post(`/videos/${b.late.id}/late-decision`, { decision: 'skip', authorName: 'X' })).status).toBe(404);
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: b.approvalId } })).status).toBe('pending');
    expect((await client('x'.repeat(43)).get('')).status).toBe(401);
    // A single-version review token does not open the project page (different table), and vice versa.
    expect((await request(app.getHttpServer()).get(`${API}/review`).set('Authorization', `Review ${token}`)).status).toBe(401);
    expect((await del(s, `/project-review-links/${created.link.id}`)).body.status).toBe('revoked');
    expect((await client(token).get('')).status).toBe(401);
    const t2 = tokenOf((await post(s, `/projects/${a.projectId}/review-links`, { expiresInDays: 1 })).body.url);
    await prisma.projectReviewLink.updateMany({ where: { projectId: a.projectId, revokedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await client(t2).get('')).status).toBe(401);
  });

  it('client-approval schedules: a daily e-mail with a fresh link when something waits, at most once a day', async () => {
    const s = await tenant('digest');
    const x = await scene(s, 'priya@dpk.example');
    await prisma.postingSchedule.create({ data: { workspaceId: s.workspaceId, projectId: x.projectId, enabled: true, timezone: 'UTC', startDate: new Date('2030-01-07T00:00:00Z'), slots: [], approvalMode: 'client', createdBy: s.userId } });
    const planner = app.get(ScheduleService);
    const now = new Date();
    await planner.digest(now);
    expect(await prisma.projectReviewLink.count({ where: { projectId: x.projectId } })).toBe(1);
    const msg = await prisma.outboundMessage.findFirstOrThrow({ where: { workspaceId: s.workspaceId, kind: 'approval.digest' } });
    expect(msg.to).toBe('priya@dpk.example');
    expect(msg.subject).toMatch(/1 video of "DPK Sales & Branding" to review, 1 late/);
    await planner.digest(new Date(now.getTime() + 3_600_000));
    expect(await prisma.projectReviewLink.count({ where: { projectId: x.projectId } })).toBe(1);
    await planner.digest(new Date(now.getTime() + 21 * 3_600_000));
    expect(await prisma.projectReviewLink.count({ where: { projectId: x.projectId } })).toBe(2);
  });
});

describe('needs you, calendar and ideas', () => {
  it('attention: late without an answer, due within 6 h and not approved, paused schedules; other workspaces see none', async () => {
    const s = await tenant('attn');
    const x = await scene(s);
    const soon = await prisma.video.create({ data: { workspaceId: s.workspaceId, projectId: x.projectId, clientId: x.clientId, seq: 4, origin: 'schedule', status: 'producing', slotAt: new Date(Date.now() + 2 * 3_600_000) } });
    await prisma.video.create({ data: { workspaceId: s.workspaceId, projectId: x.projectId, clientId: x.clientId, seq: 5, origin: 'schedule', status: 'approved', slotAt: new Date(Date.now() + 3_600_000) } });
    await prisma.postingSchedule.create({ data: { workspaceId: s.workspaceId, projectId: x.projectId, enabled: false, pausedReason: 'The last 3 scheduled videos failed.', timezone: 'UTC', startDate: new Date(), slots: [] } });
    const r = await get(s, '/videos/attention');
    expect(r.status).toBe(200);
    expect(r.body.late.map((v: { id: string }) => v.id)).toEqual([x.late.id]);
    expect(r.body.atRisk.map((v: { id: string }) => v.id)).toEqual([soon.id]); // the approved one is fine
    expect(r.body.late[0]).toMatchObject({ seq: 3, projectTitle: 'DPK Sales & Branding', title: 'DPK Sales & Branding #3' });
    expect(r.body.pausedSchedules).toEqual([expect.objectContaining({ projectId: x.projectId, reason: 'The last 3 scheduled videos failed.' })]);
    const other = await tenant('attn-other');
    expect((await get(other, '/videos/attention')).body).toEqual({ late: [], atRisk: [], pausedSchedules: [] });
  });

  it('calendar: planned videos by slot range and client; at most 62 days at a time', async () => {
    const s = await tenant('cal');
    const x = await scene(s);
    const r = await get(s, `/videos?from=${encodeURIComponent('2030-01-01T00:00:00Z')}&to=${encodeURIComponent('2030-01-31T00:00:00Z')}`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((v: { id: string }) => v.id)).toEqual([x.review.id]);
    expect((await get(s, `/videos?from=2030-01-01T00:00:00Z&to=2030-01-31T00:00:00Z&clientId=${randomUUID()}`)).body.items).toEqual([]);
    expect((await get(s, '/videos?from=2030-01-01T00:00:00Z&to=2030-06-01T00:00:00Z')).status).toBe(400);
  });

  it('ideas backlog: every set, which video used each; a video can take an idea from an older set', async () => {
    const s = await tenant('ideas');
    const x = await scene(s);
    await prisma.contentIdea.createMany({ data: [1, 2].flatMap((set) => [1, 2].map((rank) => ({ workspaceId: s.workspaceId, projectId: x.projectId, setVersion: set, rank, hook: `Set ${set} idea ${rank}`, angle: 'a', format: 'listicle', whyNow: 'w', score: 80 - rank, source: {}, sourceKey: `bk-${x.projectId}-${set}` }))) });
    const old = await prisma.contentIdea.findFirstOrThrow({ where: { projectId: x.projectId, setVersion: 1, rank: 1 } });
    expect((await post(s, `/videos/${x.review.id}/ideas/${old.id}/choose`)).status).toBe(200);
    const b = await get(s, `/projects/${x.projectId}/idea-backlog`);
    expect(b.status).toBe(200);
    expect(b.body.items.map((i: { hook: string }) => i.hook)).toEqual(['Set 2 idea 1', 'Set 2 idea 2', 'Set 1 idea 1', 'Set 1 idea 2']);
    expect(b.body.items.find((i: { id: string }) => i.id === old.id).usedBy).toMatchObject({ videoId: x.review.id, seq: 2 });
    expect(b.body.items.filter((i: { usedBy: unknown }) => !i.usedBy)).toHaveLength(3);
  });
});
