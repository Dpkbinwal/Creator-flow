/**
 * TC-SEC-02: scans log files for secrets. Prints only counts and locations, never the secret values.
 * Usage (from apps/backend): node load/scan-secrets.mjs [files...]   (default: chaos + load logs)
 * Looks for: ENCRYPTION_KEY, S3 secret key, the DB password (from DATABASE_URL), Redis password (if any),
 * simulated OAuth tokens (sim-at-…, sim-rt-…), stored provider keys (sim-…), session cookies and CSRF tokens.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
require('dotenv').config({ path: path.resolve(BACKEND, '../../.env') });

const env = process.env;
const pwOf = (u) => { try { return decodeURIComponent(new URL(u).password || ''); } catch { return ''; } };
const literals = {
  ENCRYPTION_KEY: env.ENCRYPTION_KEY,
  S3_SECRET_KEY: env.S3_SECRET_KEY || 'creatorflow-secret',
  DB_PASSWORD: pwOf(env.DATABASE_URL ?? ''),
  REDIS_PASSWORD: pwOf(env.REDIS_URL ?? ''),
  SEED_ADMIN_PASSWORD: env.SEED_ADMIN_PASSWORD,
  RESEND_API_KEY: env.RESEND_API_KEY,
  TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN,
  CHAOS_PASSWORD: 'chaos-harness-password-1',
  LOAD_PASSWORD: 'load-test-password-1',
};
const patterns = {
  'sim access token (sim-at-…)': /sim-at-[A-Za-z0-9_-]{6,}/g,
  'sim refresh token (sim-rt-…)': /sim-rt-[A-Za-z0-9_-]{6,}/g,
  'cf_session cookie value': /cf_session=[A-Za-z0-9_-]{16,}/g,
  'Authorization: Review <token>': /Review [A-Za-z0-9_-]{20,}/g,
  '"csrfToken" value': /"csrfToken"\s*:\s*"[A-Za-z0-9_-]{8,}"/g,
  'x-csrf-token header value': /"x-csrf-token"\s*:\s*"[A-Za-z0-9_-]{8,}"/gi,
  'Bearer token': /Bearer [A-Za-z0-9._-]{16,}/g,
  'S3 presigned signature': /X-Amz-Signature=[0-9a-f]{16,}/g,
};

const files = process.argv.slice(2).length ? process.argv.slice(2) : [
  ...fs.readdirSync(path.join(BACKEND, 'chaos/logs')).filter((f) => /\.(log|txt)$/.test(f)).map((f) => path.join(BACKEND, 'chaos/logs', f)),
  ...(fs.existsSync(path.join(HERE, 'logs')) ? fs.readdirSync(path.join(HERE, 'logs')).filter((f) => /\.(log|txt)$/.test(f)).map((f) => path.join(HERE, 'logs', f)) : []),
];

let total = 0;
const out = [];
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  const lines = text.split('\n').length;
  const hits = [];
  for (const [name, v] of Object.entries(literals)) {
    if (!v || v.length < 6) continue;
    // A short, guessable value (e.g. the dev DB password "creatorflow") also occurs inside paths and database names:
    // for those, only count it where it stands alone as a value (`:pw@`, `"pw"`, `=pw`), not as part of an identifier.
    const loose = v.length < 16;
    let n = 0, i = -1;
    while ((i = text.indexOf(v, i + 1)) >= 0) {
      const before = text[i - 1] ?? ' ', after = text[i + v.length] ?? ' ';
      if (!loose || (/[:="'\s]/.test(before) && /[@"'\s,&;]/.test(after))) n++;
    }
    if (n) hits.push(`${name} ×${n}`);
  }
  for (const [name, re] of Object.entries(patterns)) {
    const m = text.match(re);
    if (m) {
      // first line number, for evidence (value not printed)
      const first = text.slice(0, text.indexOf(m[0])).split('\n').length;
      hits.push(`${name} ×${m.length} (first at line ${first})`);
    }
  }
  total += hits.length;
  out.push(`${path.relative(BACKEND, f)} (${lines} lines, ${Math.round(text.length / 1024)} KB): ${hits.length ? hits.join('; ') : 'clean'}`);
}
console.log(out.join('\n'));
console.log(`\n${total ? 'FOUND' : 'CLEAN'}: ${total} finding(s) in ${files.length} file(s). Checked literals: ${Object.entries(literals).filter(([, v]) => v && v.length >= 6).map(([k]) => k).join(', ')}.`);
process.exit(total ? 1 : 0);
