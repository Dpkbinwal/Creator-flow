import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { config } from './config';

// AES-256-GCM for secrets at rest (docs/08 §1: columns ending _enc; docs/11), with a keyring (docs/29 §4.5).
//
// Secrets (strings):  v2.<keyId>.<iv>.<tag>.<ciphertext>   (base64url parts; new writes)
//                     v1.<iv>.<tag>.<ciphertext>           (legacy: no key id; tried against every known key)
// Blobs (backups):    "CFB2" <keyIdLen:1> <keyId> <iv:12> <tag:16> <ciphertext>
//                     <iv:12> <tag:16> <ciphertext>        (legacy)
//
// Rotation: set the new key as ENCRYPTION_KEY with a new ENCRYPTION_KEY_ID, move the old one to ENCRYPTION_KEYS_OLD
// ("k1:<base64>"), deploy, then run `pnpm keys:rotate` to re-encrypt every column; then drop the old key.

type Ring = { currentId: string; current: Buffer; keys: Map<string, Buffer>; backupId: string; backup: Buffer };
let cached: { sig: string; ring: Ring } | null = null;

/** The keyring from config (rebuilt if the config values change, e.g. in tests). */
export function keyring(): Ring {
  const sig = [config.ENCRYPTION_KEY, config.ENCRYPTION_KEY_ID, config.ENCRYPTION_KEYS_OLD ?? '', config.BACKUP_ENCRYPTION_KEY ?? ''].join('|');
  if (cached?.sig === sig) return cached.ring;
  const current = Buffer.from(config.ENCRYPTION_KEY, 'base64');
  const keys = new Map<string, Buffer>([[config.ENCRYPTION_KEY_ID, current]]);
  for (const e of (config.ENCRYPTION_KEYS_OLD ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [id, b64] = e.split(':');
    if (id && b64 && !keys.has(id)) keys.set(id, Buffer.from(b64, 'base64'));
  }
  const backup = config.BACKUP_ENCRYPTION_KEY ? Buffer.from(config.BACKUP_ENCRYPTION_KEY, 'base64') : current;
  const backupId = config.BACKUP_ENCRYPTION_KEY ? 'backup' : config.ENCRYPTION_KEY_ID;
  if (config.BACKUP_ENCRYPTION_KEY) keys.set('backup', backup);
  const ring = { currentId: config.ENCRYPTION_KEY_ID, current, keys, backupId, backup };
  cached = { sig, ring };
  return ring;
}

function seal(plain: Buffer, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ct };
}
function open(iv: Buffer, tag: Buffer, ct: Buffer, key: Buffer) {
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]); // throws if tampered or the wrong key
}
/** Legacy data has no key id: try the current key first, then the others. */
function openAny(iv: Buffer, tag: Buffer, ct: Buffer, first?: Buffer) {
  const r = keyring();
  const order = [first, r.current, ...r.keys.values()].filter((k): k is Buffer => !!k);
  let last: unknown;
  for (const k of new Set(order)) {
    try { return open(iv, tag, ct, k); } catch (e) { last = e; }
  }
  throw last ?? new Error('No key could decrypt this value');
}

/** Encrypts with the current key (v2, with its key id). An explicit key writes the legacy v1 format. */
export function encryptSecret(plain: string, key?: Buffer): string {
  const b64 = (b: Buffer) => b.toString('base64url');
  if (key) {
    const { iv, tag, ct } = seal(Buffer.from(plain, 'utf8'), key);
    return ['v1', b64(iv), b64(tag), b64(ct)].join('.');
  }
  const r = keyring();
  const { iv, tag, ct } = seal(Buffer.from(plain, 'utf8'), r.current);
  return ['v2', r.currentId, b64(iv), b64(tag), b64(ct)].join('.');
}

export function decryptSecret(blob: string, key?: Buffer): string {
  const parts = blob.split('.');
  const buf = (s: string) => Buffer.from(s, 'base64url');
  if (parts[0] === 'v2' && parts.length === 5) {
    const [, kid, iv, tag, ct] = parts as [string, string, string, string, string];
    const k = key ?? keyring().keys.get(kid);
    if (!k) throw new Error(`Encrypted with key "${kid}", which is not configured (ENCRYPTION_KEY / ENCRYPTION_KEYS_OLD)`);
    return open(buf(iv), buf(tag), buf(ct), k).toString('utf8');
  }
  if (parts[0] === 'v1' && parts.length === 4) {
    const [, iv, tag, ct] = parts as [string, string, string, string];
    return (key ? open(buf(iv), buf(tag), buf(ct), key) : openAny(buf(iv), buf(tag), buf(ct))).toString('utf8');
  }
  throw new Error('Unrecognised secret format');
}

/** True when the value is already encrypted with the current key (nothing for `keys:rotate` to do). */
export const isCurrentKey = (blob: string) => blob.startsWith(`v2.${keyring().currentId}.`);

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

const MAGIC = Buffer.from('CFB2');

/** AES-256-GCM for large blobs (backups), with the BACKUP key when one is configured. An explicit key writes legacy. */
export function encryptBuffer(plain: Buffer, key?: Buffer): Buffer {
  if (key) {
    const { iv, tag, ct } = seal(plain, key);
    return Buffer.concat([iv, tag, ct]);
  }
  const r = keyring();
  const { iv, tag, ct } = seal(plain, r.backup);
  const kid = Buffer.from(r.backupId);
  return Buffer.concat([MAGIC, Buffer.from([kid.length]), kid, iv, tag, ct]);
}
export function decryptBuffer(blob: Buffer, key?: Buffer): Buffer {
  if (blob.subarray(0, 4).equals(MAGIC)) {
    const n = blob[4] ?? 0;
    const kid = blob.subarray(5, 5 + n).toString();
    const k = key ?? keyring().keys.get(kid);
    const at = 5 + n;
    if (k) {
      try { return open(blob.subarray(at, at + 12), blob.subarray(at + 12, at + 28), blob.subarray(at + 28), k); } catch (e) { if (key) throw e; }
    } else if (/^[a-z0-9]{1,16}$/.test(kid)) {
      throw new Error(`Backup encrypted with key "${kid}", which is not configured`);
    }
    // Else: a legacy blob whose random IV happened to start with the magic bytes; fall through.
  }
  const iv = blob.subarray(0, 12), tag = blob.subarray(12, 28), ct = blob.subarray(28);
  return key ? open(iv, tag, ct, key) : openAny(iv, tag, ct, keyring().backup);
}
export const sha256Buf = (b: Buffer) => createHash('sha256').update(b).digest('hex');
