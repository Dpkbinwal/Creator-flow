// (1) Is the real render path (parallel segments, forward within each) bit-exact vs a
//     single forward pass? (2) How big is the backward-jump difference at frame 959?
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { SCENES } from './scenes.mjs';
import { launch, renderMp4, captureAll, CHROMIUM_ARGS } from './render.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'fixtures/reference-scene-1.html'), 'utf8').replace('const D = 10;', 'const D = 60;');
const scene = { ...SCENES[0], duration: 60 };

const browser = await launch();
const fwd = await captureAll(browser, html, scene);
const par = await renderMp4(browser, html, scene, path.join(ROOT, 'out/diag-order.mp4'), { concurrency: 4 });
const diff = fwd.filter((h, i) => h !== par.hashes[i]).length;
console.log(`(1) parallel segments vs single forward pass: ${1800 - diff}/1800 frames bit-identical`);
await browser.close();

// (2) Pixel difference: frame 959 reached forward (from 958) vs backward (from 969), as PNG.
const b2 = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
const page = await (await b2.newContext({ viewport: { width: 1080, height: 1920 } })).newPage();
await page.setContent(html);
await page.evaluate(() => window.__cf.ready);
const at = async (from, to) => { await page.evaluate((t) => window.__cf.seek(t), from / 30); await page.screenshot(); await page.evaluate((t) => window.__cf.seek(t), to / 30); return PNG.sync.read(await page.screenshot({ type: 'png' })); };
const a = await at(958, 959), b = await at(969, 959);
let n = 0, max = 0, se = 0;
for (let i = 0; i < a.data.length; i += 4) for (let c = 0; c < 3; c++) {
  const d = Math.abs(a.data[i + c] - b.data[i + c]); if (d) { max = Math.max(max, d); } se += d * d; if (c === 0 && (d || Math.abs(a.data[i + 1] - b.data[i + 1]) || Math.abs(a.data[i + 2] - b.data[i + 2]))) n++;
}
const mse = se / (a.data.length / 4 * 3);
const psnr = mse === 0 ? Infinity : 10 * Math.log10(255 * 255 / mse);
console.log(`(2) frame 959 forward vs backward arrival: ${n} px differ (${(100 * n / (1080 * 1920)).toFixed(2)}%), max channel diff ${max}, PSNR ${psnr.toFixed(1)} dB`);
await b2.close();
