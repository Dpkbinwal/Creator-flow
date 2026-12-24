// Minimal WAV helpers for the voice engines: 16-bit PCM mono encode, header parse, decode to float, resample.

export interface WavInfo {
  format: number; // 1 = PCM, 3 = IEEE float
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataBytes: number;
  frames: number;
  durationMs: number;
}

/** 16-bit PCM mono WAV from float samples in [-1, 1]. */
export function encodeWav16(samples: Float32Array, sampleRate: number): Buffer {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    pcm[i] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
  }
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Parses a RIFF/WAVE header (walks the chunks, so LIST/fact chunks are fine). Throws on anything else. */
export function parseWav(buf: Buffer): WavInfo {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a WAV file');
  }
  let off = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      let format = buf.readUInt16LE(body);
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(body + 24); // WAVE_FORMAT_EXTENSIBLE
      fmt = { format, channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bitsPerSample: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV data chunk before fmt chunk');
      const dataBytes = Math.min(size, buf.length - body);
      const frameBytes = (fmt.bitsPerSample / 8) * fmt.channels;
      if (!frameBytes || !fmt.sampleRate) throw new Error('Invalid WAV format');
      const frames = Math.floor(dataBytes / frameBytes);
      return { ...fmt, dataOffset: body, dataBytes, frames, durationMs: Math.round((frames / fmt.sampleRate) * 1000) };
    }
    off = body + size + (size % 2); // chunks are word-aligned
  }
  throw new Error('WAV has no data chunk');
}

/** Decodes 16-bit PCM or 32-bit float WAV to mono float samples. */
export function decodeWav(buf: Buffer): { samples: Float32Array; sampleRate: number; info: WavInfo } {
  const info = parseWav(buf);
  const { channels, frames, dataOffset, bitsPerSample, format } = info;
  const out = new Float32Array(frames);
  if (format === 1 && bitsPerSample === 16) {
    for (let i = 0; i < frames; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) s += buf.readInt16LE(dataOffset + (i * channels + c) * 2);
      out[i] = s / channels / 32768;
    }
  } else if (format === 3 && bitsPerSample === 32) {
    for (let i = 0; i < frames; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) s += buf.readFloatLE(dataOffset + (i * channels + c) * 4);
      out[i] = s / channels;
    }
  } else {
    throw new Error(`Unsupported WAV encoding (format ${format}, ${bitsPerSample}-bit)`);
  }
  return { samples: out, sampleRate: info.sampleRate, info };
}

/** Linear-interpolation resampler (as in spike S6; good enough for Whisper's 16 kHz input). */
export function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input.slice();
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

/**
 * docs/37 phase B: WAVs spoken one after another (one per speaker turn) as one 16-bit mono track, with `gapMs` of
 * silence between them. Each part is resampled to the first part's rate. `startsMs[i]` is where part i begins.
 */
export function joinWavs(parts: Buffer[], gapMs: number): { wav: Buffer; durationMs: number; sampleRate: number; startsMs: number[] } {
  if (!parts.length) throw new Error('Nothing to join');
  const decoded = parts.map((p) => decodeWav(p));
  const rate = decoded[0]!.sampleRate;
  const pcm = decoded.map((d) => resampleLinear(d.samples, d.sampleRate, rate));
  const gap = Math.round((gapMs / 1000) * rate);
  const out = new Float32Array(pcm.reduce((a, p) => a + p.length, 0) + gap * (pcm.length - 1));
  const startsMs: number[] = [];
  let at = 0;
  pcm.forEach((p, i) => {
    if (i) at += gap;
    startsMs.push(Math.round((at / rate) * 1000));
    out.set(p, at);
    at += p.length;
  });
  return { wav: encodeWav16(out, rate), durationMs: Math.round((out.length / rate) * 1000), sampleRate: rate, startsMs };
}
