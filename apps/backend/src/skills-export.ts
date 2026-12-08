// docs/29 §5.4: writes every skill as an open Agent Skills folder (apps/backend/skills/<name>/SKILL.md) and records the
// golden output digests of its evals (skills/<name>/evals/golden.json). Run after an intended prompt change:
//   pnpm --filter backend skills:export
// CI (test/stage4-skills.spec.ts) fails when a SKILL.md is out of date or a simulated output changes without this.
import { mkdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { runEvals, SKILLS, skillMarkdown } from './modules/content/internal/skills';

const root = resolve(__dirname, '..', 'skills');
let failed = 0;
for (const s of SKILLS) {
  const dir = join(root, s.name);
  mkdirSync(join(dir, 'evals'), { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), skillMarkdown(s));
  const results = runEvals(s);
  for (const r of results.filter((x) => !x.ok)) { failed++; console.error(`✗ ${s.name} / ${r.eval}: ${r.problems.join('; ')}`); }
  const golden = Object.fromEntries(results.map((r) => [r.eval, r.digest]));
  writeFileSync(join(dir, 'evals', 'golden.json'), `${JSON.stringify({ version: s.version, digests: golden }, null, 2)}\n`);
  console.log(`✓ ${s.name} (${s.version}): ${results.length} eval${results.length === 1 ? '' : 's'}`);
}
if (failed) process.exit(1);
