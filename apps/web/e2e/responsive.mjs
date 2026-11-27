/**
 * G6 (docs/22): NFR-UX-03 (usable from 360 px to 1920 px) and NFR-UX-04 (latest Chrome, Edge, Safari, Firefox).
 * Signs in as the seeded admin and opens every main screen at 360, 768, 1280 and 1920 px in one browser engine:
 * no sideways scrolling, a visible page heading, and no page errors. Screenshots at phone width go to e2e/screenshots.
 *   BROWSER=chromium|firefox|webkit WEB_URL=http://localhost:3005 node e2e/responsive.mjs
 * Edge is Chromium; Safari is WebKit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import * as pw from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const ENGINE = process.env.BROWSER ?? 'chromium';
if (!['chromium', 'firefox', 'webkit'].includes(ENGINE)) throw new Error(`BROWSER must be chromium, firefox or webkit (got ${ENGINE})`);
const WIDTHS = [360, 768, 1280, 1920];
const shots = path.join(here, 'screenshots');
fs.mkdirSync(shots, { recursive: true });

/** Screens to check; `:project` is replaced with the first project's id. */
const PUBLIC = ['/welcome', '/login', '/privacy'];
const SIGNED_IN = ['/', '/projects', '/projects/:project', '/projects/:project/storyboard', '/projects/:project/voice', '/runs', '/clients',
  '/ai', '/social', '/calendar', '/approvals', '/analytics', '/media', '/billing', '/ops', '/team', '/settings'];

const results = [];
const browser = await pw[ENGINE].launch();
const errors = [];
let failures = 0;

async function check(page, url, width) {
  const pageErrors = [];
  // WebKit reports a same-origin request cut short by the test's next navigation/resize as "… due to access control
  // checks" (Chromium cancels it silently). Those are artefacts of driving the browser this fast, not app errors;
  // any other error, or that message for another origin, still fails.
  const host = new URL(BASE).host;
  const aborted = (m) => ENGINE === 'webkit' && m.includes('due to access control checks') && m.includes(`/${host}/`);
  const onErr = (e) => { const m = e.message.split('\n')[0]; if (!aborted(m)) pageErrors.push(m); };
  page.on('pageerror', onErr);
  try {
    await page.setViewportSize({ width, height: width <= 400 ? 800 : 900 });
    await page.goto(`${BASE}${url}`, { waitUntil: 'load' });
    // A page is ready when its main heading is on screen (every screen has one h1) and its requests have settled
    // (WebKit otherwise reports link prefetches cut short by the next navigation as page errors).
    await page.locator('h1').first().waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {}); // live updates may keep a socket open
    await page.waitForTimeout(400); // let late layout (charts, lists) settle
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const problems = [];
    if (overflow > 1) problems.push(`scrolls sideways by ${overflow}px`);
    if (pageErrors.length) problems.push(`page error: ${pageErrors[0]}`);
    if (problems.length) { failures++; results.push(`❌ ${width}px ${url}: ${problems.join('; ')}`); }
    else results.push(`✅ ${width}px ${url}`);
    if (width === 360) await page.screenshot({ path: path.join(shots, `responsive-${ENGINE}-${url.replace(/[/:]+/g, '_') || 'root'}.png`), fullPage: false });
  } catch (e) {
    failures++;
    results.push(`❌ ${width}px ${url}: ${e.message.split('\n')[0]}`);
  } finally {
    page.off('pageerror', onErr);
  }
}

try {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  for (const url of PUBLIC) for (const w of WIDTHS) await check(page, url, w);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/login`);
  // Type only once the form is hydrated: before that a click submits nothing (WebKit hydrates later than Chromium).
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
  await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor({ timeout: 30_000 });
  const projects = await page.evaluate(async () => (await (await fetch('/api/v1/projects?limit=1')).json()).items);
  const projectId = projects?.[0]?.id;
  for (const raw of SIGNED_IN) {
    if (raw.includes(':project') && !projectId) { results.push(`⚠️ skipped ${raw}: no project`); continue; }
    const url = raw.replace(':project', projectId);
    for (const w of WIDTHS) await check(page, url, w);
  }
} catch (e) {
  failures++;
  errors.push(e.message.split('\n')[0]);
} finally {
  await browser.close();
  console.log(results.join('\n'));
  for (const e of errors) console.log(`❌ ${e}`);
  const total = results.filter((r) => !r.startsWith('⚠️')).length;
  console.log(`\n${ENGINE}: ${total - failures}/${total} passed`);
  process.exitCode = failures ? 1 : 0;
}
