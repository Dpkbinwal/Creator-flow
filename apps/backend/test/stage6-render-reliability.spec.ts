/**
 * docs/29 §7 V1: render reliability on a long-lived (or dedicated) render worker.
 *  - Chromium is recycled after RENDER_BROWSER_RECYCLE_AFTER pages: new pages go to a fresh browser, pages already
 *    open finish on the old one, which closes when its last page does.
 *  - The work dir is swept on a timer, not only at startup: temp dirs crashed jobs left behind go once they are older
 *    than RENDER_TEMP_TTL_MIN; temp dirs a job of this process still holds, and young Motion checkpoints, stay.
 *  - The watchdog starts when a job gets its slot, so time spent waiting in the queue never counts against it.
 *  - Each render process reports its slots, browsers, recycles and sweeps; a worker-only process answers /healthz.
 */
import { promises as fsp } from 'fs';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { TransientError } from '@cf/shared';
import { renderMetrics, startMetricsServer } from '../src/platform/metrics';
import { BrowserPool } from '../src/modules/render/internal/browser';
import { RenderService } from '../src/modules/render/internal/render.service';
import { makeTempDir, type JobScope } from '../src/modules/render/internal/util';

jest.setTimeout(120_000);

const until = async (fn: () => boolean | Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('condition not met in time');
};

it('recycles Chromium after N pages; open pages finish on the old browser, which then closes', async () => {
  const pool = new BrowserPool(2);
  try {
    const a = await pool.open(64, 64);
    const first = await pool.get();
    const b = await pool.open(64, 64); // second page: this Chromium is now retired
    expect(pool.stats).toEqual({ launches: 1, recycled: 1 });

    const c = await pool.open(64, 64); // goes to a fresh Chromium
    expect(pool.stats.launches).toBe(2);
    expect(await pool.get()).not.toBe(first);
    expect(pool.running).toBe(2);
    // The old pages still work.
    await a.page.setContent('<p>still here</p>');
    expect(await a.page.textContent('p')).toBe('still here');

    await a.close();
    expect(first.isConnected()).toBe(true); // b is still open on it
    await b.close();
    await until(() => !first.isConnected());
    await until(() => pool.running === 1);
    await c.close();
  } finally {
    await pool.close();
  }
  expect(pool.running).toBe(0);
});

it('without a limit one Chromium serves every page', async () => {
  const pool = new BrowserPool(0);
  try {
    for (let i = 0; i < 4; i++) await (await pool.open(64, 64)).close();
    expect(pool.stats).toEqual({ launches: 1, recycled: 0 });
  } finally {
    await pool.close();
  }
});

it('sweeps abandoned temp dirs on a timer; held temp dirs and young checkpoints stay', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'cf-v1-'));
  const old = new Date(Date.now() - 10 * 60_000);
  const mk = async (rel: string, when?: Date) => {
    const d = path.join(root, rel);
    await fsp.mkdir(d, { recursive: true });
    await fsp.writeFile(path.join(d, 'f.bin'), 'x');
    if (when) await fsp.utimes(d, when, when);
    return d;
  };
  // tempTtl 1 min, checkpoints 1 h: a 10-minute-old temp dir is abandoned, a 10-minute-old checkpoint is not.
  const svc = new RenderService({ workDir: root, sweepMs: 150, tempTtlMs: 60_000, checkpointTtlH: 1, browserRecycleAfter: 0 });
  await svc.onModuleInit(); // startup sweep (nothing to remove yet)
  try {
    const crashed = await mk('tmp/crashed-job', old);
    const fresh = await mk('tmp/just-started');
    const held = await makeTempDir(root); // a job of this process still owns it
    await fsp.utimes(held.dir, old, old);
    const checkpoint = await mk('motion-scene-1', old);

    const runs = svc.sweeps.runs;
    await until(() => svc.sweeps.runs >= runs + 2);
    const exists = (d: string) => fsp.stat(d).then(() => true, () => false);
    expect(await exists(crashed)).toBe(false);
    expect(await exists(fresh)).toBe(true);
    expect(await exists(held.dir)).toBe(true);
    expect(await exists(checkpoint)).toBe(true);
    expect(svc.sweeps.removed).toBeGreaterThanOrEqual(1);

    // Once the job releases it, an old dir is fair game (cleanup removes it anyway).
    await held.cleanup();
    expect(await exists(held.dir)).toBe(false);

    // Metrics for this render process.
    const text = await renderMetrics();
    for (const m of ['cf_render_jobs_running', 'cf_render_jobs_waiting', 'cf_render_browsers', 'cf_render_browser_recycles_total', 'cf_render_swept_dirs_total']) {
      expect(text).toContain(`# TYPE ${m}`);
    }
    expect(text).toMatch(/cf_render_swept_dirs_total [1-9]/);
  } finally {
    await svc.onModuleDestroy();
    await fsp.rm(root, { recursive: true, force: true });
  }
  // Destroy removes the gauges and stops the timer.
  expect(await renderMetrics()).not.toContain('cf_render_browsers');
});

it('the watchdog starts when the job gets its slot, not while it waits in the queue', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'cf-v1w-'));
  const svc = new RenderService({ workDir: root, concurrency: 1, sweepMs: 0 });
  type Heavy = <T>(signal: AbortSignal, timeoutMs: number, onTimeout: () => Error, fn: (scope: JobScope) => Promise<T>) => Promise<T>;
  const heavy = (svc as unknown as { heavy: Heavy }).heavy.bind(svc);
  const sleep = (ms: number, scope: JobScope) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      scope.signal.addEventListener('abort', () => { clearTimeout(t); reject(scope.signal.reason); }, { once: true });
    });
  try {
    const ctl = new AbortController();
    const onTimeout = () => TransientError('hung');
    // Job 1 holds the only slot for 600 ms; job 2 waits ~600 ms, then needs 300 ms of its 450 ms budget: it passes.
    const one = heavy(ctl.signal, 5_000, onTimeout, (s) => sleep(600, s).then(() => 1));
    const two = heavy(ctl.signal, 450, onTimeout, (s) => sleep(300, s).then(() => 2));
    expect(await Promise.all([one, two])).toEqual([1, 2]);
    // A job that runs past its own budget once it has the slot is still stopped.
    await expect(heavy(ctl.signal, 100, onTimeout, (s) => sleep(1_000, s))).rejects.toThrow('hung');
  } finally {
    await svc.onModuleDestroy();
    await fsp.rm(root, { recursive: true, force: true });
  }
});

it('a worker-only process answers /healthz without the metrics token', async () => {
  const server = startMetricsServer(0, 'a-long-enough-metrics-token');
  try {
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const h = await fetch(`${base}/healthz`);
    expect(h.status).toBe(200);
    expect(await h.text()).toBe('ok');
    expect((await fetch(`${base}/metrics`)).status).toBe(401);
  } finally {
    server.close();
  }
});
