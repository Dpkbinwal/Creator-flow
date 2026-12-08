// docs/29 Stage 7 exit: "partition swap drill". Rehearses the whole partition life cycle on a scratch clone of
// step_events (drill_step_events, same columns and constraints), so it can run against production without touching
// real tables: seed rows across past months → convert by swap → write and read through the new table (including a
// row far outside the monthly range, which must land in DEFAULT) → top up future months → drop expired months →
// revert to the unpartitioned copy → compare counts → clean up. Every step is timed and logged.
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { convert, dropMonthsBefore, ensureFuture, isPartitioned, MONTHS_AHEAD, partitions, revert, type PartitionSpec } from './partitions';

type Db = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe' | '$transaction'>;

export const DRILL: PartitionSpec = { table: 'drill_step_events', column: 'at', indexes: ['(run_id, at)', '(at)'] };
const MONTHS_BACK = 5;
const PER_MONTH = 40;

const count = async (db: Db, table: string, where = 'TRUE') =>
  Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "${table}" WHERE ${where}`))[0]?.n ?? 0);

async function cleanup(db: Db) {
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "drill_step_events" CASCADE`);
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "drill_step_events_unpartitioned" CASCADE`);
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "drill_step_events_partitioned_new" CASCADE`);
}

export async function swapDrill(db: Db, now = new Date()): Promise<{ ok: boolean; log: string[] }> {
  const log: string[] = [];
  const problems: string[] = [];
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    const r = await fn();
    log.push(`✓ ${name} (${Date.now() - t0} ms)`);
    return r;
  };
  const expect = (cond: boolean, what: string) => { if (!cond) problems.push(what); log.push(`${cond ? '  ok' : '  FAIL'}: ${what}`); };
  const runId = randomUUID();
  const ws = randomUUID();
  const insert = (at: Date, n: number) => db.$executeRawUnsafe(
    `INSERT INTO "drill_step_events" (id, run_id, workspace_id, type, message, at)
     SELECT gen_random_uuid(), $1::uuid, $2::uuid, 'drill', 'row ' || g, $3::timestamptz + (g || ' minutes')::interval FROM generate_series(1, ${n}) g`, runId, ws, at);

  try {
    await cleanup(db);
    await step('clone step_events as drill_step_events', async () => {
      await db.$executeRawUnsafe(`CREATE TABLE "drill_step_events" (LIKE "step_events" INCLUDING ALL)`);
    });
    await step(`seed ${PER_MONTH} rows in each of the last ${MONTHS_BACK} months`, async () => {
      for (let i = MONTHS_BACK - 1; i >= 0; i--) await insert(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 2)), PER_MONTH);
    });
    const before = await count(db, 'drill_step_events');
    expect(before === MONTHS_BACK * PER_MONTH, `seeded ${before} rows`);

    const conv = await step('convert (swap into monthly partitions)', () => convert(db, DRILL, now));
    expect(await isPartitioned(db, 'drill_step_events'), 'the table is partitioned after the swap');
    expect(conv.rows === before, `all ${before} rows copied (${conv.rows})`);
    expect(conv.months === MONTHS_BACK + MONTHS_AHEAD, `${conv.months} monthly partitions (${MONTHS_BACK} back + this month + ${MONTHS_AHEAD - 1} ahead + 1)`);
    expect(await count(db, 'drill_step_events') === before, 'reads through the new table see every row');

    await step('write after the swap (this month and far outside the range)', async () => {
      await insert(now, 5);
      await insert(new Date(Date.UTC(now.getUTCFullYear() + 3, 0, 1)), 2);
    });
    const parts = await partitions(db, 'drill_step_events');
    const def = parts.find((p) => p.isDefault);
    expect(!!def && await count(db, def.name) === 2, 'rows outside the monthly range land in DEFAULT');
    const thisMonth = parts.find((p) => p.from === new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10));
    expect(!!thisMonth && await count(db, thisMonth.name) === PER_MONTH + 5, `this month's partition holds its rows (${thisMonth?.name})`);
    // Partition pruning: a one-month query plans only that month's partition.
    const plan = (await db.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN SELECT count(*) FROM "drill_step_events" WHERE at >= $1 AND at < $2`, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)))).map((r) => r['QUERY PLAN']).join('\n');
    const scanned = (plan.match(/drill_step_events_p\d{4}_\d{2}/g) ?? []).length;
    expect(scanned === 1, `a one-month query scans 1 partition (scanned ${scanned})`);

    const made = await step('ensureFuture (idempotent top-up)', () => ensureFuture(db, DRILL.table, now));
    expect(made.length === 0, 'future months already exist after convert');
    const later = await step('ensureFuture two months later', () => ensureFuture(db, DRILL.table, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 15))));
    expect(later.length === 2, `two new months added (${later.join(', ')})`);

    const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 10));
    const dropped = await step('drop whole months before the retention cut-off', () => dropMonthsBefore(db, DRILL.table, cutoff));
    expect(dropped.length === MONTHS_BACK - 3, `${MONTHS_BACK - 3} old months detached and dropped (${dropped.join(', ')})`);
    const left = await count(db, 'drill_step_events');
    expect(left === before - dropped.length * PER_MONTH + 7, `${left} rows left (old months gone, new rows kept)`);

    const rev = await step('revert (swap the unpartitioned copy back)', () => revert(db, DRILL));
    expect(!(await isPartitioned(db, 'drill_step_events')), 'the table is a plain table again');
    expect(rev.rows === left && await count(db, 'drill_step_events') === left, `revert kept all ${left} current rows`);
    expect(await count(db, 'drill_step_events', `type = 'drill'`) === left, 'rows are readable after the revert');
  } catch (e) {
    problems.push((e as Error).message);
    log.push(`✗ ${(e as Error).message}`);
  } finally {
    await cleanup(db).catch(() => undefined);
    log.push('cleaned up the scratch tables');
  }
  return { ok: problems.length === 0, log };
}
