// Final assembly (docs/07 §9): scene clips (normalised to W×H@fps, concatenated, padded/trimmed to the voice),
// burned-in ASS captions, voice + optional generated music bed ducked under the voice (sidechaincompress),
// loudness normalised to -14 LUFS / TP -1.5 → H.264 High yuv420p + AAC 48 kHz, +faststart.
// FR-REN-01: an optional logo intro before the scenes and outro after them (exact-length clips from logoCard); the
// voice starts after the intro, the scenes still span exactly the voice, the music bed runs under everything.
import { promises as fsp } from 'fs';
import * as path from 'path';
import { PermanentError } from '@cf/shared';
import { musicBed, parseWavHeader, type BedStyle } from './audio';
import { encodeWithFallback, ffmpeg, probeFile } from './ffmpeg';
import { JobScope, makeTempDir } from './util';

export interface AssembleInput {
  clips: Buffer[];
  voiceWav: Buffer;
  captionsAss?: string | null;
  /** FR-REN-02: a library bed ('ambient' = 'calm', kept for old callers); null = voice only. */
  music?: BedStyle | 'ambient' | null;
  /** FR-WS-02: font files the captions use (written to fontsdir; nothing is fetched). */
  fonts?: { name: string; data: Buffer }[];
  /** Logo intro / outro clips (no audio) and their exact lengths. */
  intro?: { clip: Buffer; ms: number } | null;
  /** FR-REN-02 trim: per clip, the part to keep (seconds, clip time); null = all of it. */
  clipTrims?: ({ startS: number; endS: number } | null)[];
  outro?: { clip: Buffer; ms: number } | null;
  width: number;
  height: number;
  fps: number;
}

const TARGET_I = -14;
const LIMIT_DB = -2.0; // sample-peak ceiling; true peak lands ≈ -1.5 dBTP
const LOUDNESS_TOLERANCE = 0.3;

/** ebur128 summary of an audio-only graph: integrated loudness and true peak. */
export async function measureLoudness(inputs: string[], graph: string, scope: JobScope, cwd: string): Promise<{ i: number | null; tp: number | null }> {
  let i: number | null = null, tp: number | null = null, section = '';
  await ffmpeg([...inputs.flatMap((f) => ['-i', f]), '-filter_complex', `${graph},ebur128=peak=true:framelog=verbose[m]`, '-map', '[m]', '-f', 'null', '-'], {
    signal: scope.signal,
    cwd,
    onStderrLine: (l) => parseEbur128Line(l),
  });
  function parseEbur128Line(l: string) {
    if (/Integrated loudness:/.test(l)) section = 'I';
    else if (/True peak:/.test(l)) section = 'TP';
    const mi = l.match(/^\s+I:\s+(-?[\d.]+|-inf)\s+LUFS/);
    if (mi && section === 'I') i = mi[1] === '-inf' ? null : +mi[1];
    const mp = l.match(/^\s+Peak:\s+(-?[\d.]+|-inf)\s+dBFS/);
    if (mp && section === 'TP') tp = mp[1] === '-inf' ? null : +mp[1];
  }
  return { i, tp };
}

/**
 * docs/29 §7 V12: the same assembly from files on disk (clips, voice, intro/outro) to `outFile`, so the caller can
 * stream media from storage to disk and back without holding whole videos in memory.
 */
export interface AssembleFiles extends Omit<AssembleInput, 'clips' | 'voiceWav' | 'intro' | 'outro'> {
  clips: string[];
  voice: string;
  intro?: { file: string; ms: number } | null;
  outro?: { file: string; ms: number } | null;
  /** docs/35 G25: called with 0..1 as the final encode advances. */
  onProgress?: (fraction: number) => void;
}

/** Buffer in, Buffer out (small inputs, tests). Writes the inputs to a temp dir and runs {@link assembleFiles}. */
export async function assemble(input: AssembleInput, workRoot: string, scope: JobScope): Promise<{ mp4: Buffer; durationMs: number }> {
  if (!input.clips.length) throw PermanentError('assemble needs at least one clip');
  const tmp = await makeTempDir(workRoot);
  try {
    const f = (name: string) => path.join(tmp.dir, name);
    const clips = input.clips.map((_, i) => f(`in-clip-${String(i).padStart(3, '0')}.mp4`));
    await Promise.all(input.clips.map((c, i) => fsp.writeFile(clips[i], c)));
    await fsp.writeFile(f('in-voice.wav'), input.voiceWav);
    if (input.intro) await fsp.writeFile(f('in-intro.mp4'), input.intro.clip);
    if (input.outro) await fsp.writeFile(f('in-outro.mp4'), input.outro.clip);
    const { durationMs } = await assembleFiles(
      {
        ...input,
        clips,
        voice: f('in-voice.wav'),
        intro: input.intro ? { file: f('in-intro.mp4'), ms: input.intro.ms } : null,
        outro: input.outro ? { file: f('in-outro.mp4'), ms: input.outro.ms } : null,
      },
      f('final.mp4'),
      workRoot,
      scope,
    );
    return { mp4: await fsp.readFile(f('final.mp4')), durationMs };
  } finally {
    await tmp.cleanup();
  }
}

export async function assembleFiles(input: AssembleFiles, outFile: string, workRoot: string, scope: JobScope): Promise<{ durationMs: number }> {
  const { width: W, height: H, fps } = input;
  if (!input.clips.length) throw PermanentError('assemble needs at least one clip');
  const tmp = await makeTempDir(workRoot);
  try {
    const clipFiles = input.clips.map((c) => path.resolve(c));
    const voiceFile = path.resolve(input.voice);
    // The voice is a WAV of a few MB at most; its header gives the exact length (ffprobe is the fallback).
    const wav = parseWavHeader(await fsp.readFile(voiceFile));
    const voiceMs = wav?.durationMs ?? (await probeFile(voiceFile, scope.signal)).durationMs;
    if (!(voiceMs > 0)) throw PermanentError('The voice track is empty or unreadable');
    const introMs = input.intro ? input.intro.ms : 0;
    const outroMs = input.outro ? input.outro.ms : 0;
    const VS = (voiceMs / 1000).toFixed(3); // the scenes span the voice
    const D = ((introMs + voiceMs + outroMs) / 1000).toFixed(3); // the whole video
    const hasCaptions = !!input.captionsAss?.trim();
    if (hasCaptions) await fsp.writeFile(path.join(tmp.dir, 'captions.ass'), input.captionsAss!, 'utf8');
    const hasFonts = hasCaptions && !!input.fonts?.length;
    if (hasFonts) {
      await fsp.mkdir(path.join(tmp.dir, 'fonts'), { recursive: true });
      for (const f of input.fonts!) await fsp.writeFile(path.join(tmp.dir, 'fonts', f.name.replace(/[^w.-]/g, '_')), f.data);
    }
    const hasMusic = !!input.music;
    if (hasMusic) await fsp.writeFile(path.join(tmp.dir, 'music.wav'), await musicBed(input.music === 'ambient' ? 'calm' : input.music!, Number(D) + 0.1, scope.signal));

    // ----- audio graph (voice is input V, music input M) -----
    const audioGraph = (V: number, M: number) => {
      const fmt = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
      const delay = introMs > 0 ? `,adelay=${Math.round(introMs)}:all=1` : '';
      const voice = `[${V}:a:0]${fmt}${delay},apad=whole_dur=${D},atrim=0:${D},asetpts=PTS-STARTPTS`;
      if (!hasMusic) return `${voice}[mix]`;
      return [
        `${voice},asplit=2[vm][vsc]`,
        `[${M}:a:0]${fmt},lowpass=f=3200,aecho=0.8:0.6:70|140:0.22|0.12,volume=0.45,apad=whole_dur=${D},atrim=0:${D},asetpts=PTS-STARTPTS[mus]`,
        `[mus][vsc]sidechaincompress=threshold=0.015:ratio=8:attack=20:release=450[duck]`,
        `[vm][duck]amix=inputs=2:duration=first:normalize=0[mix]`,
      ].join(';');
    };
    const audioInputs = [voiceFile, ...(hasMusic ? ['music.wav'] : [])];
    // Loudness: measured gain + limiter, re-measured until within tolerance (single-pass loudnorm undershoots on
    // peaky speech because its true-peak limiter holds the level down).
    let gain = 0;
    const chain = (g: number) => `[mix]volume=${g.toFixed(2)}dB,alimiter=limit=${Math.pow(10, LIMIT_DB / 20).toFixed(4)}:attack=5:release=60:level=false:latency=true`;
    const m0 = await measureLoudness(audioInputs, `${audioGraph(0, 1)};${chain(0)}`, scope, tmp.dir);
    if (m0.i !== null) {
      gain = TARGET_I - m0.i;
      for (let k = 0; k < 3; k++) {
        const m = await measureLoudness(audioInputs, `${audioGraph(0, 1)};${chain(gain)}`, scope, tmp.dir);
        if (m.i === null || Math.abs(m.i - TARGET_I) <= LOUDNESS_TOLERANCE) break;
        gain += TARGET_I - m.i;
      }
    }
    gain = Math.max(-40, Math.min(40, gain));

    // ----- video graph (clips are inputs 0..n-1) -----
    const n = clipFiles.length;
    const V = n, M = n + 1;
    const trimOf = (i: number) => { const t = input.clipTrims?.[i]; return t ? `trim=start=${t.startS.toFixed(3)}:end=${t.endS.toFixed(3)},setpts=PTS-STARTPTS,` : ''; };
    const vparts = clipFiles.map(
      (_, i) => `[${i}:v:0]${trimOf(i)}fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`,
    );
    const concat = `${clipFiles.map((_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0[vc]`;
    const norm = `fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H},setsar=1,format=yuv420p,setpts=PTS-STARTPTS`;
    let next = M + (hasMusic ? 1 : 0);
    const I = input.intro ? next++ : -1;
    const O = input.outro ? next++ : -1;
    const fitted = `[vc]tpad=stop_mode=clone:stop_duration=${VS},trim=duration=${VS},setpts=PTS-STARTPTS[vs]`;
    const bookends = [
      ...(I >= 0 ? [`[${I}:v:0]${norm}[vi]`] : []),
      ...(O >= 0 ? [`[${O}:v:0]${norm}[vo]`] : []),
      `${I >= 0 ? '[vi]' : ''}[vs]${O >= 0 ? '[vo]' : ''}concat=n=${1 + (I >= 0 ? 1 : 0) + (O >= 0 ? 1 : 0)}:v=1:a=0[vall]`,
    ];
    const vout = `[vall]trim=duration=${D},setpts=PTS-STARTPTS${hasCaptions ? `,subtitles=filename=captions.ass${hasFonts ? ':fontsdir=fonts' : ''}` : ''},format=yuv420p[vout]`;
    const graph = [...vparts, concat, fitted, ...bookends, vout, audioGraph(V, M), `${chain(gain)},aresample=48000[aout]`].join(';');

    const inputs = [
      ...clipFiles.flatMap((f) => ['-i', f]),
      '-i', voiceFile,
      ...(hasMusic ? ['-i', 'music.wav'] : []),
      ...(input.intro ? ['-i', path.resolve(input.intro.file)] : []),
      ...(input.outro ? ['-i', path.resolve(input.outro.file)] : []),
    ];
    const out = path.resolve(outFile);
    await encodeWithFallback(
      (video) => [
        '-y', '-loglevel', 'error', ...inputs,
        '-filter_complex', graph,
        '-map', '[vout]', '-map', '[aout]',
        ...video, '-r', String(fps), '-g', String(fps * 2),
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
        '-t', D, '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', out,
      ],
      20,
      { signal: scope.signal, cwd: tmp.dir, progress: input.onProgress ? { totalMs: introMs + voiceMs + outroMs, onProgress: input.onProgress } : undefined },
    );
    const p = await probeFile(out, scope.signal);
    return { durationMs: p.durationMs };
  } finally {
    await tmp.cleanup();
  }
}
