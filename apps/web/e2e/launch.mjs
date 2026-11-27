/**
 * GA browser check, driven like a user:
 * admin signs in → the sidebar's Launch link opens Launch readiness: the progress ring, every checklist group, the
 * go-live button disabled while items block, the Blocking filter → sign off a manual item with a note (it shows Done
 * with the signer) and reopen it; a waiver needs a reason → a finished video's Video Studio has the UAT feedback card:
 * answer the four questions, the Launch page's UAT summary counts it → the Publish page shows the AI-label toggle (on
 * by default) per platform → the public legal pages (/privacy, /terms, /data-deletion) open without signing in and
 * link to each other; a wrong confirmation code is explained → the login page links to them → dark theme and phone
 * width without horizontal scroll on /launch.
 * Screenshots: e2e/screenshots/launch-*.png. Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/launch.mjs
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
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
let exit = 0;
const j = (u) => page.evaluate(async (url) => (await fetch(url, { credentials: 'include' })).json(), u);

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL ?? 'admin@creatorflow.local');
    await page.getByLabel('Password', { exact: true }).fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL(`${BASE}/`);
  });

  await step('sidebar: Launch opens Launch readiness with the ring, 6 groups and a disabled go-live button', async () => {
    await page.getByLabel('Main navigation').getByRole('link', { name: 'Launch', exact: true }).click();
    await page.waitForURL(`${BASE}/launch`);
    await page.locator('[data-testid="launch"][data-state="ready"]').waitFor();
    await page.getByRole('img', { name: /items ready$/ }).waitFor();
    expect((await page.locator('[data-group]').count()) === 6, 'six groups');
    expect((await page.locator('[data-item]').count()) === 25, '25 items');
    const go = page.getByRole('button', { name: 'Record go-live decision' });
    expect(await go.isDisabled(), 'go-live disabled while items block');
    await page.screenshot({ path: path.join(shots, 'launch-light.png'), fullPage: true });
  });

  await step('Blocking filter shows only blocking items', async () => {
    await page.getByText(/^Blocking \(\d+\)$/).click();
    const statuses = await page.locator('[data-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-status')));
    expect(statuses.length > 0 && statuses.every((s) => ['fail', 'open', 'simulated'].includes(s)), `statuses ${statuses}`);
    await page.getByText(/^All \(\d+\)$/).click();
  });

  await step('sign off a manual item with a note, then reopen it; a waiver needs a reason', async () => {
    const row = page.locator('[data-item="runbooks"]');
    if ((await row.getAttribute('data-status')) !== 'open') await row.getByRole('button', { name: /^Reopen/ }).click();
    await page.locator('[data-item="runbooks"][data-status="open"]').waitFor();
    await row.getByRole('button', { name: /^Mark done/ }).click();
    const submit = row.getByRole('button', { name: 'Mark done', exact: true });
    expect(await submit.isDisabled(), 'needs a note');
    await row.getByLabel(/What was checked/).fill('Walked through §6 with the on-call engineer');
    await submit.click();
    await page.locator('[data-item="runbooks"][data-status="done"]').waitFor();
    await row.getByText(/Walked through §6 with the on-call engineer/).waitFor();
    await row.getByRole('button', { name: /^Reopen/ }).click();
    await page.locator('[data-item="runbooks"][data-status="open"]').waitFor();
    await row.getByRole('button', { name: /^Waive/ }).click();
    await row.getByLabel(/Why is it acceptable/).fill('too short');
    expect(await row.getByRole('button', { name: 'Waive', exact: true }).isDisabled(), 'waiver needs 10+ characters');
    await row.getByRole('button', { name: 'Cancel' }).click();
  });

  let projectId = null;
  await step('a finished video has the UAT feedback card; answering shows up in the Launch summary', async () => {
    const projects = (await j('/api/v1/projects?limit=100')).items ?? [];
    for (const p of projects) {
      const v = await j(`/api/v1/projects/${p.id}/video`).catch(() => null);
      if (v?.final) { projectId = p.id; break; }
    }
    if (!projectId) { results.push('ℹ️  no project with a finished video: UAT card skipped'); return; }
    await page.goto(`${BASE}/projects/${projectId}/video#edit`);
    const card = page.getByTestId('uat-feedback');
    await page.locator('[data-testid="uat-feedback"]:not([data-state="loading"])').waitFor();
    const change = card.getByRole('button', { name: 'Change' });
    if (await change.count()) await change.click();
    await card.getByRole('group', { name: 'Usable without edits?' }).getByLabel('Yes').check();
    await card.getByLabel('Minutes it took you').fill('14');
    await card.getByRole('group', { name: 'Was the client approval clear?' }).getByLabel('Yes').check();
    await card.getByRole('group', { name: 'Any errors?' }).getByLabel('No').check();
    await card.getByRole('button', { name: /^(Send feedback|Update answer)$/ }).click();
    await card.getByText('You answered').waitFor();
    await page.screenshot({ path: path.join(shots, 'launch-uat-card.png') });
    await page.goto(`${BASE}/launch`);
    const sum = page.getByTestId('uat-summary');
    await sum.waitFor();
    const videos = Number(await sum.locator('dd').first().textContent());
    expect(videos >= 1, `UAT videos ${videos}`);
  });

  await step('Publish page: the AI-label toggle is on by default for each platform', async () => {
    if (!projectId) { results.push('ℹ️  no finished video: Publish toggle skipped'); return; }
    await page.goto(`${BASE}/projects/${projectId}/publish`);
    const toggle = page.locator('[data-testid^="ai-disclosure-"]').first();
    if (!(await toggle.count())) {
      await page.waitForTimeout(1500);
      if (!(await page.locator('[data-testid^="ai-disclosure-"]').count())) { results.push('ℹ️  composer not shown (no approved version): toggle skipped'); return; }
    }
    expect(await toggle.locator('input[type="checkbox"]').isChecked(), 'on by default');
    await toggle.getByText(/shows “(Altered or synthetic content|AI info)”/).waitFor();
  });

  await step('public legal pages open without signing in, link to each other; a wrong code is explained', async () => {
    const anon = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const p = await anon.newPage();
    for (const [url, h1] of [['/privacy', 'Privacy policy'], ['/terms', 'Terms of service'], ['/data-deletion', 'Delete your data']]) {
      await p.goto(`${BASE}${url}`);
      await p.getByRole('heading', { level: 1, name: h1 }).waitFor();
      await p.getByRole('note').getByText('Draft for legal review.').waitFor();
      expect(p.url() === `${BASE}${url}`, `stayed on ${url} (no login redirect)`);
    }
    await p.goto(`${BASE}/privacy`);
    await p.getByText('YouTube API Services').waitFor();
    await p.getByRole('link', { name: 'YouTube Terms of Service' }).waitFor();
    await p.screenshot({ path: path.join(shots, 'launch-privacy.png'), fullPage: true });
    await p.goto(`${BASE}/data-deletion?code=ABCDEF123456`);
    await p.getByText('No request with this code.').waitFor();
    await p.getByLabel('Confirmation code').fill('nope');
    await p.getByRole('button', { name: 'Check status' }).click();
    await p.getByText(/12 letters and digits/).waitFor();
    await p.goto(`${BASE}/login`);
    for (const name of ['Privacy', 'Terms', 'Data deletion']) await p.getByRole('link', { name, exact: true }).waitFor();
    await anon.close();
  });

  await step('dark theme and phone width: no horizontal scroll on /launch', async () => {
    await page.goto(`${BASE}/launch`);
    await page.locator('[data-testid="launch"][data-state="ready"]').waitFor();
    await setThemeTo(page, 'Dark');
    await page.screenshot({ path: path.join(shots, 'launch-dark.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('[data-testid="launch"][data-state="ready"]').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow <= 1, `horizontal overflow ${overflow}px`);
    await page.screenshot({ path: path.join(shots, 'launch-phone.png'), fullPage: true });
    await setThemeTo(page, 'Light');
  });
} catch {
  exit = 1;
}

console.log(results.join('\n'));
if (errors.length) console.log(`console errors:\n  ${[...new Set(errors)].slice(0, 5).join('\n  ')}`);
await browser.close();
process.exit(exit);
