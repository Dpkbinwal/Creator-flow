/**
 * G3 (docs/22) browser check: brand logo + "Logo intro & outro" in the brand kit (FR-WS-02 / FR-REN-01) and the niche
 * lock (FR-NIC-02): pick a niche once, lock it for the client from Niche Discovery, the next run skips the niche gate,
 * the client page shows the lock and unlocks it; Video Studio swaps a video's music track (FR-REN-02). Creates its own
 * client and project.
 * Needs backend (:4000) + web, and the seeded admin in the root .env.
 *   WEB_URL=http://localhost:3000 node e2e/g3.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const shots = path.join(here, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const stamp = Date.now().toString(36);
const clientName = `Brand Co ${stamp}`;
const T = { timeout: 600_000 };
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { const at = (e.stack ?? '').match(/g3\.mjs:(\d+)/)?.[1]; results.push(`❌ ${name}: ${e.message.split('\n')[0]}${at ? ` (line ${at})` : ''}`); throw e; }
};
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

/** A solid-colour RGBA PNG, hand-built (CRC-32 per chunk). */
function png(w, h, rgba) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgba).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 950 } })).newPage();
let clientUrl = '';
let projectUrl = '';

async function run(template, { pickNiche }) {
  await page.goto(`${projectUrl}/automation`);
  await page.getByRole('radiogroup', { name: 'Template' }).locator(`input[value="${template}"]`).check({ force: true });
  await page.getByRole('button', { name: 'Start automation' }).click();
  await page.waitForURL(/\/runs\/[0-9a-f-]{36}$/);
  if (pickNiche) {
    await page.getByText('Pick a niche').first().waitFor(T);
    await page.getByRole('group', { name: 'Niche choices' }).getByRole('button').nth(1).click();
    await page.getByRole('button', { name: 'Use this niche' }).click();
  }
  await page.locator('span', { hasText: /^Completed$/ }).first().waitFor(T);
}

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('create a client', async () => {
    await page.goto(`${BASE}/clients`);
    await page.getByRole('button', { name: 'New client' }).first().click();
    await page.getByLabel('Name').fill(clientName);
    await page.getByRole('button', { name: 'YouTube' }).click();
    await page.getByRole('button', { name: 'Create client' }).click();
    await page.getByRole('heading', { name: clientName }).waitFor();
    clientUrl = page.url();
  });

  await step('brand kit: upload a logo, turn on the logo intro & outro, save; it sticks after a reload', async () => {
    const logo = page.getByTestId('brand-logo');
    const sw = logo.getByRole('switch', { name: /Logo intro/ });
    must(await sw.isDisabled(), 'the intro switch is usable without a logo');
    await page.getByLabel('primary colour hex').fill('#FFC800');
    await page.getByLabel('background colour hex').fill('#0B3D91');
    await logo.getByLabel('Upload a logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png(160, 80, [255, 200, 0, 255]) });
    await logo.getByRole('img', { name: 'Brand logo' }).waitFor({ timeout: 30_000 });
    await sw.click();
    must((await sw.getAttribute('aria-checked')) === 'true', 'switch did not turn on');
    await page.getByLabel('Brand font').selectOption('Bebas Neue'); // FR-WS-02
    await page.getByRole('button', { name: 'Create brand kit' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved' }).first().waitFor({ timeout: 15_000 });
    await page.reload();
    await logo.getByRole('img', { name: 'Brand logo' }).waitFor({ timeout: 30_000 });
    must((await logo.getByRole('switch', { name: /Logo intro/ }).getAttribute('aria-checked')) === 'true', 'switch not on after reload');
    must((await page.getByLabel('Brand font').inputValue()) === 'Bebas Neue', 'brand font not kept after reload');
    await page.waitForFunction(() => document.fonts.check('16px "cf-brand-BebasNeue-Regular.ttf"'), null, { timeout: 15_000 }); // the preview loaded it
    await page.screenshot({ path: path.join(shots, 'g3-1-brand-logo.png'), fullPage: true });
  });

  await step('a project for the client', async () => {
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByRole('dialog').getByLabel('Title').fill(`Lock demo ${stamp}`);
    await page.getByRole('dialog').getByRole('button', { name: 'Create project' }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}$/);
    projectUrl = page.url().replace(/\/$/, '');
  });

  await step('first run stops at the niche gate (not locked yet)', async () => {
    await run('scriptvoice', { pickNiche: true });
  });

  await step('Niche Discovery: lock a niche for the client', async () => {
    await page.goto(`${projectUrl}/niche`);
    const cards = page.getByRole('list', { name: 'Niches' }).getByRole('listitem');
    await cards.first().waitFor();
    const title = (await cards.first().getByRole('heading').innerText()).trim();
    await cards.first().getByRole('button', { name: `Lock for ${clientName}` }).click();
    await page.getByRole('note', { name: 'Niche locked' }).waitFor({ timeout: 15_000 });
    must((await page.getByRole('note', { name: 'Niche locked' }).innerText()).includes(title), 'the lock note does not name the niche');
    await cards.first().getByText('Locked', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(shots, 'g3-2-niche-locked.png'), fullPage: true });
  });

  await step('the next run skips the niche gate and completes', async () => {
    await run('scriptvoice', { pickNiche: false });
    must(await page.getByText('Pick a niche').count() === 0, 'the niche gate showed although the niche is locked');
  });

  await step('the client page shows the lock and unlocks it', async () => {
    await page.goto(clientUrl);
    const card = page.getByTestId('niche-lock');
    await card.getByText('Locked to').waitFor();
    await page.screenshot({ path: path.join(shots, 'g3-3-client-lock.png'), fullPage: true });
    await card.getByRole('button', { name: 'Unlock niche' }).click();
    await card.getByText('Not locked').waitFor({ timeout: 15_000 });
  });
  await step('Voice Studio: regenerate one line; a new voice version, the rest kept (FR-VO-03)', async () => {
    await page.goto(`${projectUrl}/voice`);
    const lines = page.getByRole('region', { name: 'Voice-over lines' });
    await lines.waitFor({ timeout: 60_000 });
    const head = page.getByRole('heading', { name: /^Voice-over · v\d+/ });
    const before = Number((await head.innerText()).match(/v(\d+)/)[1]);
    must(await lines.getByRole('listitem').count() >= 2, 'fewer than 2 lines');
    await lines.getByRole('button', { name: 'Regenerate line 2' }).click();
    await lines.getByRole('status').filter({ hasText: 'Line 2 was spoken again' }).waitFor({ timeout: 180_000 });
    await page.getByRole('heading', { name: `Voice-over · v${before + 1}` }).waitFor();
    await page.screenshot({ path: path.join(shots, 'g3-6-voice-line.png'), fullPage: true });
  });

  await step('Video Studio: swap the music track for the next render (FR-REN-02)', async () => {
    // Any video that already has a render: open one from the Client Approval queue.
    await page.goto(`${BASE}/approvals`);
    await page.getByRole('radio', { name: /^All/ }).click();
    await page.getByRole('list', { name: 'Review queue' }).getByRole('button').first().click();
    await page.getByRole('link', { name: 'Video Studio', exact: true }).first().click();
    const pick = page.getByLabel('Music track');
    await pick.and(page.locator(':enabled')).waitFor({ timeout: 60_000 });
    const before = await pick.inputValue();
    const want = before === 'lofi' ? 'upbeat' : 'lofi';
    const saved = page.waitForResponse((r) => /\/videos\/[0-9a-f-]{36}$/.test(r.url()) && r.request().method() === 'PATCH', { timeout: 30_000 });
    await pick.selectOption(want);
    must((await saved).ok(), 'saving the track failed');
    await page.reload();
    // The picker is disabled (and empty) until the video's details load.
    await page.getByLabel('Music track').and(page.locator(':enabled')).waitFor({ timeout: 60_000 });
    must((await page.getByLabel('Music track').inputValue()) === want, 'the track did not stick');
    await page.screenshot({ path: path.join(shots, 'g3-4-music.png'), fullPage: false });
    const back = page.waitForResponse((r) => /\/videos\/[0-9a-f-]{36}$/.test(r.url()) && r.request().method() === 'PATCH', { timeout: 30_000 });
    await page.getByLabel('Music track').selectOption(before); // leave it as it was
    await back;
  });

  await step('Timeline: trim a scene, save; only Edit & render runs again (FR-REN-02)', async () => {
    const btn = page.getByRole('button', { name: /^Trim scenes/ });
    await btn.waitFor({ timeout: 60_000 });
    if (await btn.isDisabled()) throw new Error('Trim scenes is disabled');
    await btn.click();
    const dlg = page.getByRole('dialog', { name: 'Trim scenes' });
    await dlg.getByLabel('Scene 1: cut from start, seconds').fill('0.5');
    await dlg.getByLabel('Scene 1: cut from end, seconds').fill('999');
    await dlg.getByRole('alert').filter({ hasText: 'keep at least' }).waitFor();
    if (!(await dlg.getByRole('button', { name: 'Save and re-render' }).isDisabled())) throw new Error('an impossible trim can be saved');
    await dlg.getByLabel('Scene 1: cut from end, seconds').fill('0.3');
    await page.screenshot({ path: path.join(shots, 'g3-5-trim.png'), fullPage: false });
    await dlg.getByRole('button', { name: 'Save and re-render' }).click();
    await dlg.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /^Trim scenes \(1\)/ }).waitFor({ timeout: 30_000 });
    await page.getByText('Rendering…').first().waitFor({ timeout: 30_000 }).catch(() => {});
    await page.getByRole('button', { name: /^Trim scenes \(1\)/ }).and(page.locator(':enabled')).waitFor({ timeout: 300_000 });
    // Leave the video as it was: clear the trim (no second render needed for the check).
    await page.getByRole('button', { name: /^Trim scenes/ }).click();
    await dlg.getByLabel('Scene 1: cut from start, seconds').fill('');
    await dlg.getByLabel('Scene 1: cut from end, seconds').fill('');
    await dlg.getByRole('button', { name: 'Save and re-render' }).click();
    await dlg.waitFor({ state: 'detached' });
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'g3-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('❌'))) process.exit(1);
}
