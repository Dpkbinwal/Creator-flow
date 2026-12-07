import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Job, QueueEvents, Worker } from 'bullmq';
import { config, servesQueue } from './config';
import { AppError } from './errors';
import { logger } from './logger';
import { bullRedis, QueueService } from './queues';

type Handler = (data: never) => Promise<unknown>;
type Outcome = { ok: true; value: unknown } | { ok: false; status: number; code: string; message: string; details?: unknown };

/**
 * docs/29 §4 (Stage 2 exit: "no HTTP request makes an AI call"). AI work a person is waiting for (regenerate a scene,
 * re-voice a line, a voice preview) runs on a worker's `interactive` lane, not in the API process: the API enqueues the
 * job, waits for its outcome and answers with it, so the HTTP contract is unchanged. A separate lane keeps these
 * seconds-long actions from queueing behind bulk pipeline work, and lets API pods stay small (no TTS on API CPUs).
 *
 * Handlers return a JSON-serialisable value; an AppError thrown on the worker comes back as the same AppError (status,
 * code, message, details). One attempt only: the person retries, so an AI call is never silently made twice.
 */
@Injectable()
export class InteractiveJobs implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly handlers = new Map<string, Handler>();
  private worker?: Worker;
  private events?: QueueEvents;
  private eventsReady?: Promise<void>;

  constructor(private readonly queues: QueueService) {}

  /** Registers a handler (call from onModuleInit in every process; only workers serving the lane execute it). */
  register<T>(name: string, fn: (data: T) => Promise<unknown>) {
    if (this.handlers.has(name)) throw new Error(`Interactive job "${name}" registered twice`);
    this.handlers.set(name, fn as Handler);
  }

  onApplicationBootstrap() {
    if (!servesQueue('interactive')) return;
    this.worker = new Worker('interactive', (job: Job) => this.execute(job), {
      connection: bullRedis(), prefix: config.QUEUE_PREFIX, concurrency: config.INTERACTIVE_CONCURRENCY,
      lockDuration: Math.max(config.WORKER_LOCK_MS, 30_000),
    });
    this.worker.on('error', (e) => logger.warn({ err: e.message }, 'interactive worker error'));
  }

  async onModuleDestroy() {
    await this.worker?.close().catch(() => {});
    await this.events?.close().catch(() => {});
  }

  private async execute(job: Job): Promise<Outcome> {
    const fn = this.handlers.get(job.name);
    if (!fn) return { ok: false, status: 500, code: 'INTERNAL', message: `No handler for ${job.name}` };
    try {
      return { ok: true, value: await fn(job.data as never) };
    } catch (e) {
      if (e instanceof AppError) return { ok: false, status: e.status, code: e.code, message: e.message, details: e.details };
      logger.error({ err: (e as Error).message, job: job.name }, 'interactive job failed');
      return { ok: false, status: 500, code: 'INTERNAL', message: 'Something went wrong. Try again.' };
    }
  }

  private async queueEvents() {
    if (!this.events) {
      this.events = new QueueEvents('interactive', { connection: bullRedis(), prefix: config.QUEUE_PREFIX });
      this.events.on('error', () => {});
      this.eventsReady = this.events.waitUntilReady().then(() => undefined);
    }
    await this.eventsReady;
    return this.events;
  }

  /** Runs `name` on a worker and returns its value (or rethrows its AppError). */
  async run<T>(name: string, data: unknown, timeoutMs = config.INTERACTIVE_TIMEOUT_MS): Promise<T> {
    if (!this.handlers.has(name)) throw new Error(`Unknown interactive job "${name}"`);
    const events = await this.queueEvents();
    const job = await this.queues.queue('interactive').add(name, data, { attempts: 1, removeOnComplete: { age: 300 }, removeOnFail: { age: 3600 } });
    let out: Outcome;
    try {
      out = (await job.waitUntilFinished(events, timeoutMs)) as Outcome;
    } catch (e) {
      const msg = (e as Error).message ?? '';
      if (/timed out/i.test(msg)) {
        // Not picked up or still running: drop it if it never started, so it does not run after the person gave up.
        await job.remove().catch(() => {});
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'This is taking longer than usual. Try again in a minute.');
      }
      throw e;
    }
    if (out?.ok) return out.value as T;
    throw new AppError(out?.status ?? 500, (out?.code ?? 'INTERNAL') as never, out?.message ?? 'Something went wrong.', out?.details);
  }
}
