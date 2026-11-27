// Phase 5 render engine (docs/07 §8–9; docs/12 TC-MOT-01..07, CH-11). No database or Redis needed: RenderService is
// constructed directly with its own work dir. Small sizes for speed, except one full-size 1080×1920 render.
import * as fs from 'fs';
import * as path from 'path';
import { RenderService, type WordTiming } from '../src/modules/render/public';
import { countFrames, ffmpeg } from '../src/modules/render/internal/ffmpeg';

jest.setTimeout(180_000);

const REPO = path.resolve(__dirname, '../../..');
const WORK = path.join(REPO, '.cache', `render-test-${process.pid}`);
const W = 270, H = 480, FPS = 30;
const sig = () => new AbortController().signal;

/** The S2 reference scene (docs/07 §8.1 contract), scaled from its 1080×1920 design to W×H. */
function scene(o: { D?: number; w?: number; h?: number; head?: string; body?: string; cf?: string; blank?: boolean } = {}): string {
  const D = o.D ?? 2, w = o.w ?? W, h = o.h ?? H;
  const s = w / 1080;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; padding: 0; overflow: hidden; width: ${w}px; height: ${h}px; background: #0F172A; }
  #stage { position: absolute; left: 0; top: 0; width: 1080px; height: 1920px; overflow: hidden; transform: scale(${s}); transform-origin: 0 0;
    background: radial-gradient(circle at 50% 38%, #1E293B 0%, #0F172A 65%); font-family: system-ui, "Segoe UI", Arial, sans-serif; color: #F8FAFC; }
  #clock { position: absolute; left: 290px; top: 420px; width: 500px; height: 560px; }
  .cap { position: absolute; left: 120px; right: 120px; top: 1180px; text-align: center; font-weight: 800; font-size: 78px; line-height: 1.15; }
  #bar { position: absolute; left: 120px; bottom: 160px; height: 24px; border-radius: 12px; background: #6366F1; }
  ${o.blank ? '#stage > * { display: none !important; } #stage { background: #0F172A; }' : ''}
</style>${o.head ?? ''}</head><body><div id="stage">
  <svg id="clock" viewBox="0 0 500 560"><circle cx="140" cy="90" r="60" fill="#6366F1"/><circle cx="360" cy="90" r="60" fill="#6366F1"/>
    <circle cx="250" cy="300" r="210" fill="#1E293B" stroke="#6366F1" stroke-width="22"/>
    <line id="hm" x1="250" y1="300" x2="340" y2="300" stroke="#F8FAFC" stroke-width="14" stroke-linecap="round"/>
    <circle cx="250" cy="300" r="16" fill="#F59E0B"/></svg>
  <div class="cap" id="cap1">Most people think a great morning starts with an alarm clock.</div>
  <div id="bar"></div>
</div>${o.body ?? ''}
<script>
  const D = ${D};
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => 1 - Math.pow(1 - clamp(x), 3);
  const $ = (id) => document.getElementById(id);
  function seek(t) {
    const pop = ease(t / 0.6);
    $('clock').style.transform = 'translateX(' + (Math.sin(t * 40) * 6) + 'px) scale(' + (0.6 + 0.4 * pop) + ')';
    $('clock').style.opacity = 0.2 + 0.8 * pop;
    $('hm').setAttribute('transform', 'rotate(' + (t * 36) + ' 250 300)');
    $('cap1').style.opacity = 0.3 + 0.7 * ease(t / 0.5);
    $('bar').style.width = (840 * (0.05 + 0.95 * t / D)) + 'px';
  }
  window.${o.cf ?? '__cf'} = { duration: D, fps: 30, seek, ready: document.fonts ? document.fonts.ready.then(() => seek(0)) : Promise.resolve(seek(0)) };
</script></body></html>`;
}

/** Speech-like 16-bit mono WAV: voiced syllables (140 Hz + harmonics, 4 Hz envelope) with short pauses. */
function speechWav(seconds: number, sr = 24_000): Buffer {
  const n = Math.round(seconds * sr);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'ascii'); b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'ascii'); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const syl = Math.max(0, Math.sin(Math.PI * 4 * t)) ** 2 * (t % 1.5 < 1.3 ? 1 : 0);
    const f0 = 140 + 20 * Math.sin(2 * Math.PI * 0.7 * t);
    let v = 0;
    for (let k = 1; k <= 6; k++) v += Math.sin(2 * Math.PI * f0 * k * t) / k;
    b.writeInt16LE(Math.round(v * syl * 0.3 * 32767 * 0.8), 44 + i * 2);
  }
  return b;
}

async function writeTmp(name: string, buf: Buffer): Promise<string> {
  const f = path.join(WORK, 'spec-files', name);
  await fs.promises.mkdir(path.dirname(f), { recursive: true });
  await fs.promises.writeFile(f, buf);
  return f;
}
const frames = async (mp4: Buffer, name: string) => countFrames(await writeTmp(name, mp4), sig());

const palette = { bg: '#0F172A', fg: '#F8FAFC', accent: '#F59E0B' };
let svc: RenderService;

beforeAll(async () => {
  await fs.promises.rm(WORK, { recursive: true, force: true });
  svc = new RenderService({ workDir: WORK, concurrency: 2, motionPages: 3 });
  await svc.onModuleInit();
});
afterAll(async () => {
  await svc.onModuleDestroy();
  await fs.promises.rm(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
});

describe('Motion HTML contract (validateMotion)', () => {
  it('TC-MOT-01: a valid scene passes, with three probe frames', async () => {
    const r = await svc.validateMotion(scene({ D: 2 }), { width: W, height: H }, sig());
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.duration).toBe(2);
    expect(r.fps).toBe(30);
    expect(r.networkAttempts).toEqual([]);
    expect(r.probeFrames).toHaveLength(3);
    for (const f of r.probeFrames) expect(f.subarray(0, 2).toString('hex')).toBe('ffd8'); // JPEG
  });

  it('TC-MOT-03: a network request is blocked, recorded, and fails the check', async () => {
    const html = scene({ body: '<script>fetch("https://example.com/beacon").catch(() => {}); new Image().src = "https://cdn.example.org/x.png";</script>' });
    const r = await svc.validateMotion(html, { width: W, height: H }, sig());
    expect(r.ok).toBe(false);
    expect(r.networkAttempts).toEqual(expect.arrayContaining(['https://example.com/beacon', 'https://cdn.example.org/x.png']));
    expect(r.problems).toEqual(expect.arrayContaining(['Network request blocked: https://example.com/beacon']));
  });

  it('TC-MOT-04: a page without window.__cf fails with a clear problem', async () => {
    const r = await svc.validateMotion(scene({ cf: '__nope' }), { width: W, height: H }, sig());
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/No window\.__cf/);
    expect(r.probeFrames.length).toBeGreaterThanOrEqual(1); // what the page shows, for the repair prompt
  });

  it('rejects blank frames', async () => {
    const r = await svc.validateMotion(scene({ blank: true }), { width: W, height: H }, sig());
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/Blank frame at 0%/);
    expect(r.problems.join('\n')).toMatch(/Blank frame at 50%/);
  });

  it('rejects an invalid duration/fps and uncaught page errors', async () => {
    const html = scene({ D: 2 }).replace('duration: D, fps: 30', 'duration: "2", fps: 0').replace('</body>', '<script>undefinedFn()</script></body>');
    const r = await svc.validateMotion(html, { width: W, height: H }, sig());
    expect(r.ok).toBe(false);
    const all = r.problems.join('\n');
    expect(all).toMatch(/__cf\.duration must be/);
    expect(all).toMatch(/__cf\.fps must be/);
    expect(all).toMatch(/Page error: .*undefinedFn/);
  });

  it('pins Math.random / Date.now / performance.now', async () => {
    const html = scene().replace('<script>', '<script>window.__probe = [Math.random(), Date.now(), performance.now(), new Date().getTime()];');
    const a = await svc.validateMotion(html.replace('</body>', '<script>if (window.__probe[1] !== 0 || window.__probe[2] !== 0 || window.__probe[3] !== 0) undefinedClock()</script></body>'), { width: W, height: H }, sig());
    expect(a.problems).toEqual([]);
  });

  it('TC-MOT-05 / CH-11: an infinite loop is killed within the timeout, with a clear problem; the engine stays healthy', async () => {
    const t0 = Date.now();
    const r = await svc.validateMotion(scene({ body: '<script>while (true) {}</script>' }), { width: W, height: H, timeoutMs: 3000 }, sig());
    const took = Date.now() - t0;
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/did not finish loading within 3000 ms/);
    expect(took).toBeLessThan(8000);
    // A loop inside seek() (after load) is caught too.
    const r2 = await svc.validateMotion(scene().replace('function seek(t) {', 'function seek(t) { if (t > 0.5) while (true) {}'), { width: W, height: H, timeoutMs: 3000 }, sig());
    expect(r2.ok).toBe(false);
    expect(r2.problems.join('\n')).toMatch(/did not finish/);
    // Next validation works.
    const ok = await svc.validateMotion(scene(), { width: W, height: H }, sig());
    expect(ok.ok).toBe(true);
  });
});

describe('Motion render (renderMotion)', () => {
  it('TC-MOT-01: renders an MP4 at the requested size and 30 fps', async () => {
    const r = await svc.renderMotion(scene({ D: 2 }), { width: W, height: H, fps: FPS, durationS: 2, checkpointKey: 'tc-mot-01' }, sig());
    expect(r.frames).toBe(60);
    expect(r.resumedFromSegment).toBe(0);
    const p = await svc.probe(r.mp4);
    expect(p).toMatchObject({ width: W, height: H, fps: 30, videoCodec: 'h264', audioCodec: null });
    expect(Math.abs(p.durationMs - 2000)).toBeLessThanOrEqual(40);
    expect(await frames(r.mp4, 'mot01.mp4')).toBe(60);
    expect(fs.existsSync(path.join(WORK, 'tc-mot-01'))).toBe(false); // checkpoint removed after success
  });

  it('TC-MOT-01: full size 1080×1920, 1 s', async () => {
    const html = scene({ D: 1, w: 1080, h: 1920 });
    const v = await svc.validateMotion(html, { width: 1080, height: 1920 }, sig());
    expect(v.problems).toEqual([]);
    const r = await svc.renderMotion(html, { width: 1080, height: 1920, fps: 30, durationS: 1, checkpointKey: 'tc-mot-01-full' }, sig());
    const p = await svc.probe(r.mp4);
    expect(p).toMatchObject({ width: 1080, height: 1920, fps: 30, videoCodec: 'h264' });
    expect(r.frames).toBe(30);
  });

  it('TC-MOT-02: two renders (different parallel layouts) give identical frame hashes', async () => {
    const html = scene({ D: 6 }); // 180 frames = 2 segments
    const single = new RenderService({ workDir: WORK, motionPages: 1 });
    try {
      const a = await svc.renderMotion(html, { width: W, height: H, fps: FPS, durationS: 6, checkpointKey: 'det-a', frameHashes: true }, sig());
      const b = await single.renderMotion(html, { width: W, height: H, fps: FPS, durationS: 6, checkpointKey: 'det-b', frameHashes: true }, sig());
      expect(a.frameHashes).toHaveLength(180);
      expect(b.frameHashes).toEqual(a.frameHashes);
      expect(new Set(a.frameHashes).size).toBeGreaterThan(100); // it animates
    } finally {
      await single.onModuleDestroy();
    }
  });

  it('TC-MOT-07: a render interrupted after the first segment resumes from the checkpoint', async () => {
    const one = new RenderService({ workDir: WORK, motionPages: 1 }); // sequential segments: seg 0 finishes first
    try {
      const html = scene({ D: 8 }); // 240 frames = segments of 150 + 90
      const opts = { width: W, height: H, fps: FPS, durationS: 8, checkpointKey: 'tc-mot-07', frameHashes: true };
      const ctrl = new AbortController();
      const seg0 = path.join(WORK, 'tc-mot-07', 'seg-0000.mp4');
      const watcher = setInterval(() => {
        if (fs.existsSync(seg0)) ctrl.abort(new Error('simulated crash after segment 0'));
      }, 20);
      await expect(one.renderMotion(html, opts, ctrl.signal)).rejects.toThrow('simulated crash after segment 0');
      clearInterval(watcher);
      expect(fs.existsSync(seg0)).toBe(true);
      expect(fs.readdirSync(path.join(WORK, 'tc-mot-07')).filter((f) => f.endsWith('.part'))).toEqual([]);

      const r = await one.renderMotion(html, opts, sig());
      expect(r.resumedFromSegment).toBeGreaterThanOrEqual(1);
      expect(r.frames).toBe(240);
      expect(r.frameHashes).toHaveLength(240);
      expect(await frames(r.mp4, 'mot07.mp4')).toBe(240);
      // Same frames as an uninterrupted render.
      const full = await svc.renderMotion(html, { ...opts, checkpointKey: 'tc-mot-07-ref' }, sig());
      expect(r.frameHashes).toEqual(full.frameHashes);
    } finally {
      await one.onModuleDestroy();
    }
  });

  it('a different scene under the same checkpoint key starts over', async () => {
    const ctrl = new AbortController();
    const key = 'reuse-key';
    const seg0 = path.join(WORK, key, 'seg-0000.mp4');
    const one = new RenderService({ workDir: WORK, motionPages: 1 });
    try {
      const watcher = setInterval(() => fs.existsSync(seg0) && ctrl.abort(new Error('stop')), 20);
      await expect(one.renderMotion(scene({ D: 6 }), { width: W, height: H, fps: FPS, durationS: 6, checkpointKey: key }, ctrl.signal)).rejects.toThrow('stop');
      clearInterval(watcher);
      const r = await one.renderMotion(scene({ D: 6 }).replace('#6366F1', '#22C55E'), { width: W, height: H, fps: FPS, durationS: 6, checkpointKey: key }, sig());
      expect(r.resumedFromSegment).toBe(0);
    } finally {
      await one.onModuleDestroy();
    }
  });

  it('abort kills a render promptly and frees the slot', async () => {
    const ctrl = new AbortController();
    const p = svc.renderMotion(scene({ D: 20 }), { width: W, height: H, fps: FPS, durationS: 20, checkpointKey: 'abort-me' }, ctrl.signal);
    await new Promise((r) => setTimeout(r, 800));
    const t0 = Date.now();
    ctrl.abort(new Error('user cancelled'));
    await expect(p).rejects.toThrow('user cancelled');
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(svc.load.running).toBe(0);
  });
});

describe('stills, Ken Burns and the premium stand-in', () => {
  let still: Buffer;
  beforeAll(async () => {
    still = await svc.stillImage({ prompt: 'A tired person hitting the snooze button on an alarm clock at sunrise', caption: 'Morning myths', palette, sceneNo: 1, seed: 's1', width: W, height: H }, sig());
  });

  it('stillImage: PNG at the requested size, deterministic, varies with the prompt', async () => {
    expect(still.subarray(1, 4).toString('ascii')).toBe('PNG');
    const p = await svc.probe(still);
    expect([p.width, p.height]).toEqual([W, H]);
    const again = await svc.stillImage({ prompt: 'A tired person hitting the snooze button on an alarm clock at sunrise', caption: 'Morning myths', palette, sceneNo: 1, seed: 's1', width: W, height: H }, sig());
    expect(again.equals(still)).toBe(true);
    const other = await svc.stillImage({ prompt: 'Coins stacked next to a growing savings chart', caption: 'Save more', palette, sceneNo: 2, seed: 's1', width: W, height: H }, sig());
    expect(other.equals(still)).toBe(false);
  });

  it.each([2000, 3700])('kenBurns and simulatedVideoClip are %i ms ±1 frame', async (ms) => {
    const want = Math.round((ms * FPS) / 1000);
    const kb = await svc.kenBurns(still, { durationMs: ms, width: W, height: H, fps: FPS, movement: 'slow push-in', seed: 'a' }, sig());
    const sv = await svc.simulatedVideoClip(still, { durationMs: ms, width: W, height: H, fps: FPS, seed: 'a' }, sig());
    for (const [clip, name] of [[kb, 'kb'], [sv, 'sv']] as const) {
      const n = await frames(clip, `${name}-${ms}.mp4`);
      expect(Math.abs(n - (ms * FPS) / 1000)).toBeLessThanOrEqual(1);
      expect(n).toBe(want);
      const p = await svc.probe(clip);
      expect(p).toMatchObject({ width: W, height: H, fps: 30, videoCodec: 'h264', audioCodec: null });
      expect(Math.abs(p.durationMs - ms)).toBeLessThanOrEqual(1000 / FPS + 10);
    }
  });

  it('every movement renders, deterministically', async () => {
    for (const movement of ['static', 'slow push-in', 'pull-out', 'pan left', 'pan right', 'tilt up', 'handheld', 'something else']) {
      const clip = await svc.kenBurns(still, { durationMs: 1000, width: W, height: H, fps: FPS, movement, seed: 'm' }, sig());
      expect(await frames(clip, 'mv.mp4')).toBe(30);
    }
    const a = await svc.kenBurns(still, { durationMs: 1000, width: W, height: H, fps: FPS, movement: 'pan left', seed: 'x' }, sig());
    const b = await svc.kenBurns(still, { durationMs: 1000, width: W, height: H, fps: FPS, movement: 'pan left', seed: 'x' }, sig());
    expect(a.equals(b)).toBe(true);
  });

  it('limits heavy jobs to RENDER_CONCURRENCY and queues the rest', async () => {
    let peak = 0;
    const t = setInterval(() => (peak = Math.max(peak, svc.load.running)), 5);
    await Promise.all(Array.from({ length: 5 }, (_, i) => svc.kenBurns(still, { durationMs: 1000, width: W, height: H, fps: FPS, movement: 'handheld', seed: `c${i}` }, sig())));
    clearInterval(t);
    expect(peak).toBe(2);
    expect(svc.load).toEqual({ running: 0, waiting: 0 });
  });

  it('abort kills an FFmpeg job promptly', async () => {
    const ctrl = new AbortController();
    const p = svc.simulatedVideoClip(still, { durationMs: 120_000, width: 1080, height: 1920, fps: FPS, seed: 'long' }, ctrl.signal);
    await new Promise((r) => setTimeout(r, 700));
    const t0 = Date.now();
    ctrl.abort(new Error('cancelled'));
    await expect(p).rejects.toThrow('cancelled');
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('thumbnail returns a JPEG for MP4 and PNG input', async () => {
    const clip = await svc.kenBurns(still, { durationMs: 1000, width: W, height: H, fps: FPS, movement: 'static', seed: 't' }, sig());
    for (const src of [clip, still]) {
      const jpg = await svc.thumbnail(src, { atMs: 500, maxWidth: 120 });
      expect(jpg.subarray(0, 2).toString('hex')).toBe('ffd8');
      const p = await svc.probe(jpg);
      expect(p.width).toBe(120);
    }
    const late = await svc.thumbnail(clip, { atMs: 60_000 }); // past the end: falls back to the first frame
    expect(late.subarray(0, 2).toString('hex')).toBe('ffd8');
  });
});

describe('captions', () => {
  const text = 'Most people think a great morning starts with an alarm clock. Researchers found the opposite is often true, and here is why.';
  const words: WordTiming[] = text.split(' ').map((w, i) => ({ w, s: i * 0.4, e: i * 0.4 + 0.32 }));

  it('captionsAss: valid ASS whose dialogue lines cover the words in order, ≤ 2 lines of ≤ maxChars, in the safe area', () => {
    const ass = svc.captionsAss({ words, width: 1080, height: 1920, primary: '#F59E0B', outline: '#000', maxCharsPerLine: 18 });
    expect(ass).toMatch(/^\[Script Info\]/);
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('PlayResY: 1920');
    expect(ass).toMatch(/Style: Caption,Arial,\d+,&H000B9EF5,&H700B9EF5,&H00000000,/); // #F59E0B → &HAABBGGRR
    const style = ass.split('\n').find((l) => l.startsWith('Style: Caption'))!.split(',');
    expect(Number(style[21])).toBeGreaterThanOrEqual(1920 * 0.2); // MarginV keeps the bottom ~20 % clear
    expect(Number(style[20])).toBeGreaterThan(Number(style[19])); // right rail margin
    const dialogues = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(dialogues.length).toBeGreaterThan(3);
    const texts = dialogues.map((d) => d.split(',').slice(9).join(','));
    const plain = texts.map((t) => t.replace(/\{[^}]*\}/g, ''));
    expect(plain.join(' ').replace(/\\N/g, ' ').split(/\s+/)).toEqual(words.map((w) => w.w));
    for (const p of plain) {
      const lines = p.split('\\N');
      expect(lines.length).toBeLessThanOrEqual(2);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(18);
    }
    // Timed to the words: each event starts at its first word's start; events are ordered and do not overlap.
    const times = dialogues.map((d) => d.split(',').slice(1, 3).map((x) => { const [h, m, s] = x.split(':'); return +h * 3600 + +m * 60 + +s; }));
    expect(times[0][0]).toBe(0);
    for (let i = 1; i < times.length; i++) expect(times[i][0]).toBeGreaterThanOrEqual(times[i - 1][1] - 0.001);
    expect(texts[0]).toMatch(/^\{\\kf\d+\}Most/);
  });

  it('scales the font to tiny frames', () => {
    const ass = svc.captionsAss({ words, width: 108, height: 192 });
    const style = ass.split('\n').find((l) => l.startsWith('Style: Caption'))!.split(',');
    expect(Number(style[2])).toBeGreaterThanOrEqual(8);
    expect(Number(style[2])).toBeLessThanOrEqual(12);
  });
});

describe('assembly and QC', () => {
  it('assembles 3 clips + voice + captions + ambient music → H.264/AAC 48 kHz at -14 LUFS, voice length', async () => {
    const clips: Buffer[] = [];
    for (let i = 0; i < 3; i++) {
      const png = await svc.stillImage({ prompt: ['coffee at dawn', 'a team chart growing', 'mountain summit'][i], caption: `Scene ${i + 1}`, palette, sceneNo: i + 1, seed: 'asm', width: W, height: H }, sig());
      clips.push(await svc.kenBurns(png, { durationMs: 900, width: W, height: H, fps: FPS, movement: 'slow push-in', seed: `${i}` }, sig()));
    }
    const voiceWav = speechWav(3);
    const words: WordTiming[] = ['Coffee', 'first,', 'then', 'the', 'plan.', 'We', 'climb', 'together.'].map((w, i) => ({ w, s: 0.1 + i * 0.35, e: 0.1 + i * 0.35 + 0.3 }));
    const captionsAss = svc.captionsAss({ words, width: W, height: H, primary: '#F59E0B' });
    const out = await svc.assemble({ clips, voiceWav, captionsAss, music: 'ambient', width: W, height: H, fps: FPS }, sig());
    const p = await svc.probe(out.mp4);
    expect(p).toMatchObject({ width: W, height: H, fps: 30, videoCodec: 'h264', audioCodec: 'aac', audioSampleRate: 48000 });
    expect(Math.abs(p.durationMs - 3000)).toBeLessThanOrEqual(100);
    expect(Math.abs(out.durationMs - 3000)).toBeLessThanOrEqual(100);
    const a = await svc.analyze(out.mp4, sig());
    expect(a.lufs).not.toBeNull();
    expect(Math.abs(a.lufs! + 14)).toBeLessThanOrEqual(1);
    expect(a.truePeak!).toBeLessThanOrEqual(-1.0);
    expect(a.blackSegments).toEqual([]);
  });

  it('assembles without music/captions, padding the video to a longer voice', async () => {
    const png = await svc.stillImage({ prompt: 'globe', caption: '', palette, sceneNo: 1, seed: 'p', width: W, height: H }, sig());
    const clip = await svc.kenBurns(png, { durationMs: 1000, width: W, height: H, fps: FPS, movement: 'pan right', seed: 'p' }, sig());
    const out = await svc.assemble({ clips: [clip], voiceWav: speechWav(2.5), width: W, height: H, fps: FPS }, sig());
    const p = await svc.probe(out.mp4);
    expect(Math.abs(p.durationMs - 2500)).toBeLessThanOrEqual(100);
    expect(await frames(out.mp4, 'pad.mp4')).toBeGreaterThanOrEqual(74);
  });

  it('analyze detects an inserted 2 s black segment and a 2 s silence', async () => {
    const f = path.join(WORK, 'spec-files', 'qc.mp4');
    await fs.promises.mkdir(path.dirname(f), { recursive: true });
    await ffmpeg(
      ['-y', '-loglevel', 'error',
        '-f', 'lavfi', '-i', `testsrc2=s=${W}x${H}:r=30:d=2`, '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=30:d=2`, '-f', 'lavfi', '-i', `testsrc2=s=${W}x${H}:r=30:d=2`,
        '-f', 'lavfi', '-i', 'sine=f=440:d=3:sample_rate=48000', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=1:sample_rate=48000',
        '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]atrim=0:3[a1];[4:a]atrim=0:2[a2];[5:a]atrim=0:1[a3];[a1][a2][a3]concat=n=3:v=0:a=1[a]',
        '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f],
      { signal: sig() },
    );
    const a = await svc.analyze(fs.readFileSync(f), sig());
    expect(a.blackSegments).toHaveLength(1);
    expect(a.blackSegments[0].start).toBeCloseTo(2, 0);
    expect(a.blackSegments[0].end).toBeCloseTo(4, 0);
    expect(a.silences).toHaveLength(1);
    expect(a.silences[0].start).toBeCloseTo(3, 0);
    expect(a.silences[0].end).toBeCloseTo(5, 0);
    expect(a.lufs).not.toBeNull();
    expect(a.truePeak).not.toBeNull();
    // The black stretch is also a still picture: ≥ 2 s frozen.
    expect(a.frozenSegments.some((s) => s.start >= 1.9 && s.start <= 2.2)).toBe(true);
  });
});

describe('tiny frames (pipeline tests run at 108×192)', () => {
  const w = 108, h = 192;
  it('every method works at 108×192', async () => {
    const html = scene({ D: 1, w, h });
    const v = await svc.validateMotion(html, { width: w, height: h }, sig());
    expect(v.problems).toEqual([]);
    const m = await svc.renderMotion(html, { width: w, height: h, fps: FPS, durationS: 1, checkpointKey: 'tiny' }, sig());
    expect(await svc.probe(m.mp4)).toMatchObject({ width: w, height: h, fps: 30 });
    const png = await svc.stillImage({ prompt: 'a phone with notifications', caption: 'Tiny', palette, sceneNo: 3, seed: 't', width: w, height: h }, sig());
    const kb = await svc.kenBurns(png, { durationMs: 1000, width: w, height: h, fps: FPS, movement: 'handheld', seed: 't' }, sig());
    const sv = await svc.simulatedVideoClip(png, { durationMs: 1000, width: w, height: h, fps: FPS, seed: 't' }, sig());
    const captions = svc.captionsAss({ words: [{ w: 'Tiny', s: 0, e: 0.4 }, { w: 'frames.', s: 0.5, e: 1 }], width: w, height: h });
    const out = await svc.assemble({ clips: [m.mp4, kb, sv], voiceWav: speechWav(2.5), captionsAss: captions, music: 'ambient', width: w, height: h, fps: FPS }, sig());
    const p = await svc.probe(out.mp4);
    expect(p).toMatchObject({ width: w, height: h, fps: 30, videoCodec: 'h264', audioCodec: 'aac', audioSampleRate: 48000 });
    expect(Math.abs(p.durationMs - 2500)).toBeLessThanOrEqual(100);
    const thumb = await svc.thumbnail(out.mp4, { atMs: 1000, maxWidth: 540 });
    expect((await svc.probe(thumb)).width).toBe(w); // never upscaled
  });
});
