/**
 * Checks the render harness without calling Claude: validates the hand-written
 * reference scene, renders it, measures speed and determinism, and checks that
 * bad pages are rejected (TC-MOT-03 network, TC-MOT-04 missing __cf).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENES } from './scenes.mjs';
import { launch, validate, renderMp4, determinismCheck, probe } from './render.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
fs.mkdirSync(OUT, { recursive: true });
const scene = SCENES[0];
const html = fs.readFileSync(path.join(ROOT, 'fixtures/reference-scene-1.html'), 'utf8');
const browser = await launch();

const v = await validate(browser, html, scene);
console.log(`reference contract: ${v.ok ? 'PASS' : 'FAIL ' + v.errors.join(' | ')}`);

// Render a full 60 s worth of frames (the reference scene looped to 60 s) to measure the real criterion.
const scene60 = { ...scene, duration: 60 };
const html60 = html.replace('const D = 10;', 'const D = 60;');
const LEVELS = (process.env.CONC ?? '1,2,3,4').split(',').map(Number);
for (const concurrency of LEVELS) {
  const rend = await renderMp4(browser, html60, scene60, path.join(OUT, `reference-60s-c${concurrency}.mp4`), { concurrency });
  console.log(`render 60 s, concurrency ${concurrency}: ${rend.frames} frames / ${rend.segments} segments in ${rend.seconds.toFixed(1)} s = ${(rend.frames / rend.seconds).toFixed(1)} frames/s ${rend.seconds <= 180 ? '✅' : '❌'} ≤ 180 s`);
  const det = await determinismCheck(browser, html60, rend.hashes);
  console.log(`  determinism (vs single-page reverse re-seek, every 10th frame): ${det.checked - det.mismatches.length}/${det.checked} identical${det.mismatches.length ? ' — mismatched frames ' + det.mismatches.slice(0, 10).join(',') : ''}`);
}
const rend = await renderMp4(browser, html, scene, path.join(OUT, 'reference-scene-1.mp4'));
const p = await probe(path.join(OUT, 'reference-scene-1.mp4'));
console.log(`mp4: ${p.width}x${p.height} ${p.fps} fps ${p.duration} s ${p.codec}`);

// Negative tests: the harness must reject these.
// A script-initiated request (no layout side effects), so the network check itself must catch it.
const netHtml = html.replace('</body>', '<script>fetch("https://example.com/beacon").catch(() => {});</script></body>');
const missing = html.replace('window.__cf =', 'window.__nope =');
const invented = html.replace('Researchers found', 'Scientists proved');
for (const [name, h] of [['network request (TC-MOT-03)', netHtml], ['missing __cf (TC-MOT-04)', missing], ['invented words', invented]]) {
  const r = await validate(browser, h, scene);
  console.log(`reject ${name}: ${r.ok ? '❌ NOT rejected' : '✅ rejected — ' + r.errors.join(' | ')}`);
}
await browser.close();
