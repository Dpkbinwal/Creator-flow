/**
 * docs/29 Stage 2 batch 4: one scheduler for every periodic job (B10, §4.2) and pruning (§4.3).
 * - Every singleton loop is a BullMQ Job Scheduler on the `system` queue: one run per tick across replicas.
 * - A run never overlaps itself (Redis lease), even when two "replicas" (two PeriodicJobs) register the same job.
 * - The prune job deletes only rows past each table's retention, in batches.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { PeriodicJobs } from '../src/platform/scheduler';
import { QueueService } from '../src/platform/queues';
import { PruneService } from '../src/modules/ops/internal/prune.service';

let app: INestApplication;
let prisma: PrismaClient;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

describe('one scheduler (B10)', () => {
  it('every singleton loop is registered as a job scheduler on the system queue', async () => {
    const names = app.get(PeriodicJobs).names();
    for (const n of ['analytics.catch-up', 'approval.reminders', 'billing.tick', 'lifecycle.tick', 'alerts.scan', 'alerts.deliver', 'backups.scheduled', 'schedule.tick']) {
      expect(names).toContain(n);
    }
    // Test mode keeps the destructive ones manual (tests call them directly).
    expect(names).not.toContain('ops.prune');
    const q = app.get(QueueService).queue('system');
    let ids: string[] = [];
    for (let i = 0; i < 40 && !ids.includes('backups.scheduled'); i++) {
      ids = (await q.getJobSchedulers()).map((s) => s.key);
      await sleep(100);
    }
    expect(ids).toEqual(expect.arrayContaining(['alerts.scan', 'backups.scheduled', 'billing.tick']));
  });

  it('two replicas registering the same job: it runs once per tick and never overlaps itself', async () => {
    const a = new PeriodicJobs();
    const b = new PeriodicJobs();
    let runs = 0;
    let active = 0;
    let maxActive = 0;
    const job = async () => {
      runs++; active++; maxActive = Math.max(maxActive, active);
      await sleep(120);
      active--;
    };
    const name = `test.once.${randomUUID().slice(0, 8)}`;
    a.every(name, 400, job);
    b.every(name, 400, job);
    await sleep(3000);
    await Promise.all([a.onModuleDestroy(), b.onModuleDestroy()]);
    await app.get(QueueService).queue('system').removeJobScheduler(name);
    expect(maxActive).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(3);
    expect(runs).toBeLessThanOrEqual(10); // one per 400 ms tick (≈ 8), not one per replica per tick (≈ 16)
  });

  it('a manual run while the job is running is skipped (lease)', async () => {
    const p = new PeriodicJobs();
    let runs = 0;
    const name = `test.lease.${randomUUID().slice(0, 8)}`;
    p.every(name, 3_600_000, async () => { runs++; await sleep(500); });
    await sleep(200); // let the scheduler's first job finish or start
    const before = runs;
    const [x, y] = await Promise.all([p.run(name), p.run(name)]);
    await p.onModuleDestroy();
    await app.get(QueueService).queue('system').removeJobScheduler(name);
    expect([x, y].filter(Boolean).length).toBeLessThanOrEqual(1);
    expect(runs - before).toBeLessThanOrEqual(1);
  });
});

describe('pruning (§4.3)', () => {
  it('deletes only rows past their retention', async () => {
    // Rows dated in 2000, pruned "as of" mid-2000, so nothing else in the shared database is touched.
    const now = new Date('2000-06-01T00:00:00Z');
    const old = new Date('2000-01-01T00:00:00Z');
    const recent = new Date('2000-05-31T12:00:00Z');
    const ids = [randomUUID(), randomUUID()];
    await prisma.outboxEvent.createMany({ data: [
      { id: ids[0]!, queue: 'orchestration', name: 'x', payload: {}, createdAt: old, sentAt: old }, // sent long ago → pruned
      { id: ids[1]!, queue: 'orchestration', name: 'x', payload: {}, createdAt: recent, sentAt: recent }, // sent recently → kept
    ] });
    const tag = `prune-${randomUUID().slice(0, 8)}`;
    await prisma.simPlatformPost.createMany({ data: [
      { platform: 'youtube', accountExternalId: tag, containerId: `${tag}-old`, tag, createdAt: old },
      { platform: 'youtube', accountExternalId: tag, containerId: `${tag}-new`, tag, createdAt: recent },
    ] });
    const r = await app.get(PruneService).runOnce(now);
    expect(r.outbox_events).toBeGreaterThanOrEqual(1);
    expect((await prisma.outboxEvent.findMany({ where: { id: { in: ids } } })).map((e) => e.id).sort()).toEqual([ids[1]]);
    expect((await prisma.simPlatformPost.findMany({ where: { tag } })).map((p) => p.containerId)).toEqual([`${tag}-new`]);
    await prisma.outboxEvent.deleteMany({ where: { id: { in: ids } } });
    await prisma.simPlatformPost.deleteMany({ where: { tag } });
  });
});
