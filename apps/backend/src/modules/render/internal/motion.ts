// Motion HTML: contract validation and deterministic, checkpointed frame rendering (docs/07 §8.3–8.4, spike S2).
import { promises as fsp } from 'fs';
import * as path from 'path';
import { BadOutputError, TransientError } from '@cf/shared';
import { captureJpeg, LoadTimeout, seekSource, withPageTimeout, type BrowserPool, type Sandbox } from './browser';
import { ffmpeg, spawnFfmpeg, writeStdin } from './ffmpeg';
import { frameStats } from './frame-stats';
import type { MotionCheck } from './types';
import { abortError, JobScope, raceAbort, sha256, throwIfAborted } from './util';

const READY_TIMEOUT_MS = 5_000; // docs/07 §8.3 step 2
const MAX_DURATION_S = 600;
export const SEGMENT_FRAMES = 150; // checkpoint unit (docs/07 §8.4)
const FRAME_TIMEOUT_MS = 15_000; // one seek + capture

// ---------------- validation ----------------

interface CfInfo {
  missing?: boolean;
  ready?: boolean;
  readyError?: string;
  duration?: unknown;
  fps?: unknown;
  hasSeek?: boolean;
}

const INSPECT_SOURCE = `(async () => {
  // FR-WS-02: an inlined brand font must be ready before the first frame (it is a data: URL, so this is quick).
  if (document.fonts) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]);
  const cf = window.__cf;
  if (!cf || typeof cf !== 'object') return { missing: true };
  let ready = true, readyError;
  try {
    ready = await Promise.race([Promise.resolve(cf.ready).then(() => true), new Promise((r) => setTimeout(() => r(false), ${READY_TIMEOUT_MS}))]);
  } catch (e) { ready = false; readyError = String(e && e.message || e).slice(0, 200); }
  return { ready, readyError, duration: cf.duration, fps: cf.fps, hasSeek: typeof cf.seek === 'function' };
})()`;

/** Contract checks in a locked-down page; never throws for contract problems (they go into `problems`). */
export async function validateMotion(
  pool: BrowserPool,
  html: string,
  opts: { width: number; height: number; timeoutMs: number },
  scope: JobScope,
): Promise<MotionCheck> {
  const { width, height, timeoutMs } = opts;
  const started = Date.now();
  const left = () => Math.max(1, timeoutMs - (Date.now() - started));
  const problems: string[] = [];
  const probeFrames: Buffer[] = [];
  let duration: number | null = null;
  let fps: number | null = null;
  let sb: Sandbox | null = null;
  const unhook = scope.onAbort(() => sb?.close());
  try {
    try {
      sb = await raceAbort(pool.load(html, width, height, left(), scope.signal), scope.signal);
    } catch (e) {
      if (scope.signal.aborted) throw abortError(scope.signal);
      if (e instanceof LoadTimeout) {
        problems.push(e.message.replace(/within \d+ ms/, `within ${timeoutMs} ms`));
        return { ok: false, problems, networkAttempts: [], duration, fps, probeFrames };
      }
      throw e;
    }
    const page = sb.page;
    const timedOut = (what: string) => BadOutputError(`${what} did not finish within the ${timeoutMs} ms validation limit (infinite loop?)`);

    const info = await raceAbort(withPageTimeout(sb, page.evaluate(INSPECT_SOURCE) as Promise<CfInfo>, left(), () => timedOut('Reading window.__cf')), scope.signal);
    if (info.missing) {
      problems.push('No window.__cf: the page must expose window.__cf = { duration, fps, seek(t), ready }');
    } else {
      if (!info.ready) problems.push(info.readyError ? `__cf.ready rejected: ${info.readyError}` : `__cf.ready did not resolve within ${READY_TIMEOUT_MS / 1000} s`);
      if (!info.hasSeek) problems.push('__cf.seek is not a function');
      if (typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0 && info.duration <= MAX_DURATION_S) duration = info.duration;
      else problems.push(`__cf.duration must be a number of seconds in (0, ${MAX_DURATION_S}] (got ${JSON.stringify(info.duration)})`);
      if (typeof info.fps === 'number' && Number.isInteger(info.fps) && info.fps >= 1 && info.fps <= 60) fps = info.fps;
      else problems.push(`__cf.fps must be an integer frame rate such as 30 (got ${JSON.stringify(info.fps)})`);
    }

    if (info.hasSeek && duration !== null) {
      const f = fps ?? 30;
      const points: [string, number][] = [['0%', 0], ['50%', duration / 2], ['100%', Math.max(0, duration - 1 / f)]];
      for (const [label, t] of points) {
        try {
          await raceAbort(withPageTimeout(sb, page.evaluate(seekSource(t)), left(), () => timedOut(`seek(${t.toFixed(2)})`)), scope.signal);
          probeFrames.push(await raceAbort(captureJpeg(sb.cdp), scope.signal));
        } catch (e) {
          if (scope.signal.aborted) throw abortError(scope.signal);
          const msg = (e as Error).message.split('\n')[0].replace(/^page\.evaluate: /, '');
          problems.push(/did not finish/.test(msg) ? msg : `seek(${t.toFixed(2)}) at ${label} failed: ${msg}`);
          break;
        }
      }
      if (probeFrames.length === points.length) {
        const stats = await frameStats(probeFrames, width, height, scope.signal);
        stats.forEach((s, i) => {
          if (s.blank) problems.push(`Blank frame at ${points[i][0]} (t=${points[i][1].toFixed(2)} s): nothing visible`);
        });
      }
    } else if (!problems.some((p) => /did not finish/.test(p))) {
      // No usable seek: still give the repair prompt a look at what the page shows.
      probeFrames.push(await raceAbort(captureJpeg(sb.cdp), scope.signal).catch(() => Buffer.alloc(0)));
      if (!probeFrames[0].length) probeFrames.pop();
    }

    for (const e of sb.pageErrors) problems.push(`Page error: ${e}`);
    const networkAttempts = [...sb.networkAttempts];
    for (const u of networkAttempts) problems.push(`Network request blocked: ${u}`);
    if (sb.crashed()) problems.push('The page crashed while rendering');
    return { ok: problems.length === 0, problems: dedupe(problems), networkAttempts, duration, fps, probeFrames };
  } catch (e) {
    if (scope.signal.aborted) throw abortError(scope.signal);
    const msg = (e as Error).message;
    if (/did not finish within/.test(msg)) {
      problems.push(msg);
      return { ok: false, problems, networkAttempts: [...(sb?.networkAttempts ?? [])], duration, fps, probeFrames };
    }
    throw e;
  } finally {
    unhook();
    await sb?.close();
  }
}

const dedupe = (xs: string[]) => [...new Set(xs)];

// ---------------- render ----------------

export interface RenderMotionOpts {
  width: number;
  height: number;
  fps: number;
  durationS: number;
  /** Checkpoint directory for this scene (RENDER_WORK_DIR/<key>). */
  dir: string;
  pages: number;
  frameHashes: boolean;
}

interface Segment {
  index: number;
  start: number;
  end: number;
}

const segName = (i: number) => `seg-${String(i).padStart(4, '0')}`;

/**
 * Renders frames [0, n) into 150-frame H.264 segments (checkpoints), in parallel pages, then joins them losslessly.
 * Existing segments in `dir` whose input hash matches are reused (resume after a crash, TC-MOT-07).
 */
export async function renderMotion(
  pool: BrowserPool,
  html: string,
  o: RenderMotionOpts,
  scope: JobScope,
): Promise<{ mp4: Buffer; frames: number; resumedFromSegment: number; frameHashes?: string[] }> {
  const n = Math.max(1, Math.round(o.durationS * o.fps));
  const inputHash = sha256(JSON.stringify({ v: 1, html: sha256(html), w: o.width, h: o.height, fps: o.fps, n, seg: SEGMENT_FRAMES }));
  await fsp.mkdir(o.dir, { recursive: true });
  const metaFile = path.join(o.dir, 'meta.json');
  const meta = await fsp.readFile(metaFile, 'utf8').then((s) => JSON.parse(s) as { inputHash?: string }).catch(() => null);
  if (meta?.inputHash !== inputHash) {
    // A different scene/format under the same key: start over.
    await fsp.rm(o.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await fsp.mkdir(o.dir, { recursive: true });
    await fsp.writeFile(metaFile, JSON.stringify({ inputHash, frames: n, createdAt: new Date().toISOString() }));
  }
  // Drop partial files of an interrupted run.
  for (const f of await fsp.readdir(o.dir)) if (f.endsWith('.part')) await fsp.rm(path.join(o.dir, f), { force: true }).catch(() => {});

  const segments: Segment[] = [];
  for (let s = 0, i = 0; s < n; s += SEGMENT_FRAMES, i++) segments.push({ index: i, start: s, end: Math.min(n, s + SEGMENT_FRAMES) });
  const hashes: string[][] = segments.map(() => []);
  const missing: Segment[] = [];
  for (const seg of segments) {
    const done = await Promise.all([
      fsp.stat(path.join(o.dir, `${segName(seg.index)}.mp4`)).then((s) => s.size > 0).catch(() => false),
      fsp.readFile(path.join(o.dir, `${segName(seg.index)}.json`), 'utf8').then((s) => JSON.parse(s) as string[]).catch(() => null),
    ]);
    if (done[0] && done[1] && done[1].length === seg.end - seg.start) hashes[seg.index] = done[1];
    else missing.push(seg);
  }
  const resumedFromSegment = missing.length ? missing[0].index : segments.length;

  let next = 0;
  const worker = async () => {
    if (next >= missing.length) return;
    const sb = await raceAbort(
      pool.load(html, o.width, o.height, 30_000, scope.signal).catch((e: Error) => {
        throw e instanceof LoadTimeout ? BadOutputError(e.message) : e;
      }),
      scope.signal,
    );
    const unhook = scope.onAbort(() => sb.close());
    try {
      const info = (await raceAbort(
        withPageTimeout(sb, sb.page.evaluate(INSPECT_SOURCE) as Promise<CfInfo>, 10_000, () => BadOutputError('__cf.ready did not settle')),
        scope.signal,
      )) as CfInfo;
      if (info.missing) throw BadOutputError('No window.__cf');
      if (!info.hasSeek) throw BadOutputError('__cf.seek is not a function');
      while (next < missing.length) {
        throwIfAborted(scope.signal);
        const seg = missing[next++];
        hashes[seg.index] = await renderSegment(sb, seg, o, scope);
      }
    } catch (e) {
      if (scope.signal.aborted) throw abortError(scope.signal);
      const err = sb.crashed() ? TransientError('Chromium page crashed during the render') : (e as Error);
      scope.abort(err); // stop the other pages now; finished segments stay as checkpoints
      throw err;
    } finally {
      unhook();
      await sb.close();
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(o.pages, missing.length)) }, worker);
  const results = await Promise.allSettled(workers);
  if (scope.signal.aborted) throw abortError(scope.signal);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;

  // Join losslessly (concat demuxer, stream copy).
  const list = segments.map((s) => `file '${segName(s.index)}.mp4'`).join('\n');
  await fsp.writeFile(path.join(o.dir, 'concat.txt'), list);
  await ffmpeg(['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', 'out.mp4.part'], {
    signal: scope.signal,
    cwd: o.dir,
  });
  const mp4 = await fsp.readFile(path.join(o.dir, 'out.mp4.part'));
  const all = hashes.flat();
  // Done: the checkpoint has served its purpose.
  await fsp.rm(o.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  return { mp4, frames: n, resumedFromSegment, ...(o.frameHashes ? { frameHashes: all } : {}) };
}

async function renderSegment(sb: Sandbox, seg: Segment, o: RenderMotionOpts, scope: JobScope): Promise<string[]> {
  const base = path.join(o.dir, segName(seg.index));
  const part = `${base}.mp4.part`;
  const enc = spawnFfmpeg(
    ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(o.fps), '-i', '-',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(o.fps),
      '-g', String(o.fps * 2), '-video_track_timescale', String(o.fps * 512), '-f', 'mp4', part],
    { signal: scope.signal },
  );
  const hashes: string[] = [];
  try {
    for (let i = seg.start; i < seg.end; i++) {
      const t = i / o.fps;
      const jpg = await raceAbort(
        withPageTimeout(
          sb,
          sb.page.evaluate(seekSource(t)).then(() => captureJpeg(sb.cdp)),
          FRAME_TIMEOUT_MS,
          () => BadOutputError(`seek(${t.toFixed(3)}) did not finish within ${FRAME_TIMEOUT_MS / 1000} s`),
        ).catch((e: Error) => {
          if (/seek\(|did not finish/.test(e.message) || scope.signal.aborted || sb.crashed()) throw e;
          throw BadOutputError(`seek(${t.toFixed(3)}) failed: ${e.message.split('\n')[0].replace(/^page\.evaluate: /, '')}`);
        }),
        scope.signal,
      );
      hashes.push(sha256(jpg));
      await raceAbort(writeStdin(enc.stdin, jpg), scope.signal);
    }
    enc.stdin.end();
    await enc.done;
  } catch (e) {
    enc.child?.kill('SIGKILL');
    await enc.done.catch(() => {});
    await fsp.rm(part, { force: true }).catch(() => {});
    throw e;
  }
  // Commit the checkpoint: hashes first, then the segment itself (its presence marks it done).
  await fsp.writeFile(`${base}.json`, JSON.stringify(hashes));
  await fsp.rename(part, `${base}.mp4`);
  return hashes;
}
