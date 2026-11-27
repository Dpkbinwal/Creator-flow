/**
 * Phase F5 browser check of "Ask CreatorFlow", driven like a user:
 * sign in → the floating button opens the panel (suggestions, focus in the input, Escape closes it and focus returns) →
 * a how-to question answers from the help library and "Take me there" opens Social Accounts → the health check
 * answers → a run that fails on purpose (image scene 2) shows "Ask why" on its red bar → the panel opens about that
 * run, explains it and offers "Retry scene 2" → Confirm retries it and the failure clears → asking for a person
 * offers support; the form sends a request that appears under "Your requests" → (platform admins) the Admin Panel
 * Support page shows it with the conversation; resolving it with a reply shows the reply to the user → phone width
 * (390 px): the panel is full screen with no horizontal scroll → dark theme. No console errors.
 * Screenshots: e2e/screenshots/assistant-*.png. Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.
 *   node e2e/assistant.mjs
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
const T = { timeout: 600_000 };
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};
const skip = (name, why) => results.push(`➖ ${name} (skipped: ${why})`);
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(m.text()); });
const me = async () => (await page.request.get(`${BASE}/api/v1/me`)).json();
const post = async (url, data) => {
  const r = await page.request.post(`${BASE}/api/v1${url}`, { data, headers: { 'X-CSRF-Token': (await me()).csrfToken } });
  if (!r.ok()) throw new Error(`${url} → ${r.status()} ${await r.text()}`);
  return r.json();
};
async function setThemeTo(want) {
  const btn = page.getByRole('button', { name: /^Theme:/ });
  for (let i = 0; i < 3; i++) {
    const label = (await btn.getAttribute('aria-label')) ?? '';
    if (label.startsWith(`Theme: ${want}`)) return;
    await btn.click();
    await page.waitForFunction((b) => document.querySelector('[aria-label^="Theme:"]')?.getAttribute('aria-label') !== b, label);
  }
}
const panel = () => page.getByTestId('assistant-panel');
const lastAnswer = () => panel().getByTestId('assistant-answer').last();
const askInPanel = async (q) => {
  const before = await panel().getByTestId('assistant-answer').count();
  await panel().getByLabel('Ask a question').fill(q);
  await panel().getByLabel('Ask a question').press('Enter');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="assistant-answer"]').length > n, before, { timeout: 30_000 });
};

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL ?? 'admin@creatorflow.local');
    await page.getByLabel('Password', { exact: true }).fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL(`${BASE}/`);
  });

  await step('the floating button opens the panel; Escape closes it and focus returns', async () => {
    const open = page.getByRole('button', { name: 'Ask CreatorFlow' });
    await open.click();
    await panel().waitFor();
    await panel().getByRole('heading', { name: 'Ask CreatorFlow' }).waitFor();
    await panel().getByRole('button', { name: 'How do I connect a YouTube channel?' }).waitFor();
    expect(await page.evaluate(() => document.activeElement?.id) === 'assistant-input', 'the question box is not focused');
    await page.screenshot({ path: path.join(shots, 'assistant-1-open.png') });
    await page.keyboard.press('Escape');
    await panel().waitFor({ state: 'detached' });
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) === 'Ask CreatorFlow', 'focus did not return to the button');
  });

  await step('a how-to question answers from the help library; "Take me there" opens Social Accounts', async () => {
    await page.getByRole('button', { name: 'Ask CreatorFlow' }).click();
    await panel().getByRole('button', { name: 'New chat' }).click();
    await askInPanel('How do I connect a YouTube channel?');
    await lastAnswer().getByText('"Connect YouTube"', { exact: false }).waitFor();
    await lastAnswer().getByRole('button', { name: 'Take me there' }).click();
    await page.waitForURL(`${BASE}/social`);
    await panel().waitFor(); // the panel stays open on desktop
  });

  await step('the health check answers about the whole workspace', async () => {
    await askInPanel('Is anything wrong in my workspace?');
    const t = await lastAnswer().innerText();
    expect(/needs attention|found nothing wrong/.test(t), `unexpected answer: ${t.slice(0, 120)}`);
    await page.screenshot({ path: path.join(shots, 'assistant-2-answers.png') });
    await panel().getByRole('button', { name: 'Close assistant' }).click();
  });

  let runId;
  await step('a run that fails on purpose (image scene 2) shows "Ask why" on its red bar', async () => {
    const clients = await (await page.request.get(`${BASE}/api/v1/clients?limit=1`)).json();
    const clientId = (clients.items ?? clients)[0]?.id;
    expect(clientId, 'the seeded workspace has no client');
    const project = await post('/projects', { clientId, title: `Assistant check ${new Date().toISOString().slice(11, 19)}` });
    const run = await post(`/projects/${project.id}/runs`, { templateKey: 'topic', topic: 'Three quick latte art tips', simulate: { failScene: { node: 'image', sceneNo: 2, kind: 'permanent', times: 1 } } });
    runId = run.id ?? run.runId;
    await page.goto(`${BASE}/runs/${runId}`);
    await page.getByText('Image generation failed').first().waitFor(T);
    await page.getByTestId('ask-why').waitFor();
  });

  await step('"Ask why" explains that run and offers "Retry scene 2"; Confirm retries it and the failure clears', async () => {
    await page.getByTestId('ask-why').click();
    await panel().getByText('About this run').waitFor();
    await lastAnswer().waitFor({ timeout: 30_000 });
    const t = await lastAnswer().innerText();
    expect(t.includes('Image generation') && /scene 2/i.test(t), `answer does not explain the run: ${t.slice(0, 160)}`);
    await page.screenshot({ path: path.join(shots, 'assistant-3-ask-why.png') });
    await lastAnswer().getByRole('button', { name: 'Retry scene 2' }).click();
    await panel().getByRole('group', { name: 'Confirm action' }).waitFor();
    await panel().getByTestId('assistant-confirm').click();
    await panel().getByText('Scene 2 is retrying.').waitFor({ timeout: 30_000 });
    await page.getByText('Image generation failed').first().waitFor({ state: 'detached', timeout: 120_000 });
  });

  let ticketNumber;
  await step('asking for a person offers support; the request appears under "Your requests"', async () => {
    await askInPanel('Can I talk to a real person about this run?');
    await lastAnswer().getByRole('button', { name: 'Send to CreatorFlow support' }).click();
    await panel().getByLabel(/Anything to add/).fill('Browser check: please ignore.');
    await panel().getByTestId('assistant-send-ticket').click();
    const sent = await panel().getByText(/Sent as request #\d+/).textContent({ timeout: 30_000 });
    ticketNumber = /#(\d+)/.exec(sent)[1];
    await panel().getByTestId('assistant-requests-toggle').click();
    await panel().getByTestId('assistant-requests').getByText(`#${ticketNumber}`).waitFor();
    await page.screenshot({ path: path.join(shots, 'assistant-4-requests.png') });
    await panel().getByRole('button', { name: 'Close assistant' }).click();
  });

  const who = await me();
  const mfa = who.platformRole === 'none' ? null : await (await page.request.get(`${BASE}/api/v1/platform/mfa`)).json();
  if (who.platformRole === 'none') {
    skip('Admin Panel → Support shows the request; resolving it shows the reply to the user', 'the seeded admin is not a platform admin');
  } else if ((mfa.required || mfa.enabled) && !mfa.verified) {
    skip('Admin Panel → Support shows the request; resolving it shows the reply to the user', "the Admin Panel needs this admin's authenticator code (covered by test/assistant.spec.ts)");
  } else {
    await step('Admin Panel → Support shows the request with the conversation; the reply reaches the user', async () => {
      await page.goto(`${BASE}/admin/support`);
      await page.getByTestId('ticket-row').filter({ hasText: `#${ticketNumber}` }).click();
      await page.getByTestId('ticket-detail').getByText('Browser check: please ignore.').waitFor();
      await page.getByTestId('ticket-detail').getByRole('listitem').filter({ hasText: 'Can I talk to a real person about this run?' }).first().waitFor(); // the transcript
      await page.getByLabel('Reply to the user').fill('Thanks, we looked at it. Retrying fixed it.');
      await page.getByTestId('ticket-resolve').click();
      await page.getByTestId('ticket-detail').getByText('Resolved').waitFor();
      // The answer is rendered (no raw markdown) and its links are plain text: they point into the customer's workspace.
      const transcript = await page.getByTestId('ticket-detail').getByRole('list').innerText();
      expect(!transcript.includes('**') && !transcript.includes(']('), 'raw markdown in the Admin Panel transcript');
      // Tidy up: resolve any request an earlier run of this check left open.
      const headers = { 'X-CSRF-Token': (await me()).csrfToken };
      for (const t of await (await page.request.get(`${BASE}/api/v1/platform/support-tickets?status=open`)).json()) {
        if (t.summary.includes('Browser check: please ignore.')) await page.request.patch(`${BASE}/api/v1/platform/support-tickets/${t.id}`, { data: { status: 'resolved', adminNote: 'Browser check (automatic).' }, headers });
      }
      await page.screenshot({ path: path.join(shots, 'assistant-5-admin-support.png'), fullPage: true });
      await page.goto(`${BASE}/`);
      await page.getByRole('button', { name: 'Ask CreatorFlow' }).click();
      await panel().getByTestId('assistant-requests-toggle').click();
      const mine = panel().getByTestId('assistant-requests').getByRole('listitem').filter({ hasText: `#${ticketNumber}` });
      await mine.getByText('Thanks, we looked at it. Retrying fixed it.').waitFor();
      await mine.getByText('Resolved').waitFor();
      await panel().getByRole('button', { name: 'Close assistant' }).click();
    });
  }

  await step('desktop: the page reflows beside the open panel instead of hiding under it', async () => {
    await page.goto(`${BASE}/runs/${runId}`);
    await page.getByRole('button', { name: 'Ask CreatorFlow' }).click();
    await panel().waitFor();
    const main = await page.locator('main').boundingBox();
    const side = await panel().boundingBox();
    expect(main && side && main.x + main.width <= side.x + 1, `the page runs under the panel (${main?.x + main?.width} > ${side?.x})`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'horizontal scroll with the panel open');
    await panel().getByRole('button', { name: 'Close assistant' }).click();
    expect(await page.evaluate(() => document.body.style.paddingRight === ''), 'the page did not reflow back after closing');
  });

  let theme = 'light';
  await step('phone width (390 px): the panel is full screen with no horizontal scroll, in light and dark', async () => {
    theme = ((await page.getByRole('button', { name: /^Theme:/ }).getAttribute('aria-label')) ?? 'Theme: light').startsWith('Theme: dark') ? 'dark' : 'light';
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/`);
    await page.getByRole('button', { name: 'Ask CreatorFlow' }).click();
    const box = await panel().boundingBox();
    expect(box && box.width >= 389, `panel is ${box?.width}px wide on a phone`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'horizontal scroll at 390 px');
    await page.screenshot({ path: path.join(shots, 'assistant-6-phone.png') });
    await panel().getByRole('button', { name: 'Close assistant' }).click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setThemeTo('dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Ask CreatorFlow' }).click();
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark') || document.documentElement.dataset.theme === 'dark'), 'dark theme did not apply');
    await page.screenshot({ path: path.join(shots, 'assistant-7-phone-dark.png') });
    await panel().getByRole('button', { name: 'Close assistant' }).click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setThemeTo(theme); // leave the user's theme as it was
  });

  await step('no console errors', async () => { expect(!errors.length, errors.slice(0, 3).join(' | ')); });
} catch {
  await page.screenshot({ path: path.join(shots, 'assistant-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
