// The home dashboard's mode switch (All · Shorts · Story · Audio) in a real browser: each mode changes the hero, the
// pipeline strip, the tile labels and the recent projects; Audio shows — and a disabled button; arrow keys move the
// choice; the choice survives a reload; no overflow at 390 px. Screenshots go to e2e/screenshots/home-modes.
//   node e2e/home-modes.mjs   (BASE defaults to WEB_URL from the root .env)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.BASE ?? process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.env.SHOTS ?? path.resolve(here, 'screenshots/home-modes');
fs.mkdirSync(OUT, { recursive: true });
const errors = [];
const results = {};
const check = (name, ok, detail = '') => { results[name] = ok ? 'ok' : `FAIL ${detail}`; };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
let signedIn = false;
page.on('console', (m) => { if (signedIn && m.type() === 'error' && !/favicon|WebSocket|socket\.io/i.test(m.text())) errors.push(`console: ${m.text()}`); });
const shot = (name, full = false) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });

await page.goto(`${BASE}/login`);
await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
await page.getByRole('button', { name: /sign in|log in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
signedIn = true;
await page.evaluate(() => localStorage.removeItem('cf:homeMode'));

const sw = page.getByRole('radiogroup', { name: 'Dashboard mode' });
const radio = (name) => sw.getByRole('radio', { name: new RegExp(`^${name}`) });
const tileLabel = (text) => page.locator('section p', { hasText: new RegExp(`^${text}$`) });
// Wait until the tiles hold numbers and the lists have loaded (the live socket keeps the network busy).
const settle = async (label) => {
  await page.waitForFunction((l) => [...document.querySelectorAll('section p')].some((p) => p.textContent === l && p.nextElementSibling && p.nextElementSibling.textContent.trim() !== '—'), label, { timeout: 15000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.animate-pulse.rounded-ctl, [class*="Skeleton"]'), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
};
const recentKinds = () => page.locator('h2:text-matches("^Recent")').locator('xpath=ancestor::div[contains(@class,"overflow-hidden")][1]').locator('[data-kind]').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));

await page.goto(`${BASE}/`);
await sw.waitFor();
await settle('Total projects');
check('default is All', (await radio('All').getAttribute('aria-checked')) === 'true');
check('All keeps the old labels', (await tileLabel('Total projects').count()) === 1 && (await tileLabel('Videos generated').count()) === 1);
check('All CTA', await page.getByRole('button', { name: 'Start new automation' }).isVisible());
const allKinds = await recentKinds();
results['recent kinds (All)'] = allKinds.join(',') || '(none)';
await shot('1-all');

await radio('Shorts').click();
await settle('Shorts projects');
check('Shorts CTA', await page.getByRole('button', { name: 'Start new short' }).isVisible());
check('Shorts label', (await tileLabel('Shorts projects').count()) === 1);
check('Shorts recent only shorts', (await recentKinds()).every((k) => k === 'shorts'));
await shot('2-shorts');

await radio('Story').click();
await settle('Stories');
check('Story CTA links to new story', (await page.getByRole('link', { name: 'Start new story' }).getAttribute('href')) === '/stories/new');
check('Story blurb', (await page.getByTestId('mode-blurb').innerText()).includes('16:9 stories'));
check('Story pipeline', await page.getByRole('list', { name: 'Story pipeline steps' }).getByText('Join').isVisible());
check('Story label', (await tileLabel('Stories').count()) === 1);
const storyKinds = await recentKinds();
check('Story recent only stories', storyKinds.every((k) => k === 'story'), storyKinds.join(','));
results['recent kinds (Story)'] = storyKinds.join(',') || '(none)';
check('workspace-wide tiles say so', (await tileLabel('AI spend this month · all modes').count()) === 1);
const storyTotal = await tileLabel('Stories').locator('xpath=following-sibling::p[1]').innerText();
results['Stories tile'] = storyTotal;
await shot('3-story');
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
await page.waitForTimeout(700);
await shot('3-story-dark');
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));

// Keyboard: arrow right from Story chooses Audio and moves focus.
await radio('Story').focus();
await page.keyboard.press('ArrowRight');
check('arrow key chooses Audio', (await radio('Audio').getAttribute('aria-checked')) === 'true');
check('focus follows', await radio('Audio').evaluate((el) => el === document.activeElement));
check('Audio CTA disabled', await page.getByRole('button', { name: 'Coming soon' }).isDisabled());
check('Audio tiles show —', (await tileLabel('Audio projects').locator('xpath=following-sibling::p[1]').innerText()).trim() === '—');
await shot('4-audio');
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
await page.waitForTimeout(700);
await shot('4-audio-dark');
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));

// Remembered across a reload.
await radio('Story').click();
await page.reload();
await sw.waitFor();
await page.waitForFunction(() => document.querySelector('[role=radio][data-mode=story]')?.getAttribute('aria-checked') === 'true', null, { timeout: 5000 }).then(() => check('remembered after reload', true), () => check('remembered after reload', false));

// Projects page shows the kind marks.
await page.goto(`${BASE}/projects`);
await page.locator('[data-kind]').first().waitFor({ timeout: 15000 }).catch(() => {});
results['marks on /projects'] = await page.locator('[data-kind]').count();

// Phone width: no sideways scroll, the switch fits.
await page.setViewportSize({ width: 390, height: 860 });
await page.goto(`${BASE}/`);
await sw.waitFor();
await settle('Stories');
const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no overflow at 390', over <= 0, `${over}px`);
const box = await sw.boundingBox();
check('switch fits at 390', box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
const cut = await sw.locator('[role=radio] span.truncate').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
check('no label cut at 390', cut.length === 0, cut.join(','));
await shot('5-mobile-story', true);

await page.evaluate(() => localStorage.removeItem('cf:homeMode'));
await browser.close();
console.log(JSON.stringify({ results, errors }, null, 2));
const failed = Object.values(results).some((v) => typeof v === 'string' && v.startsWith('FAIL')) || errors.length;
process.exit(failed ? 1 : 0);
