/**
 * Phase 9 browser check of operations (docs/15 §4–5, §8), driven like a user:
 * admin signs in → the top-bar bell is there → the sidebar's Ops link opens /ops with health, queues, disk and backups →
 * Send test alert → the bell's count goes up and the alert is in the bell's popover → Acknowledge it there (Escape
 * closes the popover and focus returns to the bell) → Settings → Notifications: add a recipient, save, reload, it is
 * still there (then removed again) → Back up now → a succeeded backup row appears → Run restore drill → a passed drill
 * with per-table checks appears → Messages lists the test alert's email (Simulated without SMTP) and previews it →
 * the Audit log shows alert.test and the backup actions, the action filter works and the CSV link carries the filter →
 * dark theme, and no horizontal scroll at 390 px on /ops, /alerts and /audit.
 * Screenshots: e2e/screenshots/ops-*.png.
 * Needs backend (:4000) + web (:3000) and the seeded admin in the root .env. The backup and the drill take up to a
 * minute each (allowed: 120 s and 180 s).
 *   node e2e/ops.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

/** Cycles the top-bar theme button (System → Light → Dark) until it shows `want`. */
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
const soft = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`⚠️  ${name} (not blocking): ${e.message.split('\n')[0]}`); }
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await context.newPage();
page.on('dialog', (d) => d.accept());

const T = { timeout: 60_000 };
const shot = (p, name) => p.screenshot({ path: path.join(shots, name), fullPage: true });
const noHorizontalScroll = async (p, where) => {
  const ok = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  if (!ok) throw new Error(`${where} scrolls horizontally at phone width`);
};

const bell = () => page.getByTestId('bell');
const bellCount = async () => Number((await bell().getAttribute('data-count')) ?? 0);
const popover = () => page.getByRole('dialog', { name: 'Alerts' });
/** Waits for the Ops page summary. */
async function opsReady() {
  await page.waitForFunction(() => ['ready', 'error'].includes(document.querySelector('[data-testid="ops"]')?.dataset.state ?? ''), null, T);
  if ((await page.getByTestId('ops').getAttribute('data-state')) === 'error') {
    throw new Error(`the Ops summary did not load: ${(await page.getByRole('alert').first().textContent().catch(() => '')) || 'see the screenshot'}`);
  }
}
const rowIds = (testid) => page.$$eval(`[data-testid="${testid}"]`, (els) => els.map((e) => e.dataset.id));

let startTheme = 'light';
let testAlertId = null;
let emailMode = 'simulated';
const recipient = `ops-e2e-${Date.now()}@example.com`;

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
    startTheme = /^Theme: dark/.test((await page.getByRole('button', { name: /^Theme:/ }).getAttribute('aria-label')) ?? '') ? 'dark' : 'light';
  });

  await step('the top-bar bell is visible (a button named Notifications)', async () => {
    await bell().waitFor(T);
    const name = await bell().getAttribute('aria-label');
    if (!/^Notifications/.test(name ?? '')) throw new Error(`the bell is named "${name}"`);
    if ((await bell().getAttribute('aria-expanded')) !== 'false') throw new Error('aria-expanded is not false while closed');
  });

  await step('sidebar: Ops opens /ops with health, queues, disk and backups', async () => {
    const link = page.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name: 'Ops', exact: true });
    if ((await link.getAttribute('href')) !== '/ops') throw new Error(`href is ${await link.getAttribute('href')}`);
    await link.click();
    await page.waitForURL((u) => u.pathname === '/ops', T);
    await page.getByRole('heading', { name: 'Ops', level: 1 }).waitFor(T);
    await opsReady();
    for (const id of ['ops-health', 'ops-queues', 'ops-pipeline', 'ops-providers', 'ops-engines', 'ops-disk', 'ops-backups', 'ops-alerts', 'ops-messages']) {
      await page.getByTestId(id).waitFor(T);
    }
    for (const dep of ['database', 'redis', 'storage']) {
      const status = await page.locator(`[data-testid="ops-health"] [data-dep="${dep}"]`).getAttribute('data-status');
      results.push(`ℹ️  ${dep}: ${status}`);
    }
    await page.getByRole('meter', { name: 'Free disk space' }).waitFor();
    emailMode = (await page.locator('[data-testid="ops-health"] [data-testid="channel-email"]').getAttribute('data-mode')) ?? 'simulated';
    results.push(`ℹ️  email channel: ${emailMode}, telegram: ${await page.locator('[data-testid="ops-health"] [data-testid="channel-telegram"]').getAttribute('data-mode')}`);
    if ((await page.getByRole('link', { name: 'Ops', exact: true }).first().getAttribute('aria-current')) !== 'page') throw new Error('the sidebar item is not marked current');
  });
  await shot(page, 'ops-1-loaded.png');

  await step('Send test alert: the bell count goes up and the alert is in the popover', async () => {
    const before = await bellCount();
    await page.getByRole('button', { name: 'Send test alert' }).click();
    const res = page.getByTestId('test-alert-result');
    await res.waitFor(T);
    testAlertId = await res.getAttribute('data-alert-id');
    if (!testAlertId) throw new Error('the result has no alert id');
    results.push(`ℹ️  ${(await res.innerText()).replace(/\s+/g, ' ').trim()}`);
    const rose = await page.waitForFunction((b) => Number(document.querySelector('[data-testid="bell"]')?.dataset.count ?? 0) > b, before, { timeout: 15_000 }).then(() => true).catch(() => false);
    await bell().click();
    await popover().waitFor({ timeout: 5_000 });
    if ((await bell().getAttribute('aria-expanded')) !== 'true') throw new Error('aria-expanded is not true while open');
    const item = popover().locator(`[data-alert-id="${testAlertId}"]`);
    await item.waitFor({ timeout: 10_000 });
    if (!rose) {
      // The backend folds a repeat of an open, unacknowledged alert into the same row (×N): the count stays the same.
      if ((await item.getAttribute('data-acked')) !== 'false') throw new Error(`the bell count did not go up (was ${before}, now ${await bellCount()})`);
      results.push(`ℹ️  the bell count stayed at ${await bellCount()}: the test alert repeated an unacknowledged one (×N)`);
    }
    await item.getByRole('button', { name: 'Acknowledge' }).waitFor();
    await shot(page, 'ops-2-bell-open.png');
  });

  await step('Acknowledge in the popover; Escape closes it and focus returns to the bell', async () => {
    const before = await bellCount();
    const item = popover().locator(`[data-alert-id="${testAlertId}"]`);
    await item.getByRole('button', { name: 'Acknowledge' }).click();
    await popover().locator(`[data-alert-id="${testAlertId}"][data-acked="true"]`).waitFor({ timeout: 10_000 });
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid="bell"]')?.dataset.count ?? 0) < b, before, { timeout: 10_000 });
    await item.getByText(/^Acknowledged/).waitFor();
    await page.keyboard.press('Escape');
    await popover().waitFor({ state: 'detached', timeout: 5_000 });
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
    if (focused !== 'bell') throw new Error(`focus is on ${focused ?? 'nothing'} after Escape`);
  });

  await soft('the Alerts page lists the acknowledged test alert', async () => {
    await page.goto(`${BASE}/alerts`);
    await page.getByRole('heading', { name: 'Alerts', level: 1 }).waitFor(T);
    await page.locator(`[data-testid="alert-item"][data-alert-id="${testAlertId}"][data-acked="true"]`).waitFor(T);
    await page.locator(`[data-testid="alert-item"][data-alert-id="${testAlertId}"]`).getByRole('list', { name: 'Deliveries' }).waitFor();
    await page.getByRole('tab', { name: 'All' }).click();
    await page.waitForURL((u) => u.searchParams.get('status') === 'all', { timeout: 5_000 });
    await page.locator(`[data-testid="alert-item"][data-alert-id="${testAlertId}"]`).waitFor(T);
    await shot(page, 'ops-3-alerts.png');
  });

  await step('Settings → Notifications: add a recipient, save, reload, it persists', async () => {
    await page.goto(`${BASE}/settings`);
    const section = page.getByRole('region', { name: 'Notifications' });
    await section.waitFor(T);
    await section.getByTestId('notification-channel-modes').waitFor(T);
    await section.getByLabel('Email recipients').fill(recipient);
    await section.getByRole('button', { name: 'Add recipient' }).click();
    await section.locator(`[data-recipient="${recipient}"]`).waitFor({ timeout: 5_000 });
    await section.getByRole('button', { name: 'Save notifications' }).click();
    await section.getByText('Saved.', { exact: true }).waitFor(T);
    await page.reload();
    const again = page.getByRole('region', { name: 'Notifications' });
    await again.locator(`[data-recipient="${recipient}"]`).waitFor(T);
    await again.scrollIntoViewIfNeeded();
    await shot(page, 'ops-4-notifications.png');
  });

  await soft('Settings → Notifications: remove the test recipient again', async () => {
    const section = page.getByRole('region', { name: 'Notifications' });
    await section.getByRole('button', { name: `Remove ${recipient}` }).click();
    await section.getByRole('button', { name: 'Save notifications' }).click();
    await section.getByText('Saved.', { exact: true }).waitFor(T);
  });

  await step('Back up now: a succeeded backup row appears', async () => {
    await page.goto(`${BASE}/ops`);
    await opsReady();
    const card = page.getByTestId('ops-backups');
    await card.waitFor(T);
    await page.waitForTimeout(500); // let the history load
    const old = await rowIds('backup-row');
    await card.getByRole('button', { name: 'Back up now' }).click();
    await card.getByRole('button', { name: /^Backing up/ }).waitFor({ timeout: 10_000 }).catch(() => {});
    await shot(page, 'ops-5-backing-up.png');
    const handle = await page.waitForFunction((known) => {
      const row = [...document.querySelectorAll('[data-testid="backup-row"]')].find((r) => !known.includes(r.dataset.id) && r.dataset.status !== 'running');
      return row ? { id: row.dataset.id, status: row.dataset.status, error: row.dataset.error ?? '' } : null;
    }, old, { timeout: 120_000, polling: 1_000 });
    const b = await handle.jsonValue();
    if (b.status !== 'succeeded') throw new Error(`the backup ${b.status}: ${b.error || 'see the screenshot'}`);
    await card.locator('[data-testid="last-backup"][data-status="succeeded"]').waitFor(T);
    results.push(`ℹ️  backup ${b.id} succeeded`);
  });
  await shot(page, 'ops-6-backup-done.png');

  await step('Run restore drill: a passed drill with table checks appears', async () => {
    const card = page.getByTestId('ops-backups');
    const old = await rowIds('drill-row');
    await card.getByRole('button', { name: 'Run restore drill' }).click();
    const handle = await page.waitForFunction((known) => {
      const row = [...document.querySelectorAll('[data-testid="drill-row"]')].find((r) => !known.includes(r.dataset.id) && r.dataset.status !== 'running');
      return row ? { id: row.dataset.id, status: row.dataset.status, checks: Number(row.dataset.checks ?? 0), error: row.dataset.error ?? '' } : null;
    }, old, { timeout: 180_000, polling: 1_000 });
    const d = await handle.jsonValue();
    if (d.status !== 'passed') throw new Error(`the drill ${d.status}: ${d.error || 'see the screenshot'}`);
    if (!d.checks) throw new Error('the drill has no table checks');
    await card.locator('[data-testid="last-drill"][data-status="passed"]').waitFor(T);
    const checks = await card.locator('[data-testid="last-drill"] [data-testid="drill-check"]').count();
    if (!checks) throw new Error('the last drill shows no per-table checks');
    const bad = await card.locator('[data-testid="last-drill"] [data-testid="drill-check"][data-ok="false"]').count();
    if (bad) throw new Error(`${bad} table(s) differ in a passed drill`);
    results.push(`ℹ️  drill ${d.id} passed: ${checks} tables match`);
    await card.locator('[data-testid="last-drill"]').scrollIntoViewIfNeeded();
  });
  await shot(page, 'ops-7-drill-passed.png');

  await step(`Messages: the test alert's email is listed${emailMode === 'simulated' ? ' as Simulated' : ''} and previews`, async () => {
    const card = page.getByTestId('ops-messages');
    await card.scrollIntoViewIfNeeded();
    if (emailMode === 'off') { results.push('ℹ️  email is off: the outbox check is skipped'); return; }
    const want = emailMode === 'simulated' ? 'simulated' : 'sent';
    const row = card.locator(`[data-testid="message-row"][data-kind="alert.test"][data-channel="email"]`).first();
    await row.waitFor(T);
    const status = await row.getAttribute('data-status');
    if (status !== want) throw new Error(`the test email is ${status}, expected ${want}`);
    if (want === 'simulated') await row.getByText('Simulated', { exact: true }).waitFor();
    await row.click();
    const preview = page.getByTestId('message-preview');
    await preview.waitFor({ timeout: 5_000 });
    if (!(await preview.locator('pre').innerText()).trim()) throw new Error('the preview has no body');
    await shot(page, 'ops-8-message-preview.png');
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'detached', timeout: 5_000 });
  });

  await step('Audit log: alert.test and the backup actions are recorded', async () => {
    await page.getByRole('link', { name: 'Audit log' }).first().click();
    await page.waitForURL((u) => u.pathname === '/audit', T);
    await page.getByRole('heading', { name: 'Audit log', level: 1 }).waitFor(T);
    await page.getByTestId('audit-table').waitFor(T);
    await page.locator('[data-testid="audit-row"][data-action="alert.test"]').first().waitFor(T);
    const actions = await page.$$eval('[data-testid="audit-row"]', (els) => els.map((e) => e.dataset.action));
    const backup = actions.filter((a) => /backup|restore|drill/i.test(a));
    if (!backup.length) throw new Error(`no backup / restore drill action among: ${[...new Set(actions)].slice(0, 12).join(', ')}`);
    results.push(`ℹ️  backup actions: ${[...new Set(backup)].join(', ')}`);
    await shot(page, 'ops-9-audit.png');
  });

  await soft('Audit log: expand a row to see before / after', async () => {
    const btn = page.locator('[data-testid="audit-row"]').getByRole('button', { name: 'Changes' }).first();
    if (!(await btn.count())) { results.push('ℹ️  no row with before / after values'); return; }
    await btn.click();
    if ((await btn.getAttribute('aria-expanded')) !== 'true') throw new Error('aria-expanded is not true');
    await page.getByTestId('audit-details').first().waitFor({ timeout: 5_000 });
    await btn.click();
  });

  await step('Audit log: filter by action, and the CSV link carries the filter', async () => {
    await page.getByLabel('Action', { exact: true }).fill('alert.test');
    await page.waitForURL((u) => u.searchParams.get('action') === 'alert.test', T);
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('[data-testid="audit-row"]')];
      return rows.length > 0 && rows.every((r) => (r.dataset.action ?? '').includes('alert.test'));
    }, null, T);
    const href = await page.getByTestId('audit-export').getAttribute('href');
    const u = new URL(href, BASE);
    if (u.pathname !== '/api/v1/audit/export.csv') throw new Error(`href is ${href}`);
    if (u.searchParams.get('action') !== 'alert.test') throw new Error(`the export's action is ${u.searchParams.get('action')}`);
    await shot(page, 'ops-10-audit-filtered.png');
  });

  await soft('Audit log: the CSV downloads', async () => {
    const href = await page.getByTestId('audit-export').getAttribute('href');
    const res = await page.request.get(new URL(href, BASE).toString());
    if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
    const type = res.headers()['content-type'] ?? '';
    if (!/csv/.test(type)) throw new Error(`content-type ${type}`);
  });

  await step('dark theme and phone width on /ops, /alerts and /audit: no horizontal scroll', async () => {
    await page.goto(`${BASE}/ops`);
    await opsReady();
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await shot(page, 'ops-11-dark.png');
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [url, heading] of [['/ops', 'Ops'], ['/alerts', 'Alerts'], ['/audit', 'Audit log']]) {
      await page.goto(`${BASE}${url}`);
      await page.getByRole('heading', { name: heading, level: 1 }).waitFor(T);
      if (url === '/ops') await opsReady();
      if (url === '/audit') await page.getByTestId('audit').and(page.locator('[data-state="ready"]')).waitFor(T);
      if (url === '/alerts') await page.getByTestId('alerts-page').and(page.locator('[data-state="ready"]')).waitFor(T);
      await noHorizontalScroll(page, heading);
      await shot(page, `ops-12-phone-dark${url.replace('/', '-')}.png`);
    }
    await bell().click();
    await popover().waitFor({ timeout: 5_000 });
    await noHorizontalScroll(page, 'the bell popover');
    await shot(page, 'ops-13-phone-bell.png');
    await page.keyboard.press('Escape');
    await setThemeTo(page, 'light');
    await page.waitForFunction(() => document.documentElement.dataset.theme !== 'dark');
    await page.goto(`${BASE}/ops`);
    await opsReady();
    await noHorizontalScroll(page, 'Ops (light)');
    await shot(page, 'ops-14-phone-light.png');
    await page.setViewportSize({ width: 1360, height: 900 });
    await setThemeTo(page, startTheme);
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'ops-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
