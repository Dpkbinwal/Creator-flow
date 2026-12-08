/**
 * docs/29 Stage 7: monthly partitions and the swap drill.
 *  - The drill (scratch clone of step_events): convert by swap, writes land in the right month (or DEFAULT), a
 *    one-month query scans one partition, future months top up, whole old months drop, revert restores every row.
 *  - The real tables in the test database: step_events, audit_logs and analytics_snapshots convert while the app
 *    keeps writing and reading through Prisma (audit rows, run step events, analytics upserts keyed (post_id, day)),
 *    pruning removes expired months by DROP and trims the rest by row (never touching another partition's rows),
 *    and each converts back.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { convert, dropMonthsBefore, ensureFuture, isPartitioned, partitions, revert } from '../src/platform/partitions';
import { swapDrill } from '../src/platform/partition-drill';

let prisma: PrismaClient;
jest.setTimeout(180_000);
beforeAll(() => { prisma = new PrismaClient(); });
afterAll(async () => {
  // Never leave a converted table behind for the next suite.
  for (const t of ['step_events', 'audit_logs', 'analytics_snapshots']) if (await isPartitioned(prisma, t)) await revert(prisma, t);
  await prisma.$disconnect();
});

it('the swap drill passes end to end on a scratch clone', async () => {
  const r = await swapDrill(prisma);
  if (!r.ok) console.log(r.log.join('\n'));
  expect(r.ok).toBe(true);
  expect(r.log.join('\n')).toContain('revert kept all');
  expect(await isPartitioned(prisma, 'drill_step_events')).toBe(false);
  const left = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM pg_class WHERE relname LIKE 'drill_step_events%'`);
  expect(Number(left[0]!.n)).toBe(0);
});

it('real tables convert under the app, keep working through Prisma, prune by month, and convert back', async () => {
  const ws = await prisma.workspace.create({ data: { name: 'Partition drill' } });
  const user = await prisma.user.create({ data: { email: `part-${Date.now()}@test.local`, name: 'P', passwordHash: 'x' } });
  const client = await prisma.client.create({ data: { workspaceId: ws.id, name: 'Part client' } });
  const project = await prisma.project.create({ data: { workspaceId: ws.id, clientId: client.id, title: 'Part project', videoMode: 'cheap', platforms: ['youtube'], language: 'en' } });
  const video = await prisma.video.findFirst({ where: { projectId: project.id } })
    ?? await prisma.video.create({ data: { workspaceId: ws.id, projectId: project.id, clientId: client.id, seq: 1 } });
  const run = await prisma.workflowRun.create({ data: { workspaceId: ws.id, projectId: project.id, videoId: video.id, templateKey: 'custom', runMode: 'hybrid', videoMode: 'cheap', status: 'completed', createdBy: user.id } as never }) as { id: string };
  const account = await prisma.socialAccount.create({ data: { workspaceId: ws.id, clientId: client.id, platform: 'youtube', externalId: `part-${randomUUID()}`, displayName: 'Part channel', scopes: [], simulated: true } });
  const mv = await prisma.mediaVersion.create({ data: { workspaceId: ws.id, projectId: project.id, videoId: video.id, version: 1, assetId: randomUUID(), sha256: 'p'.repeat(64), durationMs: 1, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
  const post = await prisma.post.create({ data: { workspaceId: ws.id, projectId: project.id, videoId: video.id, clientId: client.id, mediaVersionId: mv.id, accountId: account.id, platform: 'youtube', status: 'published', externalPostId: `p_${randomUUID().slice(0, 8)}`, publishedAt: new Date() } });

  const now = new Date();
  const monthsAgo = (n: number, day = 3) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, day, 12));
  // History before the conversion: 4 months of events and audit rows, 3 days of analytics.
  for (let m = 3; m >= 0; m--) {
    await prisma.stepEvent.createMany({ data: Array.from({ length: 5 }, (_, i) => ({ runId: run.id, workspaceId: ws.id, type: 'log', message: `m${m} e${i}`, at: monthsAgo(m, 2 + i) })) });
    await prisma.auditLog.create({ data: { workspaceId: ws.id, actorKind: 'system', action: 'drill.before', at: monthsAgo(m) } });
  }
  for (const d of [3, 2, 1]) await prisma.analyticsSnapshot.create({ data: { workspaceId: ws.id, postId: post.id, day: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - d)), views: 10 * d } });
  const counts = async () => ({
    events: await prisma.stepEvent.count({ where: { runId: run.id } }),
    audit: await prisma.auditLog.count({ where: { workspaceId: ws.id } }),
    snaps: await prisma.analyticsSnapshot.count({ where: { postId: post.id } }),
  });
  const before = await counts();
  expect(before).toEqual({ events: 20, audit: 4, snaps: 3 });

  for (const t of ['step_events', 'audit_logs', 'analytics_snapshots']) {
    await convert(prisma, t);
    expect([t, await isPartitioned(prisma, t)]).toEqual([t, true]);
    expect((await ensureFuture(prisma, t)).length).toBe(0);
  }
  expect(await counts()).toEqual(before);

  // The app keeps writing and reading through Prisma.
  await prisma.stepEvent.create({ data: { runId: run.id, workspaceId: ws.id, type: 'log', message: 'after the swap' } });
  await prisma.auditLog.create({ data: { workspaceId: ws.id, actorKind: 'system', action: 'drill.after' } });
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  await prisma.analyticsSnapshot.upsert({ where: { postId_day: { postId: post.id, day: today } }, create: { workspaceId: ws.id, postId: post.id, day: today, views: 99 }, update: { views: 99 } });
  await prisma.analyticsSnapshot.upsert({ where: { postId_day: { postId: post.id, day: today } }, create: { workspaceId: ws.id, postId: post.id, day: today, views: 1 }, update: { views: 100 } });
  expect((await prisma.analyticsSnapshot.findUniqueOrThrow({ where: { postId_day: { postId: post.id, day: today } } })).views).toBe(100);
  expect(await prisma.stepEvent.findFirst({ where: { runId: run.id, message: 'after the swap' } })).not.toBeNull();
  expect(await counts()).toEqual({ events: 21, audit: 5, snaps: 4 });
  // The audit log stays append-only after the swap (its trigger was carried over to the partitioned table).
  await expect(prisma.$executeRawUnsafe(`UPDATE audit_logs SET action = 'tampered' WHERE workspace_id = $1::uuid`, ws.id)).rejects.toThrow();
  await expect(prisma.$executeRawUnsafe(`DELETE FROM audit_logs WHERE workspace_id = $1::uuid`, ws.id)).rejects.toThrow();
  // The FK to posts still cascades from the partitioned table.
  const thisMonth = (await partitions(prisma, 'step_events')).find((p) => p.from === new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10));
  expect(thisMonth).toBeDefined();

  // Retention by month: everything older than 2 months goes by DROP; row deletes trim inside the kept months only.
  const cutoff = monthsAgo(2, 15);
  const dropped = await dropMonthsBefore(prisma, 'step_events', cutoff);
  // Only months wholly before the cutoff go: month -3 (and any older ones). Month -2 straddles the cutoff and stays.
  expect(dropped.length).toBeGreaterThanOrEqual(1);
  const keptMonths = (await partitions(prisma, 'step_events')).map((p) => p.from);
  expect(keptMonths).toContain(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 10));
  expect(keptMonths).not.toContain(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1)).toISOString().slice(0, 10));
  expect(await prisma.stepEvent.count({ where: { runId: run.id } })).toBe(16);
  // The row delete trims month -2 (its events are on days 2–6, before the 15th) and touches no other partition.
  const trimmed = await prisma.$executeRawUnsafe(`DELETE FROM "step_events" WHERE (tableoid, ctid) IN (SELECT tableoid, ctid FROM "step_events" WHERE at < $1 LIMIT 1000)`, cutoff);
  expect(trimmed).toBeGreaterThanOrEqual(5);
  expect(await prisma.stepEvent.count({ where: { runId: run.id } })).toBe(11); // months -1 and 0 (5 + 5) + the new one

  // Deleting a post cascades into the partitioned analytics table.
  await prisma.post.delete({ where: { id: post.id } });
  expect(await prisma.analyticsSnapshot.count({ where: { postId: post.id } })).toBe(0);

  for (const t of ['step_events', 'audit_logs', 'analytics_snapshots']) {
    await revert(prisma, t);
    expect([t, await isPartitioned(prisma, t)]).toEqual([t, false]);
  }
  expect(await prisma.stepEvent.count({ where: { runId: run.id } })).toBe(11);
  expect(await prisma.auditLog.count({ where: { workspaceId: ws.id } })).toBe(5);
  // After the revert the FK is back on the plain table.
  const fk = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM pg_constraint WHERE conrelid = 'analytics_snapshots'::regclass AND contype = 'f'`);
  expect(Number(fk[0]!.n)).toBe(1);
});
