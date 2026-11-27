#!/usr/bin/env node
// NFR-SEC-06 (docs/22 G6): fail CI on any HIGH or CRITICAL advisory in production dependencies that is not on the
// reviewed allowlist (.github/audit-allowlist.json). Each allowlisted advisory carries a reason and a review date;
// an expired entry fails the build, so accepted risks are re-checked instead of forgotten. Entries that no longer
// appear in the audit are reported so the list stays short.
//
//   node scripts/check-audit.mjs            # runs `pnpm audit --prod --json` itself
//   node scripts/check-audit.mjs audit.json # or reads a saved audit (offline / tests)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const allow = JSON.parse(readFileSync(join(root, '.github', 'audit-allowlist.json'), 'utf8')).advisories;

let raw;
if (process.argv[2]) raw = readFileSync(process.argv[2], 'utf8');
else {
  try {
    raw = execFileSync('pnpm', ['audit', '--prod', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' });
  } catch (e) {
    // pnpm audit exits 1 when it finds anything; the JSON is still on stdout.
    raw = e.stdout;
    if (!raw) { console.error(`pnpm audit failed: ${e.message}`); process.exit(2); }
  }
}

const audit = JSON.parse(raw);
const today = new Date().toISOString().slice(0, 10);
const found = Object.values(audit.advisories ?? {}).filter((a) => a.severity === 'high' || a.severity === 'critical');
const byId = new Map(allow.map((a) => [a.id, a]));
const failures = [];
const accepted = [];
for (const a of found) {
  const id = a.github_advisory_id ?? String(a.id);
  const path = a.findings?.[0]?.paths?.[0] ?? a.module_name;
  const entry = byId.get(id);
  if (!entry) failures.push(`NEW ${a.severity.toUpperCase()} ${id} ${a.module_name} ${a.vulnerable_versions} (fix: ${a.patched_versions}) via ${path}\n      ${a.title}`);
  else if (entry.reviewBy < today) failures.push(`EXPIRED ${id} ${a.module_name}: allowlisted until ${entry.reviewBy}; fix it or review and extend the entry`);
  else accepted.push(`${id} ${a.module_name} (until ${entry.reviewBy}): ${entry.reason}`);
}
const foundIds = new Set(found.map((a) => a.github_advisory_id ?? String(a.id)));
const stale = allow.filter((a) => !foundIds.has(a.id));

console.log(`Production audit: ${found.length} high/critical advisories; ${accepted.length} accepted, ${failures.length} failing.`);
for (const a of accepted) console.log(`  accepted  ${a}`);
for (const s of stale) console.log(`  resolved  ${s.id} ${s.module}: no longer reported, remove it from .github/audit-allowlist.json`);
if (failures.length) {
  console.error('\nFailing advisories:');
  for (const f of failures) console.error(`  ${f}`);
  console.error('\nFix the dependency (upgrade or a pnpm override), or add a reviewed entry with a reason and a review date to .github/audit-allowlist.json.');
  process.exit(1);
}
