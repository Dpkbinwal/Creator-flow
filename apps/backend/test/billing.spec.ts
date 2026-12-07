/**
 * Billing & usage: the 14-day trial, simulated checkout (test cards 4242 succeeds / 0002 declines), prorated
 * upgrades, downgrades and cancellation at the end of the period, idempotent renewals with overage, a declined
 * renewal → past due + alert → new card retries and recovers, a trial that ends without a card, the plan-limit alert,
 * client cost statements that reconcile with ai_usage (+ markup, CSV), admin-only access and workspace isolation.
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
import { BillingService } from '../src/modules/billing/public';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let billing: BillingService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.77.${ipSeq++}`;
jest.setTimeout(120_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function login(key: string, role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const wsId = workspaceId ?? (await prisma.workspace.create({ data: { name: `Bill ${key}` } })).id;
  const email = `b-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `Bea ${key}`, passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: wsId, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

/** Checkout through the simulated provider: start, open the page, pay (or cancel) with a test card. Returns the redirect. */
async function buy(s: Session, body: object, card: '4242' | '0002' | 'cancel' = '4242') {
  const c = await post(s, '/billing/checkout', body);
  expect(c.status).toBe(200);
  const token = c.body.url.split('/').pop();
  const page = await request(app.getHttpServer()).get(c.body.url);
  expect(page.status).toBe(200);
  const back = await get(s, `/billing/checkout/return?session=${token}${card === 'cancel' ? '&cancel=1' : `&card=${card}`}`);
  expect(back.status).toBe(302);
  return { location: back.headers.location as string, token, page: page.text, csp: page.headers['content-security-policy'] as string };
}
const sub = (ws: string) => prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } });
const invoices = (ws: string) => prisma.invoice.findMany({ where: { workspaceId: ws }, orderBy: { issuedAt: 'asc' } });

/** `n` projects (of one client) that each produced a final video at `at`. */
async function produce(ws: string, n: number, at: Date, clientId?: string) {
  const cid = clientId ?? (await prisma.client.create({ data: { workspaceId: ws, name: `Prod ${randomUUID().slice(0, 6)}` } })).id;
  for (let i = 0; i < n; i++) {
    const p = await prisma.project.create({ data: { workspaceId: ws, clientId: cid, title: `Video ${i}` } });
    await prisma.mediaVersion.create({ data: { workspaceId: ws, projectId: p.id, videoId: await videoOf(prisma, p.id), version: 1, assetId: randomUUID(), sha256: 'x'.repeat(64), durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1, createdAt: at } });
  }
  return cid;
}

let admin: Session;
let editor: Session;
let other: Session;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  billing = app.get(BillingService);
  admin = await login('admin', 'admin');
  editor = await login('editor', 'editor', admin.workspaceId);
  other = await login('other', 'admin');
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('subscription and checkout', () => {
  it('the first read starts a 14-day Agency trial; editors cannot see billing', async () => {
    const r = await get(admin, '/billing');
    expect(r.status).toBe(200);
    expect(r.body.subscription).toMatchObject({ planId: 'agency', status: 'trialing', cancelAtPeriodEnd: false, paymentMethod: null });
    const days = (Date.parse(r.body.subscription.trialEndsAt) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);
    expect(r.body.payments).toBe('simulated');
    expect(r.body.months).toHaveLength(6);
    expect(r.body.nextInvoice).toMatchObject({ totalUsd: 249 });
    expect((await get(editor, '/billing')).status).toBe(403);
    expect((await post(editor, '/billing/checkout', { mode: 'plan', planId: 'starter' })).status).toBe(403);
  });

  it('a declined card or Cancel changes nothing; a checkout link works once', async () => {
    const declined = await buy(admin, { mode: 'plan', planId: 'starter' }, '0002');
    expect(declined.location).toBe('/billing?checkout=declined');
    const canceled = await buy(admin, { mode: 'plan', planId: 'starter' }, 'cancel');
    expect(canceled.location).toBe('/billing?checkout=canceled');
    expect(await sub(admin.workspaceId)).toMatchObject({ planId: 'agency', status: 'trialing', pmLast4: null });
    expect(await invoices(admin.workspaceId)).toHaveLength(0);
    const again = await get(admin, `/billing/checkout/return?session=${canceled.token}&card=4242`);
    expect(again.headers.location).toBe('/billing?checkout=expired');
  });

  it('paying for Starter during the trial starts a paid month; the invoice is paid with the test card', async () => {
    const r = await buy(admin, { mode: 'plan', planId: 'starter' });
    expect(r.page).toContain('Pay $29.00');
    expect(r.page).toContain('Simulated checkout');
    expect(r.csp).toBe("frame-ancestors 'none'");
    expect(r.location).toMatch(/^\/billing\?checkout=paid&invoice=[0-9a-f-]{36}$/);
    const s = await sub(admin.workspaceId);
    expect(s).toMatchObject({ planId: 'starter', status: 'active', trialEndsAt: null, pmBrand: 'Visa', pmLast4: '4242' });
    const [inv] = await invoices(admin.workspaceId);
    expect(inv).toMatchObject({ kind: 'subscription', status: 'paid', planId: 'starter', pmLast4: '4242', simulated: true });
    expect(Number(inv!.total)).toBe(29);
    expect(inv!.number).toMatch(/^CF-\d{4}-\d{5}$/);
    const view = await get(admin, `/billing/invoices/${inv!.id}`);
    expect(view.body).toMatchObject({ status: 'paid', totalUsd: 29, workspaceName: 'Bill admin', paymentMethod: { brand: 'Visa', last4: '4242' } });
    expect(view.body.lines[0].description).toMatch(/^Starter plan, /);
    // isolation
    expect((await get(other, `/billing/invoices/${inv!.id}`)).status).toBe(404);
    expect((await get(other, '/billing/invoices')).body.items).toHaveLength(0);
    // audit
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: admin.workspaceId, action: 'billing.checkout' }, orderBy: { at: 'desc' } });
    expect(audit).toBeTruthy();
  });

  it('upgrading Starter → Agency charges the price difference for the time left in the period', async () => {
    const before = await sub(admin.workspaceId);
    // Half the period is left.
    const len = before.periodEnd.getTime() - before.periodStart.getTime();
    const halfEnd = new Date(Date.now() + len / 2);
    await prisma.subscription.update({ where: { workspaceId: admin.workspaceId }, data: { periodStart: new Date(Date.now() - len / 2), periodEnd: halfEnd } });
    const r = await buy(admin, { mode: 'plan', planId: 'agency' });
    expect(r.location).toMatch(/checkout=paid/);
    const up = (await invoices(admin.workspaceId)).find((i) => i.kind === 'upgrade')!;
    expect(Number(up.total)).toBeCloseTo((249 - 29) / 2, 0);
    expect((up.lines as { description: string }[])[0]!.description).toMatch(/^Upgrade Starter → Agency, prorated for 50%/);
    const s = await sub(admin.workspaceId);
    expect(s.planId).toBe('agency');
    expect(s.periodEnd.getTime()).toBe(halfEnd.getTime()); // an upgrade keeps the period
    // Same plan again → 409; a downgrade through checkout → 409.
    expect((await post(admin, '/billing/checkout', { mode: 'plan', planId: 'agency' })).status).toBe(409);
    expect((await post(admin, '/billing/checkout', { mode: 'plan', planId: 'starter' })).status).toBe(409);
  });
});

describe('renewals', () => {
  it('a downgrade waits for the renewal; renewal bills the next period + overage, exactly once', async () => {
    const ws = admin.workspaceId;
    expect((await post(admin, '/billing/plan', { planId: 'creator' })).body.subscription.scheduledPlanId).toBe('creator');
    expect((await post(admin, '/billing/plan', { planId: 'agency' })).body.subscription.scheduledPlanId).toBeNull(); // back to current
    await post(admin, '/billing/plan', { planId: 'starter' });
    const s0 = await sub(ws);
    // 252 projects produced a video this period on Agency (250 included) → 2 extra at $1.
    await produce(ws, 252, new Date(s0.periodEnd.getTime() - DAY));
    const summary = (await get(admin, '/billing')).body;
    expect(summary.usage.videos).toEqual({ used: 252, limit: 250 });
    expect(summary.usage).toMatchObject({ overageVideos: 2, overageUsd: 2 });
    expect(summary.nextInvoice).toMatchObject({ totalUsd: 31 }); // Starter 29 + 2 overage

    const at = new Date(s0.periodEnd.getTime() + 1000);
    expect(await billing.renew(at, ws)).toBe(1);
    expect(await billing.renew(at, ws)).toBe(0); // idempotent
    const s1 = await sub(ws);
    expect(s1).toMatchObject({ planId: 'starter', status: 'active', scheduledPlanId: null });
    expect(s1.periodStart.getTime()).toBe(s0.periodEnd.getTime());
    const renewal = (await invoices(ws)).filter((i) => i.kind === 'renewal');
    expect(renewal).toHaveLength(1);
    expect(renewal[0]).toMatchObject({ status: 'paid', planId: 'starter' });
    expect(Number(renewal[0]!.total)).toBe(31);
    expect((renewal[0]!.lines as { description: string }[]).map((l) => l.description)).toEqual([expect.stringMatching(/^Starter plan, /), "Overage: 2 videos above the Agency plan's 250"]);
  });

  it('several missed periods are caught up after downtime', async () => {
    const ws = admin.workspaceId;
    const s = await sub(ws);
    const later = new Date(s.periodEnd.getTime() + 62 * DAY); // ~3 periods
    const n = await billing.renew(later, ws);
    expect(n).toBeGreaterThanOrEqual(3);
    expect((await sub(ws)).periodEnd.getTime()).toBeGreaterThan(later.getTime());
    const keys = (await invoices(ws)).filter((i) => i.kind === 'renewal').map((i) => i.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a declined renewal → past due + Payment failed alert; a new card pays it and resolves the alert', async () => {
    const ws = admin.workspaceId;
    await prisma.subscription.update({ where: { workspaceId: ws }, data: { pmLast4: '0002' } });
    const s = await sub(ws);
    await billing.renew(new Date(s.periodEnd.getTime() + 1000), ws);
    expect((await sub(ws)).status).toBe('past_due');
    const failed = (await invoices(ws)).filter((i) => i.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.failureReason).toMatch(/declined/);
    const alert = await prisma.alert.findUnique({ where: { dedupeKey: `billing:payment:${ws}` } });
    expect(alert).toMatchObject({ kind: 'payment_failed', severity: 'high', resolvedAt: null, link: '/billing' });
    // Past due: no further renewals until fixed.
    expect(await billing.renew(new Date(s.periodEnd.getTime() + 90 * DAY), ws)).toBe(0);

    const bad = await buy(admin, { mode: 'card' }, '0002');
    expect(bad.location).toBe('/billing?checkout=declined');
    expect((await sub(ws)).status).toBe('past_due');
    const good = await buy(admin, { mode: 'card' });
    expect(good.location).toMatch(/^\/billing\?checkout=card_saved&invoice=/);
    expect(await sub(ws)).toMatchObject({ status: 'active', pmLast4: '4242' });
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: failed[0]!.id } });
    expect(inv).toMatchObject({ status: 'paid', attempts: 2, pmLast4: '4242', failureReason: null });
    expect((await prisma.alert.findUnique({ where: { dedupeKey: `billing:payment:${ws}` } }))!.resolvedAt).not.toBeNull();
  });

  it('cancel at period end (resume undoes it); the renewal then moves to Free without an invoice', async () => {
    const ws = admin.workspaceId;
    expect((await post(admin, '/billing/cancel')).body.subscription.cancelAtPeriodEnd).toBe(true);
    expect((await post(admin, '/billing/resume')).body.subscription.cancelAtPeriodEnd).toBe(false);
    expect((await post(admin, '/billing/resume')).status).toBe(409);
    await post(admin, '/billing/cancel');
    const before = (await invoices(ws)).length;
    const s = await sub(ws);
    await billing.renew(new Date(s.periodEnd.getTime() + 1000), ws);
    expect(await sub(ws)).toMatchObject({ planId: 'free', status: 'active', cancelAtPeriodEnd: false });
    expect((await invoices(ws)).length).toBe(before); // nothing to bill (no overage this period)
  });

  it('a trial that ends without a card → past due with an unpaid first invoice and a "Trial ended" alert', async () => {
    const s = await login('trial', 'admin');
    await get(s, '/billing');
    const t = await sub(s.workspaceId);
    await billing.renew(new Date(t.periodEnd.getTime() + 1000), s.workspaceId);
    expect(await sub(s.workspaceId)).toMatchObject({ status: 'past_due', planId: 'agency' });
    const [inv] = await invoices(s.workspaceId);
    expect(inv).toMatchObject({ status: 'failed', failureReason: 'No card on file.' });
    expect(Number(inv!.total)).toBe(249);
    expect((await prisma.alert.findUnique({ where: { dedupeKey: `billing:payment:${s.workspaceId}` } }))!.title).toBe('Trial ended: payment needed');
    // Moving to Free instead voids the unpaid invoice.
    expect((await post(s, '/billing/plan', { planId: 'free' })).body.subscription).toMatchObject({ planId: 'free', status: 'active' });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv!.id } })).status).toBe('void');
  });

  it('plan-limit alert once at 80% of the plan videos', async () => {
    const s = await login('limit', 'admin');
    await get(s, '/billing');
    await post(s, '/billing/plan', { planId: 'free' }); // trial → Free: 3 videos
    const cur = await sub(s.workspaceId);
    await produce(s.workspaceId, 3, new Date(cur.periodStart.getTime() + 1000));
    await billing.checkPlanLimits(s.workspaceId);
    await billing.checkPlanLimits(s.workspaceId);
    const a = await prisma.alert.findUnique({ where: { dedupeKey: `billing:plan:${s.workspaceId}` } });
    expect(a).toMatchObject({ kind: 'plan_limit', title: 'Plan videos used up', count: 1 });
  });
});

describe('client cost statements', () => {
  it('per-client AI cost reconciles with ai_usage, with markup and CSV', async () => {
    const s = await login('stmt', 'admin');
    const month = new Date().toISOString().slice(0, 7);
    const mk = async (name: string, costs: number[]) => {
      const c = await prisma.client.create({ data: { workspaceId: s.workspaceId, name } });
      const p = await prisma.project.create({ data: { workspaceId: s.workspaceId, clientId: c.id, title: `${name} reel` } });
      const r = await prisma.workflowRun.create({ data: { workspaceId: s.workspaceId, projectId: p.id, videoId: await videoOf(prisma, p.id), templateKey: 'topic', runMode: 'hybrid', videoMode: 'cheap', createdBy: s.userId } });
      for (const cost of costs) await prisma.aiUsage.create({ data: { workspaceId: s.workspaceId, runId: r.id, providerId: 'fake', model: 'm', cost, latencyMs: 1, idempotencyKey: randomUUID() } });
      return c.id;
    };
    await mk('Brewline', [1.25, 2.5]);
    await mk('=Kosmo', [0.4]);
    await prisma.aiUsage.create({ data: { workspaceId: s.workspaceId, providerId: 'fake', model: 'm', cost: 0.35, latencyMs: 1, idempotencyKey: randomUUID() } }); // no run
    const r = await get(s, `/billing/statements?month=${month}&markupPct=20`);
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x: { name: string }) => x.name)).toEqual(['Brewline', '=Kosmo']);
    expect(r.body.rows[0]).toMatchObject({ projects: 1, aiCostUsd: 3.75, billableUsd: 4.5 });
    expect(r.body.unassignedUsd).toBe(0.35);
    expect(r.body.total.aiCostUsd + r.body.unassignedUsd).toBeCloseTo(4.5, 6);
    const csv = await get(s, `/billing/statements.csv?month=${month}&markupPct=20`);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Brewline,1,0,0,3.75,4.50');
    expect(csv.text).toContain("'=Kosmo"); // formula injection neutralised
    expect((await get(s, '/billing/statements?month=2026-13')).status).toBe(400);
    expect((await get(other, `/billing/statements?month=${month}`)).body.rows).toEqual([]);
  });
});

describe('docs/29 B7: checkout sessions live in Postgres and are used once, with the payment', () => {
  it('a failure while applying the payment leaves the session usable; the retry applies it exactly once', async () => {
    const s = await login('b7', 'admin');
    const c = await post(s, '/billing/checkout', { mode: 'plan', planId: 'starter' });
    expect(c.status).toBe(200);
    const token = c.body.url.split('/').pop() as string;
    // Stored in Postgres, not Redis.
    expect(await prisma.checkoutSession.findUnique({ where: { token } })).toMatchObject({ workspaceId: s.workspaceId, consumedAt: null });

    // The database fails half-way through applying the purchase (after the charge, before the invoice).
    const spy = jest.spyOn(billing as unknown as { applyPaidQuote: () => Promise<unknown> }, 'applyPaidQuote').mockRejectedValueOnce(new Error('connection lost'));
    const failed = await get(s, `/billing/checkout/return?session=${token}&card=4242`);
    spy.mockRestore();
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect((await prisma.checkoutSession.findUniqueOrThrow({ where: { token } })).consumedAt).toBeNull(); // rolled back with it
    expect(await invoices(s.workspaceId)).toHaveLength(0);

    const ok = await get(s, `/billing/checkout/return?session=${token}&card=4242`);
    expect(ok.headers.location).toMatch(/checkout=paid/);
    expect((await prisma.checkoutSession.findUniqueOrThrow({ where: { token } })).consumedAt).not.toBeNull();
    expect((await sub(s.workspaceId)).planId).toBe('starter');
    // Used once: a replay of the same return is "expired" and adds nothing.
    expect((await get(s, `/billing/checkout/return?session=${token}&card=4242`)).headers.location).toMatch(/checkout=expired/);
    expect((await invoices(s.workspaceId)).filter((i) => i.idempotencyKey === `checkout:${token}`)).toHaveLength(1);
  });
});
