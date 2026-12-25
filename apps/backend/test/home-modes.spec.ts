/**
 * Home dashboard mode switch (All · Shorts · Story · Audio), migration 0094: projects carry a kind; a story's project is
 * a story; GET /projects?kind= and GET /dashboard?mode= narrow to one kind; run summaries name their project's kind.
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
const nextIp = () => `10.${ipBase}.94.${ipSeq++}`;

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }

async function workspace(key: string): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `Modes ${key}` } });
  const user = await prisma.user.create({ data: { email: `m-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'M', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws.id, userId: user.id };
}
const post = (s: Session, url: string, body: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);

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

describe('home modes (migration 0094)', () => {
  let s: Session;
  let shortsId: string;
  let storyProjectId: string;

  beforeAll(async () => {
    s = await workspace('a');
    const c = await post(s, '/clients', { name: `Modes ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
    expect(c.status).toBe(201);
    const p = await post(s, '/projects', { clientId: c.body.id, title: 'Cafe tips', targetSeconds: 15, videoMode: 'cheap' });
    expect(p.status).toBe(201);
    shortsId = p.body.id;
    const st = await post(s, '/stories', { clientId: c.body.id, idea: 'A lighthouse keeper who trades stories with passing ships', minutes: 6 });
    expect(st.status).toBe(201);
    storyProjectId = st.body.projectId;
  });

  it('a normal project is shorts; a story makes a story project', async () => {
    expect((await get(s, `/projects/${shortsId}`)).body.kind).toBe('shorts');
    expect((await get(s, `/projects/${storyProjectId}`)).body.kind).toBe('story');
  });

  it('GET /projects?kind= lists only that kind; no kind lists all; a bad kind is a 400', async () => {
    const ids = async (q: string) => (await get(s, `/projects${q}`)).body.items.map((p: { id: string }) => p.id);
    expect(await ids('?kind=shorts')).toEqual([shortsId]);
    expect(await ids('?kind=story')).toEqual([storyProjectId]);
    expect(await ids('?kind=audio')).toEqual([]);
    expect((await ids('')).sort()).toEqual([shortsId, storyProjectId].sort());
    expect((await get(s, '/projects?kind=podcast')).status).toBe(400);
  });

  it('GET /dashboard?mode= narrows project and run counts; clients stay workspace-wide; no mode = everything', async () => {
    const video = await prisma.video.findFirstOrThrow({ where: { projectId: storyProjectId } });
    await prisma.workflowRun.create({
      data: { workspaceId: s.workspaceId, projectId: storyProjectId, videoId: video.id, templateKey: 'custom', runMode: 'all_local', videoMode: 'cheap', status: 'completed', finishedAt: new Date(), createdBy: s.userId },
    });
    const dash = async (q: string) => { const r = await get(s, `/dashboard${q}`); expect(r.status).toBe(200); return r.body; };
    const all = await dash('');
    const shorts = await dash('?mode=shorts');
    const story = await dash('?mode=story');
    const audio = await dash('?mode=audio');
    expect(all.mode).toBeNull();
    expect([shorts.mode, story.mode, audio.mode]).toEqual(['shorts', 'story', 'audio']);
    expect([all.projects.total, shorts.projects.total, story.projects.total, audio.projects.total]).toEqual([2, 1, 1, 0]);
    expect([all.runs.completedThisMonth, shorts.runs.completedThisMonth, story.runs.completedThisMonth]).toEqual([1, 0, 1]);
    expect(new Set([all.clients, shorts.clients, story.clients, audio.clients])).toEqual(new Set([1]));
    expect(audio.awaitingApproval.count).toBe(0);
    expect((await get(s, '/dashboard?mode=podcast')).status).toBe(400);
  });

  it('run summaries carry their project kind', async () => {
    const runs = (await get(s, '/runs')).body.items as { projectId: string; projectKind: string }[];
    expect(runs.find((r) => r.projectId === storyProjectId)?.projectKind).toBe('story');
  });

  it('another workspace sees none of it', async () => {
    const other = await workspace('b');
    expect((await get(other, '/dashboard?mode=story')).body.projects.total).toBe(0);
    expect((await get(other, '/projects?kind=story')).body.items).toEqual([]);
  });
});
