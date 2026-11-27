import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { config } from './config';

// AES-256-GCM for secrets at rest (docs/08 §1: columns ending _enc; docs/11).
// Format: v1.<iv>.<tag>.<ciphertext>, base64url parts. The version prefix allows key rotation later.
const defaultKey = () => Buffer.from(config.ENCRYPTION_KEY, 'base64');

export function encryptSecret(plain: string, key: Buffer = defaultKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function decryptSecret(blob: string, key: Buffer = defaultKey()): string {
  const [v, iv, tag, ct] = blob.split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('Unrecognised secret format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8'); // throws if tampered
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** AES-256-GCM for large blobs (backups): [12-byte iv][16-byte tag][ciphertext]. */
export function encryptBuffer(plain: Buffer, key: Buffer = defaultKey()): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}
export function decryptBuffer(blob: Buffer, key: Buffer = defaultKey()): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]); // throws if tampered
}
export const sha256Buf = (b: Buffer) => createHash('sha256').update(b).digest('hex');
