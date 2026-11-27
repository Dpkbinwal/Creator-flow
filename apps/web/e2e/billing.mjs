/**
 * Phase 9 browser check of Billing & usage, driven like a user:
 * admin signs in → the sidebar's Billing link opens /billing with the simulated-payments note, the four KPI tiles,
 * monthly spend (keyboard focus on a bar shows its month), usage by category, plan and payment, client budgets,
 * client cost statements (markup changes Billable; the CSV link carries month + markup) and the five plan cards →
 * a checkout through the simulated provider page: the declined test card (0002) leaves everything unchanged, then the
 * good card (4242) succeeds (during the trial: choose Agency; otherwise: update the card) → the result banner links
 * to the invoice → the invoice page shows it Paid with the card → Cancel plan opens a dialog that says when it ends
 * (then "Keep" is used, so nothing changes) → dark theme and 390 px phone width without horizontal scroll → an
 * editor has no Billing link and /billing tells them it is for admins.
 * Screenshots: e2e/screenshots/billing-*.png. Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/billing.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

async function setThemeTo(page, want) {
  const btn = page.getByRole('button', { name: /^Theme:/ });
  for (let i = 0; i < 3; i++) {
    const label = (await btn.getAttribute('aria-label')) ?? '';
    if (label.startsWith(`Theme: ${want}`)) return;
    await btn.click();
    await page.waitForFunction((b) => document.querySelector('[aria-label^="Theme:"]')?.getAttribute('aria-label') !== b, label);
  }
}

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
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let exit = 0;
const csrf = async () => (await (await page.request.get(`${BASE}/api/v1/me`)).json()).csrfToken;

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL ?? 'admin@creatorflow.local');
    await page.getByLabel('Password', { exact: true }).fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL(`${BASE}/`);
  });

  await step('sidebar: Billing is a real link and opens Billing & usage', async () => {
    await page.getByRole('link', { name: 'Billing', exact: true }).click();
    await page.waitForURL(`${BASE}/billing`);
    await page.locator('[data-testid="billing"][data-state="ready"]').waitFor();
    await page.getByRole('heading', { level: 1, name: 'Billing & usage' }).waitFor();
    await page.getByTestId('payments-simulated').waitFor();
  });

  await step('KPIs, monthly spend (keyboard), categories, plan card, budgets, statements and 5 plans render', async () => {
    for (const k of ['spend', 'cpv', 'plan-usage', 'next-invoice']) await page.locator(`[data-kpi="${k}"]`).waitFor();
    const bars = page.getByRole('list', { name: 'AI spend by month' }).getByRole('button');
    expect((await bars.count()) === 6, 'six month bars');
    await bars.nth(0).focus();
    const name = await bars.nth(0).getAttribute('aria-label');
    const monthWord = name.split(':')[0];
    await page.getByTestId('monthly-spend').getByText(monthWord, { exact: true }).waitFor();
    await page.getByTestId('categories').waitFor();
    await page.getByTestId('plan-card').waitFor();
    await page.getByTestId('client-budgets').waitFor();
    await page.getByTestId('statements').waitFor();
    expect((await page.locator('[data-plan]').count()) === 5, 'five plan cards');
    await page.screenshot({ path: path.join(shots, 'billing-light.png'), fullPage: true });
  });

  await step('client cost statements: markup changes Billable and the CSV link carries month + markup', async () => {
    const st = page.getByTestId('statements');
    await st.getByLabel('Markup %').fill('25');
    await page.waitForFunction(() => document.querySelector('[data-testid="statements-csv"]')?.getAttribute('href')?.includes('markupPct=25'));
    const href = await page.getByTestId('statements-csv').getAttribute('href');
    expect(/month=\d{4}-\d{2}&markupPct=25$/.test(href), `csv href ${href}`);
    const resp = await page.request.get(`${BASE}${href}`);
    expect(resp.status() === 200 && (resp.headers()['content-type'] ?? '').includes('text/csv'), 'CSV downloads');
    expect((await resp.text()).startsWith('Month,Client,Projects,Videos,Published posts,AI cost (USD),Billable (USD, +25%)'), 'CSV header');
    if (await st.locator('table').count()) await st.getByRole('columnheader', { name: 'Billable (+25%)' }).waitFor();
    await st.getByLabel('Markup %').fill('0');
  });

  const trialing = (await page.locator('[data-plan="agency"]').getByRole('button').textContent())?.includes('Choose');
  const startCheckout = async () => {
    if (trialing) await page.locator('[data-plan="agency"]').getByRole('button', { name: 'Choose Agency' }).click();
    else await page.getByTestId('plan-card').getByRole('button', { name: /^(Update|Add) card$/ }).click();
    await page.waitForURL(/\/api\/v1\/billing\/sim-checkout\//);
    await page.getByText('Simulated checkout', { exact: false }).first().waitFor();
  };

  await step(`checkout (${trialing ? 'choose Agency during the trial' : 'update the card'}): the declined test card changes nothing`, async () => {
    const before = await page.getByTestId('current-plan').textContent();
    await startCheckout();
    await page.screenshot({ path: path.join(shots, 'billing-checkout.png') });
    await page.getByLabel(/0002/).check();
    await page.locator('#pay').click();
    await page.waitForURL(`${BASE}/billing`);
    await page.locator('[data-testid="checkout-result"][data-result="declined"]').waitFor();
    expect((await page.getByTestId('current-plan').textContent()) === before, 'plan unchanged');
  });

  let invoiceHref = null;
  await step('checkout again with the good test card: paid, banner links to the invoice', async () => {
    await startCheckout();
    await page.locator('#pay').click();
    await page.waitForURL(`${BASE}/billing`);
    const banner = page.locator('[data-testid="checkout-result"]');
    await banner.waitFor();
    const result = await banner.getAttribute('data-result');
    expect(result === (trialing ? 'paid' : 'card_saved'), `result ${result}`);
    await page.getByTestId('payment-method').getByText('Visa •••• 4242').waitFor();
    if (trialing) await page.getByTestId('current-plan').getByText('Agency').waitFor();
    const link = banner.getByRole('link', { name: 'View the invoice' });
    if (await link.count()) invoiceHref = await link.getAttribute('href');
    else invoiceHref = await page.getByTestId('invoices').getByRole('link').first().getAttribute('href').catch(() => null);
  });

  await step('the invoice page shows the invoice with its lines and the card, ready to print', async () => {
    if (!invoiceHref) { results.push('ℹ️  no invoice yet in this workspace (card update with nothing unpaid): skipped'); return; }
    await page.goto(`${BASE}${invoiceHref}`);
    await page.getByTestId('invoice').waitFor();
    await page.getByRole('button', { name: 'Print or save as PDF' }).waitFor();
    await page.getByText('Simulated payment (test mode)').waitFor();
    await page.getByRole('table', { name: 'Invoice lines' }).waitFor();
    await page.screenshot({ path: path.join(shots, 'billing-invoice.png'), fullPage: true });
    await page.getByRole('link', { name: 'Billing' }).first().click();
    await page.locator('[data-testid="billing"][data-state="ready"]').waitFor();
  });

  await step('Cancel plan asks first and says when it ends; "Keep" changes nothing', async () => {
    const cancel = page.getByTestId('plan-card').getByRole('button', { name: /^(Cancel plan|End trial and use Free)$/ });
    if (!(await cancel.count())) { results.push('ℹ️  no paid plan to cancel: skipped'); return; }
    await cancel.click();
    const dlg = page.getByRole('dialog');
    await dlg.waitFor();
    expect(/until|now/.test(await dlg.textContent()), 'explains timing');
    await dlg.getByRole('button', { name: /^Keep / }).click();
    await dlg.waitFor({ state: 'detached' });
  });

  await step('dark theme and phone width: no horizontal scroll on /billing', async () => {
    await setThemeTo(page, 'Dark');
    await page.screenshot({ path: path.join(shots, 'billing-dark.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/billing`);
    await page.locator('[data-testid="billing"][data-state="ready"]').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow <= 1, `horizontal overflow ${overflow}px`);
    await page.screenshot({ path: path.join(shots, 'billing-phone.png'), fullPage: true });
    await setThemeTo(page, 'Light');
  });
  await step('an editor has no Billing link and /billing says it is for admins', async () => {
    const email = `billing-ed-${Date.now()}@test.local`;
    const r = await page.request.post(`${BASE}/api/v1/team/invites`, { headers: { 'X-CSRF-Token': await csrf() }, data: { email, name: 'Billing Editor', role: 'editor' } });
    expect(r.status() === 201 || r.status() === 200, `team invite ${r.status()}`);
    // Invites are 72 h email links: accept it as the new editor (name + password), which signs them in.
    const { link } = await r.json();
    const token = decodeURIComponent(new URL(link).pathname.split('/').pop());
    const ed = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const p2 = await ed.newPage();
    const acc = await p2.request.post(`${BASE}/api/v1/invites/${encodeURIComponent(token)}/accept`, { data: { name: 'Billing Editor', password: `ed-${Date.now()}-pass-long` } });
    expect(acc.ok(), `accept invite ${acc.status()}`);
    await p2.goto(`${BASE}/`);
    await p2.getByRole('link', { name: 'Analytics', exact: true }).waitFor();
    expect((await p2.getByRole('link', { name: 'Billing', exact: true }).count()) === 0, 'no Billing link for editors');
    await p2.goto(`${BASE}/billing`);
    await p2.getByText('Only admins can see billing').waitFor();
    await ed.close();
  });
} catch {
  exit = 1;
}

console.log(results.join('\n'));
if (errors.length) console.log(`console errors:\n  ${[...new Set(errors)].slice(0, 5).join('\n  ')}`);
await browser.close();
process.exit(exit);
