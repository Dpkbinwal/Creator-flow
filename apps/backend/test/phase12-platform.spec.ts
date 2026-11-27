/**
 * Admin Panel, Phase B (ADR-010): platform-only routes, TOTP for platform admins, cross-tenant reads, tenant
 * creation / plan changes / limit overrides / suspension, the read-only support view, user bans, and system-wide data
 * (backups, system alerts) hidden from workspace admins.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { base32Encode, totpAt, verifyTotp } from '../src/platform/totp';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;
const uniq = () => Math.random().toString(36).slice(2, 8);

interface S { agent: TestAgent; csrf: string; userId: string; email: string }
async function login(email: string, password = PW): Promise<S> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: r.body.id, email };
}
async function makeUser(opts: { platformRole?: 'none' | 'support' | 'superadmin'; workspace?: { id: string; role: 'owner' | 'admin' | 'editor' } } = {}) {
  const email = `p-${uniq()}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `P ${email.slice(2, 8)}`, passwordHash: await hashPassword(PW), platformRole: opts.platformRole ?? 'none' } });
  if (opts.workspace) await prisma.workspaceMember.create({ data: { workspaceId: opts.workspace.id, userId: u.id, role: opts.workspace.role } });
  return login(email);
}
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);
const send = (s: S, method: 'post' | 'patch' | 'delete', url: string, body: object = {}) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

let root: S; // super admin, no workspace of their own
let tenantWs: string;
let tenantOwner: S;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  root = await makeUser({ platformRole: 'superadmin' });
  tenantWs = (await prisma.workspace.create({ data: { name: `Tenant ${uniq()}` } })).id;
  tenantOwner = await makeUser({ workspace: { id: tenantWs, role: 'owner' } });
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors and accepts ±1 step', () => {
    const s = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpAt(s, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(s, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(s, Math.floor(2000000000 / 30))).toBe('279037');
    const now = 1111111109 * 1000;
    expect(verifyTotp(s, '081804', now + 30_000)).toBe(true);
    expect(verifyTotp(s, '081804', now + 95_000)).toBe(false);
    expect(verifyTotp(s, 'abc123', now)).toBe(false);
  });
});

describe('access', () => {
  it('workspace owners and editors get 403 on every platform route; a super admin without a workspace gets in', async () => {
    for (const url of ['/platform/overview', '/platform/workspaces', '/platform/users', '/platform/audit', '/platform/billing', '/ops/backups']) {
      expect((await get(tenantOwner, url)).status).toBe(403);
    }
    expect((await send(tenantOwner, 'post', '/platform/workspaces', { name: 'x', ownerEmail: 'x@test.local' })).status).toBe(403);
    expect((await get(root, '/platform/overview')).status).toBe(200);
    expect((await get(root, '/ops/backups')).status).toBe(200);
  });

  it('support staff can read but not change anything', async () => {
    const support = await makeUser({ platformRole: 'support' });
    expect((await get(support, '/platform/workspaces')).status).toBe(200);
    expect((await send(support, 'post', `/platform/workspaces/${tenantWs}/suspend`, { reason: 'nope' })).status).toBe(403);
    expect((await send(support, 'patch', `/platform/workspaces/${tenantWs}`, { name: 'x' })).status).toBe(403);
  });

  it('once TOTP is on, every new session must enter a code before platform routes open', async () => {
    const admin = await makeUser({ platformRole: 'superadmin' });
    const setup = await send(admin, 'post', '/platform/mfa/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const code = () => totpAt(setup.body.secret, Math.floor(Date.now() / 30_000));
    expect((await send(admin, 'post', '/platform/mfa/verify', { code: '000000' })).status).toBe(400);
    const ok = await send(admin, 'post', '/platform/mfa/verify', { code: code() });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ enabled: true, verified: true });
    expect((await get(admin, '/platform/overview')).status).toBe(200);
    expect((await send(admin, 'post', '/platform/mfa/setup')).status).toBe(409); // cannot silently replace the secret

    const fresh = await login(admin.email);
    const r = await get(fresh, '/platform/overview');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('MFA_REQUIRED');
    expect((await get(fresh, '/platform/mfa')).body).toMatchObject({ enabled: true, verified: false });
    expect((await send(fresh, 'post', '/platform/mfa/verify', { code: code() })).status).toBe(200);
    expect((await get(fresh, '/platform/overview')).status).toBe(200);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: admin.userId } }).then((u) => u.totpSecretEnc)).not.toContain(setup.body.secret); // stored encrypted
  });
});

describe('reads across tenants', () => {
  it('overview, workspace list/search/detail, users, runs, usage, billing and audit answer with real data', async () => {
    const o = await get(root, '/platform/overview');
    expect(o.body.workspaces.total).toBeGreaterThanOrEqual(1);
    expect(o.body.series).toHaveLength(30);

    const list = await get(root, `/platform/workspaces?q=${encodeURIComponent(tenantOwner.email)}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((w: { id: string }) => w.id)).toContain(tenantWs);
    const row = list.body.items.find((w: { id: string }) => w.id === tenantWs);
    expect(row.owner.email).toBe(tenantOwner.email);

    const detail = await get(root, `/platform/workspaces/${tenantWs}`);
    expect(detail.body.members.map((m: { email: string }) => m.email)).toContain(tenantOwner.email);
    expect(detail.body.aiDaily.length).toBeGreaterThanOrEqual(30);
    expect(detail.body.limits).toHaveProperty('videos');

    const users = await get(root, `/platform/users?q=${encodeURIComponent(tenantOwner.email)}`);
    expect(users.body.items[0]).toMatchObject({ email: tenantOwner.email, workspaces: 1 });
    expect((await get(root, `/platform/users/${tenantOwner.userId}`)).body.memberships[0].workspaceId).toBe(tenantWs);

    for (const url of ['/platform/runs?status=all', '/platform/usage?groupBy=provider', '/platform/usage?groupBy=day', '/platform/billing', '/platform/audit?scope=system', '/platform/alerts', '/platform/messages']) {
      expect((await get(root, url)).status).toBe(200);
    }
    const csv = await get(root, '/platform/audit/export.csv');
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
  });
});

describe('tenant management', () => {
  it('creates a customer: workspace + plan + owner invite; the owner accepts and owns it', async () => {
    const ownerEmail = `cust-${uniq()}@test.local`;
    const r = await send(root, 'post', '/platform/workspaces', { name: 'Acme Media', ownerEmail, planId: 'creator', trialDays: 7 });
    expect(r.status).toBe(201);
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: r.body.workspaceId } });
    expect(sub).toMatchObject({ planId: 'creator', status: 'trialing' });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: r.body.workspaceId } })).createdVia).toBe('platform');
    const token = decodeURIComponent(String(r.body.invite.link).split('/invite/')[1]);
    const anon = request.agent(app.getHttpServer());
    const acc = await anon.post(`${API}/invites/${encodeURIComponent(token)}/accept`).set('X-Forwarded-For', nextIp()).send({ name: 'Acme Owner', password: PW });
    expect(acc.status).toBe(200);
    expect(acc.body).toMatchObject({ role: 'owner', workspace: { name: 'Acme Media' } });
  });

  it('changes plan and limit overrides (validated), audited in the customer log as CreatorFlow staff', async () => {
    const bad = await send(root, 'patch', `/platform/workspaces/${tenantWs}`, { limitOverrides: { videos: -1 } });
    expect(bad.status).toBe(400);
    const r = await send(root, 'patch', `/platform/workspaces/${tenantWs}`, { planId: 'starter', subscriptionStatus: 'active', limitOverrides: { videos: 99, clients: null }, aiMonthlyCap: 120 });
    expect(r.status).toBe(200);
    const d = (await get(root, `/platform/workspaces/${tenantWs}`)).body;
    expect(d.subscription).toMatchObject({ planId: 'starter', status: 'active' });
    expect(d.limits).toMatchObject({ videos: 99, clients: null });
    expect(d.workspace.aiMonthlyCap).toBe(120);
    const audit = (await get(tenantOwner, '/audit?limit=50')).body.items as { action: string; actorKind: string; actorName: string }[];
    const staff = audit.find((e) => e.action === 'platform.workspace_update');
    expect(staff).toMatchObject({ actorKind: 'platform' });
    expect(staff!.actorName).toMatch(/CreatorFlow support/);
    await send(root, 'patch', `/platform/workspaces/${tenantWs}`, { limitOverrides: null });
  });

  it('suspends (sessions end, WORKSPACE_SUSPENDED) and reactivates', async () => {
    const member = await makeUser({ workspace: { id: tenantWs, role: 'editor' } });
    const r = await send(root, 'post', `/platform/workspaces/${tenantWs}/suspend`, { reason: 'Unpaid invoices' });
    expect(r.status).toBe(200);
    expect((await get(member, '/clients')).status).toBe(401); // session revoked
    const again = await login(member.email);
    const c = await get(again, '/clients');
    expect(c.body.error.code).toBe('WORKSPACE_SUSPENDED');
    expect((await send(root, 'post', `/platform/workspaces/${tenantWs}/suspend`, { reason: 'twice' })).status).toBe(409);
    expect((await send(root, 'post', `/platform/workspaces/${tenantWs}/reactivate`)).status).toBe(200);
    expect((await get(again, '/clients')).status).toBe(200);
    tenantOwner = await login(tenantOwner.email); // the owner's session was revoked by the suspension too
  });
});

describe('support view (impersonation)', () => {
  it('is read-only, time-boxed, visible in the customer audit log, and ends back in the admin session', async () => {
    const short = await send(root, 'post', `/platform/workspaces/${tenantWs}/impersonate`, { reason: 'x' });
    expect(short.status).toBe(400); // a reason is required
    const r = await send(root, 'post', `/platform/workspaces/${tenantWs}/impersonate`, { reason: 'Ticket #42: runs fail' });
    expect(r.status).toBe(200);
    const support: S = { ...root, csrf: r.body.csrfToken };

    const me = (await get(support, '/me')).body;
    expect(me).toMatchObject({ role: 'owner', workspace: { id: tenantWs }, impersonation: { readOnly: true, reason: 'Ticket #42: runs fail' } });
    expect((await get(support, '/clients')).status).toBe(200);
    const write = await send(support, 'post', '/clients', { name: 'Should not exist' });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe('READ_ONLY');
    expect((await get(support, '/platform/overview')).status).toBe(403); // no platform actions from inside a support view
    expect((await send(support, 'post', '/auth/switch-workspace', { workspaceId: tenantWs })).status).toBe(403);
    const session = await prisma.session.findFirstOrThrow({ where: { userId: root.userId, impersonatorUserId: root.userId }, orderBy: { createdAt: 'desc' } });
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60 * 1000);

    const audit = (await get(tenantOwner, '/audit?limit=20')).body.items as { action: string; after: { reason?: string } }[];
    expect(audit.find((e) => e.action === 'platform.impersonation_started')?.after.reason).toBe('Ticket #42: runs fail');

    const end = await send(support, 'post', '/platform/impersonation/end');
    expect(end.status).toBe(200);
    expect(end.body.impersonation).toBeNull();
    root.csrf = end.body.csrfToken;
    expect((await get(root, '/platform/overview')).status).toBe(200); // back in the admin's own session
    expect(await prisma.session.count({ where: { id: session.id } })).toBe(0);
  });
});

describe('users and system-wide data', () => {
  it('bans and unbans a user (signed out everywhere); never yourself or the last super admin', async () => {
    const victim = await makeUser({ workspace: { id: tenantWs, role: 'editor' } });
    expect((await send(root, 'post', `/platform/users/${victim.userId}/ban`)).status).toBe(200);
    expect((await get(victim, '/me')).status).toBe(401);
    const r = await request(app.getHttpServer()).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: victim.email, password: PW });
    expect(r.status).toBe(401);
    expect((await send(root, 'post', `/platform/users/${victim.userId}/unban`)).status).toBe(200);
    await login(victim.email);
    expect((await send(root, 'post', `/platform/users/${root.userId}/ban`)).status).toBe(409);
    expect((await send(root, 'patch', `/platform/users/${root.userId}`, { platformRole: 'none' })).status).toBe(409);
  });

  it('system-wide alerts are shown to platform admins only', async () => {
    await prisma.alert.create({ data: { workspaceId: null, kind: 'disk_low', message: 'Disk 4% free', title: 'Disk almost full', severity: 'critical', dedupeKey: `test-sys-${uniq()}` } });
    const tenantView = (await get(tenantOwner, '/alerts')).body.items as { workspaceId: string | null }[];
    expect(tenantView.every((a) => a.workspaceId !== null)).toBe(true);
    const platformView = (await get(root, '/platform/alerts')).body.items as { kind: string }[];
    expect(platformView.some((a) => a.kind === 'disk_low')).toBe(true);
  });
});
