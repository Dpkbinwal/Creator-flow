/**
 * docs/29 §4.3 growth stage: partition maintenance for operators (see platform/partitions.ts).
 *   pnpm --filter @cf/backend partitions -- status
 *   pnpm --filter @cf/backend partitions -- convert <table|all>     rebuild as monthly partitions (one transaction; quiet window)
 *   pnpm --filter @cf/backend partitions -- revert <table>          swap the kept unpartitioned copy back in
 *   pnpm --filter @cf/backend partitions -- finalize <table>        drop the rollback copy once the conversion has proven itself
 *   pnpm --filter @cf/backend partitions -- drill                   the swap drill on a scratch copy: convert, write, read,
 *                                                                   detach a month, revert, compare row counts; leaves the
 *                                                                   real tables untouched
 * Uses DATABASE_URL. Take a backup before `convert` on production.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { convert, dropMonthsBefore, dropRollbackCopy, ensureFuture, isPartitioned, PARTITIONED, partitions, revert } from './platform/partitions';

async function main() {
  const [cmd = 'status', target] = process.argv.slice(2).filter((a) => a !== '--');
  const db = new PrismaClient();
  const tables = (t: string | undefined) => {
    if (!t) throw new Error(`Name a table: ${PARTITIONED.map((p) => p.table).join(', ')}${cmd === 'convert' ? ' or all' : ''}.`);
    return t === 'all' ? PARTITIONED.map((p) => p.table) : [t];
  };
  try {
    switch (cmd) {
      case 'status':
        for (const p of PARTITIONED) {
          const on = await isPartitioned(db, p.table);
          console.log(`${p.table} (by ${p.column}): ${on ? 'partitioned' : 'not partitioned'}`);
          if (on) for (const x of await partitions(db, p.table)) console.log(`  ${x.name.padEnd(34)} ${x.isDefault ? 'DEFAULT' : `${x.from} → ${x.to}`}  ~${x.rows} rows`);
        }
        break;
      case 'convert':
        for (const t of tables(target)) {
          const t0 = Date.now();
          const r = await convert(db, t);
          console.log(`${t}: ${r.rows} rows into ${r.months} monthly partitions in ${((Date.now() - t0) / 1000).toFixed(1)} s. Rollback copy: ${t}_unpartitioned.`);
        }
        break;
      case 'revert':
        for (const t of tables(target)) console.log(`${t}: reverted with ${(await revert(db, t)).rows} rows.`);
        break;
      case 'finalize':
        for (const t of tables(target)) { await dropRollbackCopy(db, t); console.log(`${t}: rollback copy dropped.`); }
        break;
      case 'ensure':
        for (const p of PARTITIONED) console.log(`${p.table}: ${(await ensureFuture(db, p.table)).join(', ') || 'nothing to add'}`);
        break;
      case 'drop-before': {
        const [, , when] = process.argv.slice(2).filter((a) => a !== '--');
        if (!when) throw new Error('Usage: drop-before <table> <YYYY-MM-DD>');
        for (const t of tables(target)) console.log(`${t}: dropped ${(await dropMonthsBefore(db, t, new Date(`${when}T00:00:00Z`))).join(', ') || 'nothing'}`);
        break;
      }
      case 'drill': {
        const { swapDrill } = await import('./platform/partition-drill');
        const r = await swapDrill(db);
        for (const line of r.log) console.log(line);
        console.log(r.ok ? 'DRILL PASSED' : 'DRILL FAILED');
        if (!r.ok) process.exitCode = 1;
        break;
      }
      default:
        throw new Error(`Unknown command ${cmd}. Use status, convert, revert, finalize, ensure, drop-before or drill.`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
