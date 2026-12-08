/**
 * docs/29 §7 V2: Motion segments as shared work with checkpoints in object storage.
 *  - The shared render gives the same frames, bit for bit, as the single-process render.
 *  - A helper (another render worker) renders the free segments and stores them; the coordinator then renders nothing
 *    itself, only fetches and joins, and reports the resume point.
 *  - A segment held by a process that died (its lease is never renewed) is taken over once the lease lapses.
 *  - Joined renders leave no scratch objects behind; leases are released.
 *  - With MOTION_SEGMENT_JOBS on, a scene's render queues `motion.help` jobs on the render lane and the lane worker
 *    runs them through the lane-job registry.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { AppModule } from '../src/app.module';
import { MediaService } from '../src/modules/media/public';
import { MotionFarm, MOTION_HELP_JOB } from '../src/modules/production/internal/motion-farm';
import { motionInputHash, RenderService } from '../src/modules/render/public';
import { config } from '../src/platform/config';
import { LaneJobs } from '../src/platform/lane-jobs';
import { PrismaService, RedisService } from '../src/platform/platform.module';
import { QueueService } from '../src/platform/queues';

let app: INestApplication;
jest.setTimeout(240_000);
const W = 270, H = 480, FPS = 30;
const sig = () => new AbortController().signal;

/** A deterministic Motion scene of D seconds; `tag` makes each test's input hash unique. */
const scene = (D: number, tag: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: #0F172A; }
  #dot { position: absolute; width: 60px; height: 60px; border-radius: 30px; background: #F59E0B; }
  #bar { position: absolute; left: 20px; bottom: 40px; height: 12px; background: #6366F1; }
  #t { position: absolute; left: 20px; top: 20px; color: #F8FAFC; font: 700 20px Arial, sans-serif; }
</style></head><body><div id="dot"></div><div id="bar"></div><div id="t">${tag}</div><script>
  const D = ${D};
  function seek(t) {
    document.getElementById('dot').style.transform = 'translate(' + (100 + 80 * Math.sin(t * 2)) + 'px,' + (200 + 120 * Math.cos(t * 1.3)) + 'px)';
    document.getElementById('bar').style.width = (230 * t / D) + 'px';
  }
  window.__cf = { duration: D, fps: 30, seek, ready: Promise.resolve(seek(0)) };
</script></body></html>`;

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
afterAll(async () => {
  (config as { MOTION_SEGMENT_JOBS: string }).MOTION_SEGMENT_JOBS = 'false';
  await app?.close();
});

const segmentsLeft = async (html: string, durationS: number) => {
  const { inputHash } = motionInputHash(html, { width: W, height: H, fps: FPS, durationS });
  const store = app.get(MotionFarm).store(inputHash, 3);
  return (await Promise.all([0, 1, 2].map((i) => store.done(i)))).filter(Boolean).length;
};

it('the shared render matches the single-process render frame for frame, and cleans up', async () => {
  const html = scene(11, `eq-${randomUUID().slice(0, 6)}`); // 330 frames = 3 segments
  const render = app.get(RenderService);
  const farm = app.get(MotionFarm);
  const local = await render.renderMotion(html, { width: W, height: H, fps: FPS, durationS: 11, checkpointKey: `farm-eq-${Date.now()}`, frameHashes: true }, sig());
  const shared = await render.renderMotionShared(html, { width: W, height: H, fps: FPS, durationS: 11, store: farm.store, join: true, frameHashes: true }, sig());
  if (!('mp4' in shared)) throw new Error('no join');
  expect(shared.frames).toBe(330);
  expect(shared.renderedHere).toBe(3);
  expect(shared.frameHashes).toEqual(local.frameHashes);
  expect(await segmentsLeft(html, 11)).toBe(0); // scratch removed after the join
});

it('a helper renders the free segments; the coordinator only fetches and joins', async () => {
  const html = scene(11, `help-${randomUUID().slice(0, 6)}`);
  const render = app.get(RenderService);
  const farm = app.get(MotionFarm);
  const helper = await render.renderMotionShared(html, { width: W, height: H, fps: FPS, durationS: 11, store: farm.store, join: false }, sig());
  expect(helper).toEqual({ helped: 3 });
  expect(await segmentsLeft(html, 11)).toBe(3);
  const coord = await render.renderMotionShared(html, { width: W, height: H, fps: FPS, durationS: 11, store: farm.store, join: true, frameHashes: true }, sig());
  if (!('mp4' in coord)) throw new Error('no join');
  expect(coord.renderedHere).toBe(0);
  expect(coord.resumedFromSegment).toBe(3);
  expect(coord.frameHashes).toHaveLength(330);
  expect(coord.mp4.length).toBeGreaterThan(1000);
});

it('takes over a segment whose holder died (lease never renewed)', async () => {
  const html = scene(11, `lease-${randomUUID().slice(0, 6)}`);
  const { inputHash } = motionInputHash(html, { width: W, height: H, fps: FPS, durationS: 11 });
  const redis = app.get(RedisService);
  // A "dead" worker holds segment 1 with a 2.5 s lease and never renews it.
  await redis.set(`${config.QUEUE_PREFIX}:motion:lease:${inputHash}:1`, 'dead-worker', 'PX', 2500);
  const t0 = Date.now();
  const out = await app.get(RenderService).renderMotionShared(html, { width: W, height: H, fps: FPS, durationS: 11, store: app.get(MotionFarm).store, join: true }, sig());
  if (!('mp4' in out)) throw new Error('no join');
  expect(out.renderedHere).toBe(3);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(2000); // it waited for the lease, then rendered segment 1 itself
  for (const i of [0, 1, 2]) expect(await redis.get(`${config.QUEUE_PREFIX}:motion:lease:${inputHash}:${i}`)).toBeNull();
});

it('with MOTION_SEGMENT_JOBS on, a scene queues motion.help jobs that the render lane runs', async () => {
  expect(LaneJobs.get('render', MOTION_HELP_JOB)).toBeDefined();
  expect(LaneJobs.get('ai-cloud', MOTION_HELP_JOB)).toBeUndefined();
  expect(() => LaneJobs.register('render', 'step.execute', async () => 0)).toThrow(/reserved/);
  (config as { MOTION_SEGMENT_JOBS: string }).MOTION_SEGMENT_JOBS = 'true';
  const farm = app.get(MotionFarm);
  const html = scene(16, `jobs-${randomUUID().slice(0, 6)}`); // 480 frames = 4 segments → 2 helpers
  const ws = await app.get(PrismaService).workspace.create({ data: { name: 'Motion farm' } });
  const asset = await app.get(MediaService).put({ workspaceId: ws.id, kind: 'motion_html', body: Buffer.from(html), mime: 'text/html', idempotencyKey: `farm-${randomUUID()}` });
  const queued0 = farm.stats.helpersQueued;
  const out = await farm.renderScene(html, asset.id, { width: W, height: H, fps: FPS, durationS: 16, checkpointKey: 'unused' }, sig());
  expect(out.frames).toBe(480);
  expect(farm.stats.helpersQueued - queued0).toBe(2);
  // The helper jobs ran on the render lane (whatever they found left to do) and finished.
  const q = app.get(QueueService).queue('render');
  let done = 0;
  for (let i = 0; i < 100 && done < 2; i++) {
    const jobs = await q.getJobs(['completed', 'failed'], 0, 50);
    done = jobs.filter((j) => j.name === MOTION_HELP_JOB && (j.data as { htmlAssetId: string }).htmlAssetId === asset.id).length;
    if (done < 2) await new Promise((r) => setTimeout(r, 200));
  }
  expect(done).toBe(2);
  const failed = (await q.getJobs(['failed'], 0, 50)).filter((j) => j.name === MOTION_HELP_JOB && (j.data as { htmlAssetId: string }).htmlAssetId === asset.id);
  expect(failed.map((j) => j.failedReason)).toEqual([]);
});
