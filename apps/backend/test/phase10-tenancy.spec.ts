/**
 * Multi-tenant SaaS, Phase A (ADR-010): self sign-up, email verification, password reset, email invites that add an
 * existing account to a second workspace, workspace switching, per-workspace deactivation, the owner role and the
 * role hierarchy, suspended workspaces, and Bull Board restricted to platform super admins.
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
const nextIp = () => `10.${ipBase}.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;
const uniq = () => Math.random().toString(36).slice(2, 8);

interface S { agent: TestAgent; csrf: string; userId: string }

async function login(email: string, password = PW): Promise<S> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: r.body.id };
}
const post = (s: S, url: string, body: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const patch = (s: S, url: string, body: object) => s.agent.patch(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const tokenFrom = (link: string, marker: string) => decodeURIComponent(link.split(marker)[1]!.split('&')[0]!);

async function signup(name = 'Founder') {
  const email = `founder-${uniq()}@test.local`;
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/signup`).set('X-Forwarded-For', nextIp()).send({ name, email, password: PW, workspaceName: `${name} Studio` });
  expect(r.status).toBe(201);
  return { s: { agent, csrf: r.body.csrfToken, userId: r.body.id } as S, email, body: r.body };
}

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

describe('self sign-up and email verification', () => {
  it('creates the user, a workspace they own and signs them in, unverified', async () => {
    const { body } = await signup();
    expect(body).toMatchObject({ role: 'owner', emailVerified: false, platformRole: 'none' });
    expect(body.workspace.name).toBe('Founder Studio');
    expect(body.workspaces).toHaveLength(1);
    expect(body.devLink).toMatch(/\/verify-email\?token=/); // simulated email, non-production
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: body.workspace.id } });
    expect(ws.createdVia).toBe('signup');
  });

  it('never stores the verification token in the outbox', async () => {
    const { email, body } = await signup();
    const msg = await prisma.outboundMessage.findFirstOrThrow({ where: { to: email, kind: 'auth.verify_email' } });
    expect(msg.body).toContain('[redacted]');
    expect(msg.body).not.toContain(tokenFrom(body.devLink, 'token='));
  });

  it('blocks starting runs until the email is verified, then allows it', async () => {
    const { s, body } = await signup();
    const c = await post(s, '/clients', { name: 'C' });
    expect(c.status).toBe(201); // looking around and setting up is allowed
    const p = await post(s, '/projects', { clientId: c.body.id, title: 'P', topic: 'testing tenancy' });
    expect(p.status).toBe(201);
    const blocked = await post(s, `/projects/${p.body.id}/runs`, { templateKey: 'topic' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('EMAIL_UNVERIFIED');
    expect((await post(s, '/team/invites', { email: 'x@test.local', role: 'editor' })).body.error.code).toBe('EMAIL_UNVERIFIED');

    const v = await request(app.getHttpServer()).post(`${API}/auth/verify-email`).set('X-Forwarded-For', nextIp()).send({ token: tokenFrom(body.devLink, 'token=') });
    expect(v.status).toBe(200);
    expect((await s.agent.get(`${API}/me`)).body.emailVerified).toBe(true);
    const started = await post(s, `/projects/${p.body.id}/runs`, { templateKey: 'topic' });
    expect(started.body.error?.code).not.toBe('EMAIL_UNVERIFIED');
  });

  it('rejects a duplicate email and a short password', async () => {
    const { email } = await signup();
    const dup = await request(app.getHttpServer()).post(`${API}/auth/signup`).set('X-Forwarded-For', nextIp()).send({ name: 'X', email, password: PW, workspaceName: 'X' });
    expect(dup.status).toBe(409);
    const weak = await request(app.getHttpServer()).post(`${API}/auth/signup`).set('X-Forwarded-For', nextIp()).send({ name: 'X', email: `w-${uniq()}@test.local`, password: 'short', workspaceName: 'X' });
    expect(weak.status).toBe(400);
  });
});

describe('password reset', () => {
  it('answers the same for unknown emails and resets with a single-use link that signs out other devices', async () => {
    const unknown = await request(app.getHttpServer()).post(`${API}/auth/password/forgot`).set('X-Forwarded-For', nextIp()).send({ email: 'nobody-here@test.local' });
    expect(unknown.status).toBe(200);
    expect(unknown.body.devLink).toBeUndefined();

    const { s, email } = await signup();
    const f = await request(app.getHttpServer()).post(`${API}/auth/password/forgot`).set('X-Forwarded-For', nextIp()).send({ email });
    const token = tokenFrom(f.body.devLink, 'token=');
    const newPw = 'a brand new long password';
    const r = await request(app.getHttpServer()).post(`${API}/auth/password/reset`).set('X-Forwarded-For', nextIp()).send({ token, password: newPw });
    expect(r.status).toBe(200);
    expect((await s.agent.get(`${API}/me`)).status).toBe(401); // old session revoked
    await login(email, newPw);
    const again = await request(app.getHttpServer()).post(`${API}/auth/password/reset`).set('X-Forwarded-For', nextIp()).send({ token, password: newPw });
    expect(again.status).toBe(410);
  });
});

describe('one account, many workspaces', () => {
  let ownerA: S;
  let ownerB: S;
  let freelancerEmail: string;
  let wsA: string;
  let wsB: string;
  let clientInA: string;

  beforeAll(async () => {
    const a = await signup('Alpha');
    const b = await signup('Beta');
    for (const e of [a.email, b.email]) await prisma.user.update({ where: { email: e }, data: { emailVerifiedAt: new Date() } });
    ownerA = a.s;
    ownerB = b.s;
    wsA = a.body.workspace.id;
    wsB = b.body.workspace.id;
    clientInA = (await post(ownerA, '/clients', { name: 'Only in A' })).body.id;

    // The freelancer joins A by invite as a brand-new account.
    freelancerEmail = `free-${uniq()}@test.local`;
    const inv = await post(ownerA, '/team/invites', { email: freelancerEmail, role: 'editor' });
    expect(inv.status).toBe(201);
    const anon = request.agent(app.getHttpServer());
    const acc = await anon.post(`${API}/invites/${encodeURIComponent(tokenFrom(inv.body.link, '/invite/'))}/accept`).set('X-Forwarded-For', nextIp()).send({ name: 'Free Lancer', password: PW });
    expect(acc.status).toBe(200);
  });

  it('an existing account accepts an invite to a second workspace with its password', async () => {
    const inv = await post(ownerB, '/team/invites', { email: freelancerEmail, role: 'admin' });
    expect(inv.status).toBe(201);
    const token = tokenFrom(inv.body.link, '/invite/');
    const preview = await request(app.getHttpServer()).get(`${API}/invites/${encodeURIComponent(token)}`);
    expect(preview.body).toMatchObject({ accountExists: true, role: 'admin', workspace: { name: 'Beta Studio' } });

    const anon = request.agent(app.getHttpServer());
    const wrong = await anon.post(`${API}/invites/${encodeURIComponent(token)}/accept`).set('X-Forwarded-For', nextIp()).send({ password: 'wrong password!!' });
    expect(wrong.status).toBe(401);
    const ok = await anon.post(`${API}/invites/${encodeURIComponent(token)}/accept`).set('X-Forwarded-For', nextIp()).send({ password: PW });
    expect(ok.status).toBe(200);
    expect(ok.body.workspace.id).toBe(wsB);
    expect(ok.body.workspaces.map((w: { id: string }) => w.id).sort()).toEqual([wsA, wsB].sort());
  });

  it('switching rotates the CSRF token and scopes every request to the new workspace (404 across)', async () => {
    const s = await login(freelancerEmail); // last used: B
    const me = (await s.agent.get(`${API}/me`)).body;
    expect(me.workspace.id).toBe(wsB);
    expect(me.role).toBe('admin');
    expect((await s.agent.get(`${API}/clients/${clientInA}`)).status).toBe(404);

    const sw = await post(s, '/auth/switch-workspace', { workspaceId: wsA });
    expect(sw.status).toBe(200);
    expect(sw.body).toMatchObject({ role: 'editor', workspace: { id: wsA } });
    expect(sw.body.csrfToken).not.toBe(s.csrf);
    expect((await post(s, '/clients', { name: 'stale token' })).status).toBe(403); // old CSRF token is dead
    s.csrf = sw.body.csrfToken;
    expect((await s.agent.get(`${API}/clients/${clientInA}`)).status).toBe(200);
    expect((await s.agent.get(`${API}/team`)).status).toBe(403); // editor in A

    const notMine = await post(s, '/auth/switch-workspace', { workspaceId: (await prisma.workspace.create({ data: { name: 'stranger' } })).id });
    expect(notMine.status).toBe(404);
  });

  it('deactivation is per workspace: removed from A, still works in B', async () => {
    const s = await login(freelancerEmail);
    const r = await patch(ownerA, `/team/${s.userId}`, { deactivated: true });
    expect(r.status).toBe(200);
    const again = await login(freelancerEmail);
    const me = (await again.agent.get(`${API}/me`)).body;
    expect(me.workspace.id).toBe(wsB);
    expect(me.workspaces.map((w: { id: string }) => w.id)).toEqual([wsB]);
    expect((await post(again, '/auth/switch-workspace', { workspaceId: wsA })).status).toBe(404);
    await patch(ownerA, `/team/${s.userId}`, { deactivated: false });
  });

  it('a user can create another workspace and lands in it as owner', async () => {
    const s = await login(freelancerEmail);
    const r = await post(s, '/workspaces', { name: 'My Own Brand' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ role: 'owner', workspace: { name: 'My Own Brand' } });
    expect(r.body.workspaces.length).toBeGreaterThanOrEqual(3);
  });
});

describe('owner role and hierarchy', () => {
  it('owner passes admin routes; admins cannot touch owners; ownership moves by transfer; the last owner stays', async () => {
    const { s: owner, body } = await signup('Hier');
    await prisma.user.update({ where: { id: owner.userId }, data: { emailVerifiedAt: new Date() } });
    expect((await owner.agent.get(`${API}/team`)).status).toBe(200); // @Roles('admin') admits owner

    const adminUser = await prisma.user.create({ data: { email: `adm-${uniq()}@test.local`, name: 'Adm', passwordHash: await hashPassword(PW) } });
    await prisma.workspaceMember.create({ data: { workspaceId: body.workspace.id, userId: adminUser.id, role: 'admin' } });
    const admin = await login(adminUser.email);
    expect((await patch(admin, `/team/${owner.userId}`, { deactivated: true })).status).toBe(403);
    expect((await post(admin, '/team/transfer-ownership', { userId: admin.userId })).status).toBe(403);
    expect((await patch(owner, `/team/${admin.userId}`, { role: 'owner' })).status).toBe(400); // not assignable

    const t = await post(owner, '/team/transfer-ownership', { userId: admin.userId });
    expect(t.status).toBe(200);
    const roles = await prisma.workspaceMember.findMany({ where: { workspaceId: body.workspace.id }, select: { userId: true, role: true } });
    expect(roles.find((r) => r.userId === admin.userId)!.role).toBe('owner');
    expect(roles.find((r) => r.userId === owner.userId)!.role).toBe('admin');
  });
});

describe('suspended workspaces and platform-only tools', () => {
  it('a suspended workspace answers WORKSPACE_SUSPENDED but /me still works; reactivation restores access', async () => {
    const { s, body } = await signup('Susp');
    await prisma.workspace.update({ where: { id: body.workspace.id }, data: { status: 'suspended', suspendReason: 'unpaid' } });
    const r = await s.agent.get(`${API}/clients`);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('WORKSPACE_SUSPENDED');
    expect((await s.agent.get(`${API}/me`)).body.workspace).toMatchObject({ status: 'suspended', suspendReason: 'unpaid' });
    await prisma.workspace.update({ where: { id: body.workspace.id }, data: { status: 'active', suspendReason: null } });
    expect((await s.agent.get(`${API}/clients`)).status).toBe(200);
  });

  it('Bull Board is for platform super admins, not workspace owners', async () => {
    const { s } = await signup('Queues');
    expect((await s.agent.get(`${API}/admin/queues`)).status).toBe(403);
    await prisma.user.update({ where: { id: s.userId }, data: { platformRole: 'superadmin' } });
    expect((await s.agent.get(`${API}/admin/queues`)).status).not.toBe(403);
  });

  it('a platform admin with no workspace can sign in; tenant routes say NO_WORKSPACE', async () => {
    const u = await prisma.user.create({ data: { email: `ops-${uniq()}@test.local`, name: 'Ops', passwordHash: await hashPassword(PW), platformRole: 'superadmin' } });
    const s = await login(u.email);
    const me = (await s.agent.get(`${API}/me`)).body;
    expect(me).toMatchObject({ workspace: null, workspaces: [], platformRole: 'superadmin' });
    const r = await s.agent.get(`${API}/clients`);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('NO_WORKSPACE');
  });

  it('a plain user with no active workspace cannot sign in', async () => {
    const u = await prisma.user.create({ data: { email: `orphan-${uniq()}@test.local`, name: 'Orphan', passwordHash: await hashPassword(PW) } });
    const r = await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
    expect(r.status).toBe(401);
  });
});
