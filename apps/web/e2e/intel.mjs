/**
 * docs/29 §8 browser check of "Ideas from sources" on the client page, driven like a user:
 * admin signs in → opens a client → the card loads from the real backend (usually "Add a source to get ideas") →
 * then, with the intel routes answered by mocks (so the dev data is not touched and no outside site is fetched):
 * a bad URL shows its field error; adding a feed lists it with its status; ideas show score, factor meters, hooks and
 * clickable source citations; Dismiss sends PATCH {status: dismissed}; "Use for a project" opens the New project
 * dialog prefilled with the idea and its note → dark theme → no horizontal scroll at 390 px.
 * Screenshots: e2e/screenshots/intel-*.png.
 * Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/intel.mjs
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
page.on('dialog', (d) => d.accept());
let clientId = '';
const sent = [];
const iso = (h) => new Date(Date.now() - h * 3600_000).toISOString();
let sources = [];
const ideas = (id) => [
  {
    id: 'op-1', clientId: id, title: 'Cold brew coffee sales double', angle: '4 mentions from 3 sources in the last 14 days. New for this client.',
    hooks: [{ type: 'question', text: 'What does "Cold brew coffee sales double" mean for you?' }, { type: 'statistic', text: 'The numbers behind cold brew.' }, { type: 'how_to', text: 'How to use cold brew before everyone else.' }],
    format: 'explainer', lengthSeconds: 30, platform: 'instagram', score: 72, factors: { relevance: 0.91, velocity: 0.78, novelty: 0.95, prior: 1.02 }, mentions: 4, sources: 3,
    citations: [
      { itemId: 'i1', chunkId: 'c1', url: 'https://beantimes.example/cold-brew', title: 'Cold brew coffee sales double', quote: 'Cold brew coffee sales doubled this summer as cafes launched new nitro cold brew menus…', publishedAt: iso(20) },
      { itemId: 'i2', chunkId: 'c2', url: 'https://roast.example/nitro', title: 'Nitro on tap', quote: 'Nitro cold brew coffee is poured from a tap and tastes creamy without milk…', publishedAt: iso(40) },
    ],
    status: 'new', firstSeenAt: iso(40), lastSeenAt: iso(1),
  },
  {
    id: 'op-2', clientId: id, title: 'Oat milk prices rise', angle: '1 mention from 1 source in the last 14 days. Close to a past video: find a fresh angle.',
    hooks: [{ type: 'question', text: 'What does "Oat milk prices rise" mean for you?' }], format: 'explainer', lengthSeconds: 30, platform: null, score: 31,
    factors: { relevance: 0.55, velocity: 0.39, novelty: 0.42, prior: 0.85 }, mentions: 1, sources: 1,
    citations: [{ itemId: 'i3', chunkId: null, url: 'https://news.example/oat', title: 'Oat milk prices rise', quote: '', publishedAt: null }], status: 'new', firstSeenAt: iso(70), lastSeenAt: iso(5),
  },
];
let dismissed = new Set();

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  });

  await step('open a client; the card loads from the backend', async () => {
    await page.goto(`${BASE}/clients`);
    const link = page.locator('a[href^="/clients/"]').first();
    await link.waitFor({ timeout: 20_000 });
    clientId = (await link.getAttribute('href')).split('/')[2];
    await page.goto(`${BASE}/clients/${clientId}`);
    const card = page.getByTestId('intel');
    await card.getByRole('heading', { name: 'Ideas from sources' }).waitFor({ timeout: 20_000 });
    await card.getByText(/Add a source to get ideas|No ideas yet|Use for a project/).first().waitFor({ timeout: 20_000 });
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(shots, 'intel-real.png') });
  });

  await step('mocked: a bad URL shows its field error, a good one is listed', async () => {
    await page.route(`**/api/v1/clients/${clientId}/sources`, async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        sent.push(['add', body]);
        if (/bad/.test(body.url)) return route.fulfill({ status: 400, json: { error: { code: 'VALIDATION', message: 'Some fields need attention.', details: [{ path: ['url'], message: 'The site\'s robots.txt does not allow fetching this address.' }] } } });
        const s = { id: 'src-1', clientId, kind: 'rss', url: body.url, title: 'Bean Times', status: 'active', lastError: null, lastFetchedAt: iso(0), nextFetchAt: iso(-3), fetchEveryMinutes: 180, items: 12, createdAt: iso(0) };
        sources = [s, { ...s, id: 'src-2', kind: 'web', url: 'https://roast.example/news', title: 'Roastery news', status: 'error', lastError: 'The site answered 500.', items: 3 }];
        return route.fulfill({ status: 201, json: { ...s, added: 12 } });
      }
      return route.fulfill({ json: { items: sources } });
    });
    await page.route(`**/api/v1/clients/${clientId}/opportunities*`, (route) => route.fulfill({ json: { items: sources.length ? ideas(clientId).filter((o) => !dismissed.has(o.id)) : [] } }));
    await page.route('**/api/v1/intel/opportunities/*', async (route) => {
      const id = route.request().url().split('/').pop();
      sent.push(['op', id, route.request().postDataJSON()]);
      if (route.request().postDataJSON().status === 'dismissed') dismissed.add(id);
      return route.fulfill({ json: { ...ideas(clientId).find((o) => o.id === id), status: route.request().postDataJSON().status } });
    });
    await page.reload();
    const card = page.getByTestId('intel');
    await card.getByText('Add a source to get ideas').waitFor({ timeout: 20_000 });
    await card.getByLabel('Source URL').fill('https://bad.example/private/feed');
    await card.getByRole('button', { name: 'Add' }).click();
    await card.getByRole('alert').filter({ hasText: 'robots.txt' }).waitFor({ timeout: 10_000 });
    await card.getByLabel('Source URL').fill('https://beantimes.example/feed.xml');
    await card.getByRole('button', { name: 'Add' }).click();
    await card.getByText('Added Bean Times: 12 articles read.').waitFor({ timeout: 10_000 });
    await card.getByText('Bean Times', { exact: true }).waitFor();
    await card.getByText('The site answered 500.').waitFor();
    await card.getByText('Stopped').waitFor();
  });

  await step('ideas show score, factors, hooks and clickable sources', async () => {
    const card = page.getByTestId('intel');
    await card.getByText('Cold brew coffee sales double', { exact: true }).first().waitFor({ timeout: 10_000 });
    await card.getByText('72', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Hooks and 2 sources' }).click();
    await card.getByText('What does "Cold brew coffee sales double" mean for you?').waitFor();
    const a = card.getByRole('link', { name: /Nitro on tap/ });
    if ((await a.getAttribute('href')) !== 'https://roast.example/nitro') throw new Error('citation link is wrong');
    if (!/noopener/.test((await a.getAttribute('rel')) ?? '')) throw new Error('citation link lacks rel=noopener');
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(shots, 'intel-ideas-light.png') });
  });

  await step('dismiss sends PATCH and hides the idea', async () => {
    const card = page.getByTestId('intel');
    const row = card.locator('li', { hasText: 'Oat milk prices rise' }).first();
    await row.getByRole('button', { name: 'Dismiss' }).click();
    await card.getByText('Oat milk prices rise').waitFor({ state: 'detached', timeout: 10_000 });
    if (!sent.some((x) => x[0] === 'op' && x[1] === 'op-2' && x[2].status === 'dismissed')) throw new Error('no dismiss PATCH');
  });

  await step('"Use for a project" opens New project prefilled', async () => {
    await page.getByTestId('intel').getByRole('button', { name: 'Use for a project' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByText(/From an idea in this client/).waitFor({ timeout: 10_000 });
    if ((await dlg.getByLabel('Title').inputValue()) !== 'Cold brew coffee sales double') throw new Error('title not prefilled');
    await dlg.screenshot({ path: path.join(shots, 'intel-use-dialog.png') });
    await dlg.getByRole('button', { name: 'Cancel' }).click();
  });

  await step('dark theme', async () => {
    await setThemeTo(page, 'Dark');
    const card = page.getByTestId('intel');
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(shots, 'intel-ideas-dark.png') });
    await setThemeTo(page, 'System');
  });

  await step('no horizontal scroll at 390 px', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByTestId('intel').getByText('Cold brew coffee sales double', { exact: true }).first().waitFor({ timeout: 20_000 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`page scrolls sideways by ${over}px`);
    await page.getByTestId('intel').screenshot({ path: path.join(shots, 'intel-mobile.png') });
  });
} catch {
  // reported below
} finally {
  await browser.close();
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('❌'))) process.exit(1);
}
