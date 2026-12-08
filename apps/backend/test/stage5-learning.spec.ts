/**
 * docs/29 §9 performance learning loop: outcomes are frozen at 72 h / 7 d from stored snapshots and scored against the
 * same account's earlier posts (never views alone); features are recorded once; the playbook needs a minimum sample,
 * shrinks small groups, can be edited and pinned, is tenant-scoped, readable over MCP, and steers the script writer.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { classifyHook, METRIC_DEF_VERSION } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { LearningService } from '../src/modules/learning/public';
import { compositeScore, hookArms, localTime, ratesOf, seeded, shrunkMean, thompsonPick } from '../src/modules/learning/internal/stats';
import { scriptPrompt } from '../src/modules/content/internal/prompts';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let learning: LearningService;
jest.setTimeout(180_000);
interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
let ipSeq = 1;
const nextIp = () => `10.${150 + Math.floor(Math.random() * 90)}.84.${ipSeq++}`;
const dayStr = (d: Date) => d.toISOString().slice(0, 10);

async function member(role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const ws = workspaceId ?? (await prisma.workspace.create({ data: { name: 'Learning', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `learn-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'L', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws, userId: u.id };
}

interface Spec { hook: string; hookType: string | null; views: number; likes: number; shares: number; watch: number }
/**
 * One client, one Instagram account, one video + script + media version + post per spec, published every 2 days
 * (oldest first, ending 12 days ago), with snapshots on day +3 and day +7 (the 7-day numbers are 1.5× the 72-hour ones).
 */
async function seedClient(workspaceId: string, specs: Spec[]) {
  const client = await prisma.client.create({ data: { workspaceId, name: `Learner ${randomUUID().slice(0, 4)}`, timezone: 'Asia/Kolkata' } });
  const project = await prisma.project.create({ data: { workspaceId, clientId: client.id, title: 'Loop', platforms: ['instagram'] } });
  const acc = await prisma.socialAccount.create({ data: { workspaceId, clientId: client.id, platform: 'instagram', externalId: `ig-${randomUUID()}`, displayName: 'ig', scopes: [], simulated: true, status: 'connected' } });
  const posts: string[] = [];
  const start = Date.now() - (12 + 2 * (specs.length - 1)) * DAY;
  for (const [i, s] of specs.entries()) {
    const at = new Date(start + i * 2 * DAY);
    const video = await prisma.video.create({ data: { workspaceId, projectId: project.id, clientId: client.id, seq: i + 1 } });
    await prisma.script.create({ data: { workspaceId, projectId: project.id, videoId: video.id, version: 1, language: 'en', title: 'T', hook: s.hook, hookType: s.hookType, body: 'Body text here.', cta: 'Follow.', scenes: [{ sceneNo: 1, text: 'a', caption: 'a' }, { sceneNo: 2, text: 'b', caption: 'b' }, { sceneNo: 3, text: 'c', caption: 'c' }], estDurationMs: 30_000, targetMs: 30_000, source: 'generated', bannedFound: [], promptVersion: 'script@1', createdAt: new Date(at.getTime() - DAY) } });
    const mv = await prisma.mediaVersion.create({ data: { workspaceId, projectId: project.id, videoId: video.id, version: 1, assetId: randomUUID(), sha256: 'e'.repeat(64), durationMs: 31_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
    const p = await prisma.post.create({ data: { workspaceId, projectId: project.id, videoId: video.id, clientId: client.id, mediaVersionId: mv.id, accountId: acc.id, platform: 'instagram', caption: 'Hello #one #two', hashtags: [], status: 'published', externalPostId: `ig_${randomUUID().slice(0, 8)}`, publishedAt: at } });
    for (const [d, k] of [[3, 1], [7, 1.5]] as const) {
      await prisma.analyticsSnapshot.create({ data: { workspaceId, postId: p.id, day: new Date(`${dayStr(new Date(at.getTime() + d * DAY))}T00:00:00.000Z`), views: Math.round(s.views * k), likes: Math.round(s.likes * k), comments: 5, shares: Math.round(s.shares * k), watchTimeS: Math.round(s.watch * k) } });
    }
    posts.push(p.id);
  }
  return { client, acc, posts };
}

const BASE: Spec[] = [
  { hook: 'Most people get this wrong.', hookType: 'bold_claim', views: 1800, likes: 70, shares: 15, watch: 7000 },
  { hook: 'Most people get this wrong.', hookType: 'bold_claim', views: 2000, likes: 80, shares: 20, watch: 8000 },
  { hook: 'Most people get this wrong.', hookType: 'bold_claim', views: 2200, likes: 90, shares: 25, watch: 9000 },
];
const STRONG = (n: number): Spec[] => Array.from({ length: n }, (_, i) => ({ hook: 'Why does nobody do this?', hookType: 'question', views: 5000 + i * 200, likes: 300, shares: 120, watch: 25_000 }));
const WEAK = (n: number): Spec[] => Array.from({ length: n }, (_, i) => ({ hook: 'This one change matters most.', hookType: null, views: 800 + i * 50, likes: 20, shares: 2, watch: 2000 }));
// Interleaved so each kind is judged against a mixed baseline.
const MIXED: Spec[] = [...BASE, ...STRONG(5).flatMap((s, i) => (i < 4 ? [s, WEAK(4)[i]!] : [s]))];

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  learning = app.get(LearningService);
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('statistics', () => {
  it('scores against the account baseline, needs 3 earlier posts, and weighs by goal (never views alone)', () => {
    const b = [{ views: 1000, likes: 50, comments: 0, shares: 10, watchTimeS: 5000 }, { views: 1200, likes: 40, comments: 4, shares: 15, watchTimeS: 5400 }, { views: 800, likes: 60, comments: 2, shares: 6, watchTimeS: 4400 }].map(ratesOf);
    const better = ratesOf({ views: 1000, likes: 150, comments: 20, shares: 60, watchTimeS: 9000 });
    expect(compositeScore(better, b.slice(0, 2), 'reach')).toBe(0); // no baseline yet
    expect(compositeScore(better, b, 'reach')).toBeGreaterThan(0.5);
    // Same views, far fewer interactions: views alone would call it average; the composite calls it worse.
    const hollow = ratesOf({ views: 1000, likes: 5, comments: 0, shares: 0, watchTimeS: 500 });
    expect(compositeScore(hollow, b, 'reach')).toBeLessThan(-0.5);
    expect(compositeScore(better, b, 'community')).not.toBe(compositeScore(better, b, 'conversion'));
    expect(shrunkMean([1, 1])).toBeCloseTo(2 / 6);
    expect(shrunkMean([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])).toBeCloseTo(0.8);
  });

  it('Thompson sampling mostly exploits the proven hook but keeps testing others, repeatably per seed', () => {
    const arms = hookArms([...Array(20).fill({ hookType: 'question', score: 1 }), ...Array(2).fill({ hookType: 'story', score: -0.5 })]);
    const picks = Array.from({ length: 400 }, (_, i) => thompsonPick(arms, seeded(`s${i}`)));
    const exploit = picks.filter((p) => p.hookType === 'question').length;
    expect(exploit).toBeGreaterThan(200);
    expect(picks.some((p) => p.experiment)).toBe(true);
    expect(picks.filter((p) => p.experiment).every((p) => p.hookType !== 'question')).toBe(true);
    expect(thompsonPick(arms, seeded('same'))).toEqual(thompsonPick(arms, seeded('same')));
  });

  it('classifies hand-written hooks and reads local time in the client zone', () => {
    expect(classifyHook('Why does nobody do this?')).toBe('question');
    expect(classifyHook('9 out of 10 people skip this')).toBe('statistic');
    expect(classifyHook('How to sleep better tonight')).toBe('how_to');
    expect(classifyHook('Stop scrolling for one second.')).toBe('pattern_interrupt');
    expect(classifyHook('When I started my shop, I had nothing')).toBe('story');
    expect(classifyHook('This one change matters most.')).toBe('bold_claim');
    expect(localTime(new Date('2026-03-02T20:00:00Z'), 'Asia/Kolkata')).toEqual({ hour: 1, weekday: 2, zone: 'Asia/Kolkata' });
    expect(localTime(new Date('2026-03-02T20:00:00Z'), 'Not/AZone').zone).toBe('UTC');
  });
});

describe('outcomes and features', () => {
  it('freezes 72 h and 7 d outcomes once, scores them, and records post and video features', async () => {
    const s = await member('editor');
    const { client, posts } = await seedClient(s.workspaceId, MIXED);
    const r1 = await learning.nightly();
    expect(r1.frozen).toBeGreaterThanOrEqual(posts.length * 2);
    const outs = await prisma.postOutcome.findMany({ where: { clientId: client.id }, orderBy: [{ window: 'asc' }, { asOfDay: 'asc' }] });
    expect(outs).toHaveLength(posts.length * 2);
    const w7 = outs.filter((o) => o.window === '7d');
    expect(w7.slice(0, 3).every((o) => o.baselineN < 3 && o.score === 0)).toBe(true);
    expect(w7[3]!.baselineN).toBe(3);
    // Frozen from the right snapshot: the 7-day row has the day-7 numbers.
    const first = await prisma.post.findUniqueOrThrow({ where: { id: posts[0]! } });
    expect(dayStr(w7[0]!.asOfDay)).toBe(dayStr(new Date(first.publishedAt!.getTime() + 7 * DAY)));
    expect(w7[0]!.views).toBe(2700);
    expect(w7.every((o) => o.metricDef === METRIC_DEF_VERSION && o.goal === 'reach')).toBe(true);
    // Strong posts score above weak ones once a baseline exists.
    const scoreOf = (id: string) => w7.find((o) => o.postId === id)!.score;
    expect(scoreOf(posts[3]!)).toBeGreaterThan(0);
    expect(scoreOf(posts[4]!)).toBeLessThan(0);

    const pf = await prisma.postFeature.findUniqueOrThrow({ where: { postId: posts[0]! } });
    expect(pf).toMatchObject({ platform: 'instagram', timezone: 'Asia/Kolkata', hashtagCount: 2, aiDisclosure: true });
    const vfs = await prisma.videoFeature.findMany({ where: { clientId: client.id } });
    expect(vfs).toHaveLength(posts.length);
    expect(vfs.find((v) => v.hookText === 'Why does nobody do this?')).toMatchObject({ hookType: 'question', hookTypeSource: 'script', durationMs: 31_000, sceneCount: 3 });
    // A script that did not report its type gets a guess, marked as one.
    expect(vfs.find((v) => v.hookText === 'This one change matters most.')).toMatchObject({ hookType: 'bold_claim', hookTypeSource: 'guessed' });

    // Idempotent: nothing new to freeze for this client.
    await learning.nightly();
    expect(await prisma.postOutcome.count({ where: { clientId: client.id } })).toBe(posts.length * 2);
  });
});

describe('playbook', () => {
  it('says "not enough data" below the minimum sample', async () => {
    const s = await member('editor');
    const { client } = await seedClient(s.workspaceId, [...BASE, ...STRONG(2)]);
    await learning.nightly();
    const r = await s.agent.get(`${API}/clients/${client.id}/playbook`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'not_enough_data', sampleSize: 2, insights: [], suggestion: null, version: 1 });
  });

  it('finds the effect of hook type with sample sizes, suggests a hook, and only writes a version when something changed', async () => {
    const s = await member('editor');
    const { client } = await seedClient(s.workspaceId, MIXED);
    await learning.nightly();
    const r = await s.agent.get(`${API}/clients/${client.id}/playbook`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ready', sampleSize: 9, goal: 'reach', pinned: false });
    const q = r.body.insights.find((i: { feature: string; value: string }) => i.feature === 'hookType' && i.value === 'question');
    expect(q.n).toBe(5);
    expect(q.effect).toBeGreaterThan(0.1);
    expect(q.text).toMatch(/^Question hooks: \+\d\.\dσ \(n=5\)$/);
    const b = r.body.insights.find((i: { feature: string; value: string }) => i.feature === 'hookType' && i.value === 'bold_claim');
    expect(b.effect).toBeLessThan(0);
    expect(['question', 'bold_claim', 'statistic', 'pattern_interrupt', 'story', 'how_to']).toContain(r.body.suggestion.hookType);
    expect(typeof r.body.suggestion.reason).toBe('string');
    const v = r.body.version;
    expect(await learning.rebuild(client.id)).toBeNull(); // unchanged → no new version
    expect((await s.agent.get(`${API}/clients/${client.id}/playbook`)).body.version).toBe(v);
  });

  it('team notes and pinning survive the nightly job; a goal change re-scores; other workspaces get 404', async () => {
    const s = await member('editor');
    const { client } = await seedClient(s.workspaceId, MIXED);
    await learning.nightly();
    const before = await prisma.postOutcome.findMany({ where: { clientId: client.id, baselineN: { gte: 3 } }, orderBy: { id: 'asc' } });

    const p = await s.agent.patch(`${API}/clients/${client.id}/playbook`).set('X-CSRF-Token', s.csrf).send({ notes: 'Keep hooks under 2 s.', pinned: true });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ notes: 'Keep hooks under 2 s.', pinned: true });
    expect(await learning.rebuild(client.id)).toBeNull(); // pinned: left alone

    const g = await s.agent.patch(`${API}/clients/${client.id}/playbook`).set('X-CSRF-Token', s.csrf).send({ goal: 'community' });
    expect(g.status).toBe(200);
    expect(g.body.goal).toBe('community');
    expect(g.body.notes).toBe('Keep hooks under 2 s.'); // notes carry over to the new version
    const after = await prisma.postOutcome.findMany({ where: { clientId: client.id, baselineN: { gte: 3 } }, orderBy: { id: 'asc' } });
    expect(after.every((o) => o.goal === 'community')).toBe(true);
    expect(after.some((o, i) => o.score !== before[i]!.score)).toBe(true);

    expect((await s.agent.patch(`${API}/clients/${client.id}/playbook`).set('X-CSRF-Token', s.csrf).send({ bogus: 1 })).status).toBe(400);
    const other = await member('admin');
    expect((await other.agent.get(`${API}/clients/${client.id}/playbook`)).status).toBe(404);
    expect((await other.agent.patch(`${API}/clients/${client.id}/playbook`).set('X-CSRF-Token', other.csrf).send({ notes: 'x' })).status).toBe(404);
    const audit = await prisma.auditLog.findMany({ where: { workspaceId: s.workspaceId, action: 'playbook.update' } });
    expect(audit.length).toBe(2);
  });

  it('is readable over MCP with a read key, and steers the script writer as advice', async () => {
    const s = await member('admin');
    const { client } = await seedClient(s.workspaceId, MIXED);
    await learning.nightly();
    await s.agent.patch(`${API}/clients/${client.id}/playbook`).set('X-CSRF-Token', s.csrf).send({ notes: 'Show the product in the first scene.' });
    const key = `cfk_${randomBytes(32).toString('base64url')}`;
    await prisma.apiKey.create({ data: { workspaceId: s.workspaceId, createdBy: s.userId, name: 'learn', prefix: key.slice(0, 12), tokenHash: createHash('sha256').update(key).digest('hex'), scopes: ['read'] } });
    const r = await request(app.getHttpServer()).post(`${API}/mcp`).set('Authorization', `Bearer ${key}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_playbook', arguments: { clientId: client.id } } });
    expect(r.status).toBe(200);
    expect(r.body.result.isError).toBeUndefined();
    expect(r.body.result.structuredContent).toMatchObject({ status: 'ready', notes: 'Show the product in the first scene.' });

    const ctx = await learning.contextFor(client.id, 'step-1:r0');
    expect(ctx).not.toBeNull();
    expect(ctx!.lines.some((l) => /^Worked well: Question hooks/.test(l))).toBe(true);
    expect(ctx!.lines).toContain('Team notes: Show the product in the first scene.');
    expect(ctx!.hookType).toBeTruthy();
    const text = scriptPrompt.render({ topic: 'Coffee', angle: null, niche: null, targetMs: 30_000, language: 'en', tone: null, bannedWords: ['cheap'], guidance: null, seed: 's', playbook: ctx });
    expect(text).toContain('<playbook>');
    expect(text).toMatch(/brand tone, banned words and facts above always win/);
    expect(text).toContain(`Open with a ${ctx!.hookType!.replace(/_/g, ' ')} hook`);
    expect(text.indexOf('Never use these words')).toBeLessThan(text.indexOf('<playbook>'));
    // The simulated writer reports its hook type.
    const out = scriptPrompt.simulate({ topic: 'Coffee', angle: null, niche: null, targetMs: 30_000, language: 'en', tone: null, bannedWords: [], guidance: null, seed: 's' });
    expect(out.hookType).toBe(classifyHook(out.hook));
  });
});
