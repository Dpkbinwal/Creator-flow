/**
 * G5 (docs/22), NFR-PRV-04 client offboarding, browser check: on a new client's page an admin starts "Export and
 * remove" (confirm), waits for the zip, downloads it (a real zip), types the client's name, deletes, and lands on the
 * client list with a confirmation; the client page is gone. Creates and removes its own client.
 * Needs backend (:4000, with workers: the export runs on the offboarding tick) + web, and the seeded admin in the root .env.
 *   WEB_URL=http://localhost:3000 node e2e/offboarding.mjs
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
const stamp = Date.now().toString(36);
const clientName = `Leaving Co ${stamp}`;
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✅ ${name}`); }
  catch (e) { results.push(`❌ ${name}: ${e.message.split('\n')[0]}`); throw e; }
};
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, acceptDownloads: true });
const page = await ctx.newPage();
let clientUrl = '';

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

  const card = page.getByTestId('client-offboarding');
  await step('"Export and remove" asks first, then prepares the zip', async () => {
    await card.getByRole('button', { name: 'Export and remove' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByText(`Export and remove ${clientName}?`).waitFor();
    await confirm.getByRole('button', { name: 'Start export' }).click();
    await card.getByText(/Preparing the export|Export ready/).first().waitFor({ timeout: 15_000 });
    await card.getByText('Export ready').waitFor({ timeout: 120_000 });
    await page.screenshot({ path: path.join(shots, 'offboarding-1-ready.png'), fullPage: true });
  });

  await step('the download is a zip', async () => {
    const [dl] = await Promise.all([page.waitForEvent('download'), card.getByRole('link', { name: /^Download zip/ }).click()]);
    const file = path.join(shots, `offboarding-${stamp}.zip`);
    await dl.saveAs(file);
    const head = fs.readFileSync(file).subarray(0, 2).toString('latin1');
    fs.rmSync(file, { force: true });
    must(head === 'PK', `not a zip (starts with ${JSON.stringify(head)})`);
  });

  await step('delete stays disabled until the exact name is typed', async () => {
    const del = card.getByRole('button', { name: 'Delete client data' });
    must(await del.isDisabled(), 'delete enabled before typing the name');
    await card.getByLabel('Client name to confirm').fill(clientName.toLowerCase());
    must(await del.isDisabled(), 'delete enabled for a name with the wrong case');
    await card.getByLabel('Client name to confirm').fill(clientName);
    must(await del.isEnabled(), 'delete still disabled with the exact name');
  });

  await step('delete removes the client and confirms on the list', async () => {
    await card.getByRole('button', { name: 'Delete client data' }).click();
    await page.waitForURL(/\/clients$/, { timeout: 60_000 });
    await page.getByRole('status').filter({ hasText: `${clientName} and all of its data were deleted` }).waitFor();
    await page.screenshot({ path: path.join(shots, 'offboarding-2-deleted.png'), fullPage: true });
    must(await page.getByRole('link', { name: new RegExp(clientName) }).count() === 0, 'the client is still listed');
  });

  await step('the old client page now says it was not found', async () => {
    await page.goto(clientUrl);
    await page.getByText(/not found/i).first().waitFor({ timeout: 15_000 });
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'offboarding-failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('❌'))) process.exit(1);
}
