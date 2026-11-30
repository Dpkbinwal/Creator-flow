/**
 * docs/27 browser check of project style references, driven like a user:
 * sign in → a new project's Style page → tick the rights box and upload 2 reference clips + 1 still → wait for the
 * analysis (numbers, swatches, key screens, "Together") → Build Style Pack → give it an original character and save →
 * make test shots for a sample scene (stills, clip, character sheet next to the reference frames) → approve the look →
 * a video run in the project follows it → the video page shows the Style match card and "Project look" defaults →
 * dark theme and 390 px phone width without sideways scroll.
 * Screenshots: e2e/screenshots/style-*.png. Needs a backend with AI simulation (no real keys are used) and its web app.
 *   STYLE_WEB_URL=http://localhost:3010 STYLE_EMAIL=… STYLE_PASSWORD=… STYLE_REFS=a.mp4,b.mp4,c.png node e2e/style.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.STYLE_WEB_URL ?? 'http://localhost:3000';
const shots = path.join(here, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const refs = (process.env.STYLE_REFS ?? '').split(',').filter(Boolean);
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('dialog', (d) => d.accept());
let exit = 0;
const api = async (method, url, data) => {
  const csrf = (await (await page.request.get(`${BASE}/api/v1/me`)).json()).csrfToken;
  const r = await page.request.fetch(`${BASE}/api/v1${url}`, { method, headers: { 'X-CSRF-Token': csrf }, ...(data ? { data } : {}) });
  return { status: r.status(), body: await r.json().catch(() => null) };
};
const until = async (what, fn, ms = 300_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await fn();
    if (v) return v;
    await page.waitForTimeout(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const shot = (name, opts = {}) => page.screenshot({ path: path.join(shots, `style-${name}.png`), ...opts });

let projectId = '';
try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.STYLE_EMAIL);
    await page.getByLabel('Password', { exact: true }).fill(process.env.STYLE_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL(`${BASE}/`);
  });

  await step('a project with a Style button', async () => {
    const c = await api('POST', '/clients', { name: 'Green Thumb Co', defaultPlatforms: ['youtube', 'instagram'] });
    const p = await api('POST', '/projects', { clientId: c.body.id, title: 'Plant care shorts', targetSeconds: 20, topic: 'Simple plant care tips for busy people' });
    projectId = p.body.id;
    await page.goto(`${BASE}/projects/${projectId}`);
    await page.getByRole('link', { name: 'Style', exact: true }).click(); // the project header button (not "Style Demo…")
    await page.waitForURL(`**/projects/${projectId}/style`);
    await page.getByRole('heading', { name: 'Style references' }).waitFor();
  });

  await step('upload references after ticking the rights box; they are analysed', async () => {
    expect(await page.getByRole('button', { name: 'Choose files' }).isDisabled(), 'upload should wait for the rights box');
    await page.getByRole('checkbox').first().check();
    await page.locator('input[type=file]').setInputFiles(refs);
    await until('analysis', async () => {
      const r = await api('GET', `/projects/${projectId}/style-references`);
      return r.body.items.length === refs.length && r.body.items.every((x) => x.status === 'ready');
    });
    await page.reload();
    await page.getByRole('heading', { name: 'Together' }).waitFor();
    await page.waitForTimeout(1500);
    await shot('1-references', { fullPage: true });
  });

  await step('build the Style Pack', async () => {
    await page.getByRole('button', { name: 'Build Style Pack' }).click();
    await until('pack', async () => ['draft', 'failed'].includes((await api('GET', `/projects/${projectId}/style-pack`)).body.latest?.status));
    await page.getByText(/From measurements only|Read by AI/).first().waitFor();
    await page.getByRole('heading', { name: 'Style Pack' }).scrollIntoViewIfNeeded();
    await shot('2-pack', { fullPage: true });
  });

  await step('give it an original character, save, and make test shots', async () => {
    await page.getByPlaceholder('None').fill('An original friendly sprout mascot: round green head, two leaf ears, big dot eyes, tiny terracotta pot body.');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText(/^Edited /).waitFor();
    await page.getByLabel(/Sample scene/).fill('Why your houseplant leaves turn yellow, and the one fix that works');
    await page.getByRole('button', { name: 'Make test shots' }).click();
    await until('test shots', async () => ['ready', 'failed'].includes((await api('GET', `/projects/${projectId}/style-pack`)).body.latest?.tests.status));
    const t = (await api('GET', `/projects/${projectId}/style-pack`)).body.latest.tests;
    expect(t.status === 'ready', `test shots ${t.status}: ${t.error}`);
    await page.getByText('Made with this pack').first().waitFor();
    await page.waitForTimeout(2500);
    await page.getByText('Test shots', { exact: true }).scrollIntoViewIfNeeded();
    await shot('3-test-shots');
  });

  await step('approve the look', async () => {
    await page.getByRole('button', { name: 'Approve this look' }).click();
    await page.getByText('In use').first().waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole('heading', { name: 'Style Pack' }).scrollIntoViewIfNeeded();
    await shot('4-approved');
  });

  let videoId = '';
  await step('a video run follows the look and is scored', async () => {
    const r = await api('POST', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Tip 1: water your plants at night, it saves 40% of the water', targetSeconds: 20 });
    expect(r.status === 201, `run ${r.status} ${JSON.stringify(r.body)}`);
    const runId = r.body.runId;
    await until('run', async () => {
      const s = (await api('GET', `/runs/${runId}`)).body.status;
      if (s === 'failed') throw new Error('run failed');
      return s === 'completed';
    }, 600_000);
    videoId = (await api('GET', `/runs/${runId}`)).body.videoId;
    await until('score', async () => (await api('GET', `/videos/${videoId}/style-score`)).body.score?.status === 'ready');
  });

  await step('the video page: Style match and "Project look" defaults', async () => {
    await page.goto(`${BASE}/projects/${projectId}/videos/${videoId}/video`);
    await page.getByRole('tab', { name: /Edit & render/ }).or(page.getByRole('button', { name: /Edit & render/ })).first().click();
    await page.getByRole('group', { name: 'Style match' }).waitFor({ timeout: 60_000 });
    expect(await page.getByRole('option', { name: /Project look: Word pop|Project look:/ }).count() > 0, 'pickers should offer the project look');
    await page.getByRole('group', { name: 'Style match' }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await shot('5-video-score');
  });

  await step('dark theme and 390 px phone width', async () => {
    await page.goto(`${BASE}/projects/${projectId}/style`);
    await page.getByRole('heading', { name: 'Style Pack' }).waitFor();
    const btn = page.getByRole('button', { name: /^Theme:/ });
    for (let i = 0; i < 3 && !((await btn.getAttribute('aria-label')) ?? '').startsWith('Theme: Dark'); i++) { await btn.click(); await page.waitForTimeout(300); }
    await page.getByText('Test shots', { exact: true }).scrollIntoViewIfNeeded();
    await shot('6-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(800);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('7-phone', { fullPage: true });
    expect(!wide, 'the page scrolls sideways at 390 px');
  });
} catch (e) {
  exit = 1;
  await shot('failure', { fullPage: true }).catch(() => {});
} finally {
  await browser.close();
}
console.log(results.join('\n'));
console.log(errors.length ? `Console errors (${errors.length}):\n${[...new Set(errors)].slice(0, 10).join('\n')}` : 'No console errors.');
process.exit(exit);
