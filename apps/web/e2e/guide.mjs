/**
 * Browser check of the Platform guide (/guide), driven like a user: admin signs in → opens "Platform guide" from the
 * sidebar → the guide renders from docs/30 (sections, tables, code) → the section filter narrows the index and a click
 * jumps to the MCP section → Settings → Help links to it → dark theme → no horizontal scroll at 390 px.
 * Screenshots: e2e/screenshots/guide-*.png. Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/guide.mjs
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

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  });

  await step('sidebar opens the Platform guide', async () => {
    await page.getByRole('link', { name: 'Platform guide' }).first().click();
    await page.waitForURL((u) => u.pathname === '/guide', { timeout: 20_000 });
    await page.getByTestId('platform-guide').waitFor({ timeout: 20_000 });
    await page.getByRole('heading', { level: 1, name: 'Platform guide' }).waitFor();
  });

  await step('the guide renders sections, tables and code from docs/30', async () => {
    const g = page.getByTestId('platform-guide');
    const h2 = await g.locator('h2').count();
    if (h2 < 11) throw new Error(`only ${h2} sections`);
    if ((await g.locator('table').count()) < 15) throw new Error('tables missing');
    await g.locator('pre').first().waitFor();
    for (const t of ['list_clients', 'schedule_post', 'x-creatorflow-signature', 'insight-summariser', 'qc_review']) {
      if (!(await g.getByText(t, { exact: false }).count())) throw new Error(`"${t}" not on the page`);
    }
    // No raw Markdown left over.
    const text = await g.innerText();
    if (/\*\*|^#+ /m.test(text)) throw new Error('raw Markdown in the rendered text');
    await page.screenshot({ path: path.join(shots, 'guide-top.png') });
  });

  await step('the section filter narrows the index and jumps to MCP', async () => {
    const nav = page.getByRole('navigation', { name: 'Guide sections' });
    await nav.getByLabel('Find a section').fill('mcp');
    const links = nav.getByRole('link');
    if ((await links.count()) !== 1) throw new Error(`filter left ${await links.count()} links`);
    await links.first().click();
    await page.waitForFunction(() => location.hash === '#53-mcp-server');
    const top = await page.locator('[id="53-mcp-server"]').evaluate((el) => el.getBoundingClientRect().top);
    if (top < 0 || top > 200) throw new Error(`MCP heading at ${top}px`);
    await page.waitForFunction(() => document.querySelector('[aria-current="location"]')?.textContent?.includes('MCP'));
    await page.screenshot({ path: path.join(shots, 'guide-mcp.png') });
  });

  await step('Settings → Help links to the guide', async () => {
    await page.goto(`${BASE}/settings#help`);
    const link = page.getByRole('link', { name: /Platform guide:/ });
    await link.waitFor({ timeout: 20_000 });
    if ((await link.getAttribute('href')) !== '/guide') throw new Error('wrong href');
  });

  await step('dark theme reads well', async () => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${BASE}/guide#5-connectors-using-creatorflow-from-other-tools`);
    await page.getByTestId('platform-guide').waitFor({ timeout: 20_000 });
    await page.screenshot({ path: path.join(shots, 'guide-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
  });

  await step('no horizontal page scroll at 390 px (tables scroll inside their box)', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/guide`);
    await page.getByTestId('platform-guide').waitFor({ timeout: 20_000 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`page scrolls sideways by ${over}px`);
    await page.getByText('On this page').first().waitFor();
    await page.screenshot({ path: path.join(shots, 'guide-mobile.png') });
  });

  await step('no page errors', async () => {
    if (errors.length) throw new Error(errors.join(' | '));
  });
} catch {
  // reported below
} finally {
  await browser.close();
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('❌'))) process.exit(1);
}
