/**
 * Multi-video projects, P4 browser check (docs/23 §4.1): the project's "Posting schedule" card.
 * Set up → add two posting times (09:00, 13:00 every day) → the busiest-day counter → "Save and turn on" is refused with a
 * plain blocker (no connected YouTube account) → save it switched off → reload keeps it → next-7-days list after
 * turning it on is not possible without an account, so the card shows "Off" → phone width + dark theme.
 * Creates one client + project and archives the project at the end. Needs backend (:4000) + web and the seeded admin.
 *   WEB_URL=http://localhost:3005 node e2e/schedule.mjs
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
const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && !/404 \(Not Found\)|409 \(Conflict\)/.test(m.text()) && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(e.message));
const api = (p, init) => page.evaluate(async ([p, init]) => {
  const csrf = (await (await fetch('/api/v1/me')).json()).csrfToken;
  const r = await fetch(`/api/v1${p}`, { ...init, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, ...(init?.headers ?? {}) } });
  return { status: r.status, etag: r.headers.get('etag'), body: r.status === 204 ? null : await r.json().catch(() => null) };
}, [p, init]);
const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

let projectId = null;
try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('a new project shows the Posting schedule card, not set up yet', async () => {
    const c = await api('/clients', { method: 'POST', body: JSON.stringify({ name: `E2E Sched ${Date.now() % 100000}`, timezone: 'Asia/Kolkata' }) });
    const p = await api('/projects', { method: 'POST', body: JSON.stringify({ clientId: c.body.id, title: 'DPK Sales & Branding', platforms: ['youtube'] }) });
    if (p.status !== 201) throw new Error(`project ${p.status}`);
    projectId = p.body.id;
    await page.goto(`${BASE}/projects/${projectId}`);
    await page.getByRole('heading', { name: 'Posting schedule' }).waitFor();
    await page.getByText('Post videos at fixed times every day.').waitFor();
  });

  await step('add 09:00 and 13:00 every day; the busiest-day counter follows', async () => {
    await page.getByRole('button', { name: 'Set up' }).click();
    await page.getByText('No posting times yet.').waitFor();
    await page.getByRole('button', { name: 'Add a posting time' }).click();
    await page.getByRole('button', { name: 'Add a posting time' }).click();
    if ((await page.getByLabel('Time 1').inputValue()) !== '09:00') throw new Error('first time is not 09:00');
    if ((await page.getByLabel('Time 2').inputValue()) !== '13:00') throw new Error('second time is not 13:00');
    await page.getByText(/Busiest day 2 of \d+ allowed for this client/).waitFor();
    // Tuesday off for the 13:00 slot.
    await page.getByRole('group', { name: 'Days for 13:00' }).getByRole('button', { name: 'Tuesday' }).click();
    if ((await page.getByRole('group', { name: 'Days for 13:00' }).getByRole('button', { name: 'Tuesday' }).getAttribute('aria-pressed')) !== 'false') throw new Error('Tuesday still on');
    await page.getByLabel('Topics to use first (one per line)').fill('Diwali offer: 20% off mixers\nCustomer review: the 5-in-1 mixer');
    await page.screenshot({ path: path.join(shots, 'schedule-1-editor.png'), fullPage: true });
  });

  await step('"Save and turn on" is refused with a plain reason (no connected YouTube account)', async () => {
    await page.getByRole('button', { name: 'Save and turn on' }).click();
    await page.getByRole('alert').filter({ hasText: /Connect a YouTube account for E2E Sched/ }).first().waitFor();
  });

  await step('save it switched off; it survives a reload with both times and the topics', async () => {
    await page.getByRole('button', { name: 'Save schedule' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: 'Posting schedule' }).waitFor();
    await page.getByText(/^Off\. Turn it on/).waitFor();
    await page.getByRole('button', { name: 'Edit' }).click();
    if ((await page.getByLabel('Time 2').inputValue()) !== '13:00') throw new Error('times not saved');
    const topics = await page.getByLabel('Topics to use first (one per line)').inputValue();
    if (!topics.includes('Customer review')) throw new Error('topics not saved');
    const r = await api(`/projects/${projectId}/schedule`);
    if (r.body.schedule.slots.find((x) => x.time === '13:00').days.includes(2)) throw new Error('Tuesday should be off for 13:00');
    await page.screenshot({ path: path.join(shots, 'schedule-2-saved.png'), fullPage: true });
  });

  await step('phone width: no sideways scroll; dark theme renders', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole('heading', { name: 'Posting schedule' }).waitFor();
    await page.getByRole('button', { name: 'Edit' }).click();
    if (!(await noHScroll())) throw new Error('project page scrolls sideways');
    await page.screenshot({ path: path.join(shots, 'schedule-3-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await page.getByRole('heading', { name: 'Posting schedule' }).waitFor();
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.screenshot({ path: path.join(shots, 'schedule-4-dark.png'), fullPage: true });
  });
} catch {
  // reported below
} finally {
  if (projectId) {
    const p = await api(`/projects/${projectId}`).catch(() => null);
    if (p?.etag) await api(`/projects/${projectId}`, { method: 'PATCH', headers: { 'If-Match': p.etag }, body: JSON.stringify({ status: 'archived' }) }).catch(() => null);
  }
  await browser.close();
  console.log(results.join('\n'));
  if (consoleErrors.length) console.log('Console errors:\n' + [...new Set(consoleErrors)].slice(0, 10).join('\n'));
  console.log(`Screenshots: ${shots}`);
  if (results.some((r) => r.startsWith('❌')) || consoleErrors.length) process.exitCode = 1;
}
