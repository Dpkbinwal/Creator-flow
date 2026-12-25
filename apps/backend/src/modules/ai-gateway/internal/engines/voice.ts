// Local voice engines (Phase 4): text → speech (Kokoro-82M) and speech → word timings (Whisper + onset snapping),
// ported from spike S6. `real` runs the models on CPU in a long-lived worker thread so the BullMQ worker's event loop
// stays free to renew job locks during a ~90 s synthesis; `sim` is instant and dependency-free (tests, demos).
import * as fs from 'fs';
import * as path from 'path';
import { Worker } from 'worker_threads';
import { alignScript, frameEnergy, scriptWords, type AsrChunk, type WordTiming } from './align-words';
import { decodeWav, encodeWav16, parseWav, resampleLinear } from './wav';
import { languageDef, VOICES, WORDS_PER_SECOND } from '@cf/shared';

export interface SynthInput { text: string; voice: string; speed: number; language: string }
export interface SynthOutput { wav: Buffer; durationMs: number; sampleRate: number }
export interface AlignInput { wav: Buffer; text: string; language: string }
export type { WordTiming } from './align-words'; // { w, s, e } seconds; w = the SCRIPT word (with its punctuation)
export interface AlignOutput { words: WordTiming[] }
export interface VoiceEngines {
  mode: 'real' | 'sim';
  synthesize(i: SynthInput, signal: AbortSignal): Promise<SynthOutput>;
  align(i: AlignInput, signal: AbortSignal): Promise<AlignOutput>;
  /** docs/38 §3.2: speech recognition without a script (only the real engine; simulation uses the caller's transcript). */
  recognize?(i: RecognizeInput, signal: AbortSignal): Promise<RecognizeOutput>;
}
export interface RecognizeInput { wav: Buffer; language: string }
export interface RecognizeOutput { words: WordTiming[]; text: string }

/** Caption words of a script, exactly as `align` returns them (count and spelling). */
export { scriptWords } from './align-words';
/** Duration of a WAV buffer in ms (throws if it is not a WAV). */
export const wavDurationMs = (wav: Buffer) => parseWav(wav).durationMs;

const SAMPLE_RATE = 24_000;
const WORDS_PER_S: Record<string, number> = WORDS_PER_SECOND;

/**
 * FR-SCR-02: the Kokoro voice to use. Kokoro voices pass through; a cloud voice ("Cloud voice (female/male)", spoken
 * by Gemini TTS when live) is spoken locally, in simulation or by Kokoro for English/Hindi, with a Kokoro voice of the
 * same gender: the Hindi voices for Hindi, the American ones otherwise.
 */
export function kokoroVoice(voice: string, language: string): string {
  const v = VOICES.find((x) => x.id === voice);
  if (v && v.language !== 'multi') return voice;
  const male = v?.gender === 'male';
  return language === 'hi' ? (male ? 'hm_omega' : 'hf_alpha') : male ? 'am_michael' : 'af_heart';
}
const VOICE_ID = /^[a-z]{2}_[a-z0-9]+$/; // e.g. af_heart, hm_omega; also guards the voice file path

function abortError(signal: AbortSignal): Error {
  const r = signal.reason;
  if (r instanceof Error) return r;
  const e = new Error(typeof r === 'string' ? r : 'Voice request aborted');
  e.name = 'AbortError';
  return e;
}
const checkAbort = (signal: AbortSignal) => {
  if (signal.aborted) throw abortError(signal);
};
const clampSpeed = (s: number) => (Number.isFinite(s) && s > 0 ? Math.min(2, Math.max(0.5, s)) : 1);

// ---------- sim ----------

class SimVoice implements VoiceEngines {
  readonly mode = 'sim' as const;

  async synthesize(i: SynthInput, signal: AbortSignal): Promise<SynthOutput> {
    checkAbort(signal);
    await new Promise((r) => setImmediate(r));
    checkAbort(signal);
    const n = scriptWords(i.text).length;
    const seconds = n ? n / (WORDS_PER_S[i.language] ?? 2.5) / clampSpeed(i.speed) : 0.5;
    const total = Math.round(seconds * SAMPLE_RATE);
    const samples = new Float32Array(total);
    // A soft tone per word (65% of its slot), silence between, 10 ms fades: plays, and is quiet.
    const slot = n ? total / n : total;
    const fade = Math.round(SAMPLE_RATE * 0.01);
    for (let w = 0; w < n; w++) {
      const start = Math.round(w * slot);
      const len = Math.round(slot * 0.65);
      const freq = 220 + 35 * (w % 5);
      for (let k = 0; k < len && start + k < total; k++) {
        const env = Math.min(1, k / fade, (len - k) / fade);
        samples[start + k] = 0.1 * env * Math.sin((2 * Math.PI * freq * k) / SAMPLE_RATE);
      }
    }
    return { wav: encodeWav16(samples, SAMPLE_RATE), durationMs: Math.round((total / SAMPLE_RATE) * 1000), sampleRate: SAMPLE_RATE };
  }

  async align(i: AlignInput, signal: AbortSignal): Promise<AlignOutput> {
    checkAbort(signal);
    await new Promise((r) => setImmediate(r));
    checkAbort(signal);
    const dur = parseWav(i.wav).durationMs / 1000;
    const words = scriptWords(i.text);
    const slot = words.length ? dur / words.length : 0;
    const r = (v: number) => Math.round(v * 1000) / 1000;
    return { words: words.map((w, k) => ({ w, s: r(k * slot), e: r(Math.min(dur, k * slot + slot * 0.8)) })) };
  }
}

// ---------- real: worker client ----------

interface Job {
  id: number;
  msg: Record<string, unknown>;
  transfer: ArrayBuffer[];
  signal: AbortSignal;
  onAbort: () => void;
  resolve: (v: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
  reject: (e: Error) => void;
  settled: boolean;
}

/**
 * One long-lived worker; requests run one at a time in FIFO order.
 * Abort: a queued job is dropped; a running job's promise rejects at once and the worker is told to stop at the
 * next sentence boundary (its result is discarded). We never terminate a busy worker: killing a thread while
 * onnxruntime is loading or running a model crashes the whole process (measured on this laptop, Node 24/Windows).
 */
class VoiceWorkerClient {
  private worker: Worker | null = null;
  private current: Job | null = null;
  private readonly queue: Job[] = [];
  private idleWaiters: (() => void)[] = [];
  private seq = 0;

  request<T>(msg: Record<string, unknown>, transfer: ArrayBuffer[], signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(abortError(signal));
    return new Promise<T>((resolve, reject) => {
      const job: Job = { id: ++this.seq, msg, transfer, signal, resolve, reject, settled: false, onAbort: () => this.abort(job) };
      signal.addEventListener('abort', job.onAbort, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  /** Stops the worker once it is idle (a running job is cancelled first). Models reload lazily on the next request. */
  async shutdown(maxWaitMs = 60_000) {
    for (const j of this.queue.splice(0)) this.settle(j, new Error('Voice engine shut down'));
    if (this.current) {
      this.settle(this.current, new Error('Voice engine shut down'));
      this.worker?.postMessage({ op: 'cancel', id: this.current.id });
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, maxWaitMs);
        t.unref();
        this.idleWaiters.push(() => { clearTimeout(t); resolve(); });
      });
    }
    const w = this.worker;
    this.worker = null;
    if (w && !this.current) await w.terminate(); // idle: safe to terminate
    else w?.unref();
  }

  /** Requests waiting or running on this worker (the pool sends new work to the least loaded one). */
  get load(): number {
    return this.queue.length + (this.current ? 1 : 0);
  }

  private abort(job: Job) {
    const q = this.queue.indexOf(job);
    if (q >= 0) {
      this.queue.splice(q, 1);
      this.settle(job, abortError(job.signal));
    } else if (this.current === job) {
      this.settle(job, abortError(job.signal));
      this.worker?.postMessage({ op: 'cancel', id: job.id }); // cooperative; the reply is discarded
    }
  }

  private settle(job: Job, err: Error | null, value?: unknown) {
    if (job.settled) return;
    job.settled = true;
    job.signal.removeEventListener('abort', job.onAbort);
    if (err) job.reject(err);
    else job.resolve(value);
  }

  private spawn(): Worker {
    const js = path.join(__dirname, 'voice.worker.js');
    const file = fs.existsSync(js) ? js : path.join(__dirname, 'voice.worker.ts'); // .ts: Node's type stripping (dev/tests)
    const cacheDir = path.resolve(process.env.HF_CACHE_DIR || defaultCacheDir());
    fs.mkdirSync(cacheDir, { recursive: true });
    const w = new Worker(file, { workerData: { cacheDir }, execArgv: [] });
    w.on('message', (m: { id: number; ok: boolean; error?: string }) => {
      if (w !== this.worker || !this.current || this.current.id !== m.id) return;
      const job = this.current;
      this.current = null;
      if (m.ok) this.settle(job, null, m);
      else this.settle(job, new Error(`Voice engine: ${m.error}`));
      this.pump();
    });
    const fail = (err: Error) => {
      if (w !== this.worker) return;
      this.worker = null;
      const job = this.current;
      this.current = null;
      if (job) this.settle(job, err);
      this.pump();
    };
    w.on('error', (err) => fail(new Error(`Voice engine crashed: ${err.message}`)));
    w.on('exit', (code) => fail(new Error(`Voice engine exited (code ${code})`)));
    return w;
  }

  private pump() {
    if (this.current) return;
    const job = this.queue.shift();
    if (!job) {
      this.worker?.unref(); // an idle worker must not keep the process alive
      for (const done of this.idleWaiters.splice(0)) done();
      return;
    }
    this.current = job;
    try {
      if (!this.worker) this.worker = this.spawn();
      this.worker.ref();
      this.worker.postMessage({ id: job.id, ...job.msg }, job.transfer);
    } catch (err) {
      this.current = null;
      this.settle(job, err instanceof Error ? err : new Error(String(err)));
      this.pump();
    }
  }
}

/** <repo>/.cache/hf: the directory holding pnpm-workspace.yaml, found from here (works from src, dist or a build dir). */
function defaultCacheDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return path.join(dir, '.cache', 'hf');
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.resolve(process.cwd(), '.cache', 'hf');
}

// ---------- real ----------

/** Sentence-sized pieces for Kokoro (≤ ~510 tokens each) and the pause that follows each one. */
export function ttsChunks(text: string): { text: string; pauseS: number }[] {
  const MAX = 220;
  const out: { text: string; pauseS: number }[] = [];
  const paragraphs = text.normalize('NFC').split(/\n\s*\n/);
  paragraphs.forEach((para, pi) => {
    const sentences = para.split(/(?<=[.!?।॥…])["'”’)\]]*\s+|\n+/).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
    sentences.forEach((sentence, si) => {
      const pieces: string[] = [];
      for (const clause of sentence.length > MAX ? sentence.split(/(?<=[,;:—])\s+/) : [sentence]) {
        if (clause.length <= MAX) { pieces.push(clause); continue; }
        let cur = '';
        for (const word of clause.split(/\s+/)) {
          if (cur && cur.length + word.length + 1 > MAX) { pieces.push(cur); cur = word; }
          else cur = cur ? `${cur} ${word}` : word;
        }
        if (cur) pieces.push(cur);
      }
      // Merge tiny clause pieces back so prosody stays natural.
      const merged: string[] = [];
      for (const p of pieces) {
        const last = merged[merged.length - 1];
        if (last && last.length + p.length + 1 <= MAX && (last.length < 60 || p.length < 30)) merged[merged.length - 1] = `${last} ${p}`;
        else merged.push(p);
      }
      merged.forEach((p, k) => {
        const endOfSentence = k === merged.length - 1;
        const endOfPara = endOfSentence && si === sentences.length - 1 && pi < paragraphs.length - 1;
        out.push({ text: p, pauseS: endOfPara ? 0.45 : endOfSentence ? 0.25 : 0.1 });
      });
    });
  });
  return out.filter((c) => /[\p{L}\p{N}]/u.test(c.text));
}

/**
 * docs/29 §7 V13: VOICE_WORKERS worker threads, each with its own copy of the models (~0.5 GB), so one process speaks
 * several voice-overs at once instead of one after another. A request goes to the least loaded thread.
 */
class VoiceWorkerPool {
  readonly clients: VoiceWorkerClient[];
  constructor(size: number) {
    this.clients = Array.from({ length: Math.max(1, size) }, () => new VoiceWorkerClient());
  }
  request<T>(msg: Record<string, unknown>, transfer: ArrayBuffer[], signal: AbortSignal): Promise<T> {
    const pick = this.clients.reduce((a, b) => (b.load < a.load ? b : a));
    return pick.request<T>(msg, transfer, signal);
  }
  /** Requests beyond what the threads are running now. */
  get waiting(): number {
    return Math.max(0, this.clients.reduce((n, c) => n + c.load, 0) - this.clients.length);
  }
  async shutdown() {
    await Promise.all(this.clients.map((c) => c.shutdown()));
  }
}

class RealVoice implements VoiceEngines {
  readonly mode = 'real' as const;
  readonly client: VoiceWorkerPool;
  constructor(workers: number) {
    this.client = new VoiceWorkerPool(workers);
  }

  async synthesize(i: SynthInput, signal: AbortSignal): Promise<SynthOutput> {
    checkAbort(signal);
    // A cloud voice (cloud_f / cloud_m) is spoken by the Kokoro voice of the same gender, so check the mapped id.
    const voice = kokoroVoice(i.voice, i.language);
    if (!VOICE_ID.test(voice)) throw new Error(`Invalid voice id "${i.voice}"`);
    const speed = clampSpeed(i.speed);
    const chunks = ttsChunks(i.text);
    if (!chunks.length) {
      const silence = new Float32Array(Math.round(SAMPLE_RATE * 0.3));
      return { wav: encodeWav16(silence, SAMPLE_RATE), durationMs: 300, sampleRate: SAMPLE_RATE };
    }
    const res = await this.client.request<{ sampleRate: number; clips: Float32Array[] }>(
      { op: 'synth', chunks: chunks.map((c) => c.text), voice, speed, language: i.language },
      [],
      signal,
    );
    checkAbort(signal);
    const sr = res.sampleRate;
    const pauses = chunks.map((c, k) => Math.round(((k === chunks.length - 1 ? 0.1 : c.pauseS) / speed) * sr));
    const total = res.clips.reduce((n, c, k) => n + c.length + pauses[k], 0);
    const samples = new Float32Array(total);
    let off = 0;
    res.clips.forEach((c, k) => {
      samples.set(c, off);
      off += c.length + pauses[k];
    });
    return { wav: encodeWav16(samples, sr), durationMs: Math.round((total / sr) * 1000), sampleRate: sr };
  }

  async align(i: AlignInput, signal: AbortSignal): Promise<AlignOutput> {
    checkAbort(signal);
    const { samples, sampleRate } = decodeWav(i.wav);
    const durationS = samples.length / sampleRate;
    if (!scriptWords(i.text).length) return { words: [] };
    const energy = frameEnergy(samples, sampleRate);
    const audio = resampleLinear(samples, sampleRate, 16_000);
    const res = await this.client.request<{ chunks: AsrChunk[] }>(
      { op: 'asr', audio, language: i.language, whisperLanguage: languageDef(i.language).whisper },
      [audio.buffer as ArrayBuffer],
      signal,
    );
    checkAbort(signal);
    return { words: alignScript(i.text, res.chunks, durationS, energy) };
  }

  async recognize(i: RecognizeInput, signal: AbortSignal): Promise<RecognizeOutput> {
    checkAbort(signal);
    const { samples, sampleRate } = decodeWav(i.wav);
    const audio = sampleRate === 16_000 ? samples : resampleLinear(samples, sampleRate, 16_000);
    const total = audio.length / 16_000;
    const words: WordTiming[] = [];
    for (let at = 0; at < total; at += RECOGNIZE_WINDOW_S) {
      checkAbort(signal);
      const lead = at > 0 ? 1 : 0; // one second of context before each window after the first
      const start = Math.floor((at - lead) * 16_000);
      const end = Math.min(audio.length, Math.ceil((at + RECOGNIZE_WINDOW_S) * 16_000));
      const piece = audio.slice(start, end); // own copy: transferred to the worker thread
      const res = await this.client.request<{ chunks: AsrChunk[] }>(
        { op: 'asr', audio: piece, language: i.language, whisperLanguage: languageDef(i.language).whisper },
        [piece.buffer as ArrayBuffer],
        signal,
      );
      words.push(...chunksToWords(res.chunks, at - lead, lead, lead + RECOGNIZE_WINDOW_S));
    }
    return { words, text: words.map((w) => w.w).join(' ') };
  }
}

/** Recognition windows: a long source is sent to Whisper 5 minutes at a time (with 1 s of overlap dropped on merge). */
const RECOGNIZE_WINDOW_S = 300;

/** Plain Whisper chunks → caption-style words (seconds, 3 decimals), offset into the source. */
export function chunksToWords(chunks: AsrChunk[], offsetS: number, fromS: number, toS: number): WordTiming[] {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const out: WordTiming[] = [];
  for (const c of chunks) {
    const w = c.text.trim();
    const s = Number(c.timestamp[0]);
    if (!w || !Number.isFinite(s)) continue;
    const e = c.timestamp[1] == null || !Number.isFinite(Number(c.timestamp[1])) ? s + 0.3 : Number(c.timestamp[1]);
    if (s < fromS || s >= toS) continue;
    out.push({ w, s: r(offsetS + s), e: r(offsetS + Math.max(s + 0.05, e)) });
  }
  return out;
}

// ---------- factory ----------

const engines: Partial<Record<'real' | 'sim', VoiceEngines>> = {};

/** Singleton per mode. The worker count (VOICE_WORKERS) sizes the real engine's thread pool when it is first made. */
export function voiceEngines(mode: 'real' | 'sim', workers = 1): VoiceEngines {
  return (engines[mode] ??= mode === 'real' ? new RealVoice(workers) : new SimVoice());
}

/** docs/29 §7 V13: voice-overs waiting for a local voice thread in this process (0 in sim mode or before first use). */
export function localVoiceBacklog(): { waiting: number; workers: number } {
  const real = engines.real as RealVoice | undefined;
  return real ? { waiting: real.client.waiting, workers: real.client.clients.length } : { waiting: 0, workers: 0 };
}

/** Terminates the real engine's worker if one is running (app shutdown, scripts). Safe to call any time. */
export async function shutdownVoiceEngines(): Promise<void> {
  const real = engines.real as RealVoice | undefined;
  if (real) await real.client.shutdown();
}
