/**
 * docs/29 Stage 7 exit: "load test at 10k videos a month shape".
 *
 * 10,000 videos a month is about 333 a day and, with a 3× busiest hour, about 42 new runs an hour. This test puts the
 * hosted shape (2 × ROLE=api, one worker per lane, as PERF-08) under both halves of that:
 *   1. Data: a month of history for one busy workspace (the worst case for its dashboard and lists), seeded with SQL:
 *      SCALE_VIDEOS (10,000) videos and runs, 10 steps and 100 step events per run (1 M), 30 AI calls per run (300 k),
 *      a published post per video with 30 days of analytics (300 k), 20 audit rows per video (200 k). Then step_events,
 *      audit_logs and analytics_snapshots are converted to monthly partitions (SCALE_PARTITIONS=false skips that).
 *   2. Arrivals: SCALE_RUNS (120) new topic runs started evenly over SCALE_WINDOW_S (900 s), i.e. 480 an hour, over
 *      10× the busiest hour, with fake media (orchestration, queues, database and API; render speed is the V3 benchmark).
 * While the runs go, the read endpoints get a steady SCALE_READ_RPS (15/s) over both APIs, each request timed, and
 * lane queue ages are sampled. Free-tier daily caps are lifted for the workspace (an agency at this size pays for them).
 *
 * Passes when every run reaches the approval gate with no failed step and no double charge, the time from start to the
 * gate stays bounded (p95 ≤ SCALE_GATE_P95_S, default 300 s) so throughput keeps up with arrivals, API reads stay at
 * p95 ≤ 500 ms on a month of data, no lane's oldest job waits over 120 s, and no process dies.
 * Writes load/SCALE10K.md and load/logs/scale10k-*.log. Uses the `creatorflow_chaos` database (reset), never dev data.
 *
 * Usage (from apps/backend): npm run build && node load/scale10k.mjs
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
const PREFIX = `cfs10k-${randomBytes(3).toString('hex')}`;
const VIDEOS = Number(process.env.SCALE_VIDEOS ?? 10_000);
const RUNS = Number(process.env.SCALE_RUNS ?? 120);
const WINDOW_S = Number(process.env.SCALE_WINDOW_S ?? 900);
const GATE_P95_S = Number(process.env.SCALE_GATE_P95_S ?? 300);
const PARTITION = process.env.SCALE_PARTITIONS !== 'false';
const READ_RPS = Number(process.env.SCALE_READ_RPS ?? 15);
const APIS = [4130, 4131];
const LANES = ['orchestration', 'ai-cloud', 'render', 'interactive', 'system'];
const ENDPOINTS = ['/projects', '/runs?status=active', '/dashboard', '/approvals', '/media', '/posts', '/analytics/summary'];
const PW = 'scale10k-password-1';
const EMAIL = 'scale10k-admin@load.local';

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
  const out = fs.createWriteStream(path.join(LOG_DIR, `scale10k-${label}.log`), { flags: 'w' });
  const child = spawn(process.execPath, [path.join(BACKEND, 'dist', 'main.js')], { cwd: BACKEND, env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const p = { label, child, exited: false, out: '' };
  const on = (d) => { const s = d.toString(); out.write(s); if (p.out.length < 500_000) p.out += s; };
  child.stdout.on('data', on);
  child.stderr.on('data', on);
  child.on('exit', (code) => { p.exited = true; p.code = code; });
  procs.push(p);
  return p;
}

/** A month of history for one workspace, in SQL (seconds, not minutes, for ~2 M rows). */
const SEED_SQL = (ws, user, n) => `
-- Scratch database only: give every id and updated_at a database default so the seed can skip them.
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT table_name, column_name, data_type FROM information_schema.columns
           WHERE table_schema = 'public' AND column_default IS NULL AND is_nullable = 'NO'
             AND ((column_name = 'id' AND data_type = 'uuid') OR column_name = 'updated_at') LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I SET DEFAULT %s', r.table_name, r.column_name, CASE WHEN r.column_name = 'id' THEN 'gen_random_uuid()' ELSE 'now()' END);
  END LOOP; END $$;

CREATE TEMP TABLE s_clients AS SELECT gen_random_uuid() id, g FROM generate_series(1, 50) g;
INSERT INTO clients (id, workspace_id, name) SELECT id, '${ws}', 'Seed client ' || g FROM s_clients;
INSERT INTO social_accounts (workspace_id, client_id, platform, external_id, display_name, scopes, simulated, status)
  SELECT '${ws}', id, 'youtube', 'seed-' || g, 'Seed channel ' || g, '{}', true, 'connected' FROM s_clients;
CREATE TEMP TABLE s_projects AS SELECT gen_random_uuid() id, c.id client_id, (c.g - 1) * 20 + p AS g FROM s_clients c, generate_series(1, 20) p;
INSERT INTO projects (id, workspace_id, client_id, title, platforms) SELECT id, '${ws}', client_id, 'Seed project ' || g, '{youtube}' FROM s_projects;
CREATE TEMP TABLE s_videos AS
  SELECT gen_random_uuid() id, p.id project_id, p.client_id, s AS seq, now() - (random() * interval '30 days') AS at
  FROM s_projects p, generate_series(1, ${Math.ceil(n / 1000)}) s;
INSERT INTO videos (id, workspace_id, project_id, client_id, seq, created_at) SELECT id, '${ws}', project_id, client_id, seq, at FROM s_videos;
`;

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
    // Monthly AI cap sized for 10k videos (the default $60 stops a simulated run after ~30 runs at $2 each).
    const ws = await prisma.workspace.create({ data: { name: 'Scale 10k workspace', aiMonthlyCap: 50_000 } });
    const user = await prisma.user.create({ data: { email: EMAIL, name: 'Scale Admin', passwordHash } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'admin' } });
    // An agency at 10k videos a month is on paid tiers: lift the free daily caps (rpd: null = no cap), else the
    // simulated quotas (e.g. 230 images a day) park most runs at `no_provider` and the test measures the quota, not
    // the platform. Real workspaces set this per provider in Settings → AI.
    const { PROVIDERS } = require('@cf/shared');
    const capped = PROVIDERS.filter((p) => p.limits?.rpd !== undefined).map((p) => p.id);
    await prisma.providerOverride.createMany({ data: capped.map((providerId) => ({ workspaceId: ws.id, providerId, rpd: null, hasRpd: true })) });
    return { ws: ws.id, user: user.id };
  } finally {
    await prisma.$disconnect();
  }
}

async function seedMonth(ws, user) {
  const t0 = Date.now();
  const db = new pg.Client({ connectionString: DB });
  await db.connect();
  const q = (sql) => db.query(sql);
  const perProject = Math.ceil(VIDEOS / 1000);
  await q(SEED_SQL(ws, user, VIDEOS));
  // One run per video, completed, at the video's time.
  await q(`CREATE TEMP TABLE s_runs AS SELECT gen_random_uuid() id, v.id video_id, v.project_id, v.at FROM s_videos v`);
  await q(`INSERT INTO workflow_runs (id, workspace_id, project_id, video_id, template_key, run_mode, video_mode, created_by, status, created_at)
           SELECT id, '${ws}', project_id, video_id, 'topic', 'hybrid', 'cheap', '${user}', 'completed', at FROM s_runs`);
  const NODES = ['start', 'niche', 'research', 'script', 'story', 'voice', 'image', 'video', 'edit', 'qc'];
  await q(`CREATE TEMP TABLE s_steps AS SELECT gen_random_uuid() id, r.id run_id, r.at, n.node, n.pos FROM s_runs r, unnest('{${NODES.join(',')}}'::text[]) WITH ORDINALITY n(node, pos)`);
  await q(`INSERT INTO workflow_steps (id, run_id, workspace_id, node, position, status) SELECT id, run_id, '${ws}', node, pos, 'succeeded' FROM s_steps`);
  log(`seeded clients, projects, ${VIDEOS} videos and runs, ${VIDEOS * NODES.length} steps (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  await q(`INSERT INTO step_events (run_id, step_id, workspace_id, type, message, at)
           SELECT s.run_id, s.id, '${ws}', 'log', 'seed event ' || e, s.at + (e || ' seconds')::interval FROM s_steps s, generate_series(1, 10) e`);
  await q(`INSERT INTO ai_usage (workspace_id, run_id, step_id, provider_id, model, cost, latency_ms, idempotency_key, at)
           SELECT '${ws}', s.run_id, s.id, 'gemini-flash', 'gemini-2.5-flash', 0.0004, 900, 'seed-' || s.id || '-' || k, s.at FROM s_steps s, generate_series(1, 3) k`);
  await q(`INSERT INTO media_versions (workspace_id, project_id, video_id, version, asset_id, sha256, duration_ms, width, height, fps, size_bytes, created_at)
           SELECT '${ws}', project_id, id, 1, gen_random_uuid(), md5(id::text) || md5(id::text), 60000, 1080, 1920, 30, 1, at FROM s_videos`);
  await q(`INSERT INTO posts (workspace_id, project_id, video_id, client_id, media_version_id, account_id, platform, status, external_post_id, published_at, created_at)
           SELECT '${ws}', v.project_id, v.id, v.client_id, mv.id, a.id, 'youtube', 'published', 'seed_' || left(v.id::text, 8), v.at, v.at
           FROM s_videos v JOIN media_versions mv ON mv.video_id = v.id JOIN social_accounts a ON a.client_id = v.client_id`);
  await q(`INSERT INTO analytics_snapshots (workspace_id, post_id, day, views)
           SELECT '${ws}', p.id, (p.published_at::date + d), (random() * 5000)::int FROM posts p, generate_series(0, 29) d WHERE p.workspace_id = '${ws}' AND p.published_at::date + d <= current_date`);
  await q(`INSERT INTO audit_logs (workspace_id, actor_kind, actor_id, action, target_type, target_id, at)
           SELECT '${ws}', 'user', '${user}', 'seed.action', 'video', v.id::text, v.at + (k || ' minutes')::interval FROM s_videos v, generate_series(1, 20) k`);
  const counts = (await q(`SELECT (SELECT count(*) FROM step_events) ev, (SELECT count(*) FROM ai_usage) ai, (SELECT count(*) FROM posts) po, (SELECT count(*) FROM analytics_snapshots) an, (SELECT count(*) FROM audit_logs) au`)).rows[0];
  await q('ANALYZE');
  await db.end();
  log(`seeded a month: ${counts.ev} step events, ${counts.ai} AI calls, ${counts.po} posts, ${counts.an} analytics rows, ${counts.au} audit rows (${((Date.now() - t0) / 1000).toFixed(0)} s, ${perProject} videos per project)`);
  return counts;
}

let session;
async function http(port, method, url, body) {
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '10.89.0.1' };
  if (session) { headers.cookie = session.cookie; if (method !== 'GET') headers['x-csrf-token'] = session.csrf; }
  const r = await fetch(`http://localhost:${port}/api/v1${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: r.status, body: json, headers: r.headers };
}

async function main() {
  const { ws, user } = await resetDatabase();
  const seeded = await seedMonth(ws, user);
  let partitionNote = 'not partitioned';
  if (PARTITION) {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['dist/partitions-cli.js', 'convert', 'all'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: DB }, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`partition convert failed:\n${r.stdout}\n${r.stderr}`);
    partitionNote = `monthly partitions (convert of all three tables took ${((Date.now() - t0) / 1000).toFixed(0)} s)`;
    log(r.stdout.trim());
  }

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

  const projects = [];
  const client = await http(APIS[0], 'POST', '/clients', { name: 'Scale arrivals', defaultPlatforms: ['youtube'] });
  if (client.status !== 201) throw new Error(`create client failed ${client.status} ${JSON.stringify(client.body)}`);
  for (let i = 0; i < RUNS; i++) {
    const p = await http(APIS[i % 2], 'POST', '/projects', { clientId: client.body.id, title: `Scale project ${i + 1}` });
    if (p.status !== 201) throw new Error(`create project failed ${p.status} ${JSON.stringify(p.body)}`);
    projects.push(p.body.id);
  }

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
  // Reads: an open-loop stream at SCALE_READ_RPS (default 15 a second: a team of ~30 with dashboards open, each view
  // fetching a few endpoints), spread over both APIs and every endpoint. Each request is timed on its own, so p95 is
  // the latency a person sees, not a saturation figure (a closed loop of always-busy connections only measures queueing).
  const latencies = [];
  const perEndpoint = Object.fromEntries(ENDPOINTS.map((e) => [e, []]));
  let errors = 0;
  const inflight = new Set();
  const reads = (async () => {
    let k = 0;
    const every = 1000 / READ_RPS;
    let next = Date.now();
    while (sampling) {
      const ep = ENDPOINTS[k % ENDPOINTS.length];
      const port = APIS[Math.floor(k / ENDPOINTS.length) % APIS.length];
      k++;
      const t = performance.now();
      const p = fetch(`http://localhost:${port}/api/v1${ep}`, { headers: { cookie: session.cookie, 'x-forwarded-for': '10.89.0.2' } })
        .then(async (r) => { await r.arrayBuffer(); if (r.status !== 200) errors++; })
        .catch(() => { errors++; })
        .finally(() => { const ms = performance.now() - t; latencies.push(ms); perEndpoint[ep].push(ms); inflight.delete(p); });
      inflight.add(p);
      next += every;
      const wait = next - Date.now();
      if (wait > 0) await sleep(wait); else next = Date.now();
    }
    await Promise.all(inflight);
  })();

  // Arrivals: one run every WINDOW_S / RUNS seconds.
  const t0 = Date.now();
  const startedAt = new Map();
  const gatedAt = new Map();
  const runIds = [];
  let maxInFlight = 0;
  const gap = (WINDOW_S * 1000) / RUNS;
  const arrivals = (async () => {
    for (let i = 0; i < RUNS; i++) {
      const due = t0 + i * gap;
      if (Date.now() < due) await sleep(due - Date.now());
      const r = await http(APIS[i % 2], 'POST', `/projects/${projects[i]}/runs`, { templateKey: 'topic', topic: `Scale topic ${i + 1}`, simulate: { fakeMedia: true } });
      if (r.status === 201) { runIds.push(r.body.runId); startedAt.set(r.body.runId, Date.now()); } else log(`run ${i + 1} not started: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      if ((i + 1) % 20 === 0) log(`started ${i + 1}/${RUNS}`);
    }
  })();

  const deadline = t0 + (WINDOW_S + 600) * 1000;
  let states = [];
  let arrived = false;
  arrivals.then(() => { arrived = true; });
  while (Date.now() < deadline) {
    if (runIds.length) {
      states = await q(`SELECT id, status::text, gate_reason FROM workflow_runs WHERE id = ANY($1::uuid[])`, [runIds]);
      for (const s of states) {
        const end = (s.status === 'waiting' && s.gate_reason === 'client_approval') || ['completed', 'failed', 'stopped'].includes(s.status);
        if (end && !gatedAt.has(s.id)) gatedAt.set(s.id, Date.now());
      }
      maxInFlight = Math.max(maxInFlight, runIds.length - gatedAt.size);
    }
    if (arrived && gatedAt.size === runIds.length) break;
    await sleep(2_000);
  }
  const wallS = (Date.now() - t0) / 1000;
  sampling = false;
  await Promise.all([sampler, reads, arrivals]);

  const toGate = runIds.filter((id) => gatedAt.has(id)).map((id) => (gatedAt.get(id) - startedAt.get(id)) / 1000);
  const failed = states.filter((s) => s.status === 'failed');
  const gated = states.filter((s) => s.status === 'waiting' && s.gate_reason === 'client_approval');
  const dup = await q(`SELECT count(*)::int n FROM (SELECT step_id, task_id, provider_id, model, count(*) c FROM ai_usage WHERE run_id = ANY($1::uuid[]) GROUP BY 1, 2, 3, 4 HAVING count(*) > 1) x`, [runIds]);
  const failedSteps = await q(`SELECT count(*)::int n FROM workflow_steps WHERE run_id = ANY($1::uuid[]) AND status::text = 'failed'`, [runIds]);
  const p95 = pct(latencies, 95);
  const gateP50 = pct(toGate, 50);
  const gateP95 = pct(toGate, 95);
  const perHour = RUNS / (WINDOW_S / 3600);

  const checks = [
    { name: `${RUNS} runs started over ${WINDOW_S} s (${perHour.toFixed(0)}/h; 10k a month needs ~42/h at the busiest hour)`, ok: runIds.length === RUNS, detail: `${runIds.length} started` },
    { name: 'every run reached the approval gate', ok: gated.length + states.filter((s) => s.status === 'completed').length === RUNS, detail: `${gated.length} at the gate, ${failed.length} failed; last one ${wallS.toFixed(0)} s after the first start` },
    { name: `start → gate p95 ≤ ${GATE_P95_S} s (throughput keeps up with arrivals)`, ok: gateP95 !== null && gateP95 <= GATE_P95_S, detail: `p50 ${gateP50?.toFixed(0) ?? '–'} s, p95 ${gateP95?.toFixed(0) ?? '–'} s; at most ${maxInFlight} runs in flight` },
    { name: 'no failed steps', ok: failedSteps[0].n === 0, detail: `${failedSteps[0].n} failed steps` },
    { name: 'no double charges', ok: dup[0].n === 0, detail: `${dup[0].n} (step, task, provider, model) groups with more than one ai_usage row` },
    { name: 'API reads p95 ≤ 500 ms on a month of data', ok: p95 !== null && p95 <= 500, detail: `p50 ${pct(latencies, 50)?.toFixed(0) ?? '–'} ms, p95 ${p95?.toFixed(0) ?? '–'} ms, p99 ${pct(latencies, 99)?.toFixed(0) ?? '–'} ms over ${latencies.length} requests at ${READ_RPS}/s; ${errors} non-200/errors` },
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
    `# Stage 7 — 10k videos a month shape (${new Date().toISOString().slice(0, 16)}Z)`, '',
    `Shape: ${APIS.length} × ROLE=api, ${LANES.length} lane workers (${LANES.join(', ')}), one machine. Fake media: this measures orchestration, queues, the database and the API, not rendering (see docs/benchmarks for render speed).`, '',
    `Data: one workspace with a month of history: ${VIDEOS} videos and runs, ${seeded.ev} step events, ${seeded.ai} AI calls, ${seeded.po} published posts, ${seeded.an} analytics rows, ${seeded.au} audit rows; ${partitionNote}.`, '',
    `Arrivals: ${RUNS} new runs evenly over ${WINDOW_S} s (${perHour.toFixed(0)} an hour, over ${(perHour / 42).toFixed(0)}× the busiest hour of 10,000 videos a month).`, '',
    `Result: **${ok ? 'PASS' : 'FAIL'}**`, '',
    '| Check | Result | Detail |', '|---|---|---|', ...checks.map((c) => `| ${c.name} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.detail} |`), '',
    `## Read latency per endpoint (${READ_RPS} requests a second over both APIs, open loop)`, '',
    '| Endpoint | Requests | p50 | p95 | p99 |', '|---|---|---|---|---|',
    ...ENDPOINTS.map((e) => { const l = perEndpoint[e]; const f = (p) => (l.length ? `${pct(l, p).toFixed(0)} ms` : '–'); return `| \`${e}\` | ${l.length} | ${f(50)} | ${f(95)} | ${f(99)} |`; }), '',
  ].join('\n');
  fs.writeFileSync(path.join(HERE, 'SCALE10K.md'), md);
  log(ok ? 'SCALE 10K PASSED' : 'SCALE 10K FAILED');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); for (const p of procs) { try { process.kill(p.child.pid, 'SIGKILL'); } catch { /* gone */ } } process.exit(1); });
