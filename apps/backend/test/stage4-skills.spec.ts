/**
 * docs/29 §5.4 Skill Registry (strangler step): the existing prompts run as versioned skills with evals and no output
 * change in simulation. Every skill passes its evals (schema, determinism, its own checks) and its simulated outputs
 * match the recorded golden digests; each SKILL.md (open Agent Skills format) is in sync with the code; runs pin the
 * skill version of each step at start and the step's input hash includes it.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { runEvals, SKILL_PINS, SKILLS, skillMarkdown } from '../src/modules/content/internal/skills';

const root = join(__dirname, '..', 'skills');
const read = (p: string) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n');
jest.setTimeout(180_000);

describe('skills', () => {
  it('the five pipeline prompts, the fact check and the insight summariser are skills, one per prompt version', () => {
    expect(SKILLS.map((s) => s.version)).toEqual(['niche@2', 'research@1', 'script@1', 'storyboard@1', 'scene@1', 'factcheck@1', 'insight-summary@1']);
    expect(new Set(SKILLS.map((s) => s.name)).size).toBe(SKILLS.length);
    expect(SKILL_PINS).toEqual({ niche: 'niche@2', research: 'research@1', script: 'script@1', story: 'storyboard@1' });
    for (const s of SKILLS) {
      expect(s.version).toBe(s.prompt.version);
      expect(s.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/); // Agent Skills name rules
      expect(s.description.length).toBeGreaterThan(40);
      expect(s.description.length).toBeLessThanOrEqual(1024);
      expect(s.evals.length).toBeGreaterThan(0);
    }
  });

  it.each(SKILLS.map((s) => [s.name, s] as const))('%s passes its evals with no output change in simulation', (name, s) => {
    const golden = JSON.parse(read(`${name}/evals/golden.json`)) as { version: string; digests: Record<string, string> };
    expect(golden.version).toBe(s.version);
    expect(Object.keys(golden.digests).sort()).toEqual(s.evals.map((e) => e.name).sort());
    const results = runEvals(s, golden.digests);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it.each(SKILLS.map((s) => [s.name, s] as const))('%s/SKILL.md is in sync with the code (run skills:export after a prompt change)', (name, s) => {
    const md = read(`${name}/SKILL.md`);
    expect(md).toBe(skillMarkdown(s));
    expect(md.startsWith(`---\nname: ${name}\ndescription: `)).toBe(true);
    expect(md).toContain(s.prompt.system.trim());
  });

  it('an eval catches a changed output', () => {
    const s = SKILLS.find((x) => x.name === 'script-writer')!;
    const results = runEvals(s, { 'english-30s': '0000000000000000' });
    expect(results.find((r) => r.eval === 'english-30s')).toMatchObject({ ok: false, problems: [expect.stringMatching(/output changed/)] });
  });
});

describe('runs pin skill versions', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('a new run stores the pinned skill of each step, and its outputs record the skill and an input digest', async () => {
    const ws = (await prisma.workspace.create({ data: { name: 'Skills', defaultVideoMode: 'cheap' } })).id;
    const u = await prisma.user.create({ data: { email: `skills-${Date.now()}@test.local`, name: 'S', passwordHash: await hashPassword('correct horse battery staple'), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.post('/api/v1/auth/login').set('X-Forwarded-For', '10.91.4.7').send({ email: u.email, password: 'correct horse battery staple' })).body.csrfToken;
    const c = await agent.post('/api/v1/clients').set('X-CSRF-Token', csrf).send({ name: 'Pinned', defaultPlatforms: ['youtube'] });
    const p = await agent.post('/api/v1/projects').set('X-CSRF-Token', csrf).send({ clientId: c.body.id, title: 'Pinned skills', targetSeconds: 15 });
    const r = await agent.post(`/api/v1/projects/${p.body.id}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story'], topic: 'Three cold brew mistakes', targetSeconds: 15 });
    expect(r.status).toBe(201);
    let status = '';
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      status = (await agent.get(`/api/v1/runs/${r.body.runId}`)).body.status;
      if (['completed', 'failed', 'waiting'].includes(status)) break;
      await new Promise((res) => setTimeout(res, 150));
    }
    expect(status).toBe('completed');
    const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: r.body.runId } });
    expect((run.options as { skills?: Record<string, string> }).skills).toEqual(SKILL_PINS);
    const out = await prisma.stepOutput.findFirstOrThrow({ where: { runId: run.id, node: 'script' } });
    expect(out.data).toMatchObject({ skill: 'script@1', inputDigest: expect.stringMatching(/^[0-9a-f]{16}$/) });
  });
});
