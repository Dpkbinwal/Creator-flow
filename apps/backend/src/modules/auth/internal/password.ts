import { randomBytes } from 'crypto';
import { hash, verify } from '@node-rs/argon2';

// Argon2id with OWASP-recommended minimums (19 MiB, t=2, p=1). Algorithm 2 = Argon2id.
const OPTS = { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (pw: string) => hash(pw, OPTS);
export const verifyPassword = (hashed: string, pw: string) => verify(hashed, pw).catch(() => false);

/** Verified against when the email is unknown, so timing doesn't reveal which accounts exist. */
let dummy: Promise<string> | undefined;
export const dummyHash = () => (dummy ??= hashPassword(randomBytes(16).toString('hex')));

/** One-time password for new members, shown once to the admin (no email delivery yet). */
export const temporaryPassword = () => randomBytes(12).toString('base64url');
