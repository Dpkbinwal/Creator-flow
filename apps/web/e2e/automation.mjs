/**
 * Phase 2 browser check of the Automation Studio, driven like a user:
 * start a full run with a simulated scene-5 failure → pick a niche → see scene 5 fail →
 * retry just that scene → approve → run completes; live updates arrive without reloading.
 * Needs backend (:4000, ideally FAKE_SPEED=0.1) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/automation.mjs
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
const stamp = Date.now().toString(36);
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const T = { timeout: 600_000 }; // runs now render real video after the voice-over

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  const title = `Automation demo ${stamp}`;
  await step('create a client and project', async () => {
    await page.goto(`${BASE}/clients`);
    await page.getByRole('button', { name: 'New client' }).first().click();
    await page.getByLabel('Name').fill(`Studio Client ${stamp}`);
    await page.getByRole('button', { name: 'YouTube' }).click();
    await page.getByRole('button', { name: 'Create client' }).click();
    await page.getByRole('heading', { name: `Studio Client ${stamp}` }).waitFor();
    await page.goto(`${BASE}/projects`);
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByRole('dialog').getByLabel('Client').selectOption({ label: `Studio Client ${stamp}` });
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('heading', { name: title }).waitFor();
  });

  await step('start a full run with a simulated scene-5 failure', async () => {
    await page.getByRole('link', { name: 'New run' }).click();
    await page.getByRole('radiogroup', { name: 'Template' }).locator('input[value="full"]').check({ force: true });
    await page.getByLabel(/Simulate a failure on scene 5/).check({ force: true });
    await page.getByRole('button', { name: 'Start automation' }).click();
    await page.waitForURL(/\/runs\/[0-9a-f-]{36}$/);
  });

  await step('the run pauses at the niche gate with 10 choices (live, no reload)', async () => {
    await page.getByText('Pick a niche').first().waitFor(T);
    if ((await page.getByRole('group', { name: 'Niche choices' }).getByRole('button').count()) < 10) throw new Error('fewer than 10 niches shown');
  });
  await page.screenshot({ path: path.join(shots, '4-studio-niche-gate.png'), fullPage: true });

  await step('pick a niche; the pipeline continues and scene 5 fails', async () => {
    await page.getByRole('group', { name: 'Niche choices' }).getByRole('button').nth(2).click();
    await page.getByRole('button', { name: 'Use this niche' }).click();
    await page.getByText('AI video generation failed').first().waitFor(T);
    await page.getByText(/Scene 5/).first().waitFor();
  });
  await page.screenshot({ path: path.join(shots, '5-studio-scene-failed.png'), fullPage: true });

  await step('retry only scene 5 from its chip; run reaches client approval', async () => {
    await page.getByRole('button', { name: '↻ 5' }).click();
    await page.getByText('Waiting for client approval').first().waitFor(T);
  });

  await step('approve (internal) and the run completes', async () => {
    await page.getByRole('button', { name: /Approve on the client's behalf/ }).click();
    await page.locator('span', { hasText: /^Completed$/ }).first().waitFor(T);
    await page.getByText('13 / 13 steps').first().waitFor();
  });
  await page.screenshot({ path: path.join(shots, '6-studio-completed.png'), fullPage: true });

  await step('the run log recorded the failure and the retry', async () => {
    await page.getByText(/scene 5: Simulated content-policy rejection/i).first().waitFor();
    await page.getByText(/Retrying AI video generation: scene 5/).first().waitFor();
  });

  await step('the run appears under Automation', async () => {
    await page.getByRole('link', { name: 'Automation Studio', exact: true }).click();
    await page.getByText(title).first().waitFor();
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'automation-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
