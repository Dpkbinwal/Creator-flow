/**
 * Phase 4 browser check of the content studios, driven like a user:
 * create a client + project → "Script + voiceover only" run → pick a niche at the gate → run completes →
 * Niche Discovery, Content Research, Script Studio (edit hook, save v2, compare v1/v2, restore v1),
 * Voice Studio (audio + word highlighting, save a project voice, preview) → a "Bring your own topic" run
 * (it has a storyboard) → Storyboard Studio (edit one scene's duration). Screenshots: light, dark, phone.
 * Needs backend (:4000, ideally FAKE_SPEED=0.1) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/content.mjs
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
const soft = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`⚠️  ${name} (not blocking): ${e.message.split('\n')[0]}`); }
};

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
page.on('dialog', (d) => d.accept()); // confirm() for Restore
const T = { timeout: 600_000 }; // runs now render real video after the voice-over
const shot = (name) => page.screenshot({ path: path.join(shots, name), fullPage: true });
const noHorizontalScroll = async (where) => {
  const ok = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  if (!ok) throw new Error(`${where} scrolls horizontally at phone width`);
};
let projectUrl = '';

async function runToCompletion({ template, topic, approve }) {
  await page.goto(`${projectUrl}/automation`);
  await page.getByRole('radiogroup', { name: 'Template' }).locator(`input[value="${template}"]`).check({ force: true });
  if (topic) { await page.getByLabel(/^Topic/).fill(topic); await page.getByLabel('Target length (seconds)').fill('15'); }
  await page.getByRole('button', { name: 'Start automation' }).click();
  await page.waitForURL(/\/runs\/[0-9a-f-]{36}$/);
  if (template !== 'topic') {
    await page.getByText('Pick a niche').first().waitFor(T);
    await page.getByRole('group', { name: 'Niche choices' }).getByRole('button').nth(1).click();
    await page.getByRole('button', { name: 'Use this niche' }).click();
  }
  if (approve) {
    await page.getByText('Waiting for client approval').first().waitFor(T);
    await page.getByRole('button', { name: /Approve on the client's behalf/ }).click();
  }
  await page.locator('span', { hasText: /^Completed$/ }).first().waitFor(T);
}

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  const title = `Content demo ${stamp}`;
  await step('create a client and project; the project shows its content steps', async () => {
    await page.goto(`${BASE}/clients`);
    await page.getByRole('button', { name: 'New client' }).first().click();
    await page.getByLabel('Name').fill(`Content Client ${stamp}`);
    await page.getByRole('button', { name: 'YouTube' }).click();
    await page.getByRole('button', { name: 'Create client' }).click();
    await page.getByRole('heading', { name: `Content Client ${stamp}` }).waitFor();
    await page.goto(`${BASE}/projects`);
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByRole('dialog').getByLabel('Client').selectOption({ label: `Content Client ${stamp}` });
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('heading', { name: title }).waitFor();
    projectUrl = page.url().replace(/\/$/, '');
    const content = page.getByRole('list', { name: 'Project content' });
    for (const tab of ['Niche', 'Research', 'Script', 'Storyboard', 'Voice']) await content.getByRole('link', { name: new RegExp(`^${tab}`) }).waitFor();
  });

  await step('a page with nothing generated explains it and offers to start a run', async () => {
    await page.goto(`${projectUrl}/script`);
    await page.getByText('No script yet').waitFor();
    await page.getByRole('link', { name: 'Start a run' }).waitFor();
  });

  await step('"Script + voiceover only" run: pick a niche at the gate, run completes', async () => {
    await runToCompletion({ template: 'scriptvoice' });
    await page.getByRole('link', { name: 'Open in Voice Studio' }).waitFor(); // inspector follows the last finished step
  });

  await step('Niche Discovery: 10 scored niches, the picked one marked, sort works', async () => {
    await page.goto(`${projectUrl}/niche`);
    await page.getByRole('heading', { name: 'Niche Discovery', level: 1 }).waitFor();
    const cards = page.getByRole('list', { name: 'Niches' }).getByRole('listitem');
    await cards.first().waitFor();
    if ((await cards.count()) !== 10) throw new Error(`expected 10 niches, got ${await cards.count()}`);
    await page.getByRole('note', { name: 'Picked niche' }).waitFor();
    await page.getByRole('list', { name: 'Niches' }).getByText('Picked', { exact: true }).waitFor();
    await page.getByRole('radio', { name: 'Lowest competition' }).click();
    if ((await cards.count()) !== 10) throw new Error('sorting changed the number of niches');
  });
  await shot('content-1-niche-light.png');

  await step('Content Research: 10 ideas, one in use', async () => {
    await page.getByRole('navigation', { name: 'Project content' }).getByRole('link', { name: /^Research/ }).click();
    await page.getByRole('heading', { name: 'Content Research', level: 1 }).waitFor();
    const ideas = page.getByRole('list', { name: 'Ideas' }).getByRole('listitem');
    await ideas.first().waitFor();
    if ((await ideas.count()) !== 10) throw new Error(`expected 10 ideas, got ${await ideas.count()}`);
    await page.getByText(/^In use · (auto|you)$/).waitFor();
  });
  await shot('content-2-research-light.png');

  let originalHook = '';
  const newHook = `E2E hook ${stamp}: three tools, ten saved hours`;
  await step('Script Studio: real script with checks; edit the hook and save a new version', async () => {
    await page.getByRole('navigation', { name: 'Project content' }).getByRole('link', { name: /^Script/ }).click();
    await page.getByRole('heading', { name: 'Script Studio', level: 1 }).waitFor();
    const hook = page.getByLabel('Hook', { exact: true });
    originalHook = await hook.inputValue();
    if (originalHook.trim().length < 3) throw new Error('hook is empty');
    if ((await page.getByLabel('Body', { exact: true }).inputValue()).trim().length < 10) throw new Error('body is empty');
    await page.getByRole('meter', { name: 'Estimated length' }).waitFor();
    await page.getByLabel('Scene 1 caption').waitFor();
    await hook.fill(newHook);
    await page.getByText('Unsaved changes. Saving makes a new version; nothing is overwritten.').waitFor();
    await page.getByRole('button', { name: 'Save as new version' }).click();
    await page.getByRole('note', { name: 'Saved' }).getByText(/Saved as version 2\./).waitFor();
  });
  await shot('content-3-script-light.png');

  await step('compare v1 → v2 shows the hook change', async () => {
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Compare script versions/ });
    await dialog.waitFor();
    await dialog.locator('ins').filter({ hasText: 'E2E' }).first().waitFor();
    await dialog.getByText(/section(s)? changed/).waitFor();
    await dialog.screenshot({ path: path.join(shots, 'content-4-compare.png') });
    await dialog.getByRole('button', { name: 'Close' }).first().click();
  });

  await step('restore v1 (as version 3); the old hook is back', async () => {
    await page.getByRole('button', { name: 'Restore version 1' }).click();
    await page.getByRole('note', { name: 'Saved' }).getByText(/Restored version 1 as version 3\./).waitFor();
    const hook = await page.getByLabel('Hook', { exact: true }).inputValue();
    if (hook !== originalHook) throw new Error('restored hook differs from v1');
    await page.getByRole('list', { name: 'Script versions' }).getByText('v3', { exact: true }).waitFor();
  });

  await step('Storyboard: none for a Script + voiceover run, with an explanation', async () => {
    await page.goto(`${projectUrl}/storyboard`);
    await page.getByText('No storyboard yet').waitFor();
  });

  await step('Voice Studio: the voice-over has audio and word-by-word highlighting', async () => {
    await page.goto(`${projectUrl}/voice`);
    await page.getByRole('heading', { name: 'Voice Studio', level: 1 }).waitFor();
    await page.getByRole('slider', { name: 'Voice-over position' }).waitFor();
    const src = await page.locator('audio[src]').first().getAttribute('src');
    if (!src) throw new Error('the audio element has no src');
    const words = page.locator('[data-word]');
    if ((await words.count()) < 5) throw new Error('no word timings shown');
    await words.nth(3).click();
    await page.locator('[data-word][aria-current="true"]').first().waitFor();
    const lit = await page.locator('[data-word][aria-current="true"]').getAttribute('data-index');
    if (lit !== '3') throw new Error(`clicking word 4 highlighted word ${Number(lit) + 1}`);
  });
  await soft('Voice Studio: playback moves the highlight', async () => {
    await page.getByRole('button', { name: 'Play voice-over' }).click();
    await page.waitForFunction(() => Number(document.querySelector('[data-word][aria-current="true"]')?.getAttribute('data-index') ?? 0) > 3, null, { timeout: 8000 });
    await page.getByRole('button', { name: 'Pause voice-over' }).click();
  });
  await step('Voice Studio: save a different project voice', async () => {
    await page.getByRole('radio', { name: /^Bella/ }).check({ force: true });
    await page.getByRole('button', { name: 'Save as project voice' }).click();
    await page.getByText(/Saved\. The next voice-over uses Bella/).waitFor();
  });
  await soft('Voice Studio: preview a sentence', async () => {
    await page.getByRole('button', { name: /^Preview / }).click();
    await page.locator('audio[aria-label^="Preview of"]').waitFor({ timeout: 90_000 });
  });
  await shot('content-5-voice-light.png');

  await step('"Bring your own topic" run with a topic: storyboard is made', async () => {
    await runToCompletion({ template: 'topic', topic: `Three AI tools that save café owners ten hours a week (${stamp})`, approve: true });
  });

  await step('Storyboard Studio: scene cards, then edit one scene duration', async () => {
    await page.goto(`${projectUrl}/storyboard`);
    await page.getByRole('heading', { name: 'Storyboard Studio', level: 1 }).waitFor();
    const scenes = page.getByRole('list', { name: 'Scenes' }).getByRole('listitem');
    await scenes.first().waitFor();
    if ((await scenes.count()) < 3) throw new Error('fewer than 3 scenes');
    await page.getByText(/Scenes add up to the script length|than the script; adjust durations/).waitFor();
    await page.getByRole('button', { name: 'Edit scene 1' }).click();
    const form = page.getByRole('form', { name: 'Edit scene 1' });
    const dur = form.getByLabel('Duration (seconds)');
    const next = (Math.round((Number(await dur.inputValue()) + 0.5) * 10) / 10).toString();
    await dur.fill(next);
    await form.getByRole('button', { name: 'Save scene' }).click();
    await page.getByText(/Scene 1 saved\. Storyboard v\d+\./).waitFor();
    await page.locator('#scene-1').getByText(`${Number(next).toFixed(Number(next) % 1 ? 1 : 0)} s`, { exact: true }).waitFor();
  });
  await shot('content-6-storyboard-light.png');

  await step('dark theme', async () => {
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' || getComputedStyle(document.body).backgroundColor !== 'rgb(250, 250, 250)');
    await shot('content-7-storyboard-dark.png');
    await page.goto(`${projectUrl}/script`);
    await page.getByLabel('Hook', { exact: true }).waitFor();
    await shot('content-8-script-dark.png');
    await page.goto(`${projectUrl}/voice`);
    await page.getByRole('slider', { name: 'Voice-over position' }).waitFor();
    await shot('content-9-voice-dark.png');
    await setThemeTo(page, 'system');
  });

  await step('phone width: no horizontal scroll on the studios', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [slug, ready, file] of [
      ['script', () => page.getByLabel('Hook', { exact: true }).waitFor(), 'content-10-script-phone.png'],
      ['storyboard', () => page.getByRole('list', { name: 'Scenes' }).waitFor(), 'content-11-storyboard-phone.png'],
      ['voice', () => page.getByRole('slider', { name: 'Voice-over position' }).waitFor(), 'content-12-voice-phone.png'],
      ['niche', () => page.getByRole('list', { name: 'Niches' }).waitFor(), null],
      ['research', () => page.getByRole('list', { name: 'Ideas' }).waitFor(), null],
    ]) {
      await page.goto(`${projectUrl}/${slug}`);
      await ready();
      await noHorizontalScroll(slug);
      if (file) await shot(file);
    }
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'content-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
