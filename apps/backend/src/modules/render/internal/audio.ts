// Audio helpers: WAV header parsing and the generated music library (FR-REN-02): calm, upbeat, cinematic, lo-fi.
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

/** FR-REN-02 music library: generated beds, one per style (no licensing, deterministic, offline). */
export type BedStyle = 'calm' | 'upbeat' | 'cinematic' | 'lofi' | 'suspense';

interface Style {
  chords: number[][]; // MIDI notes per chord
  chordS: number; // seconds per chord
  xf: number; // chord cross-fade seconds
  pad: number; // pad level
  bass: number;
  swellHz: number;
  beatS: number | null; // drum grid (null: no drums)
  kick: number; hat: number; // drum levels
  arp: number; // plucked arpeggio level (one note per half beat)
  wobble: number; // lo-fi pitch wow depth
}

const STYLES: Record<BedStyle, Style> = {
  // vi–IV–I–V in C, slow cross-faded pad: the original ambient bed.
  calm: { chords: [[57, 60, 64, 69], [53, 57, 60, 65], [48, 55, 60, 64], [55, 59, 62, 67]], chordS: 4, xf: 1.2, pad: 1, bass: 0.22, swellHz: 0.07, beatS: null, kick: 0, hat: 0, arp: 0, wobble: 0 },
  // I–V–vi–IV in C at 120 bpm: lighter pad, plucked eighth notes, a soft four-on-the-floor kick.
  upbeat: { chords: [[48, 55, 60, 64], [55, 59, 62, 67], [57, 60, 64, 69], [53, 57, 60, 65]], chordS: 2, xf: 0.25, pad: 0.55, bass: 0.18, swellHz: 0, beatS: 0.5, kick: 0.5, hat: 0.06, arp: 0.16, wobble: 0 },
  // i–VI–III–VII in D minor, long swells, low drone, no drums.
  cinematic: { chords: [[38, 50, 53, 57], [34, 46, 50, 53], [41, 48, 53, 57], [36, 48, 52, 55]], chordS: 6, xf: 2.5, pad: 1.1, bass: 0.3, swellHz: 0.04, beatS: null, kick: 0, hat: 0, arp: 0, wobble: 0 },
  // ii7–V7–Imaj7–vi7 in C at 80 bpm: warm sevenths, kick on 1 and 3, soft hats, tape wow.
  lofi: { chords: [[50, 53, 57, 60], [43, 53, 55, 59], [48, 52, 55, 59], [45, 52, 55, 60]], chordS: 3, xf: 0.6, pad: 0.8, bass: 0.2, swellHz: 0, beatS: 0.75, kick: 0.45, hat: 0.05, arp: 0, wobble: 0.004 },
  // docs/37 phase D: i–bII–i–v in D phrygian, low and close, a slow heartbeat kick (every 1.6 s), a faint unsteady pitch.
  suspense: { chords: [[38, 50, 53, 57], [39, 51, 54, 58], [38, 50, 53, 57], [45, 52, 57, 60]], chordS: 5, xf: 2, pad: 0.85, bass: 0.32, swellHz: 0.05, beatS: 0.8, kick: 0.42, hat: 0, arp: 0, wobble: 0.002 },
};

/**
 * A generated music bed in one of the library styles: additive pad tones slightly detuned left/right, a sub-bass
 * root, optional plucked arpeggio and drums (kick with a pitch drop, noise hats from a fixed seed). Deterministic.
 * 16-bit stereo WAV at 24 kHz, peak about -10 dBFS (assembly normalises loudness and ducks it under the voice).
 * Computed in 1-second chunks that yield to the event loop.
 */
export async function musicBed(style: BedStyle, durationS: number, signal?: AbortSignal): Promise<Buffer> {
  const st = STYLES[style] ?? STYLES.calm;
  const n = Math.max(1, Math.round(durationS * SR));
  const out = Buffer.alloc(44 + n * 4);
  writeHeader(out, n, SR, 2);
  const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
  const { chords, chordS: CH, xf: XF } = st;
  const TWO_PI = Math.PI * 2;
  const fadeIn = Math.min(1.5, durationS / 4);
  const fadeOut = Math.min(2.0, durationS / 4);
  const noise = (k: number) => { let x = (k * 2654435761) >>> 0; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) / 4294967295) * 2 - 1; };
  for (let start = 0; start < n; start += SR) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
    const end = Math.min(n, start + SR);
    for (let i = start; i < end; i++) {
      const t = i / SR;
      const ci = Math.floor(t / CH);
      const wow = 1 + st.wobble * Math.sin(TWO_PI * 0.5 * t);
      let l = 0, r = 0;
      // Pad: the current chord and the neighbours that are fading in/out.
      for (let c = ci - 1; c <= ci + 1; c++) {
        if (c < 0) continue;
        const local = t - c * CH;
        if (local < -XF || local > CH + XF) continue;
        const env = local < XF / 2 ? 0.5 - 0.5 * Math.cos((Math.PI * (local + XF / 2)) / XF) : local > CH - XF / 2 ? 0.5 + 0.5 * Math.cos((Math.PI * (local - CH + XF / 2)) / XF) : 1;
        if (env <= 0) continue;
        const notes = chords[c % chords.length]!;
        for (let k = 0; k < notes.length; k++) {
          const fq = midi(notes[k]!) * wow;
          const amp = st.pad * env * (k === 0 ? 0.16 : 0.12);
          const ph = TWO_PI * fq * t;
          const tone = Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.08 * Math.sin(3 * ph);
          l += amp * (tone * 0.6 + 0.4 * Math.sin(ph * 1.0015));
          r += amp * (tone * 0.6 + 0.4 * Math.sin(ph * 0.9985));
        }
        const bass = env * st.bass * Math.sin(TWO_PI * midi(notes[0]! - 12) * wow * t);
        l += bass;
        r += bass;
      }
      if (st.beatS) {
        const beat = Math.floor(t / st.beatS);
        const tb = t - beat * st.beatS;
        // Kick: every beat (upbeat), or beats 1 and 3 of each bar (lo-fi, beatS 0.75 s).
        const kickOn = st.beatS >= 0.7 ? beat % 2 === 0 : true;
        if (kickOn && tb < 0.25) {
          const fq = 50 + 60 * Math.exp(-tb * 30);
          const k = st.kick * Math.exp(-tb * 14) * Math.sin(TWO_PI * fq * tb);
          l += k; r += k;
        }
        // Hat: on the off-beat, a short burst of seeded noise.
        const th = t - (beat + 0.5) * st.beatS;
        if (st.hat && th >= 0 && th < 0.05) {
          const h = st.hat * Math.exp(-th * 90) * noise(i);
          l += h * 0.8; r += h;
        }
        // Arpeggio: one chord note (an octave up) per half beat, plucked.
        if (st.arp) {
          const half = st.beatS / 2;
          const step = Math.floor(t / half);
          const ta = t - step * half;
          const notes = chords[ci % chords.length]!;
          const fq = midi(notes[step % notes.length]! + 12);
          const a = st.arp * Math.exp(-ta * 9) * Math.sin(TWO_PI * fq * t);
          l += a * (step % 2 ? 0.7 : 1); r += a * (step % 2 ? 1 : 0.7);
        }
      }
      const swell = st.swellHz ? 0.85 + 0.15 * Math.sin(TWO_PI * st.swellHz * t) : 1;
      const fade = Math.min(1, t / fadeIn, (durationS - t) / fadeOut);
      const g = 0.32 * swell * Math.max(0, fade);
      out.writeInt16LE(clamp16(l * g), 44 + i * 4);
      out.writeInt16LE(clamp16(r * g), 46 + i * 4);
    }
    await yieldLoop();
  }
  return out;
}

/** The original soft ambient pad (kept for callers that ask for "ambient"). */
export const ambientBed = (durationS: number, signal?: AbortSignal) => musicBed('calm', durationS, signal);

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
