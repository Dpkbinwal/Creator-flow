/**
 * Spike S2: can Claude write Motion HTML that renders the same every time?
 * Pass (docs/05): 5/5 scenes pass the contract; identical frames on re-render; 60 s renders in ≤ 3 min.
 *
 *   node src/run.mjs            generate (or reuse cached) HTML, validate, render, report
 *   REGEN=1 node src/run.mjs    force new HTML from the writer (costs API tokens)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
dotenv.config({ path: path.resolve(ROOT, '../../.env') });

const { SCENES, BRAND } = await import('./scenes.mjs');
const { writeScene, repairScene, costUSD, MODEL } = await import('./writer.mjs');
const { launch, validate, renderMp4, determinismCheck, probe } = await import('./render.mjs');

const OUT = path.join(ROOT, 'out');
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(...a);

const browser = await launch();
const results = [];
let totalCost = { inTok: 0, outTok: 0, usd: 0 };

const ONLY = process.env.ONLY; // e.g. ONLY=scene-1 for a smoke test
for (const scene of SCENES.filter((s) => !ONLY || s.id === ONLY)) {
  log(`\n▶ ${scene.id} (${scene.duration} s)`);
  const htmlFile = path.join(OUT, `${scene.id}.html`);
  const r = { id: scene.id, duration: scene.duration, attempts: 0, contract: 'FAIL', errors: [], repairErrors: [] };

  let html;
  if (!process.env.REGEN && fs.existsSync(htmlFile)) {
    html = fs.readFileSync(htmlFile, 'utf8');
    r.attempts = 'cached';
    log('  using cached HTML');
    const v = await validate(browser, html, scene);
    r.contract = v.ok ? 'PASS' : 'FAIL';
    r.errors = v.errors;
  } else {
    let t = performance.now();
    let w = await writeScene(scene, BRAND);
    r.attempts = 1;
    r.genSeconds = (performance.now() - t) / 1000;
    log(`  written in ${r.genSeconds.toFixed(0)} s — ${w.notes}`);
    let v = await validate(browser, w.html, scene);
    if (!v.ok) {
      r.repairErrors = v.errors;
      log(`  contract FAILED: ${v.errors.join(' | ')}\n  → one repair attempt`);
      try {
        w = await repairScene(w, v.errors, v.frames);
        r.attempts = 2;
        v = await validate(browser, w.html, scene);
      } catch (e) {
        v = { ok: false, errors: [`repair call failed: ${e.message}`] };
      }
    }
    html = w.html;
    fs.writeFileSync(htmlFile, html);
    r.contract = v.ok ? 'PASS' : 'FAIL';
    r.errors = v.errors;
    const c = costUSD(w.usage);
    r.cost = c;
    totalCost = { inTok: totalCost.inTok + c.inTok, outTok: totalCost.outTok + c.outTok, usd: totalCost.usd + c.usd };
  }
  log(`  contract: ${r.contract}${r.errors.length ? ' — ' + r.errors.join(' | ') : ''}`);

  if (r.contract === 'PASS') {
    const mp4 = path.join(OUT, `${scene.id}.mp4`);
    const rend = await renderMp4(browser, html, scene, mp4);
    r.frames = rend.frames;
    r.renderSeconds = rend.seconds;
    r.fpsRender = rend.frames / rend.seconds;
    // Determinism = a full re-render with a different parallel layout, every frame compared.
    const rend2 = await renderMp4(browser, html, scene, path.join(OUT, `${scene.id}.rerender.mp4`), { concurrency: 2 });
    fs.rmSync(path.join(OUT, `${scene.id}.rerender.mp4`), { force: true });
    r.detChecked = rend.frames;
    r.detMismatch = rend.hashes.filter((h, i) => h !== rend2.hashes[i]).length;
    // Informational stress test: random backward jumps (preview scrubbing), not used for pass/fail.
    const rev = await determinismCheck(browser, html, rend.hashes);
    r.reverse = `${rev.checked - rev.mismatches.length}/${rev.checked}`;
    r.probe = await probe(mp4);
    log(`  rendered ${rend.frames} frames in ${rend.seconds.toFixed(1)} s (${r.fpsRender.toFixed(1)} frames/s) · re-render ${r.detChecked - r.detMismatch}/${r.detChecked} identical · reverse-jump ${r.reverse} · ${r.probe.width}x${r.probe.height} ${r.probe.fps} fps ${r.probe.duration} s`);
  }
  results.push(r);
}
await browser.close();

// ---------- report ----------
const passed = results.filter((r) => r.contract === 'PASS');
const rendered = results.filter((r) => r.frames);
const totalFrames = rendered.reduce((a, r) => a + r.frames, 0);
const totalRender = rendered.reduce((a, r) => a + r.renderSeconds, 0);
const per60 = totalFrames ? (totalRender / totalFrames) * 1800 : NaN;
const detOk = rendered.every((r) => r.detMismatch === 0);
const firstTry = results.filter((r) => r.attempts === 1 && r.contract === 'PASS').length;
const mp4Ok = rendered.every((r) => r.probe.width === 1080 && r.probe.height === 1920 && Math.round(r.probe.fps) === 30);
const pass = passed.length === SCENES.length && detOk && per60 <= 180 && mp4Ok;

const md = [
  '# Spike S2 report: Motion HTML → MP4',
  '',
  `Run: ${new Date().toISOString()} · writer \`${MODEL}\` (effort medium, structured JSON) · Chromium headless + FFmpeg (libx264) · CPU: Intel i5-1135G7`,
  '',
  '| Scene | Length (s) | Writer attempts | Contract | Frames | Render (s) | Render speed (frames/s) | Re-render identical | Reverse-jump (info) | MP4 | Notes |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.duration} | ${r.attempts} | ${r.contract === 'PASS' ? '✅' : '❌'} | ${r.frames ?? '—'} | ${r.renderSeconds?.toFixed(1) ?? '—'} | ${r.fpsRender?.toFixed(1) ?? '—'} | ${r.frames ? `${r.detChecked - r.detMismatch}/${r.detChecked}` : '—'} | ${r.reverse ?? '—'} | ${r.probe ? `${r.probe.width}×${r.probe.height}, ${r.probe.fps} fps, ${r.probe.duration} s` : '—'} | ${[r.repairErrors.length ? 'first try failed: ' + r.repairErrors.join('; ') : '', r.errors.join('; ')].filter(Boolean).join(' · ').replace(/\|/g, '/') || '—'} |`),
  '',
  '## Criteria',
  '',
  '| Criterion (docs/05 S2) | Result |',
  '|---|---|',
  `| 5/5 scenes pass the contract | ${passed.length}/${SCENES.length} ${passed.length === SCENES.length ? '✅' : '❌'} (first try: ${firstTry}/${SCENES.length}) |`,
  `| Identical frames on re-render | ${detOk ? '✅' : '❌'} (full second render with a different parallel layout; SHA-256 of every frame) |`,
  `| 60 s renders in ≤ 3 min | ${Number.isFinite(per60) ? per60.toFixed(0) + ' s per 60 s' : '—'} ${per60 <= 180 ? '✅' : '❌'} (3 parallel pages, 150-frame segments, JPEG capture) |`,
  `| MP4 is 1080×1920 at 30 fps | ${mp4Ok ? '✅' : '❌'} |`,
  '',
  `Writer cost this run: ${totalCost.inTok} input + ${totalCost.outTok} output tokens ≈ **$${totalCost.usd.toFixed(3)}**${results.some((r) => r.attempts === 'cached') ? ' (some scenes reused cached HTML)' : ''}.`,
  '',
  `**S2 result: ${pass ? 'PASS' : 'FAIL'}**`,
  '',
  'Outputs: `out/scene-N.html` (open in a browser) and `out/scene-N.mp4`.',
  '',
].join('\n');
fs.writeFileSync(path.join(ROOT, 'REPORT.md'), md);
log('\n' + md);
