import type { PrismaClient } from '@prisma/client';
import { decryptSecret, encryptSecret, isCurrentKey } from './crypto';

/** Every encrypted column (docs/08 §1: names end in _enc). A new one must be added here; the test checks the schema. */
export const ENCRYPTED_COLUMNS: { table: string; columns: string[]; key?: string }[] = [
  { table: 'users', columns: ['totp_secret_enc'] },
  { table: 'provider_keys', columns: ['secret_enc'], key: `workspace_id::text || '|' || provider_id` }, // composite primary key
  { table: 'social_accounts', columns: ['access_token_enc', 'refresh_token_enc'] },
  { table: 'webhook_endpoints', columns: ['secret_enc'] },
  { table: 'client_report_links', columns: ['token_enc'] }, // docs/35 G14: the report link token, kept so monthly emails can reuse the link
];

export interface RotationReport { table: string; column: string; rotated: number; current: number; failed: number }

/**
 * Re-encrypts every secret column with the current key (docs/29 §4.5). Idempotent and resumable: rows already on the
 * current key are skipped, each row is updated only if its value did not change meanwhile (compare-and-set), and a row
 * that no key can decrypt is counted and left alone (never overwritten). `dryRun` only counts.
 */
export async function rotateSecrets(prisma: PrismaClient, opts: { dryRun?: boolean; batch?: number } = {}): Promise<RotationReport[]> {
  const batch = opts.batch ?? 500;
  const out: RotationReport[] = [];
  for (const { table, columns, key: keyExpr } of ENCRYPTED_COLUMNS) {
    const k = keyExpr ?? 'id::text'; // a text key per row, for keyset paging and the compare-and-set update
    for (const column of columns) {
      const r: RotationReport = { table, column, rotated: 0, current: 0, failed: 0 };
      let after = '';
      for (;;) {
        const rows = await prisma.$queryRawUnsafe<{ id: string; v: string }[]>(
          `SELECT ${k} AS id, "${column}" AS v FROM "${table}" WHERE "${column}" IS NOT NULL AND (${k}) COLLATE "C" > $1 ORDER BY (${k}) COLLATE "C" LIMIT ${batch}`, after);
        if (!rows.length) break;
        for (const row of rows) {
          if (isCurrentKey(row.v)) { r.current++; continue; }
          let plain: string;
          try { plain = decryptSecret(row.v); } catch { r.failed++; continue; }
          if (opts.dryRun) { r.rotated++; continue; }
          const n = await prisma.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = $1 WHERE (${k}) = $2 AND "${column}" = $3`, encryptSecret(plain), row.id, row.v);
          if (n) r.rotated++;
        }
        after = rows[rows.length - 1]!.id;
      }
      out.push(r);
    }
  }
  return out;
}
