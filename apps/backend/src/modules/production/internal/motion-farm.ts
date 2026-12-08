// docs/29 §7 V2: Motion segments as queue work with checkpoints in object storage.
//
// With MOTION_SEGMENT_JOBS=true a scene's 150-frame segments are stored under scratch/motion/<inputHash>/ in the media
// bucket, and a Redis lease per segment says who is rendering it. The task that renders the scene (the coordinator)
// queues up to MOTION_HELPERS `motion.help` jobs on the render lane; any render worker that picks one up renders the
// segments nobody holds yet, stores them and stops. The coordinator renders too, so a scene never waits on a busy
// lane; it takes over a segment whose holder stopped renewing its lease, then fetches and joins all of them.
// A retry, on this node or another, reuses every stored segment. Short scenes (one segment) never queue helpers.
import { Injectable, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { config } from '../../../platform/config';
import { LaneJobs } from '../../../platform/lane-jobs';
import { logger } from '../../../platform/logger';
import { RedisService } from '../../../platform/platform.module';
import { QueueService } from '../../../platform/queues';
import { PeriodicJobs } from '../../../platform/scheduler';
import { MediaService } from '../../media/public';
import { motionInputHash, RenderService, SEGMENT_FRAMES, type SegmentStore, type SegmentStoreFor } from '../../render/public';

export const MOTION_HELP_JOB = 'motion.help';
const LEASE_MS = 30_000;

export interface MotionHelpJob { htmlAssetId: string; width: number; height: number; fps: number; durationS: number }

const segFile = (i: number) => `seg-${String(i).padStart(4, '0')}`;

@Injectable()
export class MotionFarm implements OnModuleInit {
  readonly stats = { helpersQueued: 0, helped: 0 };

  constructor(
    private readonly render: RenderService,
    private readonly media: MediaService,
    private readonly redis: RedisService,
    private readonly queues: QueueService,
    private readonly periodic: PeriodicJobs,
  ) {}

  get enabled(): boolean {
    return config.MOTION_SEGMENT_JOBS === 'true';
  }

  onModuleInit() {
    LaneJobs.register('render', MOTION_HELP_JOB, (data, signal) => this.help(data as MotionHelpJob, signal));
    if (this.enabled) this.periodic.every('render.scratch-sweep', 3_600_000, () => this.sweepScratch());
  }

  /** The shared checkpoint store for one render (object storage + Redis leases). */
  store: SegmentStoreFor = (inputHash: string): SegmentStore => {
    const prefix = `motion/${inputHash}`;
    const lease = (i: number) => `${config.QUEUE_PREFIX}:motion:lease:${inputHash}:${i}`;
    const token = randomBytes(8).toString('hex');
    return {
      done: async (i) => {
        const b = await this.media.getScratch(`${prefix}/${segFile(i)}.json`);
        return b ? (JSON.parse(b.toString('utf8')) as string[]) : null;
      },
      fetch: (i, file) => this.media.getScratchToFile(`${prefix}/${segFile(i)}.mp4`, file),
      save: async (i, file, hashes) => {
        await this.media.putScratchFile(`${prefix}/${segFile(i)}.mp4`, file, 'video/mp4');
        await this.media.putScratch(`${prefix}/${segFile(i)}.json`, Buffer.from(JSON.stringify(hashes)));
      },
      // Redis down: claim locally (every process renders everything it is asked; the store still dedupes the result).
      claim: async (i) => (await this.redis.set(lease(i), token, 'PX', LEASE_MS, 'NX').catch(() => 'OK')) === 'OK',
      renew: async (i) => {
        await this.redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end", 1, lease(i), token, LEASE_MS);
      },
      release: async (i) => {
        await this.redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, lease(i), token).catch(() => 0);
      },
      clear: async () => { await this.media.deleteScratch(`${prefix}/`); },
    };
  };

  /**
   * Renders one Motion scene. Off: the local checkpointed render. On: the shared render, with helper jobs queued for
   * scenes long enough to have more than one segment.
   */
  async renderScene(
    html: string,
    htmlAssetId: string | null,
    o: { width: number; height: number; fps: number; durationS: number; checkpointKey: string },
    signal: AbortSignal,
  ): Promise<{ mp4: Buffer; frames: number; resumedFromSegment: number; renderedHere?: number }> {
    if (!this.enabled || !htmlAssetId) return this.render.renderMotion(html, o, signal);
    const { n, inputHash } = motionInputHash(html, o);
    const segments = Math.ceil(n / SEGMENT_FRAMES);
    const helpers = Math.min(config.MOTION_HELPERS, segments - 1);
    if (helpers > 0) {
      const run = randomBytes(4).toString('hex');
      const data: MotionHelpJob = { htmlAssetId, width: o.width, height: o.height, fps: o.fps, durationS: o.durationS };
      await this.queues.queue('render').addBulk(Array.from({ length: helpers }, (_, k) => ({
        name: MOTION_HELP_JOB,
        data,
        // A helper that finds nothing free returns at once, so extra helpers from a retry cost one quick job each.
        opts: { jobId: `motion-help-${inputHash.slice(0, 16)}-${run}-${k}`, attempts: 1, removeOnComplete: 100, removeOnFail: 100 },
      }))).catch((e) => logger.warn({ err: (e as Error).message }, 'could not queue Motion render helpers; rendering alone'));
      this.stats.helpersQueued += helpers;
    }
    const out = await this.render.renderMotionShared(html, { width: o.width, height: o.height, fps: o.fps, durationS: o.durationS, store: this.store, join: true }, signal);
    if (!('mp4' in out)) throw new Error('Motion coordinator returned no video');
    return out;
  }

  /** A `motion.help` job: render whatever segments of that scene are still free, then stop. */
  async help(job: MotionHelpJob, signal: AbortSignal): Promise<{ helped: number }> {
    const html = (await this.media.getBuffer(job.htmlAssetId)).toString('utf8');
    const out = await this.render.renderMotionShared(html, { ...job, store: this.store, join: false }, signal);
    const helped = 'helped' in out ? out.helped : 0;
    this.stats.helped += helped;
    return { helped };
  }

  /** Scratch segments left by renders that never joined (a coordinator that died for good). */
  async sweepScratch(olderThanH = config.RENDER_CHECKPOINT_TTL_H): Promise<number> {
    return this.media.deleteScratch('motion/', new Date(Date.now() - olderThanH * 3_600_000));
  }
}

