/**
 * Platform review readiness, browser check (docs/24): a signed-out visitor to "/" lands on the public homepage
 * /welcome (not the login page); it says how YouTube and Meta data is used and links the legal pages; /privacy has the
 * Google Limited Use statement and the YouTube 7-day rule; another app page still asks to sign in; phone width without
 * sideways scroll; dark theme. No sign-in, no data created.
 *   WEB_URL=http://localhost:3000 node e2e/public-pages.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const shots = path.join(here, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const results = [];
const errors = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); }
};
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));

await step('signed-out "/" goes to /welcome', async () => {
  await page.goto(`${BASE}/`);
  await page.waitForURL(/\/welcome$/, { timeout: 15_000 });
  await page.getByRole('heading', { level: 1 }).waitFor();
  must(/publish your clients/i.test(await page.getByRole('heading', { level: 1 }).innerText()), 'homepage headline missing');
  await page.screenshot({ path: path.join(shots, 'welcome-desktop.png'), fullPage: true });
});

await step('homepage explains YouTube and Meta use and links the legal pages', async () => {
  const text = await page.locator('main').innerText();
  must(/YouTube API Services/.test(text), 'no YouTube API Services mention');
  must(/Instagram, Facebook and Threads/.test(text), 'no Meta section');
  for (const href of ['/privacy', '/terms', '/data-deletion', '/login', '/signup']) {
    must(await page.locator(`a[href="${href}"]`).count() > 0, `no link to ${href}`);
  }
});

await step('privacy policy has the Limited Use statement and the YouTube 7-day rule', async () => {
  await page.locator('footer a[href="/privacy"]').click();
  await page.waitForURL(/\/privacy$/);
  const text = await page.locator('main').innerText();
  must(/Google API Services User Data Policy, including the Limited Use requirements/.test(text), 'no Limited Use statement');
  must(/deleted within 7 days/.test(text), 'no 7-day rule');
  must(/Cookies and your device/.test(text), 'no cookies section');
  await page.screenshot({ path: path.join(shots, 'privacy-desktop.png'), fullPage: true });
});

await step('other app pages still ask to sign in', async () => {
  await page.goto(`${BASE}/projects`);
  await page.waitForURL(/\/login$/, { timeout: 15_000 });
});

await step('390 px: no sideways scroll on /welcome and /privacy', async () => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await phone.newPage();
  for (const u of ['/welcome', '/privacy']) {
    await p.goto(`${BASE}${u}`);
    await p.getByRole('heading', { level: 1 }).waitFor();
    const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    must(over <= 0, `${u} scrolls sideways by ${over}px`);
  }
  await p.goto(`${BASE}/welcome`);
  await p.screenshot({ path: path.join(shots, 'welcome-phone.png'), fullPage: true });
  await phone.close();
});

await step('dark theme renders', async () => {
  const dark = await browser.newContext({ viewport: { width: 1440, height: 950 }, colorScheme: 'dark' });
  const p = await dark.newPage();
  await p.goto(`${BASE}/welcome`);
  await p.getByRole('heading', { level: 1 }).waitFor();
  const bg = await p.evaluate(() => getComputedStyle(document.querySelector('.bg-bg')).backgroundColor);
  await p.screenshot({ path: path.join(shots, 'welcome-dark.png') });
  must(bg !== 'rgb(255, 255, 255)', `background stays white in dark mode (${bg})`);
  await dark.close();
});

await step('no console errors', async () => {
  // A signed-out /me call answers 401 by design; anything else is a real error.
  const real = errors.filter((e) => !/401|Unauthorized/i.test(e));
  must(real.length === 0, real.join(' | '));
});

await browser.close();
console.log(results.join('\n'));
console.log(`${results.filter((r) => r.startsWith('✅')).length}/${results.length}`);
