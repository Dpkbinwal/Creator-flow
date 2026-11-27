/**
 * Worker process (ROLE=worker): BullMQ processor + outbox relay + reconciler.
 * Spike timings are shortened so chaos tests finish fast; prod values in comments.
 */
import IORedis from 'ioredis';
import { Job, Queue, Worker } from 'bullmq';
import { QUEUE, REDIS_URL, enqueueStep, pool, sleep, tx } from './db';

const WORK_MS = Number(process.env.WORK_MS ?? 1500); // simulated provider call
const LOCK_MS = 10_000; // prod: 60_000 (docs/06 §5)
const STALLED_MS = 5_000; // prod: default 30_000
const RELAY_MS = 500; // prod: 1_000
const RECONCILE_MS = 5_000; // prod: 60_000
const RECONCILE_GRACE_S = 3; // only touch jobs relayed at least this long ago

const redis = () => new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
const queue = new Queue(QUEUE, { connection: redis() });
const log = (...a: unknown[]) => console.log(`[worker ${process.pid}]`, ...a);

// ---------- processor ----------
async function processStep(job: Job<{ stepId: string }>) {
  const { stepId } = job.data;

  // Claim: only the job currently assigned to this step may run it.
  // 'running' is allowed so a stalled job (worker died) can be picked up again.
  const claim = await pool.query(
    `UPDATE s4_steps SET status = 'running', version = version + 1, updated_at = now()
      WHERE id = $1 AND job_id = $2 AND status IN ('queued', 'running')
      RETURNING input_hash, run_id, idx`,
    [stepId, job.id],
  );
  if (claim.rowCount === 0) return 'stale'; // superseded by reconciler, or already done
  const { input_hash, run_id, idx } = claim.rows[0];

  // Idempotent work: skip if the output for this exact input already exists.
  const done = await pool.query(`SELECT 1 FROM s4_outputs WHERE input_hash = $1`, [input_hash]);
  if (done.rowCount === 0) {
    await pool.query(`INSERT INTO s4_executions (step_id, pid) VALUES ($1, $2)`, [stepId, process.pid]);
    await sleep(WORK_MS);
    await pool.query(
      `INSERT INTO s4_charges (idempotency_key, step_id, amount_cents) VALUES ($1, $2, 5)
       ON CONFLICT DO NOTHING`,
      [input_hash, stepId],
    );
    await pool.query(
      `INSERT INTO s4_outputs (input_hash, step_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [input_hash, stepId],
    );
  }

  // Finish + trigger next step atomically (state change and outbox row in one tx).
  await tx(async (c) => {
    const s = await c.query(
      `UPDATE s4_steps SET status = 'succeeded', version = version + 1, updated_at = now()
        WHERE id = $1 AND job_id = $2 AND status = 'running'`,
      [stepId, job.id],
    );
    if (s.rowCount === 0) return;
    const next = await c.query(`SELECT id FROM s4_steps WHERE run_id = $1 AND idx = $2`, [run_id, idx + 1]);
    if (next.rowCount) await enqueueStep(c, next.rows[0].id, ['pending']);
    else await c.query(`UPDATE s4_runs SET status = 'completed' WHERE id = $1 AND status = 'running'`, [run_id]);
  });
  log(`step ${idx} done`);
  return 'ok';
}

// ---------- outbox relay (docs/07 §3) ----------
async function relayOnce() {
  await tx(async (c) => {
    const { rows } = await c.query(
      `SELECT id, payload FROM s4_outbox WHERE sent_at IS NULL
        ORDER BY created_at LIMIT 200 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows.length) return;
    for (const r of rows) {
      // jobId = outbox id: re-adding after a crash is a no-op in BullMQ.
      await queue.add('step.run', r.payload, {
        jobId: r.id,
        attempts: 10,
        backoff: { type: 'exponential', delay: 1000 },
      });
    }
    await c.query(`UPDATE s4_outbox SET sent_at = now() WHERE id = ANY($1)`, [rows.map((r) => r.id)]);
  });
}

// ---------- reconciler (docs/07 §4) ----------
async function reconcileOnce() {
  const { rows } = await pool.query(
    `SELECT s.id, s.job_id FROM s4_steps s
       JOIN s4_outbox o ON o.id = s.job_id
      WHERE s.status IN ('queued', 'running')
        AND o.sent_at IS NOT NULL
        AND o.sent_at < now() - make_interval(secs => $1)`,
    [RECONCILE_GRACE_S],
  );
  for (const r of rows) {
    const job = await queue.getJob(r.job_id);
    const state = job ? await job.getState() : 'missing';
    if (state === 'missing' || state === 'unknown' || state === 'failed') {
      const ok = await tx((c) => enqueueStep(c, r.id, ['queued', 'running'], r.job_id));
      if (ok) log(`reconciler: re-queued step ${r.id} (job was ${state})`);
    }
  }
}

function loop(name: string, ms: number, fn: () => Promise<void>) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      console.error(`[worker ${process.pid}] ${name} error:`, (e as Error).message);
    } finally {
      busy = false;
    }
  }, ms);
}

const worker = new Worker(QUEUE, processStep, {
  connection: redis(),
  concurrency: 2,
  lockDuration: LOCK_MS,
  stalledInterval: STALLED_MS,
  maxStalledCount: 2,
});
worker.on('error', (e) => console.error(`[worker ${process.pid}] bullmq error:`, e.message));
worker.on('failed', (j, e) => console.error(`[worker ${process.pid}] job ${j?.id} failed:`, e.message));

loop('relay', RELAY_MS, relayOnce);
loop('reconciler', RECONCILE_MS, reconcileOnce);
reconcileOnce().catch(() => {}); // also at startup
log('started');
