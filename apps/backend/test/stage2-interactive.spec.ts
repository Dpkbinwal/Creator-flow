/**
 * docs/29 Stage 2 exit ("no HTTP request makes an AI call"): editor AI actions run on a worker's `interactive` lane.
 * The API waits for the outcome, so values come back unchanged, AppErrors keep their status/code, a stuck job becomes a
 * 503 instead of a hung request, and the content actions are registered there.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { AppError } from '../src/platform/errors';
import { InteractiveJobs } from '../src/platform/interactive';
import { QueueService } from '../src/platform/queues';

let app: INestApplication;
let jobs: InteractiveJobs;
jest.setTimeout(60_000);

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  jobs = app.get(InteractiveJobs);
  jobs.register<{ n: number }>('test.double', async (d) => ({ twice: d.n * 2, pid: process.pid }));
  jobs.register('test.refuse', async () => { throw new AppError(409, 'CONFLICT', 'Already being made', { why: 'busy' }); });
  jobs.register('test.crash', async () => { throw new Error('secret internal detail'); });
  jobs.register('test.slow', async () => new Promise((r) => setTimeout(() => r('late'), 3000)));
  await app.init();
});
afterAll(async () => { await app?.close(); });

it('runs on the interactive queue and returns the handler value', async () => {
  expect(await jobs.run('test.double', { n: 21 })).toMatchObject({ twice: 42 });
  const done = await app.get(QueueService).queue('interactive').getJobs(['completed'], 0, 50);
  expect(done.some((j) => j.name === 'test.double')).toBe(true);
});

it('an AppError on the worker comes back as the same AppError; other errors are a generic 500', async () => {
  await expect(jobs.run('test.refuse', {})).rejects.toMatchObject({ status: 409, code: 'CONFLICT', message: 'Already being made', details: { why: 'busy' } });
  const e = await jobs.run('test.crash', {}).catch((x: AppError) => x);
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).status).toBe(500);
  expect((e as AppError).message).not.toContain('secret');
});

it('a job that does not finish in time is a 503, not a hung request', async () => {
  const t0 = Date.now();
  await expect(jobs.run('test.slow', {}, 500)).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
  expect(Date.now() - t0).toBeLessThan(2500);
});

it('unknown jobs are refused before anything is queued; content AI actions are registered', async () => {
  await expect(jobs.run('nope', {})).rejects.toThrow(/Unknown interactive job/);
  const names = [...(jobs as unknown as { handlers: Map<string, unknown> }).handlers.keys()];
  expect(names).toEqual(expect.arrayContaining(['content.regenerateScene', 'content.regenerateLine', 'content.preview']));
});
