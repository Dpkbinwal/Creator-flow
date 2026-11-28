/** docs/25: Admin → Email templates API: list, draft, preview, publish → used by real sends, restore, reset, on/off, layout. */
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
const KEY = 'auth.reset_password';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;
const uniq = () => Math.random().toString(36).slice(2, 8);
interface S { agent: TestAgent; csrf: string; email: string }
async function makeUser(platformRole: 'none' | 'support' | 'superadmin'): Promise<S> {
  const email = `et-${uniq()}@test.local`;
  await prisma.user.create({ data: { email, name: 'Tess Admin', passwordHash: await hashPassword(PW), platformRole, emailVerifiedAt: new Date() } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, email };
}
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);
const send = (s: S, method: 'post' | 'patch' | 'delete', url: string, body: object = {}) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const TOUCHED = [KEY, 'lifecycle.weekly_digest'];

let root: S;
let support: S;
beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  await prisma.emailTemplate.deleteMany({ where: { key: { in: TOUCHED } } });
  root = await makeUser('superadmin');
  support = await makeUser('support');
});
afterAll(async () => {
  await prisma.emailTemplate.deleteMany({ where: { key: { in: TOUCHED } } }); // other suites expect the defaults
  await app.close();
  await prisma.$disconnect();
});

describe('Admin → Email templates', () => {
  it('lists every template; support can read but not change', async () => {
    const r = await get(support, '/platform/email-templates');
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThanOrEqual(13);
    expect(r.body.find((x: { key: string }) => x.key === KEY)).toMatchObject({ status: 'default', enabled: true, canDisable: false });
    expect((await send(support, 'patch', `/platform/email-templates/${KEY}/draft`, { subject: 'x', preheader: '', blocks: [{ type: 'paragraph', text: 'x' }] })).status).toBe(403);
  });

  it('draft → preview → publish is what real emails use; history restores; reset brings back the default', async () => {
    const d = (await get(root, `/platform/email-templates/${KEY}`)).body;
    const custom = { ...d.defaults, subject: 'Custom reset for {{firstName}}' };
    // Without the required link button: a draft can be saved, but publishing is refused.
    const broken = { ...d.defaults, blocks: d.defaults.blocks.filter((b: { type: string }) => b.type !== 'button') };
    expect((await send(root, 'patch', `/platform/email-templates/${KEY}/draft`, broken)).status).toBe(200);
    expect((await send(root, 'post', `/platform/email-templates/${KEY}/publish`, {})).status).toBe(400);

    expect((await send(root, 'patch', `/platform/email-templates/${KEY}/draft`, custom)).body).toMatchObject({ hasDraft: true, status: 'default' });
    const pv = await send(root, 'post', `/platform/email-templates/${KEY}/preview`, { content: custom });
    expect(pv.status).toBe(200);
    expect(pv.body.subject).toBe('Custom reset for Priya');
    expect(pv.body.html).toContain('<!doctype html>');

    const pub = await send(root, 'post', `/platform/email-templates/${KEY}/publish`, { note: 'test copy' });
    expect(pub.body).toMatchObject({ status: 'custom', version: 1, hasDraft: false });
    expect(pub.body.versions[0]).toMatchObject({ version: 1, note: 'test copy' });

    // A real forgot-password email now uses v1, as HTML, with the token redacted from the stored copy.
    const user = `fp-${uniq()}@test.local`;
    await prisma.user.create({ data: { email: user, name: 'Rae Reset', passwordHash: await hashPassword(PW) } });
    expect((await request(app.getHttpServer()).post(`${API}/auth/password/forgot`).set('X-Forwarded-For', nextIp()).send({ email: user })).status).toBeLessThan(300);
    const msg = await prisma.outboundMessage.findFirstOrThrow({ where: { to: user, kind: KEY } });
    expect(msg).toMatchObject({ subject: 'Custom reset for Rae', templateKey: KEY, templateVersion: 1 });
    expect(msg.html).toContain('[redacted]');
    expect(msg.html).not.toMatch(/token=[A-Za-z0-9_-]{20,}/);
    expect(msg.body).not.toMatch(/token=[A-Za-z0-9_-]{20,}/);

    await send(root, 'patch', `/platform/email-templates/${KEY}/draft`, { ...custom, subject: 'Second' });
    expect((await send(root, 'post', `/platform/email-templates/${KEY}/publish`, {})).body.version).toBe(2);
    expect((await send(root, 'post', `/platform/email-templates/${KEY}/restore/1`)).body.version).toBe(1);
    expect((await send(root, 'post', `/platform/email-templates/${KEY}/reset`)).body).toMatchObject({ status: 'default', version: null });
    expect(await prisma.auditLog.count({ where: { targetType: 'email_template', targetId: KEY } })).toBeGreaterThanOrEqual(4);
  });

  it('sign-in emails cannot be switched off; optional ones can', async () => {
    expect((await send(root, 'patch', `/platform/email-templates/${KEY}`, { enabled: false })).status).toBe(412);
    expect((await send(root, 'patch', '/platform/email-templates/lifecycle.weekly_digest', { enabled: false })).body).toMatchObject({ enabled: false });
    expect((await send(root, 'patch', '/platform/email-templates/lifecycle.weekly_digest', { enabled: true })).body).toMatchObject({ enabled: true });
  });

  it('test send goes to the admin; the layout can be changed; unknown keys 404', async () => {
    const d = (await get(root, `/platform/email-templates/${KEY}`)).body;
    expect((await send(root, 'post', `/platform/email-templates/${KEY}/test`, { content: d.defaults })).body).toMatchObject({ to: root.email });
    const l = (await get(root, '/platform/email-layout')).body;
    const saved = await send(root, 'patch', '/platform/email-layout', { ...l.layout, footerText: 'Footer from test' });
    expect(saved.body.layout.footerText).toBe('Footer from test');
    await send(root, 'patch', '/platform/email-layout', l.layout);
    expect((await get(root, '/platform/email-templates/nope')).status).toBe(404);
  });
});
