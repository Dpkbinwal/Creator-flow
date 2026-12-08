/**
 * docs/29 §9.3 insight-summariser: the playbook's prose is written by a versioned skill on the interactive lane, uses
 * only numbers from the SQL insights (a summary with another number is refused), is billed outside any run, stays
 * with later versions marked as written for its own, and needs a ready playbook and the playbook.edit right.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { insightSummaryPrompt, inventedNumbers } from '../src/modules/content/internal/prompts';
import { runEvals, skillNamed } from '../src/modules/content/internal/skills';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(120_000);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

const INSIGHTS = [
  { feature: 'hookType', value: 'question', label: 'Question hooks', platform: 'all', effect: 0.42, n: 9, text: 'Question hooks: +0.42σ (n=9)' },
  { feature: 'length', value: '45-60', label: '45–60 s', platform: 'all', effect: -0.31, n: 7, text: '45–60 s: −0.31σ (n=7)' },
];

async function session() {
  const ws = (await prisma.workspace.create({ data: { name: 'Summary', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `sum-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'S', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'editor' } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.97.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`).send({ email: u.email, password: PW });
  return { ws, agent, csrf: r.body.csrfToken as string };
}

it('is a registered skill with passing evals, and the number guard catches invented numbers', async () => {
  const s = skillNamed('insight-summariser')!;
  expect(s).toMatchObject({ version: insightSummaryPrompt.version, node: null, contextProviders: ['playbook'] });
  const report = runEvals(s);
  expect(report.length).toBe(2);
  expect(report.every((r) => r.ok)).toBe(true);
  const input = { client: 'X', goal: 'reach', sampleSize: 16, seed: 's', notes: null, suggestion: null, insights: INSIGHTS.map((i) => i.text) };
  expect(inventedNumbers(input, { summary: 'Question hooks did best, at +0.42σ over 9 posts out of 16.', bullets: ['Use question hooks'] })).toEqual([]);
  expect(inventedNumbers(input, { summary: 'Question hooks lift views by 35% across the account.', bullets: ['Use question hooks'] })).toEqual(['35']);
});

it('writes, bills and stores the summary; later versions keep it marked as older; needs a ready playbook', async () => {
  const s = await session();
  const ready = await prisma.client.create({ data: { workspaceId: s.ws, name: 'Ready Co' } });
  await prisma.clientPlaybook.create({ data: { workspaceId: s.ws, clientId: ready.id, version: 1, status: 'ready', goal: 'reach', sampleSize: 16, insights: INSIGHTS, arms: [{ hookType: 'question', mean: 0.42, n: 9 }] } });

  const r = await s.agent.post(`${API}/clients/${ready.id}/playbook/summary`).set('X-CSRF-Token', s.csrf);
  expect(r.status).toBe(200);
  expect(r.body.summary).toMatchObject({ skill: insightSummaryPrompt.version, simulated: true, forVersion: 1 });
  expect(r.body.summary.text).toMatch(/question hooks did best/i);
  expect(r.body.summary.bullets.join(' ')).toContain('+0.42σ (n=9)');
  expect(await prisma.aiUsage.count({ where: { workspaceId: s.ws, runId: null } })).toBe(1);
  expect(await prisma.auditLog.count({ where: { workspaceId: s.ws, action: 'playbook.summary' } })).toBe(1);
  expect((await s.agent.get(`${API}/clients/${ready.id}/playbook`)).body.summary.forVersion).toBe(1);

  // The numbers move: the next version carries the summary, which says which version it was written for.
  await prisma.clientPlaybook.create({ data: { workspaceId: s.ws, clientId: ready.id, version: 2, status: 'ready', goal: 'reach', sampleSize: 18, insights: INSIGHTS, arms: [], summary: r.body.summary } });
  const v2 = (await s.agent.get(`${API}/clients/${ready.id}/playbook`)).body;
  expect(v2).toMatchObject({ version: 2, summary: { forVersion: 1 } });

  // Not enough data: nothing to summarise.
  const early = await prisma.client.create({ data: { workspaceId: s.ws, name: 'Early Co' } });
  expect((await s.agent.post(`${API}/clients/${early.id}/playbook/summary`).set('X-CSRF-Token', s.csrf)).status).toBe(409);
  // Another workspace's client is not found.
  const other = await session();
  expect((await other.agent.post(`${API}/clients/${ready.id}/playbook/summary`).set('X-CSRF-Token', other.csrf)).status).toBe(404);
});
