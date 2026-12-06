// Checks every palette in app/globals.css for WCAG contrast: body text (fg, fg-2) ≥ 4.5:1 and secondary text (fg-3)
// ≥ 4.5:1 on bg and surface; the accent ≥ 3:1 (UI marks) and accent text ≥ 4.5:1 on surface. Exit 1 on a failure.
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const lum = (hex) => {
  const c = hex.replace('#', '').match(/../g).map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const vars = (body) => Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
const base = vars(css.slice(css.indexOf(':root {'), css.indexOf('@media')));
const baseDark = vars(css.slice(css.indexOf(":root[data-theme='dark'] {"), css.indexOf('/* Palettes')));
const sets = [['creatorflow light', base], ['creatorflow dark', baseDark]];
for (const m of css.matchAll(/:root\[data-theme='(\w+)'\]\[data-palette='(\w+)'\] \{([^}]*)\}/g)) sets.push([`${m[2]} ${m[1]}`, vars(m[3])]);
let bad = 0;
for (const [name, v] of sets) {
  const checks = [];
  for (const bgk of ['bg', 'surface-base']) {
    for (const t of ['fg', 'fg-2', 'fg-3']) checks.push([`${t}/${bgk}`, ratio(v[t], v[bgk]), 4.5]);
    checks.push([`accent/${bgk}`, ratio(v.accent, v[bgk]), bgk === 'surface-base' ? 4.5 : 3]);
  }
  const fails = checks.filter(([, r, min]) => r < min);
  bad += fails.length;
  console.log(`${fails.length ? '✗' : '✓'} ${name.padEnd(18)} ${fails.map(([k, r, min]) => `${k} ${r.toFixed(2)}<${min}`).join(', ')}`);
}
process.exit(bad ? 1 : 0);
