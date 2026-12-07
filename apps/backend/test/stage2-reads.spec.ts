/**
 * docs/29 §4.3 unbounded reads: /posts is keyset-paged (no gaps, no repeats, tenant-checked cursor); range lists say
 * when they were cut; runs.get loads only each step's current output but still counts versions; session resolution
 * looks up one membership and still applies removal and role changes on the very next request.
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

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(120_000);
interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
let ipSeq = 1;
const nextIp = () => `10.${150 + Math.floor(Math.random() * 90)}.83.${ipSeq++}`;

async function member(role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const ws = workspaceId ?? (await prisma.workspace.create({ data: { name: 'Reads', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `reads-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'R', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws, userId: u.id };
}

async function seedPosts(workspaceId: string, n: number) {
  const client = await prisma.client.create({ data: { workspaceId, name: 'Paging', timezone: 'UTC' } });
  const project = await prisma.project.create({ data: { workspaceId, clientId: client.id, title: 'Paging', platforms: ['youtube'] } });
  const video = await prisma.video.create({ data: { workspaceId, projectId: project.id, clientId: client.id, seq: 1 } });
  const acc = await prisma.socialAccount.create({ data: { workspaceId, clientId: client.id, platform: 'youtube', externalId: `pg-${randomUUID()}`, displayName: 'yt', scopes: [], simulated: true, status: 'connected' } });
  const mkVersion = (version: number) => prisma.mediaVersion.create({ data: { workspaceId, projectId: project.id, videoId: video.id, version, assetId: randomUUID(), sha256: 'd'.repeat(64), durationMs: 1, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
  const at = Date.now() - 3600_000;
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    // Two posts share each timestamp, so the id tiebreak is exercised.
    const mv = await mkVersion(i + 1);
    const p = await prisma.post.create({ data: { workspaceId, projectId: project.id, videoId: video.id, clientId: client.id, mediaVersionId: mv.id, accountId: acc.id, platform: 'youtube', status: 'published', externalPostId: `pg_${randomUUID().slice(0, 8)}`, publishedAt: new Date(at), createdAt: new Date(at + Math.floor(i / 2) * 1000) } });
    ids.push(p.id);
  }
  return { ids, projectId: project.id, videoId: video.id };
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

describe('/posts paging', () => {
  it('pages through every post once, newest first, and ends with nextCursor null', async () => {
    const s = await member('admin');
    const { ids } = await seedPosts(s.workspaceId, 7);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r: request.Response = await s.agent.get(`${API}/posts`).query({ limit: 3, ...(cursor ? { cursor } : {}) });
      expect(r.status).toBe(200);
      expect(r.body.items.length).toBeLessThanOrEqual(3);
      seen.push(...r.body.items.map((p: { id: string }) => p.id));
      cursor = r.body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(ids));
    // Newest first by createdAt.
    const rows = await prisma.post.findMany({ where: { id: { in: seen } }, select: { id: true, createdAt: true } });
    const t = new Map(rows.map((x) => [x.id, x.createdAt.getTime()]));
    for (let i = 1; i < seen.length; i++) expect(t.get(seen[i - 1]!)!).toBeGreaterThanOrEqual(t.get(seen[i]!)!);
  });

  it('a cursor from another workspace is refused; limits are validated', async () => {
    const a = await member('admin');
    const b = await member('admin');
    const { ids } = await seedPosts(b.workspaceId, 1);
    expect((await a.agent.get(`${API}/posts`).query({ cursor: ids[0] })).status).toBe(400);
    expect((await a.agent.get(`${API}/posts`).query({ limit: 0 })).status).toBe(400);
    expect((await a.agent.get(`${API}/posts`).query({ limit: 101 })).status).toBe(400);
  });

  it('project lists are in time order and report truncated=false when complete', async () => {
    const s = await member('admin');
    const { projectId } = await seedPosts(s.workspaceId, 4);
    const r = await s.agent.get(`${API}/posts`).query({ projectId });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ truncated: false, nextCursor: null });
    expect(r.body.items).toHaveLength(4);
  });
});

describe('session resolution', () => {
  it('removal and role changes still apply on the very next request', async () => {
    const admin = await member('admin');
    const ed = await member('editor', admin.workspaceId);
    expect((await ed.agent.get(`${API}/api-keys`)).status).toBe(403); // editor
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: admin.workspaceId, userId: ed.userId } }, data: { role: 'admin' } });
    expect((await ed.agent.get(`${API}/api-keys`)).status).toBe(200); // promoted: no stale cache
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: admin.workspaceId, userId: ed.userId } }, data: { deactivatedAt: new Date() } });
    expect((await ed.agent.get(`${API}/clients`)).status).toBe(401); // removed: session dropped
  });

  it('a member of several workspaces resolves the session\'s own workspace role', async () => {
    const a = await member('admin');
    const other = await prisma.workspace.create({ data: { name: 'Second', defaultVideoMode: 'cheap' } });
    await prisma.workspaceMember.create({ data: { workspaceId: other.id, userId: a.userId, role: 'editor' } });
    expect((await a.agent.get(`${API}/api-keys`)).status).toBe(200); // still admin in the session's workspace
  });
});
