/**
 * docs/29 §4.1 execution lanes: render steps (edit, qc) go through their own `render` queue, so a long render never
 * blocks a short step; everything else stays on `orchestration`, scene tasks on `ai-cloud`. The reconciler looks a
 * lost job up in the lane its outbox row was relayed to.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { laneOf } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { QueueService } from '../src/platform/queues';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(300_000);
interface Session { agent: TestAgent; csrf: string }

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

it('lane map: edit and qc are render work; the rest is orchestration', () => {
  expect(laneOf('edit')).toBe('render');
  expect(laneOf('qc')).toBe('render');
  for (const n of ['start', 'script', 'story', 'voice', 'image', 'video', 'approval', 'publish']) expect(laneOf(n)).toBe('orchestration');
});

it('a run relays its render steps to the render queue and the rest to orchestration', async () => {
  const w = await prisma.workspace.create({ data: { name: 'Lanes', defaultVideoMode: 'cheap' } });
  const u = await prisma.user.create({ data: { email: `lanes-${Date.now()}@test.local`, name: 'L', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: u.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const login = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.200.${Math.floor(Math.random() * 250)}.9`).send({ email: u.email, password: PW });
  const s: Session = { agent, csrf: login.body.csrfToken };
  const send = (url: string, body: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
  const clientId = (await send('/clients', { name: 'Lane client', defaultPlatforms: ['youtube'] })).body.id;
  const projectId = (await send('/projects', { clientId, title: 'Lanes', targetSeconds: 15, videoMode: 'cheap' })).body.id;
  const r = await send(`/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Lanes', targetSeconds: 15 });
  expect(r.status).toBe(201);
  const runId = r.body.runId as string;
  const end = Date.now() + 240_000;
  let status = '';
  while (Date.now() < end && !['completed', 'failed', 'waiting'].includes(status)) {
    status = (await s.agent.get(`${API}/runs/${runId}`)).body.status;
    await new Promise((res) => setTimeout(res, 300));
  }
  expect(['completed', 'waiting']).toContain(status); // qc may stop at a review gate
  const steps = await prisma.workflowStep.findMany({ where: { runId, node: { in: ['script', 'story', 'edit'] } } });
  const lanes = Object.fromEntries(await Promise.all(steps.map(async (st) => [st.node, (await prisma.outboxEvent.findUniqueOrThrow({ where: { id: st.jobId! } })).queue])));
  expect(lanes).toEqual({ script: 'orchestration', story: 'orchestration', edit: 'render' });
  const edit = steps.find((x) => x.node === 'edit')!;
  const q = app.get(QueueService);
  expect(await q.queue('render').getJob(edit.jobId!)).toBeTruthy();
  expect(await q.queue('orchestration').getJob(edit.jobId!)).toBeFalsy();
});
