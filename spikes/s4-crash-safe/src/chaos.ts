/**
 * Chaos harness for spike S4. Runs CH-01, CH-04, CH-05, CH-06 (docs/12 §chaos)
 * against the real Docker Compose stack and writes REPORT.md.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ChildProcess, execSync, spawn } from 'child_process';
import IORedis from 'ioredis';
import { Queue } from 'bullmq';
import { QUEUE, REDIS_URL, SCHEMA, createRun, pool, sleep } from './db';

const ROOT = path.resolve(__dirname, '../../..');
const SPIKE = path.resolve(__dirname, '..');
const STEPS = 8;
const TIMEOUT_MS = 120_000;
const logFile = fs.createWriteStream(path.join(SPIKE, 'chaos.log'), { flags: 'w' });

function sh(cmd: string) {
  execSync(cmd, { cwd: ROOT, stdio: 'pipe' });
}

function startWorker(): ChildProcess {
  const p = spawn(process.execPath, [path.join(__dirname, 'worker.js')], { stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout!.pipe(logFile, { end: false });
  p.stderr!.pipe(logFile, { end: false });
  return p;
}

async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}

/** Polls `fn`, tolerating DB errors (Postgres may be restarting). */
async function waitFor(fn: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* infra restarting */
    }
    await sleep(300);
  }
  return false;
}

const succeeded = async (runId: string) =>
  Number((await q(`SELECT count(*) n FROM s4_steps WHERE run_id = $1 AND status = 'succeeded'`, [runId]))[0].n);

interface Result {
  id: string;
  name: string;
  pass: boolean;
  seconds: number;
  outputs: number;
  charges: number;
  executions: number;
  requeues: number;
  notes: string;
}

async function verify(runId: string, id: string, name: string, t0: number, completed: boolean): Promise<Result> {
  const [{ status }] = await q(`SELECT status FROM s4_runs WHERE id = $1`, [runId]);
  const [{ n: outputs }] = await q(
    `SELECT count(*) n FROM s4_outputs o JOIN s4_steps s ON s.id = o.step_id WHERE s.run_id = $1`, [runId]);
  const [{ n: charges }] = await q(
    `SELECT count(*) n FROM s4_charges c JOIN s4_steps s ON s.id = c.step_id WHERE s.run_id = $1`, [runId]);
  const [{ n: executions }] = await q(
    `SELECT count(*) n FROM s4_executions e JOIN s4_steps s ON s.id = e.step_id WHERE s.run_id = $1`, [runId]);
  const [{ n: requeues }] = await q(
    `SELECT coalesce(sum(attempt - 1), 0) n FROM s4_steps WHERE run_id = $1`, [runId]);
  const ok = completed && status === 'completed' && Number(outputs) === STEPS && Number(charges) === STEPS;
  const extra = Number(executions) - STEPS;
  return {
    id, name, pass: ok,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    outputs: Number(outputs), charges: Number(charges), executions: Number(executions),
    requeues: Number(requeues),
    notes: !completed ? 'run did not complete in time'
      : extra > 0 ? `${extra} re-execution(s) absorbed by idempotency (no extra output/charge)` : 'no re-execution needed',
  };
}

async function scenario(
  id: string, name: string,
  inject: () => Promise<void>,
): Promise<Result> {
  console.log(`\n▶ ${id} ${name}`);
  const t0 = Date.now();
  const runId = await createRun(STEPS);
  // Inject the fault mid-run: after 2 steps are done and the 3rd is in flight.
  await waitFor(async () => (await succeeded(runId)) >= 2, TIMEOUT_MS);
  await sleep(500);
  await inject();
  const completed = await waitFor(
    async () => (await q(`SELECT status FROM s4_runs WHERE id = $1`, [runId]))[0].status === 'completed',
    TIMEOUT_MS,
  );
  const r = await verify(runId, id, name, t0, completed);
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'} in ${r.seconds}s · outputs ${r.outputs}/${STEPS} · charges ${r.charges}/${STEPS} · executions ${r.executions} · reconciler re-queues ${r.requeues} · ${r.notes}`);
  return r;
}

async function main() {
  console.log('Resetting spike schema and queue…');
  await pool.query(SCHEMA);
  const conn = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue(QUEUE, { connection: conn });
  await queue.obliterate({ force: true });

  let worker = startWorker();
  const results: Result[] = [];

  results.push(await scenario('CH-01', 'kill -9 worker mid-step', async () => {
    console.log('  killing worker (SIGKILL)…');
    worker.kill('SIGKILL');
    await sleep(1000);
    worker = startWorker();
  }));

  results.push(await scenario('CH-04', 'restart Redis mid-run', async () => {
    console.log('  docker compose restart redis…');
    sh('docker compose restart redis');
  }));

  results.push(await scenario('CH-05', 'FLUSHALL Redis mid-run', async () => {
    console.log('  redis-cli FLUSHALL…');
    sh('docker compose exec -T redis redis-cli FLUSHALL');
  }));

  // Harder variant: the in-flight job is lost with no worker alive to finish it,
  // so only the reconciler can notice (Postgres says 'running', Redis has no job).
  results.push(await scenario('CH-05b', 'kill worker + FLUSHALL (job lost)', async () => {
    console.log('  SIGKILL worker, FLUSHALL, restart worker…');
    worker.kill('SIGKILL');
    await sleep(500);
    sh('docker compose exec -T redis redis-cli FLUSHALL');
    worker = startWorker();
  }));

  results.push(await scenario('CH-06', 'restart Postgres mid-run', async () => {
    console.log('  docker compose restart postgres…');
    sh('docker compose restart postgres');
  }));

  worker.kill('SIGKILL');
  await queue.close();
  conn.disconnect();

  const all = results.every((r) => r.pass);
  const md = [
    '# Spike S4 report: crash-safe pipeline core',
    '',
    `Run: ${new Date().toISOString()} · ${STEPS} sequential steps per run · simulated work 1.5 s per step`,
    '',
    '| Test | Fault injected mid-run | Result | Time (s) | Outputs | Charges | Executions | Reconciler re-queues | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    ...results.map((r) =>
      `| ${r.id} | ${r.name} | ${r.pass ? '✅ PASS' : '❌ FAIL'} | ${r.seconds} | ${r.outputs}/${STEPS} | ${r.charges}/${STEPS} | ${r.executions} | ${r.requeues} | ${r.notes} |`),
    '',
    `**Overall: ${all ? 'PASS' : 'FAIL'}.** Pass = run completes, exactly one output and one charge per step.`,
    '',
    'Executions > outputs means a step started again after a crash; the output and charge tables',
    '(unique on input hash / idempotency key) prove the retry caused no duplicate asset or cost.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(SPIKE, 'REPORT.md'), md);
  console.log(`\nOverall: ${all ? 'PASS' : 'FAIL'} — report written to spikes/s4-crash-safe/REPORT.md`);
  await pool.end();
  logFile.end();
  process.exit(all ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
