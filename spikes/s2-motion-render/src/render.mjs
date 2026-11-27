// Sandbox validation + deterministic frame render (docs/07 §8.3–8.4).
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';
import { PNG } from 'pngjs';

const W = 1080;
const H = 1920;

// Injected before page scripts: deterministic clock and randomness (contract rule 5 backstop).
const DETERMINISM_STUBS = `
  (() => {
    let s = 42;
    Math.random = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    Date.now = () => 0;
    performance.now = () => 0;
  })();
`;

// --disable-partial-raster: without it Chromium reuses stale tiles and the same t can
// differ by a few pixels depending on seek history (found in S2, 42 px / max diff 12).
export const CHROMIUM_ARGS = ['--disable-partial-raster', '--force-color-profile=srgb'];

export async function launch() {
  return chromium.launch({ headless: true, args: CHROMIUM_ARGS });
}

/** Fast frame capture: CDP JPEG q90 (~6x faster than PNG on this CPU). */
async function capture(cdp) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, optimizeForSpeed: true });
  return Buffer.from(r.data, 'base64');
}

/** Opens the scene in a locked-down page. Returns { page, violations }. */
async function openScene(browser, html) {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, javaScriptEnabled: true });
  const page = await context.newPage();
  const violations = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    violations.push(`network request blocked: ${url.slice(0, 120)}`);
    return route.abort();
  });
  page.on('pageerror', (e) => violations.push(`page error: ${e.message}`));
  await context.addInitScript(DETERMINISM_STUBS);
  await page.setContent(html, { waitUntil: 'load', timeout: 10_000 });
  const cdp = await context.newCDPSession(page);
  return { page, context, cdp, violations };
}

// SETTLE=raf2: after seek, wait two animation frames so style/layout/paint for the new
// state are committed before capture (guards against stale frames under CPU load).
const SETTLE = process.env.SETTLE ?? 'raf2';
async function seek(page, t) {
  await page.evaluate(async ([tt, settle]) => {
    await window.__cf.seek(tt);
    if (settle === 'raf2') await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, [t, SETTLE]);
}

/** Reference capture: one page, strictly sequential. Returns the hash of every frame. */
export async function captureAll(browser, html, scene) {
  const { page, context, cdp } = await openScene(browser, html);
  await page.evaluate(() => window.__cf.ready);
  const n = Math.round(scene.duration * 30);
  const hashes = [];
  for (let i = 0; i < n; i++) {
    await seek(page, i / 30);
    hashes.push(createHash('sha256').update(await capture(cdp)).digest('hex'));
  }
  await context.close();
  return hashes;
}

const shot = (page) => page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: W, height: H } });

/** Luminance variance of a PNG; ~0 means a flat (blank) frame. */
function lumaVariance(buf) {
  const png = PNG.sync.read(buf);
  let n = 0, sum = 0, sq = 0;
  for (let i = 0; i < png.data.length; i += 4 * 16) { // sample every 16th pixel
    const y = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2];
    sum += y; sq += y * y; n++;
  }
  const m = sum / n;
  return sq / n - m * m;
}

/** Words on screen must come from the script (contract rule 6). */
function inventedWords(domText, scene) {
  const allowed = new Set(scene.lines.flatMap((l) => l.text.toLowerCase().match(/[a-z']+/g) ?? []));
  const seen = domText.toLowerCase().match(/[a-z']+/g) ?? [];
  return [...new Set(seen.filter((w) => !allowed.has(w) && !allowed.has(w.replace(/'s$/, ''))))];
}

/** Contract checks. Returns { ok, errors, frames: [png0, pngMid, pngEnd] }. */
export async function validate(browser, html, scene) {
  const errors = [];
  let frames = [];
  let opened;
  try {
    opened = await openScene(browser, html);
    const { page } = opened;
    const info = await page.evaluate(async () => {
      const cf = window.__cf;
      if (!cf) return { missing: true };
      const ok = await Promise.race([Promise.resolve(cf.ready).then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))]);
      return { ready: ok, duration: cf.duration, fps: cf.fps, hasSeek: typeof cf.seek === 'function' };
    });
    if (info.missing) errors.push('window.__cf is missing');
    else {
      if (!info.ready) errors.push('__cf.ready did not resolve within 5 s');
      if (!info.hasSeek) errors.push('__cf.seek is not a function');
      if (info.fps !== 30) errors.push(`__cf.fps must be 30 (got ${info.fps})`);
      if (!(Math.abs(info.duration - scene.duration) < 0.05)) errors.push(`__cf.duration must be ${scene.duration} (got ${info.duration})`);
    }
    if (!errors.length) {
      const d = scene.duration;
      for (const t of [0, d / 2, d - 1 / 30]) {
        await seek(page, t);
        const png = await shot(page);
        frames.push(png);
        const v = lumaVariance(png);
        if (v < 20) errors.push(`frame at t=${t.toFixed(2)} s looks blank (luma variance ${v.toFixed(1)})`);
      }
      const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
      if (size[0] > W + 1 || size[1] > H + 1) errors.push(`page overflows the 1080x1920 canvas (${size.join('x')})`);
      const text = await page.evaluate(() => {
        const clone = document.body.cloneNode(true);
        clone.querySelectorAll('script,style').forEach((n) => n.remove());
        return clone.textContent ?? '';
      });
      const extra = inventedWords(text, scene);
      if (extra.length) errors.push(`on-screen text contains words not in the script: ${extra.slice(0, 15).join(', ')}`);
    }
    errors.push(...opened.violations);
  } catch (e) {
    errors.push(`load/run failure: ${e.message.split('\n')[0]}`);
  } finally {
    await opened?.context.close().catch(() => {});
  }
  return { ok: errors.length === 0, errors, frames };
}

function ffmpeg(args) {
  const ff = spawn(ffmpegPath, ['-y', '-loglevel', 'error', ...args]);
  let err = '';
  ff.stderr.on('data', (d) => (err += d));
  const done = new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exit ${c}: ${err}`)))));
  return { ff, done };
}

/**
 * Renders every frame to MP4 (docs/07 §8.4). Frames are split into 150-frame segments
 * (the checkpoint unit); a pool of `concurrency` pages renders segments in parallel, each
 * into its own MP4, then the segments are joined losslessly (concat demuxer, -c copy).
 * Safe because seek(t) is a pure function and frames are deterministic.
 */
export async function renderMp4(browser, html, scene, outFile, { concurrency = 3, segFrames = 150 } = {}) {
  const n = Math.round(scene.duration * 30);
  const segs = [];
  for (let s = 0; s < n; s += segFrames) segs.push({ start: s, end: Math.min(n, s + segFrames), file: `${outFile}.seg${String(segs.length).padStart(3, '0')}.mp4` });
  const hashes = new Array(n);
  const violations = [];
  let next = 0;
  const t0 = performance.now();

  async function worker() {
    const o = await openScene(browser, html);
    await o.page.evaluate(() => window.__cf.ready);
    while (next < segs.length) {
      const seg = segs[next++];
      const { ff, done } = ffmpeg(['-f', 'image2pipe', '-framerate', '30', '-i', '-',
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', '30', seg.file]);
      for (let i = seg.start; i < seg.end; i++) {
        await seek(o.page, i / 30);
        const jpg = await capture(o.cdp);
        hashes[i] = createHash('sha256').update(jpg).digest('hex');
        if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r));
      }
      ff.stdin.end();
      await done;
    }
    violations.push(...o.violations);
    await o.context.close();
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, segs.length) }, worker));

  const list = `${outFile}.concat.txt`;
  fs.writeFileSync(list, segs.map((s) => `file '${s.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', outFile]).done;
  for (const s of segs) fs.rmSync(s.file, { force: true });
  fs.rmSync(list, { force: true });
  return { frames: n, seconds: (performance.now() - t0) / 1000, hashes, violations, segments: segs.length };
}

/** Re-renders every `step`-th frame in a fresh page, in REVERSE order, and compares hashes. */
export async function determinismCheck(browser, html, hashes, step = 10) {
  const { page, context, cdp } = await openScene(browser, html);
  await page.evaluate(() => window.__cf.ready);
  let checked = 0;
  const mismatches = [];
  for (let i = hashes.length - 1; i >= 0; i -= step) {
    await seek(page, i / 30);
    const h = createHash('sha256').update(await capture(cdp)).digest('hex');
    checked++;
    if (h !== hashes[i]) mismatches.push(i);
  }
  await context.close();
  return { checked, mismatches };
}

/** Basic MP4 probe using ffmpeg's stderr banner. */
export function probe(file) {
  return new Promise((res) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-i', file]);
    let s = '';
    p.stderr.on('data', (d) => (s += d));
    p.on('close', () => {
      const dur = s.match(/Duration: (\d+):(\d+):([\d.]+)/);
      const vid = s.match(/Video: (\w+).*?, (\d+)x(\d+).*?, ([\d.]+) fps/);
      res({
        duration: dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : null,
        codec: vid?.[1], width: vid ? +vid[2] : null, height: vid ? +vid[3] : null, fps: vid ? +vid[4] : null,
      });
    });
  });
}
