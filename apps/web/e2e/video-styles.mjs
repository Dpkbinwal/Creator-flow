/**
 * docs/34 Phase 4 browser check, driven like a user:
 * admin signs in → a project made with a named style (claymation, Pro) → its Style page shows the "Named video style"
 * card with the preview, the tier switch (tiers outside the plan locked), the AI-motion slider and a credit estimate →
 * the gallery dialog lists 12 styles + "No named style" with per-tier costs → picking Anime + Pro and saving stores
 * the project default → the video page shows "Video style" following the project; picking Toy bricks there and moving
 * the slider changes the estimate, and saving stores the video's own style → Billing shows the Credits panel (wallet,
 * 3 packs, history) → a 402 CREDITS_NEEDED opens the top-up dialog (needed / available / short by) → 390 px phone width
 * in dark theme without horizontal scroll.
 * Screenshots: e2e/screenshots/styles-*.png. Needs backend + web and the seeded admin in the root .env.
 *   node e2e/video-styles.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const shots = path.join(here, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
let exit = 0;
const api = async (method, url, data) => {
  const csrf = (await (await page.request.get(`${BASE}/api/v1/me`)).json()).csrfToken;
  const r = await page.request.fetch(`${BASE}/api/v1${url}`, { method, data, headers: { 'X-CSRF-Token': csrf } });
  if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};
let projectId;
let videoId;

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL ?? 'admin@creatorflow.local');
    await page.getByLabel('Password', { exact: true }).fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL(`${BASE}/`);
  });

  await step('a project with a named style (claymation, Pro)', async () => {
    const c = await api('POST', '/clients', { name: `Styles e2e ${Date.now() % 100000}`, defaultPlatforms: ['instagram'] });
    const p = await api('POST', '/projects', { clientId: c.id, title: 'Styles e2e', targetSeconds: 30, defaultStyle: 'claymation', defaultQualityTier: 'pro' });
    projectId = p.id;
    const v = await (await page.request.get(`${BASE}/api/v1/projects/${p.id}/videos`)).json();
    videoId = (v.items ?? v)[0].id;
  });

  await step('Style page: named style card with tier switch, AI-motion slider and estimate', async () => {
    await page.goto(`${BASE}/projects/${projectId}/style`);
    await page.getByText('Named video style').waitFor();
    await page.getByText('Claymation', { exact: true }).waitFor();
    await page.getByRole('radiogroup', { name: 'Quality tier' }).waitFor();
    await page.locator('#hero-s').waitFor();
    await page.getByText(/This video uses about/).waitFor();
    const wallet = await (await page.request.get(`${BASE}/api/v1/credits/wallet`)).json();
    for (const t of ['Standard', 'Pro', 'Ultra']) {
      const locked = await page.getByRole('radio', { name: new RegExp(`^${t}`) }).isDisabled();
      expect(locked === !wallet.tiers.includes(t.toLowerCase()), `${t} lock matches the plan`);
    }
    await page.screenshot({ path: path.join(shots, 'styles-project.png') });
  });

  await step('gallery: 12 styles + "No named style"; Anime + Pro saves as the project default', async () => {
    await page.getByRole('button', { name: 'Change style' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Choose a video style' });
    await dialog.waitFor();
    expect((await dialog.getByRole('radio').count()) === 13, '13 choices');
    await page.screenshot({ path: path.join(shots, 'styles-gallery.png') });
    await dialog.getByRole('radio', { name: /Anime/ }).click();
    await page.getByRole('radio', { name: /^Pro/ }).click();
    await page.getByRole('button', { name: 'Save style' }).click();
    await page.waitForFunction(async (id) => (await (await fetch(`/api/v1/projects/${id}`)).json()).defaultStyle === 'anime', projectId);
  });

  await step('video page: follows the project; its own style and AI seconds change the estimate and save', async () => {
    await page.goto(`${BASE}/projects/${projectId}/videos/${videoId}`);
    await page.getByText('Follows the project. Pick one to change just this video.').waitFor();
    await page.getByRole('button', { name: 'Change style' }).click();
    await page.getByRole('dialog').getByRole('radio', { name: /Toy bricks/ }).click();
    const est = page.getByTestId('style-estimate');
    await est.waitFor();
    await page.waitForTimeout(800);
    const before = await est.textContent();
    await page.locator('#hero-s').fill('20');
    await page.waitForFunction((b) => document.querySelector('[data-testid="style-estimate"]')?.textContent !== b, before);
    expect(/credits/.test((await est.textContent()) ?? ''), 'the estimate is in credits');
    await page.getByRole('button', { name: 'Save style' }).click();
    await page.getByText('Set for this video.').waitFor();
    await page.screenshot({ path: path.join(shots, 'styles-video.png') });
  });

  await step('Billing: credits panel with wallet, 3 packs and history', async () => {
    await page.goto(`${BASE}/billing`);
    const panel = page.locator('#credits');
    await panel.waitFor();
    await panel.getByText('Available now').waitFor();
    expect((await panel.getByRole('button', { name: 'Buy' }).count()) === 3, 'three packs');
    await panel.getByText('Plan credits').first().waitFor();
    await panel.screenshot({ path: path.join(shots, 'styles-credits.png') });
  });

  await step('402 CREDITS_NEEDED opens the top-up dialog', async () => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cf:credits-needed', { detail: { message: 'This video needs about 1,820 credits; 640 are available.', details: { needed: 1820, available: 640, packs: [{ id: 'pack_1k', credits: 1000, priceUsd: 10, priceInr: 899, label: '1,000 credits' }, { id: 'pack_5k', credits: 5000, priceUsd: 45, priceInr: 3999, label: '5,000 credits' }] } } })));
    const d = page.getByRole('dialog', { name: 'More credits needed' });
    await d.waitFor();
    await d.getByText('1,180').waitFor();
    await d.getByRole('button', { name: /Buy 5,000 credits/ }).waitFor();
    await page.keyboard.press('Escape');
  });

  await step('phone width, dark theme: no horizontal scroll on the style page', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${BASE}/projects/${projectId}/style`);
    await page.getByText('Named video style').waitFor();
    expect(!(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), 'no horizontal scroll');
    await page.screenshot({ path: path.join(shots, 'styles-phone-dark.png') });
  });
} catch {
  exit = 1;
}

console.log(results.join('\n'));
if (errors.length) console.log(`page errors:\n  ${[...new Set(errors)].slice(0, 5).join('\n  ')}`);
await browser.close();
process.exit(exit);
