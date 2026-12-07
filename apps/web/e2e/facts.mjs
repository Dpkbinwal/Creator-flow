/**
 * docs/29 §8.3 browser check of the fact check, driven like a user:
 * admin signs in → opens a real run, whose state is answered by mocks with the script step held at "fact_review"
 * (so the dev data is not touched) → the gate shows the contradicted claim with its source quote and link →
 * "Continue anyway" stays disabled until a reason is typed, then posts {reason} to /runs/:id/gates/facts →
 * the script page shows the Fact check panel (summary bar, contradicted first, supported behind a toggle) →
 * dark theme → no horizontal scroll at 390 px. Screenshots: e2e/screenshots/facts-*.png.
 * Needs backend (:4000) + web (:3000), the seeded admin in the root .env, and at least one run with a script.
 *   node e2e/facts.mjs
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
async function setThemeTo(page, want) {
  const btn = page.getByRole('button', { name: /^Theme:/ });
  for (let i = 0; i < 3; i++) {
    const label = (await btn.getAttribute('aria-label')) ?? '';
    if (label.startsWith(`Theme: ${want}`)) return;
    await btn.click();
    await page.waitForFunction((b) => document.querySelector('[aria-label^="Theme:"]')?.getAttribute('aria-label') !== b, label);
  }
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await context.newPage();
let run = null;
let scripts = null;
const sent = [];
const iso = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const factCheck = (version, overridden = false) => ({
  scriptVersion: version, supported: 2, contradicted: 1, unsupported: 1, droppedQuotes: 0,
  claims: [
    { id: 'cl-1', seq: 1, text: 'Cold brew sales grew 25% last summer.', verdict: 'supported', overriddenAt: null, overrideReason: null, evidence: [{ url: 'https://beantimes.example/survey', title: 'National coffee survey', quote: 'Cold brew sales grew 25% last summer according to the national coffee survey.', stance: 'supports' }] },
    { id: 'cl-2', seq: 2, text: 'Nine in ten cafes now sell cold brew on tap, up 40% on last year.', verdict: 'contradicted', overriddenAt: overridden ? iso(0) : null, overrideReason: overridden ? 'Client confirmed the new figure.' : null, evidence: [{ url: 'https://beantimes.example/survey', title: 'National coffee survey', quote: 'About six in ten cafes sell cold brew on tap, up 12% on last year.', stance: 'contradicts' }] },
    { id: 'cl-3', seq: 3, text: 'Scientists say cold brew is easier on the stomach.', verdict: 'unsupported', overriddenAt: null, overrideReason: null, evidence: [] },
    { id: 'cl-4', seq: 4, text: 'Most home baristas steep it overnight.', verdict: 'supported', overriddenAt: null, overrideReason: null, evidence: [{ url: 'https://roast.example/guide', title: 'Home brewing guide', quote: 'Home baristas now steep coarse grounds overnight in the fridge.', stance: 'supports' }] },
  ],
});

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  });

  await step('find a real run with a script', async () => {
    const list = await (await page.request.get(`${BASE}/api/v1/runs?limit=50`)).json();
    for (const r of list.items ?? []) {
      const full = await (await page.request.get(`${BASE}/api/v1/runs/${r.id}`)).json();
      if (!full.steps?.some((s) => s.node === 'script' && s.status === 'succeeded')) continue;
      const sc = await (await page.request.get(`${BASE}/api/v1/videos/${full.videoId}/scripts`)).json();
      if (!sc.current) continue;
      run = full; scripts = sc; break;
    }
    if (!run) throw new Error('no run with a script in the dev data');
    run = {
      ...run, status: 'waiting', gateReason: 'fact_review', currentNode: 'script', finishedAt: null,
      steps: run.steps.map((s) => s.node === 'script' ? { ...s, status: 'waiting_gate', gateReason: 'fact_review', errorMessage: 'Fact check: 1 statement is contradicted by the client’s sources.' }
        : s.position > run.steps.find((x) => x.node === 'script').position && s.status !== 'disabled' ? { ...s, status: 'pending', finishedAt: null } : s),
    };
    scripts = { ...scripts, current: { ...scripts.current, factCheck: factCheck(scripts.current.version) } };
  });

  await step('mocked: the run gate shows the contradicted claim with its source', async () => {
    await page.route(`**/api/v1/runs/${run.id}`, (route) => route.fulfill({ json: run }));
    await page.route(`**/api/v1/runs/${run.id}/events*`, (route) => route.fulfill({ status: 204, body: '' }));
    await page.route(`**/api/v1/runs/${run.id}/gates/facts`, (route) => {
      sent.push(route.request().postDataJSON());
      run = { ...run, status: 'running', gateReason: null, steps: run.steps.map((s) => s.node === 'script' ? { ...s, status: 'succeeded', gateReason: null } : s) };
      scripts = { ...scripts, current: { ...scripts.current, factCheck: factCheck(scripts.current.version, true) } };
      return route.fulfill({ json: run });
    });
    await page.route('**/api/v1/*/*/scripts*', (route) => route.request().method() === 'GET' && !/\/scripts\/\d/.test(route.request().url()) ? route.fulfill({ json: scripts }) : route.continue());
    await page.goto(`${BASE}/runs/${run.id}`);
    const gate = page.getByRole('region', { name: 'Fact check needs review' });
    await gate.waitFor({ timeout: 30_000 });
    await gate.getByText('Nine in ten cafes now sell cold brew on tap, up 40% on last year.').waitFor({ timeout: 15_000 });
    await gate.getByText('“About six in ten cafes sell cold brew on tap, up 12% on last year.”').waitFor();
    if (await gate.getByText('Scientists say cold brew').count()) throw new Error('the gate should list only contradicted claims');
    const a = gate.getByRole('link', { name: /National coffee survey/ });
    if ((await a.getAttribute('href')) !== 'https://beantimes.example/survey') throw new Error('source link is wrong');
    if (!/noopener/.test((await a.getAttribute('rel')) ?? '')) throw new Error('source link lacks rel=noopener');
    await gate.getByRole('button', { name: 'Regenerate script' }).waitFor();
    await gate.screenshot({ path: path.join(shots, 'facts-gate-light.png') });
  });

  await step('"Continue anyway" needs a reason, then posts it', async () => {
    const gate = page.getByRole('region', { name: 'Fact check needs review' });
    const btn = gate.getByRole('button', { name: 'Continue anyway' });
    if (!(await btn.isDisabled())) throw new Error('Continue anyway is enabled without a reason');
    await gate.getByLabel('Continue anyway').fill('Client confirmed the new figure.');
    await btn.click();
    await gate.waitFor({ state: 'detached', timeout: 15_000 });
    if (sent[0]?.reason !== 'Client confirmed the new figure.') throw new Error(`wrong body: ${JSON.stringify(sent[0])}`);
  });

  await step('the script page shows the Fact check panel', async () => {
    await page.goto(`${BASE}/projects/${run.projectId}/videos/${run.videoId}/script`);
    let panel = page.getByRole('region', { name: 'Fact check' });
    if (!(await panel.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false))) {
      await page.goto(`${BASE}/projects/${run.projectId}/script`);
      panel = page.getByRole('region', { name: 'Fact check' });
      await panel.waitFor({ timeout: 20_000 });
    }
    await panel.getByText(/2 supported · 1 without a source · 1 contradicted/).waitFor();
    await panel.getByText('Continued anyway').waitFor();
    await panel.getByText('Reason: Client confirmed the new figure.').waitFor();
    if (await panel.getByText('Most home baristas steep it overnight.').count()) throw new Error('supported claims should be folded');
    await panel.getByRole('button', { name: 'Show 2 supported claims' }).click();
    await panel.getByText('Most home baristas steep it overnight.').waitFor();
    await panel.scrollIntoViewIfNeeded();
    await panel.screenshot({ path: path.join(shots, 'facts-panel-light.png') });
  });

  await step('dark theme', async () => {
    await setThemeTo(page, 'Dark');
    const panel = page.getByRole('region', { name: 'Fact check' });
    await panel.scrollIntoViewIfNeeded();
    await panel.screenshot({ path: path.join(shots, 'facts-panel-dark.png') });
    await setThemeTo(page, 'System');
  });

  await step('no horizontal scroll at 390 px', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole('region', { name: 'Fact check' }).waitFor({ timeout: 20_000 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`page scrolls sideways by ${over}px`);
  });
} catch {
  // reported below
} finally {
  await browser.close();
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('❌'))) process.exit(1);
}
