/**
 * docs/29 §8.3 grounding and fact check: research ideas may only cite sources they were given; a script's factual
 * claims are checked against the client's own stored passages (quotes must appear word for word in the passage); a
 * contradicted claim stops the run at the "fact_review" gate until someone regenerates or overrides it with a reason
 * (audited). Clients without sources are not checked at all.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { quoteMatches } from '../src/modules/intel/public';
import { factCheckPrompt, splitSentences, type TrendSignal } from '../src/modules/content/internal/prompts';
import { checkCitations } from '../src/modules/content/internal/processor.service';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(240_000);
interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
let ipSeq = 1;
const nextIp = () => `10.${150 + Math.floor(Math.random() * 90)}.86.${ipSeq++}`;

const FACT = 'Cold brew sales grew 25% last summer according to the national coffee survey.';
const FILLER = [
  'Cafes added nitro taps and bottled concentrate to their menus.',
  'Home baristas now steep coarse grounds overnight in the fridge.',
  'Roasters say lighter roasts taste sweeter when brewed cold.',
  'Oat milk remains the favourite pairing for iced drinks in city cafes.',
  'Many shops sell reusable bottles so regulars can refill their cold brew.',
  'Baristas recommend a coarse grind and a long, slow steep for a smooth cup.',
];
const ARTICLE = [FACT, ...FILLER, ...FILLER.map((s) => s.replace('.', ' every week.'))].join(' ');
let base = '';
let server: Server;

async function member(): Promise<Session> {
  const ws = (await prisma.workspace.create({ data: { name: 'Facts', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `facts-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'F', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws, userId: u.id };
}

async function waitRun(s: Session, runId: string, until: (r: { status: string; steps: { node: string; status: string; gateReason: string | null }[] }) => boolean) {
  let run: { status: string; steps: { node: string; status: string; gateReason: string | null }[] } | undefined;
  for (const end = Date.now() + 150_000; Date.now() < end;) {
    run = (await s.agent.get(`${API}/runs/${runId}`)).body;
    if (run && (until(run) || run.status === 'failed')) break;
    await new Promise((res) => setTimeout(res, 150));
  }
  return run!;
}

async function clientWithProject(s: Session, name: string) {
  const c = await s.agent.post(`${API}/clients`).set('X-CSRF-Token', s.csrf).send({ name, defaultPlatforms: ['instagram'] });
  expect(c.status).toBe(201);
  const p = await s.agent.post(`${API}/projects`).set('X-CSRF-Token', s.csrf).send({ clientId: c.body.id, title: `${name} reel`, targetSeconds: 15 });
  expect(p.status).toBe(201);
  return { clientId: c.body.id as string, projectId: p.body.id as string };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nAllow: /\n'); return; }
    if (path === '/report.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<html><head><title>Coffee survey report</title></head><body><main><p>${ARTICLE}</p></main></body></html>`); return; }
    res.writeHead(404); res.end('nope');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  server?.close();
});

describe('units', () => {
  it('splits narration into sentences and finds supported, contradicted and unsupported claims', () => {
    expect(splitSentences('One. Two words here! And a third? Tail')).toEqual(['One.', 'Two words here!', 'And a third?', 'Tail']);
    const out = factCheckPrompt.simulate({
      seed: 's',
      evidence: [{ ref: 1, title: 'Survey', url: 'https://x.test/a', text: ARTICLE }],
      sentences: [
        { n: 1, text: 'Grab your mug and follow along.' }, // advice: not a claim
        { n: 2, text: 'Cold brew sales grew 25% last summer, the coffee survey says.' },
        { n: 3, text: 'Cold brew sales grew 40% last summer, says the coffee survey.' },
        { n: 4, text: 'Scientists found tea drinkers sleep longer.' },
      ],
    });
    expect(out.claims.map((c) => [c.sentence, c.verdict])).toEqual([[2, 'supported'], [3, 'contradicted'], [4, 'unsupported']]);
    expect(quoteMatches(out.claims[1]!.evidence[0]!.quote, ARTICLE)).toBe(true);
    expect(quoteMatches('Cold brew sales grew 40% last summer', ARTICLE)).toBe(false);
  });

  it('research citations must match a source the model was given', () => {
    const signals: TrendSignal[] = [
      { kind: 'source', title: 'Survey', snippet: 'x', url: 'https://x.test/a' },
      { kind: 'youtube', title: 'Cold brew', snippet: 'y' },
    ];
    const idea = (kind: 'youtube' | 'google_trends' | 'source' | 'none', url: string | null) => ({ hook: 'h', source: { kind, label: 'L', url } });
    const { ideas, dropped } = checkCitations([
      idea('source', 'https://x.test/a'), // given: kept
      idea('source', 'https://made.up/b'), // invented: removed
      idea('youtube', 'https://www.youtube.com/results?search_query=cold+brew'), // search page for a given kind: kept
      idea('google_trends', null), // no trends signal was given: removed
      idea('none', null),
    ], signals);
    expect(dropped).toBe(2);
    expect(ideas.map((i) => i.source.kind)).toEqual(['source', 'none', 'youtube', 'none', 'none']);
    expect(ideas[1]!.source).toMatchObject({ url: null, label: 'Unverified: L' });
  });
});

describe('fact check in a run', () => {
  it('a contradicted claim stops the run at fact_review; an override with a reason continues it and is audited', async () => {
    const s = await member();
    const { clientId, projectId } = await clientWithProject(s, 'Bean Co');
    const add = await s.agent.post(`${API}/clients/${clientId}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/report.html` });
    expect(add.status).toBe(201);
    expect(await prisma.intelChunk.count({ where: { clientId } })).toBeGreaterThan(0);

    const r = await s.agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', s.csrf).send({ templateKey: 'custom', nodes: ['script'], topic: 'A morning stretching routine for desk workers', targetSeconds: 15 });
    expect(r.status).toBe(201);
    const runId = r.body.runId as string;
    expect((await waitRun(s, runId, (x) => x.status === 'completed')).status).toBe('completed');

    // Regenerate with a statement the client's own source contradicts (25% in the report, 40% here).
    const regen = await s.agent.post(`${API}/runs/${runId}/steps/script/commands`).set('X-CSRF-Token', s.csrf).send({ command: 'regenerate', guidance: 'Include: "Cold brew sales grew 40% last summer, says the coffee survey."' });
    expect(regen.status).toBe(201);
    const gated = await waitRun(s, runId, (x) => x.steps.some((st) => st.node === 'script' && st.gateReason === 'fact_review'));
    const step = gated.steps.find((st) => st.node === 'script')!;
    expect(step).toMatchObject({ status: 'waiting_gate', gateReason: 'fact_review' });

    const view = (await s.agent.get(`${API}/projects/${projectId}/scripts`)).body;
    const fc = view.current.factCheck;
    expect(fc.scriptVersion).toBe(view.current.version);
    expect(fc.contradicted).toBeGreaterThanOrEqual(1);
    const bad = fc.claims.find((c: { verdict: string }) => c.verdict === 'contradicted');
    expect(bad.text).toMatch(/40%/);
    expect(bad.evidence[0]).toMatchObject({ url: `${base}/report.html`, stance: 'contradicts' });
    expect(bad.evidence[0].quote).toContain('25%');

    // Too short a reason is refused; a real one continues the run and is recorded.
    expect((await s.agent.post(`${API}/runs/${runId}/gates/facts`).set('X-CSRF-Token', s.csrf).send({ reason: 'ok' })).status).toBe(400);
    const ov = await s.agent.post(`${API}/runs/${runId}/gates/facts`).set('X-CSRF-Token', s.csrf).send({ reason: 'The survey was updated; 40% is the new figure.' });
    expect(ov.status).toBeLessThan(300);
    expect((await waitRun(s, runId, (x) => x.status === 'completed')).status).toBe('completed');
    const claim = await prisma.claim.findUniqueOrThrow({ where: { id: bad.id } });
    expect(claim).toMatchObject({ overriddenBy: s.userId, overrideReason: 'The survey was updated; 40% is the new figure.' });
    expect(claim.overriddenAt).toBeTruthy();
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: s.workspaceId, action: 'facts.override' } });
    expect(audit).toBeTruthy();
    // A second override has nothing to resolve.
    expect((await s.agent.post(`${API}/runs/${runId}/gates/facts`).set('X-CSRF-Token', s.csrf).send({ reason: 'Again, just to be sure.' })).status).toBe(409);
  });

  it('a client without sources is not fact checked', async () => {
    const s = await member();
    const { projectId } = await clientWithProject(s, 'No Sources');
    const r = await s.agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', s.csrf).send({ templateKey: 'custom', nodes: ['script'], topic: 'Cold brew at home', targetSeconds: 15 });
    expect(r.status).toBe(201);
    expect((await waitRun(s, r.body.runId, (x) => x.status === 'completed')).status).toBe('completed');
    const regen = await s.agent.post(`${API}/runs/${r.body.runId}/steps/script/commands`).set('X-CSRF-Token', s.csrf).send({ command: 'regenerate', guidance: 'Include: "Cold brew sales grew 40% last summer, says the coffee survey."' });
    expect(regen.status).toBe(201);
    expect((await waitRun(s, r.body.runId, (x) => x.status === 'completed' && x.steps.some((st) => st.node === 'script' && st.status === 'succeeded'))).status).toBe('completed');
    const view = (await s.agent.get(`${API}/projects/${projectId}/scripts`)).body;
    expect(view.current.factCheck).toBeNull();
    const ids = (await prisma.script.findMany({ where: { projectId }, select: { id: true } })).map((x) => x.id);
    expect(await prisma.claim.count({ where: { scriptId: { in: ids } } })).toBe(0);
  });

  it('another workspace cannot override the gate', async () => {
    const other = await member();
    const run = await prisma.workflowStep.findFirst({ where: { gateReason: 'fact_review' }, select: { runId: true } });
    const runId = run?.runId ?? '00000000-0000-7000-8000-000000000000';
    expect((await other.agent.post(`${API}/runs/${runId}/gates/facts`).set('X-CSRF-Token', other.csrf).send({ reason: 'Not my run at all.' })).status).toBe(404);
  });
});
