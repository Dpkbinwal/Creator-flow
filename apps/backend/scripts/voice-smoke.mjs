// Smoke test for the REAL local voice engines (Kokoro TTS + Whisper word timings, CPU, worker thread).
// Usage (from apps/backend): node scripts/voice-smoke.mjs [--no-hindi]
// Transpiles src/modules/ai-gateway/internal/engines/*.ts into node_modules/.cache/voice-smoke (no full build, no dist
// changes), runs English (and a short Hindi line), and writes the WAVs to <repo>/.cache/voice-smoke/.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(backend, '../..');
const srcDir = path.join(backend, 'src/modules/ai-gateway/internal/engines');
const buildDir = path.join(backend, 'node_modules/.cache/voice-smoke'); // inside apps/backend so packages resolve
const outDir = path.join(repo, '.cache/voice-smoke');
process.env.HF_CACHE_DIR ||= path.join(repo, '.cache/hf');

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });
for (const f of fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts'))) {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(srcDir, f), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: f,
  });
  fs.writeFileSync(path.join(buildDir, f.replace(/\.ts$/, '.js')), outputText);
}
const voice = require(path.join(buildDir, 'voice.js'));
const engine = voice.voiceEngines('real');

const sec = (ms) => (ms / 1000).toFixed(2);
const fmt = (w) => `"${w.w}" ${w.s.toFixed(2)}–${w.e.toFixed(2)} s`;

// Event-loop health while the models run: the main thread must stay responsive (BullMQ lock renewal).
let maxLag = 0;
let last = performance.now();
const lagTimer = setInterval(() => {
  const now = performance.now();
  maxLag = Math.max(maxLag, now - last - 50);
  last = now;
}, 50);

async function run(label, text, language, voiceId) {
  const signal = new AbortController().signal;
  console.log(`\n=== ${label} (${voiceId}) ===\n${text}`);
  maxLag = 0;
  let t = performance.now();
  const synth = await engine.synthesize({ text, voice: voiceId, speed: 1, language }, signal);
  const synthMs = performance.now() - t;
  const file = path.join(outDir, `${label.toLowerCase()}.wav`);
  fs.writeFileSync(file, synth.wav);
  t = performance.now();
  const { words } = await engine.align({ wav: synth.wav, text, language }, signal);
  const alignMs = performance.now() - t;
  const expected = voice.scriptWords(text).length;
  const monotonic = words.every((w, i) => w.s <= w.e && (i === 0 || w.s >= words[i - 1].e));
  console.log(`wav: ${file}`);
  console.log(`audio ${sec(synth.durationMs)} s @ ${synth.sampleRate} Hz · synthesis ${sec(synthMs)} s (RTF ${(synthMs / synth.durationMs).toFixed(2)}, incl. model load on first call)`);
  console.log(`alignment ${sec(alignMs)} s (RTF ${(alignMs / synth.durationMs).toFixed(2)}, incl. model load on first call)`);
  console.log(`words ${words.length}/${expected} ${words.length === expected ? 'MATCH' : 'MISMATCH'} · monotonic ${monotonic} · max event-loop lag ${maxLag.toFixed(0)} ms`);
  console.log(`first: ${fmt(words[0])} · last: ${fmt(words[words.length - 1])}`);
  console.log('all:', words.map((w) => `${w.w}@${w.s.toFixed(2)}`).join(' '));
  // Diagnostics: what Whisper actually heard (the engine maps it back onto the script words above).
  const { decodeWav, resampleLinear } = require(path.join(buildDir, 'wav.js'));
  const { samples, sampleRate } = decodeWav(synth.wav);
  const heard = await engine.client.request({ op: 'asr', audio: resampleLinear(samples, sampleRate, 16000), language }, [], signal);
  console.log(`whisper heard: ${heard.text.trim()}`);
  return words.length === expected && monotonic;
}

async function abortCase(label, afterMs) {
  const ac = new AbortController();
  const t = performance.now();
  const long = 'This sentence is long enough to still be synthesising when we abort it. '.repeat(4);
  const p = engine.synthesize({ text: long, voice: 'af_heart', speed: 1, language: 'en' }, ac.signal);
  setTimeout(() => ac.abort(new Error('cancelled by smoke test')), afterMs);
  const r = await p.then(() => 'resolved (unexpected)', (e) => `rejected: ${e.message}`);
  const t2 = performance.now();
  const again = await engine.synthesize({ text: 'Back again.', voice: 'af_heart', speed: 1, language: 'en' }, new AbortController().signal);
  console.log(`${label}: ${r} after ${sec(t2 - t)} s; next request OK ${sec(performance.now() - t2)} s later (waits for the cancelled job's current sentence)`);
  return r.startsWith('rejected') && again.durationMs > 0;
}

async function abortCheck() {
  console.log('\n=== abort ===');
  const midInference = await abortCase('abort mid-inference (models loaded)', 1500);
  await voice.shutdownVoiceEngines(); // idle worker: terminated; the next request starts a fresh one
  const duringLoad = await abortCase('abort during model load (fresh worker)', 300);
  return midInference && duringLoad;
}

let ok = true;
try {
  ok = (await run(
    'English',
    'Phones are the hidden thief of calm mornings. In 2024, researchers tracked 3,000 people for 12 weeks. Try this for one week, and notice how different you feel!',
    'en',
    'af_heart',
  )) && ok;
  if (!process.argv.includes('--no-hindi')) {
    ok = (await run('Hindi', 'नमस्ते दोस्तों! आज हम सुबह की अच्छी आदतों के बारे में बात करेंगे।', 'hi', 'hf_alpha')) && ok;
  }
  ok = (await abortCheck()) && ok;
} catch (err) {
  console.error(err);
  ok = false;
} finally {
  clearInterval(lagTimer);
  await voice.shutdownVoiceEngines();
}
console.log(`\nvoice smoke: ${ok ? 'PASS' : 'FAIL'}`);
process.exit(ok ? 0 : 1);
