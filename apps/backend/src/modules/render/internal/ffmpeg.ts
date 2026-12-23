// FFmpeg as a child process: args arrays (no shell), streamed stdin/stdout, killed on abort, stderr kept as a bounded
// tail (plus an optional line callback for parsers). Probing parses `ffmpeg -i` output (no ffprobe binary needed).
import { spawn, type ChildProcess } from 'child_process';
import type { Writable } from 'stream';
import ffmpegStatic from 'ffmpeg-static';
import { PermanentError, TransientError } from '@cf/shared';
import { config } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { abortError } from './util';

export const FFMPEG_PATH: string = process.env.FFMPEG_PATH || (ffmpegStatic as string);

export interface FfmpegOptions {
  signal: AbortSignal;
  cwd?: string;
  /** Collect stdout into a Buffer (otherwise ignored). */
  stdout?: boolean;
  /** Each complete stderr line (for filters that report via the log: ebur128, blackdetect, …). */
  onStderrLine?: (line: string) => void;
  /** Exit codes that count as success (probe uses [0, 1]: `ffmpeg -i x` exits 1 by design). */
  okCodes?: number[];
}

export interface FfmpegResult {
  stdout: Buffer;
  stderr: string; // the last ~16 KB
  code: number;
}

export interface FfmpegProc {
  child: ChildProcess;
  stdin: Writable;
  done: Promise<FfmpegResult>;
}

const TAIL = 16_384;

/**
 * docs/29 B8: every input may only be read from local files, pipes or the process's own stdin (fd). Uploaded media is untrusted: an HLS playlist or
 * a crafted container could otherwise make FFmpeg fetch URLs (SSRF) or pull in other protocols. Applied to each `-i`.
 */
export const INPUT_PROTOCOLS = 'file,pipe,fd'; // fd: newer FFmpeg reads `-i -` (stdin) through it
export function hardenInputs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-i' && out[out.length - 2] !== '-protocol_whitelist') out.push('-protocol_whitelist', INPUT_PROTOCOLS);
    out.push(args[i]!);
  }
  return out;
}

/** Spawns ffmpeg. `done` settles after the process has exited (also after a kill), so temp files can be removed. */
export function spawnFfmpeg(args: string[], opts: FfmpegOptions): FfmpegProc {
  if (opts.signal.aborted) {
    const err = abortError(opts.signal);
    const child = null as unknown as ChildProcess;
    const p = Promise.reject(err);
    p.catch(() => {});
    return { child, stdin: null as unknown as Writable, done: p };
  }
  const child = spawn(FFMPEG_PATH, ['-hide_banner', ...hardenInputs(args)], {
    cwd: opts.cwd,
    windowsHide: true,
    stdio: ['pipe', opts.stdout ? 'pipe' : 'ignore', 'pipe'],
  });
  const out: Buffer[] = [];
  let tail = '';
  let partial = '';
  child.stdout?.on('data', (d: Buffer) => out.push(d));
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', (d: string) => {
    tail = (tail + d).slice(-TAIL);
    if (opts.onStderrLine) {
      const lines = (partial + d).split(/\r?\n|\r/);
      partial = lines.pop() ?? '';
      for (const l of lines) if (l) opts.onStderrLine(l);
    }
  });
  child.stdin!.on('error', () => {}); // EPIPE when ffmpeg exits early; the exit code tells the story

  let aborted: Error | null = null;
  const onAbort = () => {
    aborted = abortError(opts.signal);
    child.kill('SIGKILL');
  };
  opts.signal.addEventListener('abort', onAbort, { once: true });

  const done = new Promise<FfmpegResult>((resolve, reject) => {
    child.on('error', (e) => {
      opts.signal.removeEventListener('abort', onAbort);
      reject(TransientError(`ffmpeg failed to start: ${e.message}`));
    });
    child.on('close', (code) => {
      opts.signal.removeEventListener('abort', onAbort);
      if (partial && opts.onStderrLine) opts.onStderrLine(partial);
      if (aborted) return reject(aborted);
      const c = code ?? -1;
      if ((opts.okCodes ?? [0]).includes(c)) return resolve({ stdout: Buffer.concat(out), stderr: tail, code: c });
      reject(classify(c, tail));
    });
  });
  done.catch(() => {});
  return { child, stdin: child.stdin!, done };
}

/** Runs ffmpeg to completion, optionally writing `input` to stdin. */
export async function ffmpeg(args: string[], opts: FfmpegOptions & { input?: Buffer }): Promise<FfmpegResult> {
  const p = spawnFfmpeg(opts.input ? args : ['-nostdin', ...args], opts);
  if (opts.input && p.stdin) p.stdin.end(opts.input);
  return p.done;
}

function classify(code: number, stderr: string): Error {
  const lines = stderr.trim().split(/\r?\n/).filter((l) => !/^\s*(frame=|size=)/.test(l));
  const msg = `ffmpeg exited with code ${code}: ${lines.slice(-6).join(' | ').slice(0, 900)}`;
  if (/Invalid data found|moov atom not found|could not find codec parameters|Invalid PNG|does not contain any stream|Error opening input/i.test(stderr))
    return PermanentError(msg);
  return TransientError(msg);
}

/** Writes `buf` to a child's stdin, waiting for 'drain' (backpressure). Rejects if the stream closes first. */
export function writeStdin(stdin: Writable, buf: Buffer): Promise<void> {
  if (stdin.destroyed || stdin.writableEnded) return Promise.reject(TransientError('ffmpeg stdin closed'));
  if (stdin.write(buf)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      stdin.off('drain', onDrain);
      stdin.off('close', onClose);
      stdin.off('error', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(TransientError('ffmpeg stdin closed'));
    };
    stdin.on('drain', onDrain);
    stdin.on('close', onClose);
    stdin.on('error', onClose);
  });
}

// ---------------- probe ----------------

export interface ProbeInfo {
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  audioSampleRate: number | null;
}

/** Parses the stream banner `ffmpeg -i <file>` prints. */
export function parseBanner(s: string): ProbeInfo {
  const dur = s.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  const vLine = s.split(/\r?\n/).find((l) => /Stream #\d+:\d+.*: Video: /.test(l) && !/attached pic/.test(l));
  const aLine = s.split(/\r?\n/).find((l) => /Stream #\d+:\d+.*: Audio: /.test(l));
  let width = 0, height = 0, fps = 0, videoCodec: string | null = null;
  if (vLine) {
    videoCodec = vLine.match(/Video: ([\w-]+)/)?.[1] ?? null;
    const size = vLine.match(/, (\d{1,5})x(\d{1,5})[,\s]/);
    if (size) [width, height] = [+size[1], +size[2]];
    const f = vLine.match(/, (\d+(?:\.\d+)?)(k?) fps/) ?? vLine.match(/, (\d+(?:\.\d+)?)(k?) tbr/);
    if (f && videoCodec !== 'png' && videoCodec !== 'mjpeg') fps = +f[1] * (f[2] ? 1000 : 1);
  }
  let audioCodec: string | null = null, audioSampleRate: number | null = null;
  if (aLine) {
    audioCodec = aLine.match(/Audio: ([\w-]+)/)?.[1] ?? null;
    const hz = aLine.match(/, (\d+) Hz/);
    audioSampleRate = hz ? +hz[1] : null;
  }
  return {
    durationMs: dur ? Math.round((+dur[1] * 3600 + +dur[2] * 60 + +dur[3]) * 1000) : 0,
    width,
    height,
    fps: Math.round(fps * 1000) / 1000,
    videoCodec,
    audioCodec,
    audioSampleRate,
  };
}

export async function probeFile(file: string, signal: AbortSignal): Promise<ProbeInfo> {
  const r = await ffmpeg(['-i', file], { signal, okCodes: [0, 1] });
  if (/Invalid data found|could not find codec|moov atom not found|No such file/i.test(r.stderr) && !/Stream #/.test(r.stderr))
    throw PermanentError(`Not a readable media file: ${r.stderr.trim().split(/\r?\n/).pop()}`);
  return parseBanner(r.stderr);
}

/** Exact number of video frames: one framecrc line per packet (stream copy, no decode). */
export async function countFrames(file: string, signal: AbortSignal): Promise<number> {
  const r = await ffmpeg(['-loglevel', 'error', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', '-'], { signal, stdout: true });
  return r.stdout.toString('utf8').split('\n').filter((l) => /^\s*\d+,/.test(l)).length;
}

export const isPng = (b: Buffer) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47;
export const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;

// ---------------- Hardware encoding (docs/29 §7 V12) ----------------

/** Video encoder args for the final encodes. Software x264 is the default and the only bit-for-bit repeatable one. */
export const SOFTWARE_H264 = (crf: number) => ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
const HARDWARE_H264: Record<'nvenc' | 'qsv', (crf: number) => string[]> = {
  nvenc: (crf) => ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', String(crf + 3), '-b:v', '0', '-profile:v', 'high', '-pix_fmt', 'yuv420p'],
  qsv: (crf) => ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', String(crf + 3), '-profile:v', 'high', '-pix_fmt', 'nv12'],
};
let hardwareBroken = false;
/** Which encoder the last final encode used (health, tests). */
export const encoderState = { last: 'libx264' as string, hardwareBroken: () => hardwareBroken, reset: () => (hardwareBroken = false) };

/**
 * Runs a final encode with RENDER_HW_ENCODER (h264_nvenc / h264_qsv) when set, and falls back to libx264 if the
 * hardware encoder fails (no GPU, no driver, unsupported size). After one failure this process stops trying hardware,
 * so a box without the driver pays for the failed attempt once. `build(video)` returns the full args with the
 * encoder args spliced in. Hardware encodes are fast but not bit-for-bit repeatable, so leave it off where
 * determinism hashes matter (tests, the V3 benchmark's determinism check).
 */
/**
 * docs/35 G25: `-progress pipe:2` makes FFmpeg print `out_time_us=…` lines to stderr (also under `-loglevel error`);
 * divided by the output length they give how far the encode has got.
 */
export function progressArgs(build: (video: string[]) => string[], progress?: { totalMs: number; onProgress: (fraction: number) => void }) {
  if (!progress || !(progress.totalMs > 0)) return { build, onStderrLine: undefined };
  const onStderrLine = (l: string) => {
    const m = /^out_time_us=(\d+)/.exec(l);
    if (m) progress.onProgress(Math.max(0, Math.min(1, Number(m[1]) / 1000 / progress.totalMs)));
  };
  return { build: (video: string[]) => ['-progress', 'pipe:2', '-nostats', ...build(video)], onStderrLine };
}

export async function encodeWithFallback(build0: (video: string[]) => string[], crf: number, opts: { signal: AbortSignal; cwd?: string; progress?: { totalMs: number; onProgress: (fraction: number) => void } }, hw: 'none' | 'nvenc' | 'qsv' = config.RENDER_HW_ENCODER): Promise<string> {
  const { build, onStderrLine } = progressArgs(build0, opts.progress);
  if (hw !== 'none' && !hardwareBroken) {
    try {
      await ffmpeg(build(HARDWARE_H264[hw](crf)), { signal: opts.signal, cwd: opts.cwd, onStderrLine });
      encoderState.last = `h264_${hw}`;
      return encoderState.last;
    } catch (e) {
      if (opts.signal.aborted) throw e;
      hardwareBroken = true;
      logger.warn({ encoder: hw, err: (e as Error).message.slice(0, 300) }, 'render: hardware encode failed; using libx264 from now on');
    }
  }
  await ffmpeg(build(SOFTWARE_H264(crf)), { signal: opts.signal, cwd: opts.cwd, onStderrLine });
  encoderState.last = 'libx264';
  return encoderState.last;
}
