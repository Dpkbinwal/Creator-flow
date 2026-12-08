/**
 * docs/29 §5.4: StepHandlerRegistry replaces the worker's handles() chain (every pipeline node has exactly one owner;
 * fake-media runs fall back to the gateway stand-in for media, approval, publishing and analytics), and context
 * providers replace the hand-built context: a skill reads only the context it declares, each load happens once per
 * step, and the providers a step used are recorded on its output.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { NODES } from '@cf/shared';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { ContentProcessor } from '../src/modules/content/public';
import { SKILLS } from '../src/modules/content/internal/skills';
import { StepHandlerRegistry } from '../src/modules/orchestration/internal/step-handlers';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(180_000);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

describe('StepHandlerRegistry', () => {
  it('every pipeline node has one owner; content nodes name their skill', () => {
    const reg = app.get(StepHandlerRegistry);
    const rows = reg.describe();
    expect(rows.map((r) => r.node)).toEqual(NODES.map((n) => n.id));
    const owner = Object.fromEntries(rows.map((r) => [r.node, r.owner]));
    expect(owner).toMatchObject({
      start: 'ai-gateway', niche: 'content', research: 'content', script: 'content', story: 'content', voice: 'content',
      image: 'production', video: 'production', edit: 'production', qc: 'production', approval: 'approval', publish: 'publishing', analytics: 'analytics',
    });
    const skill = Object.fromEntries(rows.map((r) => [r.node, r.skill]));
    expect(skill.script).toMatch(/^script@\d+$/);
    expect(skill.voice).toBeNull();
    expect(skill.image).toBeNull();
  });

  it('fake-media runs keep content steps and use the gateway stand-in for the rest', () => {
    const reg = app.get(StepHandlerRegistry);
    expect(reg.get('script', { fakeMedia: true }).owner).toBe('content');
    for (const n of ['image', 'video', 'edit', 'qc', 'approval', 'publish', 'analytics'] as const) {
      expect(reg.get(n, { fakeMedia: true }).owner).toBe('ai-gateway');
      expect(reg.get(n).owner).not.toBe('ai-gateway');
    }
    expect(reg.get('start').owner).toBe('ai-gateway');
  });
});

describe('context providers', () => {
  it('every declared provider is a known one', () => {
    const known = ['brand_kit', 'brief', 'style_look', 'prior_outputs', 'playbook', 'sources'];
    for (const s of SKILLS) for (const p of s.contextProviders) expect(known).toContain(p);
  });

  it('a skill cannot read context it did not declare; a repeated load runs once', async () => {
    const proc = app.get(ContentProcessor) as unknown as {
      provide: (ctx: object, skill: string | null, p: string, key: string, load: () => Promise<unknown>) => Promise<unknown>;
    };
    const ctx = { loaded: new Map(), used: new Set() };
    expect(() => proc.provide(ctx, 'niche-finder', 'playbook', '', async () => 1)).toThrow(/without declaring/);
    expect(() => proc.provide(ctx, 'no-such-skill', 'brief', '', async () => 1)).toThrow(/Unknown skill/);
    let n = 0;
    const load = async () => ++n;
    expect(await proc.provide(ctx, 'script-writer', 'playbook', 'k', load)).toBe(1);
    expect(await proc.provide(ctx, 'script-writer', 'playbook', 'k', load)).toBe(1);
    expect(n).toBe(1);
    expect([...ctx.used]).toEqual(['playbook']);
  });

  it('each content step records the providers it used on its output', async () => {
    const ws = (await prisma.workspace.create({ data: { name: 'Dispatch', defaultVideoMode: 'cheap' } })).id;
    const u = await prisma.user.create({ data: { email: `disp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'D', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'editor' } });
    const agent = request.agent(app.getHttpServer()) as TestAgent;
    const login = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.94.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`).send({ email: u.email, password: PW });
    const csrf = login.body.csrfToken as string;
    const client = await prisma.client.create({ data: { workspaceId: ws, name: 'Dispatch Co', lockedNiche: { title: 'Cold brew coffee', audience: 'home baristas' } } });
    const p = await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId: client.id, title: 'Dispatch reel', targetSeconds: 15 });
    const run = await agent.post(`${API}/projects/${p.body.id}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['research', 'script', 'story'], targetSeconds: 15 });
    expect(run.status).toBe(201);
    let status = '';
    for (const end = Date.now() + 120_000; Date.now() < end && !['completed', 'failed'].includes(status);) {
      await new Promise((r) => setTimeout(r, 200));
      status = (await agent.get(`${API}/runs/${run.body.runId}`)).body.status;
    }
    expect(status).toBe('completed');
    const steps = await prisma.workflowStep.findMany({ where: { runId: run.body.runId, node: { in: ['research', 'script', 'story'] } }, select: { node: true, outputId: true } });
    const ctxOf = async (node: string) => {
      const out = await prisma.stepOutput.findUniqueOrThrow({ where: { id: steps.find((s) => s.node === node)!.outputId! } });
      return (out.data as { context?: string[] }).context;
    };
    expect(await ctxOf('research')).toEqual(['prior_outputs', 'sources']);
    // The script step also runs the fact-checker skill, which reads the client's sources.
    expect(await ctxOf('script')).toEqual(['playbook', 'prior_outputs', 'sources']);
    expect(await ctxOf('story')).toEqual(['prior_outputs', 'style_look']);
  });
});
