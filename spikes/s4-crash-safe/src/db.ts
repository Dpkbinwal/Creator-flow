import * as path from 'path';
import { randomUUID } from 'crypto';
import * as dotenv from 'dotenv';
import { Pool, PoolClient } from 'pg';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// Spikes use their own database so they never touch the app schema managed by Prisma.
export const DATABASE_URL =
  process.env.SPIKE_DATABASE_URL ?? process.env.DATABASE_URL!.replace(/\/creatorflow(\?|$)/, '/creatorflow_spikes$1');
export const REDIS_URL = process.env.REDIS_URL!;
export const QUEUE = 's4-steps';

export const pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
// Without this, a Postgres restart crashes the process via an unhandled 'error' event.
pool.on('error', (e) => console.error('[pg] idle client error:', e.message));

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Minimal slice of the docs/08 model. Postgres is the source of truth.
export const SCHEMA = `
DROP TABLE IF EXISTS s4_charges, s4_executions, s4_outputs, s4_outbox, s4_steps, s4_runs CASCADE;
CREATE TABLE s4_runs (
  id uuid PRIMARY KEY,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE s4_steps (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES s4_runs(id),
  idx int NOT NULL,
  status text NOT NULL,              -- pending | queued | running | succeeded
  version int NOT NULL DEFAULT 0,
  attempt int NOT NULL DEFAULT 0,
  job_id uuid,                       -- the ONLY job allowed to execute this step
  input_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, idx)
);
CREATE TABLE s4_outbox (
  id uuid PRIMARY KEY,               -- also used as the BullMQ jobId (dedupe)
  topic text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz
);
-- One output per input_hash: a re-run can never produce a second asset.
CREATE TABLE s4_outputs (
  input_hash text PRIMARY KEY,
  step_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Simulated paid provider call, deduped by idempotency key.
CREATE TABLE s4_charges (
  idempotency_key text PRIMARY KEY,
  step_id uuid NOT NULL,
  amount_cents int NOT NULL
);
-- Raw log of every time the "work" actually started (re-executions are visible here).
CREATE TABLE s4_executions (
  id bigserial PRIMARY KEY,
  step_id uuid NOT NULL,
  pid int NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
`;

/**
 * Moves a step to `queued` with a fresh job id and writes the outbox row
 * in the SAME transaction (docs/07 §3). Conditional: returns false if the
 * step is not in one of `from` (or no longer owned by `expectedJobId`).
 */
export async function enqueueStep(
  c: PoolClient,
  stepId: string,
  from: string[],
  expectedJobId?: string,
): Promise<boolean> {
  const jobId = randomUUID();
  const r = await c.query(
    `UPDATE s4_steps
        SET status = 'queued', job_id = $2, attempt = attempt + 1,
            version = version + 1, updated_at = now()
      WHERE id = $1 AND status = ANY($3)
        AND ($4::uuid IS NULL OR job_id = $4::uuid)`,
    [stepId, jobId, from, expectedJobId ?? null],
  );
  if (r.rowCount === 0) return false;
  await c.query(`INSERT INTO s4_outbox (id, topic, payload) VALUES ($1, 'step.run', $2)`, [
    jobId,
    { stepId },
  ]);
  return true;
}

export async function createRun(steps: number): Promise<string> {
  const runId = randomUUID();
  await tx(async (c) => {
    await c.query(`INSERT INTO s4_runs (id, status) VALUES ($1, 'running')`, [runId]);
    let first = '';
    for (let i = 0; i < steps; i++) {
      const id = randomUUID();
      if (i === 0) first = id;
      await c.query(
        `INSERT INTO s4_steps (id, run_id, idx, status, input_hash) VALUES ($1, $2, $3, 'pending', $4)`,
        [id, runId, i, `${runId}:${i}`],
      );
    }
    await enqueueStep(c, first, ['pending']);
  });
  return runId;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
