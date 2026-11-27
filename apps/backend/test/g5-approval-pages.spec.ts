/**
 * G5 (docs/22), FR-APR-06: the approval queue is cursor-paged. Walking the pages gives exactly the one-shot order
 * (due date, none last; then newest; ties on equal timestamps broken by id), with nothing skipped or repeated; the
 * counts describe the whole filter; search covers project title and client name; a cursor never crosses workspaces.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';

jest.setTimeout(120_000);
const PW = 'correct horse battery staple';
const HOUR = 3_600_000;

describe('FR-APR-06: approval queue pages', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let agent: request.Agent;
  let other: request.Agent;
  let ws = '';
  const made: string[] = [];

  async function tenant(tag: string, ip: string) {
    const w = (await prisma.workspace.create({ data: { name: `Pages ${tag}` } })).id;
    const u = await prisma.user.create({ data: { email: `pages-${tag}-${Date.now()}@test.local`, name: tag, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: w, userId: u.id, role: 'owner' } });
    const ag = request.agent(app.getHttpServer());
    const csrf = (await ag.post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({ email: u.email, password: PW })).body.csrfToken as string;
    return { w, ag, csrf };
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    const media = app.get(MediaService);
    const t = await tenant('a', '10.68.1.1');
    ws = t.w; agent = t.ag;
    other = (await tenant('b', '10.68.1.2')).ag;

    // Two clients/projects, one video each; approvals spread over both with mixed and tied due dates.
    const projects: string[] = [];
    for (const [client, title] of [['Acme Foods', 'Spring menu'], ['Zen Yoga', 'Morning flow']]) {
      const c = await t.ag.post('/api/v1/clients').set('X-CSRF-Token', t.csrf).send({ name: client, defaultPlatforms: ['youtube'] });
      projects.push((await t.ag.post('/api/v1/projects').set('X-CSRF-Token', t.csrf).send({ clientId: c.body.id, title, targetSeconds: 15 })).body.id);
    }
    const tie = new Date(Date.now() + 5 * HOUR);
    const created = new Date(Date.now() - HOUR); // the same created_at on several rows: the id breaks the tie
    const plan: { p: number; due: Date | null; status: string }[] = [
      { p: 0, due: tie, status: 'pending' }, { p: 1, due: tie, status: 'pending' }, { p: 0, due: tie, status: 'changes_requested' },
      { p: 1, due: null, status: 'pending' }, { p: 0, due: null, status: 'approved' }, { p: 1, due: null, status: 'pending' },
      { p: 0, due: new Date(Date.now() - 2 * HOUR), status: 'pending' }, // overdue
      { p: 1, due: new Date(Date.now() + 48 * HOUR), status: 'approved' }, { p: 0, due: new Date(Date.now() + 1 * HOUR), status: 'void' },
    ];
    const videos: { id: string; projectId: string }[] = [];
    for (const projectId of projects) {
      const clientId = (await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).clientId;
      videos.push({ id: (await prisma.video.create({ data: { workspaceId: ws, projectId, clientId, seq: 7, origin: 'schedule', status: 'in_review', topic: 'Paged' } })).id, projectId });
    }
    let version = 0;
    for (const x of plan) {
      const v = videos[x.p]!;
      const body = Buffer.from(`fake mp4 ${randomUUID()}`);
      const asset = await media.put({ workspaceId: ws, projectId: v.projectId, videoId: v.id, kind: 'render', body, mime: 'video/mp4', idempotencyKey: `pages-${randomUUID()}` });
      const sha = createHash('sha256').update(body).digest('hex');
      const mv = await prisma.mediaVersion.create({ data: { workspaceId: ws, projectId: v.projectId, videoId: v.id, version: ++version, assetId: asset.id, sha256: sha, durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: body.length, qcStatus: 'pass' } });
      const ap = await prisma.approval.create({ data: { workspaceId: ws, projectId: v.projectId, videoId: v.id, mediaVersionId: mv.id, sha256: sha, status: x.status, dueAt: x.due, createdAt: created, ...(x.status === 'approved' || x.status === 'changes_requested' ? { decidedAt: new Date(created.getTime() + (x.status === 'approved' ? 2 : 1) * HOUR), decidedByName: 'Client' } : {}) } });
      made.push(ap.id);
    }
    // One pending item was sent and opened; the others with links were never opened.
    await prisma.reviewLink.create({ data: { workspaceId: ws, approvalId: made[0]!, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 99 * HOUR), lastUsedAt: new Date() } });
    await prisma.reviewLink.create({ data: { workspaceId: ws, approvalId: made[1]!, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 99 * HOUR) } });
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  const ids = (b: { items: { id: string }[] }) => b.items.map((i) => i.id);

  it('walking the pages gives the one-shot order exactly, nothing skipped or repeated', async () => {
    for (const status of ['all', 'open', 'pending']) {
      const whole = await agent.get(`/api/v1/approvals?status=${status}&limit=200`);
      expect(whole.status).toBe(200);
      expect(whole.body.nextCursor).toBeNull();
      const walked: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 20; i++) {
        const r = await agent.get(`/api/v1/approvals?status=${status}&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        expect(r.status).toBe(200);
        expect(r.body.items.length).toBeLessThanOrEqual(2);
        walked.push(...ids(r.body));
        cursor = r.body.nextCursor;
        if (!cursor) break;
      }
      expect(walked).toEqual(ids(whole.body));
      expect(new Set(walked).size).toBe(walked.length);
    }
    const all = (await agent.get('/api/v1/approvals?status=all&limit=200')).body;
    expect(all.items).toHaveLength(9);
    // Due date ascending with the undated last, and the overdue one first.
    const due = all.items.map((i: { dueAt: string | null }) => i.dueAt);
    const dated = due.filter(Boolean);
    expect(due.slice(0, dated.length)).toEqual(dated);
    expect([...dated].sort()).toEqual(dated);
    expect(all.items[0].id).toBe(made[6]);
    expect(all.items[0].overdue).toBe(true);
  });

  it('counts describe the whole filter, whatever the page', async () => {
    const r = await agent.get('/api/v1/approvals?status=approved&limit=1');
    expect(r.body.items).toHaveLength(1);
    expect(r.body.counts).toMatchObject({ all: 9, pending: 5, changes_requested: 1, open: 6, approved: 2, void: 1, overdue: 1, unopened: 1 });
    expect(r.body.counts.avgTurnaroundMs).toBe(2 * HOUR);
  });

  it('searches project title and client name; the counts follow the search', async () => {
    const byClient = (await agent.get(`/api/v1/approvals?status=all&q=${encodeURIComponent('zen')}`)).body;
    expect(byClient.items).toHaveLength(4);
    expect(byClient.items.every((i: { clientName: string }) => i.clientName === 'Zen Yoga')).toBe(true);
    expect(byClient.counts.all).toBe(4);
    const byTitle = (await agent.get(`/api/v1/approvals?status=all&q=${encodeURIComponent('SPRING')}`)).body;
    expect(byTitle.items).toHaveLength(5);
    expect((await agent.get(`/api/v1/approvals?status=all&q=${encodeURIComponent('100%_')}`)).body.items).toHaveLength(0);
  });

  it('rejects a bad cursor or limit, and a cursor from another workspace shows nothing of it', async () => {
    expect((await agent.get('/api/v1/approvals?cursor=nope')).status).toBe(400);
    expect((await agent.get('/api/v1/approvals?limit=500')).status).toBe(400);
    const r = await other.get(`/api/v1/approvals?status=all&cursor=${made[0]}`);
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(0);
    expect(r.body.counts.all).toBe(0);
  });
});
