/**
 * docs/29 §6.4 outbound webhooks. Admin-only management (closed to API keys); the secret is shown once and stored
 * encrypted; events become signed deliveries drained by the worker loop; failures retry with backoff and end as
 * failed; destinations must be public addresses (SSRF guard), checked again at send time.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHmac } from 'crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { RealtimePublisher } from '../src/platform/realtime';
import { hashPassword } from '../src/modules/auth/public';
import { isPublicAddress, resolveTarget } from '../src/modules/webhooks/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(120_000);
interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
let ipSeq = 1;
const nextIp = () => `10.${150 + Math.floor(Math.random() * 90)}.82.${ipSeq++}`;

async function member(role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const ws = workspaceId ?? (await prisma.workspace.create({ data: { name: 'Hooks', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `hooks-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'H', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws, userId: u.id };
}

// A local receiver: records every request; `reply` decides the status code.
interface Hit { headers: IncomingHttpHeaders; body: string }
let receiver: Server;
let base = '';
const hits: Record<string, Hit[]> = {};
const replies: Record<string, number[]> = {};
function startReceiver() {
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = req.url ?? '/';
      (hits[path] ??= []).push({ headers: req.headers, body });
      res.statusCode = replies[path]?.shift() ?? 200;
      res.end('ok');
    });
  });
  return new Promise<void>((r) => receiver.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`; r(); }));
}
async function until<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 100));
  }
}

let admin: Session;
beforeAll(async () => {
  prisma = new PrismaClient();
  await startReceiver();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  admin = await member('admin');
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  await new Promise((r) => receiver?.close(r));
});

async function endpoint(path: string, events: string[], s: Session = admin) {
  const r = await s.agent.post(`${API}/webhooks`).set('X-CSRF-Token', s.csrf).send({ url: `${base}${path}`, events });
  expect(r.status).toBe(201);
  return r.body as { id: string; secret: string; url: string; events: string[] };
}

describe('SSRF guard', () => {
  it('only public addresses are allowed', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:a00:1', '::', '::7f00:1']) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
  });

  it('refuses private targets, plain http, and credentials in the URL', async () => {
    await expect(resolveTarget('https://127.0.0.1/x', false)).rejects.toThrow();
    await expect(resolveTarget('https://10.0.0.5/x', false)).rejects.toThrow();
    await expect(resolveTarget('https://169.254.169.254/latest/meta-data', false)).rejects.toThrow();
    await expect(resolveTarget('https://localhost/x', false)).rejects.toThrow();
    await expect(resolveTarget('https://[::ffff:127.0.0.1]/x', false)).rejects.toThrow();
    await expect(resolveTarget('https://[::ffff:7f00:1]/x', false)).rejects.toThrow();
    await expect(resolveTarget('https://[::1]/x', false)).rejects.toThrow();
    await expect(resolveTarget('http://8.8.8.8/x', false)).rejects.toThrow();
    await expect(resolveTarget('https://user:pw@8.8.8.8/x', false)).rejects.toThrow();
    await expect(resolveTarget('ftp://8.8.8.8/x', false)).rejects.toThrow();
    await expect(resolveTarget('https://8.8.8.8/hook', false)).resolves.toMatchObject({ address: '8.8.8.8' });
  });
});

describe('managing endpoints', () => {
  it('an admin creates one; the secret is shown once and stored encrypted', async () => {
    const e = await endpoint('/create', ['post.published']);
    expect(e.secret).toMatch(/^whsec_/);
    const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } });
    expect(row.secretEnc).not.toContain(e.secret);
    const list = await admin.agent.get(`${API}/webhooks`);
    expect(list.status).toBe(200);
    const item = list.body.items.find((x: { id: string }) => x.id === e.id);
    expect(item).toBeTruthy();
    expect(item.secret).toBeUndefined();
    expect(list.body.events).toContain('run.completed');
    expect(await prisma.auditLog.count({ where: { targetId: e.id, action: 'webhook.create' } })).toBe(1);
  });

  it('rejects unknown events and bad URLs', async () => {
    const bad = await admin.agent.post(`${API}/webhooks`).set('X-CSRF-Token', admin.csrf).send({ url: `${base}/x`, events: ['nope'] });
    expect(bad.status).toBe(400);
    const badUrl = await admin.agent.post(`${API}/webhooks`).set('X-CSRF-Token', admin.csrf).send({ url: 'not a url', events: ['ping'.replace('ping', 'post.failed')] });
    expect(badUrl.status).toBe(400);
  });

  it('editors and API keys cannot manage webhooks', async () => {
    const ed = await member('editor', admin.workspaceId);
    expect((await ed.agent.get(`${API}/webhooks`)).status).toBe(403);
    const k = await admin.agent.post(`${API}/api-keys`).set('X-CSRF-Token', admin.csrf).send({ name: 'hooks', scopes: ['read', 'write', 'spend'] });
    expect(k.status).toBe(201);
    const viaKey = await request(app.getHttpServer()).get(`${API}/webhooks`).set('Authorization', `Bearer ${k.body.key}`);
    expect(viaKey.status).toBe(403);
    const mk = await request(app.getHttpServer()).post(`${API}/webhooks`).set('Authorization', `Bearer ${k.body.key}`).send({ url: `${base}/k`, events: ['post.failed'] });
    expect(mk.status).toBe(403);
  });

  it('another workspace cannot see or delete it', async () => {
    const e = await endpoint('/tenant', ['post.failed']);
    const other = await member('admin');
    expect((await other.agent.get(`${API}/webhooks`)).body.items.some((x: { id: string }) => x.id === e.id)).toBe(false);
    expect((await other.agent.delete(`${API}/webhooks/${e.id}`).set('X-CSRF-Token', other.csrf)).status).toBe(404);
    expect((await admin.agent.delete(`${API}/webhooks/${e.id}`).set('X-CSRF-Token', admin.csrf)).status).toBe(204);
  });
});

describe('delivery', () => {
  it('a test ping arrives signed', async () => {
    const e = await endpoint('/ping', ['post.published']);
    const t = await admin.agent.post(`${API}/webhooks/${e.id}/test`).set('X-CSRF-Token', admin.csrf);
    expect(t.status).toBe(201);
    const hit = await until(() => hits['/ping']?.[0]);
    expect(hit.headers['x-creatorflow-event']).toBe('ping');
    expect(hit.headers['x-creatorflow-delivery']).toBe(t.body.deliveryId);
    const ts = String(hit.headers['x-creatorflow-timestamp']);
    const want = `v1=${createHmac('sha256', e.secret).update(`${ts}.${hit.body}`).digest('hex')}`;
    expect(hit.headers['x-creatorflow-signature']).toBe(want);
    expect(JSON.parse(hit.body)).toMatchObject({ type: 'ping', workspaceId: admin.workspaceId });
    const d = await until(async () => (await prisma.webhookDelivery.findUnique({ where: { id: t.body.deliveryId } }))?.status === 'sent');
    expect(d).toBe(true);
  });

  it('workspace events reach only subscribed endpoints of that workspace', async () => {
    const pub = await endpoint('/pub', ['post.published']);
    await endpoint('/fail-only', ['post.failed']);
    const other = await member('admin');
    await endpoint('/other-ws', ['post.published'], other);
    const rt = app.get(RealtimePublisher);
    rt.workspace(admin.workspaceId, { type: 'post.updated', payload: { postId: '00000000-0000-4000-8000-000000000001', status: 'published' } });
    rt.workspace(admin.workspaceId, { type: 'post.updated', payload: { postId: '00000000-0000-4000-8000-000000000001', status: 'publishing' } }); // not an event
    const hit = await until(() => hits['/pub']?.[0]);
    expect(JSON.parse(hit.body)).toMatchObject({ type: 'post.published', data: { postId: '00000000-0000-4000-8000-000000000001' } });
    await new Promise((r) => setTimeout(r, 600));
    expect(hits['/fail-only']).toBeUndefined();
    expect(hits['/other-ws']).toBeUndefined();
    expect(await prisma.webhookDelivery.count({ where: { endpointId: pub.id } })).toBe(1);
  });

  it('run status maps to run.* events', async () => {
    await endpoint('/runs', ['run.completed', 'run.gate_waiting']);
    const rt = app.get(RealtimePublisher);
    rt.publish('00000000-0000-4000-8000-000000000002', admin.workspaceId, [{ type: 'run.status', payload: { runId: '00000000-0000-4000-8000-000000000002', status: 'waiting', gateReason: 'client_approval' } }]);
    await until(() => hits['/runs']?.length);
    rt.workspace(admin.workspaceId, { type: 'run.status', payload: { runId: '00000000-0000-4000-8000-000000000002', status: 'completed' } });
    await until(() => (hits['/runs']?.length ?? 0) >= 2);
    const types = hits['/runs']!.map((h) => JSON.parse(h.body).type).sort();
    expect(types).toEqual(['run.completed', 'run.gate_waiting']);
  });

  it('a failing receiver is retried, then the delivery succeeds', async () => {
    replies['/flaky'] = [500, 503];
    const e = await endpoint('/flaky', ['post.failed']);
    app.get(RealtimePublisher).workspace(admin.workspaceId, { type: 'post.updated', payload: { postId: '00000000-0000-4000-8000-000000000003', status: 'failed' } });
    const d = await until(async () => {
      const x = await prisma.webhookDelivery.findFirst({ where: { endpointId: e.id } });
      return x?.status === 'sent' ? x : null;
    });
    expect(d.attempts).toBe(3);
    expect(hits['/flaky']).toHaveLength(3);
    expect(new Set(hits['/flaky']!.map((h) => h.headers['x-creatorflow-delivery'])).size).toBe(1); // same delivery id on retries
    const list = await admin.agent.get(`${API}/webhooks/${e.id}/deliveries`);
    expect(list.body.items[0]).toMatchObject({ status: 'sent', attempts: 3, lastStatus: 200 });
    expect((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } })).failures).toBe(0);
  });

  it('a receiver that keeps failing ends as failed; a disabled endpoint gets nothing', async () => {
    replies['/dead'] = Array(10).fill(500);
    const e = await endpoint('/dead', ['post.failed']);
    const t = await admin.agent.post(`${API}/webhooks/${e.id}/test`).set('X-CSRF-Token', admin.csrf);
    const d = await until(async () => {
      const x = await prisma.webhookDelivery.findUnique({ where: { id: t.body.deliveryId } });
      return x?.status === 'failed' ? x : null;
    }, 60_000);
    expect(d.attempts).toBe(6);
    expect(d.lastStatus).toBe(500);

    const off = await admin.agent.patch(`${API}/webhooks/${e.id}`).set('X-CSRF-Token', admin.csrf).send({ enabled: false });
    expect(off.body).toMatchObject({ enabled: false });
    const before = hits['/dead']!.length;
    app.get(RealtimePublisher).workspace(admin.workspaceId, { type: 'post.updated', payload: { postId: '00000000-0000-4000-8000-000000000004', status: 'failed' } });
    await new Promise((r) => setTimeout(r, 600));
    expect(hits['/dead']!.length).toBe(before);
  });
});
