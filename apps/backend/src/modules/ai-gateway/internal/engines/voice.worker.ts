// Voice model host, run in a long-lived worker thread (see voice.ts). It only does model inference, one request at
// a time: Kokoro-82M TTS (spike S6) and Whisper word timestamps. Models load lazily on first use and stay loaded.
//
// Self-contained on purpose (no relative imports): it runs compiled (dist/*.js) and, in dev/tests from src, as a
// .ts file through Node's built-in type stripping. Keep the syntax erasable (no enums/namespaces/parameter properties).
import { parentPort, workerData } from 'node:worker_threads';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Lang = string; // a script language id (packages/shared SCRIPT_LANGUAGES)
type Req =
  | { id: number; op: 'synth'; chunks: string[]; voice: string; speed: number; language: Lang }
  | { id: number; op: 'asr'; audio: Float32Array; language: Lang; whisperLanguage?: string };

const KOKORO_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const WHISPER_ID = 'onnx-community/whisper-base_timestamped';
const cacheDir: string | undefined = workerData?.cacheDir;

// Package names are passed as values so the compiler does not need their (ESM-only, exports-map) type declarations.
const load = (id: string): Promise<any> => import(id);

let hfPromise: Promise<any> | null = null;
let ttsPromise: Promise<any> | null = null;
let asrPromise: Promise<any> | null = null;
let phonemizerPromise: Promise<any> | null = null;

function hf(): Promise<any> {
  if (!hfPromise) {
    hfPromise = load('@huggingface/transformers').then((m: any) => {
      if (cacheDir) m.env.cacheDir = cacheDir; // kokoro-js resolves the same module instance, so this covers both
      return m;
    });
  }
  return hfPromise;
}

function tts(): Promise<any> {
  if (!ttsPromise) {
    ttsPromise = hf()
      .then(() => load('kokoro-js'))
      .then((k: any) => k.KokoroTTS.from_pretrained(KOKORO_ID, { dtype: 'q8', device: 'cpu' }));
    ttsPromise.catch(() => (ttsPromise = null));
  }
  return ttsPromise;
}

function asr(): Promise<any> {
  if (!asrPromise) {
    asrPromise = hf().then((m: any) => m.pipeline('automatic-speech-recognition', WHISPER_ID, { device: 'cpu', dtype: 'fp32' }));
    asrPromise.catch(() => (asrPromise = null));
  }
  return asrPromise;
}

function phonemizer(): Promise<any> {
  if (!phonemizerPromise) phonemizerPromise = load('phonemizer');
  return phonemizerPromise;
}

// ---------- Hindi grapheme-to-phoneme ----------
// kokoro-js only phonemises English (its bundled eSpeak has no Hindi), but the Kokoro model has Hindi voices
// (hf_alpha, hf_beta, hm_omega, hm_psi) trained on eSpeak-style IPA. Devanagari is close to phonemic, so a rule-based
// converter (inherent schwa + schwa deletion + nasalisation) gets most words right. Latin runs use English eSpeak.

const CONS: Record<string, string> = {
  'क': 'k', 'ख': 'kʰ', 'ग': 'ɡ', 'घ': 'ɡʰ', 'ङ': 'ŋ',
  'च': 'ʧ', 'छ': 'ʧʰ', 'ज': 'ʤ', 'झ': 'ʤʰ', 'ञ': 'ɲ',
  'ट': 'ʈ', 'ठ': 'ʈʰ', 'ड': 'ɖ', 'ढ': 'ɖʰ', 'ण': 'ɳ',
  'त': 't', 'थ': 'tʰ', 'द': 'd', 'ध': 'dʰ', 'न': 'n', 'ऩ': 'n',
  'प': 'p', 'फ': 'pʰ', 'ब': 'b', 'भ': 'bʰ', 'म': 'm',
  'य': 'j', 'र': 'ɾ', 'ऱ': 'ɾ', 'ल': 'l', 'ळ': 'ɭ', 'व': 'ʋ',
  'श': 'ʃ', 'ष': 'ʂ', 'स': 's', 'ह': 'h',
  'क़': 'q', 'ख़': 'x', 'ग़': 'ɣ', 'ज़': 'z', 'ड़': 'ɽ', 'ढ़': 'ɽʰ', 'फ़': 'f', 'य़': 'j',
};
const NUKTA: Record<string, string> = { 'क': 'क़', 'ख': 'ख़', 'ग': 'ग़', 'ज': 'ज़', 'ड': 'ड़', 'ढ': 'ढ़', 'फ': 'फ़', 'य': 'य़' };
const VOWEL: Record<string, string> = {
  'अ': 'ə', 'आ': 'aː', 'इ': 'ɪ', 'ई': 'iː', 'उ': 'ʊ', 'ऊ': 'uː', 'ऋ': 'ɾɪ', 'ॠ': 'ɾiː',
  'ए': 'eː', 'ऐ': 'ɛː', 'ओ': 'oː', 'औ': 'ɔː', 'ऑ': 'ɔ', 'ऍ': 'æ', 'ऎ': 'e', 'ऒ': 'o',
};
const MATRA: Record<string, string> = {
  'ा': 'aː', 'ि': 'ɪ', 'ी': 'iː', 'ु': 'ʊ', 'ू': 'uː', 'ृ': 'ɾɪ', 'ॄ': 'ɾiː',
  'े': 'eː', 'ै': 'ɛː', 'ो': 'oː', 'ौ': 'ɔː', 'ॉ': 'ɔ', 'ॅ': 'æ', 'ॆ': 'e', 'ॊ': 'o',
};
const VIRAMA = '्';
const NUKTA_SIGN = '़';
const HOMORGANIC: Record<string, string> = {
  k: 'ŋ', ɡ: 'ŋ', q: 'ŋ', x: 'ŋ', ɣ: 'ŋ', ʧ: 'ɲ', ʤ: 'ɲ', ʈ: 'ɳ', ɖ: 'ɳ', ɽ: 'ɳ', t: 'n', d: 'n', p: 'm', b: 'm', f: 'm',
};

type Tok = { k: 'C'; p: string } | { k: 'V'; p: string; inherent: boolean; nasal: boolean; dropped: boolean } | { k: 'N' } | { k: 'H' };

function hindiWord(word: string): string {
  const toks: Tok[] = [];
  const ch = Array.from(word.normalize('NFC'));
  for (let i = 0; i < ch.length; i++) {
    let c = ch[i];
    if (ch[i + 1] === NUKTA_SIGN && NUKTA[c]) { c = NUKTA[c]; i++; }
    if (CONS[c]) {
      toks.push({ k: 'C', p: CONS[c] });
      const next = ch[i + 1];
      if (next === VIRAMA) i++;
      else if (next && MATRA[next]) { toks.push({ k: 'V', p: MATRA[next], inherent: false, nasal: false, dropped: false }); i++; }
      else toks.push({ k: 'V', p: 'ə', inherent: true, nasal: false, dropped: false });
    } else if (VOWEL[c]) toks.push({ k: 'V', p: VOWEL[c], inherent: false, nasal: false, dropped: false });
    else if (c === 'ं' || c === 'ँ') toks.push({ k: 'N' });
    else if (c === 'ः') toks.push({ k: 'H' });
    else if (c === 'ॐ') toks.push({ k: 'V', p: 'oː', inherent: false, nasal: false, dropped: false }, { k: 'C', p: 'm' });
  }
  // Schwa deletion, right to left: word-final inherent schwa, then medial ones in the context V C _ C V.
  const vIdx = toks.map((t, i) => (t.k === 'V' ? i : -1)).filter((i) => i >= 0);
  const live = (t: Tok | undefined) => t?.k === 'V' && !t.dropped;
  for (let n = vIdx.length - 1; n >= 1; n--) {
    const i = vIdx[n];
    const v = toks[i] as Extract<Tok, { k: 'V' }>;
    if (!v.inherent) continue;
    const after = toks.slice(i + 1).filter((t) => t.k !== 'H');
    const nasalised = after[0]?.k === 'N';
    if (n === vIdx.length - 1 && !after.some((t) => t.k === 'C') && !nasalised) { v.dropped = true; continue; }
    const beforeCons = toks[i - 1]?.k === 'C' && live(toks[i - 2]);
    const afterCV = toks[i + 1]?.k === 'C' && live(toks[i + 2]);
    if (beforeCons && afterCV) v.dropped = true;
  }
  // Anusvara / chandrabindu: a nasal consonant before a stop, otherwise a nasalised vowel.
  let out = '';
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'C') out += t.p;
    else if (t.k === 'H') out += 'h';
    else if (t.k === 'V') {
      if (t.dropped) continue;
      const next = toks[i + 1];
      if (next?.k === 'N') {
        const after = toks[i + 2];
        const nasal = after?.k === 'C' ? HOMORGANIC[after.p.replace('ʰ', '')] : undefined;
        out += nasal ? t.p + nasal : t.p[0] + '̃' + t.p.slice(1);
        i++;
      } else out += t.p;
    }
  }
  return out;
}

async function hindiPhonemes(text: string): Promise<string> {
  const parts: string[] = [];
  const re = /([ऀ-ॣ॰-ॿ]+)|([A-Za-z0-9०-९][A-Za-z0-9'.,०-९]*)|([।॥.,!?;:—…"()]+)|(\s+)/g;
  for (const m of text.normalize('NFC').matchAll(re)) {
    if (m[1]) parts.push(hindiWord(m[1]));
    else if (m[2]) {
      const latin = m[2].replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
      const ph = await phonemizer();
      parts.push((await ph.phonemize(latin, 'en-us')).join(' '));
    } else if (m[3]) parts.push(m[3].replace(/[।॥]/g, '.'));
    else if (m[4]) parts.push(' ');
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

// ---------- requests ----------

async function synth(req: Extract<Req, { op: 'synth' }>) {
  const model = await tts();
  const english = req.language === 'en' && Object.prototype.hasOwnProperty.call(model.voices, req.voice);
  const clips: Float32Array[] = [];
  let sampleRate = 24_000;
  for (const text of req.chunks) {
    await checkpoint(req.id);
    let audio: any;
    if (english) {
      audio = await model.generate(text, { voice: req.voice, speed: req.speed });
    } else {
      // Non-English voice or Hindi text: phonemise ourselves and feed token ids (kokoro-js validates English voices only).
      const phonemes = req.language === 'hi' ? await hindiPhonemes(text) : (await (await phonemizer()).phonemize(text, 'en-us')).join(' ');
      const { input_ids } = model.tokenizer(phonemes, { truncation: true });
      try {
        audio = await model.generate_from_ids(input_ids, { voice: req.voice, speed: req.speed });
      } catch (err: any) {
        if (err?.code === 'ENOENT') throw new Error(`Unknown Kokoro voice "${req.voice}"`);
        throw err;
      }
    }
    sampleRate = audio.sampling_rate;
    clips.push(Float32Array.from(audio.audio as Float32Array)); // own copy, transferable
  }
  return { msg: { sampleRate, clips }, transfer: clips.map((c) => c.buffer as ArrayBuffer) };
}

async function transcribe(req: Extract<Req, { op: 'asr' }>) {
  const pipe = await asr();
  // transformers.js 3.8 can lose the first window's word timestamps when merging 30 s chunks (seen on a 57 s track:
  // the first 83 words all landed on 29.98 s). 20 s windows with a 3 s stride time every word; if the result still
  // looks collapsed (many words sharing one timestamp), retry once with smaller windows.
  const run = async (chunk_length_s: number, stride_length_s: number) => {
    await checkpoint(req.id);
    const res = await pipe(req.audio, { return_timestamps: 'word', chunk_length_s, stride_length_s, language: req.whisperLanguage ?? (req.language === 'hi' ? 'hindi' : 'english'), task: 'transcribe' });
    const chunks = ((res?.chunks ?? []) as { text: string; timestamp: [number, number | null] }[]).map((c) => ({
      text: String(c.text ?? ''),
      timestamp: [Number(c.timestamp?.[0]), c.timestamp?.[1] == null ? null : Number(c.timestamp[1])] as [number, number | null],
    }));
    return { chunks, text: String(res?.text ?? '') };
  };
  const collapsed = (chunks: { timestamp: [number, number | null] }[]) => {
    const counts = new Map<string, number>();
    for (const c of chunks) counts.set(c.timestamp[0].toFixed(2), (counts.get(c.timestamp[0].toFixed(2)) ?? 0) + 1);
    return chunks.length > 10 && Math.max(...counts.values()) > Math.max(4, chunks.length * 0.05);
  };
  let out = await run(20, 3);
  if (collapsed(out.chunks)) out = await run(15, 2);
  return { msg: out, transfer: [] as ArrayBuffer[] };
}

// Cancellation is cooperative: onnxruntime runs off this thread's event loop, so a 'cancel' message arrives while a
// model is running and the job stops at the next checkpoint (between sentences). The main thread never terminates a
// busy worker (that crashes the process while onnxruntime is active).
const cancelled = new Set<number>();
async function checkpoint(id: number) {
  await new Promise((r) => setImmediate(r)); // let a pending 'cancel' message in (awaits alone only run microtasks)
  if (cancelled.has(id)) throw new Error('cancelled');
}

parentPort?.on('message', async (req: Req | { op: 'cancel'; id: number }) => {
  if (req.op === 'cancel') {
    cancelled.add(req.id);
    return;
  }
  const started = Date.now();
  try {
    await checkpoint(req.id);
    const { msg, transfer } = req.op === 'synth' ? await synth(req) : await transcribe(req);
    parentPort!.postMessage({ id: req.id, ok: true, ms: Date.now() - started, ...msg }, transfer);
  } catch (err: any) {
    parentPort!.postMessage({ id: req.id, ok: false, error: String(err?.message ?? err) });
  } finally {
    cancelled.delete(req.id);
  }
});
