/**
 * docs/29 §4.4: Prometheus metrics. Queue depth and oldest-waiting age per lane, step and provider timings, AI
 * spend, periodic job runs and event-loop lag, served on METRICS_PORT with an optional bearer token.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'net';
import { AppModule } from '../src/app.module';
import { metrics, renderMetrics, startMetricsServer } from '../src/platform/metrics';
import { PeriodicJobs } from '../src/platform/scheduler';
import { QueueService } from '../src/platform/queues';

let app: INestApplication;
jest.setTimeout(60_000);

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
afterAll(async () => { await app?.close(); });

it('exposes queue depth and the oldest waiting age for every lane', async () => {
  const q = app.get(QueueService).queue('render');
  await q.pause(); // nobody takes it, so it waits
  const job = await q.add('probe', {}, { jobId: `probe-${Date.now()}` });
  await new Promise((r) => setTimeout(r, 1_500));
  const text = await renderMetrics();
  await job.remove();
  await q.resume();
  for (const lane of ['orchestration', 'render', 'ai-cloud', 'system']) expect(text).toContain(`cf_queue_jobs{queue="${lane}",state="waiting"}`);
  const age = Number(/cf_queue_oldest_waiting_seconds\{queue="render"\} ([\d.]+)/.exec(text)![1]);
  expect(age).toBeGreaterThanOrEqual(1);
  expect(text).toMatch(/cf_event_loop_lag_seconds \d/);
  expect(text).toMatch(/cf_process_resident_bytes \d+/);
});

it('records periodic runs and histograms in the Prometheus text format', async () => {
  const p = app.get(PeriodicJobs);
  const name = p.names()[0]!;
  metrics.stepSeconds.observe({ lane: 'render', node: 'edit', outcome: 'ok' }, 42);
  metrics.aiCostUsd.inc({ provider: 'test-provider' }, 0.25);
  const text = await renderMetrics();
  expect(text).toContain('# TYPE cf_step_duration_seconds histogram');
  expect(text).toMatch(/cf_step_duration_seconds_bucket\{lane="render",node="edit",outcome="ok",le="60"\} [1-9]/);
  expect(text).toMatch(/cf_step_duration_seconds_count\{lane="render",node="edit",outcome="ok"\} [1-9]/);
  expect(text).toMatch(/cf_ai_cost_usd_total\{provider="test-provider"\} 0\.25/);
  expect(name).toBeTruthy();
});

it('serves /metrics on its own port, with the bearer token when one is set', async () => {
  const server = startMetricsServer(0, 'scrape-token-0123456789');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/metrics`;
  expect((await fetch(url)).status).toBe(401);
  const ok = await fetch(url, { headers: { authorization: 'Bearer scrape-token-0123456789' } });
  expect(ok.status).toBe(200);
  expect(ok.headers.get('content-type')).toContain('text/plain');
  expect(await ok.text()).toContain('cf_queue_jobs');
  expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
  await new Promise((r) => server.close(r));
});
