/**
 * Multi-video projects, P3 browser check (docs/23): a project holds many videos.
 * Project page → Videos section shows Video #1 → "New video" (topic, 30 s) → the video's page (#2, own settings
 * marked) → edit its title (If-Match save) → its Script tab lives under /videos/:videoId and is empty (per video) →
 * project route still shows the newest video → previous/next video navigation → phone width + dark theme.
 * Creates one client + project and archives the project at the end. Needs backend (:4000) + web and the seeded admin.
 *   WEB_URL=http://localhost:3005 node e2e/videos.mjs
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
page.on('console', (m) => m.type() === 'error' && !/404 \(Not Found\)/.test(m.text()) && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(e.message));
const failed = [];
// 404 on per-video content reads is the normal "not generated yet" answer (getOrNull).
page.on('response', (r) => r.status() >= 400 && !(r.status() === 404 && /\/(scripts|storyboard|voice|studio|video|ideas|niches|brand-kit)(\?|$)/.test(new URL(r.url()).pathname + new URL(r.url()).search.slice(0, 1))) && failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`));
const api = (p, init) => page.evaluate(async ([p, init]) => {
  const csrf = (await (await fetch('/api/v1/me')).json()).csrfToken;
  const r = await fetch(`/api/v1${p}`, { ...init, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, ...(init?.headers ?? {}) } });
  return { status: r.status, etag: r.headers.get('etag'), body: r.status === 204 ? null : await r.json().catch(() => null) };
}, [p, init]);
const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

let projectId = null;
let v2 = null;
try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('a new project starts with Video #1 in its Videos section', async () => {
    const c = await api('/clients', { method: 'POST', body: JSON.stringify({ name: `E2E DPK ${Date.now() % 100000}`, defaultPlatforms: ['youtube', 'instagram'] }) });
    if (c.status !== 201) throw new Error(`client ${c.status} ${JSON.stringify(c.body)}`);
    const p = await api('/projects', { method: 'POST', body: JSON.stringify({ clientId: c.body.id, title: 'DPK Sales & Branding', topic: 'Diwali sale on kitchen appliances', targetSeconds: 45 }) });
    if (p.status !== 201) throw new Error(`project ${p.status} ${JSON.stringify(p.body)}`);
    projectId = p.body.id;
    await page.goto(`${BASE}/projects/${projectId}`);
    await page.getByRole('heading', { name: /^Videos/ }).waitFor();
    await page.getByRole('link', { name: /Video #1: DPK Sales & Branding, Planned/ }).waitFor();
    if (!(await page.getByLabel('Motion HTML writer').count())) throw new Error('Motion HTML writer field missing');
    if (!(await page.getByRole('button', { name: 'Save project' }).count())) throw new Error('Save project button missing');
    await page.screenshot({ path: path.join(shots, 'videos-1-project.png'), fullPage: true });
  });

  await step('"New video" creates video #2 with its own topic and length, and opens it', async () => {
    await page.getByRole('button', { name: 'New video' }).click();
    const dlg = page.getByRole('dialog', { name: 'New video' });
    await dlg.waitFor();
    await dlg.getByLabel('Topic').fill('Customer review: the 5-in-1 mixer');
    await dlg.getByLabel('Length (seconds)').fill('30');
    await page.screenshot({ path: path.join(shots, 'videos-2-new-dialog.png') });
    await dlg.getByRole('button', { name: 'Create video' }).click();
    await page.waitForURL(/\/projects\/[^/]+\/videos\/[^/]+$/);
    v2 = page.url().split('/').pop();
    await page.getByRole('heading', { name: 'DPK Sales & Branding #2', level: 1 }).waitFor();
    await page.getByText('Customer review: the 5-in-1 mixer').first().waitFor();
    await page.getByText('30 s', { exact: true }).waitFor();
    await page.getByRole('navigation', { name: 'Other videos in this project' }).getByRole('link', { name: '← #1' }).waitFor();
    await page.screenshot({ path: path.join(shots, 'videos-3-video-page.png'), fullPage: true });
  });

  await step('video settings: rename the video (If-Match save), language still "Same as project"', async () => {
    const card = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save video' }) });
    await card.getByLabel('Title').fill('Mixer review');
    await card.getByRole('button', { name: 'Save video' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
    await page.getByRole('heading', { name: 'Mixer review', level: 1 }).waitFor();
    const lang = await card.getByLabel('Language').inputValue();
    if (lang !== '') throw new Error(`language should follow the project, got "${lang}"`);
  });

  await step("the video's Script tab is its own (empty), under /videos/:videoId", async () => {
    await page.getByRole('list', { name: 'Project content' }).getByRole('link', { name: /Script/ }).click();
    await page.waitForURL(new RegExp(`/projects/${projectId}/videos/${v2}/script$`));
    await page.getByText('No script yet').waitFor();
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: '#2 Mixer review' }).waitFor();
    const tab = page.getByRole('navigation', { name: 'Project content' }).getByRole('link', { name: /Storyboard/ });
    const href = await tab.getAttribute('href');
    if (href !== `/projects/${projectId}/videos/${v2}/storyboard`) throw new Error(`tab href ${href}`);
    await page.screenshot({ path: path.join(shots, 'videos-4-video-script.png') });
  });

  await step('a script saved on video #1 stays on video #1', async () => {
    const list = await api(`/projects/${projectId}/videos`);
    const v1 = list.body.items.find((x) => x.seq === 1).id;
    const body = { language: 'en', basedOnVersion: 0, title: 'Diwali offer', hook: 'Stop scrolling, this is the deal of the year.', body: 'Body text for the video here.', cta: 'Visit the store today.',
      scenes: [1, 2, 3].map((n) => ({ sceneNo: n, text: `Scene ${n} narration for the test.`, caption: `Scene ${n}` })) };
    const r = await api(`/videos/${v1}/scripts`, { method: 'POST', body: JSON.stringify(body) });
    if (r.status !== 201) throw new Error(`save ${r.status}`);
    await page.goto(`${BASE}/projects/${projectId}/videos/${v1}/script`);
    const title = page.getByLabel('Title', { exact: true });
    await title.waitFor();
    for (let i = 0; i < 50 && (await title.inputValue()) !== 'Diwali offer'; i++) await page.waitForTimeout(100);
    if ((await title.inputValue()) !== 'Diwali offer') {
      await page.screenshot({ path: path.join(shots, 'videos-x-v1-script.png') });
      throw new Error(`video #1 script not shown (title field: "${await title.inputValue()}")`);
    }
    await page.goto(`${BASE}/projects/${projectId}/videos/${v2}/script`);
    await page.getByText('No script yet').waitFor();
  });

  await step('project page lists both videos; filters count them', async () => {
    await page.goto(`${BASE}/projects/${projectId}`);
    await page.getByRole('link', { name: /Video #2: Mixer review/ }).waitFor();
    await page.getByRole('link', { name: /Video #1: DPK Sales & Branding/ }).waitFor();
    await page.getByRole('tab', { name: /All\s*2/ }).waitFor();
  });

  await step('phone width (390 px): no horizontal scroll on the project and video pages', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/projects/${projectId}`);
    await page.getByRole('heading', { name: /^Videos/ }).waitFor();
    if (!(await noHScroll())) throw new Error('project page scrolls sideways');
    await page.screenshot({ path: path.join(shots, 'videos-5-project-phone.png'), fullPage: true });
    await page.goto(`${BASE}/projects/${projectId}/videos/${v2}`);
    await page.getByRole('heading', { name: 'Mixer review', level: 1 }).waitFor();
    if (!(await noHScroll())) throw new Error('video page scrolls sideways');
    await page.screenshot({ path: path.join(shots, 'videos-6-video-phone.png'), fullPage: true });
  });

  await step('dark theme renders the video page', async () => {
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${BASE}/projects/${projectId}/videos/${v2}`);
    await page.getByRole('heading', { name: 'Mixer review', level: 1 }).waitFor();
    await page.screenshot({ path: path.join(shots, 'videos-7-video-dark.png'), fullPage: true });
    await page.emulateMedia({ colorScheme: 'light' });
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
  if (failed.length) console.log('Failed requests:\n' + [...new Set(failed)].slice(0, 15).join('\n'));
  console.log(`Screenshots: ${shots}`);
  if (results.some((r) => r.startsWith('❌')) || consoleErrors.length) process.exitCode = 1;
}
