// Are parallel-render mismatches stale frames (captured before the new state painted)?
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENES } from './scenes.mjs';
import { launch, renderMp4, captureAll } from './render.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
const html = fs.readFileSync(path.join(ROOT, 'fixtures/reference-scene-1.html'), 'utf8').replace('const D = 10;', 'const D = 20;');
const scene = { ...SCENES[0], duration: 20 };
const browser = await launch();

const ref = await captureAll(browser, html, scene); // single page, sequential, no load
const par = await renderMp4(browser, html, scene, path.join(OUT, 'diag-par.mp4'), { concurrency: 4 });
let mism = 0, stalePrev = 0, staleNext = 0, other = 0;
for (let i = 0; i < ref.length; i++) {
  if (par.hashes[i] === ref[i]) continue;
  mism++;
  if (par.hashes[i] === ref[i - 1]) stalePrev++;
  else if (par.hashes[i] === ref[i + 1]) staleNext++;
  else other++;
}
console.log(`MODE=${process.env.SETTLE ?? 'none'}: ${mism}/${ref.length} frames differ · equal to previous frame (stale): ${stalePrev} · equal to next: ${staleNext} · other: ${other}`);
await browser.close();
