/**
 * CH-15 (docs/29 §4 Stage 2 exit): three replicas produce no duplicate side effects.
 *
 * Starts THREE full replicas of the built app (`node dist/main.js`, ROLE=all: API + every worker lane + the periodic
 * jobs) against `creatorflow_chaos`, with the periodic jobs ticking fast, and lets them race for CH15_SECONDS
 * (default 75). Seeded so every job has real work: three social accounts that need reconnecting (the alert scan raises
 * one alert each; delivery e-mails each workspace admin), BACKUP_HOUR=0 (the nightly backup is due at once), and the
 * other jobs on their normal paths. Then checks in Postgres and in each replica's /metrics:
 *
 *   1. backups:      exactly ONE scheduled backup row today (and it succeeded or is running)
 *   2. alerts:       exactly one alert per dedupe key (3), each delivered once
 *   3. e-mails:      exactly one alert e-mail per (alert, admin): 3 alerts × 2 admins = 6, no repeats
 *   4. periodic:     summed over the replicas, each job ran at most once per tick (+1 for the boundary)
 *   5. no replica exited, and every replica served /health the whole time
 *
 * Usage (from apps/backend):  npm run build && node chaos/ch15-replicas.mjs
 *   CH15_SECONDS=75   CH15_BACKUP_MODE=docker|local (how pg_dump runs: inside the Postgres container or from PATH)
 * Isolation: its own database (schema reset), a unique QUEUE_PREFIX, ports 4110–4112 and 9470–9472.
 * Writes chaos/logs/ch15-*.log and appends the result to chaos/REPORT.md.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dotenv = require('dotenv');
const pg = require('pg');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
const REPO = path.resolve(BACKEND, '../..');
const LOG_DIR = path.join(HERE, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
dotenv.config({ path: path.join(REPO, '.env') });

const BASE_DB = process.env.DATABASE_URL;
if (!BASE_DB || !/\/creatorflow(\?|$)/.test(BASE_DB)) throw new Error('DATABASE_URL must point at the creatorflow database');
const DB = BASE_DB.replace(/\/creatorflow(\?|$)/, '/creatorflow_chaos$1');
const PREFIX = `cfch15-${randomBytes(3).toString('hex')}`;
const SECONDS = Number(process.env.CH15_SECONDS ?? 75);
const REPLICAS = 3;
const TICKS = { 'alerts.scan': 3_000, 'alerts.deliver': 2_000, 'backups.scheduled': 6_000, 'ops.prune': 10_000, 'schedule.tick': 4_000, 'retention.tick': 10_000 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toISOString().slice(11, 23);
const log = (...a) => console.log(`[${ts()}]`, ...a);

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
  log('creatorflow_chaos: schema reset + migrations applied');
}

async function seed(q) {
  const ws = randomUUID();
  await q(`INSERT INTO workspaces (id, name, updated_at) VALUES ($1, 'CH-15 workspace', now())`, [ws]);
  for (const n of [1, 2]) {
    const u = randomUUID();
    await q(`INSERT INTO users (id, email, name, password_hash, updated_at) VALUES ($1, $2, $3, 'x', now())`, [u, `ch15-admin${n}@chaos.local`, `Admin ${n}`]);
    await q(`INSERT INTO workspace_members (workspace_id, user_id, role, updated_at) VALUES ($1, $2, 'admin', now())`, [ws, u]);
  }
  const client = randomUUID();
  await q(`INSERT INTO clients (id, workspace_id, name, updated_at) VALUES ($1, $2, 'CH-15 client', now())`, [client, ws]);
  for (const n of [1, 2, 3]) {
    await q(`INSERT INTO social_accounts (id, workspace_id, client_id, platform, external_id, display_name, scopes, status, status_reason, simulated, updated_at)
             VALUES ($1, $2, $3, 'youtube', $4, $5, '{}', 'needs_reconnect', 'token revoked (CH-15)', true, now())`, [randomUUID(), ws, client, `ch15-${n}-${PREFIX}`, `Channel ${n}`]);
  }
  log('seeded: 1 workspace, 2 admins, 3 accounts needing reconnect');
  return ws;
}

function start(i) {
  const port = 4110 + i;
  const metrics = 9470 + i;
  const env = {
    ...process.env, NODE_ENV: 'development', ROLE: 'all', DATABASE_URL: DB, PORT: String(port), METRICS_PORT: String(metrics),
    QUEUE_PREFIX: PREFIX, SCHEDULER: 'bullmq', AI_SIMULATE: 'true', PUBLISH_SIMULATE: 'true', LOCAL_VOICE: 'sim', COOKIE_SECURE: 'false',
    WEB_ORIGINS: 'http://localhost:3000', LOG_LEVEL: 'info',
    BACKUP_HOUR: '0', BACKUP_TICK_MS: String(TICKS['backups.scheduled']), BACKUP_PG_MODE: process.env.CH15_BACKUP_MODE ?? 'docker',
    ALERT_SCAN_MS: String(TICKS['alerts.scan']), ALERT_DELIVER_MS: String(TICKS['alerts.deliver']),
    PRUNE_TICK_MS: String(TICKS['ops.prune']), SCHEDULE_TICK_MS: String(TICKS['schedule.tick']), RETENTION_TICK_MS: String(TICKS['retention.tick']),
  };
  const out = fs.createWriteStream(path.join(LOG_DIR, `ch15-replica${i + 1}.log`), { flags: 'w' });
  const child = spawn(process.execPath, [path.join(BACKEND, 'dist', 'main.js')], { cwd: BACKEND, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const p = { i, port, metrics, child, exited: false, healthMisses: 0 };
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  child.on('exit', (code) => { p.exited = true; p.code = code; });
  return p;
}

const health = async (p) => { try { const r = await fetch(`http://localhost:${p.port}/health`); return r.ok; } catch { return false; } };

async function periodicCounts(p) {
  const r = await fetch(`http://localhost:${p.metrics}/metrics`, { headers: process.env.METRICS_TOKEN ? { authorization: `Bearer ${process.env.METRICS_TOKEN}` } : {} });
  const text = await r.text();
  const out = {};
  for (const m of text.matchAll(/^cf_periodic_runs_total\{([^}]*)\} (\d+(?:\.\d+)?)$/gm)) {
    const labels = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    out[labels.job] ??= { ran: 0, skipped: 0, failed: 0 };
    out[labels.job][labels.outcome] = Number(m[2]);
  }
  return out;
}

async function main() {
  await resetDatabase();
  const pool = new pg.Pool({ connectionString: DB, max: 3 });
  const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
  await seed(q);
  const reps = Array.from({ length: REPLICAS }, (_, i) => start(i));
  const deadline = Date.now() + 90_000;
  while (!(await Promise.all(reps.map(health))).every(Boolean)) {
    if (reps.some((p) => p.exited)) throw new Error('a replica died during startup (see chaos/logs/ch15-replica*.log)');
    if (Date.now() > deadline) throw new Error('replicas did not become healthy within 90 s');
    await sleep(500);
  }
  const t0 = Date.now();
  log(`${REPLICAS} replicas healthy; racing for ${SECONDS} s`);
  while (Date.now() - t0 < SECONDS * 1000) {
    for (const p of reps) if (!(await health(p))) p.healthMisses++;
    await sleep(2_000);
  }
  // Let an in-flight backup finish before reading the tables.
  const until = Date.now() + 120_000;
  while (Date.now() < until && (await q(`SELECT count(*)::int n FROM backups WHERE status = 'running'`))[0].n > 0) await sleep(1_000);
  const elapsed = (Date.now() - t0) / 1000 + 10; // + the start-up window in which schedulers were already armed

  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok, detail }); log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`); };

  const backups = await q(`SELECT status, trigger FROM backups WHERE trigger = 'schedule' AND started_at >= date_trunc('day', now())`);
  check('one scheduled backup', backups.length === 1, `${backups.length} scheduled backup row(s): ${backups.map((b) => b.status).join(', ') || 'none'}`);

  const alerts = await q(`SELECT dedupe_key, delivered_at IS NOT NULL AS delivered FROM alerts WHERE kind = 'account_needs_reconnect'`);
  const keys = new Set(alerts.map((a) => a.dedupe_key));
  check('one alert per condition', alerts.length === 3 && keys.size === 3, `${alerts.length} alerts, ${keys.size} distinct keys`);
  check('each alert delivered', alerts.every((a) => a.delivered), `${alerts.filter((a) => a.delivered).length}/${alerts.length} delivered`);

  const mails = await q(`SELECT "to", md5(body) b, count(*)::int n FROM outbound_messages WHERE kind = 'alert.account_needs_reconnect' GROUP BY 1, 2`);
  const total = mails.reduce((s, m) => s + m.n, 0);
  const repeats = mails.filter((m) => m.n > 1);
  const perAdmin = new Map(); for (const m of mails) perAdmin.set(m.to, (perAdmin.get(m.to) ?? 0) + 1);
  check('one e-mail per alert and admin', total === 6 && repeats.length === 0 && perAdmin.size === 2 && [...perAdmin.values()].every((n) => n === 3), `${total} e-mails (expected 6); repeated: ${repeats.map((m) => `${m.to} ×${m.n}`).join(', ') || 'none'}`);

  const per = await Promise.all(reps.map((p) => periodicCounts(p).catch(() => ({}))));
  for (const [job, every] of Object.entries(TICKS)) {
    const ran = per.reduce((s, c) => s + (c[job]?.ran ?? 0), 0);
    const byReplica = per.map((c) => c[job]?.ran ?? 0).join('/');
    const max = Math.ceil(elapsed / (every / 1000)) + 1;
    check(`${job} once per tick`, ran <= max && ran > 0, `ran ${ran} times across replicas (${byReplica}); at most ${max} ticks in ${elapsed.toFixed(0)} s`);
  }
  check('replicas stayed up', reps.every((p) => !p.exited && p.healthMisses === 0), reps.map((p) => `#${p.i + 1}: ${p.exited ? `exited ${p.code}` : `${p.healthMisses} missed health checks`}`).join('; '));

  for (const p of reps) { try { process.kill(p.child.pid, 'SIGTERM'); } catch { /* gone */ } }
  await sleep(3_000);
  for (const p of reps) if (!p.exited) { try { process.kill(p.child.pid, 'SIGKILL'); } catch { /* gone */ } }
  await pool.end();

  const ok = checks.every((c) => c.ok);
  const report = [`\n## CH-15 — ${REPLICAS} replicas, no duplicate side effects (${new Date().toISOString().slice(0, 16)}Z)`, '',
    `${SECONDS} s race, ticks: ${Object.entries(TICKS).map(([k, v]) => `${k} ${v / 1000} s`).join(', ')}. Result: **${ok ? 'PASS' : 'FAIL'}**`, '',
    '| Check | Result | Detail |', '|---|---|---|', ...checks.map((c) => `| ${c.name} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.detail} |`), ''].join('\n');
  fs.appendFileSync(path.join(HERE, 'REPORT.md'), report);
  log(ok ? 'CH-15 PASSED' : 'CH-15 FAILED');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
