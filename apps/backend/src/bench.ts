/**
 * docs/29 §7 V3: end-to-end benchmark harness.
 *   pnpm --filter @cf/backend bench -- [--modes cheap,motion,premium] [--runs 2] [--seconds 60] [--voice sim|real] [--out ../../docs/benchmarks]
 *
 * Boots the real app (API + every worker lane) against its own database (BENCH_DATABASE_URL, else creatorflow_bench
 * on the dev server, created and migrated on first use; never the dev data, and not the test database, which every
 * Jest run wipes), then for each video mode makes `runs` full videos at the production size
 * (RENDER_WIDTH × RENDER_HEIGHT, 1080×1920 by default): script → storyboard → voice → images → clips → edit → QC.
 * AI providers are simulated with near-zero latency, so the numbers are CreatorFlow's own work (rendering, encoding,
 * orchestration), not a vendor's response time; the simulated prices give the AI cost per minute.
 *
 * Measured per mode: wall time per video and per step (p50/p95), frames rendered per second per CPU core (Motion clip
 * capture, final encode), peak memory (this process, and the whole machine above its idle level, which includes the
 * Chromium and FFmpeg children), a determinism check (the same edit rendered twice must give the same SHA-256), and
 * AI cost per video minute. Writes <date>-<host>.md and .json to --out.
 */
import { randomBytes } from 'crypto';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as dotenv from 'dotenv';

// ───────────────────────── arguments and environment (before any app module loads) ─────────────────────────

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : def;
};
const MODES = arg('modes', 'cheap,motion,premium').split(',').map((s) => s.trim()).filter(Boolean) as ('cheap' | 'motion' | 'premium')[];
const RUNS = Math.max(1, Number(arg('runs', '2')));
const SECONDS = Math.min(180, Math.max(15, Number(arg('seconds', '60'))));
const VOICE = arg('voice', 'sim') === 'real' ? 'real' : 'sim';
const OUT = path.resolve(process.cwd(), arg('out', '../../docs/benchmarks'));

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
const devUrl = process.env.DATABASE_URL!;
const dbUrl = process.env.BENCH_DATABASE_URL ?? devUrl.replace(/\/creatorflow(\?|$)/, '/creatorflow_bench$1');
if (/\/creatorflow(\?|$)/.test(dbUrl) || /test/.test(dbUrl)) throw new Error('The benchmark needs its own database (not dev, not test): set BENCH_DATABASE_URL.');
Object.assign(process.env, {
  DATABASE_URL: dbUrl,
  ROLE: 'all',
  QUEUE_PREFIX: `cfbench-${randomBytes(4).toString('hex')}`,
  AI_SIMULATE: 'true',
  FAKE_SPEED: '0.001', // simulated AI answers at once: time the platform, not a pretend vendor
  LOCAL_VOICE: VOICE,
  LOCAL_GPU: 'false',
  EMAIL_PROVIDER: 'simulated',
  PUBLISH_SIMULATE: 'true',
  BILLING_SIMULATE: 'true',
  ALLOW_INTERNAL_APPROVAL: 'true',
  SCHEDULE_TICK_MS: '3600000',
  LOG_LEVEL: process.env.BENCH_LOG_LEVEL ?? 'warn',
});
// A benchmark never calls a paid vendor.
for (const k of ['ANTHROPIC_API_KEY', 'ASSISTANT_ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'CLOUDFLARE_API_TOKEN', 'REPLICATE_API_TOKEN', 'ELEVENLABS_API_KEY', 'PEXELS_API_KEY', 'PIXABAY_API_KEY', 'SMTP_HOST', 'RESEND_API_KEY', 'TELEGRAM_BOT_TOKEN', 'SENTRY_DSN']) delete process.env[k];

// ───────────────────────── small statistics ─────────────────────────

const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
const secs = (ms: number | null) => (ms === null ? '–' : `${(ms / 1000).toFixed(1)} s`);
const mb = (b: number) => `${Math.round(b / 1024 / 1024)} MB`;

function ffmpegVersion(bin: string) {
  try { return execFileSync(bin, ['-version'], { encoding: 'utf8' }).split('\n')[0]!.replace(/ Copyright.*/, '').trim(); } catch { return 'unknown'; }
}

interface RunSample {
  mode: string; runId: string; status: string; wallMs: number; videoMs: number; costUsd: number;
  steps: Record<string, number>; frames: { motion: number; final: number }; sha256: string | null;
}

/** Creates the benchmark database if it is missing and applies every migration (idempotent). */
async function prepareDatabase() {
  const { Client } = await import('pg');
  const name = new URL(dbUrl).pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`odd benchmark database name: ${name}`);
  const admin = new Client({ connectionString: devUrl });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!exists.rowCount) await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const cli = path.join(path.dirname(require.resolve('prisma/package.json')), 'build', 'index.js');
  execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, DATABASE_URL: dbUrl }, stdio: 'ignore' });
}

async function main() {
  await prepareDatabase();
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('./app.module');
  const { configureHttp } = await import('./bootstrap');
  const { hashPassword } = await import('./modules/auth/public');
  const { PrismaService } = await import('./platform/platform.module');
  const { renderFormat } = await import('./platform/config');
  const { FFMPEG_PATH } = await import('./modules/render/internal/ffmpeg');

  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  configureHttp(app);
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api/v1`.replace('[::1]', '127.0.0.1');
  const prisma = app.get(PrismaService);

  // Memory sampling: this process, and the machine above its idle level (Chromium and FFmpeg run as children).
  const idle = os.totalmem() - os.freemem();
  const peak = { rss: 0, system: 0 };
  const sampler = setInterval(() => {
    peak.rss = Math.max(peak.rss, process.memoryUsage().rss);
    peak.system = Math.max(peak.system, os.totalmem() - os.freemem() - idle);
  }, 200);

  // A throwaway workspace and admin, signed in over HTTP like the web app.
  const stamp = Date.now();
  const ws = await prisma.workspace.create({ data: { name: `Benchmark ${new Date(stamp).toISOString()}` } });
  const pw = randomBytes(12).toString('hex');
  const user = await prisma.user.create({ data: { email: `bench-${stamp}@bench.local`, name: 'Bench', passwordHash: await hashPassword(pw), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'admin' } });
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.250.0.1' }, body: JSON.stringify({ email: user.email, password: pw }) });
  if (!login.ok) throw new Error(`login failed: ${login.status} ${await login.text()}`);
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const csrf = ((await login.json()) as { csrfToken: string }).csrfToken;
  const api = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${base}${url}`, { method, headers: { cookie, 'x-csrf-token': csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${(await r.text()).slice(0, 300)}`);
    return (await r.json()) as T;
  };
  const waitRun = async (id: string) => {
    const end = Date.now() + 60 * 60_000; // a stuck run is reported, not waited on forever
    for (;;) {
      if (Date.now() > end) throw new Error(`run ${id} still running after an hour`);
      const r = await api<{ status: string; gateReason: string | null }>('GET', `/runs/${id}`);
      if (['completed', 'failed', 'cancelled'].includes(r.status) || r.gateReason) return r;
      await new Promise((res) => setTimeout(res, 500));
    }
  };

  const client = await api<{ id: string }>('POST', '/clients', { name: 'Benchmark client', defaultPlatforms: ['youtube'] });
  const samples: RunSample[] = [];
  const determinism: Record<string, { same: boolean | null; first: string | null; second: string | null }> = {};
  const nodes = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'];

  for (const mode of MODES) {
    const project = await api<{ id: string }>('POST', '/projects', { clientId: client.id, title: `Bench ${mode}`, targetSeconds: SECONDS, videoMode: mode });
    for (let i = 0; i < RUNS; i++) {
      const t0 = Date.now();
      try {
      const { runId } = await api<{ runId: string }>('POST', `/projects/${project.id}/runs`, { templateKey: 'custom', nodes, topic: 'Five habits for better sleep', targetSeconds: SECONDS });
      const r = await waitRun(runId);
      const wallMs = Date.now() - t0;
      const steps = await prisma.workflowStep.findMany({ where: { runId }, include: { tasks: true } });
      const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
      const mv = await prisma.mediaVersion.findFirst({ where: { runId, master: true }, orderBy: { version: 'desc' } });
      const motionFrames = steps.find((s) => s.node === 'video')?.tasks.reduce((n, t) => n + ((t.output as { frames?: number } | null)?.frames ?? 0), 0) ?? 0;
      samples.push({
        mode, runId, status: r.gateReason ? `waiting:${r.gateReason}` : r.status, wallMs, videoMs: mv?.durationMs ?? 0, costUsd: Number(run.costActual),
        steps: Object.fromEntries(steps.filter((s) => s.startedAt && s.finishedAt).map((s) => [s.node, s.finishedAt!.getTime() - s.startedAt!.getTime()])),
        frames: { motion: motionFrames, final: mv ? Math.round((mv.durationMs / 1000) * renderFormat.fps) : 0 },
        sha256: mv?.sha256 ?? null,
      });
      console.log(`${mode} #${i + 1}: ${r.gateReason ? `waiting at ${r.gateReason}` : r.status} in ${secs(wallMs)}`);
      } catch (e) {
        // One broken run is a result too: record it and carry on with the rest.
        const msg = (e as Error).message.split('\n')[0]!.slice(0, 200);
        samples.push({ mode, runId: '', status: `error: ${msg}`, wallMs: Date.now() - t0, videoMs: 0, costUsd: 0, steps: {}, frames: { motion: 0, final: 0 }, sha256: null });
        console.log(`${mode} #${i + 1}: error after ${secs(Date.now() - t0)}: ${msg}`);
      }
    }
    // Determinism: render the last run's edit again from the same inputs; the file must be byte-identical.
    const last = samples.filter((s) => s.mode === mode).at(-1)!;
    if (last?.status === 'completed' && last.sha256) {
      await api('POST', `/runs/${last.runId}/steps/edit/commands`, { command: 'regenerate' });
      await waitRun(last.runId);
      const again = await prisma.mediaVersion.findFirst({ where: { runId: last.runId, master: true }, orderBy: { version: 'desc' } });
      determinism[mode] = { same: again ? again.sha256 === last.sha256 : null, first: last.sha256, second: again?.sha256 ?? null };
    } else determinism[mode] = { same: null, first: null, second: null };
  }
  clearInterval(sampler);

  // ───────────────────────── report ─────────────────────────
  const cores = os.cpus().length;
  const machine = {
    host: os.hostname(), os: `${os.type()} ${os.release()} (${os.arch()})`, cpu: os.cpus()[0]?.model.trim() ?? 'unknown', cores,
    memory: mb(os.totalmem()), node: process.version, ffmpeg: ffmpegVersion(FFMPEG_PATH), renderSize: `${renderFormat.width}×${renderFormat.height} @ ${renderFormat.fps} fps`,
    renderConcurrency: process.env.RENDER_CONCURRENCY ?? '2 (default)', voice: VOICE === 'real' ? 'Kokoro + whisper.cpp on CPU' : 'simulated (instant)',
  };
  const perMode = MODES.map((mode) => {
    const xs = samples.filter((s) => s.mode === mode && s.status === 'completed');
    const step = (n: string) => xs.map((s) => s.steps[n]).filter((v): v is number => typeof v === 'number');
    const per60 = xs.map((s) => (s.videoMs ? (s.wallMs / s.videoMs) * 60_000 : s.wallMs));
    const motionFps = xs.filter((s) => s.frames.motion && s.steps.video).map((s) => s.frames.motion / (s.steps.video! / 1000) / cores);
    const encodeFps = xs.filter((s) => s.steps.edit).map((s) => s.frames.final / (s.steps.edit! / 1000) / cores);
    const minutes = xs.reduce((n, s) => n + s.videoMs / 60_000, 0);
    return {
      mode, completed: xs.length, attempted: samples.filter((s) => s.mode === mode).length,
      wall: { p50: pct(xs.map((s) => s.wallMs), 50), p95: pct(xs.map((s) => s.wallMs), 95) },
      per60s: { p50: pct(per60, 50), p95: pct(per60, 95) },
      steps: Object.fromEntries(nodes.map((n) => [n, { p50: pct(step(n), 50), p95: pct(step(n), 95) }])),
      motionFpsPerCore: motionFps.length ? Number((motionFps.reduce((a, b) => a + b, 0) / motionFps.length).toFixed(2)) : null,
      encodeFpsPerCore: encodeFps.length ? Number((encodeFps.reduce((a, b) => a + b, 0) / encodeFps.length).toFixed(2)) : null,
      costPerMinute: minutes ? Number((xs.reduce((n, s) => n + s.costUsd, 0) / minutes).toFixed(4)) : null,
      deterministic: determinism[mode]?.same ?? null,
    };
  });
  const report = { generatedAt: new Date().toISOString(), args: { modes: MODES, runs: RUNS, seconds: SECONDS, voice: VOICE }, machine, peakMemory: { processRss: peak.rss, systemAboveIdle: peak.system }, perMode, samples, determinism };

  const lines = [
    `# Benchmark: ${new Date().toISOString().slice(0, 10)} on ${machine.host}`,
    '',
    `Made by \`pnpm --filter @cf/backend bench -- --modes ${MODES.join(',')} --runs ${RUNS} --seconds ${SECONDS} --voice ${VOICE}\` (docs/29 §7 V3).`,
    'AI providers are simulated with no latency, so these numbers are CreatorFlow\'s own work: orchestration, Motion capture, Ken Burns, encoding, QC. Vendor response times come on top in live mode. Costs use the simulated provider prices.',
    '',
    '## Machine',
    '',
    '| Field | Value |',
    '|---|---|',
    ...Object.entries(machine).map(([k, v]) => `| ${k} | ${v} |`),
    '',
    `## Results per ${SECONDS} s video`,
    '',
    '| Mode | Done | Wall p50 | Wall p95 | Per 60 s p50 | Per 60 s p95 | Motion fps/core | Encode fps/core | AI $/min | Same hash on re-render |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...perMode.map((m) => `| ${m.mode} | ${m.completed}/${m.attempted} | ${secs(m.wall.p50)} | ${secs(m.wall.p95)} | ${secs(m.per60s.p50)} | ${secs(m.per60s.p95)} | ${m.motionFpsPerCore ?? '–'} | ${m.encodeFpsPerCore ?? '–'} | ${m.costPerMinute === null ? '–' : `$${m.costPerMinute}`} | ${m.deterministic === null ? '–' : m.deterministic ? 'yes' : '**no**'} |`),
    '',
    '## Step times (p50 / p95)',
    '',
    `| Mode | ${nodes.join(' | ')} |`,
    `|---|${nodes.map(() => '---').join('|')}|`,
    ...perMode.map((m) => `| ${m.mode} | ${nodes.map((n) => `${secs(m.steps[n]!.p50)} / ${secs(m.steps[n]!.p95)}`).join(' | ')} |`),
    '',
    '## Memory',
    '',
    `- Peak resident memory of the app process: **${mb(peak.rss)}**.`,
    `- Peak machine memory above its idle level (the app plus Chromium and FFmpeg children): **${mb(peak.system)}**. Other programs on the machine add noise to this number.`,
    '',
    '## Notes',
    '',
    '- Wall time is from starting the run to the end of QC, one run at a time (no other load).',
    '- "Per 60 s" scales each run\'s wall time to a 60-second video.',
    '- Motion fps/core: frames captured by the Motion clip renders, divided by the clip step\'s wall time and the core count. Encode fps/core: frames of the final video divided by the edit step\'s wall time and the core count.',
    '- "Same hash on re-render": the last run\'s edit is rendered again from the same inputs; the two MP4 files must have the same SHA-256.',
    '- These numbers are from this machine. Run the same command on the target instance type before using them for capacity (docs/29 §12).',
    '',
  ];
  fs.mkdirSync(OUT, { recursive: true });
  const name = `${new Date().toISOString().slice(0, 10)}-${machine.host.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
  fs.writeFileSync(path.join(OUT, `${name}.md`), lines.join('\n'));
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(report, null, 2));
  console.log(`\nReport: ${path.join(OUT, `${name}.md`)}`);
  console.table(perMode.map((m) => ({ mode: m.mode, done: `${m.completed}/${m.attempted}`, p50: secs(m.wall.p50), p95: secs(m.wall.p95), per60p50: secs(m.per60s.p50), motionFpsCore: m.motionFpsPerCore, encodeFpsCore: m.encodeFpsPerCore, costPerMin: m.costPerMinute, deterministic: m.deterministic })));

  // Workers and Redis connections can keep the event loop alive: give shutdown 15 s, then exit.
  await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 15_000))]);
  process.exit(perMode.some((m) => m.completed < m.attempted || m.deterministic === false) ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
