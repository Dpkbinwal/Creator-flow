/**
 * Multi-video projects, P5 browser check (docs/23 §4.3): the project review link, team side and client side.
 * Team: project page → "Client review link" → Create link → copy URL. Client (fresh browser, no cookies): the page lists
 * the late video, asks for a name before deciding, Skip moves it to "Done"; a bad token shows "no longer valid";
 * phone width without sideways scroll. A late video is inserted straight into the dev DB (runs make them for real).
 * Creates one client + project and archives the project at the end. Needs backend (:4000) + web, the seeded admin.
 *   WEB_URL=http://localhost:3005 node e2e/review-batch.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const { Client } = createRequire(path.resolve(here, '../../backend/package.json'))('pg');
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const shots = path.join(here, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};

const browser = await chromium.launch();
const team = await browser.newContext({ viewport: { width: 1440, height: 950 } });
const page = await team.newPage();
const consoleErrors = [];
const watch = (p) => {
  p.on('console', (m) => m.type() === 'error' && !/404 \(Not Found\)|401 \(Unauthorized\)/.test(m.text()) && consoleErrors.push(m.text()));
  p.on('pageerror', (e) => consoleErrors.push(e.message));
};
watch(page);
const api = (p, init) => page.evaluate(async ([p, init]) => {
  const csrf = (await (await fetch('/api/v1/me')).json()).csrfToken;
  const r = await fetch(`/api/v1${p}`, { ...init, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, ...(init?.headers ?? {}) } });
  return { status: r.status, etag: r.headers.get('etag'), body: r.status === 204 ? null : await r.json().catch(() => null) };
}, [p, init]);

let projectId = null;
let url = null;
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await step('sign in; a project with one late video', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
    const c = await api('/clients', { method: 'POST', body: JSON.stringify({ name: `E2E Review ${Date.now() % 100000}` }) });
    const p = await api('/projects', { method: 'POST', body: JSON.stringify({ clientId: c.body.id, title: 'DPK Sales & Branding', platforms: ['youtube', 'instagram'] }) });
    projectId = p.body.id;
    await db.query(
      `INSERT INTO videos (id, workspace_id, project_id, client_id, seq, origin, status, status_reason, slot_at, topic, updated_at)
       SELECT gen_random_uuid(), workspace_id, id, client_id, 2, 'schedule', 'late', 'Missed its slot. Post late or skip?', now() - interval '2 hours', 'Customer review: the 5-in-1 mixer', now() FROM projects WHERE id = $1`,
      [projectId],
    );
  });

  await step('dashboard "Needs you" lists the late video; the calendar shows it dashed; the project has an Ideas card', async () => {
    await page.goto(`${BASE}/`);
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
    await page.getByRole('link', { name: /Video #2 missed its slot/ }).first().waitFor();
    await page.goto(`${BASE}/calendar`);
    await page.getByRole('link', { name: /#2 DPK Sales & Branding #2/ }).first().waitFor();
    await page.screenshot({ path: path.join(shots, 'review-batch-0-calendar.png') });
    await page.goto(`${BASE}/projects/${projectId}`);
    await page.getByRole('heading', { name: /^Ideas/ }).waitFor();
    await page.getByRole('button', { name: 'Show ideas' }).click();
    await page.getByText('No ideas yet.', { exact: false }).waitFor();
  });
  await step('team: "Client review link" creates a link and shows it once', async () => {
    await page.goto(`${BASE}/projects/${projectId}`);
    await page.getByRole('button', { name: 'Client review link' }).click();
    const dlg = page.getByRole('dialog', { name: 'Client review link' });
    await dlg.getByText('None yet.').waitFor();
    await dlg.getByLabel('Message (optional)').fill("This week's videos. One missed its time.");
    await dlg.getByRole('button', { name: 'Create link' }).click();
    url = await dlg.getByLabel('Review link').inputValue();
    if (!/\/review\/batch\/[A-Za-z0-9_-]{40,}$/.test(url)) throw new Error(`url ${url}`);
    await dlg.getByText('Copy the link and send it to your client.', { exact: false }).waitFor();
    await dlg.getByText('active', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(shots, 'review-batch-1-team.png') });
  });

  await step('client (no login): the late video, a name before deciding, Skip → Done', async () => {
    const guest = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const g = await guest.newPage();
    watch(g);
    await g.goto(url.replace(/^https?:\/\/[^/]+/, BASE));
    await g.getByRole('heading', { name: 'DPK Sales & Branding', level: 1 }).waitFor();
    await g.getByText(/0 to review · 1 late/).waitFor();
    await g.getByText("This week's videos. One missed its time.").waitFor();
    const card = g.getByRole('article').filter({ hasText: 'Customer review: the 5-in-1 mixer' });
    await card.getByText('This video missed its posting time.').waitFor();
    if (!(await card.getByRole('button', { name: 'Skip' }).isDisabled())) throw new Error('Skip should need a name first');
    await g.screenshot({ path: path.join(shots, 'review-batch-2-client.png'), fullPage: true });
    await g.getByLabel('Your name').fill('Priya (DPK)');
    await card.getByRole('button', { name: 'Skip' }).click();
    await g.getByText('Nothing waiting for you').waitFor();
    await g.getByRole('heading', { name: 'Done' }).waitFor();
    await g.getByText('Skipped').waitFor();
    const r = await db.query('SELECT status, late_decision FROM videos WHERE project_id = $1 AND seq = 2', [projectId]);
    if (r.rows[0].status !== 'skipped' || r.rows[0].late_decision !== 'skip') throw new Error(`video ${JSON.stringify(r.rows[0])}`);
    await g.setViewportSize({ width: 390, height: 844 });
    await g.reload();
    await g.getByRole('heading', { name: 'DPK Sales & Branding', level: 1 }).waitFor();
    if (!(await g.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))) throw new Error('scrolls sideways on a phone');
    await g.screenshot({ path: path.join(shots, 'review-batch-3-phone.png'), fullPage: true });
    await g.goto(`${BASE}/review/batch/${'x'.repeat(43)}`);
    await g.getByRole('heading', { name: 'This link is no longer valid' }).waitFor();
    await guest.close();
  });
} catch {
  // reported below
} finally {
  if (projectId) {
    const p = await api(`/projects/${projectId}`).catch(() => null);
    if (p?.etag) await api(`/projects/${projectId}`, { method: 'PATCH', headers: { 'If-Match': p.etag }, body: JSON.stringify({ status: 'archived' }) }).catch(() => null);
  }
  await db.end();
  await browser.close();
  console.log(results.join('\n'));
  if (consoleErrors.length) console.log('Console errors:\n' + [...new Set(consoleErrors)].slice(0, 10).join('\n'));
  console.log(`Screenshots: ${shots}`);
  if (results.some((r) => r.startsWith('❌')) || consoleErrors.length) process.exitCode = 1;
}
