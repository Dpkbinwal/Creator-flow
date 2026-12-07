/**
 * docs/29 §4.5 keyring: new ciphertext carries its key id; legacy v1 values and retired keys still decrypt; rotation
 * re-encrypts every _enc column (resumable, compare-and-set, never overwrites what it cannot read); backups use their
 * own key. The test restores the original key at the end so the shared test database stays readable.
 */
import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'crypto';
import { config } from '../src/platform/config';
import { decryptBuffer, decryptSecret, encryptBuffer, encryptSecret, isCurrentKey } from '../src/platform/crypto';
import { ENCRYPTED_COLUMNS, rotateSecrets } from '../src/platform/key-rotation';

let prisma: PrismaClient;
const original = { key: config.ENCRYPTION_KEY, id: config.ENCRYPTION_KEY_ID, old: config.ENCRYPTION_KEYS_OLD, backup: config.BACKUP_ENCRYPTION_KEY };
const newKey = () => randomBytes(32).toString('base64');
function use(key: string, id: string, old?: string, backup?: string) {
  Object.assign(config, { ENCRYPTION_KEY: key, ENCRYPTION_KEY_ID: id, ENCRYPTION_KEYS_OLD: old, BACKUP_ENCRYPTION_KEY: backup });
}
jest.setTimeout(120_000);

beforeAll(() => { prisma = new PrismaClient(); });
afterAll(async () => {
  use(original.key, original.id, original.old, original.backup);
  await prisma?.$disconnect();
});

describe('secrets', () => {
  it('new values carry the key id; legacy v1 values still decrypt; tampering throws', () => {
    use(original.key, 'k1');
    const v = encryptSecret('hello');
    expect(v).toMatch(/^v2\.k1\./);
    expect(isCurrentKey(v)).toBe(true);
    expect(decryptSecret(v)).toBe('hello');
    const legacy = encryptSecret('old', Buffer.from(original.key, 'base64'));
    expect(legacy).toMatch(/^v1\./);
    expect(isCurrentKey(legacy)).toBe(false);
    expect(decryptSecret(legacy)).toBe('old');
    const parts = v.split('.');
    parts[4] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
    expect(() => decryptSecret('v9.x.y')).toThrow(/format/);
  });

  it('after a key change, old values decrypt only while the old key is listed', () => {
    use(original.key, 'k1');
    const before = encryptSecret('kept');
    const legacy = encryptSecret('legacy', Buffer.from(original.key, 'base64'));
    use(newKey(), 'k2', `k1:${original.key}`);
    expect(decryptSecret(before)).toBe('kept');
    expect(decryptSecret(legacy)).toBe('legacy');
    expect(encryptSecret('x')).toMatch(/^v2\.k2\./);
    use(config.ENCRYPTION_KEY, 'k2'); // old key dropped
    expect(() => decryptSecret(before)).toThrow(/key "k1"/);
    expect(() => decryptSecret(legacy)).toThrow();
  });
});

describe('rotation', () => {
  it('every _enc column in the database is covered', async () => {
    const cols = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND column_name LIKE '%\_enc'`;
    const known = new Set(ENCRYPTED_COLUMNS.flatMap((t) => t.columns.map((c) => `${t.table}.${c}`)));
    expect(cols.map((c) => `${c.table_name}.${c.column_name}`).filter((c) => !known.has(c))).toEqual([]);
  });

  it('re-encrypts with the new key, skips current values, leaves unreadable ones alone, and can be rerun', async () => {
    use(original.key, original.id);
    const ws = await prisma.workspace.create({ data: { name: 'Keyring' } });
    const u = await prisma.user.create({ data: { email: `keyring-${Date.now()}@test.local`, name: 'K', passwordHash: 'x' } });
    const a = await prisma.webhookEndpoint.create({ data: { workspaceId: ws.id, url: 'https://example.com/a', secretEnc: encryptSecret('whsec_a'), events: ['ping'] } });
    const b = await prisma.webhookEndpoint.create({ data: { workspaceId: ws.id, url: 'https://example.com/b', secretEnc: encryptSecret('whsec_b', Buffer.from(original.key, 'base64')), events: ['ping'] } });
    const lost = encryptSecret('lost', randomBytes(32)); // a key nobody has any more
    const c = await prisma.webhookEndpoint.create({ data: { workspaceId: ws.id, url: 'https://example.com/c', secretEnc: lost, events: ['ping'] } });
    await prisma.user.update({ where: { id: u.id }, data: { totpSecretEnc: encryptSecret('JBSWY3DPEHPK3PXP') } });

    const k2 = newKey();
    use(k2, 'k2', `${original.id}:${original.key}`);
    const dry = await rotateSecrets(prisma, { dryRun: true });
    expect(dry.find((r) => r.table === 'webhook_endpoints')!.rotated).toBeGreaterThanOrEqual(2);
    expect((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: a.id } })).secretEnc).toMatch(new RegExp(`^v2\\.${original.id}\\.`)); // dry run changed nothing

    const report = await rotateSecrets(prisma, { batch: 2 }); // small batches exercise the keyset paging
    const wh = report.find((r) => r.table === 'webhook_endpoints')!;
    expect(wh.rotated).toBeGreaterThanOrEqual(2);
    expect(wh.failed).toBeGreaterThanOrEqual(1);
    const rows = await prisma.webhookEndpoint.findMany({ where: { workspaceId: ws.id }, orderBy: { url: 'asc' } });
    expect(rows[0]!.secretEnc).toMatch(/^v2\.k2\./);
    expect(rows[1]!.secretEnc).toMatch(/^v2\.k2\./);
    expect(rows[2]!.secretEnc).toBe(lost); // untouched
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).totpSecretEnc).toMatch(/^v2\.k2\./);

    use(k2, 'k2'); // old key removed: everything rotated still reads
    expect(decryptSecret(rows[0]!.secretEnc)).toBe('whsec_a');
    expect(decryptSecret(rows[1]!.secretEnc)).toBe('whsec_b');
    const again = await rotateSecrets(prisma);
    expect(again.find((r) => r.table === 'webhook_endpoints')!.rotated).toBe(0);
    void b; void c;

    // Put the shared test database back on the original key.
    use(original.key, original.id, `k2:${k2}`);
    await rotateSecrets(prisma);
    use(original.key, original.id);
    expect(decryptSecret((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: a.id } })).secretEnc)).toBe('whsec_a');
    await prisma.webhookEndpoint.deleteMany({ where: { workspaceId: ws.id } });
  });
});

describe('backups', () => {
  it('use their own key when set; legacy dumps still restore', () => {
    const dump = randomBytes(1000);
    use(original.key, 'k1');
    const legacy = encryptBuffer(dump, Buffer.from(original.key, 'base64'));
    const plain = encryptBuffer(dump);
    expect(plain.subarray(0, 4).toString()).toBe('CFB2');
    const backupKey = newKey();
    use(original.key, 'k1', undefined, backupKey);
    const sep = encryptBuffer(dump);
    expect(sep.subarray(5, 5 + sep[4]!).toString()).toBe('backup');
    expect(decryptBuffer(sep).equals(dump)).toBe(true);
    expect(decryptBuffer(legacy).equals(dump)).toBe(true); // made with the main key before the backup key existed
    expect(decryptBuffer(plain).equals(dump)).toBe(true);
    use(original.key, 'k1'); // backup key missing: its dumps cannot be read, with a clear error
    expect(() => decryptBuffer(sep)).toThrow(/key "backup"/);
    const t = Buffer.from(plain);
    t[t.length - 1] = t[t.length - 1]! ^ 1;
    expect(() => decryptBuffer(t)).toThrow();
  });
});
