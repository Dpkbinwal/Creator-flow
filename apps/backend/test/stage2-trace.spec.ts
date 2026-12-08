/**
 * docs/29 §4.4 tracing (W3C Trace Context): a request continues the caller's traceparent (or starts a trace) and
 * echoes its own span; a run started by that request carries the same trace id into every queued step job, including
 * steps enqueued later by other jobs; invalid or all-zero ids start a fresh trace.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { formatTraceparent, newSpanId, newTraceId, parseTraceparent, spanFrom } from '../src/platform/trace';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(180_000);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

it('parses and formats traceparent; bad or zero ids start a new trace', () => {
  const t = newTraceId(), s = newSpanId();
  expect(parseTraceparent(formatTraceparent(t, s))).toEqual({ traceId: t, parentSpanId: s });
  expect(parseTraceparent(`00-${'0'.repeat(32)}-${s}-01`)).toBeNull();
  expect(parseTraceparent(`00-${t}-${'0'.repeat(16)}-01`)).toBeNull();
  expect(parseTraceparent('garbage')).toBeNull();
  const child = spanFrom(formatTraceparent(t, s));
  expect(child).toMatchObject({ traceId: t, parentSpanId: s });
  expect(child.spanId).not.toBe(s);
  expect(spanFrom(undefined).parentSpanId).toBeNull();
});

it('a request continues the caller’s trace and echoes its own span', async () => {
  const t = newTraceId(), s = newSpanId();
  const r = await request(app.getHttpServer()).get('/health/live').set('traceparent', formatTraceparent(t, s));
  const back = parseTraceparent(r.headers.traceparent);
  expect(back?.traceId).toBe(t);
  expect(back?.parentSpanId).not.toBe(s);
  const fresh = parseTraceparent((await request(app.getHttpServer()).get('/health/live')).headers.traceparent);
  expect(fresh?.traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(fresh?.traceId).not.toBe(t);
});

it('every step job of a run carries the trace of the request that started it', async () => {
  const ws = (await prisma.workspace.create({ data: { name: 'Trace', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `trace-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'T', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'editor' } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const login = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.96.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`).send({ email: u.email, password: PW });
  const csrf = login.body.csrfToken as string;
  const client = await prisma.client.create({ data: { workspaceId: ws, name: 'Trace Co', lockedNiche: { title: 'Cold brew coffee', audience: 'home baristas' } } });
  const p = await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId: client.id, title: 'Traced', targetSeconds: 15 });
  const t = newTraceId();
  const run = await agent.post(`${API}/projects/${p.body.id}/runs`).set('X-CSRF-Token', csrf).set('traceparent', formatTraceparent(t, newSpanId())).send({ templateKey: 'custom', nodes: ['research', 'script'], topic: 'Cold brew ratios', targetSeconds: 15 });
  expect(run.status).toBe(201);
  let status = '';
  for (const end = Date.now() + 120_000; Date.now() < end && !['completed', 'failed'].includes(status);) {
    await new Promise((r) => setTimeout(r, 200));
    status = (await agent.get(`${API}/runs/${run.body.runId}`)).body.status;
  }
  expect(status).toBe('completed');
  const jobs = await prisma.$queryRaw<{ name: string; tp: string | null }[]>`SELECT name, payload->>'traceparent' AS tp FROM outbox_events WHERE payload->>'runId' = ${run.body.runId}`;
  expect(jobs.length).toBeGreaterThanOrEqual(2); // research, then script (enqueued by the research job)
  for (const j of jobs) expect(parseTraceparent(j.tp)?.traceId).toBe(t);
  // Each job is its own span.
  expect(new Set(jobs.map((j) => parseTraceparent(j.tp)?.parentSpanId)).size).toBe(jobs.length);
});
