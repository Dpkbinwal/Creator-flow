/**
 * G1 browser check (docs/22): FR-AI-07 editable prices and FR-MOT-02 the project's Motion HTML writer, driven like an
 * admin: AI models → Claude Haiku "Edit price" → save $1 / $5 → "Custom" badge + catalog line → phone width and dark
 * theme → reset to catalog; then a project → choose Claude Opus 5.5 as Motion writer → saved → back to the default.
 * Leaves the workspace as it found it. Needs backend (:4000) + web and the seeded admin in the root .env.
 *   WEB_URL=http://localhost:3005 node e2e/g1.mjs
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
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(e.message));
const failedResponses = [];
page.on('response', (r) => r.status() >= 400 && failedResponses.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`));
const provider = (label) => page.getByRole('group', { name: label, exact: true });
const api = (p, init) => page.evaluate(async ([p, init]) => {
  // The app keeps its CSRF token in memory; /me hands it out for this session.
  const csrf = (await (await fetch('/api/v1/me')).json()).csrfToken;
  const r = await fetch(`/api/v1${p}`, { ...init, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, ...(init?.headers ?? {}) } });
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
}, [p, init]);

let projectId = null;
try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('AI models: Claude Haiku shows its catalog price and an "Edit price" action', async () => {
    await page.goto(`${BASE}/ai`);
    await page.getByRole('heading', { name: 'AI models', level: 1 }).waitFor();
    const haiku = provider('Claude Haiku 5.5');
    await haiku.waitFor();
    // Start clean if an earlier run was interrupted.
    if (await haiku.getByText('Custom', { exact: true }).count()) await api('/ai/providers/claude-haiku-5-5/override', { method: 'DELETE' });
    await page.reload();
    await provider('Claude Haiku 5.5').getByRole('button', { name: 'Edit price' }).waitFor();
  });

  await step('edit the price: $1 in / $5 out per 1M tokens → "Custom" with the catalog shown', async () => {
    const haiku = provider('Claude Haiku 5.5');
    await haiku.getByRole('button', { name: 'Edit price' }).click();
    const form = page.getByRole('form', { name: 'Price for Claude Haiku 5.5' });
    await form.getByLabel('Input, $ per 1M tokens').fill('1');
    await form.getByLabel('Output, $ per 1M tokens').fill('5');
    await form.getByRole('button', { name: 'Save price' }).click();
    await form.waitFor({ state: 'detached' });
    await haiku.getByText('Custom', { exact: true }).waitFor();
    await haiku.getByText(/^Catalog:/).waitFor();
    await haiku.getByText(/\$1\b.*\$5\b.*per 1M tokens/).first().waitFor();
  });
  await provider('Claude Haiku 5.5').screenshot({ path: path.join(shots, 'g1-1-custom-price.png') });

  await step('a bad value is refused in the form, not sent', async () => {
    const haiku = provider('Claude Haiku 5.5');
    await haiku.getByRole('button', { name: 'Edit price' }).click();
    const form = page.getByRole('form', { name: 'Price for Claude Haiku 5.5' });
    await form.getByLabel('Input, $ per 1M tokens').fill('abc');
    await form.getByRole('button', { name: 'Save price' }).click();
    await form.getByRole('alert').getByText(/Enter both token prices/).waitFor();
  });

  await step('dark theme and phone width keep the editor readable', async () => {
    // The app applies the user's saved theme via data-theme; set it for this page only (the saved preference is untouched).
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('form', { name: 'Price for Claude Haiku 5.5' }).scrollIntoViewIfNeeded();
    await page.getByRole('form', { name: 'Price for Claude Haiku 5.5' }).screenshot({ path: path.join(shots, 'g1-2-editor-dark-phone.png') });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) throw new Error(`page scrolls sideways by ${overflow}px at 390 px`);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await page.setViewportSize({ width: 1360, height: 900 });
  });

  await step('reset to catalog (confirmed) removes the badge', async () => {
    const form = page.getByRole('form', { name: 'Price for Claude Haiku 5.5' });
    await form.getByRole('button', { name: 'Reset to catalog' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reset', exact: true }).click();
    await form.waitFor({ state: 'detached' });
    await provider('Claude Haiku 5.5').getByText('Custom', { exact: true }).waitFor({ state: 'detached' });
  });

  await step('a project: choose Claude Opus 5.5 as the Motion HTML writer and save', async () => {
    const list = await api('/projects?limit=1');
    projectId = list.body?.items?.[0]?.id;
    if (!projectId) throw new Error('no project to edit (seed one first)');
    await page.goto(`${BASE}/projects/${projectId}`);
    const select = page.getByLabel('Motion HTML writer');
    await select.waitFor();
    if ((await select.inputValue()) !== '') throw new Error(`expected the workspace default, found ${await select.inputValue()}`);
    await select.selectOption('claude-opus-5-5');
    await page.getByRole('button', { name: 'Save project' }).click();
    await page.getByRole('status').getByText('Saved').waitFor();
    const p = await api(`/projects/${projectId}`);
    if (p.body.motionWriter !== 'claude-opus-5-5') throw new Error(`saved ${p.body.motionWriter}`);
  });
  await page.getByLabel('Motion HTML writer').screenshot({ path: path.join(shots, 'g1-3-motion-writer.png') });

  await step('back to the workspace default', async () => {
    await page.getByLabel('Motion HTML writer').selectOption('');
    await page.getByRole('button', { name: 'Save project' }).click();
    await page.getByRole('status').getByText('Saved').waitFor();
    const p = await api(`/projects/${projectId}`);
    if (p.body.motionWriter !== null) throw new Error(`expected null, got ${p.body.motionWriter}`);
  });

  await step('no console or page errors', async () => {
    // A project page asks for its niches and ideas; 404 there means "not generated yet" (an expected answer).
    const expected = /^404 GET \/api\/v1\/projects\/[^/]+\/(niches|ideas|script|storyboard|voice)$/;
    const unexpected = failedResponses.filter((r) => !expected.test(r));
    const real = consoleErrors.filter((t) => !/favicon|Download the React DevTools/i.test(t) && !/status of 404/.test(t));
    if (real.length || unexpected.length) throw new Error([...real.slice(0, 3), ...unexpected].join(' | '));
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'g1-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('❌')).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
