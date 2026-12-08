// docs/29 §4.3 growth stage: monthly range partitions for the append-only, time-keyed tables, so old months leave by
// DETACH + DROP (instant, no vacuum debt) instead of row deletes, and recent-month queries touch one small partition.
//
//   step_events          by at    (pruned after PRUNE_STEP_EVENTS_DAYS)
//   audit_logs           by at    (kept 2 years by RetentionService)
//   analytics_snapshots  by day   (kept; FK to posts stays, unique (post_id, day) includes the key)
//
// ai_usage is NOT partitioned: its global UNIQUE (idempotency_key) cannot hold across partitions, and pruning already
// rolls it up. Converting is an operator step when a table grows (`pnpm --filter @cf/backend partitions convert`),
// not a migration: it rebuilds the table by swap in one transaction (copy into a partitioned twin, rename both), keeps
// the old table as <name>_unpartitioned for rollback (`revert`), and is rehearsed end to end by the swap drill (`drill`
// and test/stage7-partitions.spec.ts). Prisma is unaffected: the model keeps @id(id); the database key becomes
// (id, <key>) because a partitioned table's primary key must contain the partition key. UUIDv7 ids sort by time anyway.
import type { PrismaClient } from '@prisma/client';

export interface PartitionSpec {
  table: string;
  /** The range key (timestamptz or date). */
  column: string;
  /** Indexes to recreate on the partitioned table (the primary key and named uniques are handled separately). */
  indexes: string[];
  /** Unique constraints (must include `column`). */
  uniques?: string[][];
  /** Foreign keys to recreate: [column, referenced table, referenced column, on delete]. */
  foreignKeys?: [string, string, string, 'CASCADE' | 'SET NULL' | 'RESTRICT'][];
}

export const PARTITIONED: PartitionSpec[] = [
  { table: 'step_events', column: 'at', indexes: ['(run_id, at)', '(at)'] },
  { table: 'audit_logs', column: 'at', indexes: ['(workspace_id, at)', '(at)'] },
  {
    table: 'analytics_snapshots', column: 'day', indexes: ['(workspace_id, day)'],
    uniques: [['post_id', 'day']], foreignKeys: [['post_id', 'posts', 'id', 'CASCADE']],
  },
];

/** How many months ahead partitions are kept ready (the maintenance job tops this up). */
export const MONTHS_AHEAD = 3;

type Db = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe' | '$transaction'>;
/** A known table name, or a spec (the swap drill passes one for its scratch clone). */
export type Target = string | PartitionSpec;
const spec = (target: Target): PartitionSpec => {
  if (typeof target !== 'string') return target;
  const s = PARTITIONED.find((p) => p.table === target);
  if (!s) throw new Error(`${target} is not a partitionable table (${PARTITIONED.map((p) => p.table).join(', ')}).`);
  return s;
};
const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`Bad identifier ${s}`);
  return `"${s}"`;
};
const monthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
const addMonths = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
const ym = (d: Date) => `${d.getUTCFullYear()}_${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const partitionName = (table: string, month: Date) => `${table}_p${ym(month)}`;

export async function isPartitioned(db: Db, table: string): Promise<boolean> {
  const r = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM pg_partitioned_table pt JOIN pg_class c ON c.oid = pt.partrelid WHERE c.relname = $1 AND c.relnamespace = 'public'::regnamespace`, table);
  return Number(r[0]?.n ?? 0) > 0;
}

export interface PartitionInfo { name: string; from: string | null; to: string | null; isDefault: boolean; rows: number }

/** The table's partitions with their month bounds and (estimated) row counts. */
export async function partitions(db: Db, table: string): Promise<PartitionInfo[]> {
  const rows = await db.$queryRawUnsafe<{ name: string; bound: string; rows: number }[]>(`
    SELECT c.relname AS name, pg_get_expr(c.relpartbound, c.oid) AS bound, GREATEST(c.reltuples, 0)::int AS rows
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
     WHERE p.relname = $1 AND p.relnamespace = 'public'::regnamespace ORDER BY c.relname`, table);
  return rows.map((r) => {
    const m = /FROM \('([^']+)'\) TO \('([^']+)'\)/.exec(r.bound);
    return { name: r.name, from: m ? m[1]!.slice(0, 10) : null, to: m ? m[2]!.slice(0, 10) : null, isDefault: r.bound === 'DEFAULT', rows: r.rows };
  });
}

/** Creates the monthly partition for `month` unless it exists. Rows already in the default partition for that month block it (reported). */
async function ensureMonth(db: Db, table: string, month: Date): Promise<boolean> {
  const name = partitionName(table, month);
  const exists = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM pg_class WHERE relname = $1 AND relnamespace = 'public'::regnamespace`, name);
  if (Number(exists[0]?.n ?? 0) > 0) return false;
  await db.$executeRawUnsafe(`CREATE TABLE ${ident(name)} PARTITION OF ${ident(table)} FOR VALUES FROM ('${iso(month)}') TO ('${iso(addMonths(month, 1))}')`);
  return true;
}

/** Keeps partitions ready from this month to MONTHS_AHEAD ahead. No-op on an unpartitioned table. Returns the ones made. */
export async function ensureFuture(db: Db, table: string, now = new Date()): Promise<string[]> {
  if (!(await isPartitioned(db, table))) return [];
  const made: string[] = [];
  for (let i = 0; i <= MONTHS_AHEAD; i++) {
    const m = addMonths(monthStart(now), i);
    if (await ensureMonth(db, table, m)) made.push(partitionName(table, m));
  }
  return made;
}

/**
 * Detaches and drops every monthly partition that ends on or before `before` (whole months only: the month that
 * contains `before` stays, and row deletes trim it). Returns the dropped partition names.
 */
export async function dropMonthsBefore(db: Db, table: string, before: Date): Promise<string[]> {
  if (!(await isPartitioned(db, table))) return [];
  const dropped: string[] = [];
  for (const p of await partitions(db, table)) {
    if (p.isDefault || !p.to || new Date(`${p.to}T00:00:00Z`) > before) continue;
    await db.$executeRawUnsafe(`ALTER TABLE ${ident(table)} DETACH PARTITION ${ident(p.name)}`);
    await db.$executeRawUnsafe(`DROP TABLE ${ident(p.name)}`);
    dropped.push(p.name);
  }
  return dropped;
}

/**
 * The swap: rebuilds `table` as a monthly-partitioned table in ONE transaction (writers wait on the ACCESS EXCLUSIVE
 * lock for the copy; run it in a quiet window). The old table is kept as <table>_unpartitioned for `revert`.
 */
export async function convert(db: Db, target: Target, now = new Date()): Promise<{ months: number; rows: number }> {
  const s = spec(target);
  const table = s.table;
  if (await isPartitioned(db, table)) throw new Error(`${table} is already partitioned.`);
  const t = ident(table);
  const col = ident(s.column);
  const tmp = `${table}_partitioned_new`;
  const old = `${table}_unpartitioned`;
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`LOCK TABLE ${t} IN ACCESS EXCLUSIVE MODE`);
    const [range] = await tx.$queryRawUnsafe<{ lo: Date | null; n: bigint }[]>(`SELECT min(${col})::timestamptz AS lo, count(*)::bigint AS n FROM ${t}`);
    // Same columns, defaults, NOT NULLs and CHECKs; keys and indexes are made below to fit the partitioning.
    await tx.$executeRawUnsafe(`DROP TABLE IF EXISTS ${ident(tmp)}`);
    await tx.$executeRawUnsafe(`CREATE TABLE ${ident(tmp)} (LIKE ${t} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING GENERATED) PARTITION BY RANGE (${col})`);
    await tx.$executeRawUnsafe(`ALTER TABLE ${ident(tmp)} ADD PRIMARY KEY (id, ${col})`);
    for (const u of s.uniques ?? []) await tx.$executeRawUnsafe(`ALTER TABLE ${ident(tmp)} ADD UNIQUE (${u.map(ident).join(', ')})`);
    for (const ix of s.indexes) await tx.$executeRawUnsafe(`CREATE INDEX ON ${ident(tmp)} ${ix}`);
    // Monthly partitions from the oldest row's month to MONTHS_AHEAD ahead, plus a DEFAULT for anything outside.
    const first = monthStart(range?.lo ? new Date(range.lo) : now);
    const last = addMonths(monthStart(now), MONTHS_AHEAD);
    let months = 0;
    for (let m = first; m <= last; m = addMonths(m, 1), months++) {
      await tx.$executeRawUnsafe(`CREATE TABLE ${ident(`${tmp}_p${ym(m)}`)} PARTITION OF ${ident(tmp)} FOR VALUES FROM ('${iso(m)}') TO ('${iso(addMonths(m, 1))}')`);
    }
    await tx.$executeRawUnsafe(`CREATE TABLE ${ident(`${tmp}_default`)} PARTITION OF ${ident(tmp)} DEFAULT`);
    await tx.$executeRawUnsafe(`INSERT INTO ${ident(tmp)} SELECT * FROM ${t}`);
    // Swap names: the old table (and its constraints) step aside; the new one takes the name the app uses.
    await tx.$executeRawUnsafe(`ALTER TABLE ${t} RENAME TO ${ident(old)}`);
    await tx.$executeRawUnsafe(`ALTER TABLE ${ident(tmp)} RENAME TO ${t}`);
    const parts = await tx.$queryRawUnsafe<{ name: string }[]>(`SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = $1::regclass`, table);
    for (const p of parts) await tx.$executeRawUnsafe(`ALTER TABLE ${ident(p.name)} RENAME TO ${ident(p.name.replace(`${tmp}_`, `${table}_`))}`);
    for (const [c, refT, refC, onDelete] of s.foreignKeys ?? []) {
      await tx.$executeRawUnsafe(`ALTER TABLE ${t} ADD FOREIGN KEY (${ident(c)}) REFERENCES ${ident(refT)} (${ident(refC)}) ON DELETE ${onDelete}`);
    }
    // Triggers are not copied by LIKE: recreate every user trigger (audit_logs' append-only guard above all) on the
    // partitioned table, where Postgres applies it to every partition.
    const triggers = await tx.$queryRawUnsafe<{ def: string }[]>(`SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal`, old);
    for (const tr of triggers) {
      const def = tr.def.replace(new RegExp(`ON (public\\.)?"?${old}"?`), `ON public.${t}`);
      if (def === tr.def) throw new Error(`Could not move trigger: ${tr.def}`);
      await tx.$executeRawUnsafe(def);
    }
    // The old table keeps its rows for rollback but must not hold the post FK cascade open: drop its FKs.
    const fks = await tx.$queryRawUnsafe<{ name: string }[]>(`SELECT conname AS name FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'f'`, old);
    for (const f of fks) await tx.$executeRawUnsafe(`ALTER TABLE ${ident(old)} DROP CONSTRAINT ${ident(f.name)}`);
    return { months, rows: Number(range?.n ?? 0) };
  }, { timeout: 30 * 60_000, maxWait: 60_000 });
}

/** Rollback of `convert`: copies rows written since back into the kept unpartitioned table and swaps it back. */
export async function revert(db: Db, target: Target): Promise<{ rows: number }> {
  const s = spec(target);
  const table = s.table;
  if (!(await isPartitioned(db, table))) throw new Error(`${table} is not partitioned.`);
  const t = ident(table);
  const old = `${table}_unpartitioned`;
  return db.$transaction(async (tx) => {
    const [has] = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM pg_class WHERE relname = $1 AND relnamespace = 'public'::regnamespace`, old);
    if (!Number(has?.n ?? 0)) throw new Error(`${old} is gone; revert needs it. Rebuild from a backup instead.`);
    await tx.$executeRawUnsafe(`LOCK TABLE ${t} IN ACCESS EXCLUSIVE MODE`);
    await tx.$executeRawUnsafe(`TRUNCATE ${ident(old)}`);
    await tx.$executeRawUnsafe(`INSERT INTO ${ident(old)} SELECT * FROM ${t}`);
    const [n] = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM ${ident(old)}`);
    await tx.$executeRawUnsafe(`DROP TABLE ${t}`); // drops its partitions too
    await tx.$executeRawUnsafe(`ALTER TABLE ${ident(old)} RENAME TO ${t}`);
    for (const [c, refT, refC, onDelete] of s.foreignKeys ?? []) {
      await tx.$executeRawUnsafe(`ALTER TABLE ${t} ADD FOREIGN KEY (${ident(c)}) REFERENCES ${ident(refT)} (${ident(refC)}) ON DELETE ${onDelete}`);
    }
    return { rows: Number(n?.n ?? 0) };
  }, { timeout: 30 * 60_000, maxWait: 60_000 });
}

/** After a successful conversion has run for a while: drop the rollback copy to reclaim its disk. */
export async function dropRollbackCopy(db: Db, target: Target): Promise<boolean> {
  const table = spec(target).table;
  const n = await db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${ident(`${table}_unpartitioned`)}`);
  return n >= 0;
}
