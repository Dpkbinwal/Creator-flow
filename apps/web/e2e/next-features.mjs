/**
 * docs/38 browser check: every new page loads in light and dark at 1440 px and at 390 px without
 * horizontal scroll or an error screen, and Create chat runs prompt → plan → Make it in the real app.
 * Needs the worktree stack running (backend :4300, web :3300) and the seeded admin in the root .env.
 *   node e2e/next-features.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.WEB_URL ?? 'http://localhost:3300';
const shots = path.join(here, 'screenshots', 'next-features');
fs.mkdirSync(shots, { recursive: true });
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`OK   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split('\n')[0]}`); }
};

async function setThemeTo(page, want) {
  const btn = page.getByRole('button', { name: /^Theme:/ });
  for (let i = 0; i < 3; i++) {
    const label = (await btn.getAttribute('aria-label')) ?? '';
    if (label.startsWith(`Theme: ${want}`)) return;
    await btn.click();
    await page.waitForTimeout(150);
  }
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(`${page.url()} :: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) pageErrors.push(`${page.url()} :: ${m.text().slice(0, 200)}`); });

async function check(route, name) {
  for (const theme of ['Light', 'Dark']) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}${route}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.getByRole('button', { name: /^Theme:/ }).waitFor({ timeout: 60000 });
    await setThemeTo(page, theme);
    await page.waitForTimeout(2500);
    const body = await page.locator('body').innerText();
    if (/Application error|Something went wrong|Unhandled Runtime Error/i.test(body)) throw new Error(`error screen on ${route} (${theme})`);
    await page.screenshot({ path: path.join(shots, `${name}-${theme.toLowerCase()}-1440.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}${route}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2500);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: path.join(shots, `${name}-dark-390.png`), fullPage: true });
  if (over > 1) throw new Error(`horizontal scroll ${over}px at 390 on ${route}`);
}

let videoUrl = null;
try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor({ timeout: 90000 });
  });

  await step('Create chat: prompt → plan → Make it', async () => {
    await page.goto(`${BASE}/create`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const box = page.getByRole('textbox').first();
    await box.fill('A 30-second reel on 3 AI tools every café should use. Friendly English voice, for Instagram.');
    await box.press('Enter').catch(() => {});
    if (!/\/create\/[^/]+/.test(page.url())) {
      const send = page.getByRole('button', { name: /send|start|create|plan/i }).first();
      if (await send.isVisible().catch(() => false)) await send.click();
    }
    await page.waitForURL(/\/create\/[^/]+/, { timeout: 30000 });
    await page.getByRole('button', { name: /make it/i }).waitFor({ timeout: 90000 });
    await page.getByRole('button', { name: /make it/i }).click();
    await page.waitForTimeout(4000);
    await page.screenshot({ path: path.join(shots, 'create-flow-1440.png'), fullPage: true });
    const link = page.locator('a[href*="/videos/"]').first();
    if (await link.count()) videoUrl = await link.getAttribute('href');
  });

  const pages = [
    ['/create', 'create'], ['/clips', 'clips'], ['/ads', 'ads'], ['/dub', 'dub'],
    ['/calendar?view=autopilot', 'autopilot'], ['/radar', 'radar'], ['/inbox', 'inbox'], ['/settings', 'settings'],
    ['/stories', 'stories'], ['/stories/new', 'story-new'], ['/media', 'media'], ['/', 'home'],
  ];
  for (const [route, name] of pages) await step(`page ${route}`, () => check(route, name));

  // "What do you want to make?" follows the All · Shorts · Story · Audio switch (header button → picker → tool).
  await step('start picker follows the mode', async () => {
    for (const [theme, w, h] of [['Light', 1440, 900], ['Dark', 1440, 900], ['Dark', 390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.getByRole('button', { name: /^Theme:/ }).waitFor({ timeout: 60000 });
      await setThemeTo(page, theme);
      await page.getByRole('button', { name: /New automation/ }).first().click();
      const dlg = page.getByRole('dialog');
      await dlg.getByText('What do you want to make?').waitFor({ timeout: 15000 });
      const expect = { all: ['start-flow', 'start-clips', 'start-story', 'start-dub'], shorts: ['start-ads', 'start-radar', 'start-dub'], story: ['start-story', 'start-dub'] };
      const absent = { shorts: ['start-story'], story: ['start-clips', 'start-flow'] };
      for (const m of ['all', 'shorts', 'story', 'audio']) {
        await dlg.getByTestId(`start-mode-${m}`).click();
        await page.waitForTimeout(300);
        for (const id of expect[m] ?? []) if (!(await dlg.getByTestId(id).isVisible())) throw new Error(`${id} missing in ${m}`);
        for (const id of absent[m] ?? []) if (await dlg.getByTestId(id).count()) throw new Error(`${id} should be hidden in ${m}`);
        if (m === 'audio' && !(await dlg.getByText(/coming next/).isVisible())) throw new Error('audio soon note missing');
        if (m !== 'audio') await page.screenshot({ path: path.join(shots, `start-picker-${m}-${theme.toLowerCase()}-${w}.png`) });
      }
      await dlg.getByTestId('start-mode-all').click();
    }
    await page.getByRole('dialog').getByTestId('start-clips').click();
    await page.waitForURL(/\/clips/, { timeout: 30000 });
    await page.getByRole('button', { name: /New automation/ }).first().click();
    await page.getByRole('dialog').getByTestId('start-flow').click();
    await page.getByRole('dialog').getByText('Choose project').waitFor({ timeout: 15000 });
    await page.getByRole('dialog').getByRole('button', { name: 'Back' }).click();
    await page.getByRole('dialog').getByText('What do you want to make?').waitFor({ timeout: 15000 });
    await page.keyboard.press('Escape');
  });

  await step('client page with report builder', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}/clients`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const a = page.locator('a[href*="/clients/"]:not([href$="/clients/new"])').first();
    await a.waitFor({ timeout: 20000 }).catch(() => {});
    if (!(await a.count())) throw new Error('no client to open');
    const href = await a.getAttribute('href');
    await check(href, 'client');
  });

  if (videoUrl) {
    const base = videoUrl.replace(/\/(script|story|voice|video|overview|hooks|dub)?$/, '');
    await step('video Hook lab tab', () => check(`${base}/hooks`, 'hooklab'));
    await step('video Dub tab', () => check(`${base}/dub`, 'dubtab'));
  } else results.push('SKIP video tabs: no video link found after Make it');
} finally {
  console.log(results.join('\n'));
  console.log(`page errors: ${pageErrors.length}`);
  for (const e of [...new Set(pageErrors)].slice(0, 25)) console.log('  ' + e);
  await browser.close();
}
