// Benchmark frame capture methods (60 frames each) on the reference scene.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'fixtures/reference-scene-1.html'), 'utf8');
const browser = await chromium.launch({ headless: true, args: ['--disable-partial-raster', '--force-color-profile=srgb'] });
const ctx = await browser.newContext({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.setContent(html);
await page.evaluate(() => window.__cf.ready);
const cdp = await ctx.newCDPSession(page);
const seek = (t) => page.evaluate((x) => window.__cf.seek(x), t);

const methods = {
  'playwright png': () => page.screenshot({ type: 'png' }),
  'playwright jpeg q90': () => page.screenshot({ type: 'jpeg', quality: 90 }),
  'cdp png fast': async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64'),
  'cdp jpeg q90 fast': async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, optimizeForSpeed: true })).data, 'base64'),
};
for (const [name, grab] of Object.entries(methods)) {
  const t0 = performance.now(); let bytes = 0;
  for (let i = 0; i < 60; i++) { await seek(i / 30 + 3); bytes += (await grab()).length; }
  const s = (performance.now() - t0) / 1000;
  console.log(`${name.padEnd(22)} ${(60 / s).toFixed(1)} frames/s · avg ${(bytes / 60 / 1024).toFixed(0)} KB/frame`);
}
await browser.close();
