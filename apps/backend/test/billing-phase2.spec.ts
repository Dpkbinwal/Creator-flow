/**
 * Plans & pricing, Phase 2: per-customer currency (INR for India, USD otherwise), GST tax invoices (CGST + SGST in the
 * seller's state, IGST elsewhere, none outside India), yearly billing (and switching period at renewal), and coupons
 * (percent / amount, limited charges, once per workspace, expiry and use limits, given by staff, 100% off). The
 * simulated provider stands in for the card network.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { BillingService, PlanCatalogService } from '../src/modules/billing/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let billing: BillingService;
let catalog: PlanCatalogService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.92.${ipSeq++}`;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const code = (p: string) => `${p}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
jest.setTimeout(120_000);

interface S { agent: TestAgent; csrf: string; ws: string }
async function login(opts: { platformRole?: 'superadmin'; ws?: string } = {}): Promise<S> {
  const email = `p2-${uniq()}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `Pia ${email.slice(3, 8)}`, passwordHash: await hashPassword(PW), platformRole: opts.platformRole ?? 'none', emailVerifiedAt: new Date() } });
  const ws = opts.ws ?? (await prisma.workspace.create({ data: { name: `Phase2 ${uniq()}` } })).id;
  if (!opts.platformRole) await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, ws };
}
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);
const send = (s: S, method: 'post' | 'put' | 'patch' | 'delete', url: string, body: object = {}) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
/** Simulated checkout with test card 4242. Returns the invoice it created. */
async function buy(s: S, body: object) {
  const c = await send(s, 'post', '/billing/checkout', { mode: 'plan', ...body });
  expect(c.status).toBe(200);
  if (!String(c.body.url).includes('sim-checkout')) return c.body.url as string; // applied at once (nothing to pay)
  const token = c.body.url.split('/').pop();
  const back = await get(s, `/billing/checkout/return?session=${token}&card=4242`);
  expect(back.headers.location).toMatch(/checkout=paid/);
  return back.headers.location as string;
}
const sub = (ws: string) => prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } });
const lastInvoice = (ws: string) => prisma.invoice.findFirstOrThrow({ where: { workspaceId: ws }, orderBy: { issuedAt: 'desc' } });
const renewNow = async (ws: string) => { const s0 = await sub(ws); await billing.renew(new Date(s0.periodEnd.getTime() + 1000), ws); };

let root: S;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  billing = app.get(BillingService);
  catalog = app.get(PlanCatalogService);
  await prisma.planCatalog.deleteMany();
  await prisma.billingSettings.deleteMany();
  await catalog.reload();
  root = await login({ platformRole: 'superadmin' });
});
afterAll(async () => {
  await prisma?.planCatalog.deleteMany();
  await prisma?.billingSettings.deleteMany();
  await catalog?.reload();
  await app?.close();
  await prisma?.$disconnect();
});

describe('billing profile and currency', () => {
  it('checks the profile: Indian state required, GSTIN format and state, no GSTIN outside India', async () => {
    const s = await login();
    expect((await send(s, 'put', '/billing/profile', { legalName: 'Acme', country: 'IN' })).status).toBe(400);
    expect((await send(s, 'put', '/billing/profile', { legalName: 'Acme', country: 'IN', state: '29', gstin: 'NOTAGSTIN' })).status).toBe(400);
    expect((await send(s, 'put', '/billing/profile', { legalName: 'Acme', country: 'IN', state: '29', gstin: '27ABCDE1234F1Z5' })).status).toBe(400);
    expect((await send(s, 'put', '/billing/profile', { legalName: 'Acme', country: 'US', gstin: '29ABCDE1234F1Z5' })).status).toBe(400);
    const ok = await send(s, 'put', '/billing/profile', { legalName: 'Acme Media Pvt Ltd', country: 'in', state: '29', gstin: '29abcde1234f1z5' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ currency: 'INR', profile: { country: 'IN', state: '29', gstin: '29ABCDE1234F1Z5', currency: 'INR' } });
    expect(ok.body.plans.find((p: { id: string }) => p.id === 'starter')).toMatchObject({ priceInr: 1999, yearlyPriceInr: 19990 });
  });

  it('GST: IGST from another state, CGST + SGST in the seller state, none outside India', async () => {
    const s = await login();
    await send(s, 'put', '/billing/profile', { legalName: 'Kolkata Films', country: 'IN', state: '19' });
    const igst = await send(s, 'post', '/billing/quote', { planId: 'starter' });
    expect(igst.body).toMatchObject({ currency: 'INR', subtotal: 1999, taxLines: [{ label: 'IGST 18%', amount: 359.82 }], total: 2358.82 });

    expect((await send(root, 'put', '/platform/billing-settings', { sellerLegalName: 'CreatorFlow Technologies Pvt Ltd', sellerState: '19', sellerGstin: '19ABCDE1234F1Z5' })).status).toBe(200);
    const local = await send(s, 'post', '/billing/quote', { planId: 'starter' });
    expect(local.body.taxLines).toEqual([{ label: 'CGST 9%', ratePct: 9, amount: 179.91 }, { label: 'SGST 9%', ratePct: 9, amount: 179.91 }]);
    expect(local.body.total).toBe(2358.82);

    await buy(s, { planId: 'starter' });
    const inv = await lastInvoice(s.ws);
    expect(inv).toMatchObject({ currency: 'INR', seller: { legalName: 'CreatorFlow Technologies Pvt Ltd', gstin: '19ABCDE1234F1Z5' }, buyer: { legalName: 'Kolkata Films', state: '19' } });
    expect(Number(inv.total)).toBe(2358.82);
    expect((await sub(s.ws)).currency).toBe('INR');
    const view = await get(s, `/billing/invoices/${inv.id}`);
    expect(view.body).toMatchObject({ currency: 'INR', subtotal: 1999, taxTotal: 359.82 });

    const usd = await login();
    const q = await send(usd, 'post', '/billing/quote', { planId: 'starter' });
    expect(q.body).toMatchObject({ currency: 'USD', subtotal: 29, taxLines: [], total: 29 });
    await send(root, 'put', '/platform/billing-settings', { sellerLegalName: null, sellerState: null, sellerGstin: null });
  });

  it('the currency cannot change while a paid plan runs', async () => {
    const s = await login();
    await buy(s, { planId: 'starter' });
    expect((await sub(s.ws)).currency).toBe('USD');
    const r = await send(s, 'put', '/billing/profile', { legalName: 'Moved to Pune', country: 'IN', state: '27' });
    expect(r.status).toBe(409);
    expect((await send(s, 'put', '/billing/profile', { legalName: 'Still in Texas', country: 'US' })).status).toBe(200);
  });
});

describe('yearly billing', () => {
  it('a yearly plan charges the yearly price for 12 months; switching to monthly waits for renewal', async () => {
    const s = await login();
    await buy(s, { planId: 'starter', interval: 'year' });
    const s1 = await sub(s.ws);
    expect(s1).toMatchObject({ planId: 'starter', interval: 'year', status: 'active' });
    expect(Number(s1.price)).toBe(290);
    const months = (s1.periodEnd.getUTCFullYear() - s1.periodStart.getUTCFullYear()) * 12 + s1.periodEnd.getUTCMonth() - s1.periodStart.getUTCMonth();
    expect(months).toBe(12);
    expect(Number((await lastInvoice(s.ws)).total)).toBe(290);

    // Upgrades keep the period; a different period is refused at checkout.
    expect((await send(s, 'post', '/billing/checkout', { mode: 'plan', planId: 'creator', interval: 'month' })).status).toBe(409);
    expect((await send(s, 'post', '/billing/plan', { planId: 'starter', interval: 'month' })).status).toBe(200);
    expect((await sub(s.ws)).scheduledInterval).toBe('month');
    await renewNow(s.ws);
    const s2 = await sub(s.ws);
    expect(s2).toMatchObject({ interval: 'month', scheduledInterval: null });
    expect(Number(s2.price)).toBe(29);
  });
});

describe('coupons', () => {
  it('staff create coupons; tenants cannot; codes are unique and the discount is checked', async () => {
    const tenant = await login();
    expect((await get(tenant, '/platform/coupons')).status).toBe(403);
    const c = code('DUP');
    expect((await send(root, 'post', '/platform/coupons', { code: c, kind: 'percent', durationPeriods: 1 })).status).toBe(400); // no % given
    expect((await send(root, 'post', '/platform/coupons', { code: c, kind: 'amount', amountOffUsd: 5, durationPeriods: 1 })).status).toBe(400); // INR missing
    expect((await send(root, 'post', '/platform/coupons', { code: c, kind: 'percent', percentOff: 10, durationPeriods: 1 })).status).toBe(201);
    expect((await send(root, 'post', '/platform/coupons', { code: c.toLowerCase(), kind: 'percent', percentOff: 10, durationPeriods: 1 })).status).toBe(409);
  });

  it('a 20% code for 2 charges: checkout and the next renewal are discounted, then full price; once per workspace', async () => {
    const c = code('LAUNCH');
    const created = await send(root, 'post', '/platform/coupons', { code: c, kind: 'percent', percentOff: 20, durationPeriods: 2, planIds: ['starter', 'creator'] });
    expect(created.body.summary).toBe('20% off for 2 charges');
    const s = await login();
    const preview = await send(s, 'post', '/billing/quote', { planId: 'starter', coupon: c.toLowerCase() });
    expect(preview.body).toMatchObject({ total: 23.2, coupon: { applied: true, summary: '20% off for 2 charges' } });
    const wrongPlan = await send(s, 'post', '/billing/quote', { planId: 'agency', coupon: c });
    expect(wrongPlan.body.coupon).toMatchObject({ applied: false, reason: 'This code does not apply to this plan.' });

    await buy(s, { planId: 'starter', coupon: c });
    expect(Number((await lastInvoice(s.ws)).total)).toBe(23.2);
    expect(await sub(s.ws)).toMatchObject({ couponPeriodsLeft: 1 });
    await renewNow(s.ws);
    expect(Number((await lastInvoice(s.ws)).total)).toBe(23.2);
    expect(await sub(s.ws)).toMatchObject({ couponId: null, couponPeriodsLeft: null });
    await renewNow(s.ws);
    expect(Number((await lastInvoice(s.ws)).total)).toBe(29);

    // Once per workspace; codes never apply to upgrades.
    await send(s, 'post', '/billing/cancel');
    expect((await send(s, 'post', '/billing/checkout', { mode: 'plan', planId: 'creator', coupon: c })).status).toBe(409);
    const list = await get(root, '/platform/coupons');
    expect(list.body.find((x: { code: string }) => x.code === c)).toMatchObject({ redemptions: 1 });
  });

  it('expired, switched-off and used-up codes are refused', async () => {
    const expired = code('OLD');
    await send(root, 'post', '/platform/coupons', { code: expired, kind: 'percent', percentOff: 50, durationPeriods: 1, expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const once = code('ONCE');
    const one = await send(root, 'post', '/platform/coupons', { code: once, kind: 'percent', percentOff: 50, durationPeriods: 1, maxRedemptions: 1 });
    const a = await login();
    expect((await send(a, 'post', '/billing/quote', { planId: 'starter', coupon: expired })).body.coupon.reason).toBe('This code has expired.');
    await buy(a, { planId: 'starter', coupon: once });
    const b = await login();
    expect((await send(b, 'post', '/billing/quote', { planId: 'starter', coupon: once })).body.coupon.reason).toBe('This code has been used up.');
    await send(root, 'patch', `/platform/coupons/${one.body.id}`, { maxRedemptions: 5, active: false });
    expect((await send(b, 'post', '/billing/quote', { planId: 'starter', coupon: once })).body.coupon.reason).toBe('This code is no longer active.');
    expect((await send(b, 'post', '/billing/checkout', { mode: 'plan', planId: 'starter', coupon: once })).status).toBe(409);
  });

  it('a code given by staff discounts the first purchase in the workspace currency; 100% off needs no payment', async () => {
    const fixed = code('GIFT');
    await send(root, 'post', '/platform/coupons', { code: fixed, kind: 'amount', amountOffUsd: 10, amountOffInr: 500, durationPeriods: null });
    const s = await login();
    await send(s, 'put', '/billing/profile', { legalName: 'Chennai Studio', country: 'IN', state: '33' });
    expect((await send(root, 'post', `/platform/workspaces/${s.ws}/coupon`, { code: fixed })).status).toBe(200);
    expect((await send(root, 'post', `/platform/workspaces/${s.ws}/coupon`, { code: fixed })).status).toBe(409); // already used
    const detail = await get(root, `/platform/workspaces/${s.ws}`);
    expect(detail.body.subscription.coupon).toMatchObject({ code: fixed, periodsLeft: null });
    expect(detail.body.billingProfile).toMatchObject({ country: 'IN', currency: 'INR' });
    await buy(s, { planId: 'starter' });
    const inv = await lastInvoice(s.ws);
    expect(Number(inv.subtotal)).toBe(1499); // ₹1,999 − ₹500
    expect(Number(inv.total)).toBe(1768.82); // + 18% IGST
    expect((await sub(s.ws)).couponPeriodsLeft).toBeNull(); // forever: still on
    expect((await send(root, 'delete', `/platform/workspaces/${s.ws}/coupon`)).status).toBe(200);
    expect((await sub(s.ws)).couponId).toBeNull();

    const free = code('FREE');
    await send(root, 'post', '/platform/coupons', { code: free, kind: 'percent', percentOff: 100, durationPeriods: 1 });
    const f = await login();
    const url = await buy(f, { planId: 'creator', coupon: free });
    expect(url).toMatch(/^\/billing\?checkout=paid&invoice=/);
    expect(await sub(f.ws)).toMatchObject({ planId: 'creator', status: 'active', couponId: null });
    expect(Number((await lastInvoice(f.ws)).total)).toBe(0);
  });
});
