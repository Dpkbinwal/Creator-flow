/**
 * Phase 9 load test: NFR-PERF-02 (API reads p95 ≤ 300 ms, p99 ≤ 800 ms) and NFR-PERF-07 (3 concurrent runs on the laptop,
 * API p95 ≤ 500 ms). docs/04 §2, docs/12.
 *
 * Usage (from apps/backend):  npm run load   (builds first)   |   node load/run-load.mjs
 *   LOAD_SKIP_SEED=1      reuse the data already in creatorflow_chaos (no schema reset)
 *   LOAD_SECONDS=20       seconds per endpoint per phase      LOAD_CONNECTIONS=20  concurrent connections
 *   LOAD_PHASES=idle,runs which phases to measure
 *
 * Starts its own built API (`node dist/main.js`, ROLE=all, :4101, its own QUEUE_PREFIX) against the database
 * `creatorflow_chaos` (schema reset + seeded unless LOAD_SKIP_SEED). Never touches the dev database or the shared
 * containers beyond its own queue prefix. Writes load/REPORT.md and load/logs/.
 *
 * Seed (realistic, mostly through the real API): 6 clients with simulated YouTube + Instagram accounts, 36 projects,
 * 24 completed fake-media runs (orchestration history, ai_usage), 4 real small-render runs (media, approvals; 2 approved
 * → really published to the simulated platforms + analytics), then SQL-bulk history: 25 published posts per account
 * over the last 60 days with daily analytics snapshots.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dotenv = require('dotenv');
const pg = require('pg');
const Redis = require('ioredis');
const autocannon = require('autocannon');
const { hash } = require('@node-rs/argon2');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
const REPO = path.resolve(BACKEND, '../..');
const LOG_DIR = path.join(HERE, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

dotenv.config({ path: path.join(REPO, '.env') });
const BASE_DB = process.env.DATABASE_URL;
if (!BASE_DB || !/\/creatorflow(\?|$)/.test(BASE_DB)) throw new Error('DATABASE_URL must point at the creatorflow database');
const LOAD_DB = BASE_DB.replace(/\/creatorflow(\?|$)/, '/creatorflow_chaos$1');

const PORT = Number(process.env.LOAD_PORT ?? 4101);
const ORIGIN = `http://localhost:${PORT}`;
const API = `${ORIGIN}/api/v1`;
const PREFIX = `cfload-${randomBytes(3).toString('hex')}`;
const SECONDS = Number(process.env.LOAD_SECONDS ?? 20);
const CONNECTIONS = Number(process.env.LOAD_CONNECTIONS ?? 20);
const PHASES = (process.env.LOAD_PHASES ?? 'idle,runs').split(',');
const DB_PARAMS = process.env.LOAD_DB_PARAMS ?? ''; // e.g. connection_limit=25 (experiments only; default = the app's Prisma default)
const REPORT_NAME = process.env.LOAD_REPORT ?? 'REPORT.md';
const SKIP_SEED = process.env.LOAD_SKIP_SEED === '1';
const PW = 'load-test-password-1';
const EMAIL = 'load-admin@load.local';
const CONCURRENT_RUNS = 3;

const ENDPOINTS = [
  '/projects',
  '/runs?status=active',
  '/dashboard',
  '/analytics/summary?range=30',
  '/approvals',
  '/posts',
  '/media',
  '/ops/summary',
];
const TARGETS = { idle: { p95: 300, p99: 800, ref: 'NFR-PERF-02' }, runs: { p95: 500, p99: null, ref: 'NFR-PERF-07' } };

const baseEnv = {
  ...process.env,
  NODE_ENV: 'development',
  ROLE: 'all',
  DATABASE_URL: DB_PARAMS ? `${LOAD_DB}${LOAD_DB.includes("?") ? "&" : "?"}${DB_PARAMS}` : LOAD_DB,
  PORT: String(PORT),
  QUEUE_PREFIX: PREFIX,
  WEB_ORIGINS: 'http://localhost:3000',
  ALLOW_INTERNAL_APPROVAL: 'true',
  AI_SIMULATE: 'true',
  PUBLISH_SIMULATE: 'true',
  LOCAL_VOICE: 'sim',
  RENDER_WIDTH: '108',
  RENDER_HEIGHT: '192',
  LOG_LEVEL: 'info',
  COOKIE_SECURE: 'false',
  PUBLISH_TICK_MS: '500',
  PUBLISH_POLL_MS: '500',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toISOString().slice(11, 23);
const log = (...a) => console.log(`[${ts()}]`, ...a);

// ───────────────────────── our own API process ─────────────────────────

const apiLog = fs.createWriteStream(path.join(LOG_DIR, 'api.log'), { flags: 'a' });
let api = null;

async function startApi(label, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(BACKEND, 'dist', 'main.js')], {
    cwd: BACKEND, env: { ...baseEnv, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const p = { child, pid: child.pid, exited: false, label };
  const onData = (d) => { for (const line of d.toString().split('\n')) if (line.trim()) apiLog.write(`${ts()} ${label} ${line}\n`); };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', (code) => { p.exited = true; apiLog.write(`${ts()} ${label} EXIT ${code}\n`); });
  log(`started API (${label}) pid=${child.pid} on :${PORT}`);
  const end = Date.now() + 90_000;
  while (Date.now() < end) {
    if (p.exited) throw new Error('API died during startup (see load/logs/api.log)');
    try { const r = await fetch(`${ORIGIN}/health`); if (r.ok) { api = p; return p; } } catch { /* not yet */ }
    await sleep(250);
  }
  throw new Error('API did not become healthy');
}

async function stopApi() {
  if (!api || api.exited) return;
  try { process.kill(api.pid, 'SIGKILL'); } catch { /* gone */ }
  const end = Date.now() + 10_000;
  while (!api.exited && Date.now() < end) await sleep(50);
  log(`stopped API pid=${api.pid}`);
}

// ───────────────────────── database ─────────────────────────

const pool = new pg.Pool({ connectionString: LOAD_DB, max: 4 });
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;

async function resetDatabase() {
  const admin = new pg.Client({ connectionString: BASE_DB });
  await admin.connect();
  const exists = (await admin.query(`SELECT 1 FROM pg_database WHERE datname = 'creatorflow_chaos'`)).rowCount;
  if (!exists) await admin.query('CREATE DATABASE creatorflow_chaos');
  await admin.end();
  const db = new pg.Client({ connectionString: LOAD_DB });
  await db.connect();
  await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await db.end();
  const r = spawnSync(process.execPath, ['scripts/prisma.mjs', 'migrate', 'deploy'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: LOAD_DB }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`migrate deploy failed:\n${r.stdout}\n${r.stderr}`);
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: LOAD_DB });
  try {
    const passwordHash = await hash(PW, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const ws = await prisma.workspace.create({ data: { name: 'Load-test agency' } });
    const user = await prisma.user.create({ data: { email: EMAIL, name: 'Load Admin', passwordHash } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'admin' } });
  } finally {
    await prisma.$disconnect();
  }
  log('creatorflow_chaos: schema reset, migrated, workspace + admin seeded');
}

// ───────────────────────── HTTP ─────────────────────────

let session;
async function http(method, url, body, { redirect = 'follow' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (session) { headers.cookie = session.cookie; if (method !== 'GET') headers['x-csrf-token'] = session.csrf; }
  const r = await fetch(url.startsWith('http') ? url : `${API}${url}`, { method, headers, redirect, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: r.status, body: json, headers: r.headers, text };
}
const ok = (r, what) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };

async function login() {
  session = undefined;
  const r = await http('POST', '/auth/login', { email: EMAIL, password: PW });
  ok(r, 'login');
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('cf_session='));
  session = { cookie, csrf: r.body.csrfToken };
}

async function connectSim(clientId, platform) {
  const r1 = await http('GET', `/social-accounts/connect/${platform}?clientId=${clientId}&returnTo=/social`, undefined, { redirect: 'manual' });
  if (r1.status !== 302) throw new Error(`connect ${platform}: ${r1.status}`);
  const consent = await http('GET', new URL(r1.headers.get('location'), ORIGIN).toString());
  const allow = /href="(\/api\/v1\/social-accounts\/callback\/[^"]+code=[^"]+)"/.exec(consent.text)?.[1];
  if (!allow) throw new Error(`no Allow link on the ${platform} consent page`);
  const r3 = await http('GET', `${ORIGIN}${allow.replace(/&amp;/g, '&')}`, undefined, { redirect: 'manual' });
  if (r3.status !== 302) throw new Error(`callback ${platform}: ${r3.status}`);
}

const runRow = async (id) => (await q(`SELECT status::text, gate_reason FROM workflow_runs WHERE id = $1`, [id]))[0];
async function waitRuns(ids, pred, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const rows = await Promise.all(ids.map(runRow));
    if (rows.every(pred)) return rows;
    if (rows.some((r) => r.status === 'failed')) throw new Error(`${what}: a run failed`);
    const stuck = rows.filter((r) => r.status === 'waiting' && r.gate_reason !== 'client_approval');
    if (stuck.length) throw new Error(`${what}: run waiting at ${stuck.map((r) => r.gate_reason).join(', ')}`);
    await sleep(1000);
  }
  throw new Error(`${what}: timeout (${(await Promise.all(ids.map(runRow))).map((r) => `${r.status}/${r.gate_reason ?? '-'}`).join(' ')})`);
}
const atApproval = (r) => r.status === 'waiting' && r.gate_reason === 'client_approval';
const approve = (id) => http('POST', `/runs/${id}/gates/approval`, { decision: 'approved' }).then((r) => ok(r, 'approve'));

async function newProject(clientId, title) {
  return ok(await http('POST', '/projects', { clientId, title, targetSeconds: 15, videoMode: 'cheap' }), 'create project').id;
}
async function startRun(projectId, title, fake) {
  const body = { templateKey: 'topic', topic: `${title}: five quick tips`, targetSeconds: 15, ...(fake ? { simulate: { fakeMedia: true } } : {}) };
  return ok(await http('POST', `/projects/${projectId}/runs`, body), 'start run').runId;
}

// ───────────────────────── seed ─────────────────────────

async function seed() {
  const t0 = Date.now();
  await login();
  const clients = [];
  const names = ['Brew & Bean Cafés', 'Northside Fitness', 'Lumen Dental', 'Kite Travel Co', 'Oakridge Realty', 'Pixel Pet Care'];
  for (const name of names) {
    const c = ok(await http('POST', '/clients', { name, defaultPlatforms: ['youtube', 'instagram'] }), 'create client');
    await connectSim(c.id, 'youtube');
    await connectSim(c.id, 'instagram');
    // Workaround (reported bug): the simulated adapter derives externalId from clientId.slice(0, 8), which for UUIDv7 is
    // only the timestamp prefix, so clients created within ~65 s share it and the next connect would take this account
    // over. Make this client's simulated ids unique before connecting the next client.
    await q(`UPDATE social_accounts SET external_id = external_id || '-' || replace(client_id::text, '-', '') WHERE client_id = $1`, [c.id]);
    const projects = [];
    for (let i = 1; i <= 6; i++) projects.push(await newProject(c.id, `${name.split(' ')[0]} video ${i}`));
    clients.push({ id: c.id, name, projects });
  }
  log(`seed: ${clients.length} clients, ${clients.length * 2} simulated accounts, ${clients.length * 6} projects`);

  // 24 completed fake-media runs: orchestration history + ai_usage.
  const fakeIds = [];
  for (const c of clients) for (const p of c.projects.slice(0, 4)) fakeIds.push(await startRun(p, `${c.name} history`, true));
  await waitRuns(fakeIds, atApproval, 600_000, 'fake runs to approval');
  for (const id of fakeIds) await approve(id);
  await waitRuns(fakeIds, (r) => r.status === 'completed', 300_000, 'fake runs to completion');
  log(`seed: ${fakeIds.length} fake-media runs completed`);

  // 4 real small-render runs: media assets, versions, approvals; 2 approved → published to the simulated platforms.
  const realIds = [];
  for (const c of clients.slice(0, 4)) realIds.push(await startRun(c.projects[4], `${c.name} real`, false));
  await waitRuns(realIds, atApproval, 1_200_000, 'real runs to approval');
  log(`seed: ${realIds.length} real runs at the approval gate (${Math.round((Date.now() - t0) / 1000)} s so far)`);
  for (const id of realIds.slice(0, 2)) await approve(id);
  await waitRuns(realIds.slice(0, 2), (r) => r.status === 'completed', 600_000, 'approved real runs to completion');
  // Publishing is asynchronous (the publish scheduler claims queued posts): give the simulated platforms a moment.
  let published = [{ n: 0 }];
  for (let i = 0; i < 60 && published[0].n < 4; i++) { await sleep(1000); published = await q(`SELECT count(*)::int n FROM posts WHERE status = 'published'`); }
  log(`seed: 2 real runs approved and completed (${published[0].n} posts published to the simulated platforms); 2 left pending approval`);

  // SQL bulk history: 25 published posts per account over 60 days with daily snapshots for (up to) 30 days.
  const [ws] = await q(`SELECT id FROM workspaces LIMIT 1`);
  const versions = await q(`SELECT DISTINCT media_version_id FROM approvals`);
  const accounts = await q(`SELECT a.id, a.platform::text, a.client_id, (SELECT id FROM projects p WHERE p.client_id = a.client_id ORDER BY created_at LIMIT 1) project_id FROM social_accounts a`);
  let posts = 0, snaps = 0, vseq = 1000;
  for (const a of accounts) {
    for (let i = 0; i < 25; i++) {
      const id = randomUUID();
      const publishedAt = new Date(Date.now() - (i * 2.4 + Math.random()) * 86_400_000);
      // One live post per (version, account): each history post gets its own immutable version (a copy of a real render).
      const vid = randomUUID();
      await q(`INSERT INTO media_versions (id, workspace_id, project_id, version, format, asset_id, thumb_asset_id, sha256, duration_ms, width, height, fps, size_bytes, qc_status, created_at)
               SELECT $1, workspace_id, $2, $3, format, asset_id, thumb_asset_id, sha256, duration_ms, width, height, fps, size_bytes, 'pass', $4 FROM media_versions WHERE id = $5`,
        [vid, a.project_id, vseq++, publishedAt, versions[i % versions.length].media_version_id]);
      await q(`INSERT INTO posts (id, workspace_id, project_id, client_id, media_version_id, account_id, platform, title, caption, hashtags, status, external_post_id, permalink, published_at, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7::"Platform", $8, $9, $10, 'published', $11, $12, $13, $13, $13)`,
        [id, ws.id, a.project_id, a.client_id, vid, a.id, a.platform, `History post ${i + 1}`, 'Seeded history post #loadtest', ['#loadtest'], `ext-${id.slice(0, 12)}`, `${ORIGIN}/api/v1/sim-platform/${a.platform}/ext-${id.slice(0, 12)}`, publishedAt]);
      posts++;
      const days = Math.min(30, Math.floor((Date.now() - publishedAt.getTime()) / 86_400_000));
      let views = 0;
      for (let d = 0; d <= days; d++) {
        views += Math.round(200 + Math.random() * 800 / (d + 1));
        const day = new Date(publishedAt.getTime() + d * 86_400_000).toISOString().slice(0, 10);
        await q(`INSERT INTO analytics_snapshots (id, workspace_id, post_id, day, views, likes, comments, shares, watch_time_s) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
          [randomUUID(), ws.id, id, day, views, Math.round(views * 0.06), Math.round(views * 0.008), Math.round(views * 0.004), views * 9]);
        snaps++;
      }
    }
  }
  // Stored daily changes for the bulk-inserted history (the app fills them on every pull; migration 0012).
  await q(`UPDATE analytics_snapshots a SET d_views = x.dv, d_likes = x.dl, d_comments = x.dc, d_shares = x.ds, d_watch_s = x.dw FROM (SELECT id, GREATEST(views - COALESCE(LAG(views) OVER w, 0), 0) dv, GREATEST(likes - COALESCE(LAG(likes) OVER w, 0), 0) dl, GREATEST(comments - COALESCE(LAG(comments) OVER w, 0), 0) dc, GREATEST(shares - COALESCE(LAG(shares) OVER w, 0), 0) ds, GREATEST(watch_time_s - COALESCE(LAG(watch_time_s) OVER w, 0), 0) dw FROM analytics_snapshots WINDOW w AS (PARTITION BY post_id ORDER BY day)) x WHERE a.id = x.id`);
  await q('ANALYZE');
  log(`seed: SQL history ${posts} posts, ${snaps} analytics snapshots; seed took ${Math.round((Date.now() - t0) / 1000)} s`);
}

async function datasetSummary() {
  const tables = ['clients', 'projects', 'workflow_runs', 'workflow_steps', 'step_tasks', 'step_events', 'ai_usage', 'media_assets', 'media_versions', 'approvals', 'social_accounts', 'posts', 'analytics_snapshots', 'alerts', 'audit_logs'];
  const out = {};
  for (const t of tables) {
    try { out[t] = (await q(`SELECT count(*)::int n FROM ${t}`))[0].n; } catch { out[t] = '-'; }
  }
  return out;
}

// ───────────────────────── measurement ─────────────────────────

const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN;

async function measure(endpoint, seconds = SECONDS) {
  const lat = [];
  const codes = {};
  const inst = autocannon({
    url: `${API}${endpoint}`,
    connections: CONNECTIONS,
    duration: seconds,
    headers: { cookie: session.cookie, accept: 'application/json' },
    timeout: 30,
  });
  inst.on('response', (_client, status, _bytes, ms) => { lat.push(ms); codes[status] = (codes[status] ?? 0) + 1; });
  const res = await new Promise((resolve, reject) => inst.on('done', resolve).on('error', reject));
  lat.sort((a, b) => a - b);
  const r = (x) => Math.round(x * 10) / 10;
  return {
    endpoint, requests: lat.length, rps: r(lat.length / seconds), codes, errors: res.errors, timeouts: res.timeouts, non2xx: res.non2xx,
    p50: r(pct(lat, 50)), p95: r(pct(lat, 95)), p99: r(pct(lat, 99)), max: r(lat[lat.length - 1] ?? NaN), mean: r(lat.reduce((s, x) => s + x, 0) / (lat.length || 1)),
    bytes: Math.round(res.throughput.total / Math.max(1, lat.length)),
  };
}

/** A single request at a time: the service time without queueing (context for the 20-connection numbers). */
async function serial(endpoint, n = 30) {
  const lat = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await fetch(`${API}${endpoint}`, { headers: { cookie: session.cookie } }).then((r) => r.arrayBuffer());
    lat.push(performance.now() - t);
  }
  lat.sort((a, b) => a - b);
  return { p50: Math.round(pct(lat, 50) * 10) / 10, p95: Math.round(pct(lat, 95) * 10) / 10 };
}

// ───────────────────────── 3 concurrent runs (NFR-PERF-07) ─────────────────────────

const runLoad = { ids: [], started: 0, approved: 0, completed: 0, samples: [], stop: false, clientIdx: 0, errors: [] };

/** Keeps CONCURRENT_RUNS real runs working (not parked at a gate): approves at the gate, starts a new run when one is done. */
async function keepRunsBusy() {
  const clients = await q(`SELECT id FROM clients ORDER BY created_at`);
  while (!runLoad.stop) {
    try {
      const rows = runLoad.ids.length ? await q(`SELECT id, status::text, gate_reason FROM workflow_runs WHERE id = ANY($1::uuid[])`, [runLoad.ids]) : [];
      for (const r of rows) if (r.status === 'waiting' && r.gate_reason === 'client_approval' && !runLoad[`a${r.id}`]) { runLoad[`a${r.id}`] = 1; await approve(r.id); runLoad.approved++; }
      const working = rows.filter((r) => r.status === 'running' || (r.status === 'waiting' && r.gate_reason === 'client_approval'));
      runLoad.completed = rows.filter((r) => r.status === 'completed').length;
      for (const r of rows.filter((x) => x.status === 'failed' && !runLoad[`f${x.id}`])) { runLoad[`f${r.id}`] = 1; runLoad.errors.push(`run ${r.id} failed`); }
      for (let i = working.length; i < CONCURRENT_RUNS; i++) {
        const c = clients[runLoad.clientIdx++ % clients.length];
        const pid = await newProject(c.id, `Load run ${runLoad.started + 1}`);
        runLoad.ids.push(await startRun(pid, `Load run ${runLoad.started + 1}`, false));
        runLoad.started++;
      }
      const active = await q(`SELECT s.node, count(*)::int n FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE r.id = ANY($1::uuid[]) AND s.status IN ('running', 'queued') GROUP BY 1`, [runLoad.ids]);
      runLoad.samples.push({ at: Date.now(), working: working.length, steps: Object.fromEntries(active.map((a) => [a.node, a.n])) });
    } catch (e) { runLoad.errors.push(e.message); }
    await sleep(2000);
  }
}

// ───────────────────────── report ─────────────────────────

function machine() {
  const cpus = os.cpus();
  return { cpu: `${cpus[0]?.model?.trim()} × ${cpus.length} logical`, ramGb: Math.round(os.totalmem() / 2 ** 30), os: `${os.type()} ${os.release()}`, node: process.version };
}

function writeReport(meta, phases) {
  const row = (m, t) => `| \`${m.endpoint}\` | ${m.requests} | ${m.rps} | ${m.p50} | ${m.p95} ${m.p95 <= t.p95 ? '✅' : '❌'} | ${m.p99}${t.p99 ? ` ${m.p99 <= t.p99 ? '✅' : '❌'}` : ''} | ${m.max} | ${m.serial ? `${m.serial.p50} / ${m.serial.p95}` : '-'} | ${m.non2xx + m.errors + m.timeouts} | ${Math.round(m.bytes / 102.4) / 10} |`;
  const verdict = (k) => {
    const t = TARGETS[k];
    const ms = phases[k] ?? [];
    if (!ms.length) return 'not measured';
    const bad = ms.filter((m) => m.p95 > t.p95 || (t.p99 && m.p99 > t.p99) || m.non2xx + m.errors + m.timeouts > 0);
    return bad.length ? `❌ FAIL (${bad.map((m) => `\`${m.endpoint}\``).join(', ')})` : '✅ PASS';
  };
  const md = [
    '# Load test — API read latency (NFR-PERF-02, NFR-PERF-07)',
    '',
    `Run: ${meta.started} → ${meta.finished} · harness \`apps/backend/load/run-load.mjs\` · built API \`node dist/main.js\` ROLE=all on :${PORT} (API + worker in one process, like the laptop install), QUEUE_PREFIX \`${PREFIX}\`, database \`creatorflow_chaos\`, Docker Compose Postgres 16 / Redis 7 / RustFS. Load generator: autocannon, ${CONNECTIONS} connections × ${SECONDS} s per endpoint, no think time (closed loop: every connection fires its next request as soon as the last one returns), authenticated admin session. Percentiles are computed from every individual response time. API DATABASE_URL parameters: ${meta.dbParams}.`,
    '',
    `Machine: ${meta.machine.cpu}, ${meta.machine.ramGb} GB RAM, ${meta.machine.os}, Node ${meta.machine.node}. Load generator, API, Postgres, Redis and RustFS all on the same laptop; the user's own dev backend (:4000) was running alongside.`,
    '',
    `Dataset: ${Object.entries(meta.dataset).map(([k, v]) => `${k} ${v}`).join(', ')}.`,
    '',
    '## Results',
    '',
    '| Target | Result |',
    '|---|---|',
    `| NFR-PERF-02 — reads, idle system: p95 ≤ 300 ms, p99 ≤ 800 ms | ${verdict('idle')} |`,
    `| NFR-PERF-07 — reads while ${CONCURRENT_RUNS} runs render: p95 ≤ 500 ms | ${verdict('runs')} |`,
    '',
    ...Object.entries(phases).flatMap(([k, ms]) => [
      `### ${k === 'idle' ? 'Idle system (NFR-PERF-02)' : `${CONCURRENT_RUNS} concurrent real runs (NFR-PERF-07)`}`,
      '',
      k === 'runs' ? `${meta.runs}` : '',
      '',
      '| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...ms.map((m) => row(m, TARGETS[k])),
      '',
    ]),
    '*1 conn* = 30 sequential requests (no concurrency) measured just before the 20-connection test: the service time of one request without queueing.',
    '',
    meta.notes ? `## Notes\n\n${meta.notes}\n` : '',
    'Raw results: `apps/backend/load/logs/results.json`; API log: `apps/backend/load/logs/api.log`.',
    '',
  ].join('\n');
  const reportPath = path.join(HERE, REPORT_NAME);
  const marker = '<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->';
  let kept = '';
  try { const old = fs.readFileSync(reportPath, 'utf8'); const i = old.indexOf(marker); if (i >= 0) kept = old.slice(i + marker.length).replace(/^\n+/, ''); } catch { /* first run */ }
  fs.writeFileSync(reportPath, `${md}\n${marker}\n\n${kept}`);
  fs.writeFileSync(path.join(LOG_DIR, REPORT_NAME === 'REPORT.md' ? 'results.json' : REPORT_NAME.replace(/.md$/, '.json')), JSON.stringify({ meta, phases }, null, 2));
}

// ───────────────────────── main ─────────────────────────

async function cleanupRedis() {
  try {
    const r = new Redis(baseEnv.REDIS_URL, { maxRetriesPerRequest: 2 });
    r.on('error', () => {});
    let cursor = '0';
    do {
      const [next, keys] = await r.scan(cursor, 'MATCH', `${PREFIX}:*`, 'COUNT', 500);
      cursor = next;
      if (keys.length) await r.del(...keys);
    } while (cursor !== '0');
    r.disconnect();
  } catch { /* best effort */ }
}

async function main() {
  const meta = { started: new Date().toISOString(), prefix: PREFIX, machine: machine(), connections: CONNECTIONS, seconds: SECONDS, dbParams: DB_PARAMS || "none (Prisma default pool: 2 × physical cores + 1)" };
  if (!fs.existsSync(path.join(BACKEND, 'dist', 'main.js'))) throw new Error('dist/main.js missing: build first');
  log(`load test · prefix ${PREFIX} · ${CONNECTIONS} connections × ${SECONDS} s · phases ${PHASES.join(', ')}`);

  if (!SKIP_SEED) {
    await resetDatabase();
    await startApi('seed', { FAKE_SPEED: '0.1' }); // fast simulated content steps while seeding
    await seed();
    await stopApi();
    await cleanupRedis();
  }
  meta.dataset = await datasetSummary();

  await startApi('measure', { FAKE_SPEED: '1' }); // production-like simulated provider latencies
  await login();
  for (const e of ENDPOINTS) ok(await http('GET', e), `GET ${e}`); // warm up + sanity
  await measure('/projects', 5); // JIT / pool warm-up, discarded

  const phases = {};
  if (PHASES.includes('idle')) {
    phases.idle = [];
    for (const e of ENDPOINTS) {
      const s = await serial(e);
      const m = await measure(e);
      m.serial = s;
      phases.idle.push(m);
      log(`idle  ${e.padEnd(30)} p50 ${m.p50} p95 ${m.p95} p99 ${m.p99} ms · ${m.rps} req/s · non2xx ${m.non2xx}`);
    }
  }
  if (PHASES.includes('runs')) {
    const loop = keepRunsBusy();
    // Let the runs get past the quick content steps into voice/image/video/edit.
    const t = Date.now();
    while (Date.now() - t < 120_000) {
      const last = runLoad.samples.at(-1);
      if (last && Object.keys(last.steps).some((n) => ['image', 'video', 'edit', 'qc'].includes(n))) break;
      await sleep(1000);
    }
    const tStart = Date.now();
    phases.runs = [];
    for (const e of ENDPOINTS) {
      const s = await serial(e);
      const m = await measure(e);
      m.serial = s;
      const win = runLoad.samples.filter((x) => x.at >= Date.now() - SECONDS * 1000);
      m.activeSteps = win.map((x) => Object.entries(x.steps).map(([n, c]) => `${n}:${c}`).join(' ')).filter(Boolean);
      m.working = win.length ? Math.min(...win.map((x) => x.working)) : null;
      phases.runs.push(m);
      log(`runs  ${e.padEnd(30)} p50 ${m.p50} p95 ${m.p95} p99 ${m.p99} ms · ${m.rps} req/s · non2xx ${m.non2xx} · min working runs ${m.working} · ${[...new Set(m.activeSteps)].slice(0, 3).join(' | ')}`);
    }
    runLoad.stop = true;
    await loop;
    const steps = {};
    for (const s of runLoad.samples.filter((x) => x.at >= tStart)) for (const [n, c] of Object.entries(s.steps)) steps[n] = Math.max(steps[n] ?? 0, c);
    meta.runs = `Runs: template \`topic\`, 15 s, Cheap, real renders at 108×192 (LOCAL_VOICE=sim, simulated AI providers at FAKE_SPEED=1). A keeper loop held ${CONCURRENT_RUNS} runs working the whole time (approving at the gate and starting a new run when one completed): ${runLoad.started} runs started, ${runLoad.approved} approved, ${runLoad.completed} completed during the test${runLoad.errors.length ? `; errors: ${[...new Set(runLoad.errors)].join('; ')}` : ''}. Max concurrently active steps seen while measuring: ${Object.entries(steps).map(([n, c]) => `${n} ${c}`).join(', ')}.`;
    for (const id of runLoad.ids) await http('POST', `/runs/${id}/commands`, { command: 'stop' }).catch(() => {});
  }
  meta.finished = new Date().toISOString();
  writeReport(meta, phases);
  log('report: apps/backend/load/REPORT.md');
}

let exiting = false;
async function shutdown(code) {
  if (exiting) return;
  exiting = true;
  runLoad.stop = true;
  await stopApi();
  await cleanupRedis();
  await pool.end().catch(() => {});
  apiLog.end();
  process.exit(code);
}
process.on('SIGINT', () => shutdown(130));
main().then(() => shutdown(0), (e) => { console.error(e); shutdown(1); });
