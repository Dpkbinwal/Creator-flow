// Audio Mode in a real browser: the dashboard's Audio mode is live, New episode writes an episode, the workspace edits a
// line and saves, Produce runs voice → master → QC, and the master panel shows the MP3, chapters and the waveform video.
// Light and dark screenshots, plus 390 px with no sideways overflow. Screenshots go to e2e/screenshots/audio-mode.
//   node e2e/audio-mode.mjs   (BASE defaults to WEB_URL from the root .env; needs the API and worker running)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.BASE ?? process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.env.SHOTS ?? path.resolve(here, 'screenshots/audio-mode');
fs.mkdirSync(OUT, { recursive: true });
const errors = [];
const results = {};
const check = (name, ok, detail = '') => { results[name] = ok ? 'ok' : `FAIL ${detail}`; };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
let signedIn = false;
page.on('console', (m) => { if (signedIn && m.type() === 'error' && !/favicon|WebSocket|socket\.io/i.test(m.text())) errors.push(`console: ${m.text()}`); });
const shot = (name, full = false) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });
// Dark shots: the dark theme with the default dark palette (the profile's light palette may be light-only); back after.
const theme = (t) => page.evaluate((x) => {
  const d = document.documentElement;
  if (x === 'dark') { d.dataset.lightPalette = d.getAttribute('data-palette') ?? ''; d.setAttribute('data-palette', 'creatorflow'); }
  else if (d.dataset.lightPalette !== undefined) d.setAttribute('data-palette', d.dataset.lightPalette);
  d.setAttribute('data-theme', x);
}, t);

try {
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
  await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  signedIn = true;

  // Dashboard, Audio mode.
  await page.goto(`${BASE}/`);
  const sw = page.getByRole('radiogroup', { name: 'Dashboard mode' });
  await sw.getByRole('radio', { name: /^Audio/ }).click();
  await page.waitForTimeout(1200);
  check('Audio has no Soon state', (await page.getByText('Coming soon').count()) === 0);
  check('Audio CTA', await page.getByRole('link', { name: /Start new episode/ }).isVisible());
  await shot('1-dashboard-audio');

  // New episode.
  await page.goto(`${BASE}/episodes/new`);
  await page.getByLabel('Topic').fill('Why short daily walks beat weekend gym marathons for busy founders, with simple ways to start this week.');
  const client = page.getByLabel('Client');
  const opts = await client.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  if (opts.length) await client.selectOption(opts[0]);
  await page.getByLabel('Length in minutes').fill('4');
  await shot('2-new-light', true);
  await theme('dark'); await shot('2-new-dark', true); await theme('light');
  await page.getByRole('button', { name: 'Write the episode' }).click();
  await page.waitForURL(/\/episodes\/[0-9a-f-]{36}$/, { timeout: 60000 });
  const epUrl = page.url();
  check('workspace opens', true);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.waitForTimeout(800);
  await shot('3-workspace-light', true);
  await theme('dark'); await shot('3-workspace-dark', true); await theme('light');

  // Edit a line, then save.
  const line = page.getByLabel('Line 1', { exact: true });
  await line.fill('Hello and welcome. Today: why a short walk every day beats a long gym session once a week.');
  check('unsaved bar shows', await page.getByRole('button', { name: /^Save/ }).isVisible());
  await page.getByRole('button', { name: /^Save/ }).click();
  await page.waitForTimeout(1500);
  check('saved (no unsaved bar)', (await page.getByRole('button', { name: /^Save/ }).count()) === 0);

  // Produce.
  await page.getByRole('button', { name: /Produce episode/ }).click();
  await page.getByText(/Producing|Voice|Master/).first().waitFor({ timeout: 20000 });
  await shot('4-producing');
  const done = await page.getByRole('tab', { name: /MP3|Audio/ }).first().waitFor({ timeout: 240000 }).then(() => true, () => false);
  check('master panel appears', done);
  await page.waitForTimeout(800);
  check('chapters listed', (await page.getByText(/Cold open|Intro/).count()) > 0);
  await shot('5-produced-light', true);
  await theme('dark'); await shot('5-produced-dark', true); await theme('light');

  // Episodes list and mobile width.
  await page.goto(`${BASE}/episodes`);
  await page.waitForTimeout(1200);
  await shot('6-list');
  await page.setViewportSize({ width: 390, height: 900 });
  for (const u of [`${BASE}/episodes`, `${BASE}/episodes/new`, epUrl]) {
    await page.goto(u);
    await page.waitForTimeout(1200);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`no overflow at 390: ${new URL(u).pathname}`, over <= 1, `${over}px`);
  }
  await shot('7-workspace-390', true);
} catch (e) {
  errors.push(`script: ${e.message}`);
  await shot('error').catch(() => {});
}
await browser.close();
console.log(JSON.stringify({ results, errors }, null, 2));
process.exit(errors.length || Object.values(results).some((r) => r !== 'ok') ? 1 : 0);
