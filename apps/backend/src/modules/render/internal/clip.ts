// docs/38 §3.2 Clip finder: a moment of a long video → a 9:16 short (cut, reframed, captioned, loudness-levelled).
//
// Reframe modes:
//  - centre: a fixed crop from the middle of the frame.
//  - track ("follow the speaker"): no face model here; the crop follows where the picture moves and has detail (a
//    person talking is both). Low-res grey frames at 2 fps → per-column motion + edge energy → the window of the
//    crop's width with the most energy, smoothed over ~3 s with a dead zone so it does not wobble → a piecewise
//    linear crop x(t) expression for FFmpeg.
//  - split: the left and right halves of the frame stacked (two people side by side, e.g. a podcast).
import { promises as fsp } from 'fs';
import * as path from 'path';
import { PermanentError } from '@cf/shared';
import { encodeWithFallback, ffmpeg, probeFile } from './ffmpeg';
import type { JobScope } from './util';

export type ReframeMode = 'track' | 'centre' | 'split';

export interface CutShortInput {
  startMs: number;
  endMs: number;
  width: number;
  height: number;
  fps: number;
  mode: ReframeMode;
  /** ASS subtitles timed from 0 (the start of the short), burned in; null = no captions. */
  captionsAss?: string | null;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The source's audio as 16 kHz mono 16-bit WAV (Whisper's native rate). Null when the file has no audio stream. */
export async function extractAudio(inFile: string, outFile: string, scope: JobScope): Promise<{ durationMs: number } | null> {
  const info = await probeFile(inFile, scope.signal);
  if (!info.audioCodec) return null;
  await ffmpeg(['-y', '-loglevel', 'error', '-i', inFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', outFile], { signal: scope.signal });
  return { durationMs: info.durationMs };
}

/**
 * Where the interesting part of the frame is, over time: [{ t (s from the clip start), x (0–1, centre of the crop) }].
 * `cropFrac` is the crop's width as a fraction of the (scaled) frame width.
 */
export async function saliencyTrack(inFile: string, startS: number, lenS: number, cropFrac: number, scope: JobScope): Promise<{ t: number; x: number }[]> {
  const W = 64;
  const info = await probeFile(inFile, scope.signal);
  if (!info.width || !info.height) return [{ t: 0, x: 0.5 }];
  const H = even((W * info.height) / info.width);
  const r = await ffmpeg(
    ['-ss', startS.toFixed(3), '-t', lenS.toFixed(3), '-loglevel', 'error', '-i', inFile, '-an', '-vf', `fps=2,scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', '-'],
    { signal: scope.signal, stdout: true },
  );
  const frameBytes = W * H;
  const frames = Math.floor(r.stdout.length / frameBytes);
  if (!frames) return [{ t: 0, x: 0.5 }];
  const win = Math.max(1, Math.min(W, Math.round(W * cropFrac)));
  const raw: number[] = [];
  let prev: Buffer | null = null;
  for (let f = 0; f < frames; f++) {
    const fr = r.stdout.subarray(f * frameBytes, (f + 1) * frameBytes);
    const col = new Float64Array(W);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        const edge = Math.abs(fr[i + 1]! - fr[i - 1]!) + Math.abs(fr[i + W]! - fr[i - W]!);
        const motion = prev ? Math.abs(fr[i]! - prev[i]!) * 2 : 0;
        col[x] += edge + motion;
      }
    }
    prev = fr;
    // The window of the crop's width with the most energy; a flat picture keeps the centre.
    let best = Math.floor((W - win) / 2);
    let bestSum = -1;
    let sum = 0;
    for (let x = 0; x < W; x++) {
      sum += col[x]!;
      if (x >= win) sum -= col[x - win]!;
      if (x >= win - 1 && sum > bestSum * 1.02) { bestSum = sum; best = x - win + 1; }
    }
    const total = col.reduce((a, b) => a + b, 0);
    raw.push(total < 1 ? 0.5 : (best + win / 2) / W);
  }
  // Smooth over ~3 s (6 frames at 2 fps), then hold still unless the subject moved by more than 8% of the frame.
  const smooth = raw.map((_, i) => {
    const a = raw.slice(Math.max(0, i - 3), Math.min(raw.length, i + 4));
    return a.reduce((x, y) => x + y, 0) / a.length;
  });
  const out: { t: number; x: number }[] = [];
  let held = smooth[0]!;
  smooth.forEach((x, i) => {
    if (i === 0 || Math.abs(x - held) > 0.08) { held = x; out.push({ t: r3(i / 2), x: r3(x) }); }
  });
  if (out.length === 1 && lenS > 1) out.push({ t: r3(lenS), x: out[0]!.x });
  return out.slice(0, 60); // FFmpeg's expression parser copes with a few dozen nested ifs
}

/** A piecewise linear crop-x expression (pixels) from the track, clamped to the frame. Commas are escaped for -filter_complex. */
export function cropXExpr(track: { t: number; x: number }[], scaledW: number, cropW: number): string {
  const max = Math.max(0, scaledW - cropW);
  const px = (x: number) => Math.round(Math.min(max, Math.max(0, x * scaledW - cropW / 2)));
  if (track.length <= 1) return String(px(track[0]?.x ?? 0.5));
  // Move to each new position over 0.6 s (a gentle pan), then hold.
  let expr = String(px(track[track.length - 1]!.x));
  for (let i = track.length - 1; i >= 1; i--) {
    const a = px(track[i - 1]!.x);
    const b = px(track[i]!.x);
    const t0 = track[i]!.t;
    const pan = `if(lt(t\\,${(t0 + 0.6).toFixed(2)})\\,${a}+(${b - a})*(t-${t0.toFixed(2)})/0.6\\,${expr})`;
    expr = `if(lt(t\\,${t0.toFixed(2)})\\,${a}\\,${pan})`;
  }
  return expr;
}

/** The FFmpeg video graph for a mode ([0:v] → [vr], before captions). */
export function reframeGraph(mode: ReframeMode, src: { width: number; height: number }, W: number, H: number, track: { t: number; x: number }[]): string {
  const cover = (w: number, h: number) => `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=bicubic,crop=${w}:${h}`;
  if (mode === 'split') {
    const h2 = even(H / 2);
    return [
      '[0:v]split=2[l][r]',
      `[l]crop=iw/2:ih:0:0,${cover(W, h2)}[top]`,
      `[r]crop=iw/2:ih:iw/2:0,${cover(W, H - h2)}[bot]`,
      '[top][bot]vstack=inputs=2,setsar=1[vr]',
    ].join(';');
  }
  const scaledW = even((src.width * H) / src.height);
  if (mode === 'centre' || scaledW <= W) return `[0:v]${cover(W, H)},setsar=1[vr]`;
  return `[0:v]scale=${scaledW}:${H}:flags=bicubic,crop=${W}:${H}:x='${cropXExpr(track, scaledW, W)}':y=0,setsar=1[vr]`;
}

/** Cuts [startMs, endMs) of `inFile` into a 9:16 short at `outFile` (H.264 + AAC, loudness-levelled, captions burned in). */
export async function cutShort(inFile: string, outFile: string, input: CutShortInput, workDir: string, scope: JobScope): Promise<{ durationMs: number }> {
  const info = await probeFile(inFile, scope.signal);
  if (!info.width || !info.height) throw PermanentError('The source video has no picture.');
  const startS = Math.max(0, input.startMs / 1000);
  const lenS = Math.max(0.5, (input.endMs - input.startMs) / 1000);
  const { width: W, height: H, fps } = input;
  const scaledW = even((info.width * H) / info.height);
  const track = input.mode === 'track' && scaledW > W ? await saliencyTrack(inFile, startS, lenS, W / scaledW, scope) : [{ t: 0, x: 0.5 }];
  const dir = await fsp.mkdtemp(path.join(workDir, 'clip-'));
  try {
    const hasCaptions = !!input.captionsAss?.trim();
    if (hasCaptions) await fsp.writeFile(path.join(dir, 'captions.ass'), input.captionsAss!, 'utf8');
    const graph = [
      reframeGraph(input.mode, { width: info.width, height: info.height }, W, H, track),
      `[vr]${hasCaptions ? 'subtitles=filename=captions.ass,' : ''}format=yuv420p[v]`,
    ];
    const fade = Math.min(0.15, lenS / 4);
    const audio = info.audioCodec
      ? ['-filter_complex', [...graph, `[0:a]aresample=48000,loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:d=${fade.toFixed(2)},afade=t=out:st=${Math.max(0, lenS - fade).toFixed(2)}:d=${fade.toFixed(2)}[a]`].join(';'), '-map', '[v]', '-map', '[a]', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000']
      : ['-filter_complex', graph.join(';'), '-map', '[v]'];
    await encodeWithFallback(
      (video) => ['-y', '-loglevel', 'error', '-ss', startS.toFixed(3), '-t', lenS.toFixed(3), '-i', path.resolve(inFile), ...audio,
        ...video, '-r', String(fps), '-g', String(fps * 2), '-t', lenS.toFixed(3), '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', path.resolve(outFile)],
      21,
      { signal: scope.signal, cwd: dir },
    );
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  const out = await probeFile(path.resolve(outFile), scope.signal);
  return { durationMs: out.durationMs };
}
