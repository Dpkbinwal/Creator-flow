/**
 * YouTube API Services Developer Policies III.E.4 (platform review readiness): statistics of a YouTube channel that is
 * disconnected, or needs reconnecting, are deleted once it has stayed so for 7 days (policy limit: 30). A channel that
 * is still connected, or reconnected in time, keeps them; other platforms keep theirs under the normal retention.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { AnalyticsService } from '../src/modules/analytics/internal/analytics.service';

const DAY = 86_400_000;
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
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

it('deletes the statistics of YouTube channels that stayed unauthorized past the grace, and nothing else', async () => {
  const ws = await prisma.workspace.create({ data: { name: 'Analytics retention' } });
  const client = await prisma.client.create({ data: { workspaceId: ws.id, name: 'DPK', timezone: 'UTC' } });
  const project = await prisma.project.create({ data: { workspaceId: ws.id, clientId: client.id, title: 'Retention', platforms: ['youtube', 'instagram'] } });
  const video = await prisma.video.findFirst({ where: { projectId: project.id } })
    ?? await prisma.video.create({ data: { workspaceId: ws.id, projectId: project.id, clientId: client.id, seq: 1 } });

  const withStats = async (platform: 'youtube' | 'instagram', status: string) => {
    const acc = await prisma.socialAccount.create({ data: { workspaceId: ws.id, clientId: client.id, platform, externalId: `ret-${randomUUID()}`, displayName: `${platform} ${status}`, scopes: [], simulated: true, status } });
    const mv = await prisma.mediaVersion.create({ data: { workspaceId: ws.id, projectId: project.id, videoId: video.id, version: Math.floor(Math.random() * 1e6) + 1, assetId: randomUUID(), sha256: 'c'.repeat(64), durationMs: 1, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
    const post = await prisma.post.create({ data: { workspaceId: ws.id, projectId: project.id, videoId: video.id, clientId: client.id, mediaVersionId: mv.id, accountId: acc.id, platform, status: 'published', externalPostId: `x_${randomUUID().slice(0, 8)}`, publishedAt: new Date(Date.now() - 3 * DAY) } });
    for (let d = 1; d <= 3; d++) {
      await prisma.analyticsSnapshot.create({ data: { workspaceId: ws.id, postId: post.id, day: new Date(new Date(Date.now() - d * DAY).toISOString().slice(0, 10)), views: 100 * d } });
    }
    return post.id;
  };
  const ytGone = await withStats('youtube', 'disconnected');
  const ytExpired = await withStats('youtube', 'needs_reconnect');
  const ytLive = await withStats('youtube', 'connected');
  const igGone = await withStats('instagram', 'disconnected');
  const count = (postId: string) => prisma.analyticsSnapshot.count({ where: { postId } });

  const analytics = app.get(AnalyticsService);
  // Within the 7-day grace nothing goes: a team can reconnect a channel by mistake disconnected.
  await analytics.purgeUnauthorizedYouTube(new Date(Date.now() + 6 * DAY));
  expect(await count(ytGone)).toBe(3);
  expect(await count(ytExpired)).toBe(3);

  // Past the grace: the unauthorized YouTube channels lose their statistics; the rest keep them.
  expect(await analytics.purgeUnauthorizedYouTube(new Date(Date.now() + 8 * DAY))).toBeGreaterThanOrEqual(6);
  expect(await count(ytGone)).toBe(0);
  expect(await count(ytExpired)).toBe(0);
  expect(await count(ytLive)).toBe(3);
  expect(await count(igGone)).toBe(3);
  // The posts themselves stay (they are CreatorFlow's own records of what was published).
  expect(await prisma.post.count({ where: { id: { in: [ytGone, ytExpired] } } })).toBe(2);
});
