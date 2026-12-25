// docs/37 Story Mode in a real browser: create a client, write a story from the form, edit a line, save,
// produce chapter 1, and screenshot each screen (light and mobile). Run against a running web + backend:
//   node e2e/story.mjs   (BASE defaults to WEB_URL from the root .env)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.BASE ?? process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.env.SHOTS ?? path.resolve(here, 'screenshots/story');
fs.mkdirSync(OUT, { recursive: true });
const errors = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
let signedIn = false;
page.on('console', (m) => { if (signedIn && m.type() === 'error' && !/favicon|WebSocket|socket\.io/i.test(m.text())) errors.push(`console: ${m.text()}`); });
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });

await page.goto(`${BASE}/login`);
await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
await page.getByRole('button', { name: /sign in|log in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
signedIn = true;

// A client to write for (through the API, with the page's session and CSRF token).
await page.evaluate(async () => {
  const me = await (await fetch('/api/v1/me')).json();
  const csrf = me.csrfToken;
  const list = await (await fetch('/api/v1/clients?limit=100')).json();
  if (!list.items?.length) await fetch('/api/v1/clients', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ name: 'Kahaani Studio', defaultPlatforms: ['youtube'] }) });
});

await page.goto(`${BASE}/stories`);
await page.getByText(/Story Mode/).first().waitFor();
await shot('1-stories');

await page.goto(`${BASE}/stories/new`);
await page.getByRole('button', { name: /Folk tale:/ }).click();
await page.getByRole('radio', { name: /Watercolour/ }).click();
await shot('2-new');
await page.getByRole('button', { name: 'Write the story' }).click();
await page.waitForURL(/\/stories\/[0-9a-f-]{36}$/, { timeout: 240_000 });
await page.getByText('Story bible').waitFor();
await shot('3-story');

// Phase B: hear the narrator's voice (the project voice preview makes a real clip).
await page.getByRole('button', { name: 'Hear the narrator' }).click();
await page.locator('audio[src]').first().waitFor({ state: 'attached', timeout: 120_000 });
const heard = await page.locator('audio[src]').count();

// Edit chapter 1, line 1 and save.
const line = page.getByLabel('Line 1').first();
await line.fill('On the night the lamps began to whisper, only Meera stayed awake to listen.');
await page.getByRole('button', { name: 'Save changes' }).click();
await page.getByRole('region', { name: 'Unsaved changes' }).waitFor({ state: 'detached' });
await page.getByRole('button', { name: 'Produce', exact: true }).first().click();
await page.getByText(/Producing|Waiting for approval/).first().waitFor({ timeout: 60_000 });
await shot('4-producing');

await page.setViewportSize({ width: 390, height: 844 });
await page.reload();
await page.getByText('Story bible').waitFor();
const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
await shot('5-mobile');
await browser.close();
console.log(JSON.stringify({ errors, heard, mobileScrollWidth: overflow, shots: OUT }, null, 1));
if (errors.length) process.exitCode = 1;
