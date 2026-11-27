#!/usr/bin/env node
// Fails if a file that git would commit looks like it contains a real secret.
// Scans tracked + untracked-but-not-ignored files (so it works before the first commit and in CI).
// Test fixtures use obviously fake values; add a path to ALLOW only for such files.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const PATTERNS = [
  ['Anthropic key', /sk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{80,}/],
  ['OpenAI key', /sk-(?:proj-)?[A-Za-z0-9_-]{40,}/],
  ['Razorpay key', /rzp_(?:live|test)_[A-Za-z0-9]{14}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['Slack token', /\bxox[abpr]-[A-Za-z0-9-]{20,}/],
  ['Resend key', /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/],
];
const ALLOW = [/^apps\/backend\/test\//];
const SKIP_EXT = /\.(png|jpe?g|gif|webp|ico|mp3|mp4|wav|woff2?|ttf|otf|onnx|bin|zip|gz)$/i;

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
  .split('\0').filter(Boolean);

const hits = [];
for (const f of files) {
  if (SKIP_EXT.test(f) || ALLOW.some((r) => r.test(f))) continue;
  let text;
  try { if (statSync(f).size > 2_000_000) continue; text = readFileSync(f, 'utf8'); } catch { continue; }
  text.split('\n').forEach((line, i) => {
    for (const [name, re] of PATTERNS) if (re.test(line)) hits.push(`${f}:${i + 1}  ${name}`);
  });
}
if (files.includes('.env')) hits.push('.env  is tracked (it must stay in .gitignore)');

if (hits.length) {
  console.error(`check-secrets: ${hits.length} possible secret(s). Remove them, rotate the key, and keep real values in .env:\n  ${hits.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-secrets: ${files.length} files clean`);
