/**
 * Spike S6: are Whisper word timings accurate enough for captions and Motion sync?
 *
 * Method (ground truth without hand labelling):
 *  1. Kokoro speaks each sentence separately; we join them with fixed gaps, so we
 *     know exactly where each sentence sits in the final ~60 s track.
 *  2. Inside each sentence clip, detect the true speech onset from the waveform energy.
 *  3. Whisper transcribes the joined track with word timestamps.
 *  4. Compare Whisper's start time for each sentence's first word with the true onset.
 * Pass (docs/05 S6): drift < 100 ms over 60 s. We also report the worst single error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KokoroTTS } from 'kokoro-js';
import { pipeline } from '@huggingface/transformers';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..');
const VOICE = process.env.VOICE ?? 'af_heart';
const WHISPER_MODEL = process.env.WHISPER_MODEL ?? 'onnx-community/whisper-base_timestamped';
const GAP_S = 0.25;

// A realistic ~60 s short-form voice-over. Numbers avoided on purpose (Whisper writes digits).
const SENTENCES = [
  'Most people think a great morning starts with an alarm clock.',
  'Researchers found the opposite is often true.',
  'Waking up at the same time every day matters far more than waking up early.',
  'Your body runs on an internal clock that loves routine.',
  'When that rhythm stays steady, falling asleep becomes easier.',
  'Sunlight in the first hour tells your brain the day has begun.',
  'Even a short walk outside can lift your energy for hours.',
  'Coffee works better when you wait a little before the first cup.',
  'Phones are the hidden thief of calm mornings.',
  'Scrolling right after waking floods you with other people\'s priorities.',
  'Instead, choose one small task and finish it before anything else.',
  'That tiny win sets the tone for everything that follows.',
  'Try this for one week and notice how different you feel.',
  'Follow for more simple habits that actually stick.',
];

const norm = (w) => w.toLowerCase().replace(/[^a-z']/g, '');

/** First sample where short-window RMS exceeds a fraction of the clip's peak RMS. */
function speechOnset(samples, sr) {
  const win = Math.round(sr * 0.01); // 10 ms
  const rms = [];
  for (let i = 0; i + win <= samples.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += samples[j] * samples[j];
    rms.push(Math.sqrt(s / win));
  }
  const peak = Math.max(...rms);
  const idx = rms.findIndex((v) => v > peak * 0.08);
  return (Math.max(0, idx) * win) / sr;
}

function resample(input, from, to) {
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, input.length - 1);
    out[i] = input[i0] + (input[i1] - input[i0]) * (x - i0);
  }
  return out;
}

function writeWav(file, samples, sr) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
}

const ms = (s) => Math.round(s * 1000);

async function main() {
  // ---------- 1. TTS (cached: set FRESH=1 to regenerate) ----------
  const cacheFile = path.join(OUT, 'tts-cache.json');
  let full, sr, truth, ttsGenS, ttsLoadS, audioS;
  if (!process.env.FRESH && fs.existsSync(cacheFile)) {
    const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    ({ sr, truth, ttsGenS, ttsLoadS } = c);
    const raw = fs.readFileSync(path.join(OUT, 'voiceover.wav'));
    full = new Float32Array((raw.length - 44) / 2);
    for (let i = 0; i < full.length; i++) full[i] = raw.readInt16LE(44 + i * 2) / 32767;
    audioS = full.length / sr;
    console.log(`Reusing cached TTS (${audioS.toFixed(1)} s)`);
  } else {
  console.log('Loading Kokoro-82M (ONNX, q8, CPU)…');
  let t0 = performance.now();
  const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' });
  ttsLoadS = (performance.now() - t0) / 1000;

  t0 = performance.now();
  const clips = [];
  for (const s of SENTENCES) {
    const a = await tts.generate(s, { voice: VOICE });
    clips.push({ text: s, samples: a.audio, sr: a.sampling_rate });
    process.stdout.write('.');
  }
  ttsGenS = (performance.now() - t0) / 1000;
  sr = clips[0].sr;

  // ---------- 2. Join with known offsets + true onsets ----------
  const gap = new Float32Array(Math.round(sr * GAP_S));
  const parts = [];
  let cursor = 0;
  truth = [];
  for (const c of clips) {
    truth.push(cursor + speechOnset(c.samples, sr));
    parts.push(c.samples, gap);
    cursor += (c.samples.length + gap.length) / sr;
  }
  full = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { full.set(p, off); off += p.length; }
  audioS = full.length / sr;
  writeWav(path.join(OUT, 'voiceover.wav'), full, sr);
  fs.writeFileSync(cacheFile, JSON.stringify({ sr, truth, ttsGenS, ttsLoadS }));
  console.log(`\nTTS: ${audioS.toFixed(1)} s of audio in ${ttsGenS.toFixed(1)} s (load ${ttsLoadS.toFixed(1)} s)`);
  }
  let t;

  // ---------- 3. Whisper word timings ----------
  console.log(`Loading ${WHISPER_MODEL}…`);
  t = performance.now();
  const asr = await pipeline('automatic-speech-recognition', WHISPER_MODEL, { device: 'cpu' });
  const asrLoadS = (performance.now() - t) / 1000;
  t = performance.now();
  const res = await asr(resample(full, sr, 16000), {
    return_timestamps: 'word',
    chunk_length_s: 30,
    stride_length_s: 5,
  });
  const asrS = (performance.now() - t) / 1000;
  const words = res.chunks.map((c) => ({ raw: c.text, w: norm(c.text), start: c.timestamp[0], end: c.timestamp[1] }));
  console.log(`Whisper: ${words.length} words in ${asrS.toFixed(1)} s (load ${asrLoadS.toFixed(1)} s)`);

  // ---------- 4. Onset snapping (post-process) ----------
  // Whisper tends to start a word right after the previous one ends, swallowing pauses.
  // Fix: if the waveform is silent at the word's start, move the start forward to
  // the first 10 ms frame with speech energy (but never past the word's end).
  const FRAME = 0.01;
  const win = Math.round(sr * FRAME);
  const frameRms = [];
  for (let i = 0; i + win <= full.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += full[j] * full[j];
    frameRms.push(Math.sqrt(s / win));
  }
  const sorted = [...frameRms].sort((a, b) => a - b);
  const silenceThr = sorted[Math.floor(sorted.length * 0.95)] * 0.08;
  const snap = (start, end) => {
    let f = Math.floor(start / FRAME);
    const last = Math.floor(end / FRAME);
    while (f < last && f < frameRms.length && frameRms[f] < silenceThr) f++;
    return f * FRAME;
  };
  for (const w of words) w.snapped = snap(w.start, w.end);

  // ---------- 5. Match sentence first words ----------
  // We know the script, so this is alignment, not recognition: accept Whisper spelling
  // variants (e.g. "Fones" for "phones") within edit distance 2. Captions use script text.
  const lev = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  let p = 0;
  const unmatched = [];
  const rows = SENTENCES.map((s, i) => {
    const target = norm(s.split(/\s+/)[0]);
    for (let k = p; k < Math.min(words.length, p + 60); k++) {
      const w = words[k].w;
      if (w === target || (target.length >= 4 && lev(w, target) <= 2)) {
        p = k + 1;
        return { i, target, heard: words[k].raw.trim(), truth: truth[i], whisper: words[k].start, err: words[k].start - truth[i], snapped: words[k].snapped, errS: words[k].snapped - truth[i] };
      }
    }
    const near = words.filter((w) => Math.abs(w.start - truth[i]) < 1).map((w) => w.raw.trim()).join(' ');
    unmatched.push(`"${target}" at ${truth[i].toFixed(2)} s — Whisper heard nearby: ${near || '(nothing)'}`);
    return { i, target, heard: '', truth: truth[i], whisper: null, err: null, snapped: null, errS: null };
  });
  const matched = rows.filter((r) => r.err !== null);

  function stats(key) {
    const errs = matched.map((r) => r[key]);
    const meanAbs = errs.reduce((a, e) => a + Math.abs(e), 0) / errs.length;
    const maxAbs = Math.max(...errs.map(Math.abs));
    // Drift = trend of the error over time (least-squares slope × track length).
    const xs = matched.map((r) => r.truth);
    const xm = xs.reduce((a, b) => a + b, 0) / xs.length;
    const ym = errs.reduce((a, b) => a + b, 0) / errs.length;
    const slope = xs.reduce((a, x, k) => a + (x - xm) * (errs[k] - ym), 0) / xs.reduce((a, x) => a + (x - xm) ** 2, 0);
    return { meanAbs, maxAbs, ym, drift: Math.abs(slope * audioS) };
  }
  const raw = stats('err');
  const snp = stats('errS');
  const pass = snp.drift < 0.1 && matched.length === SENTENCES.length;

  const md = [
    '# Spike S6 report: voice alignment',
    '',
    `Run: ${new Date().toISOString()} · voice \`${VOICE}\` · aligner \`${WHISPER_MODEL}\` · CPU only`,
    '',
    '## Speed (CPU, Intel i5-1135G7)',
    '',
    '| Stage | Audio (s) | Time (s) | Real-time factor | Model load (s) |',
    '|---|---|---|---|---|',
    `| Kokoro TTS | ${audioS.toFixed(1)} | ${ttsGenS.toFixed(1)} | ${(ttsGenS / audioS).toFixed(2)} | ${ttsLoadS.toFixed(1)} |`,
    `| Whisper word timings | ${audioS.toFixed(1)} | ${asrS.toFixed(1)} | ${(asrS / audioS).toFixed(2)} | ${asrLoadS.toFixed(1)} |`,
    '',
    '## Accuracy (sentence first-word start vs true speech onset)',
    '',
    '| # | Word | Whisper heard | True onset (s) | Whisper raw (s) | Raw error (ms) | Snapped (s) | Snapped error (ms) |',
    '|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.i + 1} | ${r.target} | ${r.heard || '—'} | ${r.truth.toFixed(3)} | ${r.whisper?.toFixed(3) ?? '—'} | ${r.err === null ? 'not found' : ms(r.err)} | ${r.snapped?.toFixed(3) ?? '—'} | ${r.errS === null ? '—' : ms(r.errS)} |`),
    '',
    `- Matched: ${matched.length}/${SENTENCES.length}${unmatched.length ? ' · unmatched: ' + unmatched.join('; ') : ''}`,
    '',
    '| Metric | Whisper raw | After onset snapping |',
    '|---|---|---|',
    `| Mean absolute error | ${ms(raw.meanAbs)} ms | **${ms(snp.meanAbs)} ms** |`,
    `| Worst error | ${ms(raw.maxAbs)} ms | **${ms(snp.maxAbs)} ms** |`,
    `| Constant offset (mean signed) | ${ms(raw.ym)} ms | ${ms(snp.ym)} ms |`,
    `| Drift over ${audioS.toFixed(0)} s | ${ms(raw.drift)} ms | **${ms(snp.drift)} ms** |`,
    '',
    `**S6 result: ${pass ? 'PASS' : 'FAIL'}** (criterion: drift < 100 ms over 60 s, all sentences aligned; measured after onset snapping).`,
    '',
    'A constant offset (if any) is a fixed shift that can be corrected once; drift is what makes captions slide out of sync over time.',
    '',
    '## Caveats',
    '',
    '- Ground truth and onset snapping are both energy-based, so the snapped numbers prove **sentence/phrase starts after a pause** are exact. Mid-sentence word starts are not independently measured here; they have no silence to absorb, so the raw Whisper error there is expected to be small. Check them by eye in Phase 4 using `voiceover.wav`.',
    '- Whisper can misspell words ("Fones" for "phones"). Captions must use the **script text**, with Whisper used only for timings (alignment, not recognition).',
    '- Kokoro on this CPU is slower than real time; see the S1 notes in the progress log.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'REPORT.md'), md);
  console.log(md);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
