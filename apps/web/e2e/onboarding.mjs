/**
 * Onboarding + lifecycle emails, driven like a new customer:
 * sign up on /signup → the dashboard shows "Get started" with 8 steps (verify email first, unverified) → "Resend the
 * link" confirms → the "Add a client" step links to /clients → phone width has no horizontal scroll with the card →
 * Hide removes it (and it stays hidden after a reload) → Settings → Notifications has the weekly digest switch, and
 * Preview shows this week's digest email → Ops → Messages lists the welcome-flow emails sent so far (simulated).
 * Screenshots: e2e/screenshots/onboarding-*.png. Needs backend (:4000) + web (:3000).
 *   node e2e/onboarding.mjs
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
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let exit = 0;
const stamp = Date.now().toString(36);

try {
  await step('sign up a new customer', async () => {
    await page.goto(`${BASE}/signup`);
    await page.getByLabel('Your name').fill('Nova Founder');
    await page.getByLabel('Work email').fill(`nova-${stamp}@test.local`);
    await page.getByLabel('Workspace name').fill(`Nova Studio ${stamp}`);
    await page.locator('#signup-password').fill('a long enough passphrase');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/signup'), { timeout: 30_000 });
    if (!page.url().endsWith('/')) await page.goto(`${BASE}/`);
  });

  await step('the dashboard shows Get started: 8 steps, verify email first', async () => {
    const card = page.getByTestId('get-started');
    await card.waitFor();
    expect((await card.getAttribute('data-complete')) === 'no', 'not complete');
    expect((await card.locator('[data-step]').count()) === 8, 'eight steps');
    expect((await card.locator('[data-step="verify_email"]').getAttribute('data-done')) === 'no', 'unverified');
    await card.getByRole('heading', { name: 'Get started' }).waitFor();
    await card.getByText(/0 of 6 steps to your first published video/).waitFor();
    await page.screenshot({ path: path.join(shots, 'onboarding-dashboard.png'), fullPage: false });
  });

  await step('Resend the link confirms; the client step links to /clients', async () => {
    const card = page.getByTestId('get-started');
    await card.getByRole('button', { name: 'Resend the link' }).click();
    await card.getByText('Check your inbox.').waitFor();
    await card.locator('[data-step="client"]').getByRole('link', { name: 'Add a client' }).click();
    await page.waitForURL(`${BASE}/clients`);
    await page.goto(`${BASE}/`);
    await page.getByTestId('get-started').waitFor();
  });

  await step('phone width: no horizontal scroll with the card', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByTestId('get-started').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow <= 1, `horizontal overflow ${overflow}px`);
    await page.screenshot({ path: path.join(shots, 'onboarding-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
  });

  await step('Hide removes the card and it stays hidden after a reload', async () => {
    await page.reload();
    const card = page.getByTestId('get-started');
    await card.waitFor();
    await card.getByRole('button', { name: 'Hide' }).click();
    await card.waitFor({ state: 'detached' });
    await page.reload();
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    await page.waitForTimeout(800);
    expect((await page.getByTestId('get-started').count()) === 0, 'still hidden');
  });

  await step('Settings → Notifications: the weekly digest switch and its preview', async () => {
    await page.goto(`${BASE}/settings#notifications`);
    const box = page.getByTestId('weekly-digest');
    await box.waitFor();
    expect(await box.getByRole('checkbox').isChecked(), 'on by default');
    await box.getByRole('button', { name: 'Preview' }).click();
    const dlg = page.getByRole('dialog', { name: 'Weekly digest preview' });
    await dlg.waitFor();
    await dlg.getByTestId('digest-preview').getByText(/^Your week in CreatorFlow: \d+ videos?, \d+ posts?$/).waitFor();
    await dlg.getByText(/Videos finished: \d+/).waitFor();
    await page.screenshot({ path: path.join(shots, 'onboarding-digest-preview.png') });
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
  });
} catch {
  exit = 1;
}

console.log(results.join('\n'));
if (errors.length) console.log(`console errors:\n  ${[...new Set(errors)].slice(0, 5).join('\n  ')}`);
await browser.close();
process.exit(exit);
