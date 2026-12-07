/**
 * docs/29 §6.1 API keys. Bearer cfk_… acts as its maker (current role), only on routes marked @ApiKeyAllowed and only
 * within its scopes; no CSRF (no cookie); keys cannot manage keys, approve, bill or reach platform routes; revoked,
 * expired and orphaned keys stop working; only the hash is stored and the key is shown once.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { createHash } from 'crypto';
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
const nextIp = () => `10.${150 + Math.floor(Math.random() * 90)}.81.${ipSeq++}`;

async function member(role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const ws = workspaceId ?? (await prisma.workspace.create({ data: { name: 'Keys', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `keys-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'K', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws, userId: u.id };
}
const http = () => request(app.getHttpServer());
const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });
let admin: Session;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  admin = await member('admin');
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

async function newKey(scopes: string[], s: Session = admin, extra: object = {}) {
  const r = await s.agent.post(`${API}/api-keys`).set('X-CSRF-Token', s.csrf).send({ name: `n8n ${scopes.join('+')}`, scopes, ...extra });
  expect(r.status).toBe(201);
  return r.body as { id: string; key: string; prefix: string; scopes: string[] };
}

describe('managing keys', () => {
  it('an admin creates a key; it is shown once and only its hash is stored', async () => {
    const k = await newKey(['read']);
    expect(k.key).toMatch(/^cfk_[\w-]{40,}$/);
    expect(k.prefix).toBe(k.key.slice(0, 12));
    const row = await prisma.apiKey.findUniqueOrThrow({ where: { id: k.id } });
    expect(row.tokenHash).toBe(createHash('sha256').update(k.key).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(k.key);
    const list = (await admin.agent.get(`${API}/api-keys`)).body.items as { id: string; status: string; key?: string }[];
    expect(list.find((x) => x.id === k.id)).toMatchObject({ status: 'active' });
    expect(JSON.stringify(list)).not.toContain(k.key);
    expect(await prisma.auditLog.count({ where: { targetId: k.id, action: 'api_key.create' } })).toBe(1);
  });

  it('validates the name, scopes and expiry; editors cannot manage keys', async () => {
    const bad = await admin.agent.post(`${API}/api-keys`).set('X-CSRF-Token', admin.csrf).send({ name: '', scopes: ['root'], expiresInDays: 9999 });
    expect(bad.status).toBe(400);
    const editor = await member('editor', admin.workspaceId);
    expect((await editor.agent.get(`${API}/api-keys`)).status).toBe(403);
  });
});

describe('calling the API with a key', () => {
  it('reads without a cookie or CSRF token, as the key\'s workspace only', async () => {
    const k = await newKey(['read']);
    const c = await admin.agent.post(`${API}/clients`).set('X-CSRF-Token', admin.csrf).send({ name: 'Key client', defaultPlatforms: ['youtube'] });
    const r = await http().get(`${API}/clients`).set(bearer(k.key));
    expect(r.status).toBe(200);
    expect(r.body.items.map((x: { id: string }) => x.id)).toContain(c.body.id);
    const other = await member('admin');
    const theirs = await other.agent.post(`${API}/clients`).set('X-CSRF-Token', other.csrf).send({ name: 'Other', defaultPlatforms: ['youtube'] });
    expect((await http().get(`${API}/clients/${theirs.body.id}`).set(bearer(k.key))).status).toBe(404);
  });

  it('scopes: a read key cannot create; a write key can (no CSRF needed); a spend key starts a run', async () => {
    const read = await newKey(['read']);
    const clientId = (await http().get(`${API}/clients`).set(bearer(read.key))).body.items[0].id;
    const project = { clientId, title: 'Via API', targetSeconds: 15, videoMode: 'cheap' };
    const denied = await http().post(`${API}/projects`).set(bearer(read.key)).send(project);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatchObject({ code: 'INSUFFICIENT_SCOPE', details: { required: ['write'] } });
    const write = await newKey(['read', 'write']);
    const p = await http().post(`${API}/projects`).set(bearer(write.key)).send(project);
    expect(p.status).toBe(201);
    expect((await http().post(`${API}/projects/${p.body.id}/runs`).set(bearer(write.key)).send({ templateKey: 'custom', nodes: ['script'], topic: 'x' })).status).toBe(403);
    const spend = await newKey(['spend']);
    const run = await http().post(`${API}/projects/${p.body.id}/runs`).set(bearer(spend.key)).send({ templateKey: 'custom', nodes: ['script'], topic: 'API run', targetSeconds: 15 });
    expect(run.status).toBe(201);
    await admin.agent.post(`${API}/runs/${run.body.runId}/commands`).set('X-CSRF-Token', admin.csrf).send({ command: 'stop' });
  });

  it('closed by default: approvals, team, billing, key management and platform routes refuse keys', async () => {
    const k = await newKey(['read', 'write', 'spend', 'publish']);
    for (const [method, url] of [['get', '/team'], ['get', '/billing'], ['get', '/billing/limits'], ['get', '/api-keys'], ['post', '/api-keys'], ['get', '/platform/workspaces'], ['post', '/runs/00000000-0000-4000-8000-000000000000/gates/approval']] as const) {
      const r = await http()[method](`${API}${url}`).set(bearer(k.key)).send({});
      expect([url, r.status]).toEqual([url, 403]);
    }
  });

  it('revoked, expired, unknown and orphaned keys stop working', async () => {
    const k = await newKey(['read']);
    expect((await http().get(`${API}/projects`).set(bearer(k.key))).status).toBe(200);
    expect((await admin.agent.delete(`${API}/api-keys/${k.id}`).set('X-CSRF-Token', admin.csrf)).status).toBe(204);
    expect((await http().get(`${API}/projects`).set(bearer(k.key))).status).toBe(401);
    expect((await http().get(`${API}/projects`).set(bearer('cfk_not-a-real-key'))).status).toBe(401);
    const e = await newKey(['read']);
    await prisma.apiKey.update({ where: { id: e.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await http().get(`${API}/projects`).set(bearer(e.key))).status).toBe(401);
    // The maker leaves the workspace: their keys stop.
    const second = await member('admin', admin.workspaceId);
    const o = await newKey(['read'], second);
    expect((await http().get(`${API}/projects`).set(bearer(o.key))).status).toBe(200);
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: admin.workspaceId, userId: second.userId } }, data: { deactivatedAt: new Date() } });
    expect((await http().get(`${API}/projects`).set(bearer(o.key))).status).toBe(401);
  });

  it('a session cookie still needs CSRF; a key never weakens the cookie path', async () => {
    const r = await admin.agent.post(`${API}/projects`).send({});
    expect(r.status).toBe(403);
  });
});
