/**
 * docs/35 Phase 6, M0: sign-in tokens for the mobile app (B1) and the lite Studio view (B5).
 * - Bearer access tokens (cfm_…) work on member routes without a CSRF token, never as a cookie, never on the Admin Panel.
 * - Refresh tokens (cfr_…) rotate; re-using an old one revokes the session; an expired access token keeps the session.
 * - Sign-out, a removed member and a deactivated user end mobile sessions; the WebSocket accepts the bearer token.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { io as ioClient } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
jest.setTimeout(120_000);

let app: INestApplication;
let prisma: PrismaClient;
let port = 0;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.83.${ipSeq++}`;
const http = () => request(app.getHttpServer());

async function member(opts: { platformOnly?: boolean } = {}) {
  const email = `mob-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: 'Mo Bile', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date(), platformRole: opts.platformOnly ? 'superadmin' : 'none' } });
  if (opts.platformOnly) return { email, userId: user.id, workspaceId: null as string | null };
  const w = await prisma.workspace.create({ data: { name: `Mobile ${email.slice(4, 12)}` } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  return { email, userId: user.id, workspaceId: w.id as string | null };
}
const signIn = (email: string, password = PW, deviceName = 'Test phone') => http().post(`${API}/auth/token`).set('X-Forwarded-For', nextIp()).send({ email, password, deviceName });
const refresh = (refreshToken: string) => http().post(`${API}/auth/token/refresh`).set('X-Forwarded-For', nextIp()).send({ refreshToken });
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.listen(0);
  port = (app.getHttpServer().address() as { port: number }).port;
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('docs/35 B1: mobile sign-in', () => {
  it('signs in with bearer tokens; member calls work without CSRF; wrong password is 401', async () => {
    const m = await member();
    expect((await signIn(m.email, 'wrong password')).status).toBe(401);
    const r = await signIn(m.email);
    expect(r.status).toBe(200);
    expect(r.headers['set-cookie']).toBeUndefined();
    const { tokens, profile } = r.body;
    expect(tokens.accessToken).toMatch(/^cfm_/);
    expect(tokens.refreshToken).toMatch(/^cfr_/);
    expect(new Date(tokens.expiresAt).getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(new Date(tokens.refreshExpiresAt).getTime()).toBeGreaterThan(Date.now() + 50 * 86_400_000);
    expect(profile.csrfToken).toBe('');
    const row = await prisma.session.findUniqueOrThrow({ where: { id: tokens.sessionId } });
    expect(row).toMatchObject({ client: 'mobile', deviceName: 'Test phone', workspaceId: m.workspaceId });

    const me = await http().get(`${API}/me`).set(bearer(tokens.accessToken));
    expect(me.status).toBe(200);
    // A write without any CSRF header: bearer calls carry no ambient credential.
    const c = await http().post(`${API}/clients`).set(bearer(tokens.accessToken)).send({ name: 'Phone client', defaultPlatforms: ['instagram'] });
    expect(c.status).toBe(201);
    const audit = await prisma.auditLog.findFirst({ where: { actorId: m.userId, action: 'auth.login' }, orderBy: { at: 'desc' } });
    expect(audit?.after).toMatchObject({ client: 'mobile', device: 'Test phone' });
  });

  it('keeps web and mobile apart: a mobile token is no cookie, a web cookie is no bearer, the Admin Panel refuses bearer', async () => {
    const m = await member();
    const t = (await signIn(m.email)).body.tokens;
    expect((await http().get(`${API}/me`).set('Cookie', `cf_session=${t.accessToken}`)).status).toBe(401);
    const web = await http().post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: m.email, password: PW });
    const cookieToken = /cf_session=([^;]+)/.exec(String(web.headers['set-cookie']))![1]!;
    expect((await http().get(`${API}/me`).set(bearer(`cfm_${cookieToken}`))).status).toBe(401);
    const unauth = await http().get(`${API}/me`).set(bearer('cfm_nope'));
    expect(unauth.status).toBe(401);
    expect(unauth.headers['www-authenticate']).toMatch(/invalid_token/);

    const admin = await member({ platformOnly: true });
    expect((await signIn(admin.email)).status).toBe(403); // no workspace: the Admin Panel is web-only
    await prisma.user.update({ where: { id: m.userId }, data: { platformRole: 'superadmin' } });
    expect((await http().get(`${API}/platform/overview`).set(bearer(t.accessToken))).status).toBe(403);
  });

  it('refresh rotates both tokens; re-using an old refresh token revokes the session', async () => {
    const m = await member();
    const t1 = (await signIn(m.email)).body.tokens;
    const r2 = await refresh(t1.refreshToken);
    expect(r2.status).toBe(200);
    const t2 = r2.body.tokens;
    expect(t2.sessionId).toBe(t1.sessionId);
    expect(t2.accessToken).not.toBe(t1.accessToken);
    expect(t2.refreshToken).not.toBe(t1.refreshToken);
    expect((await http().get(`${API}/me`).set(bearer(t1.accessToken))).status).toBe(401); // the old access token is gone
    expect((await http().get(`${API}/me`).set(bearer(t2.accessToken))).status).toBe(200);

    // Someone replays the first refresh token: the session ends, so the real app must sign in again.
    expect((await refresh(t1.refreshToken)).status).toBe(401);
    expect(await prisma.session.findUnique({ where: { id: t1.sessionId } })).toBeNull();
    expect((await http().get(`${API}/me`).set(bearer(t2.accessToken))).status).toBe(401);
    expect((await refresh(t2.refreshToken)).status).toBe(401);
    expect((await refresh('not-a-token')).status).toBe(400);
  });

  it('an expired access token is refused but the session stays; an expired refresh token ends it', async () => {
    const m = await member();
    const t = (await signIn(m.email)).body.tokens;
    await prisma.session.update({ where: { id: t.sessionId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await http().get(`${API}/me`).set(bearer(t.accessToken))).status).toBe(401);
    expect(await prisma.session.findUnique({ where: { id: t.sessionId } })).not.toBeNull();
    const r = await refresh(t.refreshToken);
    expect(r.status).toBe(200);
    expect((await http().get(`${API}/me`).set(bearer(r.body.tokens.accessToken))).status).toBe(200);

    await prisma.session.update({ where: { id: t.sessionId }, data: { refreshExpiresAt: new Date(Date.now() - 1000) } });
    expect((await refresh(r.body.tokens.refreshToken)).status).toBe(401);
    expect(await prisma.session.findUnique({ where: { id: t.sessionId } })).toBeNull();
  });

  it('sign-out, removal from the workspace and deactivation end mobile sessions', async () => {
    const m = await member();
    const a = (await signIn(m.email)).body.tokens;
    const b = (await signIn(m.email, PW, 'Tablet')).body.tokens;
    expect((await http().delete(`${API}/auth/token`).set(bearer(a.accessToken))).status).toBe(204);
    expect((await http().get(`${API}/me`).set(bearer(a.accessToken))).status).toBe(401);
    expect((await refresh(a.refreshToken)).status).toBe(401);
    expect((await http().get(`${API}/me`).set(bearer(b.accessToken))).status).toBe(200); // the other device stays in

    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: m.workspaceId!, userId: m.userId } }, data: { deactivatedAt: new Date() } });
    expect((await refresh(b.refreshToken)).status).toBe(401);

    const n = await member();
    const c = (await signIn(n.email)).body.tokens;
    await prisma.user.update({ where: { id: n.userId }, data: { deactivatedAt: new Date() } });
    expect((await http().get(`${API}/me`).set(bearer(c.accessToken))).status).toBe(401);
  });

  it('a new workspace and a workspace switch move the mobile session; the same tokens keep working', async () => {
    const m = await member();
    const { tokens } = (await signIn(m.email)).body;
    const made = await http().post(`${API}/workspaces`).set(bearer(tokens.accessToken)).send({ name: 'Second brand' });
    expect(made.status).toBe(201);
    expect(made.body.workspace.name).toBe('Second brand');
    expect((await http().get(`${API}/me`).set(bearer(tokens.accessToken))).body.workspace.id).toBe(made.body.workspace.id);
    const back = await http().post(`${API}/auth/switch-workspace`).set(bearer(tokens.accessToken)).send({ workspaceId: m.workspaceId });
    expect(back.status).toBe(200);
    expect(back.body.workspace.id).toBe(m.workspaceId);
    // A refresh keeps the switched workspace.
    const r = await refresh(tokens.refreshToken);
    expect(r.status).toBe(200);
    expect((await http().get(`${API}/me`).set(bearer(r.body.tokens.accessToken))).body.workspace.id).toBe(m.workspaceId);
  });

  it('the WebSocket accepts the bearer token in the handshake (no cookie, no Origin)', async () => {
    const m = await member();
    const t = (await signIn(m.email)).body.tokens;
    const attempt = (auth: Record<string, string>) => new Promise<string>((res) => {
      const c = ioClient(`http://localhost:${port}`, { path: '/ws', transports: ['websocket'], auth, reconnection: false, timeout: 3000 });
      c.on('connect', () => { c.close(); res('connected'); });
      c.on('connect_error', () => { c.close(); res('rejected'); });
    });
    expect(await attempt({ token: t.accessToken })).toBe('connected');
    expect(await attempt({ token: 'cfm_nope' })).toBe('rejected');
    expect(await attempt({})).toBe('rejected');
  });
});

describe('docs/35 B5: lite Studio view', () => {
  it('?lite=1 answers the same shape without Motion previews or older versions; a bad value is 400', async () => {
    const m = await member();
    const t = (await signIn(m.email)).body.tokens;
    const c = await http().post(`${API}/clients`).set(bearer(t.accessToken)).send({ name: 'Lite client', defaultPlatforms: ['youtube'] });
    const p = await http().post(`${API}/projects`).set(bearer(t.accessToken)).send({ clientId: c.body.id, title: 'Lite', targetSeconds: 15 });
    expect(p.status).toBe(201);
    const v = await prisma.video.findFirstOrThrow({ where: { projectId: p.body.id } });
    const full = await http().get(`${API}/videos/${v.id}/studio`).set(bearer(t.accessToken));
    const lite = await http().get(`${API}/videos/${v.id}/studio?lite=1`).set(bearer(t.accessToken));
    expect(full.status).toBe(200);
    expect(lite.status).toBe(200);
    expect(Object.keys(lite.body).sort()).toEqual(Object.keys(full.body).sort());
    expect(lite.body.versions.length).toBeLessThanOrEqual(1);
    expect((await http().get(`${API}/videos/${v.id}/studio?lite=yes`).set(bearer(t.accessToken))).status).toBe(400);
  });
});
