// Module boundary rule (docs/06 §4, ADR-001): code in one backend module may import another
// module only through modules/<other>/public/**. Exits 1 and lists violations otherwise.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modulesDir = path.join(root, 'apps/backend/src/modules');
const violations = [];

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.tsx?$/.test(e.name)) check(p);
  }
}

function check(file) {
  const own = path.relative(modulesDir, file).split(path.sep)[0];
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), spec);
    const rel = path.relative(modulesDir, target);
    if (rel.startsWith('..')) continue; // outside modules (platform, shared) is fine
    const [mod, layer] = rel.split(path.sep);
    if (mod !== own && layer !== 'public') {
      violations.push(`${path.relative(root, file)} imports ${spec} (module "${mod}" must be used via its public/ surface)`);
    }
  }
}

walk(modulesDir);
if (violations.length) {
  console.error(`Module boundary violations (${violations.length}):\n  ` + violations.join('\n  '));
  process.exit(1);
}
console.log('Module boundaries OK');
