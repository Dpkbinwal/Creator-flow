// docs/29 §4.3 tenant lint: finds Prisma calls on tenant models (models with a workspaceId column) in controllers
// whose arguments never mention workspaceId and do not go through prisma.tenant(...). Used by check-boundaries as a
// ratchet: the count may only go down (scripts/tenant-baseline.json). Controllers are where request input meets SQL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schema = fs.readFileSync(path.join(root, 'apps/backend/prisma/schema.prisma'), 'utf8');
const tenantModels = new Set();
for (const m of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
  if (/^\s+workspaceId\s/m.test(m[2])) tenantModels.add(m[1][0].toLowerCase() + m[1].slice(1));
}
const OPS = 'findFirst|findFirstOrThrow|findMany|findUnique|findUniqueOrThrow|count|aggregate|groupBy|update|updateMany|delete|deleteMany|upsert';

/** The argument text of a call starting at `open` (index of '('), by bracket matching. */
function argsAt(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') { depth--; if (depth === 0) return src.slice(open, i + 1); }
  }
  return src.slice(open);
}

export function scanTenant() {
  const found = [];
  const dir = path.join(root, 'apps/backend/src/modules');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.controller.ts')) {
        const src = fs.readFileSync(p, 'utf8');
        for (const m of src.matchAll(new RegExp(`(?:this\\.prisma|\\btx)\\.(\\w+)\\.(${OPS})\\(`, 'g'))) {
          if (!tenantModels.has(m[1])) continue;
          const args = argsAt(src, m.index + m[0].length - 1);
          if (/workspaceId/.test(args)) continue;
          found.push(`${path.relative(root, p).replace(/\\/g, '/')}:${src.slice(0, m.index).split('\n').length} ${m[1]}.${m[2]}`);
        }
      }
    }
  };
  walk(dir);
  return found;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const f = scanTenant();
  console.log(f.join('\n'));
  console.log(`${f.length} unscoped tenant-model calls in controllers`);
}
