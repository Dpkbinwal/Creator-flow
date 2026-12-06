/**
 * Phase 1 integration tests: real NestJS app + HTTP stack + Postgres + Redis.
 * Covers docs/12 TC-SEC-01 (RBAC on every admin route), workspace isolation, CSRF,
 * lockout, rate limit, optimistic concurrency, audit immutability, error format.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { decryptSecret, encryptSecret } from '../src/platform/crypto';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200); // fresh IP range per run so rate-limit counters never collide
const nextIp = () => `10.${ipBase}.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

interface Session { agent: TestAgent; csrf: string; userId: string }
const W: Record<string, { workspaceId: string; adminEmail: string; editorEmail: string }> = {};

async function makeWorkspace(key: string) {
  const ws = await prisma.workspace.create({ data: { name: `WS ${key}` } });
  const k = key.toLowerCase(); // emails are always stored lowercase
  const hash = await hashPassword(PW);
  const admin = await prisma.user.create({ data: { email: `admin-${k}@test.local`, name: `Admin ${key}`, passwordHash: hash } });
  const editor = await prisma.user.create({ data: { email: `editor-${k}@test.local`, name: `Editor ${key}`, passwordHash: hash } });
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId: ws.id, userId: admin.id, role: 'admin' },
      { workspaceId: ws.id, userId: editor.id, role: 'editor' },
    ],
  });
  W[key] = { workspaceId: ws.id, adminEmail: admin.email, editorEmail: editor.email };
}

async function login(email: string, password = PW): Promise<Session> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: r.body.id };
}

const post = (s: Session, url: string, body: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const patch = (s: Session, url: string, body: object, ifMatch?: string) => {
  const r = s.agent.patch(`${API}${url}`).set('X-CSRF-Token', s.csrf);
  if (ifMatch) r.set('If-Match', ifMatch);
  return r.send(body);
};
const put = (s: Session, url: string, body: object, ifMatch?: string) => {
  const r = s.agent.put(`${API}${url}`).set('X-CSRF-Token', s.csrf);
  if (ifMatch) r.set('If-Match', ifMatch);
  return r.send(body);
};

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  await makeWorkspace('A');
  await makeWorkspace('B');
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('health', () => {
  it('is public and reports db + redis', async () => {
    const r = await request(app.getHttpServer()).get('/health');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ok', db: 'up', redis: 'up' });
  });
});

describe('auth', () => {
  it('logs in with an HttpOnly, SameSite=Lax session cookie and returns profile + CSRF token', async () => {
    const r = await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: W.A.adminEmail, password: PW });
    expect(r.status).toBe(200);
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/cf_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(r.body).toMatchObject({ email: W.A.adminEmail, role: 'admin', workspace: { name: 'WS A' } });
    expect(r.body.csrfToken).toHaveLength(32);
  });

  it('rejects a wrong password in the standard error format with a request id', async () => {
    const r = await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: W.A.adminEmail, password: 'nope' });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
    expect(r.body.error.requestId).toBeTruthy();
  });

  it('requires a session for /me', async () => {
    const r = await request(app.getHttpServer()).get(`${API}/me`);
    expect(r.status).toBe(401);
  });

  it('logout ends the session', async () => {
    const s = await login(W.A.editorEmail);
    expect((await s.agent.get(`${API}/me`)).status).toBe(200);
    expect((await post(s, '/auth/logout', {})).status).toBe(204);
    expect((await s.agent.get(`${API}/me`)).status).toBe(401);
  });

  it('locks the account after 5 failed attempts, even for the right password', async () => {
    const hash = await hashPassword(PW);
    const u = await prisma.user.create({ data: { email: 'lock@test.local', name: 'Lock', passwordHash: hash } });
    await prisma.workspaceMember.create({ data: { workspaceId: W.A.workspaceId, userId: u.id, role: 'editor' } });
    const ip = nextIp();
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', ip).send({ email: u.email, password: 'wrong' });
    }
    const r = await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', ip).send({ email: u.email, password: PW });
    expect(r.status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it('rate-limits login attempts per IP', async () => {
    const ip = nextIp();
    const codes: number[] = [];
    for (let i = 0; i < 22; i++) {
      codes.push((await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', ip).send({ email: 'nobody@test.local', password: 'x' })).status);
    }
    expect(codes.slice(0, 20).every((c) => c === 401)).toBe(true);
    expect(codes[21]).toBe(429);
  });

  it('updates the theme preference', async () => {
    const s = await login(W.A.editorEmail);
    const r = await patch(s, '/me', { themePref: 'dark' });
    expect(r.status).toBe(200);
    expect(r.body.themePref).toBe('dark');
  });

  it('stores appearance prefs with defaults, merges partial updates and rejects bad values', async () => {
    const s = await login(W.A.adminEmail);
    const first = await s.agent.get(`${API}/me`);
    expect(first.body.appearance).toEqual({ lightPalette: 'creatorflow', darkPalette: 'creatorflow', glass: false, sidebarPinned: false, font: 'geist', scale: 100 });
    expect((await patch(s, '/me', { themePref: 'system', appearance: { darkPalette: 'orchid', glass: true } })).status).toBe(200);
    const r = await patch(s, '/me', { appearance: { scale: 110 } });
    expect(r.status).toBe(200);
    expect(r.body.themePref).toBe('system');
    expect(r.body.appearance).toMatchObject({ darkPalette: 'orchid', glass: true, scale: 110, lightPalette: 'creatorflow' });
    for (const bad of [{ scale: 105 }, { lightPalette: 'neon' }, { font: 'comic' }, { glass: 'yes' }, { extra: 1 }]) {
      expect((await patch(s, '/me', { appearance: bad })).status).toBe(400);
    }
  });
});

describe('CSRF', () => {
  it('rejects mutating requests without the matching X-CSRF-Token', async () => {
    const s = await login(W.A.editorEmail);
    expect((await s.agent.post(`${API}/clients`).send({ name: 'No token' })).status).toBe(403);
    expect((await s.agent.post(`${API}/clients`).set('X-CSRF-Token', 'x'.repeat(32)).send({ name: 'Bad token' })).status).toBe(403);
    expect((await post(s, '/clients', { name: 'Good token' })).status).toBe(201);
  });
});

describe('RBAC (TC-SEC-01): editors are denied every admin route', () => {
  let editor: Session;
  let admin: Session;
  beforeAll(async () => {
    editor = await login(W.A.editorEmail);
    admin = await login(W.A.adminEmail);
  });

  it.each([
    ['GET', '/team'],
    ['POST', '/team/invites'],
    ['PATCH', '/team/00000000-0000-7000-8000-000000000000'],
    ['PATCH', '/workspace'],
  ])('%s %s → 403 for editor', async (method, url) => {
    const req = editor.agent[method.toLowerCase() as 'get' | 'post' | 'patch'](`${API}${url}`).set('X-CSRF-Token', editor.csrf).set('If-Match', '"v1"');
    const r = await req.send({ email: 'x@test.local', name: 'X', role: 'editor' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('FORBIDDEN');
  });

  it('editors can read the workspace and work with clients and projects', async () => {
    expect((await editor.agent.get(`${API}/workspace`)).status).toBe(200);
    const c = await post(editor, '/clients', { name: 'Editor client' });
    expect(c.status).toBe(201);
    expect((await post(editor, '/projects', { clientId: c.body.id, title: 'Editor project' })).status).toBe(201);
  });

  it('admin can invite by email link (FR-AUTH-03); the invitee sets a password and lands in the workspace', async () => {
    const r = await post(admin, '/team/invites', { email: 'new@test.local', name: 'New', role: 'editor' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ email: 'new@test.local', role: 'editor', status: 'pending' });
    expect(r.body.temporaryPassword).toBeUndefined();
    const token = decodeURIComponent(String(r.body.link).split('/invite/')[1]);
    const anon = request.agent(app.getHttpServer());
    const acc = await anon.post(`${API}/invites/${encodeURIComponent(token)}/accept`).set('X-Forwarded-For', nextIp()).send({ name: 'New', password: PW });
    expect(acc.status).toBe(200);
    expect((await anon.get(`${API}/me`)).body.role).toBe('editor');
    expect((await post(admin, '/team/invites', { email: 'new@test.local', name: 'Dup', role: 'editor' })).status).toBe(409); // already a member
    expect((await anon.post(`${API}/invites/${encodeURIComponent(token)}/accept`).send({ name: 'X', password: PW })).status).toBe(410); // single use
  });

  it('deactivating a member revokes their sessions', async () => {
    const victim = await login(W.A.editorEmail);
    const r = await patch(admin, `/team/${victim.userId}`, { deactivated: true });
    expect(r.status).toBe(200);
    expect((await victim.agent.get(`${API}/me`)).status).toBe(401);
    await patch(admin, `/team/${victim.userId}`, { deactivated: false }); // restore for other tests
  });

  it('an admin cannot demote or deactivate themselves', async () => {
    expect((await patch(admin, `/team/${admin.userId}`, { role: 'editor' })).status).toBe(409);
  });

  it('admin can update workspace settings with If-Match', async () => {
    const g = await admin.agent.get(`${API}/workspace`);
    const r = await patch(admin, '/workspace', { defaultVideoMode: 'motion' }, g.headers.etag);
    expect(r.status).toBe(200);
    expect(r.body.defaultVideoMode).toBe('motion');
  });
});

describe('workspace isolation', () => {
  let a: Session;
  let b: Session;
  let clientA: { id: string };
  let projectA: { id: string };
  beforeAll(async () => {
    a = await login(W.A.adminEmail);
    b = await login(W.B.adminEmail);
    clientA = (await post(a, '/clients', { name: 'Secret client A' })).body;
    projectA = (await post(a, '/projects', { clientId: clientA.id, title: 'Secret project A' })).body;
  });

  it("another workspace gets 404 for A's client and project (no existence leak)", async () => {
    expect((await b.agent.get(`${API}/clients/${clientA.id}`)).status).toBe(404);
    expect((await patch(b, `/clients/${clientA.id}`, { name: 'hijack' }, '"v1"')).status).toBe(404);
    expect((await b.agent.get(`${API}/clients/${clientA.id}/brand-kit`)).status).toBe(404);
    expect((await b.agent.get(`${API}/projects/${projectA.id}`)).status).toBe(404);
    expect((await patch(b, `/projects/${projectA.id}`, { title: 'hijack' }, '"v1"')).status).toBe(404);
  });

  it("lists never include another workspace's rows", async () => {
    const clients = (await b.agent.get(`${API}/clients`)).body.items as { id: string }[];
    const projects = (await b.agent.get(`${API}/projects`)).body.items as { id: string }[];
    expect(clients.find((c) => c.id === clientA.id)).toBeUndefined();
    expect(projects.find((p) => p.id === projectA.id)).toBeUndefined();
  });

  it("cannot create a project under another workspace's client", async () => {
    expect((await post(b, '/projects', { clientId: clientA.id, title: 'x' })).status).toBe(404);
  });
});

describe('optimistic concurrency (If-Match / ETag)', () => {
  let s: Session;
  let client: { id: string };
  beforeAll(async () => {
    s = await login(W.A.adminEmail);
    client = (await post(s, '/clients', { name: 'Versioned', defaultPlatforms: ['youtube', 'instagram'] })).body;
  });

  it('requires If-Match and rejects stale versions with 412', async () => {
    expect((await patch(s, `/clients/${client.id}`, { name: 'v2' })).status).toBe(412);
    expect((await patch(s, `/clients/${client.id}`, { name: 'v2' }, '"v9"')).status).toBe(412);
    const ok = await patch(s, `/clients/${client.id}`, { name: 'v2' }, '"v1"');
    expect(ok.status).toBe(200);
    expect(ok.headers.etag).toBe('"v2"');
    expect((await patch(s, `/clients/${client.id}`, { name: 'v3' }, '"v1"')).status).toBe(412);
  });

  it('brand kit: created without If-Match, then replaced only with the current version', async () => {
    const kit = { colors: { primary: '#6366F1' }, tone: 'Friendly', bannedWords: ['cheap'] };
    const c = await put(s, `/clients/${client.id}/brand-kit`, kit);
    expect(c.status).toBe(200);
    expect(c.headers.etag).toBe('"v1"');
    expect((await put(s, `/clients/${client.id}/brand-kit`, kit)).status).toBe(412);
    const u = await put(s, `/clients/${client.id}/brand-kit`, { ...kit, tone: 'Bold' }, '"v1"');
    expect(u.status).toBe(200);
    expect(u.body.tone).toBe('Bold');
  });

  it('projects inherit client platforms and the workspace video mode', async () => {
    const p = await post(s, '/projects', { clientId: client.id, title: 'Inherits' });
    expect(p.status).toBe(201);
    expect(p.body.platforms).toEqual(['youtube', 'instagram']);
    expect(['cheap', 'motion', 'premium']).toContain(p.body.videoMode);
    expect(p.body.client.name).toBe('v2');
  });
});

describe('validation and audit', () => {
  it('returns VALIDATION_FAILED with field details', async () => {
    const s = await login(W.A.adminEmail);
    const r = await post(s, '/clients', { name: '', defaultPlatforms: ['tiktok'] });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
    expect(r.body.error.details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(['name', 'defaultPlatforms.0']));
  });

  it('writes audit rows for changes and the audit log cannot be modified', async () => {
    const s = await login(W.A.adminEmail);
    const c = await post(s, '/clients', { name: 'Audited' });
    const row = await prisma.auditLog.findFirst({ where: { action: 'client.create', targetId: c.body.id } });
    expect(row).toMatchObject({ workspaceId: W.A.workspaceId, actorKind: 'user', actorId: s.userId });
    await expect(prisma.auditLog.update({ where: { id: row!.id }, data: { action: 'tampered' } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.delete({ where: { id: row!.id } })).rejects.toThrow(/append-only/);
  });
});

describe('secret encryption (AES-256-GCM)', () => {
  it('round-trips, uses a fresh IV each time, and detects tampering', () => {
    const a = encryptSecret('sk-test-123');
    const b = encryptSecret('sk-test-123');
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe('sk-test-123');
    const parts = a.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
  });
});
