/**
 * docs/29 §9 browser check of the client playbook card, driven like a user:
 * admin signs in → opens a client → the "What works for …" card loads from the real backend (usually "Not enough data
 * yet" with its progress bar) → then, with the playbook answer replaced by a ready one (route mock, so the dev data is
 * not touched), the suggestion callout, diverging insight bars with σ values and sample sizes, goal picker and notes
 * render → typing notes enables Save, saving sends PATCH {notes} → Pin toggles → dark theme → no horizontal scroll at
 * 390 px. Screenshots: e2e/screenshots/playbook-*.png.
 * Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/playbook.mjs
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

async function setThemeTo(page, want) {
  const btn = page.getByRole('button', { name: /^Theme:/ });
  for (let i = 0; i < 3; i++) {
    const label = (await btn.getAttribute('aria-label')) ?? '';
    if (label.startsWith(`Theme: ${want}`)) return;
    await btn.click();
    await page.waitForFunction((b) => document.querySelector('[aria-label^="Theme:"]')?.getAttribute('aria-label') !== b, label);
  }
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await context.newPage();
page.on('dialog', (d) => d.accept());
let clientId = '';
let patched = null;

const ready = (id, over = {}) => ({
  clientId: id, goal: 'reach', status: 'ready', version: 4, sampleSize: 23, pending: 2,
  insights: [
    { feature: 'hookType', value: 'question', label: 'Question hooks', platform: 'all', effect: 0.62, n: 9, text: 'Question hooks: +0.6σ (n=9)' },
    { feature: 'postHour', value: 'evening (19–24)', label: 'Posting in the evening (19–24)', platform: 'instagram', effect: 0.41, n: 7, text: 'Posting in the evening (19–24): +0.4σ on Instagram (n=7)' },
    { feature: 'length', value: '20–40 s', label: 'Videos 20–40 s', platform: 'all', effect: 0.28, n: 12, text: 'Videos 20–40 s: +0.3σ (n=12)' },
    { feature: 'hookType', value: 'bold_claim', label: 'Bold-claim hooks', platform: 'all', effect: -0.47, n: 8, text: 'Bold-claim hooks: −0.5σ (n=8)' },
    { feature: 'hashtags', value: '8+', label: '8+ hashtags', platform: 'all', effect: -1.9, n: 4, text: '8+ hashtags: −1.9σ (n=4)' },
  ],
  suggestion: { hookType: 'story', experiment: true, reason: 'Testing story hooks (only 2 posts so far) so the playbook keeps learning.' },
  notes: null, pinned: false, generatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), editedAt: null, ...over,
});

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  });

  await step('open a client', async () => {
    await page.goto(`${BASE}/clients`);
    const link = page.locator('a[href^="/clients/"]').first();
    await link.waitFor({ timeout: 20_000 });
    clientId = (await link.getAttribute('href')).split('/')[2];
    await page.goto(`${BASE}/clients/${clientId}`);
  });

  await step('the playbook card loads from the backend', async () => {
    const card = page.getByTestId('playbook');
    await card.getByRole('heading', { name: /What works for/ }).waitFor({ timeout: 20_000 });
    await card.getByText(/Not enough data yet|Next video|No clear differences/).first().waitFor({ timeout: 20_000 });
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(shots, 'playbook-real.png') });
  });

  await step('a ready playbook shows the suggestion, the bars and the sample sizes', async () => {
    await page.route(`**/api/v1/clients/${clientId}/playbook`, async (route) => {
      if (route.request().method() === 'PATCH') {
        patched = route.request().postDataJSON();
        return route.fulfill({ json: ready(clientId, { notes: patched.notes ?? null, pinned: patched.pinned ?? false, editedAt: new Date().toISOString() }) });
      }
      return route.fulfill({ json: ready(clientId) });
    });
    await page.reload();
    const card = page.getByTestId('playbook');
    await card.getByText('Next video: open with story hook').waitFor({ timeout: 20_000 });
    await card.getByText('experiment').waitFor();
    await card.getByText('+0.6σ').waitFor();
    await card.getByText('−1.9σ').waitFor();
    await card.getByText('Instagram · 7 posts').waitFor();
    await card.getByText('23 posts').waitFor();
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(shots, 'playbook-ready-light.png') });
  });

  await step('notes save with PATCH and pin toggles', async () => {
    const card = page.getByTestId('playbook');
    const save = card.getByRole('button', { name: 'Save notes' });
    if (!(await save.isDisabled())) throw new Error('Save should be disabled before typing');
    await card.getByPlaceholder(/Show the product/).fill('Lead with the product shot.');
    await save.click();
    await page.waitForFunction(() => true);
    await card.getByText(/notes edited/).waitFor({ timeout: 10_000 });
    if (patched?.notes !== 'Lead with the product shot.') throw new Error(`PATCH body was ${JSON.stringify(patched)}`);
    await card.getByRole('button', { name: 'Pin' }).click();
    await card.getByText('Pinned').waitFor({ timeout: 10_000 });
    if (patched?.pinned !== true) throw new Error('pin was not sent');
  });

  await step('dark theme', async () => {
    await setThemeTo(page, 'Dark');
    const card = page.getByTestId('playbook');
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(shots, 'playbook-ready-dark.png') });
    await setThemeTo(page, 'System');
  });

  await step('no horizontal scroll at 390 px', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByTestId('playbook').getByText('+0.6σ').waitFor({ timeout: 20_000 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`page scrolls sideways by ${over}px`);
    await page.getByTestId('playbook').screenshot({ path: path.join(shots, 'playbook-mobile.png') });
  });
} catch {
  // reported below
} finally {
  await browser.close();
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('❌'))) process.exit(1);
}
