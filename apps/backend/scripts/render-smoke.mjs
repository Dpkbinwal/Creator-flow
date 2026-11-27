// Full-size smoke test for the render engine (Phase 5): validate + render a 60 s Motion scene at 1080×1920@30
// (FR-MOT-06: ≤ 180 s on the laptop CPU), then build a 60 s video from 8 stills → Ken Burns clips + a 60 s voice WAV
// with captions and the ambient music bed, and measure loudness (FR-REN-01: -14 LUFS ±1).
// Usage (from apps/backend): node scripts/render-smoke.mjs
// Transpiles src/modules/render + platform/{config,logger} into node_modules/.cache/render-smoke (no build, no dist
// changes). Outputs go to <repo>/.cache/render-smoke/.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(backend, '../..');
const buildDir = path.join(backend, 'node_modules/.cache/render-smoke');
const outDir = path.join(repo, '.cache/render-smoke');
require('dotenv').config({ path: path.join(repo, '.env') });
process.env.NODE_ENV ||= 'development';
process.env.LOG_LEVEL = 'warn';
process.env.RENDER_WORK_DIR ||= path.join(repo, '.cache/render');

// ---- transpile (keeps the src/ layout so relative imports resolve) ----
fs.rmSync(buildDir, { recursive: true, force: true });
const files = ['platform/config.ts', 'platform/logger.ts'];
const walk = (d) => fs.readdirSync(path.join(backend, 'src', d), { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : e.name.endsWith('.ts') && files.push(`${d}/${e.name}`)));
walk('modules/render');
for (const f of files) {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(backend, 'src', f), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, experimentalDecorators: true, emitDecoratorMetadata: true },
    fileName: f,
  });
  const out = path.join(buildDir, f.replace(/\.ts$/, '.js'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, outputText);
}
require('reflect-metadata');
const { RenderService } = require(path.join(buildDir, 'modules/render/public/index.js'));
fs.mkdirSync(outDir, { recursive: true });

const svc = new RenderService();
await svc.onModuleInit();
const sig = () => new AbortController().signal;
const W = 1080, H = 1920, FPS = 30;
const sec = (ms) => (ms / 1000).toFixed(1);
const time = async (fn) => {
  const t0 = performance.now();
  const r = await fn();
  return [r, performance.now() - t0];
};

// Event-loop health: the BullMQ worker shares this loop and must keep renewing job locks.
let maxLag = 0, last = performance.now();
const lagTimer = setInterval(() => {
  const now = performance.now();
  maxLag = Math.max(maxLag, now - last - 50);
  last = now;
}, 50);

const results = [];
const line = (s) => {
  console.log(s);
  results.push(s);
};

try {
  console.log(`render smoke: ${W}x${H}@${FPS}, RENDER_CONCURRENCY=${process.env.RENDER_CONCURRENCY ?? 2}, RENDER_MOTION_PAGES=${process.env.RENDER_MOTION_PAGES ?? 3}`);

  // ---------- 1. Motion: 60 s reference scene ----------
  const ref = fs.readFileSync(path.join(repo, 'spikes/s2-motion-render/fixtures/reference-scene-1.html'), 'utf8');
  const html60 = ref.replace('const D = 10;', 'const D = 60;');
  const [check, tVal] = await time(() => svc.validateMotion(html60, { width: W, height: H }, sig()));
  line(`validateMotion (60 s scene): ${check.ok ? 'PASS' : 'FAIL ' + check.problems.join(' | ')} in ${sec(tVal)} s`);
  const [motion, tMot] = await time(() => svc.renderMotion(html60, { width: W, height: H, fps: FPS, durationS: 60, checkpointKey: 'smoke-motion-60s' }, sig()));
  const pm = await svc.probe(motion.mp4);
  line(`renderMotion 60 s: ${motion.frames} frames in ${sec(tMot)} s = ${(motion.frames / (tMot / 1000)).toFixed(1)} frames/s ${tMot <= 180_000 ? 'PASS' : 'FAIL'} (target ≤ 180 s) → ${pm.width}x${pm.height} ${pm.fps} fps ${pm.videoCodec} ${sec(pm.durationMs)} s ${(pm.sizeBytes / 1e6).toFixed(1)} MB`);
  fs.writeFileSync(path.join(outDir, 'motion-60s.mp4'), motion.mp4);

  // ---------- 2. Cheap mode: 8 stills → Ken Burns (7.5 s each) ----------
  const palette = { bg: '#0F172A', fg: '#F8FAFC', accent: '#F59E0B' };
  const prompts = [
    'A tired person hitting snooze on an alarm clock at sunrise',
    'Researchers studying sleep data on a growing chart',
    'A calm bedroom at night with the moon outside',
    'A cup of coffee steaming on a kitchen table',
    'A runner on a mountain trail at dawn',
    'A phone full of notifications on a desk',
    'A brain lighting up with new ideas',
    'A team celebrating a goal together',
  ];
  const movements = ['slow push-in', 'pan left', 'pull-out', 'tilt up', 'handheld', 'pan right', 'slow push-in', 'static'];
  const [stills, tStills] = await time(() =>
    Promise.all(prompts.map((prompt, i) => svc.stillImage({ prompt, caption: `Scene ${i + 1}`, palette, sceneNo: i + 1, seed: 'smoke', width: W, height: H }, sig()))),
  );
  line(`stillImage ×8 (1080x1920 PNG, concurrency-limited): ${sec(tStills)} s total, ${(tStills / 8 / 1000).toFixed(2)} s per still`);
  stills.forEach((png, i) => fs.writeFileSync(path.join(outDir, `still-${i + 1}.png`), png));
  const perScene = [];
  const [clips, tKb] = await time(() =>
    Promise.all(
      stills.map(async (png, i) => {
        const t0 = performance.now();
        const clip = await svc.kenBurns(png, { durationMs: 7500, width: W, height: H, fps: FPS, movement: movements[i], seed: `s${i}` }, sig());
        perScene.push(performance.now() - t0);
        return clip;
      }),
    ),
  );
  line(`kenBurns ×8 (7.5 s each, 225 frames): ${sec(tKb)} s wall for 60 s of clips; per scene (incl. queue wait) ${perScene.map((t) => sec(t)).join(', ')} s`);
  const [premium, tPrem] = await time(() => svc.simulatedVideoClip(stills[0], { durationMs: 7500, width: W, height: H, fps: FPS, seed: 'p' }, sig()));
  line(`simulatedVideoClip (7.5 s): ${sec(tPrem)} s`);
  fs.writeFileSync(path.join(outDir, 'kenburns-1.mp4'), clips[0]);
  fs.writeFileSync(path.join(outDir, 'premium-1.mp4'), premium);

  // ---------- 3. 60 s voice + captions + music → final ----------
  const voiceWav = speechWav(60);
  const script = ('Most people think a great morning starts with an alarm clock. Researchers found the opposite is often true. ' +
    'Your body has its own clock, and fighting it leaves you groggy for hours. Light, not noise, is what wakes the brain gently. ' +
    'Try opening the curtains before you reach for your phone. Keep your coffee for ninety minutes after waking. ' +
    'Move your body, even for five minutes, and drink a glass of water. Small habits, repeated daily, beat any alarm. ' +
    'Pick one of these tomorrow and notice the difference. Follow for more science-backed routines that actually work.').split(' ');
  const per = 60 / script.length;
  const words = script.map((w, i) => ({ w, s: +(i * per).toFixed(3), e: +(i * per + per * 0.8).toFixed(3) }));
  const captionsAss = svc.captionsAss({ words, width: W, height: H, primary: '#F59E0B', outline: '#000000' });
  fs.writeFileSync(path.join(outDir, 'captions.ass'), captionsAss);
  const [final, tAsm] = await time(() => svc.assemble({ clips, voiceWav, captionsAss, music: 'ambient', width: W, height: H, fps: FPS }, sig()));
  const pf = await svc.probe(final.mp4);
  fs.writeFileSync(path.join(outDir, 'final-60s.mp4'), final.mp4);
  const [qc, tQc] = await time(() => svc.analyze(final.mp4, sig()));
  line(`assemble 60 s (8 clips + voice + captions + music): ${sec(tAsm)} s → ${pf.width}x${pf.height} ${pf.fps} fps ${pf.videoCodec}/${pf.audioCodec} ${pf.audioSampleRate} Hz, ${sec(pf.durationMs)} s, ${(pf.sizeBytes / 1e6).toFixed(1)} MB`);
  line(`analyze (${sec(tQc)} s): ${qc.lufs} LUFS ${qc.lufs !== null && Math.abs(qc.lufs + 14) <= 1 ? 'PASS' : 'FAIL'} (target -14 ±1), true peak ${qc.truePeak} dBTP, black ${JSON.stringify(qc.blackSegments)}, silences ${JSON.stringify(qc.silences)}, frozen ${JSON.stringify(qc.frozenSegments)}`);
  fs.writeFileSync(path.join(outDir, 'thumb.jpg'), await svc.thumbnail(final.mp4, { atMs: 3000, maxWidth: 540 }));
  line(`event loop: max lag ${maxLag.toFixed(0)} ms`);
  line(`outputs: ${outDir}`);
} finally {
  clearInterval(lagTimer);
  await svc.onModuleDestroy();
}

/** Speech-like 16-bit mono WAV: voiced syllables (140 Hz + harmonics, 4 Hz envelope) with short pauses. */
function speechWav(seconds, sr = 24_000) {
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
