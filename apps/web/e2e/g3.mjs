/**
 * G3 (docs/22) browser check: brand logo + "Logo intro & outro" in the brand kit (FR-WS-02 / FR-REN-01) and the niche
 * lock (FR-NIC-02): pick a niche once, lock it for the client from Niche Discovery, the next run skips the niche gate,
 * the client page shows the lock and unlocks it. Creates its own client and project.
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
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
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
    await page.getByRole('button', { name: 'Create brand kit' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved' }).first().waitFor({ timeout: 15_000 });
    await page.reload();
    await logo.getByRole('img', { name: 'Brand logo' }).waitFor({ timeout: 30_000 });
    must((await logo.getByRole('switch', { name: /Logo intro/ }).getAttribute('aria-checked')) === 'true', 'switch not on after reload');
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
} catch {
  await page.screenshot({ path: path.join(shots, 'g3-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('❌'))) process.exit(1);
}
