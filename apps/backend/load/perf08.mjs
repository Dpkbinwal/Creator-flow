/**
 * NFR-PERF-08 (docs/04, docs/29 Stage 2 exit): 20 concurrent runs in the hosted shape, with per-lane workers.
 *
 * Shape (all processes are the built app, `node dist/main.js`):
 *   API ×2           ROLE=api on :4120 and :4121 (reads are spread over both, as behind a load balancer)
 *   workers ×5       ROLE=worker, one per lane: orchestration, ai-cloud, render, interactive, system (WORKER_QUEUES)
 * against `creatorflow_chaos` (schema reset), a unique QUEUE_PREFIX and the shared dev Postgres + Redis.
 *
 * Starts PERF08_RUNS (20) topic runs at once through the API (fake media: this measures the platform's orchestration,
 * queues, database and API under concurrency, not FFmpeg; real render throughput is the V3 benchmark's job), and while
 * they run measures the read endpoints with autocannon over both APIs. Passes when:
 *   - every run reaches the client-approval gate (or completes) within PERF08_BUDGET_S (default 600 s), none fails;
 *   - no step was charged twice (ai_usage rows per (step, task) ≤ 1 per attempt);
 *   - API reads during the runs: p95 ≤ 500 ms (the NFR-PERF-07 "no slowdown" bar, kept for the hosted shape);
 *   - the oldest waiting job per lane never exceeded 120 s (sampled from Redis every 2 s).
 * Writes load/PERF08.md and load/logs/perf08-*.log.
 *
 * Usage (from apps/backend): npm run build && node load/perf08.mjs     PERF08_RUNS=20 PERF08_BUDGET_S=600
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dotenv = require('dotenv');
const pg = require('pg');
const autocannon = require('autocannon');
const { Queue } = require('bullmq');
const Redis = require('ioredis');
const { hash } = require('@node-rs/argon2');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
const REPO = path.resolve(BACKEND, '../..');
const LOG_DIR = path.join(HERE, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
dotenv.config({ path: path.join(REPO, '.env') });

const BASE_DB = process.env.DATABASE_URL;
if (!BASE_DB || !/\/creatorflow(\?|$)/.test(BASE_DB)) throw new Error('DATABASE_URL must point at the creatorflow database');
const DB = BASE_DB.replace(/\/creatorflow(\?|$)/, '/creatorflow_chaos$1');
const PREFIX = `cfp08-${randomBytes(3).toString('hex')}`;
const RUNS = Number(process.env.PERF08_RUNS ?? 20);
const BUDGET_S = Number(process.env.PERF08_BUDGET_S ?? 600);
const APIS = [4120, 4121];
const LANES = ['orchestration', 'ai-cloud', 'render', 'interactive', 'system'];
const ENDPOINTS = ['/projects', '/runs?status=active', '/dashboard', '/approvals', '/media'];
const PW = 'perf08-password-1';
const EMAIL = 'perf08-admin@load.local';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toISOString().slice(11, 23);
const log = (...a) => console.log(`[${ts()}]`, ...a);
const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };

const baseEnv = {
  ...process.env, NODE_ENV: 'development', DATABASE_URL: DB, QUEUE_PREFIX: PREFIX, WEB_ORIGINS: 'http://localhost:3000',
  ALLOW_INTERNAL_APPROVAL: 'true', AI_SIMULATE: 'true', PUBLISH_SIMULATE: 'true', LOCAL_VOICE: 'sim', COOKIE_SECURE: 'false',
  LOG_LEVEL: 'info', FAKE_SPEED: '0.5', RENDER_WIDTH: '108', RENDER_HEIGHT: '192', MAX_CONCURRENT_RUNS: String(RUNS),
};

const procs = [];
function start(label, env) {
  const out = fs.createWriteStream(path.join(LOG_DIR, `perf08-${label}.log`), { flags: 'w' });
  const child = spawn(process.execPath, [path.join(BACKEND, 'dist', 'main.js')], { cwd: BACKEND, env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const p = { label, child, exited: false, out: '' };
  const on = (d) => { const s = d.toString(); out.write(s); if (p.out.length < 500_000) p.out += s; };
  child.stdout.on('data', on);
  child.stderr.on('data', on);
  child.on('exit', (code) => { p.exited = true; p.code = code; });
  procs.push(p);
  return p;
}

async function resetDatabase() {
  const admin = new pg.Client({ connectionString: BASE_DB });
  await admin.connect();
  if (!(await admin.query(`SELECT 1 FROM pg_database WHERE datname = 'creatorflow_chaos'`)).rowCount) await admin.query('CREATE DATABASE creatorflow_chaos');
  await admin.end();
  const db = new pg.Client({ connectionString: DB });
  await db.connect();
  await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await db.end();
  const r = spawnSync(process.execPath, ['scripts/prisma.mjs', 'migrate', 'deploy'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: DB }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`migrate deploy failed:\n${r.stdout}\n${r.stderr}`);
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: DB });
  try {
    const passwordHash = await hash(PW, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const ws = await prisma.workspace.create({ data: { name: 'PERF-08 workspace', maxConcurrentRuns: RUNS } }).catch(() => prisma.workspace.create({ data: { name: 'PERF-08 workspace' } }));
    const user = await prisma.user.create({ data: { email: EMAIL, name: 'Perf Admin', passwordHash } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'admin' } });
  } finally {
    await prisma.$disconnect();
  }
  log('creatorflow_chaos reset, migrated and seeded');
}

let session;
async function http(port, method, url, body) {
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '10.88.0.1' };
  if (session) { headers.cookie = session.cookie; if (method !== 'GET') headers['x-csrf-token'] = session.csrf; }
  const r = await fetch(`http://localhost:${port}/api/v1${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: r.status, body: json, headers: r.headers };
}

async function main() {
  await resetDatabase();
  for (const [i, port] of APIS.entries()) start(`api${i + 1}`, { ROLE: 'api', PORT: String(port) });
  for (const lane of LANES) start(`worker-${lane}`, { ROLE: 'worker', WORKER_QUEUES: lane, PORT: '0' });
  const ready = Date.now() + 120_000;
  for (;;) {
    if (procs.some((p) => p.exited)) throw new Error(`a process died during startup: ${procs.filter((p) => p.exited).map((p) => p.label).join(', ')}`);
    const healthy = await Promise.all(APIS.map((port) => fetch(`http://localhost:${port}/health`).then((r) => r.ok, () => false)));
    if (healthy.every(Boolean) && procs.filter((p) => p.label.startsWith('worker')).every((p) => p.out.length > 0)) break;
    if (Date.now() > ready) throw new Error('processes did not become ready within 120 s');
    await sleep(500);
  }
  log(`ready: ${APIS.length} APIs + ${LANES.length} lane workers`);

  const login = await http(APIS[0], 'POST', '/auth/login', { email: EMAIL, password: PW });
  if (login.status !== 200) throw new Error(`login failed ${login.status}`);
  session = { cookie: login.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('cf_session=')), csrf: login.body.csrfToken };

  const pool = new pg.Pool({ connectionString: DB, max: 4 });
  const q = async (sql, params = []) => (await pool.query(sql, params)).rows;

  // Create the projects first, then start every run at once.
  const projects = [];
  for (let i = 0; i < RUNS; i++) {
    const c = await http(APIS[i % 2], 'POST', '/clients', { name: `Perf client ${i + 1}`, defaultPlatforms: ['youtube'] });
    const p = await http(APIS[i % 2], 'POST', '/projects', { clientId: c.body.id, title: `Perf project ${i + 1}` });
    if (p.status !== 201) throw new Error(`create project failed ${p.status} ${JSON.stringify(p.body)}`);
    projects.push(p.body.id);
  }
  const t0 = Date.now();
  const started = await Promise.all(projects.map((id, i) => http(APIS[i % 2], 'POST', `/projects/${id}/runs`, { templateKey: 'topic', topic: `Perf topic ${i + 1}`, simulate: { fakeMedia: true } })));
  const runIds = started.filter((r) => r.status === 201).map((r) => r.body.runId);
  log(`started ${runIds.length}/${RUNS} runs in ${Date.now() - t0} ms`);

  // Sample lane ages while the runs go.
  const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
  const queues = LANES.map((n) => new Queue(n, { connection: redis, prefix: PREFIX }));
  const maxAge = Object.fromEntries(LANES.map((l) => [l, 0]));
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      for (const [i, qq] of queues.entries()) {
        const [oldest] = await qq.getJobs(['wait'], 0, 0, true).catch(() => []);
        if (oldest) maxAge[LANES[i]] = Math.max(maxAge[LANES[i]], (Date.now() - oldest.timestamp) / 1000);
      }
      await sleep(2_000);
    }
  })();

  // Reads during the runs, over both APIs.
  const latencies = [];
  let errors = 0;
  const reads = (async () => {
    while (sampling) {
      await Promise.all(APIS.flatMap((port) => ENDPOINTS.map((ep) => new Promise((resolve) => {
        const inst = autocannon({ url: `http://localhost:${port}/api/v1${ep}`, connections: 4, duration: 5, headers: { cookie: session.cookie, 'x-forwarded-for': '10.88.0.2' } }, (err, res) => {
          if (!err && res) {
            errors += res.non2xx + res.errors;
            if (res.latency?.p97_5 !== undefined) latencies.push(res.latency.p90, res.latency.p97_5);
          }
          resolve();
        });
        autocannon.track(inst, { renderProgressBar: false, renderResultsTable: false, renderLatencyTable: false });
      }))));
    }
  })();

  // Wait for every run to reach the approval gate or an end state.
  let states = [];
  while (Date.now() - t0 < BUDGET_S * 1000) {
    states = await q(`SELECT id, status::text, gate_reason FROM workflow_runs WHERE id = ANY($1::uuid[])`, [runIds]);
    const done = states.filter((s) => (s.status === 'waiting' && s.gate_reason === 'client_approval') || ['completed', 'failed', 'stopped'].includes(s.status));
    if (done.length === runIds.length) break;
    await sleep(2_000);
  }
  const wallS = (Date.now() - t0) / 1000;
  sampling = false;
  await Promise.all([sampler, reads]);

  const failed = states.filter((s) => s.status === 'failed');
  const gated = states.filter((s) => s.status === 'waiting' && s.gate_reason === 'client_approval');
  const dup = await q(`SELECT count(*)::int n FROM (SELECT step_id, task_id, provider_id, model, count(*) c FROM ai_usage WHERE run_id = ANY($1::uuid[]) GROUP BY 1, 2, 3, 4 HAVING count(*) > 1) x`, [runIds]);
  const failedSteps = await q(`SELECT count(*)::int n FROM workflow_steps WHERE run_id = ANY($1::uuid[]) AND status::text = 'failed'`, [runIds]);
  const p95 = pct(latencies, 95);

  const checks = [
    { name: `${RUNS} runs started`, ok: runIds.length === RUNS, detail: `${runIds.length} started` },
    { name: 'every run reached the approval gate', ok: gated.length + states.filter((s) => s.status === 'completed').length === RUNS, detail: `${gated.length} at the gate, ${failed.length} failed, in ${wallS.toFixed(0)} s (budget ${BUDGET_S} s)` },
    { name: 'no failed steps', ok: failedSteps[0].n === 0, detail: `${failedSteps[0].n} failed steps` },
    { name: 'no double charges', ok: dup[0].n === 0, detail: `${dup[0].n} (step, task, provider, model) groups with more than one ai_usage row (a step may call several providers, e.g. voice = TTS + transcribe)` },
    { name: 'API reads p95 ≤ 500 ms during the runs', ok: p95 !== null && p95 <= 500, detail: `p95 ${p95 ?? '–'} ms over ${latencies.length / 2} samples on ${APIS.length} APIs; ${errors} non-2xx/errors` },
    { name: 'lane queue age ≤ 120 s', ok: Object.values(maxAge).every((a) => a <= 120), detail: LANES.map((l) => `${l} ${maxAge[l].toFixed(1)} s`).join(', ') },
    { name: 'no process died', ok: procs.every((p) => !p.exited), detail: procs.filter((p) => p.exited).map((p) => `${p.label} (${p.code})`).join(', ') || 'all up' },
  ];
  for (const c of checks) log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}: ${c.detail}`);
  const ok = checks.every((c) => c.ok);

  for (const p of procs) { try { process.kill(p.child.pid, 'SIGKILL'); } catch { /* gone */ } }
  await Promise.all(queues.map((x) => x.close().catch(() => {})));
  redis.disconnect();
  await pool.end();

  const md = [
    `# NFR-PERF-08 — ${RUNS} concurrent runs, hosted shape (${new Date().toISOString().slice(0, 16)}Z)`, '',
    `Shape: ${APIS.length} × ROLE=api, ${LANES.length} lane workers (${LANES.join(', ')}). Fake media (orchestration, queues, DB, API under concurrency).`, '',
    `Result: **${ok ? 'PASS' : 'FAIL'}** · wall time ${wallS.toFixed(0)} s`, '',
    '| Check | Result | Detail |', '|---|---|---|', ...checks.map((c) => `| ${c.name} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.detail} |`), '',
  ].join('\n');
  fs.writeFileSync(path.join(HERE, 'PERF08.md'), md);
  log(ok ? 'NFR-PERF-08 PASSED' : 'NFR-PERF-08 FAILED');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); for (const p of procs) { try { process.kill(p.child.pid, 'SIGKILL'); } catch { /* gone */ } } process.exit(1); });
