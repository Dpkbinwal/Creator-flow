/**
 * Phase 8 — analytics: daily pulls of lifetime totals per published post (30 days, idempotent upsert), backfill after
 * downtime, summary KPIs vs the previous period, daily series per platform, top content, campaigns with cost per view
 * (FR-ANL-03), CSV export, per-post analytics, admin-only Sync now, and tenant isolation. Published posts are seeded
 * directly (publishing itself is covered by phase7.spec) so their publish dates can be days in the past.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { encryptSecret } from '../src/platform/crypto';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.88.${ipSeq++}`;
jest.setTimeout(120_000);
const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function workspace(key: string, role: 'admin' | 'editor' = 'admin', workspaceId?: string): Promise<Session> {
  const wsId = workspaceId ?? (await prisma.workspace.create({ data: { name: `Ana ${key}` } })).id;
  const user = await prisma.user.create({ data: { email: `a-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Ana', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: wsId, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const post = (s: Session, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

/** A post from earlier TODAY (UTC): 0.1 day ago, or half the time since UTC midnight when the day has just begun. */
const freshDaysAgo = () => Math.min(0.1, ((Date.now() % DAY) / 2) / DAY);
/** A published post as the publish worker would leave it, plus the simulated platform's own record. */
async function seedPost(s: Session, o: { projectId: string; clientId: string; accountId: string; externalAccount: string; platform: 'youtube' | 'instagram'; daysAgo: number; title: string }) {
  const publishedAt = new Date(Date.now() - o.daysAgo * DAY);
  const externalId = `${o.platform === 'youtube' ? 'yt' : 'ig'}_${randomUUID().slice(0, 8)}`;
  await prisma.simPlatformPost.create({ data: { platform: o.platform, accountExternalId: o.externalAccount, containerId: `c_${randomUUID()}`, externalId, tag: 'cf:test', title: o.title, status: 'published', publishedAt } });
  return prisma.post.create({
    data: {
      workspaceId: s.workspaceId, projectId: o.projectId, videoId: await videoOf(prisma, o.projectId), clientId: o.clientId, mediaVersionId: randomUUID(), accountId: o.accountId, platform: o.platform, title: o.title, caption: 'caption',
      status: 'published', externalPostId: externalId, permalink: `http://localhost:3000/api/v1/sim-platform/${o.platform}/${externalId}`, publishedAt, publishAt: publishedAt,
    },
  });
}
async function account(s: Session, clientId: string, platform: 'youtube' | 'instagram') {
  const externalId = `sim-${platform}-${randomUUID().slice(0, 8)}`;
  const a = await prisma.socialAccount.create({
    data: { workspaceId: s.workspaceId, clientId, platform, externalId, displayName: `${platform} acct`, accessTokenEnc: encryptSecret('sim-at-x'), refreshTokenEnc: encryptSecret('sim-rt-x'), expiresAt: new Date(Date.now() + 3600_000), scopes: [], simulated: true },
  });
  return { id: a.id, externalId };
}

let s: Session;
let editor: Session;
let other: Session;
let projectA: string;
let projectB: string;
let posts: { id: string }[] = [];

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  s = await workspace('main');
  editor = await workspace('ed', 'editor', s.workspaceId);
  other = await workspace('other');
  const client = await prisma.client.create({ data: { workspaceId: s.workspaceId, name: 'Brewline', defaultPlatforms: ['youtube', 'instagram'] } });
  const mk = (title: string) => prisma.project.create({ data: { workspaceId: s.workspaceId, clientId: client.id, title, platforms: ['youtube', 'instagram'], videoMode: 'cheap' } });
  const [pa, pb] = await Promise.all([mk('Cafe tools'), mk('Winter menu')]);
  projectA = pa.id; projectB = pb.id;
  // Project A cost $0.50 to make (FR-ANL-03); B cost nothing.
  await prisma.workflowRun.create({ data: { workspaceId: s.workspaceId, projectId: projectA, videoId: await videoOf(prisma, projectA), templateKey: 'full', runMode: 'hybrid', videoMode: 'cheap', status: 'completed', createdBy: s.userId, costActual: new Prisma.Decimal(0.5) } });
  const yt = await account(s, client.id, 'youtube');
  const ig = await account(s, client.id, 'instagram');
  posts = [
    await seedPost(s, { projectId: projectA, clientId: client.id, accountId: yt.id, externalAccount: yt.externalId, platform: 'youtube', daysAgo: 12, title: 'Five AI tools' }),
    await seedPost(s, { projectId: projectA, clientId: client.id, accountId: ig.id, externalAccount: ig.externalId, platform: 'instagram', daysAgo: 12, title: 'Five AI tools' }),
    await seedPost(s, { projectId: projectB, clientId: client.id, accountId: yt.id, externalAccount: yt.externalId, platform: 'youtube', daysAgo: 40, title: 'Old winter menu' }),
    await seedPost(s, { projectId: projectB, clientId: client.id, accountId: ig.id, externalAccount: ig.externalId, platform: 'instagram', daysAgo: freshDaysAgo(), title: 'Fresh post' }),
  ];
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('FR-ANL-01: daily pull', () => {
  it('before any pull: the summary says data appears the day after publishing', async () => {
    const r = await get(s, '/analytics/summary?range=30');
    expect(r.status).toBe(200);
    expect(r.body.coverage).toMatchObject({ trackedPosts: 4, lastPulledDay: null, pendingFirstPull: 4 });
    expect(r.body.coverage.note).toMatch(/day after publishing/);
    expect(r.body.series.every((x: { points: { views: number }[] }) => x.points.every((p) => p.views === 0))).toBe(true);
  });

  it('Sync now backfills every finished day since publishing (≤ 30 days) plus today; editors may not sync', async () => {
    expect((await post(editor, '/analytics/pull')).status).toBe(403);
    const r = await post(s, '/analytics/pull');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ day: day(0), posts: 3 }); // the 40-day-old post is past its 30-day window
    const n = (id: string) => prisma.analyticsSnapshot.count({ where: { postId: id } });
    expect(await n(posts[0]!.id)).toBe(13); // publish day … today
    expect(await n(posts[2]!.id)).toBe(0);
    expect(await n(posts[3]!.id)).toBe(1);
    const days = (await prisma.analyticsSnapshot.findMany({ where: { postId: posts[0]!.id }, orderBy: { day: 'asc' } })).map((x) => x.views);
    for (let i = 1; i < days.length; i++) expect(days[i]!).toBeGreaterThanOrEqual(days[i - 1]!); // lifetime totals only grow
    expect(days.at(-1)!).toBeGreaterThan(0);
  });

  it('re-running the pull does not duplicate data (idempotent upsert per post per day)', async () => {
    const before = await prisma.analyticsSnapshot.count({ where: { workspaceId: s.workspaceId } });
    const snap = await prisma.analyticsSnapshot.findFirstOrThrow({ where: { postId: posts[0]!.id, day: new Date(`${day(-3)}T00:00:00Z`) } });
    await post(s, '/analytics/pull');
    await post(s, '/analytics/pull', { day: day(-3) });
    expect(await prisma.analyticsSnapshot.count({ where: { workspaceId: s.workspaceId } })).toBe(before);
    const again = await prisma.analyticsSnapshot.findFirstOrThrow({ where: { id: snap.id } });
    expect(again.views).toBe(snap.views); // a finished day pulls the same numbers again
    expect((await post(s, '/analytics/pull', { day: day(1) })).status).toBe(400);
  });

  it('a gap after downtime is backfilled by the next pull', async () => {
    await prisma.analyticsSnapshot.deleteMany({ where: { postId: posts[1]!.id, day: { in: [new Date(`${day(-5)}T00:00:00Z`), new Date(`${day(-4)}T00:00:00Z`)] } } });
    await post(s, '/analytics/pull');
    expect(await prisma.analyticsSnapshot.count({ where: { postId: posts[1]!.id } })).toBe(13);
  });
});

describe('FR-ANL-02: summary, series, top content, campaigns, export', () => {
  it('KPIs equal the sum of daily new numbers; the series covers every day; top content is ordered by views', async () => {
    const r = (await get(s, '/analytics/summary?range=7')).body;
    expect(r).toMatchObject({ range: 7, from: day(-6), to: day(0) });
    const views = r.kpis.find((k: { key: string }) => k.key === 'views');
    const seriesViews = r.series.reduce((sum: number, x: { points: { views: number }[] }) => sum + x.points.reduce((a, p) => a + p.views, 0), 0);
    expect(views.value).toBe(seriesViews);
    expect(views.previous).toBeGreaterThan(0); // days −13 … −7 had data for the 12-day-old posts
    expect(r.series.map((x: { platform: string }) => x.platform)).toEqual(['instagram', 'youtube']);
    expect(r.series[0].points).toHaveLength(7);
    // Lifetime check: snapshots on the last day minus the day before the range = the 7-day views.
    const snaps = await prisma.analyticsSnapshot.findMany({ where: { workspaceId: s.workspaceId } });
    const at = (id: string, d: string) => snaps.find((x) => x.postId === id && x.day.toISOString().slice(0, 10) === d)?.views ?? 0;
    const expected = posts.reduce((sum, p) => sum + at(p.id, day(0)) - at(p.id, day(-7)), 0);
    expect(views.value).toBe(expected);
    const er = r.kpis.find((k: { key: string }) => k.key === 'engagementRate').value;
    expect(er).toBeGreaterThan(0);
    expect(er).toBeLessThan(0.2);
    const top = r.top as { totals: { views: number } }[];
    expect(top.length).toBe(3);
    for (let i = 1; i < top.length; i++) expect(top[i - 1]!.totals.views).toBeGreaterThanOrEqual(top[i]!.totals.views);
    expect(r.coverage).toMatchObject({ trackedPosts: 4, pendingFirstPull: 1, lastPulledDay: day(0) });
  });

  it('campaigns carry cost and views per $ (FR-ANL-03); filters narrow the data', async () => {
    const r = (await get(s, '/analytics/summary?range=30')).body;
    const a = r.campaigns.find((c: { projectId: string }) => c.projectId === projectA);
    expect(a.costUsd).toBe(0.5);
    expect(a.viewsPerUsd).toBeCloseTo(a.views / 0.5, 1);
    expect(r.campaigns.find((c: { projectId: string }) => c.projectId === projectB).viewsPerUsd).toBeNull();
    const yt = (await get(s, '/analytics/summary?range=30&platform=youtube')).body;
    expect(yt.series.map((x: { platform: string }) => x.platform)).toEqual(['youtube']);
    expect((await get(s, `/analytics/summary?range=30&projectId=${projectA}`)).body.campaigns).toHaveLength(1);
    expect((await get(s, '/analytics/summary?range=14')).status).toBe(400);
  });

  it('per-post and per-project analytics; CSV export is a table of post × day', async () => {
    const p = (await get(s, `/posts/${posts[0]!.id}/analytics`)).body;
    expect(p.days).toHaveLength(13);
    expect(p.trackingUntil).toBe(new Date(new Date(p.publishedAt).getTime() + 30 * DAY).toISOString().slice(0, 10));
    expect(p.days[0].retention).toHaveLength(10);
    const pr = (await get(s, `/projects/${projectA}/analytics`)).body;
    expect(pr.costUsd).toBe(0.5);
    expect(pr.posts).toHaveLength(2);
    expect(pr.views).toBe(pr.posts.reduce((x: number, y: { totals: { views: number } }) => x + y.totals.views, 0));
    expect(pr.costPer1kViews).toBeCloseTo((0.5 / pr.views) * 1000, 3);
    const csv = await get(s, '/analytics/export.csv?range=7');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = csv.text.trim().split('\n');
    expect(lines[0]).toBe('day,post_id,platform,external_id,title,views,likes,comments,shares,watch_time_s,permalink');
    expect(lines.length).toBe(1 + 7 + 7 + 1); // two posts × 7 days + the fresh post's one day
    const dash = (await get(s, '/dashboard')).body;
    expect(dash.views.last30).toBe((await get(s, '/analytics/summary?range=30')).body.kpis[0].value);
  });

  it('tenant isolation', async () => {
    expect((await get(other, '/analytics/summary?range=30')).body.coverage.trackedPosts).toBe(0);
    expect((await get(other, `/posts/${posts[0]!.id}/analytics`)).status).toBe(404);
    expect((await get(other, `/projects/${projectA}/analytics`)).status).toBe(404);
    expect((await get(other, '/analytics/export.csv?range=30')).text.trim().split('\n')).toHaveLength(1);
    const r = await post(other, '/analytics/pull');
    expect(r.body.posts).toBe(0);
  });
});
