/**
 * Admin → Plans & pricing (Phase 1): super admins edit the plan catalog (price, limits, features, visibility,
 * grandfathering) and the trial; a new price reaches new buyers at once and existing subscribers at renewal (never
 * when grandfathered); a negotiated price per workspace wins and survives renewal; every change is audited; tenants
 * get 403. The catalog is platform-wide, so this spec restores the defaults when it ends.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { PLANS } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { BillingService, PlanCatalogService } from '../src/modules/billing/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let billing: BillingService;
let catalog: PlanCatalogService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.91.${ipSeq++}`;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
jest.setTimeout(120_000);

interface S { agent: TestAgent; csrf: string; userId: string }
async function makeUser(opts: { platformRole?: 'none' | 'superadmin'; workspace?: { id: string; role: 'owner' | 'admin' } } = {}): Promise<S> {
  const email = `pp-${uniq()}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `Pat ${email.slice(3, 9)}`, passwordHash: await hashPassword(PW), platformRole: opts.platformRole ?? 'none', emailVerifiedAt: new Date() } });
  if (opts.workspace) await prisma.workspaceMember.create({ data: { workspaceId: opts.workspace.id, userId: u.id, role: opts.workspace.role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: u.id };
}
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);
const send = (s: S, method: 'put' | 'patch' | 'delete', url: string, body: object = {}) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

/** A workspace paying for `planId` at `price`, whose period ended yesterday (so renew() charges the next one). */
async function payingWorkspace(planId: string, price: number) {
  const ws = await prisma.workspace.create({ data: { name: `Pricing ${uniq()}` } });
  const end = new Date(Date.now() - DAY);
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId, status: 'active', periodStart: new Date(end.getTime() - 30 * DAY), periodEnd: end, pmBrand: 'Visa', pmLast4: '4242', price } });
  return ws.id;
}
const renewalTotal = async (ws: string) => Number((await prisma.invoice.findFirstOrThrow({ where: { workspaceId: ws, kind: 'renewal' } })).total);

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
  root = await makeUser({ platformRole: 'superadmin' });
});
afterAll(async () => {
  await prisma?.planCatalog.deleteMany();
  await prisma?.billingSettings.deleteMany();
  await catalog?.reload();
  await app?.close();
  await prisma?.$disconnect();
});

describe('plan catalog', () => {
  it('super admins read every plan and the trial; tenants get 403', async () => {
    const r = await get(root, '/platform/plans');
    expect(r.status).toBe(200);
    expect(r.body.plans.map((p: { plan: { id: string } }) => p.plan.id)).toEqual(['free', 'starter', 'creator', 'agency', 'enterprise']);
    expect(r.body.settings).toMatchObject({ trialDays: 14, trialPlan: 'agency', gstRatePct: 18 });
    const ws = (await prisma.workspace.create({ data: { name: `Tenant ${uniq()}` } })).id;
    const owner = await makeUser({ workspace: { id: ws, role: 'owner' } });
    expect((await get(owner, '/platform/plans')).status).toBe(403);
    expect((await send(owner, 'put', '/platform/plans/starter', { priceUsd: 1 })).status).toBe(403);
  });

  it('refuses a paid Free plan, a $0 self-serve plan and hiding the trial plan', async () => {
    expect((await send(root, 'put', '/platform/plans/free', { priceUsd: 5 })).status).toBe(400);
    expect((await send(root, 'put', '/platform/plans/starter', { priceUsd: 0 })).status).toBe(400);
    expect((await send(root, 'put', '/platform/plans/agency', { hidden: true })).status).toBe(400);
    expect((await send(root, 'put', '/platform/plans/nope', { priceUsd: 5 })).status).toBe(404);
  });

  it('a new price applies to new buyers now and to existing subscribers at renewal; it is audited', async () => {
    const ws = await payingWorkspace('starter', 29);
    const r = await send(root, 'put', '/platform/plans/starter', { priceUsd: 39, videos: 25, features: ['25 videos / month'] });
    expect(r.status).toBe(200);
    const row = r.body.plans.find((p: { plan: { id: string } }) => p.plan.id === 'starter');
    expect(row.plan).toMatchObject({ priceUsd: 39, videos: 25, features: ['25 videos / month'] });
    expect(row.changed.sort()).toEqual(['features', 'priceUsd', 'videos']);
    expect(row.onOldPrice).toBeGreaterThanOrEqual(1);
    expect(PLANS.starter.priceUsd).toBe(39); // live in this process
    expect(await prisma.auditLog.count({ where: { action: 'platform.plan_update', targetId: 'starter' } })).toBeGreaterThanOrEqual(1);

    await billing.renew(new Date(), ws);
    expect(await renewalTotal(ws)).toBe(39);
    expect(Number((await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } })).price)).toBe(39);
  });

  it('a grandfathered plan keeps the price existing subscribers pay', async () => {
    const ws = await payingWorkspace('creator', 79);
    expect((await send(root, 'put', '/platform/plans/creator', { priceUsd: 99, grandfather: true })).status).toBe(200);
    await billing.renew(new Date(), ws);
    expect(await renewalTotal(ws)).toBe(79);
  });

  it('a negotiated price wins, shows on Billing and survives renewal; null goes back to the catalog', async () => {
    const ws = await payingWorkspace('agency', 249);
    const owner = await makeUser({ workspace: { id: ws, role: 'owner' } });
    expect((await send(root, 'patch', `/platform/workspaces/${ws}`, { customPrice: 150 })).status).toBe(200);
    const detail = await get(root, `/platform/workspaces/${ws}`);
    expect(detail.body.subscription).toMatchObject({ price: 150, customPrice: 150, catalogPrice: 249 });
    await billing.renew(new Date(), ws);
    expect(await renewalTotal(ws)).toBe(150);
    const b = await get(owner, '/billing');
    expect(b.body.subscription).toMatchObject({ price: 150, customPrice: true });
    expect(b.body.plans).toHaveLength(5);
    expect(await prisma.auditLog.count({ where: { action: 'platform.custom_price', workspaceId: ws } })).toBe(1);
    expect((await send(root, 'patch', `/platform/workspaces/${ws}`, { customPrice: null })).status).toBe(200);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } })).customPrice).toBeNull();
  });

  it('hidden plans are not offered at checkout or on Billing', async () => {
    expect((await send(root, 'put', '/platform/plans/creator', { hidden: true })).status).toBe(200);
    const ws = (await prisma.workspace.create({ data: { name: `Buyer ${uniq()}` } })).id;
    const owner = await makeUser({ workspace: { id: ws, role: 'owner' } });
    const b = await get(owner, '/billing');
    expect(b.body.plans.find((p: { id: string }) => p.id === 'creator').hidden).toBe(true);
    const c = await owner.agent.post(`${API}/billing/checkout`).set('X-CSRF-Token', owner.csrf).send({ mode: 'plan', planId: 'creator' });
    expect(c.status).toBe(409);
  });

  it('trial settings apply to new workspaces; reset restores a plan to its defaults', async () => {
    expect((await send(root, 'put', '/platform/billing-settings', { trialDays: 30, trialPlan: 'starter' })).status).toBe(200);
    const ws = (await prisma.workspace.create({ data: { name: `Trial ${uniq()}` } })).id;
    const owner = await makeUser({ workspace: { id: ws, role: 'owner' } });
    const b = await get(owner, '/billing');
    expect(b.body.subscription.planId).toBe('starter');
    const days = (new Date(b.body.subscription.trialEndsAt).getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);

    const r = await send(root, 'delete', '/platform/plans/starter');
    expect(r.status).toBe(200);
    expect(r.body.plans.find((p: { plan: { id: string } }) => p.plan.id === 'starter')).toMatchObject({ changed: [], plan: { priceUsd: 29, videos: 20 } });
  });
});
