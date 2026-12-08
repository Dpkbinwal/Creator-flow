/**
 * FR-ANL-01: "Sync now" while the nightly catch-up is running (it starts 5 s after every worker boots) must still pull.
 * It used to return 0 at once and leave the workspace with only the days the nightly run had reached so far; it now
 * waits for that run and then fills every missing day. A second nightly tick during a run is still skipped.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AppModule } from '../src/app.module';
import { AnalyticsService } from '../src/modules/analytics/internal/analytics.service';
import { encryptSecret } from '../src/platform/crypto';

const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(120_000);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

async function publishedPost(daysAgo: number) {
  const ws = await prisma.workspace.create({ data: { name: 'Sync during catch-up' } });
  const client = await prisma.client.create({ data: { workspaceId: ws.id, name: 'C', timezone: 'UTC' } });
  const project = await prisma.project.create({ data: { workspaceId: ws.id, clientId: client.id, title: 'P', platforms: ['youtube'] } });
  const video = await prisma.video.findFirst({ where: { projectId: project.id } })
    ?? await prisma.video.create({ data: { workspaceId: ws.id, projectId: project.id, clientId: client.id, seq: 1 } });
  const acc = await prisma.socialAccount.create({ data: { workspaceId: ws.id, clientId: client.id, platform: 'youtube', externalId: `sync-${randomUUID()}`, displayName: 'Ch', accessTokenEnc: encryptSecret('sim-at-x'), refreshTokenEnc: encryptSecret('sim-rt-x'), expiresAt: new Date(Date.now() + 3600_000), scopes: [], simulated: true, status: 'connected' } });
  const mv = await prisma.mediaVersion.create({ data: { workspaceId: ws.id, projectId: project.id, videoId: video.id, version: 1, assetId: randomUUID(), sha256: 's'.repeat(64), durationMs: 1, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
  const externalId = `s_${randomUUID().slice(0, 8)}`;
  const publishedAt = new Date(Date.now() - daysAgo * DAY);
  // The simulated platform's own copy of the post (its metrics come from there).
  await prisma.simPlatformPost.create({ data: { platform: 'youtube', accountExternalId: acc.externalId, containerId: `c_${randomUUID()}`, externalId, tag: 'cf:test', title: 'T', status: 'published', publishedAt } });
  const post = await prisma.post.create({ data: { workspaceId: ws.id, projectId: project.id, videoId: video.id, clientId: client.id, mediaVersionId: mv.id, accountId: acc.id, platform: 'youtube', status: 'published', externalPostId: externalId, publishedAt } });
  return { ws: ws.id, post: post.id };
}

it('a workspace sync during the nightly catch-up waits for it, then has every finished day', async () => {
  const a = await publishedPost(12);
  const analytics = app.get(AnalyticsService);
  const nightly = analytics.catchUp(); // all workspaces, like the run 5 s after boot
  const secondTick = await analytics.catchUp(); // another nightly tick during the run: skipped
  expect(secondTick).toEqual({ snapshots: 0 });
  await analytics.catchUp(a.ws); // "Sync now"
  // Publish day … yesterday: 12 finished days, whoever pulled them.
  expect(await prisma.analyticsSnapshot.count({ where: { postId: a.post } })).toBe(12);
  await nightly;
});
