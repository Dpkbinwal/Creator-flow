// Diagnose non-identical frames: same t rendered after different seek histories.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'fixtures/reference-scene-1.html'), 'utf8');
const ARGS = (process.env.ARGS ?? '').split(' ').filter(Boolean);

const browser = await chromium.launch({ headless: true, args: ARGS });
const ctx = await browser.newContext({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.setContent(html);
await page.evaluate(() => window.__cf.ready);
const grab = async (t) => { await page.evaluate((x) => window.__cf.seek(x), t); return page.screenshot({ type: 'png' }); };

const ts = [0.5, 2.0, 4.7, 5.3, 8.0];
const a = []; for (const t of ts) a.push(await grab(t));
const b = []; for (const t of [...ts].reverse()) b.unshift(await grab(t));
for (let k = 0; k < ts.length; k++) {
  const p = PNG.sync.read(a[k]), q = PNG.sync.read(b[k]);
  let diff = 0, max = 0; const ys = [];
  for (let i = 0; i < p.data.length; i += 4) {
    const d = Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]));
    if (d) { diff++; max = Math.max(max, d); if (ys.length < 3) ys.push(Math.floor(i / 4 / 1080)); }
  }
  console.log(`t=${ts[k]}: ${diff} px differ, max channel diff ${max}${diff ? ', first rows ' + ys.join(',') : ''}`);
}
await browser.close();
