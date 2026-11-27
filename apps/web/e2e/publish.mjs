/**
 * Phase 7 browser check of publishing (E2E-06, simulation mode), driven like a user:
 * admin signs in → creates a client (YouTube + Instagram) and a project → Social Accounts for that client: Connect YouTube
 * (simulated consent page → Allow) and Instagram → both show Connected (Simulated) → New run: template "topic", 15 s,
 * Cheap → the run waits for client approval (QC overridden if a check fails) → while it waits, the Publish page shows the
 * lock note and Publish is disabled → approve on the run page (internal approve) → the run's publish step creates the
 * posts → both reach Published with permalinks (≤ 3 min) → the YouTube permalink opens and shows the title → the
 * Content Calendar shows both posts today as published and locked → the Publish page for the version lists them →
 * Disconnect Instagram → its row shows Not connected → dark theme, and no horizontal scroll at 390 px on /social,
 * /calendar and the Publish page. Screenshots: e2e/screenshots/publish-*.png.
 * Needs backend (:4000, PUBLISH_SIMULATE on) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/publish.mjs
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
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await context.newPage();
page.on('dialog', (d) => d.accept());

const LONG = { timeout: 600_000 }; // a full topic run with rendering
const PUBLISH = { timeout: 180_000 }; // both posts reach Published
const T = { timeout: 60_000 };
const shot = (p, name) => p.screenshot({ path: path.join(shots, name), fullPage: true });
const noHorizontalScroll = async (p, where) => {
  const ok = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  if (!ok) throw new Error(`${where} scrolls horizontally at phone width`);
};
const clientName = `Publish Client ${stamp}`;
const title = `Publish demo ${stamp}`;
let projectUrl = '';
let runUrl = '';
let clientId = '';
let ytPermalink = '';
let ytTitle = '';

const row = (platform) => page.locator(`ul[aria-label="Social accounts"] > li[data-platform="${platform}"]`).first();
const approvalRegion = () => page.getByRole('region', { name: 'Client approval', exact: true }).first();

/** Social Accounts → Connect <platform> → the (simulated) consent page → Allow → back on /social, connected. */
async function connect(platform, label) {
  await page.goto(`${BASE}/social?clientId=${clientId}`);
  await page.getByRole('heading', { name: 'Social Accounts', level: 1 }).waitFor(T);
  await row(platform).getByRole('link', { name: `Connect ${label}` }).click();
  // The platform's consent page (in simulation, served by the backend): allow access.
  const allow = page.getByRole('button', { name: /^Allow/ }).or(page.getByRole('link', { name: /^Allow/ })).first();
  await allow.waitFor(T);
  if (!new RegExp(label, 'i').test(await page.content())) throw new Error(`the consent page does not name ${label}`);
  await shot(page, `publish-1-consent-${platform}.png`);
  await allow.click();
  await page.waitForURL((u) => u.pathname === '/social', T);
  await page.getByTestId('connect-result').filter({ hasText: `${label} connected` }).waitFor(T);
  // The callback's query is cleaned from the address bar.
  await page.waitForFunction(() => !/[?&](connected|account|error)=/.test(window.location.search), null, { timeout: 10_000 });
  await row(platform).locator('[data-testid="account-status"][data-status="connected"]').waitFor(T);
  await row(platform).getByTestId('simulated-badge').waitFor(T);
}

/** Waits until the run waits for client approval (overriding QC if a check fails). */
async function waitForApprovalGate() {
  const qcGate = page.getByRole('region', { name: 'Quality control needs review' });
  const failed = page.locator('[data-testid="run-status"][data-status="failed"] > *').first();
  const ready = page.locator('[data-testid="run-status"][data-status="waiting"]').getByText('Waiting for client');
  for (let i = 0; i < 4; i++) {
    await ready.or(qcGate).or(failed).first().waitFor(LONG);
    if (await failed.isVisible()) throw new Error(`run failed: ${(await page.locator('.bg-bad-soft').first().textContent().catch(() => '')) || 'see the screenshot'}`);
    if (await qcGate.isVisible()) {
      results.push('ℹ️  QC failed on the render: overriding with a reason');
      await qcGate.getByLabel(/^Reason for overriding/).fill('E2E: accepted for the browser test of publishing.');
      await qcGate.getByRole('button', { name: 'Override and continue' }).click();
      await qcGate.waitFor({ state: 'detached', timeout: 60_000 });
      continue;
    }
    break;
  }
  await approvalRegion().waitFor(T);
}

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('sidebar: Content Calendar and Social Accounts are real links', async () => {
    for (const [name, href] of [['Content Calendar', '/calendar'], ['Social Accounts', '/social']]) {
      const link = page.getByRole('link', { name: new RegExp(`^${name}`) });
      await link.waitFor(T);
      if ((await link.getAttribute('href')) !== href) throw new Error(`${name} does not link to ${href}`);
    }
  });

  await step('create a client (YouTube + Instagram) and a project', async () => {
    await page.goto(`${BASE}/clients`);
    await page.getByRole('button', { name: 'New client' }).first().click();
    await page.getByLabel('Name').fill(clientName);
    await page.getByRole('button', { name: 'YouTube' }).click();
    await page.getByRole('button', { name: 'Instagram' }).click();
    await page.getByRole('button', { name: 'Create client' }).click();
    await page.getByRole('heading', { name: clientName }).waitFor();
    await page.goto(`${BASE}/projects`);
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByRole('dialog').getByLabel('Client').selectOption({ label: clientName });
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('heading', { name: title }).waitFor();
    projectUrl = page.url().replace(/\/$/, '');
  });

  await soft('Publish page on a project with no render: explains there is nothing to publish yet', async () => {
    await page.goto(`${projectUrl}/publish`);
    await page.getByRole('navigation', { name: 'Project content' }).getByRole('link', { name: /^Publish/ }).waitFor(T);
    await page.getByText('No final video yet').waitFor(T);
  });

  await step('Social Accounts: pick the client; every platform starts Not connected', async () => {
    await page.goto(`${BASE}/social`);
    await page.getByRole('heading', { name: 'Social Accounts', level: 1 }).waitFor(T);
    await page.getByLabel('Client', { exact: true }).selectOption({ label: clientName });
    await page.waitForURL(/clientId=[0-9a-f-]{36}/, T);
    clientId = new URL(page.url()).searchParams.get('clientId');
    for (const p of ['youtube', 'instagram']) await row(p).locator('[data-testid="account-status"][data-status="disconnected"]').waitFor(T);
    await page.getByText('Access tokens are encrypted on the server and never sent to the browser.').waitFor();
  });
  await shot(page, 'publish-2-social-empty.png');

  await step('connect YouTube through the consent page: Connected (Simulated)', () => connect('youtube', 'YouTube'));
  await step('connect Instagram through the consent page: Connected (Simulated)', () => connect('instagram', 'Instagram'));
  await soft('Social Accounts: Check connection works on a connected account', async () => {
    await row('youtube').getByRole('button', { name: 'Check the YouTube connection' }).click();
    await row('youtube').getByText('Connection works.').waitFor({ timeout: 15_000 });
  });
  await shot(page, 'publish-3-social-connected.png');

  await step('New run: topic, 15 s, Cheap; it waits for client approval', async () => {
    await page.goto(`${projectUrl}/automation`);
    await page.getByRole('radiogroup', { name: 'Template' }).locator('input[value="topic"]').check({ force: true });
    await page.getByLabel(/^Topic/).fill(`Three AI tools that give a café ten hours back (${stamp})`);
    await page.getByLabel('Target length (seconds)').fill('15');
    const cheap = page.getByRole('radio', { name: /^Cheap/ });
    if (!(await cheap.isChecked())) {
      const saved = page.waitForResponse((r) => r.url().includes('/video-mode') && r.request().method() === 'PUT', { timeout: 15_000 }).catch(() => null);
      await cheap.check({ force: true });
      await saved;
    }
    if (!(await cheap.isChecked())) throw new Error('Cheap is not selected before starting');
    await page.getByRole('button', { name: 'Start automation' }).click();
    await page.waitForURL(/\/runs\/[0-9a-f-]{36}$/);
    runUrl = page.url();
    await waitForApprovalGate();
  });

  await step('Publish page before approval: the lock note is shown and Publish is disabled', async () => {
    await page.goto(`${projectUrl}/publish`);
    await page.getByRole('heading', { name: 'Publish', level: 1 }).waitFor(T);
    const lock = page.getByTestId('approval-lock');
    await lock.waitFor(T);
    await lock.getByText('Publishing is locked.').waitFor();
    await lock.getByRole('link', { name: /Go to Client Approval/ }).waitFor();
    const submit = page.getByTestId('publish-submit');
    if (!(await submit.isDisabled())) throw new Error('Publish is enabled for a version that is not approved');
    await page.getByText(/Publishing is locked until the client approves v\d+\./).first().waitFor();
    // The form stays editable as a draft, and the preview follows the caption.
    await page.getByRole('tab', { name: /YouTube/ }).click();
    await page.getByRole('tabpanel').getByLabel('Title', { exact: true }).waitFor();
    await page.getByRole('tab', { name: /Instagram/ }).click();
    await page.getByRole('tabpanel').getByLabel('Caption', { exact: true }).fill(`Draft caption ${stamp}`);
    await page.getByTestId('preview-text').getByText(`Draft caption ${stamp}`).waitFor({ timeout: 5000 });
  });
  await shot(page, 'publish-4-locked.png');

  await step('approve on the run page; the publish step creates the posts', async () => {
    await page.goto(runUrl);
    await approvalRegion().getByRole('button', { name: /Approve on the client's behalf/ }).click();
    // Inspect the publish step.
    const node = page.getByRole('button', { name: /Publish everywhere/ }).first();
    await node.waitFor(T);
    const output = page.getByTestId('publish-output');
    for (let i = 0; i < 60 && !(await output.isVisible()); i++) {
      await node.click();
      await output.waitFor({ timeout: 10_000 }).catch(() => {});
    }
    await output.waitFor(LONG);
    const skipped = output.getByRole('note');
    if (await skipped.isVisible()) throw new Error(`nothing was published: ${(await skipped.textContent())?.trim()}`);
    await output.locator('li[data-post]').nth(1).waitFor(T);
  });

  await step('both posts reach Published with permalinks (≤ 3 min)', async () => {
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('[data-testid="publish-output"] li[data-post]')];
      return rows.length >= 2 && rows.every((r) => r.getAttribute('data-status') === 'published' && r.querySelector('a[data-permalink]'));
    }, null, PUBLISH).catch(async (e) => {
      const states = await page.locator('[data-testid="publish-output"] li[data-post]').evaluateAll((rs) => rs.map((r) => `${r.getAttribute('data-platform')}=${r.getAttribute('data-status')}`).join(', '));
      throw new Error(`posts did not all publish in time (${states}): ${e.message.split('\n')[0]}`);
    });
    const yt = page.locator('[data-testid="publish-output"] li[data-platform="youtube"]').first();
    ytPermalink = (await yt.locator('a[data-permalink]').getAttribute('href')) ?? '';
    ytTitle = ((await yt.getAttribute('data-post-title')) ?? '').trim();
    if (!ytPermalink) throw new Error('the YouTube post has no permalink');
    if ((await yt.locator('a[data-permalink]').getAttribute('target')) !== '_blank') throw new Error('the permalink does not open in a new tab');
  });
  await shot(page, 'publish-5-run-published.png');

  await step('the YouTube permalink loads in a new page and shows the title', async () => {
    const tab = await context.newPage();
    const res = await tab.goto(new URL(ytPermalink, BASE).toString());
    if (!res || !res.ok()) throw new Error(`permalink answered ${res?.status()}`);
    if (ytTitle) {
      const norm = (s) => s.replace(/\s+/g, ' ').trim();
      await tab.waitForFunction((t) => document.body.innerText.replace(/\s+/g, ' ').includes(t) || document.title.includes(t), norm(ytTitle), { timeout: 15_000 });
    } else {
      results.push('ℹ️  the YouTube post has no title to compare; checked that the page loads');
    }
    await shot(tab, 'publish-6-permalink.png');
    await tab.close();
  });

  await step('Content Calendar: both posts on today, published and locked', async () => {
    await page.goto(`${BASE}/calendar?clientId=${clientId}`);
    await page.getByRole('heading', { name: 'Content Calendar', level: 1 }).waitFor(T);
    const today = page.locator('li[data-today]');
    await today.waitFor(T);
    const chips = today.locator('button[data-post][data-status="published"]');
    await chips.nth(1).waitFor(T);
    for (const p of ['youtube', 'instagram']) {
      const chip = today.locator(`button[data-post][data-platform="${p}"][data-status="published"]`).first();
      await chip.waitFor(T);
      if ((await chip.getAttribute('draggable')) === 'true') throw new Error(`the published ${p} post can be dragged`);
      if ((await chip.getAttribute('data-locked')) === null) throw new Error(`the published ${p} post is not marked locked`);
    }
    await chips.first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('[data-testid="post-dialog"][data-status="published"]').waitFor(T);
    await dialog.getByText(/It is locked/).waitFor();
    if (await dialog.getByRole('button', { name: 'Reschedule' }).count()) throw new Error('a published post offers Reschedule');
    await dialog.getByRole('link', { name: /View the .* post/ }).waitFor();
    await dialog.getByRole('region', { name: 'Publish attempts' }).waitFor();
    await shot(page, 'publish-7-calendar-dialog.png');
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await dialog.waitFor({ state: 'detached' });
  });
  await shot(page, 'publish-8-calendar-month.png');
  await soft('Content Calendar: the week view shows the same posts', async () => {
    await page.getByRole('radio', { name: 'week' }).click();
    await page.locator('li[data-today] button[data-post][data-status="published"]').nth(1).waitFor({ timeout: 10_000 });
    await shot(page, 'publish-9-calendar-week.png');
    await page.getByRole('radio', { name: 'month' }).click();
  });

  await step('Publish page: approved, and the existing posts for this version are listed', async () => {
    await page.goto(`${projectUrl}/publish`);
    await page.getByTestId('approval-ready').waitFor(T);
    const posts = page.getByRole('list', { name: 'Posts for this version' });
    await posts.locator('li[data-status="published"]').nth(1).waitFor(T);
  });
  await shot(page, 'publish-10-publish-page.png');

  await soft('Dashboard: the Published videos tile shows a number', async () => {
    await page.goto(`${BASE}/`);
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor(T);
    await page.waitForFunction(() => {
      const tile = [...document.querySelectorAll('p')].find((p) => p.textContent === 'Published videos')?.parentElement;
      return tile && /^\d+$/.test(tile.querySelector('p:nth-of-type(2)')?.textContent?.trim() ?? '');
    }, null, { timeout: 15_000 });
  });

  await step('Disconnect Instagram: the row shows Not connected', async () => {
    await page.goto(`${BASE}/social?clientId=${clientId}`);
    await row('instagram').getByRole('button', { name: 'Disconnect Instagram' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('heading', { name: 'Disconnect Instagram?' }).waitFor(T);
    await dialog.getByRole('button', { name: 'Disconnect Instagram' }).click();
    await dialog.waitFor({ state: 'detached', timeout: 15_000 });
    await row('instagram').locator('[data-testid="account-status"][data-status="disconnected"]').waitFor(T);
    await row('instagram').getByRole('link', { name: 'Connect Instagram' }).waitFor();
    await row('youtube').locator('[data-testid="account-status"][data-status="connected"]').waitFor();
  });
  await shot(page, 'publish-11-social-disconnected.png');

  await step('dark theme: /social, /calendar and the Publish page', async () => {
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await shot(page, 'publish-12-social-dark.png');
    await page.goto(`${BASE}/calendar?clientId=${clientId}`);
    await page.locator('li[data-today] button[data-post]').first().waitFor(T);
    await shot(page, 'publish-13-calendar-dark.png');
    await page.goto(`${projectUrl}/publish`);
    await page.getByRole('list', { name: 'Posts for this version' }).waitFor(T);
    await shot(page, 'publish-14-publish-dark.png');
  });

  await step('phone width: no horizontal scroll on /social, /calendar and the Publish page', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/social?clientId=${clientId}`);
    await row('youtube').waitFor(T);
    await noHorizontalScroll(page, 'Social Accounts');
    await shot(page, 'publish-15-social-phone.png');
    await page.goto(`${BASE}/calendar?clientId=${clientId}`);
    await page.getByRole('region', { name: 'Posts on the chosen day' }).locator('button[data-post]').first().waitFor(T);
    await noHorizontalScroll(page, 'Content Calendar');
    await shot(page, 'publish-16-calendar-phone.png');
    await page.goto(`${projectUrl}/publish`);
    await page.getByRole('list', { name: 'Posts for this version' }).waitFor(T);
    await noHorizontalScroll(page, 'Publish page');
    await shot(page, 'publish-17-publish-phone.png');
    await page.setViewportSize({ width: 1360, height: 900 });
    await setThemeTo(page, 'system');
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'publish-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
