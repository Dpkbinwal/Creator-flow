/**
 * docs/34 Phase 3: credits on top of plans. Units: the credit formula, estimates and plan gating. Integration: the
 * wallet's plan grant, buying a pack through the simulated checkout (once, GST-ready invoice), a paid-tier run that
 * holds its estimate, spends per paid call and releases the rest (the ledger reconciles with ai_usage), 402
 * CREDITS_NEEDED when the wallet is short, and the plan lowering a tier it does not include.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { creditsFor, estimateStyleCredits, PLAN_CREDITS, PLAN_TIERS, resolveStyleRoute } from '@cf/shared';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
jest.setTimeout(300_000);

describe('docs/34 §4: credit maths (units)', () => {
  it('credits = ceil(cost × 100 × 2.5), per call; free is 0', () => {
    expect(creditsFor(0)).toBe(0);
    expect(creditsFor(-1)).toBe(0);
    expect(creditsFor(0.0001)).toBe(1);
    expect(creditsFor(0.07)).toBe(18); // 17.5 → 18
    expect(creditsFor(0.084 * 5)).toBe(105);
    expect(creditsFor(0.04, 2)).toBe(8);
  });
  it('estimates: Standard and code-lane styles cost 0; Ultra costs more than Pro; hero seconds drive the clip part', () => {
    expect(estimateStyleCredits(resolveStyleRoute('claymation', 'standard'), 60).credits).toBe(0);
    expect(estimateStyleCredits(resolveStyleRoute('sketch_whiteboard', 'ultra'), 60).credits).toBe(0);
    const pro = estimateStyleCredits(resolveStyleRoute('claymation', 'pro'), 60);
    const ultra = estimateStyleCredits(resolveStyleRoute('claymation', 'ultra'), 60);
    expect(pro.credits).toBeGreaterThan(0);
    expect(ultra.credits).toBeGreaterThan(pro.credits);
    expect(pro.perScene.map((p) => p.kind)).toEqual(['keyframe', 'hero_clip']);
    expect(pro.credits).toBe(pro.perScene.reduce((s, p) => s + p.credits, 0));
    const more = estimateStyleCredits(resolveStyleRoute('claymation', 'pro', { heroSeconds: 40 }), 60);
    expect(more.credits).toBeGreaterThan(pro.credits);
  });
  it('plan gating: Free and Starter top out at Pro; Ultra needs Creator', () => {
    expect(PLAN_TIERS.free).toEqual(['standard', 'pro']);
    expect(resolveStyleRoute('anime', 'ultra', { allowedTiers: PLAN_TIERS.starter })).toMatchObject({ tier: 'pro', downgraded: true });
    expect(resolveStyleRoute('anime', 'ultra', { allowedTiers: PLAN_TIERS.creator })).toMatchObject({ tier: 'ultra', downgraded: false });
  });
});

let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.81.${ipSeq++}`;
interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Step { id: string; node: string; status: string; errorMessage: string | null }
interface Run { id: string; status: string; gateReason: string | null; steps: Step[] }

async function workspace(key: string, plan?: 'free' | 'starter' | 'creator' | 'agency'): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Credits ${key}` } });
  if (plan) {
    const now = Date.now();
    await prisma.subscription.create({ data: { workspaceId: w.id, planId: plan, status: 'active', periodStart: new Date(now - DAY), periodEnd: new Date(now + 29 * DAY) } });
  }
  const user = await prisma.user.create({ data: { email: `cr-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Cred', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id };
}
const send = (s: Session, method: 'post' | 'put' | 'patch', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const summary = (r?: Run) => `${r?.status}/${r?.gateReason} ${r?.steps.map((x) => `${x.node}:${x.status}${x.errorMessage ? `(${x.errorMessage.slice(0, 200)})` : ''}`).join(' ')}`;

async function waitRun(s: Session, id: string): Promise<Run> {
  const end = Date.now() + 240_000;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (['completed', 'failed', 'waiting'].includes(last!.status)) return last!;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout; last: ${summary(last)}`);
}

/** Pays a pack on the simulated checkout. Returns the redirect and the session token. */
async function buyPack(s: Session, packId: string, card: '4242' | '0002' = '4242') {
  const c = await send(s, 'post', `/credits/packs/${packId}/checkout`);
  expect(c.status).toBe(200);
  expect(c.body.url).toMatch(/sim-checkout/);
  const token = String(c.body.url).split('/').pop()!;
  const page = await request(app.getHttpServer()).get(c.body.url);
  expect(page.text).toContain('Buy ');
  const back = await get(s, `/billing/checkout/return?session=${token}&card=${card}`);
  expect(back.status).toBe(302);
  return { location: back.headers.location as string, token };
}

async function project(s: Session, body: object) {
  const c = await send(s, 'post', '/clients', { name: `Fox ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Credits', targetSeconds: 15, ...body });
  expect(p.status).toBe(201);
  return p.body.id as string;
}
const startRun = (s: Session, projectId: string) =>
  send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Three habits for better sleep', targetSeconds: 15 });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('docs/34 §4: wallet, packs, catalog', () => {
  it('the plan grant is applied once per period; the catalog shows what the plan allows', async () => {
    const s = await workspace('grant', 'starter');
    const w1 = await get(s, '/credits/wallet');
    expect(w1.status).toBe(200);
    expect(w1.body).toMatchObject({ planId: 'starter', planBalance: PLAN_CREDITS.starter, packBalance: 0, held: 0, available: PLAN_CREDITS.starter, tiers: ['standard', 'pro'] });
    await get(s, '/credits/wallet');
    const ledger = await get(s, '/credits/ledger');
    expect(ledger.body.entries.map((e: { kind: string }) => e.kind)).toEqual(['grant']);

    const styles = await get(s, '/styles');
    expect(styles.status).toBe(200);
    expect(styles.body.styles).toHaveLength(12);
    const clay = styles.body.styles.find((x: { id: string }) => x.id === 'claymation');
    expect(clay.tiers.ultra.allowed).toBe(false);
    expect(clay.tiers.pro.estimate60s).toBeGreaterThan(0);
    expect(clay.tiers.standard.estimate60s).toBe(0);

    const est = await get(s, '/credits/estimate?style=claymation&tier=ultra&durationS=30');
    expect(est.status).toBe(200);
    expect(est.body).toMatchObject({ tier: 'pro', requestedTier: 'ultra', downgraded: true, upgradeTo: 'creator', enough: true });
    expect((await get(s, '/credits/estimate?style=nope')).status).toBe(400);
  });

  it('a pack is bought once (simulated checkout), with a credits invoice; a declined card adds nothing', async () => {
    const s = await workspace('pack', 'creator');
    const declined = await buyPack(s, 'pack_1k', '0002');
    expect(declined.location).toMatch(/checkout=declined/);
    expect((await get(s, '/credits/wallet')).body.packBalance).toBe(0);

    const paid = await buyPack(s, 'pack_1k');
    expect(paid.location).toMatch(/checkout=paid&invoice=/);
    const w = (await get(s, '/credits/wallet')).body;
    expect(w).toMatchObject({ planBalance: PLAN_CREDITS.creator, packBalance: 1000, available: PLAN_CREDITS.creator + 1000 });
    // The same return again does nothing (the session is used up).
    const again = await get(s, `/billing/checkout/return?session=${paid.token}&card=4242`);
    expect(again.headers.location).toMatch(/checkout=expired/);
    expect((await get(s, '/credits/wallet')).body.packBalance).toBe(1000);

    const inv = await prisma.invoice.findMany({ where: { workspaceId: s.workspaceId, kind: 'credits' } });
    expect(inv).toHaveLength(1);
    expect(Number(inv[0]!.total)).toBe(10);
    const purchases = await prisma.creditPurchase.findMany({ where: { workspaceId: s.workspaceId } });
    expect(purchases).toMatchObject([{ packId: 'pack_1k', credits: 1000, invoiceId: inv[0]!.id }]);
    expect(purchases[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 360 * DAY);
    expect((await send(s, 'post', '/credits/packs/pack_nope/checkout')).status).toBe(404);
  });
});

describe('docs/34 §4: paid runs', () => {
  it('Free plan: Ultra is lowered to Pro, and a short wallet gets 402 CREDITS_NEEDED; a pack unblocks it', async () => {
    const s = await workspace('short', 'free');
    const pid = await project(s, { defaultStyle: 'claymation', defaultQualityTier: 'ultra' });
    const est = (await get(s, '/credits/estimate?style=claymation&tier=ultra&durationS=15')).body;
    expect(est.tier).toBe('pro');
    expect(est.credits).toBeGreaterThan(PLAN_CREDITS.free);

    const refused = await startRun(s, pid);
    expect(refused.status).toBe(402);
    expect(refused.body.error?.code ?? refused.body.code).toBe('CREDITS_NEEDED');
    const details = refused.body.error?.details ?? refused.body.details;
    expect(details).toMatchObject({ needed: est.credits, available: PLAN_CREDITS.free });
    expect(details.packs).toHaveLength(3);
    expect(await prisma.workflowRun.count({ where: { workspaceId: s.workspaceId } })).toBe(0); // nothing was started
    expect((await get(s, '/credits/wallet')).body.held).toBe(0);

    await buyPack(s, 'pack_1k');
    const ok = await startRun(s, pid);
    expect(ok.status).toBe(201);
    const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: ok.body.runId } });
    expect((run.options as { styleRoute: { tier: string; downgraded: boolean } }).styleRoute).toMatchObject({ tier: 'pro', downgraded: true });
    const events = await prisma.stepEvent.findMany({ where: { runId: run.id }, select: { message: true } });
    expect(events.some((e) => /needs the Creator plan/.test(e.message))).toBe(true);
    await send(s, 'post', `/runs/${run.id}/commands`, { command: 'stop' });
    // Stopping gives back what the run did not spend.
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('cancelled');
    expect(await prisma.creditHold.findUniqueOrThrow({ where: { runId: run.id } })).toMatchObject({ status: 'closed', remaining: 0 });
    expect((await get(s, '/credits/wallet')).body.held).toBe(0);
  });

  it('a Pro run holds its estimate, spends per paid call (= ai_usage), releases the rest; Standard spends nothing', async () => {
    const s = await workspace('run', 'creator');
    const before = (await get(s, '/credits/wallet')).body;
    const pid = await project(s, { defaultStyle: 'claymation', defaultQualityTier: 'pro' });
    const r = await startRun(s, pid);
    expect(r.status).toBe(201);
    const hold = await prisma.creditHold.findUniqueOrThrow({ where: { runId: r.body.runId } });
    expect(hold.credits).toBeGreaterThan(0);
    const run = await waitRun(s, r.body.runId);
    if (run.status !== 'completed') throw new Error(`expected completed, got ${summary(run)}`);

    // The ledger reconciles with ai_usage: every paid style call (fal models) is charged creditsFor(its cost), once.
    const usage = await prisma.aiUsage.findMany({ where: { runId: run.id, providerId: { startsWith: 'fal-' } } });
    expect(usage.length).toBeGreaterThan(0);
    const expected = usage.reduce((t, u) => t + creditsFor(Number(u.cost)), 0);
    const spends = await prisma.creditLedger.findMany({ where: { runId: run.id, kind: 'spend' } });
    expect(spends).toHaveLength(usage.length);
    expect(-spends.reduce((t, e) => t + e.credits, 0)).toBe(expected);
    expect(spends.reduce((t, e) => t + Number(e.costUsd), 0)).toBeCloseTo(usage.reduce((t, u) => t + Number(u.cost), 0), 6);

    const closed = await prisma.creditHold.findUniqueOrThrow({ where: { runId: run.id } });
    expect(closed).toMatchObject({ status: 'closed', remaining: 0 });
    const after = (await get(s, '/credits/wallet')).body;
    expect(after.held).toBe(0);
    expect(after.available).toBe(before.available - expected);
    const kinds = (await prisma.creditLedger.findMany({ where: { runId: run.id }, orderBy: { createdAt: 'asc' } })).map((e) => e.kind);
    expect(kinds[0]).toBe('hold');
    expect(kinds.at(-1)).toBe('release');

    // Standard: the plan's video quota only, no credits.
    const pid2 = await project(s, { defaultStyle: 'claymation', defaultQualityTier: 'standard' });
    const r2 = await startRun(s, pid2);
    expect(r2.status).toBe(201);
    const run2 = await waitRun(s, r2.body.runId);
    expect(run2.status).toBe('completed');
    expect(await prisma.creditHold.count({ where: { runId: run2.id } })).toBe(0);
    expect(await prisma.creditLedger.count({ where: { runId: run2.id } })).toBe(0);
    expect((await get(s, '/credits/wallet')).body.available).toBe(after.available);
  });
});
