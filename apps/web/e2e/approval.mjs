/**
 * Phase 6 browser check of client approval (E2E-05: client review on a phone), driven like a user:
 * admin signs in → creates a client + project → New run: template "topic", 15 s, Cheap → the run waits for client
 * approval → Send for review on the run page → copy the URL → open the portal in a fresh phone context (390×844,
 * no cookies) → enter a name → comment at a timestamp → Request changes with a comment → the app shows
 * "Changes requested" and the comment → Re-render in the Video Studio → the run waits for approval again → Send for
 * review again → the old link shows "replaced" → the new link on the phone → Approve → the run completes → the
 * Client Approval queue shows Approved. Also: an invalid token shows the invalid-link page; a revoked link stops
 * working; no horizontal scroll at 390 px on the portal and on /approvals. Screenshots: portal light + dark, /approvals.
 * Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/approval.mjs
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
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE }).catch(() => {});
const page = await context.newPage();
page.on('dialog', (d) => d.accept());
// The client's phone: its own context, so no session cookie, no CSRF token, nothing from the team's browser.
const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const phone = await phoneCtx.newPage();
phone.on('dialog', (d) => d.accept());

const LONG = { timeout: 600_000 }; // a full topic run with rendering
const T = { timeout: 60_000 };
const shot = (p, name) => p.screenshot({ path: path.join(shots, name), fullPage: true });
const noHorizontalScroll = async (p, where) => {
  const ok = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  if (!ok) throw new Error(`${where} scrolls horizontally at phone width`);
};
const title = `Approval demo ${stamp}`;
const clientName = `Approval Client ${stamp}`;
const reviewer = 'Meera Nair';
const commentText = `Make the product name bigger here (${stamp}).`;
const changeText = `Please say “café owners” in the hook (${stamp}).`;
let projectUrl = '';
let runUrl = '';
let firstUrl = '';
let secondUrl = '';
let firstVersion = 0;

const approvalRegion = () => page.getByRole('region', { name: 'Client approval', exact: true }).first();

/** Waits until the run waits for client approval (overriding QC if a check fails); returns the version on the card. */
async function waitForApprovalGate(notVersion = 0) {
  const qcGate = page.getByRole('region', { name: 'Quality control needs review' });
  const failed = page.locator('[data-testid="run-status"][data-status="failed"] > *').first();
  const ready = page.locator('[data-testid="run-status"][data-status="waiting"]').getByText('Waiting for client');
  for (let i = 0; i < 4; i++) {
    await ready.or(qcGate).or(failed).first().waitFor(LONG);
    if (await failed.isVisible()) throw new Error(`run failed: ${(await page.locator('.bg-bad-soft').first().textContent().catch(() => '')) || 'see the screenshot'}`);
    if (await qcGate.isVisible()) {
      results.push('ℹ️  QC failed on the render: overriding with a reason');
      await qcGate.getByLabel(/^Reason for overriding/).fill('E2E: accepted for the browser test of client approval.');
      await qcGate.getByRole('button', { name: 'Override and continue' }).click();
      await qcGate.waitFor({ state: 'detached', timeout: 60_000 });
      continue;
    }
    break;
  }
  const region = approvalRegion();
  await region.waitFor(T);
  // The card names the version it waits on, e.g. "…this exact version (v2)."
  const handle = await page.waitForFunction((old) => {
    const el = document.querySelector('[role="region"][aria-label="Client approval"]');
    const m = el?.textContent?.match(/exact version \(v(\d+)\)/);
    return m && Number(m[1]) !== old ? Number(m[1]) : null;
  }, notVersion, LONG);
  return Number(await handle.jsonValue());
}

/** Run page → Send for review → returns the review URL shown once in the dialog. */
async function sendForReview(message) {
  const region = approvalRegion();
  await region.getByRole('button', { name: /^(Send for review|Copy a new link)$/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('heading', { name: /^Send v\d+ for review$/ }).waitFor(T);
  const tomorrow = new Date(Date.now() + 26 * 3600_000);
  const pad = (n) => String(n).padStart(2, '0');
  await dialog.getByLabel('Due by (optional)').fill(`${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T17:00`);
  await dialog.getByLabel('Message to the client (optional)').fill(message);
  await dialog.getByLabel('Link works for').selectOption('7');
  await dialog.getByRole('button', { name: 'Create review link' }).click();
  await dialog.getByRole('heading', { name: 'Review link ready' }).waitFor(T);
  const url = await dialog.getByTestId('review-url').inputValue();
  if (!/\/review\/[^/?#]+$/.test(url)) throw new Error(`unexpected review URL shape: ${url.replace(/\/review\/.+/, '/review/<token>')}`);
  // Copy link is the main action; the clipboard may be blocked headless, then the page says how to copy by hand.
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  await dialog.getByText(/Copied to the clipboard\.|Copy is blocked here/).waitFor({ timeout: 5000 });
  const note = (await dialog.getByTestId('email-note').textContent())?.trim(); // the server's note: email delivery arrives later
  if (!note) throw new Error('no email note in the result');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await dialog.waitFor({ state: 'detached' });
  return url;
}

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('sidebar: Client Approval is a real link', async () => {
    const link = page.getByRole('link', { name: /^Client Approval/ });
    await link.waitFor(T);
    if ((await link.getAttribute('href')) !== '/approvals') throw new Error('Client Approval does not link to /approvals');
  });

  await step('create a client and project', async () => {
    await page.goto(`${BASE}/clients`);
    await page.getByRole('button', { name: 'New client' }).first().click();
    await page.getByLabel('Name').fill(clientName);
    await page.getByRole('button', { name: 'YouTube' }).click();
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
    firstVersion = await waitForApprovalGate();
    // The internal approve stays for admins (other e2e tests use it).
    await approvalRegion().getByRole('button', { name: /Approve on the client's behalf/ }).waitFor();
  });

  await step('run page: Send for review shows the link once, with Copy link and the email note', async () => {
    firstUrl = await sendForReview('First cut for your review. Check the hook, please.');
    await approvalRegion().locator('[data-testid="approval-status"] > *').waitFor(T);
    await approvalRegion().getByRole('link', { name: /Open in Client Approval/ }).waitFor(T);
  });
  await shot(page, 'approval-1-run-sent.png');

  await step('portal (phone, no cookies): loads with the player first and no app chrome', async () => {
    await phone.goto(firstUrl);
    await phone.getByRole('heading', { name: title, level: 1 }).waitFor(T);
    if ((await phoneCtx.cookies()).length) throw new Error('the portal set or used cookies');
    if (await phone.locator('aside[aria-label="Main navigation"]').count()) throw new Error('the portal shows the app sidebar');
    await phone.locator('video[data-review-player]').waitFor(T);
    await phone.getByText('First cut for your review. Check the hook, please.').waitFor();
    const ref = await phone.locator('meta[name="referrer"]').getAttribute('content').catch(() => null);
    if (ref !== 'no-referrer') throw new Error(`referrer meta is ${ref}`);
    await noHorizontalScroll(phone, 'Review portal');
  });
  await shot(phone, 'approval-2-portal-light.png');

  await step('portal: enter a name, comment at a timestamp', async () => {
    await phone.getByLabel('Your name').fill(reviewer);
    await phone.getByRole('button', { name: 'Continue' }).click();
    await phone.getByText(`Commenting as ${reviewer}`).first().waitFor();
    // Wait for the video's metadata, then jump +5 s with the L key on the timeline.
    await phone.waitForFunction(() => (document.querySelector('video[data-review-player]')?.readyState ?? 0) >= 1, null, T);
    const slider = phone.getByRole('slider', { name: /position$/ });
    await slider.focus();
    await phone.keyboard.press('l');
    const btn = phone.getByRole('button', { name: /^Comment at 0:0[1-9]$/ });
    await btn.waitFor({ timeout: 10_000 });
    await phone.getByLabel(/^Your comment at/).fill(commentText);
    await btn.click();
    await phone.getByRole('list', { name: 'Comments' }).getByText(commentText).waitFor(T);
    await phone.getByRole('button', { name: new RegExp(`^Jump to comment at 0:0[1-9] · ${reviewer}`) }).waitFor(); // marker on the timeline
  });

  await soft('portal: clicking a comment time seeks the player', async () => {
    await phone.getByRole('button', { name: /^Jump to 0:0[1-9]$/ }).first().click();
    await phone.waitForFunction(() => (document.querySelector('video[data-review-player]')?.currentTime ?? 0) >= 1, null, { timeout: 5000 });
  });

  await step('portal: Request changes needs a comment, then sends it', async () => {
    await phone.getByRole('button', { name: 'Request changes' }).click();
    const dialog = phone.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Send change request' }).click();
    await dialog.getByText('Say what should change (at least a few words).').waitFor(); // required (FR-APR-04)
    await dialog.getByLabel('What should change?').fill(changeText);
    await dialog.getByRole('button', { name: 'Send change request' }).click();
    await phone.getByText('Your change request was sent.').first().waitFor(T);
    if (await phone.getByRole('button', { name: 'Approve this version' }).count()) throw new Error('decision buttons still shown after deciding');
  });
  await shot(phone, 'approval-3-portal-changes-sent.png');

  await step('app: the run shows "Changes requested" with the client\'s comment', async () => {
    await page.goto(runUrl);
    await page.locator('[data-testid="run-status"][data-status="waiting"]').getByText('Changes requested').waitFor(T);
    const region = page.getByRole('region', { name: 'Changes requested' });
    await region.getByText(changeText).first().waitFor(T);
    await region.getByText(reviewer).first().waitFor();
  });
  await shot(page, 'approval-4-run-changes.png');

  await step('Client Approval: the queue lists it and the detail shows the comments', async () => {
    await page.getByRole('link', { name: /^Client Approval/ }).click();
    await page.getByRole('heading', { name: 'Client Approval', level: 1 }).waitFor();
    const row = page.getByRole('list', { name: 'Review queue' }).getByRole('button', { name: new RegExp(title) });
    await row.first().click();
    const detail = page.getByRole('region', { name: new RegExp(`^Approval: ${title}`) });
    await detail.getByRole('list', { name: 'Comments' }).getByText(commentText).waitFor(T);
    await detail.getByText(changeText).first().waitFor();
    await detail.getByRole('list', { name: 'Review links' }).waitFor();
  });
  await shot(page, 'approval-5-queue-changes-light.png');

  await soft('Client Approval: the team replies to the client', async () => {
    const detail = page.getByRole('region', { name: new RegExp(`^Approval: ${title}`) });
    await detail.getByRole('button', { name: 'Reply' }).first().click();
    await detail.getByLabel(new RegExp(`^Reply to ${reviewer}`)).fill('Thanks, we will fix it in the next version.');
    await detail.getByRole('button', { name: 'Send reply' }).click();
    await detail.getByText('Thanks, we will fix it in the next version.').waitFor(T);
  });

  await step('Video Studio: Re-render makes a new version; the run waits for approval again', async () => {
    await page.goto(`${projectUrl}/video#edit`);
    await page.getByRole('heading', { name: 'AI Video Studio', level: 1 }).waitFor();
    await page.locator('video[data-final]').waitFor(T);
    await page.getByRole('button', { name: /^Re-render$/ }).click(T);
    await page.goto(runUrl);
    const v2 = await waitForApprovalGate(firstVersion);
    if (v2 <= firstVersion) throw new Error(`expected a newer version than v${firstVersion}, got v${v2}`);
  });

  await step('run page: Send for review again', async () => {
    secondUrl = await sendForReview('Second cut with your changes.');
    if (secondUrl === firstUrl) throw new Error('the new link is the same as the old one');
  });

  await step('portal: the old link says the version was replaced (read-only)', async () => {
    await phone.goto(firstUrl);
    await phone.getByText(/This version was replaced by (version \d+|a newer one)\./).first().waitFor(T);
    if (await phone.getByRole('button', { name: 'Approve this version' }).count()) throw new Error('a replaced version still offers Approve');
  });
  await shot(phone, 'approval-6-portal-replaced.png');

  await step('portal: the new link → Approve this version (confirmed)', async () => {
    await phone.goto(secondUrl);
    await phone.getByRole('heading', { name: title, level: 1 }).waitFor(T);
    await phone.getByText(`Commenting as ${reviewer}`).first().waitFor(); // the name is remembered on this device
    await noHorizontalScroll(phone, 'Review portal (new version)');
    await phone.getByRole('button', { name: 'Approve this version' }).click();
    const dialog = phone.getByRole('dialog');
    await dialog.getByRole('heading', { name: /^Approve version \d+\?$/ }).waitFor();
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
    await phone.getByText('Thank you, version approved.').first().waitFor(T);
    await phone.getByText(new RegExp(`Approved by ${reviewer}`)).first().waitFor();
  });
  await shot(phone, 'approval-7-portal-approved-light.png');

  await step('portal: dark theme follows the device', async () => {
    await phone.emulateMedia({ colorScheme: 'dark' });
    await phone.waitForFunction(() => getComputedStyle(document.body).backgroundColor !== 'rgb(250, 250, 250)');
    await shot(phone, 'approval-8-portal-approved-dark.png');
    await phone.emulateMedia({ colorScheme: 'light' });
  });

  await step('app: the run continues past approval and completes (publish is off for "topic")', async () => {
    await page.goto(runUrl);
    await page.locator('[data-testid="run-status"][data-status="completed"] > *').first().waitFor(LONG);
  });

  await step('Client Approval: the queue shows it as Approved', async () => {
    await page.goto(`${BASE}/approvals`);
    await page.getByRole('heading', { name: 'Client Approval', level: 1 }).waitFor();
    await page.getByRole('radio', { name: /^Approved/ }).click();
    const row = page.getByRole('list', { name: 'Review queue' }).getByRole('button', { name: new RegExp(title) }).first();
    await row.waitFor(T);
    await row.locator('[data-testid="approval-status"][data-status="approved"] > *').waitFor(T);
    await row.click();
    await page.getByRole('note', { name: 'Decision' }).getByText(new RegExp(`Approved by ${reviewer}`)).first().waitFor(T);
  });
  await shot(page, 'approval-9-queue-approved-light.png');

  await soft('Client Approval: revoking the old link makes it invalid', async () => {
    await page.getByRole('radio', { name: /^All/ }).click();
    const old = page.getByRole('list', { name: 'Review queue' }).getByRole('button', { name: new RegExp(title) })
      .filter({ has: page.locator('[data-testid="approval-status"][data-status="void"]') }).first();
    await old.click();
    const detail = page.getByRole('region', { name: new RegExp(`^Approval: ${title} v${firstVersion}$`) });
    await detail.getByRole('button', { name: /^Revoke the link/ }).first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke link' }).click(); // the confirm step
    await detail.getByRole('list', { name: 'Review links' }).getByText('Revoked').first().waitFor(T);
    await phone.goto(firstUrl);
    await phone.getByRole('heading', { name: 'This review link is no longer valid' }).waitFor(T);
  });

  await step('portal: an invalid token shows the invalid-link page', async () => {
    await phone.goto(`${BASE}/review/not-a-real-token-${stamp}`);
    await phone.getByRole('heading', { name: 'This review link is no longer valid', level: 1 }).waitFor(T);
    await noHorizontalScroll(phone, 'Invalid review link');
  });
  await shot(phone, 'approval-10-portal-invalid.png');

  await step('Client Approval: dark theme and no horizontal scroll at 390 px', async () => {
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.getByRole('radio', { name: /^All/ }).click();
    await shot(page, 'approval-11-queue-dark.png');
    await setThemeTo(page, 'system');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/approvals`);
    await page.getByRole('heading', { name: 'Client Approval', level: 1 }).waitFor();
    await page.getByRole('list', { name: 'Review queue' }).waitFor(T);
    await noHorizontalScroll(page, 'Client Approval');
    await shot(page, 'approval-12-queue-phone.png');
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'approval-failure.png'), fullPage: true }).catch(() => {});
  await phone.screenshot({ path: path.join(shots, 'approval-failure-phone.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
