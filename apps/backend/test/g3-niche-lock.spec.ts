/**
 * G3 (docs/22), FR-NIC-02: a client can lock its niche. Runs for that client skip the Niche step (no gate, no AI call)
 * and research writes for the locked niche; unlocking brings Niche Discovery back. The lock is a versioned client
 * field (If-Match), validated, audited and scoped to the workspace.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';

jest.setTimeout(180_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

describe('FR-NIC-02: niche lock', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let agent: request.Agent; let csrf = '';
  let clientId = ''; let projectId = ''; let ws = '';

  async function tenant(tag: string, ip: string) {
    const w = (await prisma.workspace.create({ data: { name: `Lock ${tag}` } })).id;
    const u = await prisma.user.create({ data: { email: `lock-${tag}-${Date.now()}@test.local`, name: tag, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: w, userId: u.id, role: 'owner' } });
    const ag = request.agent(app.getHttpServer());
    const token = (await ag.post(`${API}/auth/login`).set('X-Forwarded-For', ip).send({ email: u.email, password: PW })).body.csrfToken as string;
    return { w, ag, token };
  }
  const patch = (body: object, version: number) => agent.patch(`${API}/clients/${clientId}`).set('X-CSRF-Token', csrf).set('If-Match', `"v${version}"`).send(body);
  async function runTo(nodes: string[]) {
    const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes, targetSeconds: 15 });
    expect(r.status).toBe(201);
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      const s = (await agent.get(`${API}/runs/${r.body.runId}`)).body;
      if (['completed', 'failed', 'waiting'].includes(s.status)) return s as { id: string; status: string; steps: { node: string; status: string; gateReason?: string | null }[] };
      await new Promise((res) => setTimeout(res, 150));
    }
    throw new Error('run timeout');
  }
  const researchNiche = async (runId: string) => {
    const step = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'research' } });
    return ((await prisma.stepOutput.findUniqueOrThrow({ where: { id: step.outputId! } })).data as { niche: string }).niche;
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    const t = await tenant('a', '10.69.1.1');
    ws = t.w; agent = t.ag; csrf = t.token;
    clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Locked Co', defaultPlatforms: ['youtube'] })).body.id;
    projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Lock project', targetSeconds: 15 })).body.id;
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('unlocked: the run stops at the niche gate', async () => {
    const run = await runTo(['niche', 'research']);
    expect(run.status).toBe('waiting');
    expect(run.steps.find((s) => s.node === 'niche')?.status).toBe('waiting_gate');
    await agent.post(`${API}/runs/${run.id}/commands`).set('X-CSRF-Token', csrf).send({ command: 'stop' });
  });

  it('validates the lock and needs the current version', async () => {
    expect((await patch({ lockedNiche: { title: 'x', audience: 'Café owners' } }, 1)).status).toBe(400);
    expect((await patch({ lockedNiche: { title: 'Coffee shop growth', audience: 'Café owners', extra: 1 } }, 1)).status).toBe(400);
    expect((await patch({ lockedNiche: { title: 'Coffee shop growth', audience: 'Café owners' } }, 99)).status).toBe(412);
  });

  it('locked: the Niche step is skipped and research writes for the locked niche', async () => {
    const r = await patch({ lockedNiche: { title: 'Coffee shop growth', audience: 'Independent café owners' } }, 1);
    expect(r.status).toBe(200);
    expect(r.body.lockedNiche).toEqual({ title: 'Coffee shop growth', audience: 'Independent café owners' });
    expect((await agent.get(`${API}/clients/${clientId}`)).body.lockedNiche.title).toBe('Coffee shop growth');
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: ws, action: 'client.update', targetId: clientId }, orderBy: { at: 'desc' } });
    expect((audit?.after as { lockedNiche?: { title: string } }).lockedNiche?.title).toBe('Coffee shop growth');

    const run = await runTo(['niche', 'research']);
    expect(run.status).toBe('completed');
    expect(run.steps.find((s) => s.node === 'niche')?.status).toBe('disabled');
    expect(await researchNiche(run.id)).toBe('Coffee shop growth');
    const ev = await prisma.stepEvent.findFirst({ where: { runId: run.id, message: { contains: 'niche is locked' } } });
    expect(ev).not.toBeNull();
  });

  it('unlocking brings Niche Discovery back', async () => {
    const r = await patch({ lockedNiche: null }, 2);
    expect(r.status).toBe(200);
    expect(r.body.lockedNiche).toBeNull();
    const run = await runTo(['niche', 'research']);
    expect(run.steps.find((s) => s.node === 'niche')?.status).toBe('waiting_gate');
    await agent.post(`${API}/runs/${run.id}/commands`).set('X-CSRF-Token', csrf).send({ command: 'stop' });
  });

  it("another workspace cannot lock this client's niche", async () => {
    const other = await tenant('b', '10.69.1.2');
    const r = await other.ag.patch(`${API}/clients/${clientId}`).set('X-CSRF-Token', other.token).set('If-Match', '"v3"').send({ lockedNiche: { title: 'Hijacked niche', audience: 'Nobody at all' } });
    expect(r.status).toBe(404);
  });
});
