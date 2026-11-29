/**
 * Plans & pricing, Phase 3: invoice actions by CreatorFlow staff (mark paid by bank transfer, void, refund / account
 * credit through credit notes with their GST share), account credit used up by the next charges, staff notes and tags,
 * resending an invoice, and the revenue and profit reports. Tenants can reach none of it.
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
const nextIp = () => `10.${ipBase}.93.${ipSeq++}`;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
jest.setTimeout(120_000);

interface S { agent: TestAgent; csrf: string; ws: string; userId: string; email: string }
async function login(opts: { platformRole?: 'superadmin' | 'support'; ws?: string } = {}): Promise<S> {
  const email = `p3-${uniq()}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `Ola ${email.slice(3, 8)}`, passwordHash: await hashPassword(PW), platformRole: opts.platformRole ?? 'none', emailVerifiedAt: new Date() } });
  const ws = opts.ws ?? (await prisma.workspace.create({ data: { name: `Phase3 ${uniq()}` } })).id;
  if (!opts.platformRole) await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, ws, userId: u.id, email };
}
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);
const send = (s: S, method: 'post' | 'put' | 'patch' | 'delete', url: string, body: object = {}) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
async function buy(s: S, body: object) {
  const c = await send(s, 'post', '/billing/checkout', { mode: 'plan', ...body });
  expect(c.status).toBe(200);
  if (!String(c.body.url).includes('sim-checkout')) return;
  const token = c.body.url.split('/').pop();
  expect((await get(s, `/billing/checkout/return?session=${token}&card=4242`)).headers.location).toMatch(/checkout=paid/);
}
const sub = (ws: string) => prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } });
const lastInvoice = (ws: string) => prisma.invoice.findFirstOrThrow({ where: { workspaceId: ws }, orderBy: { issuedAt: 'desc' } });
const renewNow = async (ws: string) => { const s0 = await sub(ws); await billing.renew(new Date(s0.periodEnd.getTime() + 1000), ws); };
/** A workspace on Starter whose card then declines: the renewal leaves it past due with a failed invoice. */
async function pastDue() {
  const s = await login();
  await buy(s, { planId: 'starter' });
  await prisma.subscription.update({ where: { workspaceId: s.ws }, data: { pmLast4: '0002' } });
  await renewNow(s.ws);
  expect((await sub(s.ws)).status).toBe('past_due');
  return { s, inv: await lastInvoice(s.ws) };
}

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
  await prisma?.billingSettings.deleteMany();
  await catalog?.reload();
  await app?.close();
  await prisma?.$disconnect();
});

describe('invoice actions', () => {
  it('a bank transfer marked paid clears a past-due workspace; tenants cannot do it', async () => {
    const { s, inv } = await pastDue();
    expect(inv.status).toBe('failed');
    expect((await send(s, 'post', `/platform/invoices/${inv.id}/mark-paid`, { reference: 'NEFT 1' })).status).toBe(403);
    expect((await send(root, 'post', `/platform/invoices/${inv.id}/mark-paid`, { reference: 'x' })).status).toBe(400);
    expect((await send(root, 'post', `/platform/invoices/${inv.id}/mark-paid`, { reference: 'NEFT UTR 99887766' })).status).toBe(200);
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).toMatchObject({ status: 'paid', staffNote: 'NEFT UTR 99887766', pmBrand: 'Bank transfer' });
    expect((await sub(s.ws)).status).toBe('active');
    expect((await prisma.alert.findUnique({ where: { dedupeKey: `billing:payment:${s.ws}` } }))?.resolvedAt).not.toBeNull();
    expect((await send(root, 'post', `/platform/invoices/${inv.id}/void`, { reason: 'too late' })).status).toBe(409); // already paid
    expect(await prisma.auditLog.count({ where: { action: 'platform.invoice_mark_paid', targetId: inv.id } })).toBe(1);
  });

  it('voiding an unpaid invoice ends the past-due state', async () => {
    const { s, inv } = await pastDue();
    expect((await send(root, 'post', `/platform/invoices/${inv.id}/void`, { reason: 'Agreed with the customer' })).status).toBe(200);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('void');
    expect((await sub(s.ws)).status).toBe('active');
  });

  it('refunds: credit notes carry their GST share, never exceed what was paid, and a full refund marks the invoice refunded', async () => {
    const s = await login();
    await send(s, 'put', '/billing/profile', { legalName: 'Pune Media', country: 'IN', state: '27' });
    await buy(s, { planId: 'starter' }); // ₹1,999 + 18% IGST = ₹2,358.82
    const inv = await lastInvoice(s.ws);
    const part = await send(root, 'post', `/platform/invoices/${inv.id}/credit-note`, { kind: 'refund', amount: 1000, reason: 'Service outage on 3 days' });
    expect(part.status).toBe(201);
    expect(part.body).toMatchObject({ kind: 'refund', currency: 'INR', total: 1000, taxTotal: 152.54, subtotal: 847.46, number: expect.stringMatching(/^CN-\d{4}-\d{5}$/) });
    expect(part.body.taxLines).toEqual([{ label: 'IGST 18%', ratePct: 18, amount: 152.54 }]);
    expect((await send(root, 'post', `/platform/invoices/${inv.id}/credit-note`, { kind: 'refund', amount: 1400, reason: 'Too much' })).status).toBe(400);
    expect((await send(root, 'post', `/platform/invoices/${inv.id}/credit-note`, { kind: 'refund', amount: 1358.82, reason: 'Rest of it' })).status).toBe(201);
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).toMatchObject({ status: 'refunded' });
    const view = await get(s, `/billing/invoices/${inv.id}`);
    expect(view.body).toMatchObject({ status: 'refunded', refundedTotal: 2358.82 });
    expect(view.body.creditNotes).toHaveLength(2);
  });

  it('account credit from a credit note pays the next renewal first; goodwill credit cannot go below zero', async () => {
    const s = await login();
    await buy(s, { planId: 'starter' }); // $29
    const inv = await lastInvoice(s.ws);
    expect((await send(root, 'post', `/platform/invoices/${inv.id}/credit-note`, { kind: 'credit', amount: 10, reason: 'Late render' })).status).toBe(201);
    expect((await send(root, 'post', `/platform/workspaces/${s.ws}/credit`, { amount: 2.5, reason: 'Goodwill' })).status).toBe(200);
    expect((await send(root, 'post', `/platform/workspaces/${s.ws}/credit`, { amount: -50, reason: 'Oops' })).status).toBe(400);
    expect(Number((await sub(s.ws)).creditBalance)).toBe(12.5);
    const b = await get(s, '/billing');
    expect(b.body.subscription.creditBalance).toBe(12.5);
    expect(b.body.nextInvoice).toMatchObject({ totalUsd: 16.5, creditApplied: 12.5 });
    await renewNow(s.ws);
    const r = await lastInvoice(s.ws);
    expect(Number(r.total)).toBe(16.5);
    expect(Number(r.creditApplied)).toBe(12.5);
    expect(Number((await sub(s.ws)).creditBalance)).toBe(0);
  });
});

describe('refunds through the payment provider', () => {
  it('a card payment is refunded through the provider; a refusal is reversed; bank payments are refunded by hand only', async () => {
    const s = await login();
    await buy(s, { planId: 'starter' }); // $29, simulated card
    const inv = await lastInvoice(s.ws);
    const detail = await get(root, `/platform/workspaces/${s.ws}`);
    expect(detail.body.invoices.find((i: { id: string }) => i.id === inv.id).providerRefundable).toBe(true);
    const ok = await send(root, 'post', `/platform/invoices/${inv.id}/credit-note`, { kind: 'refund', amount: 5, reason: 'Partial' });
    expect(ok.body).toMatchObject({ refundMethod: 'provider', refundStatus: 'processed', providerRefundId: expect.stringMatching(/^sim_rfnd_/) });
    const bad = await send(root, 'post', `/platform/invoices/${inv.id}/credit-note`, { kind: 'refund', amount: 1.13, reason: 'Declined test' });
    expect(bad.status).toBe(409);
    expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).refundedTotal)).toBe(5);
    expect(await prisma.creditNote.count({ where: { invoiceId: inv.id, refundStatus: 'failed' } })).toBe(1);
    const manual = await send(root, 'post', `/platform/invoices/${inv.id}/credit-note`, { kind: 'refund', amount: 2, reason: 'Sent by NEFT', method: 'manual' });
    expect(manual.body).toMatchObject({ refundMethod: 'manual', refundStatus: 'processed', providerRefundId: null });

    const { s: b, inv: bankInv } = await pastDue();
    await send(root, 'post', `/platform/invoices/${bankInv.id}/mark-paid`, { reference: 'NEFT 42' });
    expect((await send(root, 'post', `/platform/invoices/${bankInv.id}/credit-note`, { kind: 'refund', amount: 5, reason: 'x y z', method: 'provider' })).status).toBe(409);
    expect((await send(root, 'post', `/platform/invoices/${bankInv.id}/credit-note`, { kind: 'refund', amount: 5, reason: 'By bank' })).body).toMatchObject({ refundMethod: 'manual' });
    void b;
  });
});

describe('staff notes, tags and resending invoices', () => {
  it('notes: support writes and pins; only the author or a super admin deletes; tags filter the workspace list', async () => {
    const s = await login();
    const support = await login({ platformRole: 'support' });
    const n = await send(support, 'post', `/platform/workspaces/${s.ws}/notes`, { body: 'Pilot customer: call before changing anything.' });
    expect(n.status).toBe(201);
    expect((await send(support, 'patch', `/platform/workspaces/${s.ws}/notes/${n.body.id}`, { pinned: true })).status).toBe(200);
    const other = await login({ platformRole: 'support' });
    expect((await send(other, 'delete', `/platform/workspaces/${s.ws}/notes/${n.body.id}`)).status).toBe(403);
    const detail = await get(root, `/platform/workspaces/${s.ws}`);
    expect(detail.body.notes[0]).toMatchObject({ pinned: true, body: 'Pilot customer: call before changing anything.' });
    expect((await send(support, 'put', `/platform/workspaces/${s.ws}/tags`, { tags: ['pilot'] })).status).toBe(403); // tags: super admin
    const tag = `vip-${Math.random().toString(36).slice(2, 6)}`;
    expect((await send(root, 'put', `/platform/workspaces/${s.ws}/tags`, { tags: [tag, 'Pilot', 'pilot'] })).body.tags).toEqual([tag, 'pilot']);
    expect((await send(root, 'put', `/platform/workspaces/${s.ws}/tags`, { tags: ['no!'] })).status).toBe(400);
    const list = await get(root, `/platform/workspaces?tag=${tag}`);
    expect(list.body.items.map((w: { id: string }) => w.id)).toEqual([s.ws]);
    expect((await send(root, 'delete', `/platform/workspaces/${s.ws}/notes/${n.body.id}`)).status).toBe(200);
    expect((await get(s, `/platform/workspaces/${s.ws}`)).status).toBe(403);
  });

  it('an invoice is resent to the billing e-mail, else to the owners', async () => {
    const s = await login();
    await buy(s, { planId: 'starter' });
    const inv = await lastInvoice(s.ws);
    const r1 = await send(root, 'post', `/platform/invoices/${inv.id}/resend`);
    expect(r1.body.sentTo).toEqual([s.email]);
    await send(s, 'put', '/billing/profile', { legalName: 'Acme LLC', country: 'US', email: 'ap@acme.test' });
    const r2 = await send(root, 'post', `/platform/invoices/${inv.id}/resend`);
    expect(r2.body.sentTo).toEqual(['ap@acme.test']);
    const msg = await prisma.outboundMessage.findFirst({ where: { workspaceId: s.ws, kind: 'billing.invoice_resend' }, orderBy: { createdAt: 'desc' } });
    expect(msg?.subject).toContain(inv.number);
  });
});

describe('revenue and profit', () => {
  it('revenue by month per currency, net of credit notes; profit converts INR with the reporting rate', async () => {
    const usd = await login();
    await buy(usd, { planId: 'creator' }); // $79
    const inr = await login();
    await send(inr, 'put', '/billing/profile', { legalName: 'Delhi Shorts', country: 'IN', state: '07' });
    await buy(inr, { planId: 'starter' }); // ₹2,358.82
    const month = new Date().toISOString().slice(0, 7);

    const tenant = await get(usd, '/platform/revenue');
    expect(tenant.status).toBe(403);
    const r = await get(root, '/platform/revenue?months=3');
    expect(r.status).toBe(200);
    expect(r.body.months).toHaveLength(3);
    const now = r.body.months.at(-1);
    expect(now.month).toBe(month);
    expect(now.usd.invoiced).toBeGreaterThanOrEqual(79);
    expect(now.inr.invoiced).toBeGreaterThanOrEqual(2358.82);
    expect(now.newPaying).toBeGreaterThanOrEqual(2);

    const before = await get(root, '/platform/profit?days=30');
    const inrRow = before.body.rows.find((x: { workspaceId: string }) => x.workspaceId === inr.ws);
    expect(inrRow).toMatchObject({ currency: 'INR', revenue: 2358.82, revenueUsd: null, profitUsd: null });
    expect(before.body.rows.find((x: { workspaceId: string }) => x.workspaceId === usd.ws)).toMatchObject({ currency: 'USD', revenue: 79, revenueUsd: 79 });

    expect((await send(root, 'put', '/platform/billing-settings', { reportingInrPerUsd: 84 })).status).toBe(200);
    const after = await get(root, '/platform/profit?days=30');
    expect(after.body.fx).toBe(84);
    expect(after.body.rows.find((x: { workspaceId: string }) => x.workspaceId === inr.ws)).toMatchObject({ revenueUsd: 28.08, profitUsd: 28.08 });
  });
});
