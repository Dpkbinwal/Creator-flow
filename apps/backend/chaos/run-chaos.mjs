/**
 * Chaos harness for the orchestration core (docs/12 §4, docs/07 §2–6). Phase 2 exit gate, extended in Phase 9 (CH-03).
 *
 * Runs CH-01, CH-02, CH-03, CH-03b, CH-04, CH-05, CH-05b and CH-06 against the real app (`node dist/main.js`,
 * ROLE=api and ROLE=worker as separate processes) and the Docker Compose Postgres + Redis.
 * Each scenario starts a fresh `topic` run, injects the fault while the `video` fan-out step is
 * mid-scene, drives the run through the client-approval gate, then checks invariants in Postgres
 * and writes chaos/REPORT.md.
 *
 * Usage (from apps/backend):  npm run chaos   (builds first)   |   node chaos/run-chaos.mjs [CH-01 CH-04 ...]
 *   CHAOS_REPEAT=2 runs every listed scenario twice. Default list: CH-01 CH-02 CH-03 CH-03b — the scenarios that only
 *   touch the harness's own processes. CH-04/05/05b/06 restart or flush the SHARED Docker Redis/Postgres and must be
 *   named explicitly (never while other apps use those containers).
 * Isolation: database `creatorflow_chaos` (schema reset each run), a unique QUEUE_PREFIX, API on :4100.
 * Runs use `simulate.fakeMedia` (instant image/video/edit/qc/approval/publish/analytics fakes): this is orchestration chaos,
 * real renders are covered by the phase5/render specs. A fault-free BASELINE run first records the expected ai_usage rows
 * per step; every scenario must match it exactly (no double charge, nothing missing).
 * CH-03 (laptop sleep): the worker freezes its own event loop (src/platform/chaos.ts, CHAOS_FREEZE_FILE) for
 * CHAOS_FREEZE_MS (default 180 s) — far longer than the 5 s BullMQ lock — then resumes.
 */
import { execSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dotenv = require('dotenv');
const pg = require('pg');
const { QueueEvents } = require('bullmq');
const Redis = require('ioredis');
const { hash } = require('@node-rs/argon2');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
const REPO = path.resolve(BACKEND, '../..');
const COMPOSE = path.join(REPO, 'docker-compose.yml');
const LOG_DIR = path.join(HERE, 'logs');

dotenv.config({ path: path.join(REPO, '.env') }); // does not override anything already set
const BASE_DB = process.env.DATABASE_URL;
if (!BASE_DB || !/\/creatorflow(\?|$)/.test(BASE_DB)) throw new Error('DATABASE_URL must point at the creatorflow database');
const CHAOS_DB = BASE_DB.replace(/\/creatorflow(\?|$)/, '/creatorflow_chaos$1');

const PORT = Number(process.env.CHAOS_PORT ?? 4100);
const API = `http://localhost:${PORT}/api/v1`;
const PREFIX = `cfchaos-${randomBytes(3).toString('hex')}`;
const FAKE_SPEED = process.env.CHAOS_FAKE_SPEED ?? '0.4'; // video scene = 1 s: a comfortable mid-scene window
// 2 scenes at a time (default 5): at the fault some scenes are done, some in flight and some still waiting in Redis.
const SCENE_CONCURRENCY = process.env.CHAOS_SCENE_CONCURRENCY ?? '2';
const PW = 'chaos-harness-password-1';
const EMAIL = 'chaos-admin@chaos.local';
let EXPECTED = null; // { total, byNode } from the fault-free BASELINE run (ai_usage rows per step)
const FREEZE_MS = Number(process.env.CHAOS_FREEZE_MS ?? 180_000); // CH-03: worker "laptop sleep"
const REPEAT = Math.max(1, Number(process.env.CHAOS_REPEAT ?? 1));
const RECOVERY_BUDGET_MS = 120_000; // docs/12 CH-05: reconciler rebuilds the queues within 2 min
const PHASE_TIMEOUT_MS = 180_000;

const childEnv = {
  ...process.env,
  NODE_ENV: 'development',
  DATABASE_URL: CHAOS_DB,
  PORT: String(PORT),
  QUEUE_PREFIX: PREFIX,
  FAKE_SPEED,
  AI_CLOUD_CONCURRENCY: SCENE_CONCURRENCY,
  BACKOFF_SCALE: '0.01',
  STEP_TIMEOUT_SCALE: '1',
  RELAY_MS: '200',
  RECONCILE_MS: '2000',
  RECONCILE_GRACE_MS: '1000',
  WORKER_LOCK_MS: '5000',
  WORKER_STALLED_MS: '2000',
  WEB_ORIGINS: 'http://localhost:3000',
  ALLOW_INTERNAL_APPROVAL: 'true',
  LOG_LEVEL: 'info',
  COOKIE_SECURE: 'false',
  AI_SIMULATE: 'true',
  PUBLISH_SIMULATE: 'true',
  LOCAL_VOICE: 'sim', // instant voice engines
  RENDER_WIDTH: '108', // in case anything renders for real (fakeMedia keeps media on instant fakes)
  RENDER_HEIGHT: '192',
};
const freezeFile = (name) => path.join(LOG_DIR, `freeze-${PREFIX}-${name.replace('#', '')}.ms`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (ms) => Math.round(ms / 100) / 10;
const ts = () => new Date().toISOString().slice(11, 23);
const log = (...a) => console.log(`[${ts()}]`, ...a);

// ───────────────────────── processes (only ones we spawn) ─────────────────────────

fs.mkdirSync(LOG_DIR, { recursive: true });
const procLog = fs.createWriteStream(path.join(LOG_DIR, 'processes.log'), { flags: 'w' });
const live = new Set();
let procSeq = 0;
const unexpectedExits = [];

function startProc(role) {
  const name = `${role}#${++procSeq}`;
  const extra = role === 'worker' ? { CHAOS_FREEZE_FILE: freezeFile(name) } : {};
  const child = spawn(process.execPath, [path.join(BACKEND, 'dist', 'main.js')], {
    cwd: BACKEND, env: { ...childEnv, ROLE: role, ...extra }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const p = { name, role, child, pid: child.pid, out: '', killed: false, exited: false, freezeFile: extra.CHAOS_FREEZE_FILE };
  const onData = (d) => {
    const s = d.toString();
    if (p.out.length < 2_000_000) p.out += s;
    for (const line of s.split('\n')) if (line.trim()) procLog.write(`${ts()} ${name} ${line}\n`);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', (code, sig) => {
    p.exited = true;
    live.delete(p);
    procLog.write(`${ts()} ${name} EXIT code=${code} signal=${sig}\n`);
    if (!p.killed) { unexpectedExits.push(`${name} exited unexpectedly (code ${code})`); log(`!! ${name} exited unexpectedly (code ${code})`); }
  });
  live.add(p);
  log(`started ${name} pid=${child.pid}`);
  return p;
}

function killProc(p) {
  if (!p || p.exited) return;
  p.killed = true;
  try { process.kill(p.pid, 'SIGKILL'); } catch { /* already gone */ }
  log(`SIGKILL ${p.name} pid=${p.pid}`);
}

async function waitExit(p, ms = 10_000) {
  const end = Date.now() + ms;
  while (!p.exited && Date.now() < end) await sleep(50);
}

async function startApi() {
  const p = startProc('api');
  const ok = await waitFor(async () => {
    if (p.exited) throw new Error(`${p.name} died during startup`);
    const r = await fetch(`http://localhost:${PORT}/health`);
    return r.ok && (await r.json()).status === 'ok';
  }, 60_000, { rethrow: /died/ });
  if (!ok) throw new Error(`${p.name} did not become healthy`);
  return p;
}

async function startWorker() {
  const p = startProc('worker');
  const ok = await waitFor(async () => {
    if (p.exited) throw new Error(`${p.name} died during startup`);
    return p.out.includes('orchestration processors, relay and reconciler started');
  }, 60_000, { rethrow: /died/ });
  if (!ok) throw new Error(`${p.name} did not start its processors`);
  return p;
}

function compose(args) {
  const t = Date.now();
  execSync(`docker compose -f "${COMPOSE}" ${args}`, { cwd: REPO, stdio: 'pipe', timeout: 120_000 });
  log(`docker compose ${args} (${secs(Date.now() - t)} s)`);
}

// ───────────────────────── database ─────────────────────────

let pool;
function newPool() {
  const p = new pg.Pool({ connectionString: CHAOS_DB, max: 4, connectionTimeoutMillis: 3000 });
  p.on('error', () => {}); // idle clients die when Postgres restarts (CH-06); queries are retried by waitFor
  return p;
}
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;

/** Polls fn until truthy; DB/HTTP errors (infra restarting) count as "not yet". */
async function waitFor(fn, ms, { every = 100, rethrow } = {}) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      if (rethrow && rethrow.test(String(e?.message))) throw e;
    }
    await sleep(every);
  }
  return null;
}

async function resetDatabase() {
  const admin = new pg.Client({ connectionString: BASE_DB });
  await admin.connect();
  const exists = (await admin.query(`SELECT 1 FROM pg_database WHERE datname = 'creatorflow_chaos'`)).rowCount;
  if (!exists) { await admin.query('CREATE DATABASE creatorflow_chaos'); log('created database creatorflow_chaos'); }
  await admin.end();

  const db = new pg.Client({ connectionString: CHAOS_DB });
  await db.connect();
  await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await db.end();

  const r = spawnSync(process.execPath, ['scripts/prisma.mjs', 'migrate', 'deploy'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: CHAOS_DB }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`migrate deploy failed:\n${r.stdout}\n${r.stderr}`);
  log('creatorflow_chaos: schema reset + migrations applied');

  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: CHAOS_DB });
  try {
    const passwordHash = await hash(PW, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const ws = await prisma.workspace.create({ data: { name: 'Chaos workspace' } });
    const user = await prisma.user.create({ data: { email: EMAIL, name: 'Chaos Admin', passwordHash } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'admin' } });
  } finally {
    await prisma.$disconnect();
  }
  log('seeded workspace + admin');
}

// ───────────────────────── HTTP API ─────────────────────────

let session; // { cookie, csrf }
let ipSeq = 1;

async function http(method, url, body) {
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': `10.123.${Math.floor(ipSeq / 250)}.${ipSeq % 250 + 1}` };
  if (session) { headers.cookie = session.cookie; if (method !== 'GET') headers['x-csrf-token'] = session.csrf; }
  const r = await fetch(`${API}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: r.status, body: json, headers: r.headers };
}

async function login() {
  ipSeq++;
  session = undefined;
  const r = await http('POST', '/auth/login', { email: EMAIL, password: PW });
  if (r.status !== 200) throw new Error(`login failed: ${r.status} ${JSON.stringify(r.body)}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('cf_session='));
  session = { cookie, csrf: r.body.csrfToken };
}

async function expectOk(r, what) {
  if (r.status >= 300) throw new Error(`${what} failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

async function newRun(title) {
  const c = await expectOk(await http('POST', '/clients', { name: `Client ${title}`, defaultPlatforms: ['youtube'] }), 'create client');
  const p = await expectOk(await http('POST', '/projects', { clientId: c.id, title }), 'create project');
  const r = await http('POST', `/projects/${p.id}/runs`, { templateKey: 'topic', topic: `Chaos topic ${title}`, simulate: { fakeMedia: true } });
  if (r.status !== 201) throw new Error(`start run failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.runId;
}

// ───────────────────────── run state from Postgres ─────────────────────────

const runRow = async (runId) => (await q(`SELECT status::text, gate_reason, cost_actual::text FROM workflow_runs WHERE id = $1`, [runId]))[0];
const stepRows = (runId) => q(`SELECT id, node, status::text, attempt, job_id FROM workflow_steps WHERE run_id = $1 ORDER BY position`, [runId]);
const taskRows = (runId, node) => q(
  `SELECT t.id, t.scene_no, t.status::text, t.attempt FROM step_tasks t JOIN workflow_steps s ON s.id = t.step_id
   WHERE t.run_id = $1 AND s.node = $2 ORDER BY t.scene_no`, [runId, node]);

const summarizeTasks = (tasks) => {
  const c = {};
  for (const t of tasks) c[t.status] = (c[t.status] ?? 0) + 1;
  return Object.entries(c).map(([k, v]) => `${k}:${v}`).join(' ');
};

/** Mid-scene: the video step has scenes done, scenes in flight, and scenes still waiting in the queue. */
async function waitMidVideo(runId) {
  return waitFor(async () => {
    const tasks = await taskRows(runId, 'video');
    const done = tasks.filter((t) => t.status === 'succeeded').length;
    const running = tasks.filter((t) => t.status === 'running').length;
    const queued = tasks.filter((t) => t.status === 'queued').length;
    return tasks.length === 8 && done >= 1 && running >= 1 && queued >= 2 ? tasks : null;
  }, 90_000, { every: 25 });
}

const atApprovalGate = async (runId) => {
  const r = await runRow(runId);
  return r?.status === 'waiting' && r.gate_reason === 'client_approval';
};

// ───────────────────────── invariants ─────────────────────────

async function verify(runId) {
  const run = await runRow(runId);
  const steps = await stepRows(runId);
  const enabled = steps.filter((s) => s.status !== 'disabled');
  const outputs = await q(`SELECT step_id, count(*)::int n FROM step_outputs WHERE run_id = $1 GROUP BY step_id`, [runId]);
  const outByStep = new Map(outputs.map((o) => [o.step_id, o.n]));
  const [usage] = await q(`SELECT count(*)::int n, coalesce(sum(cost), 0)::text cost FROM ai_usage WHERE run_id = $1`, [runId]);
  const usageRows = await q(
    `SELECT s.node, u.task_id IS NOT NULL AS scene, count(*)::int n, count(DISTINCT coalesce(u.task_id::text, '-'))::int calls
     FROM ai_usage u JOIN workflow_steps s ON s.id = u.step_id WHERE u.run_id = $1 GROUP BY 1, 2 ORDER BY 1`, [runId]);
  const byNode = Object.fromEntries(usageRows.map((r) => [r.node, r.n]));
  // Max rows recorded for one (step, task): a duplicate charge shows up as a per-call count above the baseline's.
  const perCall = await q(
    `SELECT s.node, max(c)::int mx FROM (SELECT step_id, task_id, count(*) c FROM ai_usage WHERE run_id = $1 GROUP BY 1, 2) x
     JOIN workflow_steps s ON s.id = x.step_id GROUP BY 1`, [runId]);
  const perCallMax = Object.fromEntries(perCall.map((r) => [r.node, r.mx]));
  const tasks = await q(`SELECT t.scene_no, s.node, t.status::text, t.attempt FROM step_tasks t JOIN workflow_steps s ON s.id = t.step_id WHERE t.run_id = $1`, [runId]);
  const [ev] = await q(`SELECT count(*) FILTER (WHERE type = 'reconciler.requeued')::int requeues FROM step_events WHERE run_id = $1`, [runId]);
  const requeueMsgs = await q(`SELECT message FROM step_events WHERE run_id = $1 AND type = 'reconciler.requeued' ORDER BY at`, [runId]);

  const failures = [];
  if (run.status !== 'completed') failures.push(`run is ${run.status}`);
  const notOk = enabled.filter((s) => s.status !== 'succeeded');
  if (notOk.length) failures.push(`steps not succeeded: ${notOk.map((s) => `${s.node}:${s.status}`).join(', ')}`);
  const badOut = enabled.filter((s) => (outByStep.get(s.id) ?? 0) !== 1);
  if (badOut.length) failures.push(`step_outputs != 1 for: ${badOut.map((s) => `${s.node}=${outByStep.get(s.id) ?? 0}`).join(', ')}`);
  const strayOut = outputs.filter((o) => !enabled.some((s) => s.id === o.step_id));
  if (strayOut.length) failures.push(`${strayOut.length} step_outputs on disabled steps`);
  if (EXPECTED) {
    if (usage.n !== EXPECTED.total) failures.push(`ai_usage rows ${usage.n} != baseline ${EXPECTED.total}`);
    const diff = [...new Set([...Object.keys(byNode), ...Object.keys(EXPECTED.byNode)])].filter((n) => (byNode[n] ?? 0) !== (EXPECTED.byNode[n] ?? 0));
    if (diff.length) failures.push(`ai_usage per step differs from baseline: ${diff.map((n) => `${n} ${byNode[n] ?? 0}≠${EXPECTED.byNode[n] ?? 0}`).join(', ')}`);
    const dup = Object.keys(perCallMax).filter((n) => perCallMax[n] > (EXPECTED.perCallMax[n] ?? 1));
    if (dup.length) failures.push(`duplicate charge for one call: ${dup.map((n) => `${n} max ${perCallMax[n]} rows/call`).join(', ')}`);
  }
  if (Number(run.cost_actual) !== Number(usage.cost)) failures.push(`run.cost_actual ${run.cost_actual} != sum(ai_usage.cost) ${usage.cost}`);
  const badTasks = tasks.filter((t) => t.status !== 'succeeded');
  if (tasks.length !== 16 || badTasks.length) failures.push(`scene tasks: ${tasks.length} total, not succeeded: ${badTasks.map((t) => `${t.node}#${t.scene_no}:${t.status}`).join(', ')}`);

  return {
    failures,
    outputs: enabled.reduce((n, s) => n + (outByStep.get(s.id) ?? 0), 0),
    enabledSteps: enabled.length,
    usage: usage.n,
    byNode,
    perCallMax,
    costUsage: Number(usage.cost),
    costActual: Number(run.cost_actual),
    stepsReexecuted: steps.filter((s) => s.attempt > 1).map((s) => `${s.node}×${s.attempt}`),
    tasksReexecuted: tasks.filter((t) => t.attempt > 1).map((t) => `${t.node}#${t.scene_no}×${t.attempt}`),
    extraExecutions: steps.reduce((n, s) => n + Math.max(0, s.attempt - 1), 0) + tasks.reduce((n, t) => n + Math.max(0, t.attempt - 1), 0),
    requeues: ev.requeues,
    requeueMsgs: requeueMsgs.map((r) => r.message),
  };
}

// ───────────────────────── scenario driver ─────────────────────────

const procs = { api: null, worker: null };
const results = [];
let round = 0;

// BullMQ queue events (from Redis streams, read by the harness, which never freezes): evidence of stalled-job detection.
const bullEvents = [];
const queueEvents = [];
function watchQueues() {
  for (const name of ['orchestration', 'ai-cloud']) {
    const conn = new Redis(childEnv.REDIS_URL, { maxRetriesPerRequest: null });
    conn.on('error', () => {});
    const qe = new QueueEvents(name, { connection: conn, prefix: PREFIX });
    qe.on('error', () => {});
    qe.on('stalled', ({ jobId }) => bullEvents.push({ at: Date.now(), queue: name, type: 'stalled', jobId }));
    qe.on('failed', ({ jobId, failedReason }) => bullEvents.push({ at: Date.now(), queue: name, type: 'failed', jobId, reason: failedReason }));
    queueEvents.push({ qe, conn });
  }
}

/**
 * Runs one scenario: fresh project + run → wait mid-scene in `video` → inject → wait for the
 * approval gate → approve (API) → wait for completion → verify invariants.
 */
async function scenario(id, title, fault, inject, hooks = {}) {
  console.log(`\n▶ ${id} (round ${round}) — ${title}`);
  const res = { id, round, title, fault, pass: false, notes: [], checks: [] };
  const exitsBefore = unexpectedExits.length;
  const eventsBefore = bullEvents.length;
  const ctx = { res };
  try {
    if (hooks.before) await hooks.before(ctx);
    await login();
    const runId = await newRun(`${id} ${title}`);
    res.runId = runId;
    const t0 = Date.now();
    const mid = await waitMidVideo(runId);
    if (!mid) throw new Error('never observed the video step mid-scene');
    res.atInjection = summarizeTasks(mid);
    log(`${id}: video mid-scene (${res.atInjection}) → injecting fault`);
    const tFault = Date.now();
    Object.assign(ctx, { runId, tFault });
    // Watch for the video step from the moment of the fault (concurrently with inject, which may block).
    const videoWatch = waitFor(async () => (await stepRows(runId)).find((s) => s.node === 'video')?.status === 'succeeded' && Date.now(), PHASE_TIMEOUT_MS + FREEZE_MS + 60_000, { every: 100 });
    await inject(ctx);

    // Scenes that had already succeeded when the fault hit (kill scenarios re-snapshot after the kill).
    const doneAtFault = ctx.doneAtFault ?? mid.filter((t) => t.status === 'succeeded');

    const videoDoneAt = await videoWatch;
    if (!videoDoneAt) throw new Error(`video step did not finish within ${PHASE_TIMEOUT_MS / 1000} s of the fault`);
    res.recoverySec = secs(videoDoneAt - tFault);
    log(`${id}: video step succeeded ${res.recoverySec} s after the fault`);
    if (ctx.resumedAt) {
      res.afterResumeSec = secs(Math.max(0, videoDoneAt - ctx.resumedAt));
      res.checks.push(videoDoneAt <= ctx.resumedAt ? `video finished ${secs(ctx.resumedAt - videoDoneAt)} s before the frozen worker woke up (taken over by the other worker)` : `video finished ${res.afterResumeSec} s after the worker woke up`);
    }

    const gate = await waitFor(() => atApprovalGate(runId), PHASE_TIMEOUT_MS, { every: 200 });
    if (!gate) throw new Error('run never reached the client-approval gate');
    if (ctx.afterGate) await ctx.afterGate();

    const approve = await waitFor(async () => {
      const r = await http('POST', `/runs/${runId}/gates/approval`, { decision: 'approved' });
      return r.status < 300 ? r : null;
    }, 60_000, { every: 500 });
    if (!approve) throw new Error('approval was not accepted by the API');

    const done = await waitFor(async () => ['completed', 'failed', 'cancelled'].includes((await runRow(runId))?.status), PHASE_TIMEOUT_MS, { every: 200 });
    res.seconds = secs(Date.now() - t0);
    if (!done) throw new Error('run did not reach a terminal state after approval');

    const v = await verify(runId);
    Object.assign(res, v);
    // Scenes finished before the fault must never be executed again.
    const finalVideo = await taskRows(runId, 'video');
    const rerunDone = doneAtFault.filter((d) => finalVideo.find((f) => f.scene_no === d.scene_no).attempt !== d.attempt);
    res.doneAtFault = doneAtFault.length;
    if (rerunDone.length) v.failures.push(`scenes already finished at the fault were re-executed: ${rerunDone.map((t) => t.scene_no).join(', ')}`);
    else res.checks.push(`${doneAtFault.length} scene(s) finished before the fault were not re-executed`);
    if (ctx.maxRecoveryMs && res.recoverySec * 1000 > ctx.maxRecoveryMs) v.failures.push(`recovery ${res.recoverySec} s exceeds the ${ctx.maxRecoveryMs / 1000} s budget`);
    if (hooks.after) await hooks.after(ctx, v.failures);
    res.failures = v.failures;
    res.pass = v.failures.length === 0;
  } catch (e) {
    res.failures = [...(res.failures ?? []), e.message];
    res.pass = false;
    if (res.runId) {
      try {
        const steps = await stepRows(res.runId);
        res.notes.push(`state at failure: run=${(await runRow(res.runId))?.status} ${steps.filter((s) => s.status !== 'disabled').map((s) => `${s.node}:${s.status}`).join(' ')}`);
        Object.assign(res, await verify(res.runId).then((v) => ({ ...v, failures: res.failures })).catch(() => ({})));
      } catch { /* DB unreachable */ }
    }
  }
  if (hooks.cleanup) { try { await hooks.cleanup(ctx); } catch (e) { res.notes.push(`cleanup: ${e.message}`); } }
  await sleep(1500); // late queue events
  const ev = bullEvents.slice(eventsBefore);
  res.stalledEvents = ev.filter((e) => e.type === 'stalled').length;
  res.failedEvents = ev.filter((e) => e.type === 'failed').length;
  if (ev.length) res.notes.push(`BullMQ events: ${ev.map((e) => `${e.queue} ${e.type} job ${e.jobId}${e.reason ? ` (${String(e.reason).slice(0, 80)})` : ''}`).join('; ')}`);
  const crashes = unexpectedExits.slice(exitsBefore);
  if (crashes.length) { res.notes.push(...crashes); res.pass = false; res.failures.push('a backend process crashed'); }
  log(`${res.pass ? 'PASS' : 'FAIL'} ${id} in ${res.seconds ?? '-'} s · outputs ${res.outputs ?? '-'}/${res.enabledSteps ?? '-'} · ai_usage ${res.usage ?? '-'}/${EXPECTED?.total ?? '-'} · re-executions ${res.extraExecutions ?? '-'} · requeues ${res.requeues ?? '-'} · stalled ${res.stalledEvents ?? '-'}`);
  for (const f of res.failures ?? []) log(`   ✗ ${f}`);
  results.push(res);

  // Leave a healthy topology for the next scenario.
  if (!procs.api || procs.api.exited) procs.api = await startApi();
  if (!procs.worker || procs.worker.exited) procs.worker = await startWorker();
  await waitFor(async () => (await q('SELECT 1')).length, 60_000);
  return res;
}

const snapshotDone = async (ctx) => {
  ctx.doneAtFault = (await taskRows(ctx.runId, 'video')).filter((t) => t.status === 'succeeded');
};

/**
 * CH-03 "laptop sleep": the worker blocks its own event loop for FREEZE_MS (src/platform/chaos.ts). Returns when it
 * has woken up. While it sleeps, the API must keep answering.
 */
async function freezeWorker(p, ctx) {
  const mark = p.out.length;
  fs.writeFileSync(p.freezeFile, String(FREEZE_MS));
  const started = await waitFor(() => p.out.slice(mark).includes('freezing the event loop'), 5_000, { every: 20 });
  if (!started) throw new Error(`${p.name} did not freeze (is dist/ built with src/platform/chaos.ts?)`);
  ctx.frozenAt = Date.now();
  ctx.frozen = p;
  await sleep(300);
  await snapshotDone(ctx); // the worker is asleep: this is what was finished when it "closed the lid"
  const atFreeze = summarizeTasks(await taskRows(ctx.runId, 'video'));
  log(`${p.name} frozen for ${FREEZE_MS / 1000} s with video at ${atFreeze}`);
  const lat = [];
  let apiErrors = 0;
  let last = atFreeze;
  let nextProbe = 0;
  while (fs.existsSync(p.freezeFile) && Date.now() < ctx.frozenAt + FREEZE_MS + 60_000) {
    if (Date.now() >= nextProbe) { // every 5 s: the API must answer while the worker sleeps
      nextProbe = Date.now() + 5_000;
      const t = Date.now();
      const r = await http('GET', `/runs/${ctx.runId}`).catch(() => ({ status: 0 }));
      lat.push(Date.now() - t);
      if (r.status !== 200) apiErrors++;
      last = summarizeTasks(await taskRows(ctx.runId, 'video'));
    }
    await sleep(200);
  }
  if (fs.existsSync(p.freezeFile)) throw new Error(`${p.name} never woke up`);
  ctx.resumedAt = Date.now();
  ctx.res.frozenSec = secs(ctx.resumedAt - ctx.frozenAt);
  ctx.resumeMark = mark; // afterFreeze reads the worker log from the 'event loop resumed' line on
  log(`${p.name} woke up after ${ctx.res.frozenSec} s; video was ${last} just before`);
  ctx.res.notes.push(`froze ${p.name} with video at ${atFreeze}; just before it woke: ${last}`);
  ctx.res.checks.push(`API answered during the freeze: ${lat.length} × GET /runs/:id, ${apiErrors} errors, max ${Math.max(...lat)} ms`);
  if (apiErrors) throw new Error(`API failed ${apiErrors} requests while the worker was frozen`);
}

/** After the freeze: report what the woken worker logged about its lost locks / stalled jobs. */
const afterFreeze = async (ctx) => {
  const p = ctx.frozen;
  if (!p) return;
  const from = p.out.indexOf('event loop resumed', ctx.resumeMark ?? 0);
  const tail = from >= 0 ? p.out.slice(from) : '';
  const frozenMs = /"frozenMs":(\d+)/.exec(p.out.slice(ctx.resumeMark ?? 0))?.[1];
  if (frozenMs) ctx.res.checks.push(`worker reports its event loop was blocked ${secs(Number(frozenMs))} s`);
  const lockLines = tail.split('\n').filter((l) => /lock|stalled/i.test(l));
  const sample = lockLines.length ? `, e.g. ${lockLines[0].slice(0, 160).replace(/[|"]/g, ' ')}` : '';
  ctx.res.checks.push(`woken worker logged ${lockLines.length} lock/stalled line(s)${sample}`);
};

const SCENARIOS = {
  BASELINE: () => scenario('BASELINE', 'no fault (reference run)', 'none: records the expected ai_usage rows per step', async () => {}),

  'CH-03': () => scenario('CH-03', 'worker asleep 3 min (laptop sleep)', `the only ROLE=worker blocks its event loop ${FREEZE_MS / 1000} s (Atomics.wait, CHAOS_FREEZE_FILE) during \`video\`; lock 5 s, stalled check 2 s`,
    (ctx) => freezeWorker(procs.worker, ctx), { after: afterFreeze }),

  'CH-03b': () => scenario('CH-03b', 'one of two workers asleep 3 min', `2 workers; worker #1 blocks its event loop ${FREEZE_MS / 1000} s during \`video\`, worker #2 takes over its stalled jobs; #1 then wakes up holding stale jobs`,
    (ctx) => freezeWorker(procs.worker, ctx), {
      before: async (ctx) => { ctx.extra = await startWorker(); },
      after: afterFreeze,
      cleanup: async (ctx) => { if (ctx.extra) { killProc(ctx.extra); await waitExit(ctx.extra); } },
    }),

  'CH-01': () => scenario('CH-01', 'kill -9 worker mid-scene', '`SIGKILL` the ROLE=worker process during `video`; start a new worker', async (ctx) => {
    killProc(procs.worker);
    await waitExit(procs.worker);
    await snapshotDone(ctx); // worker is dead: this is exactly what was finished before the kill
    ctx.res.notes.push(`killed with video at ${summarizeTasks(await taskRows(ctx.runId, 'video'))}`);
    await sleep(500);
    procs.worker = await startWorker();
  }),

  'CH-02': () => scenario('CH-02', 'kill the API mid-run', '`SIGKILL` the ROLE=api process during `video`; restart it at the gate', async (ctx) => {
    killProc(procs.api);
    await waitExit(procs.api);
    const before = summarizeTasks(await taskRows(ctx.runId, 'video'));
    const apiDownAt = Date.now();
    // The run must keep progressing in the worker with the API down: all the way to the approval gate.
    const reached = await waitFor(() => atApprovalGate(ctx.runId), PHASE_TIMEOUT_MS, { every: 200 });
    if (!reached) throw new Error('run did not progress to the approval gate while the API was down');
    const steps = await stepRows(ctx.runId);
    ctx.res.checks.push(`API down: worker progressed video ${before} → gate in ${secs(Date.now() - apiDownAt)} s (${steps.filter((s) => s.status === 'succeeded').map((s) => s.node).join(', ')} succeeded)`);
    procs.api = await startApi();
    // GET /runs/:id after the restart must show exactly what Postgres says (session survived the restart).
    const r = await http('GET', `/runs/${ctx.runId}`);
    if (r.status !== 200) throw new Error(`GET /runs/:id after API restart → ${r.status}`);
    const db = await runRow(ctx.runId);
    const dbSteps = await stepRows(ctx.runId);
    const mism = [];
    if (r.body.status !== db.status || r.body.gateReason !== db.gate_reason) mism.push(`run ${r.body.status}/${r.body.gateReason} vs db ${db.status}/${db.gate_reason}`);
    for (const s of dbSteps) {
      const a = r.body.steps.find((x) => x.node === s.node);
      if (!a || a.status !== s.status || a.attempt !== s.attempt) mism.push(`${s.node}: api ${a?.status}/${a?.attempt} vs db ${s.status}/${s.attempt}`);
    }
    for (const node of ['image', 'video']) {
      const a = r.body.steps.find((x) => x.node === node).tasks;
      const d = await taskRows(ctx.runId, node);
      if (a.length !== d.length || d.some((t) => !a.find((x) => x.sceneNo === t.scene_no && x.status === t.status && x.attempt === t.attempt))) mism.push(`${node} tasks differ`);
    }
    if (mism.length) throw new Error(`GET /runs/:id disagrees with Postgres: ${mism.join('; ')}`);
    if (r.body.status !== 'waiting' || r.body.gateReason !== 'client_approval') throw new Error(`GET /runs/:id shows ${r.body.status}/${r.body.gateReason}`);
    ctx.res.checks.push('after API restart GET /runs/:id matches Postgres (waiting / client_approval, all steps + 16 scenes) with the old session cookie');
  }),

  'CH-04': () => scenario('CH-04', 'restart Redis mid-run', '`docker compose restart redis` during `video`', async () => {
    compose('restart redis');
  }),

  'CH-05': () => scenario('CH-05', 'FLUSHALL Redis mid-run', '`redis-cli FLUSHALL` during `video` (worker alive)', async (ctx) => {
    compose('exec -T redis redis-cli FLUSHALL');
    ctx.maxRecoveryMs = RECOVERY_BUDGET_MS;
  }),

  'CH-05b': () => scenario('CH-05b', 'kill worker + FLUSHALL (jobs truly lost)', '`SIGKILL` worker, `FLUSHALL`, start a new worker', async (ctx) => {
    killProc(procs.worker);
    await waitExit(procs.worker);
    await snapshotDone(ctx);
    compose('exec -T redis redis-cli FLUSHALL');
    procs.worker = await startWorker();
    ctx.maxRecoveryMs = RECOVERY_BUDGET_MS;
  }),

  'CH-06': () => scenario('CH-06', 'restart Postgres mid-run', '`docker compose restart postgres` during `video`', async () => {
    compose('restart postgres');
  }),
};

// ───────────────────────── report ─────────────────────────

const KEEP_MARKER = '<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->';

function writeReport(meta) {
  const scored = results.filter((r) => r.id !== 'BASELINE');
  const base = results.find((r) => r.id === 'BASELINE');
  const all = results.length > 0 && results.every((r) => r.pass);
  const cell = (s) => String(s ?? '-').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const reexec = (r) => r.extraExecutions === undefined ? '-'
    : `${r.extraExecutions}${r.extraExecutions ? ` (${[...(r.stepsReexecuted ?? []), ...(r.tasksReexecuted ?? [])].join(', ')})` : ''}`;
  const reportPath = path.join(HERE, 'REPORT.md');
  let kept = '';
  try {
    const old = fs.readFileSync(reportPath, 'utf8');
    const i = old.indexOf(KEEP_MARKER);
    if (i >= 0) kept = old.slice(i + KEEP_MARKER.length).replace(/^\n+/, '');
  } catch { /* first run */ }
  const md = [
    '# Chaos report — orchestration core',
    '',
    `Run: ${meta.started} → ${meta.finished} · harness \`apps/backend/chaos/run-chaos.mjs\` · real app (\`node dist/main.js\`, ROLE=api and ROLE=worker as separate processes) · Docker Compose Postgres 16 + Redis 7 (AOF)`,
    '',
    `Settings: template \`topic\` (11 enabled steps: start, script, story, voice, image, video, edit, qc, approval, publish, analytics; \`image\` + \`video\` fan out to 8 scenes each), \`simulate.fakeMedia\` (instant media/approval/publish/analytics fakes), FAKE_SPEED=${FAKE_SPEED} (video scene ≈ ${2.5 * Number(FAKE_SPEED)} s), AI_CLOUD_CONCURRENCY=${SCENE_CONCURRENCY} (scenes per worker at a time), RELAY_MS=200, RECONCILE_MS=2000, RECONCILE_GRACE_MS=1000, WORKER_LOCK_MS=5000, WORKER_STALLED_MS=2000, BACKOFF_SCALE=0.01, LOCAL_VOICE=sim, CH-03 freeze ${FREEZE_MS / 1000} s, QUEUE_PREFIX=\`${PREFIX}\`, database \`creatorflow_chaos\` (schema reset per harness run), rounds: ${meta.rounds ?? 1}.`,
    '',
    'Every fault is injected while the `video` fan-out step is mid-scene: ≥ 1 scene succeeded, ≥ 1 running and ≥ 2 still queued (waiting in BullMQ). The run is then driven through the client-approval gate via the API.',
    '',
    base ? `Baseline (fault-free reference run, ${base.pass ? 'completed cleanly' : '**FAILED**'}): ${base.usage ?? '-'} \`ai_usage\` rows — ${Object.entries(base.byNode ?? {}).map(([n, c]) => `${n} ${c}`).join(', ')}; max rows per call: ${Object.entries(base.perCallMax ?? {}).filter(([, m]) => m > 1).map(([n, m]) => `${n} ${m}`).join(', ') || '1 everywhere'}.` : 'No baseline run.',
    '',
    '| Scenario | Round | Fault | Result | Time (s) | Recovery (s) | Outputs | ai_usage | Re-executions (attempt > 1) | Reconciler requeues | BullMQ stalled | Notes |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...scored.map((r) => `| ${r.id} | ${r.round} | ${cell(r.fault)} | ${r.pass ? '✅ PASS' : '❌ FAIL'} | ${r.seconds ?? '-'} | ${r.recoverySec ?? '-'}${r.frozenSec ? ` (frozen ${r.frozenSec})` : ''} | ${r.outputs ?? '-'}/${r.enabledSteps ?? '-'} | ${r.usage ?? '-'}/${EXPECTED?.total ?? '-'} | ${cell(reexec(r))} | ${r.requeues ?? '-'} | ${r.stalledEvents ?? '-'} | ${cell([...(r.failures ?? []).map((f) => `✗ ${f}`), ...r.checks, ...r.notes, r.atInjection ? `video at fault: ${r.atInjection}` : ''].filter(Boolean).join('; '))} |`),
    '',
    `**Overall: ${all ? 'PASS' : 'FAIL'}** (${scored.filter((r) => r.pass).length}/${scored.length} scenario runs${base ? `, baseline ${base.pass ? 'ok' : 'FAILED'}` : ''}).`,
    '',
    '## What “pass” means (checked in Postgres for each run)',
    '',
    '- run `completed`; every enabled step `succeeded`; all 16 scene tasks `succeeded`;',
    '- exactly one `step_outputs` row per enabled step (no duplicate assets), none on disabled steps;',
    `- \`ai_usage\` rows per step exactly equal to the fault-free baseline (${EXPECTED?.total ?? '?'} rows), and no single (step, task) call has more rows than in the baseline — no double charge, nothing lost; \`workflow_runs.cost_actual\` = sum of \`ai_usage.cost\`;`,
    '- scenes that had already succeeded when the fault hit were never executed again (their `attempt` is unchanged);',
    '- CH-03 / CH-03b: the frozen worker wakes up by itself; the API keeps answering while it sleeps; the run then completes under the same invariants;',
    '- CH-05 / CH-05b: the `video` step finished within 2 min of the fault (docs/12: reconciler rebuilds the queues ≤ 2 min);',
    '- CH-02: while the API was down the worker carried the run to the approval gate; after the restart `GET /runs/:id` matched Postgres exactly;',
    '- no backend process crashed on its own.',
    '',
    '**Columns.** *Time* = run start → completed (includes the approval round-trip). *Recovery* = fault → `video` step succeeded (for CH-03 it includes the sleep). *Re-executions* = steps/tasks whose `attempt` > 1, i.e. work that started again after the fault (absorbed by the idempotent outputs/usage tables). *Reconciler requeues* = `reconciler.requeued` events: work whose BullMQ job was gone and was recreated from Postgres. *BullMQ stalled* = `stalled` events on the queues (read by the harness from the Redis event streams): jobs whose lock expired and that BullMQ moved back to waiting.',
    '',
    '## Reconciler requeue detail',
    '',
    ...scored.flatMap((r) => (r.requeueMsgs?.length ? [`- **${r.id}** (round ${r.round}): ${r.requeueMsgs.join('; ')}`] : [`- **${r.id}** (round ${r.round}): none`])),
    '',
    'Process logs: `apps/backend/chaos/logs/processes.log` (overwritten each run); raw results: `apps/backend/chaos/logs/results.json`.',
    '',
    KEEP_MARKER,
    '',
    kept,
  ].join('\n');
  fs.writeFileSync(reportPath, md);
  fs.writeFileSync(path.join(LOG_DIR, 'results.json'), JSON.stringify({ meta, expected: EXPECTED, results }, null, 2));
  return all;
}

// ───────────────────────── main ─────────────────────────

async function cleanup() {
  for (const p of [...live]) killProc(p);
  for (const p of [...live]) await waitExit(p, 5_000);
  for (const f of fs.readdirSync(LOG_DIR)) if (f.startsWith(`freeze-${PREFIX}`)) fs.rmSync(path.join(LOG_DIR, f), { force: true });
  for (const { qe, conn } of queueEvents) { await qe.close().catch(() => {}); conn.disconnect(); }
  try {
    const r = new Redis(childEnv.REDIS_URL, { maxRetriesPerRequest: 2 });
    r.on('error', () => {});
    let cursor = '0';
    do {
      const [next, keys] = await r.scan(cursor, 'MATCH', `${PREFIX}:*`, 'COUNT', 500);
      cursor = next;
      if (keys.length) await r.del(...keys);
    } while (cursor !== '0');
    r.disconnect();
  } catch { /* best effort */ }
  await pool?.end().catch(() => {});
}

// Default: only scenarios that touch the harness's own processes. CH-04/05/05b/06 restart or flush the shared
// Docker Redis/Postgres and must be named explicitly.
const DEFAULT_ORDER = ['CH-01', 'CH-02', 'CH-03', 'CH-03b'];

async function main() {
  const wanted = process.argv.slice(2);
  const order = wanted.length ? wanted : DEFAULT_ORDER;
  for (const id of order) if (!SCENARIOS[id]) throw new Error(`unknown scenario ${id}`);
  const meta = { started: new Date().toISOString(), prefix: PREFIX, fakeSpeed: FAKE_SPEED, freezeMs: FREEZE_MS, rounds: REPEAT, order };
  log(`chaos harness · prefix ${PREFIX} · FAKE_SPEED ${FAKE_SPEED} · API :${PORT} · scenarios ${order.join(', ')} × ${REPEAT}`);

  if (!fs.existsSync(path.join(BACKEND, 'dist', 'main.js'))) throw new Error('dist/main.js missing: build first (npm run chaos builds)');
  await resetDatabase();
  pool = newPool();
  watchQueues();
  procs.api = await startApi();
  procs.worker = await startWorker();

  // Fault-free reference run: the expected ai_usage rows per step for this pipeline version.
  const base = await SCENARIOS.BASELINE();
  if (!base.pass) throw new Error(`baseline run failed: ${base.failures.join('; ')}`);
  EXPECTED = { total: base.usage, byNode: base.byNode, perCallMax: base.perCallMax };
  log(`baseline: ${EXPECTED.total} ai_usage rows (${Object.entries(EXPECTED.byNode).map(([n, c]) => `${n} ${c}`).join(', ')})`);

  for (round = 1; round <= REPEAT; round++) for (const id of order) await SCENARIOS[id]();

  meta.finished = new Date().toISOString();
  const all = writeReport(meta);
  console.log(`\nOverall: ${all ? 'PASS' : 'FAIL'} — ${results.filter((r) => r.pass).length}/${results.length}; report: apps/backend/chaos/REPORT.md`);
  await cleanup();
  procLog.end();
  process.exit(all ? 0 : 1);
}

process.on('SIGINT', async () => { await cleanup(); process.exit(130); });
main().catch(async (e) => {
  console.error(e);
  if (results.length) writeReport({ started: '-', finished: new Date().toISOString() });
  await cleanup();
  process.exit(1);
});
