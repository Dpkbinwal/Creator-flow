// Audio helpers: WAV header parsing and a generated ambient music bed (until a music provider/library exists).
import { yieldLoop } from './util';

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  durationMs: number;
}

/** Parses a RIFF/WAVE header (PCM or float). Returns null if it is not a WAV. */
export function parseWavHeader(buf: Buffer): WavInfo | null {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  let fmt: { channels: number; sampleRate: number; byteRate: number; bits: number } | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    let size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      fmt = { channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), byteRate: buf.readUInt32LE(body + 8), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data' && fmt) {
      if (size === 0xffffffff || body + size > buf.length) size = buf.length - body; // streamed/truncated header
      if (!fmt.byteRate) return null;
      return { sampleRate: fmt.sampleRate, channels: fmt.channels, bitsPerSample: fmt.bits, durationMs: (size / fmt.byteRate) * 1000 };
    }
    off = body + size + (size % 2);
  }
  return null;
}

const SR = 24_000; // the bed has nothing above ~3 kHz; FFmpeg resamples it to 48 kHz in the mix

/**
 * A soft ambient pad: vi–IV–I–V in C (Am, F, C, G), 4 s per chord with cross-fades, additive tones slightly detuned
 * left/right, a sub-bass root and a slow swell. Deterministic. 16-bit stereo WAV at 24 kHz, peak ≈ -10 dBFS.
 * Computed in 1-second chunks that yield to the event loop.
 */
export async function ambientBed(durationS: number, signal?: AbortSignal): Promise<Buffer> {
  const n = Math.max(1, Math.round(durationS * SR));
  const out = Buffer.alloc(44 + n * 4);
  writeHeader(out, n, SR, 2);
  const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
  const chords = [
    [57, 60, 64, 69], // Am: A3 C4 E4 A4
    [53, 57, 60, 65], // F
    [48, 55, 60, 64], // C
    [55, 59, 62, 67], // G
  ];
  const CH = 4; // seconds per chord
  const XF = 1.2; // cross-fade seconds
  const TWO_PI = Math.PI * 2;
  const fadeIn = Math.min(1.5, durationS / 4);
  const fadeOut = Math.min(2.0, durationS / 4);
  for (let start = 0; start < n; start += SR) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
    const end = Math.min(n, start + SR);
    for (let i = start; i < end; i++) {
      const t = i / SR;
      const ci = Math.floor(t / CH);
      let l = 0, r = 0;
      // Current chord and the neighbours that are fading in/out.
      for (let c = ci - 1; c <= ci + 1; c++) {
        if (c < 0) continue;
        const local = t - c * CH; // seconds into chord c
        if (local < -XF || local > CH + XF) continue;
        const env = local < XF / 2 ? 0.5 - 0.5 * Math.cos((Math.PI * (local + XF / 2)) / XF) : local > CH - XF / 2 ? 0.5 + 0.5 * Math.cos((Math.PI * (local - CH + XF / 2)) / XF) : 1;
        if (env <= 0) continue;
        const notes = chords[c % chords.length];
        for (let k = 0; k < notes.length; k++) {
          const f = midi(notes[k]);
          const amp = env * (k === 0 ? 0.16 : 0.12);
          const ph = TWO_PI * f * t;
          const tone = Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.08 * Math.sin(3 * ph);
          l += amp * (tone * 0.6 + 0.4 * Math.sin(ph * 1.0015));
          r += amp * (tone * 0.6 + 0.4 * Math.sin(ph * 0.9985));
        }
        const bass = env * 0.22 * Math.sin(TWO_PI * midi(notes[0] - 12) * t);
        l += bass;
        r += bass;
      }
      const swell = 0.85 + 0.15 * Math.sin(TWO_PI * 0.07 * t);
      const fade = Math.min(1, t / fadeIn, (durationS - t) / fadeOut);
      const g = 0.32 * swell * Math.max(0, fade);
      out.writeInt16LE(clamp16(l * g), 44 + i * 4);
      out.writeInt16LE(clamp16(r * g), 46 + i * 4);
    }
    await yieldLoop();
  }
  return out;
}

const clamp16 = (x: number) => Math.max(-32768, Math.min(32767, Math.round(x * 32767)));

function writeHeader(b: Buffer, frames: number, sr: number, ch: number): void {
  const dataBytes = frames * ch * 2;
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + dataBytes, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(ch, 22);
  b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * ch * 2, 28);
  b.writeUInt16LE(ch * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(dataBytes, 40);
}
