/**
 * Settings → Appearance browser check: Light/Dark/System, a palette per mode, glass, pinned sidebar, font, UI scale
 * and Reset to default. Each choice must show on <html> at once and survive a reload (saved to the account).
 * Screenshots every palette in light and dark. Ends by resetting to defaults.
 * Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/appearance.mjs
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
const PALETTES = ['CreatorFlow', 'Studio', 'Canopy', 'Current', 'Hearth', 'Orchid'];

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

const attr = (n) => page.evaluate((k) => document.documentElement.getAttribute(k), n);
const waitAttr = (n, v) => page.waitForFunction(([k, val]) => document.documentElement.getAttribute(k) === val, [n, v]);
const group = (name) => page.getByRole('radiogroup', { name, exact: true });
const pick = (g, label) => group(g).getByRole('radio', { name: new RegExp(label) }).click();
const reloadSettings = async () => { await page.reload(); await group('Theme').waitFor(); };

try {
  await step('sign in and open Settings → Appearance', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
    await page.goto(`${BASE}/settings#appearance`);
    await group('Theme').waitFor();
  });

  for (const mode of ['light', 'dark']) {
    await step(`every ${mode} palette applies and passes a screenshot`, async () => {
      await pick('Theme', mode === 'light' ? 'Light' : 'Dark');
      await waitAttr('data-theme', mode);
      for (const p of PALETTES) {
        await pick(`${mode} palette`, p);
        await waitAttr('data-palette', p.toLowerCase());
        await page.screenshot({ path: path.join(shots, `appearance-${mode}-${p.toLowerCase()}.png`) });
      }
    });
  }

  await step('glass, pinned sidebar, Inter and 110% apply at once', async () => {
    await pick('dark palette', 'Orchid');
    await page.getByRole('switch', { name: 'Glass mode' }).click();
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-glass'));
    await page.getByRole('switch', { name: "Don't collapse the sidebar" }).click();
    await page.getByRole('button', { name: /Collapse sidebar/ }).waitFor({ state: 'detached' });
    await pick('Font', 'Inter');
    await waitAttr('data-font', 'inter');
    await pick('UI scale', '110%');
    await waitAttr('data-scale', '110');
    const fs = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    if (fs !== '17.6px') throw new Error(`root font-size ${fs}, expected 17.6px`);
    await page.waitForLoadState('networkidle');
  });
  await page.screenshot({ path: path.join(shots, 'appearance-glass-dark.png'), fullPage: true });

  await step('choices survive a reload (no flash: set before hydration)', async () => {
    await reloadSettings();
    for (const [k, v] of [['data-theme', 'dark'], ['data-palette', 'orchid'], ['data-font', 'inter'], ['data-scale', '110'], ['data-glass', '']]) {
      if ((await attr(k)) !== v) throw new Error(`${k} = ${await attr(k)} after reload, expected ${v}`);
    }
    if ((await group('UI scale').getByRole('radio', { checked: true }).textContent()) !== '110%') throw new Error('UI scale not saved');
  });

  await step('System follows the device and switches live', async () => {
    await page.emulateMedia({ colorScheme: 'light' });
    await pick('Theme', 'System');
    await waitAttr('data-theme', 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await waitAttr('data-theme', 'dark');
  });

  await step('the header toggle cycles Light → Dark → System', async () => {
    const btn = page.getByRole('button', { name: /^Theme:/ });
    await btn.click(); await waitAttr('data-theme', 'light');
    await btn.click(); await waitAttr('data-theme', 'dark');
    await btn.click(); await page.getByRole('button', { name: /^Theme: system/ }).waitFor();
  });

  await step('the arrow keys move through a radio group', async () => {
    await group('Font').getByRole('radio', { checked: true }).focus();
    await page.keyboard.press('ArrowRight');
    await waitAttr('data-font', 'system');
  });

  await step('Reset to default restores everything', async () => {
    await page.getByRole('button', { name: 'Reset to default' }).click();
    await waitAttr('data-palette', 'creatorflow');
    await waitAttr('data-scale', '100');
    await waitAttr('data-font', 'geist');
    if (await attr('data-glass') !== null) throw new Error('glass still on');
    await page.getByRole('button', { name: /Collapse sidebar/ }).waitFor();
    await page.waitForLoadState('networkidle');
    await reloadSettings();
    if ((await attr('data-palette')) !== 'creatorflow') throw new Error('reset not saved');
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'appearance-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  const relevantErrors = consoleErrors.filter((e) => !/401|Unauthorized|status of 4\d\d/.test(e));
  if (relevantErrors.length) console.log(`console errors:\n  ${relevantErrors.join('\n  ')}`);
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
