/**
 * Phase 5 browser check of the AI Video Studio and the Media Library, driven like a user:
 * create a client + project → set the project to Motion in the Video Studio → "Bring your own topic" run (15 s)
 * with the estimate shown for Motion → (QC override if the render fails a check) → approve → run completes →
 * Video Studio: every scene has a clip, a sandboxed Motion preview plays (playhead moves via postMessage),
 * downloads exist, the final video and its QC report show → switch one scene to Cheap →
 * Media Library: the render and clips are listed, upload a PNG and see it appear with its checksum.
 * Screenshots: light, dark, phone (no horizontal scroll at 390 px).
 * Needs backend (:4000) + web (:3000), real Chromium rendering for Motion, and the seeded admin in the root .env.
 *   node e2e/video.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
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
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
page.on('dialog', (d) => d.accept());
const LONG = { timeout: 600_000 }; // real Chromium rendering of Motion scenes + FFmpeg assembly
const T = { timeout: 60_000 };
const shot = (name) => page.screenshot({ path: path.join(shots, name), fullPage: true });
const noHorizontalScroll = async (where) => {
  const ok = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  if (!ok) throw new Error(`${where} scrolls horizontally at phone width`);
};
const tab = (name) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
const title = `Video demo ${stamp}`;
let projectUrl = '';
let runUrl = '';

// A small valid PNG (16×16 RGB gradient), built here and written to a temp file for the upload.
function makePng(w = 16, h = 16) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([x * 16, y * 16, 180], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pngPath = path.join(os.tmpdir(), `cf-e2e-${stamp}.png`);
fs.writeFileSync(pngPath, makePng());

try {
  await step('sign in', async () => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
  });

  await step('create a client and project; the project shows a Video step', async () => {
    await page.goto(`${BASE}/clients`);
    await page.getByRole('button', { name: 'New client' }).first().click();
    await page.getByLabel('Name').fill(`Video Client ${stamp}`);
    await page.getByRole('button', { name: 'YouTube' }).click();
    await page.getByRole('button', { name: 'Create client' }).click();
    await page.getByRole('heading', { name: `Video Client ${stamp}` }).waitFor();
    await page.goto(`${BASE}/projects`);
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByRole('dialog').getByLabel('Client').selectOption({ label: `Video Client ${stamp}` });
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('heading', { name: title }).waitFor();
    projectUrl = page.url().replace(/\/$/, '');
    await page.getByRole('list', { name: 'Project content' }).getByRole('link', { name: /^Video/ }).waitFor();
  });

  await step('Video Studio (empty): explains itself; set the project to Motion', async () => {
    await page.goto(`${projectUrl}/video`);
    await page.getByRole('heading', { name: 'AI Video Studio', level: 1 }).waitFor();
    await page.getByText('No video yet').waitFor();
    await page.getByRole('radio', { name: /^Motion/ }).check({ force: true });
    await page.getByText('Saved. Scenes made from now on use Motion.').waitFor(T);
  });
  await shot('video-1-empty-light.png');

  let motionEstimate = '';
  await step('New run: Motion is preselected and its estimate is shown', async () => {
    await page.goto(`${projectUrl}/automation`);
    await page.getByRole('radiogroup', { name: 'Template' }).locator('input[value="topic"]').check({ force: true });
    await page.getByLabel(/^Topic/).fill(`Three AI tools that give a café ten hours back (${stamp})`);
    await page.getByLabel('Target length (seconds)').fill('15');
    if (!(await page.getByRole('radio', { name: /^Motion/ }).isChecked())) throw new Error('the project mode (Motion) is not selected on the New run page');
    await page.waitForFunction(() => /\$/.test(document.querySelector('[data-testid="run-estimate"]')?.textContent ?? ''), null, T);
    motionEstimate = (await page.getByTestId('run-estimate').textContent()) ?? '';
  });
  await soft('New run: the estimate updates instantly when the mode changes', async () => {
    try {
      await page.getByRole('radio', { name: /^Premium/ }).check({ force: true });
      await page.waitForFunction((m) => (document.querySelector('[data-testid="run-estimate"]')?.textContent ?? '') !== m, motionEstimate, { timeout: 10_000 });
    } finally {
      // Back to Motion, and wait until the server has it before starting the run.
      const saved = page.waitForResponse((r) => r.url().includes('/video-mode') && r.request().method() === 'PUT', { timeout: 15_000 });
      await page.getByRole('radio', { name: /^Motion/ }).check({ force: true });
      await saved;
    }
    await page.waitForFunction((m) => document.querySelector('[data-testid="run-estimate"]')?.textContent === m, motionEstimate, { timeout: 10_000 });
  });

  await step('start a 15 s topic run; approve at the gate (override QC if it fails); run completes', async () => {
    if (!(await page.getByRole('radio', { name: /^Motion/ }).isChecked())) throw new Error('Motion is not selected before starting');
    await page.getByRole('button', { name: 'Start automation' }).click();
    await page.waitForURL(/\/runs\/[0-9a-f-]{36}$/);
    runUrl = page.url();
    const approval = page.getByText('Waiting for client approval').first();
    const qcGate = page.getByRole('region', { name: 'Quality control needs review' });
    const failed = page.locator('[data-testid="run-status"][data-status="failed"] > *').first(); // the run's own badge, not the legend
    for (let i = 0; i < 3; i++) {
      await approval.or(qcGate).or(failed).first().waitFor(LONG);
      if (await failed.isVisible()) throw new Error(`run failed: ${(await page.locator('.bg-bad-soft').first().textContent().catch(() => '')) || 'see the screenshot'}`);
      if (await qcGate.isVisible()) {
        results.push('ℹ️  QC failed on the render: overriding with a reason');
        await qcGate.getByRole('list', { name: 'Failing checks' }).waitFor(T);
        await qcGate.getByLabel(/^Reason for overriding/).fill('E2E: accepted for the browser test of the QC override path.');
        await qcGate.getByRole('button', { name: 'Override and continue' }).click();
        await qcGate.waitFor({ state: 'detached', timeout: 60_000 });
        continue;
      }
      break;
    }
    await page.getByRole('button', { name: /Approve on the client's behalf/ }).click();
    await page.locator('span', { hasText: /^Completed$/ }).first().waitFor(LONG);
  });

  await soft('Automation Studio: the QC step links to the Video Studio', async () => {
    await page.getByRole('button', { name: /Quality control/ }).first().click();
    await page.getByRole('link', { name: 'Open in Video Studio' }).waitFor({ timeout: 5000 });
  });

  await step('Video Studio · Scenes: every scene has a clip', async () => {
    await page.goto(`${projectUrl}/video`);
    await page.getByRole('heading', { name: 'AI Video Studio', level: 1 }).waitFor();
    const scenes = page.getByRole('list', { name: 'Scenes', exact: true }).getByRole('listitem');
    await scenes.first().waitFor(T);
    const n = await scenes.count();
    if (n < 1) throw new Error('no scenes');
    const clips = await page.locator('[data-scene] video[src]').count();
    if (clips !== n) throw new Error(`${clips} of ${n} scenes have a clip`);
    await page.getByRole('list', { name: 'Video steps' }).waitFor();
  });
  await shot('video-2-scenes-light.png');

  await step('Video Studio · Motion: sandboxed preview (no allow-same-origin) plays via postMessage', async () => {
    await tab('Motion').click();
    const frame = page.locator('iframe[title$="(sandboxed Motion preview)"]').first();
    await frame.waitFor(T);
    const sandbox = (await frame.getAttribute('sandbox')) ?? '';
    if (!sandbox.split(/\s+/).includes('allow-scripts')) throw new Error(`sandbox is "${sandbox}"`);
    if (sandbox.includes('allow-same-origin')) throw new Error('the preview iframe has allow-same-origin');
    const play = page.getByRole('button', { name: /^Play Scene \d+ preview$/ }).first();
    await play.scrollIntoViewIfNeeded();
    await play.click(T); // enabled once the preview reports its first state
    await page.waitForFunction(() => Number(document.querySelector('input[type=range][aria-label$="preview position"]')?.value ?? 0) > 0.2, null, { timeout: 20_000 });
    const dl = page.getByRole('link', { name: 'Download HTML' }).first();
    if (!/download=1/.test((await dl.getAttribute('href')) ?? '')) throw new Error('Download HTML link has no download=1');
    await page.getByRole('link', { name: 'Download MP4' }).first().waitFor();
  });
  await shot('video-3-motion-light.png');

  await step('Video Studio · Edit & render: final video with a src, versions and downloads', async () => {
    await tab('Edit & render').click();
    const video = page.locator('video[data-final]');
    await video.waitFor(T);
    if (!(await video.getAttribute('src'))) throw new Error('the final video has no src');
    const href = await page.getByRole('link', { name: 'Download MP4' }).first().getAttribute('href');
    if (!/download=1/.test(href ?? '')) throw new Error('final Download MP4 link has no download=1');
    if ((await page.getByRole('list', { name: 'Final versions' }).getByRole('listitem').count()) < 1) throw new Error('no versions listed');
    await page.getByRole('group', { name: 'Video lane: scenes' }).waitFor();
  });
  await shot('video-4-edit-light.png');

  await step('Video Studio · Quality check: the report is shown', async () => {
    await tab('Quality check').click();
    const checks = page.getByRole('list', { name: 'QC checks' }).getByRole('listitem');
    await checks.first().waitFor(T);
    if ((await checks.count()) < 3) throw new Error('fewer than 3 QC checks');
    await page.getByText(/^(Passed|Passed with warnings|Overridden|Failed)$/).first().waitFor();
  });
  await shot('video-5-qc-light.png');

  await step('Video Studio · Scenes: switch scene 1 to Cheap', async () => {
    await tab('Scenes').click();
    await page.getByLabel('Mode for scene 1', { exact: true }).selectOption('cheap');
    await page.getByText(/^Scene 1 set to Cheap · storyboard v\d+\.$/).waitFor(T);
    if ((await page.getByLabel('Mode for scene 1', { exact: true }).inputValue()) !== 'cheap') throw new Error('the override did not stick');
  });

  await step('Media Library: the render and the clips are listed for the project', async () => {
    await page.getByRole('link', { name: 'Media Library', exact: true }).click();
    await page.getByRole('heading', { name: 'Media Library', level: 1 }).waitFor();
    await page.getByLabel('Project', { exact: true }).selectOption({ label: title });
    const settled = () => page.waitForFunction(() => document.querySelector('ul[aria-label="Assets"]') && !document.querySelector('ul[aria-label="Assets"].opacity-60'), null, T);
    const assets = page.getByRole('list', { name: 'Assets' });
    await page.getByRole('radio', { name: 'Renders', exact: true }).click();
    await settled();
    await assets.getByText('Render', { exact: true }).first().waitFor(T);
    await page.getByRole('radio', { name: 'Clips', exact: true }).click();
    await settled();
    await assets.getByText('Clip', { exact: true }).first().waitFor(T);
    await page.getByRole('list', { name: 'Assets' }).getByRole('button').first().click();
    await page.getByRole('dialog').locator('video').waitFor(T);
    await page.getByRole('dialog').getByRole('link', { name: 'Download' }).waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await page.getByRole('radio', { name: 'All', exact: true }).click();
  });
  await shot('video-6-media-light.png');

  await step('Media Library: upload a PNG; it appears with its checksum', async () => {
    await page.getByLabel('Link uploads to a project (optional)').selectOption({ label: title });
    await page.locator('input[type=file]').setInputFiles(pngPath);
    const row = page.getByRole('list', { name: 'Uploads' }).getByRole('listitem').first();
    await row.getByText('Uploaded').waitFor(T);
    await row.getByRole('button', { name: 'Copy the full SHA-256 checksum' }).waitFor();
    await page.getByRole('radio', { name: 'Uploads', exact: true }).click();
    await page.getByRole('button', { name: `Open ${path.basename(pngPath)}` }).waitFor(T);
  });
  await soft('Media Library: an unsupported file is refused before upload', async () => {
    const bad = path.join(os.tmpdir(), `cf-e2e-${stamp}.txt`);
    fs.writeFileSync(bad, 'not media');
    await page.locator('input[type=file]').setInputFiles(bad);
    await page.getByRole('list', { name: 'Uploads' }).getByText(/is not supported/).waitFor({ timeout: 5000 });
    fs.rmSync(bad, { force: true });
  });
  await shot('video-7-upload-light.png');

  await step('dark theme', async () => {
    await setThemeTo(page, 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await shot('video-8-media-dark.png');
    await page.goto(`${projectUrl}/video#scenes`);
    await page.getByRole('list', { name: 'Scenes', exact: true }).waitFor(T);
    await shot('video-9-scenes-dark.png');
    await tab('Motion').click();
    await page.locator('iframe[title$="(sandboxed Motion preview)"]').first().waitFor(T);
    await shot('video-10-motion-dark.png');
    await tab('Quality check').click();
    await page.getByRole('list', { name: 'QC checks' }).waitFor(T);
    await shot('video-11-qc-dark.png');
    await setThemeTo(page, 'system');
  });

  await step('phone width: no horizontal scroll on the Video Studio tabs and the Media Library', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${projectUrl}/video#scenes`);
    await page.getByRole('list', { name: 'Scenes', exact: true }).waitFor(T);
    await noHorizontalScroll('Video Studio · Scenes');
    await shot('video-12-scenes-phone.png');
    for (const [name, ready, file] of [
      ['Motion', () => page.locator('iframe[title$="(sandboxed Motion preview)"]').first().waitFor(T), 'video-13-motion-phone.png'],
      ['Edit & render', () => page.locator('video[data-final]').waitFor(T), 'video-14-edit-phone.png'],
      ['Quality check', () => page.getByRole('list', { name: 'QC checks' }).waitFor(T), 'video-15-qc-phone.png'],
    ]) {
      await tab(name).click();
      await ready();
      await noHorizontalScroll(`Video Studio · ${name}`);
      await shot(file);
    }
    await page.goto(`${BASE}/media`);
    await page.getByRole('list', { name: 'Assets' }).waitFor(T);
    await noHorizontalScroll('Media Library');
    await shot('video-16-media-phone.png');
    await page.goto(runUrl);
    await page.getByText('Pipeline').first().waitFor(T);
    await noHorizontalScroll('Automation Studio');
  });
} catch {
  await page.screenshot({ path: path.join(shots, 'video-failure.png'), fullPage: true }).catch(() => {});
} finally {
  fs.rmSync(pngPath, { force: true });
  await browser.close();
  console.log(results.join('\n'));
  process.exitCode = results.some((r) => r.startsWith('❌')) ? 1 : 0;
}
