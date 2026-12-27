// Quick look at a produced episode on a busy machine: shortens one episode to a line per segment (so the local voices
// finish fast), produces it and screenshots the master panel in light and dark.
//   EPISODE=<id> node e2e/audio-master-quick.mjs   (scratch helper for docs/39; BASE defaults to WEB_URL)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.BASE ?? process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = path.resolve(here, 'screenshots/audio-mode');
fs.mkdirSync(OUT, { recursive: true });
const ID = process.env.EPISODE;
const errors = [];

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
const theme = (t) => page.evaluate((x) => {
  const d = document.documentElement;
  if (x === 'dark') { d.dataset.lightPalette = d.getAttribute('data-palette') ?? ''; d.setAttribute('data-palette', 'creatorflow'); }
  else if (d.dataset.lightPalette !== undefined) d.setAttribute('data-palette', d.dataset.lightPalette);
  d.setAttribute('data-theme', x);
}, t);
const call = (method, url, body, ifMatch) => page.evaluate(async ({ method, url, body, ifMatch }) => {
  const me = await (await fetch('/api/v1/me')).json();
  const csrf = me.csrfToken ?? me.data?.csrfToken;
  const r = await fetch(`/api/v1${url}`, { method, headers: { 'content-type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...(ifMatch ? { 'If-Match': ifMatch } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, etag: r.headers.get('etag'), body: await r.json().catch(() => null) };
}, { method, url, body, ifMatch });

try {
  // A busy machine hydrates slowly: wait for the network to settle and re-fill until the values stick.
  page.setDefaultTimeout(120000);
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  for (let k = 0; k < 5; k++) {
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.waitForTimeout(1500);
    if ((await page.getByLabel('Email').inputValue()) === process.env.SEED_ADMIN_EMAIL) break;
  }
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 120000 });

  const ep = await call('GET', `/episodes/${ID}`);
  const e = ep.body.data ?? ep.body;
  if (e.runId && e.state === 'producing') console.log('stop old run', (await call('POST', `/runs/${e.runId}/commands`, { command: 'stop' })).status);
  const hosts = e.hosts.map((h) => h.id);
  const segments = e.segments.map(({ estSeconds: _x, ...s }, k) => ({ ...s, lines: [{ speaker: hosts[k % hosts.length], text: k === e.segments.length - 1 ? 'Thanks for listening. See you next time.' : `${s.title}. A short line to test the sound.` }] }));
  const fresh = await call('GET', `/episodes/${ID}`);
  const up = await call('PATCH', `/episodes/${ID}`, { segments }, fresh.etag);
  console.log('patch', up.status, up.status >= 400 ? JSON.stringify(up.body).slice(0, 300) : '');
  await page.waitForTimeout(1500);
  const run = await call('POST', `/episodes/${ID}/runs`, {});
  console.log('produce', run.status, run.status >= 400 ? JSON.stringify(run.body).slice(0, 300) : '');

  await page.goto(`${BASE}/episodes/${ID}`);
  const ok = await page.getByRole('tab', { name: /Podcast MP3/ }).waitFor({ timeout: 600000 }).then(() => true, () => false);
  console.log('master panel', ok);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, '8-master-light.png'), fullPage: true });
  await theme('dark');
  await page.screenshot({ path: path.join(OUT, '8-master-dark.png'), fullPage: true });
  await theme('light');
  await page.getByRole('tab', { name: /waveform video/ }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, '9-master-video.png') });
} catch (err) {
  errors.push(`script: ${err.message}`);
  await page.screenshot({ path: path.join(OUT, 'error-quick.png') }).catch(() => {});
}
await browser.close();
console.log(JSON.stringify({ errors }));
