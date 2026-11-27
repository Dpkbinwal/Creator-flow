/**
 * Phase 8 browser check of analytics (FR-ANL-01..03), driven like a user:
 * admin signs in → the sidebar's Analytics link opens /analytics → it loads (with data, or the empty state "Data appears
 * the day after publishing") → Sync now runs the daily pull and shows the result (posts checked, snapshots saved) → the
 * eight KPI cards render with their change against the previous period, and the daily views chart (or the empty-state
 * note) → hovering / arrow keys show the exact values of a day → switch the period 7 / 90 / 30 days → hide a platform
 * from the chart and show it again → the Table view lists one row per day → the Export CSV link points at the export
 * for the current filters → a project with a published post shows the Cost vs performance card → the dashboard has the
 * Social views tile → dark theme, and no horizontal scroll at 390 px on /analytics.
 * Screenshots: e2e/screenshots/analytics-*.png.
 * Needs backend (:4000) + web (:3000) and the seeded admin in the root .env. Works on an empty workspace too: the steps
 * that need data skip softly.
 *   node e2e/analytics.mjs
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

const root = () => page.getByTestId('analytics');
/** Waits until the summary for `range` (if given) is on screen and nothing is loading. Returns ready | empty. */
async function settled(range) {
  await page.waitForFunction((r) => {
    const el = document.querySelector('[data-testid="analytics"]');
    if (!el || !['ready', 'empty', 'error'].includes(el.dataset.state)) return false;
    if (r && el.dataset.range !== String(r)) return false;
    return document.querySelector('[data-testid="analytics-kpis"]')?.getAttribute('aria-busy') !== 'true';
  }, range ?? null, T);
  const state = await root().getAttribute('data-state');
  if (state === 'error') throw new Error(`the summary did not load: ${(await page.getByRole('alert').first().textContent().catch(() => '')) || 'see the screenshot'}`);
  return state;
}
let state = 'empty';
let startTheme = 'light'; // the theme the account had before the test, restored at the end

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
    startTheme = /^Theme: dark/.test((await page.getByRole('button', { name: /^Theme:/ }).getAttribute('aria-label')) ?? '') ? 'dark' : 'light';
  });

  await step('sidebar: Analytics is a real link to /analytics', async () => {
    const link = page.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name: 'Analytics' });
    if ((await link.getAttribute('href')) !== '/analytics') throw new Error(`href is ${await link.getAttribute('href')}`);
    await link.click();
    await page.waitForURL((u) => u.pathname === '/analytics', T);
    await page.getByRole('heading', { name: 'Analytics', level: 1 }).waitFor(T);
    if ((await page.getByRole('link', { name: 'Analytics' }).first().getAttribute('aria-current')) !== 'page') throw new Error('the sidebar item is not marked current');
  });

  await step('/analytics loads (data or the empty state)', async () => {
    state = await settled();
    results.push(`ℹ️  the workspace analytics are ${state === 'ready' ? 'populated' : 'empty'}`);
  });
  await shot(page, 'analytics-1-loaded.png');

  await step('Sync now: the pull runs and its result is shown', async () => {
    const sync = page.getByRole('button', { name: 'Sync now' });
    await sync.click();
    const res = page.getByTestId('pull-result');
    await res.waitFor({ timeout: 180_000 });
    const text = (await res.innerText()).replace(/\s+/g, ' ');
    if (!/Synced .+: \d+ posts? checked, \d+ snapshots? saved/.test(text)) throw new Error(`unexpected result: ${text}`);
    results.push(`ℹ️  ${text.trim()}`);
    await page.getByRole('button', { name: 'Sync now' }).and(page.locator(':enabled')).waitFor(T);
    state = await settled();
  });
  await shot(page, 'analytics-2-synced.png');

  await step('KPI cards and the chart (or the empty-state note) render', async () => {
    const kpis = page.locator('[data-testid="analytics-kpis"] [data-kpi]');
    if ((await kpis.count()) !== 8) throw new Error(`${await kpis.count()} KPI cards, expected 8`);
    for (const key of ['views', 'likes', 'comments', 'shares', 'watchTimeH', 'engagementRate', 'posts', 'viewsPerUsd']) {
      const card = page.locator(`[data-kpi="${key}"]`);
      await card.waitFor();
      // The change against the previous period: an arrow with a number, or "—" when there is nothing to compare with.
      const trend = await card.locator('[data-trend]').innerText();
      if (!/(▲|▼|vs previous|—|No AI cost)/.test(trend)) throw new Error(`${key}: no comparison text (${trend})`);
    }
    if (state === 'ready') await page.getByTestId('views-chart').locator('svg [data-series]').first().waitFor(T);
    else await page.getByTestId('analytics-empty').getByText('Data appears the day after publishing').waitFor(T);
  });

  if (state === 'ready') {
    await soft('chart: hover and arrow keys show the exact values of a day', async () => {
      const chart = page.getByTestId('views-chart');
      await chart.scrollIntoViewIfNeeded();
      const box = await chart.boundingBox();
      await chart.hover({ position: { x: box.width * 0.6, y: box.height / 2 } });
      const tip = page.getByTestId('chart-tooltip');
      await tip.waitFor({ timeout: 5_000 });
      if (!/UTC/.test(await tip.innerText())) throw new Error('the tooltip does not name the UTC day');
      await shot(page, 'analytics-3-tooltip.png');
      await page.mouse.move(0, 0);
      await chart.focus();
      await page.keyboard.press('End');
      const last = await tip.innerText();
      await page.keyboard.press('ArrowLeft');
      if ((await tip.innerText()) === last) throw new Error('ArrowLeft did not move to the previous day');
      await page.keyboard.press('Escape');
    });
  } else results.push('ℹ️  no data: the chart tooltip check is skipped');

  await step('period: 7, 90 and 30 days', async () => {
    for (const r of [7, 90, 30]) {
      const radio = page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: `${r} days` });
      await radio.click();
      if ((await radio.getAttribute('aria-checked')) !== 'true') throw new Error(`${r} days is not selected`);
      state = await settled(r);
      const q = new URL(page.url()).searchParams.get('range');
      if (r !== 30 && q !== String(r)) throw new Error(`the address does not keep the period (range=${q})`);
      if (state === 'ready') await page.getByTestId('views-chart').waitFor(T);
      else await page.getByTestId('analytics-empty').waitFor(T);
      if (r === 7) await shot(page, 'analytics-4-range-7.png');
    }
  });

  if (state === 'ready') {
    await step('legend: hide a platform from the chart and show it again', async () => {
      const legend = page.getByRole('group', { name: 'Platforms in the chart' });
      const btn = legend.locator('button[aria-pressed="true"]').first();
      const key = await btn.getAttribute('data-platform');
      await btn.click();
      await legend.locator(`button[data-platform="${key}"][aria-pressed="false"]`).waitFor({ timeout: 5_000 });
      const series = page.locator(`[data-testid="views-chart"] [data-series="${key}"]`);
      await series.waitFor({ state: 'detached', timeout: 5_000 }).catch(async () => {
        if (await series.count()) throw new Error(`${key} is still drawn after hiding it`);
      });
      await shot(page, 'analytics-5-platform-hidden.png');
      await legend.locator(`button[data-platform="${key}"]`).click();
      await legend.locator(`button[data-platform="${key}"][aria-pressed="true"]`).waitFor({ timeout: 5_000 });
      await series.first().waitFor({ timeout: 5_000 });
    });

    await step('Table view: one row per day of the period', async () => {
      await page.getByRole('radiogroup', { name: 'Show as' }).getByRole('radio', { name: /table/i }).click();
      const table = page.getByTestId('views-table');
      await table.waitFor(T);
      const rows = await table.locator('tbody tr').count();
      if (rows !== 30) throw new Error(`${rows} rows for 30 days`);
      await shot(page, 'analytics-6-table.png');
      await page.getByRole('radiogroup', { name: 'Show as' }).getByRole('radio', { name: /chart/i }).click();
      await page.getByTestId('views-chart').waitFor(T);
    });
  } else results.push('ℹ️  no data: the legend toggle and Table view checks are skipped');

  await step('Export CSV points at the export for the current filters', async () => {
    const link = page.getByTestId('export-csv');
    const href = await link.getAttribute('href');
    const u = new URL(href, BASE);
    if (u.pathname !== '/api/v1/analytics/export.csv') throw new Error(`href is ${href}`);
    if (u.searchParams.get('range') !== '30') throw new Error(`range in the export is ${u.searchParams.get('range')}`);
    await page.getByRole('combobox', { name: 'Filter by platform' }).selectOption('youtube');
    await page.waitForFunction(() => /platform=youtube/.test(document.querySelector('[data-testid="export-csv"]')?.getAttribute('href') ?? ''), null, { timeout: 5_000 });
    await settled(30);
    await page.getByRole('combobox', { name: 'Filter by platform' }).selectOption('');
    state = await settled(30);
  });

  await soft('Export CSV downloads a CSV', async () => {
    const href = await page.getByTestId('export-csv').getAttribute('href');
    const res = await page.request.get(new URL(href, BASE).toString());
    if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
    const type = res.headers()['content-type'] ?? '';
    if (!/csv/.test(type)) throw new Error(`content-type ${type}`);
  });

  await soft('project page: Cost vs performance for a project with a published post', async () => {
    const posts = await page.evaluate(async () => {
      const r = await fetch('/api/v1/posts?status=published', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      return r.ok ? (await r.json()).items ?? [] : [];
    });
    if (!posts.length) { results.push('ℹ️  no published post: the Cost vs performance check is skipped'); return; }
    await page.goto(`${BASE}/projects/${posts[0].projectId}`);
    const card = page.getByTestId('cost-performance');
    await card.waitFor(T);
    await card.getByRole('heading', { name: 'Cost vs performance' }).waitFor();
    for (const label of ['AI cost', 'Views', 'Views per $', 'Cost per 1k views']) await card.getByText(label, { exact: true }).first().waitFor();
    await card.scrollIntoViewIfNeeded();
    await shot(page, 'analytics-7-project-cost.png');
  });

  await soft('dashboard: the Social views tile', async () => {
    await page.goto(`${BASE}/`);
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor(T);
    await page.getByText('Social views (30 days)', { exact: true }).waitFor(T);
  });

  await step('dark theme and phone width on /analytics: no horizontal scroll', async () => {
    await page.goto(`${BASE}/analytics`);
    await settled();
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await shot(page, 'analytics-8-dark.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole('heading', { name: 'Analytics', level: 1 }).waitFor(T);
    state = await settled();
    await noHorizontalScroll(page, 'Analytics');
    await shot(page, 'analytics-9-phone-dark.png');
    if (state === 'ready') {
      await page.getByRole('radiogroup', { name: 'Show as' }).getByRole('radio', { name: /table/i }).click();
      await page.getByTestId('views-table').waitFor(T);
      await noHorizontalScroll(page, 'Analytics (table view)');
    }
    await setThemeTo(page, 'light');
    await page.waitForFunction(() => document.documentElement.dataset.theme !== 'dark');
    await noHorizontalScroll(page, 'Analytics (light)');
    await shot(page, 'analytics-10-phone-light.png');
    await page.setViewportSize({ width: 1360, height: 900 });
    await setThemeTo(page, startTheme);
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'analytics-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
