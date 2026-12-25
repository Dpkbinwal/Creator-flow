/**
 * docs/38 §3.6 Trend and competitor radar: a competitor is added and read (simulated posts in simulation, flagged as
 * sample data), outliers follow the median rule (views ≥ 1.5 × the median of the latest 30 posts, 5 minimum), outliers
 * get a cached "why it worked" note, the radar lists rising topics (with a mention sparkline) and the competitor watch,
 * and "Make our take" turns a topic or an outlier into one ContentIdea (idempotent). A read-scoped API key can read the
 * radar but not change it; another workspace sees nothing. The YouTube Data API client is checked against a local fake.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { OUTLIER_RATIO, type CompetitorView, type RadarTakeResult, type RadarView } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { RadarService } from '../src/modules/intel/public';
import { median, normaliseHandle, outliers, simulatedPosts, topicTrend, whyRule, whyTags } from '../src/modules/intel/internal/radar';
import { recentUploads, resolveChannel, setRadarFetchForTests, videoStats } from '../src/modules/intel/internal/radar-youtube';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
jest.setTimeout(180_000);
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.105.${ipSeq++}`;

interface S { agent: TestAgent; csrf: string; userId: string; workspaceId: string }
let app: INestApplication;
let prisma: PrismaClient;
let radar: RadarService;

async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor' = 'admin'): Promise<S> {
  const email = `radar-${randomUUID().slice(0, 8)}@test.local`;
  const u = await prisma.user.create({ data: { email, name: 'Radar', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: u.id, workspaceId };
}
async function workspace(withProject = true) {
  const ws = await prisma.workspace.create({ data: { name: `Radar ${randomUUID().slice(0, 6)}`, defaultVideoMode: 'cheap' } });
  const c = await prisma.client.create({ data: { workspaceId: ws.id, name: 'Bean There Cafe', lockedNiche: { title: 'specialty coffee', audience: 'home baristas' } } });
  const p = withProject ? await prisma.project.create({ data: { workspaceId: ws.id, clientId: c.id, title: 'Cafe shorts' } }) : null;
  return { ws: ws.id, clientId: c.id, projectId: p?.id ?? null };
}
const post = (s: S, p: string, body: object = {}) => s.agent.post(`${API}${p}`).set('X-CSRF-Token', s.csrf).send(body);

/** One source with items and an opportunity over them: 2 mentions before this week, 4 during it. */
async function seedOpportunity(ws: string, clientId: string, title = 'Protein coffee is everywhere') {
  const src = await prisma.intelSource.create({ data: { workspaceId: ws, clientId, kind: 'rss', url: `https://beans.example/feed-${randomUUID().slice(0, 6)}.xml`, title: 'Bean Times' } });
  const ages = [10, 9, 3, 2, 1, 0];
  const items = [];
  for (const [k, age] of ages.entries()) {
    items.push(await prisma.intelItem.create({
      data: {
        workspaceId: ws, clientId, sourceId: src.id, url: `https://beans.example/a/${k}-${randomUUID().slice(0, 4)}`, title: `${title} ${k}`, text: 'Protein coffee '.repeat(20),
        contentHash: randomUUID(), simhash: BigInt(k + 1), keywords: ['protein', 'coffee'], publishedAt: new Date(Date.now() - age * DAY - 3600_000),
      },
    }));
  }
  return prisma.intelOpportunity.create({
    data: {
      workspaceId: ws, clientId, clusterKey: items[0]!.id, title, angle: '6 mentions from 1 source in the last 14 days. New for this client.',
      hooks: [{ type: 'question', text: `What does "${title}" mean for you?` }], format: 'explainer', lengthS: 30, platform: 'youtube', score: 72,
      relevance: 0.8, velocity: 0.9, novelty: 1, prior: 1, mentions: 6, sources: 1, itemIds: items.map((i) => i.id),
      citations: [{ itemId: items[5]!.id, chunkId: null, url: items[5]!.url, title: items[5]!.title, quote: 'Protein coffee', publishedAt: new Date().toISOString() }],
    },
  });
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  radar = app.get(RadarService);
});
afterAll(async () => {
  setRadarFetchForTests(undefined);
  await app?.close();
  await prisma?.$disconnect();
});

describe('radar rules (pure)', () => {
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY);

  it('outliers: views ≥ 1.5 × the median of the latest 30 posts; nothing judged below 5 posts', () => {
    expect(median([1, 3, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    const few = [100, 900, 100, 100].map((views, i) => ({ views, publishedAt: at(i) }));
    expect(outliers(few).every((o) => o.ratio === null && !o.isOutlier)).toBe(true);
    const posts = [1000, 1000, 1000, 1000, 1499, 1500, 4000].map((views, i) => ({ id: i, views, publishedAt: at(i) }));
    const judged = outliers(posts);
    expect(judged.filter((j) => j.isOutlier).map((j) => j.post.views).sort()).toEqual([1500, 4000]);
    expect(judged.find((j) => j.post.views === 4000)!.ratio).toBe(4);
    // Only the latest 30 count: 30 recent posts at 100 views and an old viral one do not lift the median.
    const window = [...Array.from({ length: 30 }, (_, i) => ({ views: 100, publishedAt: at(i) })), { views: 1_000_000, publishedAt: at(90) }];
    expect(outliers(window)).toHaveLength(30);
    expect(outliers(window).some((o) => o.isOutlier)).toBe(false);
  });

  it('simulated posts are deterministic, calendar-anchored, and always include a breakout', () => {
    const now = new Date('2026-12-20T10:00:00Z');
    const a = simulatedPosts('@rival', 'specialty coffee', 'youtube', now);
    const b = simulatedPosts('@rival', 'specialty coffee', 'youtube', now);
    expect(a).toEqual(b);
    expect(a).toHaveLength(30);
    expect(a.every((p) => p.url === null && p.publishedAt <= now)).toBe(true);
    const later = simulatedPosts('@rival', 'specialty coffee', 'youtube', new Date(now.getTime() + 2 * DAY));
    expect(later[1]!.externalId).toBe(a[0]!.externalId); // the same posts, one newer on top
    expect(outliers(a).some((o) => o.isOutlier)).toBe(true);
    expect(simulatedPosts('@other', 'specialty coffee', 'youtube', now)[0]!.externalId).not.toBe(a[0]!.externalId);
  });

  it('why it worked (rules), handles and topic trend', () => {
    expect(whyTags('Ranking every latte, worst to best')).toContain('list');
    expect(whyTags('Is protein coffee worth it?')).toContain('question');
    expect(whyTags('Behind the scenes: our barista at 5 a.m.')[0]).toBe('behind_the_scenes');
    expect(whyTags('7 grinders compared')).toContain('number');
    expect(whyRule('Is protein coffee worth it?', 3.4).text).toMatch(/question.*3\.4× the channel's usual views/s);
    expect(normaliseHandle('youtube', 'https://www.youtube.com/@BeanTimes/shorts')).toMatchObject({ handle: '@beantimes', channelId: null });
    expect(normaliseHandle('youtube', 'UCaaaaaaaaaaaaaaaaaaaaaa').channelId).toBe('UCaaaaaaaaaaaaaaaaaaaaaa');
    expect(normaliseHandle('youtube', 'youtube.com/channel/UCbbbbbbbbbbbbbbbbbbbbbb/videos').channelId).toBe('UCbbbbbbbbbbbbbbbbbbbbbb');
    expect(normaliseHandle('instagram', '@Bean.Rival')).toMatchObject({ handle: '@bean.rival', url: 'https://www.instagram.com/bean.rival' });
    expect(normaliseHandle('instagram', 'https://instagram.com/bean.rival/')).toMatchObject({ handle: '@bean.rival' });
    const now = new Date();
    const t = topicTrend([at(10), at(9), at(3), at(2), at(1), at(0)], now);
    expect(t.points).toHaveLength(7);
    expect(t.points[6]).toBe(6);
    expect(t.points[0]).toBe(2);
    expect(t.points.every((v, i) => i === 0 || v >= t.points[i - 1]!)).toBe(true);
    expect(t.upPct).toBe(200);
    expect(topicTrend([at(1)], now).upPct).toBeNull();
  });
});

describe('YouTube Data API client (local fake)', () => {
  it('resolves a handle, lists uploads and reads statistics', async () => {
    const seen: string[] = [];
    setRadarFetchForTests((async (input: string | URL | Request) => {
      const u = new URL(String(input));
      seen.push(`${u.pathname.split('/').pop()}?${[...u.searchParams.keys()].filter((k) => k !== 'key').join(',')}`);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
      if (u.pathname.endsWith('/channels')) {
        return json(u.searchParams.get('forHandle') === '@beantimes' ? { items: [{ id: 'UCcccccccccccccccccccccc', snippet: { title: 'Bean &amp; Times' }, contentDetails: { relatedPlaylists: { uploads: 'UUcccc' } } }] } : { items: [] });
      }
      if (u.pathname.endsWith('/playlistItems')) {
        return json({ items: [{ snippet: { title: 'Latte art fails', publishedAt: '2026-12-20T10:00:00Z', resourceId: { videoId: 'v1' } }, contentDetails: { videoId: 'v1', videoPublishedAt: '2026-12-20T10:00:00Z' } }] });
      }
      if (u.pathname.endsWith('/search')) return json({ items: [] });
      if (u.pathname.endsWith('/videos')) return json({ items: [{ id: 'v1', statistics: { viewCount: '12345', likeCount: '400' } }] });
      return new Response('nope', { status: 404 });
    }) as typeof fetch);
    const signal = AbortSignal.timeout(5000);
    const ch = await resolveChannel({ channelId: null, handle: '@beantimes' }, signal);
    expect(ch).toEqual({ id: 'UCcccccccccccccccccccccc', title: 'Bean & Times', uploads: 'UUcccc' });
    const vids = await recentUploads('UUcccc', signal);
    expect(vids).toEqual([{ videoId: 'v1', title: 'Latte art fails', publishedAt: new Date('2026-12-20T10:00:00Z') }]);
    expect((await videoStats(['v1'], signal)).get('v1')).toEqual({ views: 12345, likes: 400, comments: null });
    expect(seen[0]).toBe('channels?part,forHandle');
    await expect(resolveChannel({ channelId: null, handle: '@nobody' }, signal)).rejects.toThrow(/Could not find this YouTube channel/);
    setRadarFetchForTests(undefined);
  });
});

describe('competitors, radar and make our take', () => {
  let w: Awaited<ReturnType<typeof workspace>>;
  let admin: S;
  let yt: CompetitorView;

  beforeAll(async () => {
    w = await workspace();
    admin = await member(w.ws, 'admin');
  });

  it('adds a competitor: it is read at once, posts are sample data, outliers follow the median rule with a why note', async () => {
    const r = await post(admin, `/clients/${w.clientId}/competitors`, { platform: 'youtube', handle: 'https://www.youtube.com/@RivalRoasters', name: 'Rival Roasters' });
    expect(r.status).toBe(201);
    yt = r.body as CompetitorView;
    expect(yt).toMatchObject({ platform: 'youtube', handle: '@rivalroasters', name: 'Rival Roasters', status: 'active', simulated: true, error: null, posts: 30 });
    expect(yt.lastPolledAt).not.toBeNull();
    expect(yt.outliers.length).toBeGreaterThan(0);
    expect(yt.best).toEqual(yt.outliers[0]);

    const rows = await prisma.competitorPost.findMany({ where: { competitorId: yt.id }, orderBy: { publishedAt: 'desc' } });
    expect(rows).toHaveLength(30);
    expect(rows.every((p) => p.simulated && p.url === null && p.workspaceId === w.ws)).toBe(true);
    const med = median(rows.map((p) => p.views));
    expect(yt.medianViews).toBe(Math.round(med));
    for (const p of rows) expect(p.isOutlier).toBe(p.views >= OUTLIER_RATIO * med);
    const outs = rows.filter((p) => p.isOutlier && Date.now() - +p.publishedAt <= 30 * DAY);
    expect(outs.length).toBeGreaterThan(0);
    // Every recent outlier got a cached "why it worked" (simulated gateway answer = the rule-based note).
    for (const p of outs.slice(0, 5)) expect(p.why).toMatchObject({ by: 'ai', simulated: true, text: expect.any(String) });
    expect(yt.best!.ratio).toBeGreaterThanOrEqual(OUTLIER_RATIO);

    // The same account again is refused; a refresh reads the same posts (no duplicates) and keeps the notes.
    expect((await post(admin, `/clients/${w.clientId}/competitors`, { platform: 'youtube', handle: '@rivalroasters' })).status).toBe(409);
    const before = outs[0]!.why;
    const again = await post(admin, `/competitors/${yt.id}/refresh`);
    expect(again.status).toBe(200);
    expect(again.body.posts).toBe(30);
    expect((await prisma.competitorPost.findUniqueOrThrow({ where: { id: outs[0]!.id } })).why).toEqual(before);
  });

  it('Instagram in simulation: stored and shown as sample data; validation errors are field errors', async () => {
    const ig = await post(admin, `/clients/${w.clientId}/competitors`, { platform: 'instagram', handle: '@cafe.rival' });
    expect(ig.status).toBe(201);
    expect(ig.body).toMatchObject({ platform: 'instagram', simulated: true, status: 'active' });
    expect((await post(admin, `/clients/${w.clientId}/competitors`, { platform: 'tiktok', handle: '@x' })).status).toBe(400);
    expect((await post(admin, `/clients/${w.clientId}/competitors`, { platform: 'youtube', handle: '' })).status).toBe(400);
  });

  it('GET /clients/:id/radar: rising topics with a sparkline, and the competitor watch', async () => {
    const opp = await seedOpportunity(w.ws, w.clientId);
    const r = await admin.agent.get(`${API}/clients/${w.clientId}/radar`);
    expect(r.status).toBe(200);
    const v = r.body as RadarView;
    expect(v).toMatchObject({ clientId: w.clientId, projectId: w.projectId, simulated: true, pollEveryHours: 6 });
    const t = v.topics.find((x) => x.id === opp.id)!;
    expect(t).toMatchObject({ title: opp.title, sourcesLabel: 'Bean Times', upPct: 200, takenIdeaId: null, mentions: 6 });
    expect(t.points).toHaveLength(7);
    expect(t.points[6]).toBe(6);
    expect(t.url).toMatch(/^https:\/\/beans\.example\//);
    expect(v.competitors.map((c) => c.name)).toEqual(['Rival Roasters', '@cafe.rival']);
    expect(v.competitors[0]!.outliers.length).toBeGreaterThan(0);
    expect(v.competitors[0]!.postsThisWeek).toBeGreaterThanOrEqual(3);
  });

  it('Make our take from a topic → one ContentIdea in the project backlog (idempotent); the topic shows it', async () => {
    const opp = await prisma.intelOpportunity.findFirstOrThrow({ where: { clientId: w.clientId } });
    const r = await post(admin, '/radar/take', { opportunityId: opp.id });
    expect(r.status).toBe(201);
    const take = r.body as RadarTakeResult;
    expect(take).toMatchObject({ projectId: w.projectId, created: true });
    const idea = await prisma.contentIdea.findUniqueOrThrow({ where: { id: take.ideaId } });
    expect(idea).toMatchObject({ workspaceId: w.ws, projectId: w.projectId, rank: 1, format: 'explainer', sourceKey: `radar:opportunity:${opp.id}`, niche: 'specialty coffee' });
    expect(idea.angle).toMatch(/Not a copy/);
    expect(idea.source).toMatchObject({ kind: 'source', url: expect.stringMatching(/^https:\/\/beans\.example\//) });
    expect((await prisma.intelOpportunity.findUniqueOrThrow({ where: { id: opp.id } })).status).toBe('used');

    const again = await post(admin, '/radar/take', { opportunityId: opp.id });
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ ideaId: take.ideaId, created: false });
    expect(await prisma.contentIdea.count({ where: { sourceKey: `radar:opportunity:${opp.id}` } })).toBe(1);
    const v = (await admin.agent.get(`${API}/clients/${w.clientId}/radar`)).body as RadarView;
    expect(v.topics.find((x) => x.id === opp.id)!.takenIdeaId).toBe(take.ideaId);
    // The project's backlog (the existing Ideas list) has it.
    const backlog = await admin.agent.get(`${API}/projects/${w.projectId}/idea-backlog`);
    expect(backlog.status).toBe(200);
    expect(backlog.body.items.map((i: { id: string }) => i.id)).toContain(take.ideaId);
  });

  it('Make our take from an outlier → a ContentIdea that names the source as sample data, once', async () => {
    const best = yt.best!;
    const r = await post(admin, '/radar/take', { competitorPostId: best.id });
    expect(r.status).toBe(201);
    expect(r.body.created).toBe(true);
    const idea = await prisma.contentIdea.findUniqueOrThrow({ where: { id: r.body.ideaId } });
    expect(idea.hook).toMatch(/^Our take on "/);
    expect(idea.angle).toMatch(/never copy the video/);
    expect(idea.whyNow).toMatch(/^Outlier: \d+\.\d× their usual views/);
    expect(idea.source).toMatchObject({ kind: 'none', url: null, label: expect.stringContaining('(sample data)') });
    expect((await prisma.competitorPost.findUniqueOrThrow({ where: { id: best.id } })).takenIdeaId).toBe(idea.id);
    const again = await post(admin, '/radar/take', { competitorPostId: best.id });
    expect(again.body).toMatchObject({ ideaId: idea.id, created: false });
    const v = (await admin.agent.get(`${API}/clients/${w.clientId}/radar`)).body as RadarView;
    expect(v.competitors[0]!.outliers.find((o) => o.id === best.id)!.takenIdeaId).toBe(idea.id);
    // Both or neither source is refused.
    expect((await post(admin, '/radar/take', {})).status).toBe(400);
    expect((await post(admin, '/radar/take', { opportunityId: randomUUID(), competitorPostId: best.id })).status).toBe(400);
  });

  it('a client without a project: take is refused with a plain message', async () => {
    const bare = await workspace(false);
    const s = await member(bare.ws);
    const opp = await seedOpportunity(bare.ws, bare.clientId, 'Matcha at home');
    const r = await post(s, '/radar/take', { opportunityId: opp.id });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/Create a project for this client first/);
  });

  it('a read-only API key can read the radar but not change it', async () => {
    const k = await post(admin, '/api-keys', { name: 'radar reader', scopes: ['read'] });
    expect(k.status).toBe(201);
    const auth = { Authorization: `Bearer ${k.body.key}` };
    const http = () => request(app.getHttpServer());
    expect((await http().get(`${API}/clients/${w.clientId}/radar`).set(auth)).status).toBe(200);
    expect((await http().post(`${API}/clients/${w.clientId}/competitors`).set(auth).send({ platform: 'youtube', handle: '@x1' })).status).toBe(403);
    expect((await http().post(`${API}/competitors/${yt.id}/refresh`).set(auth)).status).toBe(403);
    expect((await http().delete(`${API}/competitors/${yt.id}`).set(auth)).status).toBe(403);
    expect((await http().post(`${API}/radar/take`).set(auth).send({ competitorPostId: yt.best!.id })).status).toBe(403);
  });

  it('another workspace sees and changes nothing', async () => {
    const other = await workspace();
    const s = await member(other.ws);
    expect((await s.agent.get(`${API}/clients/${w.clientId}/radar`)).status).toBe(404);
    expect((await post(s, `/clients/${w.clientId}/competitors`, { platform: 'youtube', handle: '@sneaky' })).status).toBe(404);
    expect((await post(s, `/competitors/${yt.id}/refresh`)).status).toBe(404);
    expect((await s.agent.delete(`${API}/competitors/${yt.id}`).set('X-CSRF-Token', s.csrf)).status).toBe(404);
    const opp = await prisma.intelOpportunity.findFirstOrThrow({ where: { clientId: w.clientId } });
    expect((await post(s, '/radar/take', { opportunityId: opp.id })).status).toBe(404);
    expect((await post(s, '/radar/take', { competitorPostId: yt.best!.id })).status).toBe(404);
    // Their own radar is empty.
    const mine = (await s.agent.get(`${API}/clients/${other.clientId}/radar`)).body as RadarView;
    expect(mine).toMatchObject({ topics: [], competitors: [], simulated: false });
  });

  it('the 6-hour job reads competitors that are due; removing a competitor removes its posts', async () => {
    await prisma.competitor.update({ where: { id: yt.id }, data: { lastPolledAt: new Date(Date.now() - 7 * 3600_000) } });
    const r = await radar.tick();
    expect(r.polled).toBeGreaterThanOrEqual(1);
    expect(+(await prisma.competitor.findUniqueOrThrow({ where: { id: yt.id } })).lastPolledAt!).toBeGreaterThan(Date.now() - 60_000);
    const del = await admin.agent.delete(`${API}/competitors/${yt.id}`).set('X-CSRF-Token', admin.csrf);
    expect(del.status).toBe(204);
    expect(await prisma.competitorPost.count({ where: { competitorId: yt.id } })).toBe(0);
    // Ideas already taken stay in the backlog.
    expect(await prisma.contentIdea.count({ where: { sourceKey: { startsWith: 'radar:post:' }, workspaceId: w.ws } })).toBe(1);
  });
});
