/**
 * Client connect links: the team makes a private link for a client; the client (no session) opens it, signs in through
 * the (simulated) platform and the account is stored for that client. Replacing or revoking a link stops the old one,
 * including a sign-in that was already in progress; a team sign-in still needs the member who started it.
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
const ipBase = 10 + Math.floor(Math.random() * 200);
let ipSeq = 1;
jest.setTimeout(120_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Link ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `cl-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Lia', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.88.${ipSeq++}`).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id, userId: user.id };
}
const send = (s: Session, method: 'post' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const anon = () => request(app.getHttpServer());
const tokenOf = (url: string) => new URL(url).pathname.split('/').pop()!;
const allowHref = (html: string) => /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec(html)![1]!;

let s: Session;
let other: Session;
let clientId: string;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  s = await workspace('main');
  other = await workspace('other');
  const c = await send(s, 'post', '/clients', { name: `Cafe ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  expect(c.status).toBe(201);
  clientId = c.body.id;
});
afterAll(async () => { await app.close(); await prisma.$disconnect(); });

describe('client connect link', () => {
  it('a client connects YouTube from the link without a session', async () => {
    expect((await s.agent.get(`${API}/social-accounts/connect-links?clientId=${clientId}`)).body).toEqual({ link: null });
    const made = await send(s, 'post', '/social-accounts/connect-links', { clientId });
    expect(made.status).toBe(201);
    const token = tokenOf(made.body.url);

    const portal = await anon().get(`${API}/public/connect-links/${token}`);
    expect(portal.status).toBe(200);
    expect(portal.body.platforms).toHaveLength(4);
    expect(portal.body.platforms.find((p: { platform: string }) => p.platform === 'youtube').account).toBeNull();

    const start = await anon().get(`${API}/public/connect-links/${token}/connect/youtube`);
    expect(start.status).toBe(302);
    const consent = await anon().get(start.headers.location!);
    const back = await anon().get(allowHref(consent.text)); // no cookies: the client
    expect(back.status).toBe(302);
    expect(back.headers.location).toMatch(new RegExp(`^/connect/${token}\\?connected=youtube&account=`));

    const acc = await prisma.socialAccount.findFirstOrThrow({ where: { clientId, platform: 'youtube' } });
    expect(acc.connectedBy).toBeNull();
    expect(acc.accessTokenEnc).toBeTruthy();
    const audit = await prisma.auditLog.findFirst({ where: { targetId: acc.id, action: 'social_account.connect' } });
    expect(audit?.actorKind).toBe('client');
    expect((await anon().get(`${API}/public/connect-links/${token}`)).body.platforms.find((p: { platform: string }) => p.platform === 'youtube').account.status).toBe('connected');
  });

  it('a new link replaces the old; revoke stops a sign-in already in progress', async () => {
    const first = tokenOf((await send(s, 'post', '/social-accounts/connect-links', { clientId })).body.url);
    const second = tokenOf((await send(s, 'post', '/social-accounts/connect-links', { clientId })).body.url);
    expect((await anon().get(`${API}/public/connect-links/${first}`)).status).toBe(404);

    const start = await anon().get(`${API}/public/connect-links/${second}/connect/threads`);
    const consent = await anon().get(start.headers.location!);
    expect((await send(s, 'delete', `/social-accounts/connect-links?clientId=${clientId}`)).status).toBe(204);
    const back = await anon().get(allowHref(consent.text));
    expect(back.headers.location).toMatch(/error=expired/);
    expect(await prisma.socialAccount.count({ where: { clientId, platform: 'threads' } })).toBe(0);
    expect((await anon().get(`${API}/public/connect-links/${second}`)).status).toBe(404);
  });

  it("another workspace cannot see or make this client's link; a team callback without a session goes to login", async () => {
    expect((await other.agent.get(`${API}/social-accounts/connect-links?clientId=${clientId}`)).status).toBe(404);
    expect((await send(other, 'post', '/social-accounts/connect-links', { clientId })).status).toBe(404);

    const start = await s.agent.get(`${API}/social-accounts/connect/facebook?clientId=${clientId}&returnTo=/social`);
    const consent = await anon().get(start.headers.location!);
    const noSession = await anon().get(allowHref(consent.text));
    expect(noSession.headers.location).toMatch(/^\/login/);
  });
});
