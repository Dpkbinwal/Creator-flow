/**
 * Phase 3 — AI gateway, against the real app (Postgres + Redis + BullMQ workers), simulation mode.
 * Covers docs/12 TC-AI-01…07, TC-BUD-01…04, the routes/keys/budgets/usage APIs and their RBAC.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { AiBudget } from '../src/modules/ai-gateway/public';
import { BreakerService } from '../src/modules/ai-gateway/internal/state.services';
import { hashPassword } from '../src/modules/auth/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.33.${ipSeq++}`;

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
interface Step { id: string; node: string; status: string; gateReason: string | null; errorMessage: string | null; costUsd: number; tasks: { sceneNo: number; status: string }[] }
interface Run { id: string; status: string; gateReason: string | null; costActual: number; steps: Step[] }

async function workspace(key: string, role: 'admin' | 'editor' = 'admin', workspaceId?: string): Promise<Session> {
  const wsId = workspaceId ?? (await prisma.workspace.create({ data: { name: `AI ${key}` } })).id;
  const user = await prisma.user.create({ data: { email: `ai-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'AI', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: wsId, userId: user.id };
}

const send = (s: Session, method: 'post' | 'put' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const getRun = async (s: Session, id: string): Promise<Run> => (await s.agent.get(`${API}/runs/${id}`)).body;
const step = (r: Run, node: string) => r.steps.find((x) => x.node === node)!;

async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 30_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = await getRun(s, id);
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`timeout; last: ${last?.status}/${last?.gateReason} ${last?.steps.map((x) => `${x.node}:${x.status}`).join(' ')}`);
}

async function startRun(s: Session, body: object, project: { noFreeTiers?: boolean; budgetCap?: number; videoMode?: 'cheap' | 'premium'; targetSeconds?: number } = {}) {
  const c = await send(s, 'post', '/clients', { name: `Client ${Math.random().toString(36).slice(2, 7)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'AI project', ...(project.videoMode ? { videoMode: project.videoMode } : {}), ...(project.targetSeconds ? { targetSeconds: project.targetSeconds } : {}) });
  if (project.noFreeTiers !== undefined || project.budgetCap !== undefined) {
    await prisma.project.update({ where: { id: p.body.id }, data: { noFreeTiers: project.noFreeTiers, budgetCap: project.budgetCap } });
  }
  const r = await send(s, 'post', `/projects/${p.body.id}/runs`, body);
  expect(r.status).toBe(201);
  return { runId: r.body.runId as string, projectId: p.body.id as string, clientId: c.body.id as string };
}

const usedProviders = async (runId: string, node: string) =>
  (await prisma.aiUsage.findMany({ where: { runId, stepId: (await prisma.workflowStep.findFirstOrThrow({ where: { runId, node } })).id } })).map((u) => u.providerId);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('routing (TC-AI)', () => {
  it('TC-AI-01: Hybrid with the local engine up uses it (Kokoro for voice); GPU engines are skipped on this machine', async () => {
    const s = await workspace('ai01');
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image'] });
    const r = await waitRun(s, runId, (x) => x.status === 'completed');
    expect(await usedProviders(runId, 'voice')).toEqual(['kokoro', 'whisper-cpp']);
    expect(await usedProviders(runId, 'script')).toEqual(['gemini-flash']);
    expect(new Set(await usedProviders(runId, 'image'))).toEqual(new Set(['cloudflare-flux'])); // ComfyUI needs a GPU
    expect(r.costActual).toBe(0); // all local / free tier
    // A standing config fact (no GPU) is not an incident: no "backup provider" noise in the log.
    expect(await prisma.stepEvent.count({ where: { runId, type: 'ai.fallback' } })).toBe(0);
  });

  it('TC-AI-02: Hybrid with the local engine down falls back to the cloud free tier and logs it', async () => {
    const s = await workspace('ai02');
    expect((await send(s, 'put', '/ai/providers/kokoro/simulation', { fault: 'down' })).status).toBe(200);
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'voice'] });
    await waitRun(s, runId, (x) => x.status === 'completed');
    expect(await usedProviders(runId, 'voice')).toEqual(['gemini-tts', 'whisper-cpp']);
    const ev = await prisma.stepEvent.findFirstOrThrow({ where: { runId, type: 'ai.fallback' } });
    expect(ev.message).toMatch(/used backup provider Gemini TTS \(Kokoro-82M skipped \(local engine not responding\)\)/);
  });

  it('CH-10: a local-only route with its engine down waits for a provider and alerts; restarting the engine continues', async () => {
    const s = await workspace('ch10');
    await send(s, 'put', '/ai/routes', { routes: [{ capability: 'speech', mode: 'local', order: ['kokoro', 'gemini-tts'] }] });
    await send(s, 'put', '/ai/providers/kokoro/simulation', { fault: 'down' });
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'voice'] });
    const r = await waitRun(s, runId, (x) => x.gateReason === 'no_provider');
    expect(step(r, 'voice').errorMessage).toMatch(/Kokoro-82M: local engine not responding/);
    expect(step(r, 'voice').errorMessage).toMatch(/Gemini TTS: not allowed in this mode/); // never leaves the machine
    expect(await prisma.aiUsage.count({ where: { runId, providerId: 'gemini-tts' } })).toBe(0);
    expect(await prisma.alert.count({ where: { workspaceId: s.workspaceId, kind: 'ai.no_provider' } })).toBe(1);
    await send(s, 'put', '/ai/providers/kokoro/simulation', { fault: 'none' });
    await send(s, 'post', `/runs/${runId}/steps/voice/commands`, { command: 'retry' });
    await waitRun(s, runId, (x) => x.status === 'completed');
    expect(await usedProviders(runId, 'voice')).toEqual(['kokoro', 'whisper-cpp']);
  });

  it('TC-AI-03 / CH-07: free providers failing and paid not allowed → breakers open → waits for a provider; no paid call; alert', async () => {
    const s = await workspace('ai03');
    expect((await send(s, 'put', '/ai/routes', { routes: [{ capability: 'text', mode: 'cloud_free', order: ['gemini-flash', 'groq-llama', 'claude-haiku-5-5'] }] })).status).toBe(200);
    await send(s, 'put', '/ai/providers/gemini-flash/simulation', { fault: 'down' });
    await send(s, 'put', '/ai/providers/groq-llama/simulation', { fault: 'rate_limited' });
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] });
    const r = await waitRun(s, runId, (x) => x.status === 'waiting' && x.gateReason === 'no_provider');
    expect(step(r, 'script').status).toBe('waiting_gate');
    expect(step(r, 'script').errorMessage).toMatch(/Claude Haiku 5.5: not allowed in this mode/);
    expect(step(r, 'script').errorMessage).toMatch(/circuit open/);
    expect(await prisma.aiUsage.count({ where: { runId, providerId: 'claude-haiku-5-5' } })).toBe(0); // never paid
    expect(await prisma.stepEvent.count({ where: { runId, type: 'step.retrying' } })).toBeGreaterThan(0); // backoff first
    expect(await prisma.alert.count({ where: { workspaceId: s.workspaceId, kind: 'ai.no_provider' } })).toBeGreaterThan(0);
    expect(await prisma.alert.count({ where: { workspaceId: s.workspaceId, kind: 'ai.circuit_open' } })).toBeGreaterThan(0);

    // Fix it (clear the faults) and continue: the step runs and the run completes.
    await send(s, 'put', '/ai/providers/gemini-flash/simulation', { fault: 'none' });
    await send(s, 'put', '/ai/providers/groq-llama/simulation', { fault: 'none' });
    expect((await send(s, 'post', `/runs/${runId}/steps/script/commands`, { command: 'retry' })).status).toBe(201);
    await waitRun(s, runId, (x) => x.status === 'completed');
    expect(await usedProviders(runId, 'script')).toEqual(['gemini-flash']);
  });

  it('a provider rejecting its key → the step waits for a provider (no retries burned), then continues once fixed', async () => {
    const s = await workspace('authgate');
    await send(s, 'put', '/ai/routes', { routes: [{ capability: 'text', mode: 'cloud_free', order: ['gemini-flash'] }] });
    await send(s, 'put', '/ai/providers/gemini-flash/simulation', { fault: 'auth' });
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] });
    const r = await waitRun(s, runId, (x) => x.gateReason === 'no_provider');
    expect(step(r, 'script').errorMessage).toMatch(/rejected its key/);
    expect(await prisma.stepEvent.count({ where: { runId, type: 'step.retrying' } })).toBe(0); // AuthError is not retried
    await send(s, 'put', '/ai/providers/gemini-flash/simulation', { fault: 'none' });
    expect((await send(s, 'post', `/runs/${runId}/steps/script/commands`, { command: 'retry' })).status).toBe(201);
    await waitRun(s, runId, (x) => x.status === 'completed');
  });

  it('CH-07: a rate-limited provider falls back to the next one within the same attempt', async () => {
    const s = await workspace('ch07');
    await send(s, 'put', '/ai/providers/gemini-flash/simulation', { fault: 'rate_limited' });
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] });
    await waitRun(s, runId, (x) => x.status === 'completed');
    expect(await usedProviders(runId, 'script')).toEqual(['groq-llama']);
    const ev = await prisma.stepEvent.findFirstOrThrow({ where: { runId, type: 'ai.fallback' } });
    expect(ev.message).toMatch(/Gemini Flash failed \(429 Too Many Requests\)/);
  });

  it('TC-AI-04: circuit breaker opens after N failures, skips, allows one half-open probe after cooldown, closes on success', async () => {
    const b = app.get(BreakerService);
    const ws = (await prisma.workspace.create({ data: { name: 'breaker' } })).id;
    for (let i = 0; i < 2; i++) expect(await b.failure(ws, 'groq-llama')).toBe(false);
    expect(await b.failure(ws, 'groq-llama')).toBe(true); // threshold 3 in tests
    expect(await b.state(ws, 'groq-llama')).toBe('open');
    expect(await b.allow(ws, 'groq-llama')).toBe(false);
    await new Promise((r) => setTimeout(r, 450)); // cooldown 400 ms in tests
    expect(await b.state(ws, 'groq-llama')).toBe('half_open');
    const probes = await Promise.all([b.allow(ws, 'groq-llama'), b.allow(ws, 'groq-llama'), b.allow(ws, 'groq-llama')]);
    expect(probes.filter(Boolean)).toHaveLength(1); // exactly one probe
    expect(await b.failure(ws, 'groq-llama')).toBe(true); // failed probe re-opens at once
    expect(await b.state(ws, 'groq-llama')).toBe('open');
    await new Promise((r) => setTimeout(r, 450));
    expect(await b.allow(ws, 'groq-llama')).toBe(true);
    await b.success(ws, 'groq-llama');
    expect(await b.state(ws, 'groq-llama')).toBe('closed');
  });

  it('TC-AI-05: a provider whose daily quota is used up is skipped until reset', async () => {
    const s = await workspace('ai05');
    const day = new Date(new Date().toISOString().slice(0, 10));
    await prisma.providerQuota.create({ data: { workspaceId: s.workspaceId, providerId: 'gemini-flash', day, used: 1500 } });
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] });
    await waitRun(s, runId, (x) => x.status === 'completed');
    expect(await usedProviders(runId, 'script')).toEqual(['groq-llama']);
    const groq = await prisma.providerQuota.findUniqueOrThrow({ where: { workspaceId_providerId_day: { workspaceId: s.workspaceId, providerId: 'groq-llama', day } } });
    expect(groq.used).toBe(1); // counted
    const view = (await s.agent.get(`${API}/ai/providers`)).body.items.find((p: { id: string }) => p.id === 'gemini-flash');
    expect(view.quota).toMatchObject({ used: 1500, limit: 1500 });
    expect(view.health.reason).toMatch(/quota/);
  });

  it('TC-AI-06: a "no free tiers" project never uses a free-tier provider', async () => {
    const s = await workspace('ai06');
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image'] }, { noFreeTiers: true });
    const r = await waitRun(s, runId, (x) => ['completed', 'waiting'].includes(x.status));
    expect(await usedProviders(runId, 'script')).toEqual(['claude-haiku-5-5']); // paid, allowed in Hybrid text
    expect(await usedProviders(runId, 'voice')).toEqual(['kokoro', 'whisper-cpp']); // local is private, still fine
    // Hybrid images allow only local + free; local needs a GPU, free is off → waits for a provider.
    expect(r.gateReason).toBe('no_provider');
    expect(step(r, 'image').errorMessage).toMatch(/free tiers are off for this project/);
    const free = await prisma.aiUsage.count({ where: { runId, providerId: { in: ['gemini-flash', 'groq-llama', 'cloudflare-flux', 'gemini-tts', 'groq-whisper'] } } });
    expect(free).toBe(0);
  });
});

describe('keys (TC-AI-07) and RBAC', () => {
  it('stores a key write-only: masked in responses, encrypted at rest, testable, removable', async () => {
    const s = await workspace('keys');
    const secret = 'sk-ant-api03-REALLOOKINGKEY-1234567890abcd';
    const put = await send(s, 'put', '/ai/providers/claude-haiku-5-5/key', { key: secret });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ masked: 'sk-a…abcd' });
    const list = await s.agent.get(`${API}/ai/providers`);
    expect(JSON.stringify(list.body)).not.toContain('REALLOOKINGKEY');
    expect(list.body.items.find((p: { id: string }) => p.id === 'claude-haiku-5-5').key).toMatchObject({ configured: true, masked: 'sk-a…abcd', simulated: false });
    const row = await prisma.providerKey.findUniqueOrThrow({ where: { workspaceId_providerId: { workspaceId: s.workspaceId, providerId: 'claude-haiku-5-5' } } });
    expect(row.secretEnc).not.toContain('REALLOOKINGKEY');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: s.workspaceId, action: 'ai.key.set' } });
    expect(JSON.stringify(audit)).not.toContain('REALLOOKINGKEY');

    const ok = await send(s, 'post', '/ai/providers/claude-haiku-5-5/test');
    expect(ok.body).toMatchObject({ ok: true, simulated: true });
    expect(JSON.stringify(ok.body)).not.toContain('REALLOOKINGKEY');

    await send(s, 'put', '/ai/providers/groq-llama/key', { key: 'gsk_invalid_key_0000' });
    const bad = await send(s, 'post', '/ai/providers/groq-llama/test');
    expect(bad.body).toMatchObject({ ok: false, errorClass: 'AuthError' });

    expect((await send(s, 'delete', '/ai/providers/claude-haiku-5-5/key')).status).toBe(204);
    const after = (await s.agent.get(`${API}/ai/providers`)).body.items.find((p: { id: string }) => p.id === 'claude-haiku-5-5');
    expect(after.key).toMatchObject({ masked: 'sim-…auto', simulated: true }); // back to the automatic dummy key
  });

  it('local engines have no key; unknown providers 404', async () => {
    const s = await workspace('keys2');
    expect((await send(s, 'put', '/ai/providers/kokoro/key', { key: 'whatever-123' })).status).toBe(400);
    expect((await send(s, 'put', '/ai/providers/nope/key', { key: 'whatever-123' })).status).toBe(404);
  });

  it('editors can read providers and routes but cannot change keys, routes, budgets or see spend', async () => {
    const admin = await workspace('rbac');
    const ed = await workspace('rbac-ed', 'editor', admin.workspaceId);
    expect((await ed.agent.get(`${API}/ai/providers`)).status).toBe(200);
    expect((await ed.agent.get(`${API}/ai/routes`)).status).toBe(200);
    expect((await send(ed, 'put', '/ai/providers/groq-llama/key', { key: 'gsk_abcdefgh123' })).status).toBe(403);
    expect((await send(ed, 'put', '/ai/routes', { preset: 'all_cloud' })).status).toBe(403);
    expect((await send(ed, 'put', '/ai/providers/groq-llama/simulation', { fault: 'down' })).status).toBe(403);
    expect((await ed.agent.get(`${API}/budgets`)).status).toBe(403);
    expect((await ed.agent.get(`${API}/usage`)).status).toBe(403);
    expect((await send(ed, 'put', '/budgets', { runCap: 1 })).status).toBe(403);
  });

  it('workspaces are isolated: a fault or key in one never affects another', async () => {
    const a = await workspace('iso-a');
    const b = await workspace('iso-b');
    await send(a, 'put', '/ai/providers/gemini-flash/simulation', { fault: 'down' });
    const bView = (await b.agent.get(`${API}/ai/providers`)).body.items.find((p: { id: string }) => p.id === 'gemini-flash');
    expect(bView.simFault).toBe('none');
    expect(bView.health.status).toBe('up');
  });
});

describe('routes API', () => {
  it('presets: All Local is refused without a GPU; custom routes are validated, marked customized, and reset by a preset', async () => {
    const s = await workspace('routes');
    const local = await send(s, 'put', '/ai/routes', { preset: 'all_local' });
    expect(local.status).toBe(409);
    expect(local.body.error.code).toBe('PRESET_UNAVAILABLE');

    const wrong = await send(s, 'put', '/ai/routes', { routes: [{ capability: 'speech', mode: 'cloud_paid', order: ['groq-llama'] }] });
    expect(wrong.status).toBe(400);

    const ok = await send(s, 'put', '/ai/routes', { routes: [{ capability: 'speech', mode: 'cloud_paid', order: ['elevenlabs', 'kokoro'] }] });
    expect(ok.status).toBe(200);
    const speech = ok.body.routes.find((r: { capability: string }) => r.capability === 'speech');
    expect(speech).toMatchObject({ mode: 'cloud_paid', order: ['elevenlabs', 'kokoro'], customized: true });
    expect(ok.body).toMatchObject({ preset: 'hybrid', simulation: true, machine: { gpu: false } });

    const cloud = await send(s, 'put', '/ai/routes', { preset: 'all_cloud' });
    expect(cloud.body.preset).toBe('all_cloud');
    expect(cloud.body.routes.every((r: { customized: boolean }) => !r.customized)).toBe(true);
    expect(cloud.body.routes.find((r: { capability: string }) => r.capability === 'text').order).toEqual(['gemini-flash', 'claude-haiku-5-5']);
  });

  it('the run estimate follows the routes and the length (Hybrid full run ≈ $3.00: a 60 s video is 60 s of Wan at $0.05/s; docs/35 G22)', async () => {
    const s = await workspace('estimate');
    const e = (await s.agent.get(`${API}/runs/estimate?templateKey=full&videoMode=premium`)).body;
    expect(e.costUsd).toBe(3);
    expect(e.lines.find((l: { node: string }) => l.node === 'video')).toMatchObject({ providerId: 'replicate-wan', costUsd: 3 });
    expect(e.simulated).toBe(true);
  });
});

describe('budgets (TC-BUD)', () => {
  it('TC-BUD-01 / CH-08: a paid call that would pass the run cap does not start; the step waits; spend ≤ cap; raising the cap continues', async () => {
    const s = await workspace('bud01');
    expect((await send(s, 'put', '/budgets', { runCap: 0.6 })).status).toBe(200); // 15 s → 3 scenes of ~5 s → ~$0.25 each
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'story', 'image', 'video'] }, { videoMode: 'premium', targetSeconds: 15 });
    let r = await waitRun(s, runId, (x) => x.status === 'waiting' && x.gateReason === 'budget_reached');
    // Let in-flight scenes settle before checking money.
    r = await waitRun(s, runId, (x) => !step(x, 'video').tasks.some((t) => t.status === 'running'));
    expect(step(r, 'video').errorMessage).toMatch(/per-run budget \(\$0\.60\) would be exceeded/);
    expect(r.costActual).toBeLessThanOrEqual(0.6);
    // At most two $0.25 scenes fit; under load one may time out and give its hold back. Either way every dollar
    // spent is a charged scene, and nothing is left held.
    // Let any scene still settling finish (usage row and run cost are written in one transaction), then compare.
    const paid = async () => (await prisma.aiUsage.findMany({ where: { runId, providerId: 'replicate-wan' } })).map((u) => Number(u.cost));
    let charges: number[] = [];
    let cost = -1;
    for (let i = 0; i < 50 && Math.abs(cost - charges.reduce((a, b) => a + b, 0)) > 1e-6; i++) {
      if (i) await new Promise((x) => setTimeout(x, 100));
      charges = await paid();
      cost = Number((await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } })).costActual);
    }
    expect(charges.length).toBeGreaterThanOrEqual(1);
    expect(charges.length).toBeLessThanOrEqual(2);
    expect(cost).toBeCloseTo(charges.reduce((a, b) => a + b, 0), 6);
    expect(cost).toBeLessThanOrEqual(0.6);
    const runBudget = await prisma.budget.findFirstOrThrow({ where: { scope: 'run', scopeId: runId } });
    expect(Number(runBudget.spent)).toBeLessThanOrEqual(0.6);
    expect(Number(runBudget.held)).toBe(0);

    expect((await send(s, 'put', '/budgets', { runCap: 6 })).status).toBe(200);
    expect((await send(s, 'post', `/runs/${runId}/steps/video/commands`, { command: 'retry' })).status).toBe(201);
    r = await waitRun(s, runId, (x) => x.status === 'completed', 120_000);
    const all = await paid();
    expect(all).toHaveLength(3); // each scene charged exactly once
    expect(r.costActual).toBeCloseTo(all.reduce((a, b) => a + b, 0), 6);
  }, 180_000);

  it('TC-BUD-02: parallel reservations near the cap never overshoot (row lock)', async () => {
    const s = await workspace('bud02');
    await send(s, 'put', '/budgets', { runCap: 1 });
    const { runId, projectId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] });
    await waitRun(s, runId, (x) => x.status === 'completed');
    const stepId = (await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'script' } })).id;
    const budget = app.get(AiBudget);
    const results = await Promise.all(Array.from({ length: 20 }, () => budget.reserve({ workspaceId: s.workspaceId, projectId, runId, stepId, providerId: 'claude-haiku-5-5' }, 0.1)));
    expect(results.filter((x) => x.ok)).toHaveLength(10);
    const row = await prisma.budget.findFirstOrThrow({ where: { scope: 'run', scopeId: runId } });
    expect(Number(row.held)).toBeCloseTo(1, 6);
    for (const x of results) if (x.ok) await budget.release(x.holdId);
    expect(Number((await prisma.budget.findUniqueOrThrow({ where: { id: row.id } })).held)).toBe(0);
  });

  it('TC-BUD-03: a stale hold (its call died) is released by the reconciler', async () => {
    const s = await workspace('bud03');
    const { runId, projectId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] });
    await waitRun(s, runId, (x) => x.status === 'completed');
    const stepId = (await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'script' } })).id;
    const r = await app.get(AiBudget).reserve({ workspaceId: s.workspaceId, projectId, runId, stepId, providerId: 'claude-haiku-5-5' }, 0.3);
    if (!r.ok) throw new Error('reserve failed');
    await prisma.budgetHold.update({ where: { id: r.holdId }, data: { createdAt: new Date(Date.now() - 2 * 3600_000) } });
    const end = Date.now() + 10_000;
    while ((await prisma.budgetHold.findUniqueOrThrow({ where: { id: r.holdId } })).status === 'held' && Date.now() < end) await new Promise((x) => setTimeout(x, 100));
    expect((await prisma.budgetHold.findUniqueOrThrow({ where: { id: r.holdId } })).status).toBe('released');
    const ws = await prisma.budget.findFirstOrThrow({ where: { scope: 'workspace', scopeId: s.workspaceId } });
    expect(Number(ws.held)).toBe(0);
  });

  it('TC-BUD-04: 80 % and 100 % thresholds alert exactly once each; raising the cap re-arms them', async () => {
    const s = await workspace('bud04');
    await send(s, 'put', '/budgets', { workspaceMonthlyCap: 1, runCap: 5 });
    const { runId, projectId } = await startRun(s, { templateKey: 'custom', nodes: ['script'] });
    await waitRun(s, runId, (x) => x.status === 'completed');
    const stepId = (await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'script' } })).id;
    const budget = app.get(AiBudget);
    const spend = async (usd: number) => {
      const h = await budget.reserve({ workspaceId: s.workspaceId, projectId, runId, stepId, providerId: 'claude-haiku-5-5' }, usd);
      if (!h.ok) throw new Error('blocked');
      await prisma.$transaction((tx) => budget.settle(tx, () => {}, h.holdId, usd, true));
    };
    await spend(0.85); // 85 % → 80 % alert
    await spend(0.05); // 90 % → nothing new
    await spend(0.1); // 100 % → 100 % alert
    const count = (kind: string) => prisma.alert.count({ where: { workspaceId: s.workspaceId, kind } });
    expect(await count('budget.80')).toBe(1);
    expect(await count('budget.100')).toBe(1);
    const view = (await s.agent.get(`${API}/budgets`)).body;
    expect(view.workspace).toMatchObject({ cap: 1, spent: 1, held: 0 });
    expect(view.alerts.map((a: { kind: string }) => a.kind)).toEqual(expect.arrayContaining(['budget.80', 'budget.100']));
    // Full: the next paid reservation is refused.
    expect((await budget.reserve({ workspaceId: s.workspaceId, projectId, runId, stepId, providerId: 'claude-haiku-5-5' }, 0.01)).ok).toBe(false);
    // Raising the cap re-arms the alerts.
    await send(s, 'put', '/budgets', { workspaceMonthlyCap: 10 });
    const row = await prisma.budget.findFirstOrThrow({ where: { scope: 'workspace', scopeId: s.workspaceId } });
    expect(row.alert80At).toBeNull();
    expect(row.alert100At).toBeNull();
  });

  it('usage report adds up to the ai_usage ledger, by provider and by capability', async () => {
    const s = await workspace('usage');
    const { runId } = await startRun(s, { templateKey: 'custom', nodes: ['script', 'story', 'image', 'video'] }, { videoMode: 'premium', targetSeconds: 15 });
    await waitRun(s, runId, (x) => x.status === 'completed', 120_000);
    const byProvider = (await s.agent.get(`${API}/usage?groupBy=provider`)).body;
    const ledger = await prisma.aiUsage.aggregate({ where: { workspaceId: s.workspaceId }, _sum: { cost: true }, _count: true });
    const wan = await prisma.aiUsage.aggregate({ where: { workspaceId: s.workspaceId, providerId: 'replicate-wan' }, _sum: { cost: true } });
    expect(byProvider.total.cost).toBeCloseTo(Number(ledger._sum.cost), 6);
    expect(byProvider.total.calls).toBe(ledger._count);
    expect(byProvider.rows[0]).toMatchObject({ key: 'replicate-wan', label: 'Replicate · Wan 2.x', calls: 3 });
    const byCap = (await s.agent.get(`${API}/usage?groupBy=capability`)).body;
    expect(byCap.rows.find((r: { key: string }) => r.key === 'video').cost).toBeCloseTo(Number(wan._sum.cost), 6);
    const budgets = (await s.agent.get(`${API}/budgets`)).body;
    expect(budgets.workspace.spent).toBeCloseTo(Number(ledger._sum.cost), 6); // budget spend == ledger
  }, 180_000);
});
