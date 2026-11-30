// docs/27 phase A: measuring a style reference (an uploaded video or image) without any AI — pace (scene cuts), motion
// energy, colour palette, brightness/contrast, loudness — and cutting it into timestamped 3×3 keyframe contact sheets
// that the team (and, in phase B, a vision model) can read at a glance.
import { promises as fsp } from 'fs';
import * as path from 'path';
import type { StyleMeasurements } from '@cf/shared';
import { PermanentError } from '@cf/shared';
import { FONTS_DIR } from '../../../platform/fonts';
import { ffmpeg, type ProbeInfo } from './ffmpeg';

export interface ReferenceSheet { jpeg: Buffer; fromS: number | null; toS: number | null }
export interface ReferenceResult { measurements: StyleMeasurements; sheets: ReferenceSheet[] }

const SAMPLE = 64; // analysis frames are SAMPLE×SAMPLE RGB (aspect does not matter for colour and change)
const SAMPLE_FPS = 4;
const SCENE_HARD = 0.4; // always a cut
const SCENE_SOFT = 0.08; // a cut when it is a lone spike (graphics changing on the same background)

export interface SceneScore { t: number; s: number }

/**
 * Hard cuts from per-frame scene scores. A big score is always a cut. A moderate one is a cut only when it is a lone
 * one-frame spike, at least 3× both neighbours and 4× the median of the surrounding second. Animation inside a shot
 * (an entrance, a zoom) gives several moderate scores in a row, so it does not count.
 */
export function detectCuts(scores: SceneScore[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < scores.length; i++) {
    const s = scores[i]!.s;
    if (s < SCENE_SOFT) continue;
    let cut = s >= SCENE_HARD;
    if (!cut) {
      const prev = scores[i - 1]!.s, next = scores[i + 1]?.s ?? 0;
      const around = scores.filter((x, j) => j !== i && Math.abs(x.t - scores[i]!.t) <= 0.5).map((x) => x.s).sort((a, b) => a - b);
      const median = around.length ? around[Math.floor(around.length / 2)]! : 0;
      cut = s >= 3 * Math.max(prev, next) && s >= 4 * median;
    }
    if (cut && (!out.length || scores[i]!.t - out[out.length - 1]! > 0.25)) out.push(r2(scores[i]!.t));
  }
  return out;
}
const THUMB_W = 240;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** "9:16" etc. when within 2 % of a common ratio, else the reduced w:h. */
export function aspectOf(w: number, h: number): string {
  if (!w || !h) return 'unknown';
  const known: [string, number][] = [['9:16', 9 / 16], ['1:1', 1], ['16:9', 16 / 9], ['4:5', 4 / 5], ['4:3', 4 / 3], ['3:4', 3 / 4], ['2:3', 2 / 3], ['3:2', 3 / 2]];
  const r = w / h;
  const hit = known.find(([, k]) => Math.abs(r - k) / k < 0.02);
  if (hit) return hit[0];
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
  const d = g(w, h);
  return `${w / d}:${h / d}`;
}

const hex = (c: number[]) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/** Dominant colours by k-means on sampled pixels (deterministic init along the luma range); most common first. */
export function paletteOf(rgb: Buffer, k = 5): string[] {
  const n = Math.floor(rgb.length / 3);
  if (!n) return [];
  const step = Math.max(1, Math.floor(n / 20_000));
  const pts: number[][] = [];
  for (let i = 0; i < n; i += step) pts.push([rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!]);
  const luma = (p: number[]) => 0.2126 * p[0]! + 0.7152 * p[1]! + 0.0722 * p[2]!;
  const sorted = [...pts].sort((a, b) => luma(a) - luma(b));
  let centers = Array.from({ length: k }, (_, j) => [...sorted[Math.min(sorted.length - 1, Math.floor(((j + 0.5) / k) * sorted.length))]!]);
  let counts = new Array(k).fill(0);
  for (let iter = 0; iter < 10; iter++) {
    const sums = centers.map(() => [0, 0, 0]);
    counts = new Array(k).fill(0);
    for (const p of pts) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const d = (p[0]! - centers[c]![0]!) ** 2 + (p[1]! - centers[c]![1]!) ** 2 + (p[2]! - centers[c]![2]!) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      counts[best]++;
      sums[best]![0]! += p[0]!; sums[best]![1]! += p[1]!; sums[best]![2]! += p[2]!;
    }
    centers = centers.map((c, j) => (counts[j] ? sums[j]!.map((s) => s / counts[j]) : c));
  }
  const ranked = centers.map((c, j) => ({ c, n: counts[j] as number })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  // Merge near-identical swatches (they read as one colour).
  const out: { c: number[]; n: number }[] = [];
  for (const x of ranked) {
    const twin = out.find((o) => Math.hypot(o.c[0]! - x.c[0]!, o.c[1]! - x.c[1]!, o.c[2]! - x.c[2]!) < 28);
    if (twin) twin.n += x.n;
    else out.push({ ...x });
  }
  return out.filter((x) => x.n / pts.length >= 0.02).map((x) => hex(x.c));
}

/** Mean luma, luma spread and mean frame-to-frame change of SAMPLE×SAMPLE RGB frames (all 0…1). */
export function frameSignals(raw: Buffer, frameBytes = SAMPLE * SAMPLE * 3) {
  const frames = Math.floor(raw.length / frameBytes);
  const px = frameBytes / 3;
  let sum = 0, sq = 0, count = 0, diff = 0, diffs = 0;
  let prev: Float32Array | null = null;
  for (let f = 0; f < frames; f++) {
    const cur = new Float32Array(px);
    for (let i = 0; i < px; i++) {
      const o = f * frameBytes + i * 3;
      const y = (0.2126 * raw[o]! + 0.7152 * raw[o + 1]! + 0.0722 * raw[o + 2]!) / 255;
      cur[i] = y; sum += y; sq += y * y; count++;
    }
    if (prev) {
      let d = 0;
      for (let i = 0; i < px; i++) d += Math.abs(cur[i]! - prev[i]!);
      diff += d / px; diffs++;
    }
    prev = cur;
  }
  const mean = count ? sum / count : 0;
  return { frames, brightness: mean, contrast: count ? Math.sqrt(Math.max(0, sq / count - mean * mean)) * 2 : 0, motion: diffs ? diff / diffs : null };
}

/** calm / medium / punchy from the cut rate and the motion energy. */
export function energyOf(cutsPerMinute: number | null, motion: number | null): StyleMeasurements['energy'] {
  if (cutsPerMinute === null && motion === null) return null;
  const c = cutsPerMinute ?? 0, m = motion ?? 0;
  if (c >= 30 || m >= 0.12) return 'punchy';
  if (c >= 12 || m >= 0.05) return 'medium';
  return 'calm';
}

/** Keyframe times: just after each cut, filled with one per second, at most `max`, evenly thinned. */
export function keyframeTimes(durationS: number, cuts: number[], max: number): number[] {
  // The opening frame and every new shot first; a per-second frame only where it is not next to one of those.
  const chosen = [0.1, ...cuts.filter((c) => c + 0.15 < durationS).map((c) => r2(c + 0.15))];
  for (let s = 1; s < durationS - 0.1; s++) if (chosen.every((c) => Math.abs(c - s) >= 0.4)) chosen.push(s);
  const all = [...new Set(chosen)].sort((a, b) => a - b);
  if (all.length <= max) return all;
  return Array.from({ length: max }, (_, i) => all[Math.round((i * (all.length - 1)) / (max - 1))]!);
}

const label = (s: number) => `${s.toFixed(1)} s`;
const fontArg = () => path.join(FONTS_DIR, 'Poppins-Bold.ttf').replace(/\\/g, '/').replace(/:/g, '\\:');

export async function measureReference(file: string, kind: 'video' | 'image', info: ProbeInfo, workDir: string, maxKeyframes: number, signal: AbortSignal): Promise<ReferenceResult> {
  if (!info.width || !info.height) throw PermanentError('The file has no picture to analyse.');
  const raw = (await ffmpeg(['-loglevel', 'error', '-i', file, '-vf', `${kind === 'video' ? `fps=${SAMPLE_FPS},` : ''}scale=${SAMPLE}:${SAMPLE},format=rgb24`, ...(kind === 'image' ? ['-frames:v', '1'] : []), '-f', 'rawvideo', '-'], { signal, stdout: true })).stdout;
  const sig = frameSignals(raw);
  if (!sig.frames) throw PermanentError('No frames could be read from the file.');
  const palette = paletteOf(raw);
  const base = sig.brightness < 0.5 ? 'dark' : 'light';
  const common = { width: info.width, height: info.height, aspect: aspectOf(info.width, info.height), palette, brightness: r3(sig.brightness), contrast: r3(Math.min(1, sig.contrast)), base } as const;

  if (kind === 'image') {
    const jpeg = (await ffmpeg(['-loglevel', 'error', '-i', file, '-frames:v', '1', '-vf', `scale='min(iw,720)':-2:flags=lanczos,format=yuvj420p`, '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'], { signal, stdout: true })).stdout;
    return {
      measurements: { ...common, durationS: null, fps: null, cuts: null, cutsPerMinute: null, shotSecondsMedian: null, firstCutS: null, motionEnergy: null, energy: null, hasAudio: null, loudnessLufs: null },
      sheets: [{ jpeg, fromS: null, toS: null }],
    };
  }

  const durationS = info.durationMs / 1000;
  // Hard cuts: scene-change score on a small copy of the picture.
  // Every frame's scene score, in RGB (in YUV a cut between two colours of similar brightness scores low).
  const scores: SceneScore[] = [];
  let at: number | null = null;
  await ffmpeg(['-i', file, '-an', '-vf', `scale=160:-2,format=rgb24,select='gte(scene,0)',metadata=print`, '-f', 'null', '-'], {
    signal,
    onStderrLine: (l) => {
      const t = l.match(/pts_time:(\d+(?:\.\d+)?)/);
      if (t) at = +t[1]!;
      const s = l.match(/scene_score=(\d+(?:\.\d+)?)/);
      if (s && at !== null) scores.push({ t: at, s: +s[1]! });
    },
  });
  const cutList = detectCuts(scores).filter((t) => t > 0.2 && t < durationS - 0.1);
  const bounds = [0, ...cutList, durationS];
  const shots = bounds.slice(1).map((b, i) => b - bounds[i]!).filter((x) => x > 0).sort((a, b) => a - b);
  const median = shots.length ? (shots.length % 2 ? shots[(shots.length - 1) / 2]! : (shots[shots.length / 2 - 1]! + shots[shots.length / 2]!) / 2) : durationS;
  const cpm = durationS > 0 ? (cutList.length / durationS) * 60 : 0;

  let loudness: number | null = null;
  if (info.audioCodec) {
    const r = await ffmpeg(['-i', file, '-vn', '-af', 'ebur128', '-f', 'null', '-'], { signal });
    const m = r.stderr.match(/Integrated loudness:\s*\n\s*I:\s*(-?\d+(?:\.\d+)?) LUFS/);
    loudness = m ? +m[1]! : null;
  }

  // Keyframes with a timestamp, tiled 3×3 into contact sheets.
  const times = keyframeTimes(durationS, cutList, maxKeyframes);
  const dir = await fsp.mkdtemp(path.join(workDir, 'ref-'));
  try {
    for (let i = 0; i < times.length; i++) {
      await ffmpeg([
        '-loglevel', 'error', '-ss', times[i]!.toFixed(3), '-i', file, '-frames:v', '1',
        '-vf', `scale=${THUMB_W}:-2:flags=lanczos,drawtext=fontfile='${fontArg()}':text='${label(times[i]!)}':x=8:y=h-th-8:fontsize=15:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4,format=yuvj420p`,
        '-q:v', '4', path.join(dir, `k${String(i).padStart(3, '0')}.jpg`),
      ], { signal });
    }
    const made = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
    const sheets: ReferenceSheet[] = [];
    for (let s = 0; s * 9 < made.length; s++) {
      const group = made.slice(s * 9, s * 9 + 9);
      const cols = Math.min(3, group.length);
      const rows = Math.ceil(group.length / 3);
      const jpeg = (await ffmpeg([
        '-loglevel', 'error', '-framerate', '1', '-start_number', String(s * 9), '-i', path.join(dir, 'k%03d.jpg'),
        '-vf', `tile=${cols}x${rows}:padding=6:margin=6:color=0x111111`, '-frames:v', '1', '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', '-',
      ], { signal, stdout: true })).stdout;
      sheets.push({ jpeg, fromS: times[s * 9]!, toS: times[Math.min(times.length - 1, s * 9 + group.length - 1)]! });
    }
    return {
      measurements: {
        ...common, keyframes: times.slice(0, made.length), durationS: r2(durationS), fps: info.fps || null, cuts: cutList.length, cutsPerMinute: r2(cpm), shotSecondsMedian: r2(median),
        firstCutS: cutList[0] ?? null, motionEnergy: sig.motion === null ? null : r3(sig.motion), energy: energyOf(cpm, sig.motion), hasAudio: !!info.audioCodec, loudnessLufs: loudness,
      },
      sheets,
    };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
