/**
 * Phase 1 exit check in a real browser: login → create client → create project → edit,
 * theme switch, and an editor cannot reach admin pages.
 * Needs backend (:4000) + web (:3000) running and the seeded admin in the root .env.
 *   node e2e/smoke.mjs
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
const stamp = Date.now().toString(36);
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

async function login(email, password) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
}

try {
  await step('unauthenticated visit redirects to /login', async () => {
    await page.goto(BASE);
    await page.waitForURL('**/login');
  });

  await step('wrong password shows an error', async () => {
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill('definitely-wrong');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('alert').waitFor();
  });

  await step('admin logs in and sees the dashboard', () => login(process.env.SEED_ADMIN_EMAIL, process.env.SEED_ADMIN_PASSWORD));
  await page.screenshot({ path: path.join(shots, '1-dashboard-light.png') });

  const clientName = `Smoke Client ${stamp}`;
  await step('create a client', async () => {
    await page.getByRole('link', { name: 'Clients', exact: true }).click();
    await page.getByRole('button', { name: 'New client' }).first().click();
    await page.getByLabel('Name').fill(clientName);
    await page.getByRole('button', { name: 'YouTube' }).click();
    await page.getByRole('button', { name: 'Instagram' }).click();
    await page.getByRole('button', { name: 'Create client' }).click();
    await page.getByText(clientName).waitFor();
  });

  const title = `Morning habits short ${stamp}`;
  await step('create a project for that client (opens the project page)', async () => {
    await page.getByLabel('Main navigation').getByRole('link', { name: 'Projects', exact: true }).click();
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByRole('dialog').getByLabel('Client').selectOption({ label: clientName });
    await page.getByRole('dialog').getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}$/);
    await page.getByRole('heading', { name: title }).waitFor();
  });

  await step('project inherited the client platforms', async () => {
    for (const p of ['YouTube', 'Instagram']) {
      if ((await page.getByRole('button', { name: p }).getAttribute('aria-pressed')) !== 'true') throw new Error(`${p} not selected`);
    }
  });

  await step('edit and save the project (If-Match round trip)', async () => {
    await page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'active', exact: true }).click();
    await page.getByRole('group', { name: 'Video mode' }).getByRole('button', { name: /^Motion/ }).click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
    // A second edit and save uses the new ETag.
    await page.getByRole('group', { name: 'Video mode' }).getByRole('button', { name: /^Cheap/ }).click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
  });
  await page.screenshot({ path: path.join(shots, '2-project-light.png') });

  await step('dark theme applies and persists to the profile', async () => {
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  });
  await page.getByRole('heading', { name: title }).waitFor();
  await page.screenshot({ path: path.join(shots, '3-project-dark.png') });
  await setThemeTo(page, 'system');

  let temp;
  const editorEmail = `editor-${stamp}@creatorflow.local`;
  await step('admin adds an editor and gets a one-time password', async () => {
    await page.getByRole('link', { name: 'Team Management', exact: true }).click();
    await page.getByLabel('Name').fill('Smoke Editor');
    await page.getByLabel('Email').fill(editorEmail);
    await page.getByRole('button', { name: 'Add member' }).click();
    temp = (await page.locator('[role=status] code').textContent())?.trim();
    if (!temp) throw new Error('no temporary password shown');
  });

  await step('sign out', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL('**/login');
  });

  await step('editor signs in; Team is hidden and /team is refused', async () => {
    await login(editorEmail, temp);
    if (await page.getByRole('link', { name: 'Team Management', exact: true }).count()) throw new Error('Team link visible to editor');
    await page.goto(`${BASE}/team`);
    await page.getByText('Only admins can manage the team.').waitFor();
  });

  await step('editor sees workspace settings read-only', async () => {
    await page.goto(`${BASE}/settings`);
    await page.getByText('Only admins can change these.').waitFor();
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  const relevantErrors = consoleErrors.filter((e) => !/401|Unauthorized|status of 4\d\d/.test(e));
  if (relevantErrors.length) console.log(`console errors:\n  ${relevantErrors.join('\n  ')}`);
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
