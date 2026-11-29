/**
 * Onboarding checklist + lifecycle emails: the checklist follows real data; welcome, first-run nudge, trial ending,
 * payment reminders (days 0/3/6, none after the block) and the weekly digest are each sent once (claimed by key), only to
 * verified active owners/admins of active workspaces, and the digest honours the Settings opt-out.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { LifecycleService } from '../src/modules/lifecycle/public';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let lifecycle: LifecycleService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.44.${ipSeq++}`;
jest.setTimeout(120_000);

interface Member { userId: string; email: string }
interface Tenant { workspaceId: string; owner: Member; agent: TestAgent; csrf: string }

async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor', verified = true): Promise<Member> {
  const email = `lc-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `Lee ${role}`, passwordHash: await hashPassword(PW), emailVerifiedAt: verified ? new Date() : null } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role } });
  return { userId: u.id, email };
}
async function tenant(opts: { createdAt?: Date; createdVia?: string; verified?: boolean } = {}): Promise<Tenant> {
  const ws = await prisma.workspace.create({ data: { name: `LC ${randomUUID().slice(0, 6)}`, createdVia: opts.createdVia ?? 'signup', ...(opts.createdAt ? { createdAt: opts.createdAt } : {}) } });
  const owner = await member(ws.id, 'owner', opts.verified ?? true);
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: owner.email, password: PW });
  expect(r.status).toBe(200);
  return { workspaceId: ws.id, owner, agent, csrf: r.body.csrfToken };
}
const mails = (workspaceId: string, kind: string) => prisma.outboundMessage.findMany({ where: { workspaceId, kind: `lifecycle.${kind}` }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  lifecycle = app.get(LifecycleService);
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('onboarding checklist', () => {
  it('follows real data, completes when the required steps are done, and admins can hide it', async () => {
    const t = await tenant();
    const get = async () => (await t.agent.get(`${API}/onboarding`)).body;
    const v0 = await get();
    expect(v0.steps.map((s: { key: string }) => s.key)).toEqual(['verify_email', 'client', 'brand_kit', 'social_account', 'first_run', 'first_video', 'invite', 'plan']);
    expect(v0).toMatchObject({ done: 1, total: 8, complete: false, dismissed: false }); // verified only
    const c = await prisma.client.create({ data: { workspaceId: t.workspaceId, name: 'Brewline' } });
    await prisma.brandKit.create({ data: { workspaceId: t.workspaceId, clientId: c.id, colors: { primary: '#5a46d4' } } });
    await prisma.socialAccount.create({ data: { workspaceId: t.workspaceId, clientId: c.id, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'YT', scopes: [] } });
    const p = await prisma.project.create({ data: { workspaceId: t.workspaceId, clientId: c.id, title: 'First' } });
    await prisma.workflowRun.create({ data: { workspaceId: t.workspaceId, projectId: p.id, videoId: await videoOf(prisma, p.id), templateKey: 'topic', runMode: 'hybrid', videoMode: 'cheap', createdBy: t.owner.userId, status: 'completed' } });
    expect((await get()).complete).toBe(false); // no finished video yet
    await prisma.mediaVersion.create({ data: { workspaceId: t.workspaceId, projectId: p.id, videoId: await videoOf(prisma, p.id), version: 1, assetId: randomUUID(), sha256: 'x'.repeat(64), durationMs: 1000, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
    const v1 = await get();
    expect(v1).toMatchObject({ done: 6, complete: true });
    expect(v1.steps.find((s: { key: string }) => s.key === 'brand_kit').href).toBe(`/clients/${c.id}`);
    const d = await t.agent.put(`${API}/onboarding/dismissed`).set('X-CSRF-Token', t.csrf).send({ dismissed: true });
    expect(d.body.dismissed).toBe(true);
    expect(await prisma.auditLog.findFirst({ where: { workspaceId: t.workspaceId, action: 'onboarding.dismiss' } })).toBeTruthy();
    // An editor reads it but cannot hide it.
    const ed = await member(t.workspaceId, 'editor');
    const ea = request.agent(app.getHttpServer());
    const login = await ea.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: ed.email, password: PW });
    expect((await ea.get(`${API}/onboarding`)).status).toBe(200);
    expect((await ea.put(`${API}/onboarding/dismissed`).set('X-CSRF-Token', login.body.csrfToken).send({ dismissed: false })).status).toBe(403);
  });
});

describe('lifecycle emails', () => {
  it('welcome: once per new verified owner; never to unverified owners or suspended workspaces', async () => {
    const t = await tenant();
    const unverified = await tenant({ verified: false });
    const suspended = await tenant();
    await prisma.workspace.update({ where: { id: suspended.workspaceId }, data: { status: 'suspended' } });
    await lifecycle.tick();
    await lifecycle.tick(); // idempotent
    const w = await mails(t.workspaceId, 'welcome');
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ to: t.owner.email, channel: 'email', status: 'simulated' });
    expect(w[0]!.subject).toMatch(/^Welcome to CreatorFlow: LC /);
    expect(w[0]!.body).toContain('/'); // dashboard link
    expect(await mails(unverified.workspaceId, 'welcome')).toHaveLength(0);
    expect(await mails(suspended.workspaceId, 'welcome')).toHaveLength(0);
  });

  it('first-run nudge after 3 days without any run; not when a run exists', async () => {
    const idle = await tenant({ createdAt: new Date(Date.now() - 4 * DAY) });
    const busy = await tenant({ createdAt: new Date(Date.now() - 4 * DAY) });
    const c = await prisma.client.create({ data: { workspaceId: busy.workspaceId, name: 'C' } });
    const p = await prisma.project.create({ data: { workspaceId: busy.workspaceId, clientId: c.id, title: 'P' } });
    await prisma.workflowRun.create({ data: { workspaceId: busy.workspaceId, projectId: p.id, videoId: await videoOf(prisma, p.id), templateKey: 'topic', runMode: 'hybrid', videoMode: 'cheap', createdBy: busy.owner.userId } });
    await lifecycle.tick();
    expect(await mails(idle.workspaceId, 'first_run_nudge')).toHaveLength(1);
    expect(await mails(busy.workspaceId, 'first_run_nudge')).toHaveLength(0);
  });

  it('trial ending: owners and admins (not editors) once, only without a card', async () => {
    const t = await tenant();
    const admin = await member(t.workspaceId, 'admin');
    await member(t.workspaceId, 'editor');
    const end = new Date(Date.now() + 2 * DAY);
    await prisma.subscription.create({ data: { workspaceId: t.workspaceId, planId: 'agency', status: 'trialing', periodStart: new Date(Date.now() - 12 * DAY), periodEnd: end, trialEndsAt: end } });
    const withCard = await tenant();
    await prisma.subscription.create({ data: { workspaceId: withCard.workspaceId, planId: 'agency', status: 'trialing', periodStart: new Date(), periodEnd: end, trialEndsAt: end, pmBrand: 'Visa', pmLast4: '4242' } });
    await lifecycle.tick();
    await lifecycle.tick();
    const m = await mails(t.workspaceId, 'trial_ending');
    expect(m.map((x) => x.to).sort()).toEqual([admin.email, t.owner.email].sort());
    expect(m[0]!.subject).toBe('Your Agency trial ends in 2 days');
    expect(await mails(withCard.workspaceId, 'trial_ending')).toHaveLength(0);
  });

  it('payment reminders on days 0, 3 and 6 (once each), none once the block has started', async () => {
    const t = await tenant();
    await prisma.subscription.create({ data: { workspaceId: t.workspaceId, planId: 'starter', status: 'past_due', periodStart: new Date(), periodEnd: new Date(Date.now() + 30 * DAY) } });
    const issued = new Date();
    await prisma.invoice.create({ data: { workspaceId: t.workspaceId, number: `T-${randomUUID().slice(0, 8)}`, kind: 'renewal', status: 'failed', planId: 'starter', periodStart: issued, periodEnd: new Date(issued.getTime() + 30 * DAY), subtotal: 29, total: 29, idempotencyKey: randomUUID(), issuedAt: issued, failureReason: 'Card declined (simulated test card •••• 0002).' } });
    const at = (d: number) => new Date(issued.getTime() + d * DAY + 60_000);
    await lifecycle.tick(at(0));
    await lifecycle.tick(at(1));
    await lifecycle.tick(at(3));
    await lifecycle.tick(at(6));
    await lifecycle.tick(at(7)); // blocked from day 7: the banner and alert take over
    const m = await mails(t.workspaceId, 'payment_reminder');
    expect(m.map((x) => x.subject)).toEqual(['Payment failed for your CreatorFlow plan', 'Reminder: payment needed (4 days left)', 'Reminder: payment needed (1 day left)']);
    expect(m[0]!.body).toContain('Card declined');
  });

  it('weekly digest: once per ISO week after Monday 08:00 UTC, with the week in numbers; honours the opt-out', async () => {
    const t = await tenant({ createdAt: new Date(Date.now() - 20 * DAY) });
    const off = await tenant({ createdAt: new Date(Date.now() - 20 * DAY) });
    await prisma.workspace.update({ where: { id: off.workspaceId }, data: { notificationSettings: { email: { enabled: true, recipients: [] }, telegram: { enabled: false, chatId: null }, minSeverity: 'medium', muted: [], weeklyDigest: false } } });
    const now = new Date();
    const mondayNine = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7), 9));
    const c = await prisma.client.create({ data: { workspaceId: t.workspaceId, name: 'C' } });
    const p = await prisma.project.create({ data: { workspaceId: t.workspaceId, clientId: c.id, title: 'P' } });
    await prisma.mediaVersion.create({ data: { workspaceId: t.workspaceId, projectId: p.id, videoId: await videoOf(prisma, p.id), version: 1, assetId: randomUUID(), sha256: 'x'.repeat(64), durationMs: 1000, width: 1080, height: 1920, fps: 30, sizeBytes: 1, createdAt: new Date(mondayNine.getTime() - DAY) } });
    await lifecycle.tick(new Date(mondayNine.getTime() - 2 * 3_600_000)); // Monday 07:00: too early
    expect(await mails(t.workspaceId, 'weekly_digest')).toHaveLength(0);
    await lifecycle.tick(mondayNine);
    await lifecycle.tick(new Date(mondayNine.getTime() + DAY)); // same week
    const m = await mails(t.workspaceId, 'weekly_digest');
    expect(m).toHaveLength(1);
    expect(m[0]!.subject).toBe('Your week in CreatorFlow: 1 video, 0 posts');
    expect(m[0]!.body).toMatch(/Videos finished: 1/);
    expect(m[0]!.body).toMatch(/Turn this email off: .*\/settings#notifications/);
    expect(await mails(off.workspaceId, 'weekly_digest')).toHaveLength(0);
    // The preview endpoint (Settings → Notifications) returns the same content.
    const pv = await t.agent.get(`${API}/lifecycle/digest-preview`);
    expect(pv.status).toBe(200);
    expect(pv.body).toMatchObject({ workspaceName: expect.stringMatching(/^LC /), plan: { name: 'Agency' } });
  });
});
