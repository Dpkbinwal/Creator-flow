/**
 * docs/35 batch 4 against the real app (simulated platforms and AI, real Postgres, S3 and Redis):
 * G12 open comments carry over to a new version, G14 client report links, G17 emailed connect links and reconnect
 * requests, G18 taking published posts down, G25 render progress and step ETAs, G31 "tell an admin" at a plan
 * limit, G32 two-way support tickets, G33 media rename / archive / delete, G36 export without deletion, the
 * workspace export and owner "Delete workspace". G34 and G35 are UI-only (web).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient, type Platform } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { encryptSecret } from '../src/platform/crypto';
import { ClientReportsService } from '../src/modules/analytics/internal/client-reports.service';
import { ApprovalService } from '../src/modules/approval/public';
import { hashPassword } from '../src/modules/auth/public';
import { progressArgs } from '../src/modules/render/internal/ffmpeg';
import { OffboardingService } from '../src/modules/workspace/internal/offboarding.service';
import { WorkspaceDeletionService } from '../src/modules/workspace/internal/workspace-deletion.service';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.38.${ipSeq++}`;
jest.setTimeout(240_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string; email: string }

async function login(email: string, workspaceId: string, userId: string): Promise<Session> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId, email };
}
async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor', key: string, extra: { platformRole?: 'superadmin' } = {}): Promise<Session> {
  const user = await prisma.user.create({ data: { email: `g4-${key}-${randomUUID().slice(0, 8)}@test.local`, name: `${key} Person`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date(), lastWorkspaceId: workspaceId, ...extra } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  return login(user.email, workspaceId, user.id);
}
async function workspace(key: string, role: 'owner' | 'admin' = 'admin') {
  const w = await prisma.workspace.create({ data: { name: `Gaps4 ${key} ${randomUUID().slice(0, 4)}`, defaultVideoMode: 'cheap' } });
  return member(w.id, role, key);
}
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
  s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).set('X-Forwarded-For', nextIp()).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`).set('X-Forwarded-For', nextIp());

async function client(s: Session, contactEmail: string | null = null) {
  return prisma.client.create({ data: { workspaceId: s.workspaceId, name: `Brewline ${randomUUID().slice(0, 5)}`, contactEmail, defaultPlatforms: ['youtube', 'instagram'] } });
}
async function project(s: Session, clientId: string) {
  return prisma.project.create({ data: { workspaceId: s.workspaceId, clientId, title: `Cafe tools ${randomUUID().slice(0, 4)}`, platforms: ['youtube', 'instagram'], videoMode: 'cheap' } });
}
async function account(s: Session, clientId: string, platform: 'youtube' | 'instagram', status = 'connected') {
  const externalId = `sim-${platform}-${randomUUID().slice(0, 8)}`;
  return prisma.socialAccount.create({
    data: { workspaceId: s.workspaceId, clientId, platform, externalId, displayName: `${platform} acct`, accessTokenEnc: encryptSecret('sim-at-x'), refreshTokenEnc: encryptSecret('sim-rt-x'), expiresAt: new Date(Date.now() + 3600_000), scopes: [], simulated: true, status },
  });
}
/** A published post as the publish worker leaves it, plus the simulated platform's own record. */
async function published(s: Session, o: { projectId: string; clientId: string; account: { id: string; externalId: string; platform: Platform }; daysAgo?: number; title?: string }) {
  const publishedAt = new Date(Date.now() - (o.daysAgo ?? 0.05) * DAY);
  const externalId = `${o.account.platform.slice(0, 2)}_${randomUUID().slice(0, 8)}`;
  await prisma.simPlatformPost.create({ data: { platform: o.account.platform, accountExternalId: o.account.externalId, containerId: `c_${randomUUID()}`, externalId, tag: 'cf:test', title: o.title ?? 'Five AI tools', status: 'published', publishedAt } });
  return prisma.post.create({
    data: {
      workspaceId: s.workspaceId, projectId: o.projectId, videoId: await videoOf(prisma, o.projectId), clientId: o.clientId, mediaVersionId: randomUUID(), accountId: o.account.id, platform: o.account.platform, title: o.title ?? 'Five AI tools', caption: 'caption',
      status: 'published', externalPostId: externalId, permalink: `http://localhost:3000/api/v1/sim-platform/${o.account.platform}/${externalId}`, publishedAt, publishAt: publishedAt,
    },
  });
}
async function asset(workspaceId: string, kind = 'upload') {
  return prisma.mediaAsset.create({ data: { workspaceId, kind, storageKey: `${workspaceId}/test/${randomUUID()}.png`, sha256: randomUUID().replace(/-/g, ''), bytes: 10, mime: 'image/png', idempotencyKey: `g4:${randomUUID()}` } });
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

describe('G31: an editor at a plan limit tells an admin', () => {
  it('raises one "Upgrade requested" alert for the workspace (deduped per day)', async () => {
    const s = await workspace('limit');
    const ed = await member(s.workspaceId, 'editor', 'limit-ed');
    const r = await send(ed, 'post', '/alerts/limit-request', { resource: 'video', used: 10, limit: 10 });
    expect(r.status).toBe(200);
    expect(r.body.sent).toBe(true);
    expect((await send(ed, 'post', '/alerts/limit-request', { resource: 'video', used: 10, limit: 10 })).status).toBe(200);
    const alerts = await prisma.alert.findMany({ where: { workspaceId: s.workspaceId, kind: 'limit_request' } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.message).toMatch(/limit \(10 of 10\)/);
  });
});

describe('G33: media rename, archive and delete', () => {
  it('renames, hides archived files, refuses to delete a file in use, then deletes it', async () => {
    const s = await workspace('media');
    const ed = await member(s.workspaceId, 'editor', 'media-ed');
    const a = await asset(s.workspaceId);
    const ren = await send(ed, 'patch', `/media/${a.id}`, { name: 'Logo final' });
    expect(ren.status).toBe(200);
    expect((await send(ed, 'patch', `/media/${a.id}`, {})).status).toBe(400);
    expect((await send(ed, 'patch', `/media/${a.id}`, { archived: true })).status).toBe(200);
    const ids = (r: { body: { items: { id: string }[] } }) => r.body.items.map((x) => x.id);
    expect(ids(await get(ed, '/media'))).not.toContain(a.id);
    const archived = await get(ed, '/media?archived=yes');
    expect(ids(archived)).toContain(a.id);
    expect(archived.body.items.find((x: { id: string }) => x.id === a.id).name).toBe('Logo final');
    const c = await client(s);
    await prisma.brandKit.create({ data: { workspaceId: s.workspaceId, clientId: c.id, logoAssetId: a.id } });
    const refused = await send(ed, 'delete', `/media/${a.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/still used/);
    expect(refused.body.error.details.uses.length).toBeGreaterThan(0);
    await prisma.brandKit.update({ where: { clientId: c.id }, data: { logoAssetId: null } });
    expect((await send(ed, 'delete', `/media/${a.id}`)).status).toBe(204);
    expect(await prisma.mediaAsset.findUnique({ where: { id: a.id } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: { in: ['media.rename', 'media.archive', 'media.delete'] } } })).toBe(3);
  });
});

describe('G32: support tickets are two-way', () => {
  it('staff reply (email + unread badge), the user reads and answers, a resolved ticket reopens on a reply', async () => {
    const s = await workspace('ticket', 'owner');
    const root = await member((await prisma.workspace.create({ data: { name: 'Ops' } })).id, 'owner', 'root', { platformRole: 'superadmin' });
    const conv = await prisma.assistantConversation.create({ data: { workspaceId: s.workspaceId, userId: s.userId, title: 'Render stuck' } });
    const t = await send(s, 'post', '/assistant/tickets', { conversationId: conv.id, subject: 'My render is stuck' });
    expect(t.status).toBe(201);
    const id = t.body.id as string;
    const reply = await send(root, 'post', `/platform/support-tickets/${id}/replies`, { body: 'We restarted the render worker. Try again?' });
    expect(reply.status).toBe(201);
    const mail = await prisma.outboundMessage.findFirst({ where: { to: s.email, templateKey: 'support.reply' } });
    expect(mail).toBeTruthy();
    expect((await get(s, '/assistant/status')).body.unreadReplies).toBe(1);
    const read = await get(s, `/assistant/tickets/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.thread).toHaveLength(1);
    expect(read.body.thread[0]).toMatchObject({ author: 'staff', body: 'We restarted the render worker. Try again?' });
    expect((await get(s, '/assistant/status')).body.unreadReplies).toBe(0);
    expect((await send(s, 'post', `/assistant/tickets/${id}/replies`, { body: 'Works now, thanks' })).status).toBe(201);
    const resolved = await send(root, 'post', `/platform/support-tickets/${id}/replies`, { body: 'Great, closing it.', resolve: true });
    expect(resolved.status).toBe(201);
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id } })).status).toBe('resolved');
    expect((await send(s, 'post', `/assistant/tickets/${id}/replies`, { body: 'Oh, it broke again' })).status).toBe(201);
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id } })).status).toBe('open');
    expect(await prisma.supportTicketMessage.count({ where: { ticketId: id } })).toBe(4);
  });
});

describe('G17: connect links by email; ask a client to reconnect', () => {
  it('emails the link (token redacted), needs an address, and asks only for accounts that need it', async () => {
    const s = await workspace('connect');
    const c = await client(s);
    const none = await send(s, 'post', '/social-accounts/connect-links/send', { clientId: c.id });
    expect(none.status).toBe(409);
    const r = await send(s, 'post', '/social-accounts/connect-links/send', { clientId: c.id, sendTo: 'maya@client.test' });
    expect(r.status).toBe(200);
    const token = new URL(r.body.url).pathname.split('/').pop()!;
    const m = await prisma.outboundMessage.findFirst({ where: { to: 'maya@client.test', kind: 'social.connect_request' }, orderBy: { createdAt: 'desc' } });
    expect(m).toBeTruthy();
    expect(m!.body).not.toContain(token);
    const broken = await account(s, c.id, 'youtube', 'needs_reconnect');
    const ask = await send(s, 'post', `/social-accounts/${broken.id}/reconnect-request`, { sendTo: 'maya@client.test' });
    expect(ask.status).toBe(200);
    expect(ask.body.sentTo).toBe('maya@client.test');
    const ok = await account(s, c.id, 'instagram');
    expect((await send(s, 'post', `/social-accounts/${ok.id}/reconnect-request`, { sendTo: 'maya@client.test' })).status).toBe(409);
    const ed = await member(s.workspaceId, 'editor', 'connect-ed');
    expect((await send(ed, 'post', '/social-accounts/connect-links/send', { clientId: c.id, sendTo: 'x@client.test' })).status).toBe(403);
  });
});

describe('G18: taking a published post down', () => {
  let s: Session;
  let c: { id: string };
  let p: { id: string };
  beforeAll(async () => {
    s = await workspace('unpub');
    c = await client(s);
    p = await project(s, c.id);
  });

  it('admins delete it on the platform; the post becomes "removed" and editors may not', async () => {
    const yt = await account(s, c.id, 'youtube');
    const post = await published(s, { projectId: p.id, clientId: c.id, account: yt });
    const ed = await member(s.workspaceId, 'editor', 'unpub-ed');
    expect((await send(ed, 'post', `/posts/${post.id}/unpublish`, {})).status).toBe(403);
    const r = await send(s, 'post', `/posts/${post.id}/unpublish`, {});
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('removed');
    expect((await prisma.simPlatformPost.findFirstOrThrow({ where: { externalId: post.externalPostId! } })).status).toBe('removed');
    expect(await prisma.auditLog.count({ where: { workspaceId: s.workspaceId, action: 'post.unpublish', targetId: post.id } })).toBe(1);
    expect((await send(s, 'post', `/posts/${post.id}/unpublish`, {})).status).toBe(200); // idempotent
  });

  it('Instagram cannot delete through the API: 409 with "mark it", and marking works', async () => {
    const ig = await account(s, c.id, 'instagram');
    const post = await published(s, { projectId: p.id, clientId: c.id, account: ig });
    const r = await send(s, 'post', `/posts/${post.id}/unpublish`, { mode: 'delete' });
    expect(r.status).toBe(409);
    expect(r.body.error.details).toMatchObject({ canMark: true });
    const m = await send(s, 'post', `/posts/${post.id}/unpublish`, { mode: 'mark' });
    expect(m.status).toBe(200);
    expect(m.body.status).toBe('removed');
  });

  it('a post deleted on the platform by someone else is marked removed by the next pull', async () => {
    const yt = await account(s, c.id, 'youtube');
    const post = await published(s, { projectId: p.id, clientId: c.id, account: yt });
    await prisma.simPlatformPost.updateMany({ where: { externalId: post.externalPostId! }, data: { status: 'removed' } });
    const pull = await send(s, 'post', '/analytics/pull', {});
    expect(pull.status).toBe(200);
    expect(pull.body.skipped.find((x: { postId: string }) => x.postId === post.id)?.reason).toMatch(/no longer on the platform/);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe('removed');
  });

  it('only published posts can be taken down', async () => {
    const yt = await account(s, c.id, 'youtube');
    const post = await published(s, { projectId: p.id, clientId: c.id, account: yt });
    await prisma.post.update({ where: { id: post.id }, data: { status: 'scheduled', externalPostId: null } });
    expect((await send(s, 'post', `/posts/${post.id}/unpublish`, {})).status).toBe(409);
  });
});

describe('G25: render progress and step ETAs', () => {
  it('FFmpeg -progress lines become a fraction of the output length', () => {
    const seen: number[] = [];
    const { build, onStderrLine } = progressArgs((v) => ['-i', 'in.mp4', ...v, 'out.mp4'], { totalMs: 10_000, onProgress: (f) => seen.push(f) });
    expect(build(['-c:v', 'libx264']).slice(0, 3)).toEqual(['-progress', 'pipe:2', '-nostats']);
    onStderrLine!('frame=12');
    onStderrLine!('out_time_us=2500000');
    onStderrLine!('out_time_us=12000000');
    expect(seen).toEqual([0.25, 1]);
    expect(progressArgs((v) => v).onStderrLine).toBeUndefined();
  });

  it('a running step carries how long it usually takes here (median of recent runs) and its progress', async () => {
    const s = await workspace('eta');
    const c = await client(s);
    const p = await project(s, c.id);
    const videoId = await videoOf(prisma, p.id);
    const mkRun = (status: 'completed' | 'running') => prisma.workflowRun.create({ data: { workspaceId: s.workspaceId, projectId: p.id, videoId, templateKey: 'custom', runMode: 'hybrid', videoMode: 'cheap', status, createdBy: s.userId } });
    const now = Date.now();
    for (const [i, secs] of [60, 90, 120].entries()) {
      const r = await mkRun('completed');
      await prisma.workflowStep.create({ data: { runId: r.id, workspaceId: s.workspaceId, node: 'edit', position: 7, status: 'succeeded', startedAt: new Date(now - (i + 2) * 3600_000), finishedAt: new Date(now - (i + 2) * 3600_000 + secs * 1000) } });
    }
    const live = await mkRun('running');
    await prisma.workflowStep.create({ data: { runId: live.id, workspaceId: s.workspaceId, node: 'edit', position: 7, status: 'running', startedAt: new Date(now - 30_000), progress: 0.4 } });
    const r = await get(s, `/runs/${live.id}`);
    expect(r.status).toBe(200);
    const edit = r.body.steps.find((x: { node: string }) => x.node === 'edit');
    expect(edit.expectedMs).toBe(90_000);
    expect(edit.progress).toBeCloseTo(0.4);
  });
});

describe('G12: open comments carry over to the next version', () => {
  it('a new version starts with the previous version\'s open notes, marked "from v1"', async () => {
    const s = await workspace('carry');
    const c = await client(s);
    const p = await project(s, c.id);
    const videoId = await videoOf(prisma, p.id);
    const version = async (n: number) => {
      const a = await asset(s.workspaceId, 'render');
      return prisma.mediaVersion.create({ data: { workspaceId: s.workspaceId, projectId: p.id, videoId, version: n, assetId: a.id, sha256: a.sha256, durationMs: 15_000, width: 720, height: 1280, fps: 30, sizeBytes: 10 } });
    };
    const approvals = app.get(ApprovalService);
    const v1 = await version(1);
    const { approval: a1 } = await prisma.$transaction((tx) => approvals.ensureLive(tx, { ...v1, runId: null }, s.userId));
    await prisma.reviewComment.createMany({ data: [
      { workspaceId: s.workspaceId, approvalId: a1.id, atMs: 4000, authorKind: 'client', authorName: 'Maya', body: 'Bigger logo here' },
      { workspaceId: s.workspaceId, approvalId: a1.id, atMs: 9000, authorKind: 'client', authorName: 'Maya', body: 'Typo fixed already', resolvedAt: new Date() },
      { workspaceId: s.workspaceId, approvalId: a1.id, atMs: 0, authorKind: 'client', authorName: 'Maya', body: 'Please use the orange brand colour', isDecision: true },
    ] });
    await prisma.approval.update({ where: { id: a1.id }, data: { status: 'void' } });
    const v2 = await version(2);
    const { approval: a2, created } = await prisma.$transaction((tx) => approvals.ensureLive(tx, { ...v2, runId: null }, s.userId));
    expect(created).toBe(true);
    const carried = await prisma.reviewComment.findMany({ where: { approvalId: a2.id }, orderBy: { atMs: 'asc' } });
    expect(carried.map((x) => [x.body, x.fromVersion, x.isDecision])).toEqual([
      ['Please use the orange brand colour', 1, true],
      ['Bigger logo here', 1, false],
    ]);
    const view = await get(s, `/approvals/${a2.id}`);
    expect(view.status).toBe(200);
    expect(view.body.comments.every((x: { fromVersion: number }) => x.fromVersion === 1)).toBe(true);
  });
});

describe('G14: the client\'s results report', () => {
  it('admins make a report link; the page shows results without costs; revoking closes it; monthly email', async () => {
    const s = await workspace('report');
    const c = await client(s);
    const p = await project(s, c.id);
    const yt = await account(s, c.id, 'youtube');
    await published(s, { projectId: p.id, clientId: c.id, account: yt, daysAgo: 3 });
    expect((await send(s, 'post', '/analytics/pull', {})).status).toBe(200);
    const ed = await member(s.workspaceId, 'editor', 'report-ed');
    expect((await send(ed, 'post', `/clients/${c.id}/report-links`, {})).status).toBe(403);
    expect((await send(s, 'post', `/clients/${c.id}/report-links`, { monthlyEmail: true })).status).toBe(400); // no contact email yet
    const made = await send(s, 'post', `/clients/${c.id}/report-links`, { rangeDays: 30, expiresInDays: 30 });
    expect(made.status).toBe(201);
    const token = made.body.url.split('/report/')[1] as string;
    const open = () => request(app.getHttpServer()).get(`${API}/client-report`).set('Authorization', `Report ${token}`).set('X-Forwarded-For', nextIp());
    const r = await open();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ clientName: c.name, range: 30 });
    expect(r.body.kpis.find((k: { key: string }) => k.key === 'views').value).toBeGreaterThan(0);
    expect(JSON.stringify(r.body)).not.toMatch(/costUsd|viewsPerUsd/);
    expect((await request(app.getHttpServer()).get(`${API}/client-report`).set('Authorization', 'Report not-a-real-token-at-all-xx')).status).toBe(401);
    expect((await send(s, 'delete', `/report-links/${made.body.link.id}`)).status).toBe(200);
    expect((await open()).status).toBe(401);

    await prisma.client.update({ where: { id: c.id }, data: { contactEmail: 'maya@brewline.test' } });
    const monthly = await send(s, 'post', `/clients/${c.id}/report-links`, { monthlyEmail: true, expiresInDays: 365 });
    expect(monthly.status).toBe(201);
    const mToken = monthly.body.url.split('/report/')[1] as string;
    const reports = app.get(ClientReportsService);
    const first = await reports.sendMonthly();
    expect(first.sent).toBeGreaterThanOrEqual(1);
    const mail = await prisma.outboundMessage.findFirst({ where: { to: 'maya@brewline.test', templateKey: 'client.report' } });
    expect(mail).toBeTruthy();
    expect(mail!.body).not.toContain(mToken);
    const again = await reports.sendMonthly();
    expect(await prisma.outboundMessage.count({ where: { to: 'maya@brewline.test', templateKey: 'client.report' } })).toBe(1);
    expect(again.sent).toBe(0);
    const list = await get(s, `/clients/${c.id}/report-links`);
    expect(list.body.items.map((x: { active: boolean }) => x.active).sort()).toEqual([false, true]);
  });
});

describe('G36: export without deleting; workspace export; owner deletes the workspace', () => {
  it('"Export data" makes the client zip with no deletion clock, and cannot be used to delete', async () => {
    const s = await workspace('export');
    const c = await client(s);
    const r = await send(s, 'post', `/clients/${c.id}/export`);
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: 'exporting', exportOnly: true });
    await app.get(OffboardingService).processPending();
    const e = await get(s, `/clients/${c.id}/export`);
    expect(e.body.export).toMatchObject({ status: 'ready', exportOnly: true });
    expect(e.body.export.export.bytes).toBeGreaterThan(0);
    expect((await get(s, `/clients/${c.id}/offboarding`)).body.offboarding).toBeNull();
    expect((await send(s, 'post', `/clients/${c.id}/offboarding/delete`, { confirmName: c.name })).status).toBe(409);
    expect(await prisma.client.findUnique({ where: { id: c.id } })).toBeTruthy();
  });

  it('the workspace export holds every record of the workspace (secrets left out)', async () => {
    const s = await workspace('wsexport');
    await client(s);
    const r = await send(s, 'post', '/workspace/export');
    expect(r.status).toBe(202);
    await app.get(OffboardingService).processPending();
    const e = await get(s, '/workspace/export');
    expect(e.body.export.status).toBe('ready');
    expect(e.body.export.counts.clients).toBe(1);
    expect(e.body.export.counts.workspace_members).toBeGreaterThanOrEqual(1);
  });

  it('only the owner deletes, typing the name; 30 days to cancel; then the workspace closes and sessions end', async () => {
    const owner = await workspace('delete', 'owner');
    const admin = await member(owner.workspaceId, 'admin', 'delete-admin');
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: owner.workspaceId } });
    expect((await send(admin, 'post', '/workspace/deletion', { confirmName: ws.name })).status).toBe(403);
    expect((await send(owner, 'post', '/workspace/deletion', { confirmName: 'wrong' })).status).toBe(400);
    const r = await send(owner, 'post', '/workspace/deletion', { confirmName: ws.name });
    expect(r.status).toBe(200);
    expect(new Date(r.body.dueAt).getTime() - Date.now()).toBeGreaterThan(29 * DAY);
    expect((await get(admin, '/me')).body.workspace.deletionDueAt).toBe(r.body.dueAt);
    expect((await send(owner, 'delete', '/workspace/deletion')).status).toBe(200);
    expect((await get(owner, '/workspace/deletion')).body.deletion).toBeNull();
    expect((await send(owner, 'post', '/workspace/deletion', { confirmName: ws.name })).status).toBe(200);
    await prisma.workspace.update({ where: { id: ws.id }, data: { deletionDueAt: new Date(Date.now() - 1000) } });
    expect(await app.get(WorkspaceDeletionService).finalizeDue()).toBeGreaterThanOrEqual(1);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).status).toBe('deleted');
    expect(await prisma.session.count({ where: { workspaceId: ws.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, action: { in: ['workspace.deletion_requested', 'workspace.deletion_cancelled', 'workspace.deleted'] } } })).toBe(4);
  });
});
