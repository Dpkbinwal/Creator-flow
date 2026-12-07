/**
 * Re-encrypts every secret column with the current ENCRYPTION_KEY (docs/29 §4.5):
 *   pnpm --filter @cf/backend keys:rotate [--dry-run]
 * Steps: 1) put the new key in ENCRYPTION_KEY with a new ENCRYPTION_KEY_ID and the old one in ENCRYPTION_KEYS_OLD
 * ("k1:<base64>"); 2) deploy; 3) run this; 4) when it reports 0 failed and 0 left, remove the old key.
 */
import { PrismaClient } from '@prisma/client';
import { config } from './platform/config';
import { rotateSecrets } from './platform/key-rotation';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const prisma = new PrismaClient();
  try {
    const report = await rotateSecrets(prisma, { dryRun });
    console.table(report);
    const failed = report.reduce((n, r) => n + r.failed, 0);
    const rotated = report.reduce((n, r) => n + r.rotated, 0);
    console.log(`${dryRun ? '[dry run] would re-encrypt' : 'Re-encrypted'} ${rotated} value(s) with key "${config.ENCRYPTION_KEY_ID}".${failed ? ` ${failed} value(s) could not be decrypted with any configured key: keep the old key until they are resolved.` : ''}`);
    if (!dryRun) {
      await prisma.auditLog.create({ data: { workspaceId: null, actorKind: 'system', action: 'platform.keys_rotated', targetType: 'keyring', targetId: null, after: { keyId: config.ENCRYPTION_KEY_ID, rotated, failed } } });
    }
    if (failed) process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
