/**
 * Phase 3 browser check of AI models (docs/10, FR-AI-01..06, FR-BUD-01), driven like an admin:
 * open AI models → simulation banner → switch preset to All Cloud and back to Hybrid → replace a key and see only
 * its mask (input cleared) → test a key → break Gemini Flash in the simulation lab and watch its health change,
 * then heal it → the budget shows a cap → edit and save the per-run cap (then restore it).
 * Needs backend (:4000, simulation mode on) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/ai-settings.mjs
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
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
// Applying a preset over customized routes asks for confirmation; accept it like a user would.
page.on('dialog', (d) => d.accept());
const HEALTH_WAIT = { timeout: 45_000 }; // health refreshes every 30 s; the fault response usually updates it at once

const presetRadio = (name) => page.getByRole('radiogroup', { name: 'Run mode preset' }).getByRole('radio', { name: new RegExp(`^${name}`) });
const checkedPreset = (name) => page.locator('[role=radiogroup][aria-label="Run mode preset"] [role=radio][aria-checked=true]', { hasText: name });
const provider = (label) => page.getByRole('group', { name: label, exact: true });
const maskOf = (k) => (k.length <= 12 ? `${k.slice(0, 2)}…${k.slice(-2)}` : `${k.slice(0, 4)}…${k.slice(-4)}`);

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('open AI models from the sidebar', async () => {
    await page.getByRole('link', { name: 'AI Model Settings', exact: true }).click();
    await page.getByRole('heading', { name: 'AI models', level: 1 }).waitFor();
    await page.getByRole('group', { name: 'Text route' }).waitFor();
    await provider('Gemini Flash').waitFor();
  });

  await step('the simulation banner is visible', async () => {
    await page.getByRole('note', { name: 'Simulation mode' }).getByText('no real AI calls are made').waitFor();
  });
  await page.screenshot({ path: path.join(shots, 'ai-1-models-light.png'), fullPage: true });

  await step('switch the preset to All Cloud (routes follow), then back to Hybrid', async () => {
    await presetRadio('All Cloud').click();
    await checkedPreset('All Cloud').waitFor();
    await page.getByRole('list', { name: 'Images fallback order' }).getByText('fal · FLUX schnell').waitFor();
    await page.getByRole('list', { name: 'Captions fallback order' }).getByText('Groq Whisper').waitFor();
    await presetRadio('Hybrid').click();
    await checkedPreset('Hybrid').waitFor();
    await page.getByRole('list', { name: 'Images fallback order' }).getByText('ComfyUI · FLUX.1-schnell').waitFor();
    await page.getByRole('list', { name: 'Captions fallback order' }).getByText('whisper.cpp').waitFor();
  });

  // A dummy-looking key: simulation mode never calls the vendor with it.
  const newKey = `sim-e2e-${stamp}-${Math.random().toString(36).slice(2, 8)}`;
  await step('replace a key: only the mask is shown and the input is cleared', async () => {
    const groq = provider('Groq · Llama 3.3 70B');
    await groq.getByRole('button', { name: /^(Replace|Add) key$/ }).click();
    const input = groq.getByLabel('New key for Groq · Llama 3.3 70B');
    if ((await input.getAttribute('type')) !== 'password') throw new Error('key input is not a password field');
    await input.fill(newKey);
    await groq.getByRole('button', { name: 'Save key' }).click();
    await groq.getByText(`Only ${maskOf(newKey)} is ever shown again`).waitFor();
    await groq.locator('code', { hasText: maskOf(newKey) }).waitFor();
    if ((await page.content()).includes(newKey)) throw new Error('the full key is still in the page');
    await groq.getByRole('button', { name: 'Replace key' }).click();
    if ((await groq.getByLabel('New key for Groq · Llama 3.3 70B').inputValue()) !== '') throw new Error('key input was not cleared');
    await groq.getByRole('button', { name: 'Cancel' }).click();
  });

  await step('test a key → Connection OK', async () => {
    const fault = page.getByLabel('Fault for Gemini Flash');
    if ((await fault.inputValue()) !== 'none') await fault.selectOption('none'); // leftovers from an aborted run
    const gemini = provider('Gemini Flash');
    await gemini.getByRole('button', { name: 'Test', exact: true }).click();
    await gemini.getByText(/Connection OK · \d+ ms/).waitFor();
  });

  await step('simulation lab: Gemini Flash "down" shows in its health, then back to none', async () => {
    const fault = page.getByLabel('Fault for Gemini Flash');
    await fault.selectOption('down');
    const gemini = provider('Gemini Flash');
    await gemini.getByText(/Test fault: Down/).waitFor();
    await gemini.getByText(/^(Down|Circuit open)$/).first().waitFor(HEALTH_WAIT);
    await page.getByRole('list', { name: 'Text fallback order' }).getByText(/Skipped (while down|: circuit open)/).first().waitFor(HEALTH_WAIT);
    await page.locator('#providers').screenshot({ path: path.join(shots, 'ai-2-provider-down.png') });
    await fault.selectOption('none');
    await gemini.getByText(/Test fault:/).waitFor({ state: 'detached' });
    if ((await fault.inputValue()) !== 'none') throw new Error('fault did not reset');
  });

  await step('the budget card shows the workspace cap', async () => {
    await page.getByRole('link', { name: 'Budget & spend' }).click();
    await page.getByText(/spent of a \$\d+\.\d\d monthly cap/).waitFor();
    const cap = await page.getByLabel('Monthly workspace cap (USD)').inputValue();
    if (!(Number(cap) >= 0) || cap === '') throw new Error(`no workspace cap shown (${cap})`);
  });

  await step('edit the per-run cap and save it (then restore it)', async () => {
    const runCap = page.getByLabel('Per-run cap (USD)');
    const before = await runCap.inputValue();
    const next = String(Math.round((Number(before) + 1.5) * 100) / 100);
    await runCap.fill(next);
    await page.getByRole('button', { name: 'Save caps' }).click();
    await page.getByRole('status').filter({ hasText: /^Saved\.$/ }).waitFor();
    await page.reload();
    await page.getByLabel('Per-run cap (USD)').waitFor();
    if (Number(await page.getByLabel('Per-run cap (USD)').inputValue()) !== Number(next)) throw new Error('per-run cap did not persist');
    await page.locator('#budget').screenshot({ path: path.join(shots, 'ai-3-budget-light.png') });
    await page.getByLabel('Per-run cap (USD)').fill(before);
    await page.getByRole('button', { name: 'Save caps' }).click();
    await page.getByRole('status').filter({ hasText: /^Saved\.$/ }).waitFor();
  });

  await step('dark theme renders the page', async () => {
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(shots, 'ai-4-models-dark.png'), fullPage: true });
  });

  await step('phone width has no horizontal scroll', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('heading', { name: 'AI models', level: 1 }).waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await page.screenshot({ path: path.join(shots, 'ai-5-models-phone-dark.png'), fullPage: true });
    if (overflow > 1) throw new Error(`page is ${overflow}px wider than the screen`);
  });
  await page.getByRole('button', { name: 'Menu' }).click().catch(() => {});
  await setThemeTo(page, 'system').catch(() => {});
} catch {
  await page.screenshot({ path: path.join(shots, 'ai-settings-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  const relevantErrors = consoleErrors.filter((e) => !/401|Unauthorized|status of 4\d\d/.test(e));
  if (relevantErrors.length) console.log(`console errors:\n  ${relevantErrors.join('\n  ')}`);
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
