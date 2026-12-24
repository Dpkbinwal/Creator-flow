// docs/37 phase D in a real browser: a new story's cost card and YouTube checks, a character reference picture drawn
// from the bible, a line rewritten with AI (left unsaved), the chapter music picker, and the free chapter preview.
// Screenshots go to e2e/screenshots/story-phase-d. Run against a running web + backend:
//   node e2e/story-phase-d.mjs   (BASE defaults to WEB_URL from the root .env)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.BASE ?? process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.env.SHOTS ?? path.resolve(here, 'screenshots/story-phase-d');
fs.mkdirSync(OUT, { recursive: true });
const errors = [];
const results = {};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
let signedIn = false;
page.on('console', (m) => { if (signedIn && m.type() === 'error' && !/favicon|WebSocket|socket\.io/i.test(m.text())) errors.push(`console: ${m.text()}`); });
const shot = (name, full = true) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });

await page.goto(`${BASE}/login`);
await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
await page.getByRole('button', { name: /sign in|log in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
signedIn = true;

// A new 4-minute story through the API (the page's session and CSRF token).
const id = await page.evaluate(async () => {
  const me = await (await fetch('/api/v1/me')).json();
  const csrf = me.csrfToken;
  const h = { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };
  let list = await (await fetch('/api/v1/clients?limit=100')).json();
  if (!list.items?.length) { await fetch('/api/v1/clients', { method: 'POST', headers: h, body: JSON.stringify({ name: 'Kahaani Studio', defaultPlatforms: ['youtube'] }) }); list = await (await fetch('/api/v1/clients?limit=100')).json(); }
  const r = await fetch('/api/v1/stories', { method: 'POST', headers: h, body: JSON.stringify({ clientId: list.items[0].id, idea: 'A lighthouse keeper\'s daughter finds a map that only appears in moonlight', genre: 'mystery', style: 'storybook', language: 'en', minutes: 4 }) });
  return (await r.json()).id;
});
await page.goto(`${BASE}/stories/${id}`);
await page.getByText('Story bible').waitFor();
await page.getByRole('region', { name: 'Cost to produce' }).getByText(/\$\d/).first().waitFor({ timeout: 30_000 });
results.cost = await page.getByRole('region', { name: 'Cost to produce' }).locator('p.font-mono').first().textContent();
results.checks = await page.getByRole('region', { name: 'YouTube checks' }).locator('li').count();
await shot('1-story');

// Draw the first character's reference picture.
await page.getByRole('button', { name: 'Draw picture' }).first().click();
await page.locator('img[alt$="reference picture"]').first().waitFor({ timeout: 120_000 });
results.refs = await page.locator('img[alt$="reference picture"]').count();

// Rewrite chapter 1, line 1 (left unsaved: the unsaved bar appears).
const line1 = page.getByLabel('Line 1').first();
const before = await line1.inputValue();
await page.getByRole('button', { name: 'Rewrite line' }).first().click();
await page.getByLabel('How to rewrite the line').fill('more suspense');
await page.getByRole('button', { name: 'Rewrite', exact: true }).click();
await page.waitForFunction((b) => document.querySelector('textarea[aria-label="Line 1"]')?.value !== b, before, { timeout: 90_000 });
results.rewritten = (await line1.inputValue()) !== before;
results.unsavedBar = await page.getByRole('region', { name: 'Unsaved changes' }).isVisible();

// Music: the automatic choice names the beat's bed; pick another.
const music = page.getByLabel('Chapter 1 music');
results.autoMusic = await music.locator('option').first().textContent();
await music.selectOption('cinematic');
await shot('2-edited');

// Preview chapter 1 (free, browser voice off in headless: lines advance on a timer).
await page.getByRole('button', { name: 'Preview' }).first().click();
const dialog = page.getByRole('dialog');
await dialog.waitFor();
await dialog.getByRole('button', { name: 'Turn voice off' }).click();
await dialog.getByRole('button', { name: 'Play' }).click();
await page.waitForTimeout(2500);
results.previewLine = await dialog.locator('span.font-mono').last().textContent();
await shot('3-preview', false);
await page.keyboard.press('Escape');

await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(500);
results.mobileScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
await shot('4-mobile');
await browser.close();
console.log(JSON.stringify({ errors, results, story: id, shots: OUT }, null, 1));
if (errors.length) process.exitCode = 1;
