// Render engine (Phase 5; docs/07 §8–9, spike S2). Heavy jobs (Chromium renders, FFmpeg encodes) go through one
// FIFO semaphore (RENDER_CONCURRENCY) so parallel scene tasks cannot overload the laptop; every method honours its
// AbortSignal by killing its Chromium context / FFmpeg children and rejecting with the signal's reason.
import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { promises as fsp } from 'fs';
import * as path from 'path';
import { BadOutputError, PermanentError, TransientError } from '@cf/shared';
import { config, renderWorkDir } from '../../../platform/config';
import { diskInfo, purgeTemp } from '../../../platform/disk';
import { addGauges } from '../../../platform/metrics';
import { logger } from '../../../platform/logger';
import { analyzeFile } from './analyze';
import { parseWavHeader } from './audio';
import { assemble as assembleVideo, assembleFiles as assembleVideoFiles, type AssembleFiles } from './assemble';
import { BrowserPool, LoadTimeout } from './browser';
import { captionsAss as buildCaptions, type CaptionsInput } from './captions';
import { cutShort as cutShortFile, extractAudio as extractAudioFile, type CutShortInput } from './clip';
import { encodeWithFallback, ffmpeg, isJpeg, isPng, probeFile } from './ffmpeg';
import { episodeCardSvg, masterEpisode as masterEpisodeFile, speakersAss as buildSpeakersAss, waveformVideo as waveformVideoFile, type EpisodeCardInput, type MasterEpisodeInput, type MasterEpisodeResult, type WaveformVideoInput } from './episode';
import { renderMotion as renderMotionFrames, renderMotionShared as renderMotionSharedFrames, validateMotion as validateMotionPage, type SegmentStoreFor } from './motion';
import { cinematicFilter, frameCount, kenBurnsFilter } from './motion-still';
import { measureReference, type ReferenceResult } from './reference';
import { stillImageHtml } from './still-image';
import type { Analysis, MotionCheck, Palette, Probe, WordTiming } from './types';

/** conformClip: a provider clip may be slowed down at most this much to fill its scene (more looks like slow motion). */
const MAX_STRETCH = 1.6;
import { abortError, assertDims, isLiveTemp, JobScope, makeTempDir, raceAbort, safeKey, Semaphore } from './util';

export interface RenderOptions {
  workDir: string;
  concurrency: number;
  motionPages: number;
  validateTimeoutMs: number;
  renderTimeoutMs: number;
  checkpointTtlH: number;
  /** Timed sweep of the work dir (0 = only at startup) and the age past which unheld temp dirs go. */
  sweepMs: number;
  tempTtlMs: number;
  /** Pages per Chromium before a fresh one is launched (0 = never). */
  browserRecycleAfter: number;
}
export const RENDER_OPTIONS = Symbol('RENDER_OPTIONS');

/** docs/34: FFmpeg filter chains for the styles' finishing passes (size-preserving, frame-count-preserving). */
const POST_FX_FILTERS: Record<string, (o: { width: number; height: number; fps: number }) => string> = {
  frame_step_12: (o) => `fps=12,fps=${o.fps}`,
  paper_grain: () => "colorbalance=rs=.04:gs=.02:bs=-.04:rm=.03:bm=-.03,noise=alls=7:allf=u",
  halftone: () => "eq=contrast=1.18:saturation=1.35,lutrgb=r='floor(val/48)*48+24':g='floor(val/48)*48+24':b='floor(val/48)*48+24',noise=alls=10:allf=u",
  film_grade: () => 'eq=contrast=1.06:saturation=0.92:gamma=0.98,colorbalance=bs=.04:bm=.01,vignette=PI/5',
  scanlines: () => "eq=saturation=1.15,geq=lum='lum(X,Y)*(0.82+0.18*mod(Y,2))':cb='cb(X,Y)':cr='cr(X,Y)'",
};

@Injectable()
export class RenderService implements OnModuleInit, OnModuleDestroy {
  private readonly opts: RenderOptions;
  private readonly pool: BrowserPool;
  private sweepTimer: NodeJS.Timeout | null = null;
  private dropGauges: (() => void) | null = null;
  /** Timed sweeps so far and what they removed (health and tests). */
  readonly sweeps = { runs: 0, removed: 0 };
  private readonly sem: Semaphore;
  private readonly shutdown = new AbortController();

  constructor(@Optional() @Inject(RENDER_OPTIONS) overrides?: Partial<RenderOptions>) {
    this.opts = {
      workDir: renderWorkDir,
      concurrency: config.RENDER_CONCURRENCY,
      motionPages: config.RENDER_MOTION_PAGES,
      validateTimeoutMs: config.MOTION_VALIDATE_TIMEOUT_MS,
      renderTimeoutMs: config.MOTION_RENDER_TIMEOUT_MS,
      checkpointTtlH: config.RENDER_CHECKPOINT_TTL_H,
      sweepMs: config.RENDER_SWEEP_MS,
      tempTtlMs: config.RENDER_TEMP_TTL_MIN * 60_000,
      browserRecycleAfter: config.RENDER_BROWSER_RECYCLE_AFTER,
      ...(overrides ?? {}),
    };
    this.pool = new BrowserPool(this.opts.browserRecycleAfter);
    this.sem = new Semaphore(this.opts.concurrency);
  }

  /** Jobs running / queued on the heavy-job semaphore (for health and tests). */
  get load(): { running: number; waiting: number } {
    return { running: this.sem.running, waiting: this.sem.waiting };
  }

  /** Chromium launches / recycles and how many processes are up (health and tests). */
  get browser(): { launches: number; recycled: number; running: number } {
    return { ...this.pool.stats, running: this.pool.running };
  }

  async onModuleInit(): Promise<void> {
    await this.sweep().catch((e: Error) => logger.warn({ err: e.message }, 'render: checkpoint sweep failed'));
    if (this.opts.sweepMs > 0) {
      this.sweepTimer = setInterval(() => void this.sweep().catch((e: Error) => logger.warn({ err: e.message }, 'render: timed sweep failed')), this.opts.sweepMs);
      this.sweepTimer.unref();
    }
    // docs/29 §4.4 / V1: each render process reports its own heavy-job slots, Chromium recycling and sweeps.
    this.dropGauges = addGauges(async () => {
      const g = (name: string, help: string, v: number, type = 'gauge') => [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, `${name} ${v}`].join('\n');
      return [
        g('cf_render_jobs_running', 'Heavy render jobs holding a slot', this.sem.running),
        g('cf_render_jobs_waiting', 'Heavy render jobs waiting for a slot', this.sem.waiting),
        g('cf_render_browsers', 'Chromium processes running', this.pool.running),
        g('cf_render_browser_recycles_total', 'Chromium processes retired after RENDER_BROWSER_RECYCLE_AFTER pages', this.pool.stats.recycled, 'counter'),
        g('cf_render_swept_dirs_total', 'Abandoned render temp dirs removed by the timed sweep', this.sweeps.removed, 'counter'),
      ].join('\n');
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.dropGauges?.();
    this.shutdown.abort(TransientError('Render engine shutting down'));
    await this.pool.close();
  }

  // ---------------- Motion HTML ----------------

  /** Contract checks in a locked-down Chromium (no network, deterministic clock/random, ≤ timeoutMs incl. an infinite-loop kill). */
  async validateMotion(html: string, opts: { width: number; height: number; timeoutMs?: number }, signal: AbortSignal): Promise<MotionCheck> {
    assertDims(opts.width, opts.height);
    const timeoutMs = opts.timeoutMs ?? this.opts.validateTimeoutMs;
    return this.heavy(signal, timeoutMs + 10_000, () => TransientError('Motion validation hung past its limit'), (scope) =>
      validateMotionPage(this.pool, html, { width: opts.width, height: opts.height, timeoutMs }, scope),
    );
  }

  /** Deterministic frame render → H.264 MP4 (no audio), checkpointed in 150-frame segments under RENDER_WORK_DIR/<checkpointKey>/. */
  async renderMotion(
    html: string,
    opts: { width: number; height: number; fps: number; durationS: number; checkpointKey: string; frameHashes?: boolean },
    signal: AbortSignal,
  ): Promise<{ mp4: Buffer; frames: number; resumedFromSegment: number; frameHashes?: string[] }> {
    assertDims(opts.width, opts.height, opts.fps);
    if (!(opts.durationS > 0 && opts.durationS <= 600)) throw PermanentError(`durationS must be in (0, 600] (got ${opts.durationS})`);
    if (!opts.checkpointKey) throw PermanentError('checkpointKey is required');
    const dir = path.join(this.opts.workDir, this.checkpointDirName(opts.checkpointKey));
    return this.heavy(
      signal,
      this.opts.renderTimeoutMs,
      () => TransientError(`Motion render exceeded ${Math.round(this.opts.renderTimeoutMs / 1000)} s (finished segments are kept; a retry resumes)`),
      (scope) =>
        renderMotionFrames(
          this.pool,
          html,
          { width: opts.width, height: opts.height, fps: opts.fps, durationS: opts.durationS, dir, pages: this.opts.motionPages, frameHashes: !!opts.frameHashes },
          scope,
        ),
    );
  }

  /**
   * docs/29 §7 V2: the same render with its checkpoints in a shared store (object storage + claim leases), so render
   * helpers on other machines add segments and a retry anywhere resumes. `join: false` = a helper: it renders what is
   * free and returns. Each call works in its own temp dir (nothing local needs to survive: the store holds the work).
   */
  async renderMotionShared(
    html: string,
    opts: { width: number; height: number; fps: number; durationS: number; store: SegmentStoreFor; join: boolean; frameHashes?: boolean },
    signal: AbortSignal,
  ) {
    assertDims(opts.width, opts.height, opts.fps);
    if (!(opts.durationS > 0 && opts.durationS <= 600)) throw PermanentError(`durationS must be in (0, 600] (got ${opts.durationS})`);
    return this.heavy(
      signal,
      this.opts.renderTimeoutMs,
      () => TransientError(`Motion render exceeded ${Math.round(this.opts.renderTimeoutMs / 1000)} s (stored segments are kept; a retry resumes)`),
      async (scope) => {
        const tmp = await makeTempDir(this.opts.workDir);
        try {
          return await renderMotionSharedFrames(
            this.pool,
            html,
            { width: opts.width, height: opts.height, fps: opts.fps, durationS: opts.durationS, dir: tmp.dir, pages: this.opts.motionPages, frameHashes: !!opts.frameHashes, store: opts.store, join: opts.join },
            scope,
          );
        } finally {
          await tmp.cleanup();
        }
      },
    );
  }

  // ---------------- stills and still motion ----------------

  /** Simulated image-provider art from the prompt (gradients, shapes, subject glyph, small caption). Deterministic. PNG. */
  async stillImage(
    input: { prompt: string; caption: string; palette: Palette; sceneNo: number; seed: string; width: number; height: number },
    signal: AbortSignal,
  ): Promise<Buffer> {
    assertDims(input.width, input.height);
    return this.heavy(signal, 60_000, () => TransientError('Still image render timed out'), async (scope) => {
      const html = stillImageHtml(input);
      const sb = await raceAbort(this.pool.load(html, input.width, input.height, 20_000, scope.signal), scope.signal).catch((e: Error) => {
        throw e instanceof LoadTimeout ? TransientError(e.message) : e;
      });
      const unhook = scope.onAbort(() => sb.close());
      try {
        await raceAbort(sb.page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true'), scope.signal);
        const png = await raceAbort(sb.page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' }), scope.signal);
        return Buffer.from(png);
      } finally {
        unhook();
        await sb.close();
      }
    });
  }

  /**
   * A drawing written as SVG (Claude Code drawings) → PNG at the canvas size. The SVG must already be cleaned by its
   * writer; the sandbox still blocks every network request and the page has no script of its own.
   */
  async svgImage(svg: string, width: number, height: number, signal: AbortSignal): Promise<Buffer> {
    assertDims(width, height);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:#fff}svg{display:block;width:${width}px;height:${height}px}</style></head><body>${svg}</body></html>`;
    return this.heavy(signal, 60_000, () => TransientError('Drawing render timed out'), async (scope) => {
      const sb = await raceAbort(this.pool.load(html, width, height, 20_000, scope.signal), scope.signal).catch((e: Error) => {
        throw e instanceof LoadTimeout ? TransientError(e.message) : e;
      });
      const unhook = scope.onAbort(() => sb.close());
      try {
        const png = await raceAbort(sb.page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' }), scope.signal);
        return Buffer.from(png);
      } finally {
        unhook();
        await sb.close();
      }
    });
  }

  /** Cheap mode: Ken Burns move over a still → MP4 (no audio), exactly durationMs ±1 frame (FR-VID-02). */
  async kenBurns(
    png: Buffer,
    opts: { durationMs: number; width: number; height: number; fps: number; movement: string; seed: string },
    signal: AbortSignal,
  ): Promise<Buffer> {
    assertDims(opts.width, opts.height, opts.fps);
    const frames = this.clipFrames(opts.durationMs, opts.fps);
    return this.stillToClip(png, opts.fps, frames, kenBurnsFilter({ ...opts, frames }), signal);
  }

  /**
   * FR-REN-01 logo card for the intro / outro: the brand logo centred on the brand background (at most half the width
   * and a third of the height), fading in over 0.25 s and, for an outro, out over the last 0.3 s; with a slow 4 % zoom
   * so the picture is never frozen. Exactly durationMs (±0 frames), no audio. PNG, JPEG or WebP logos.
   */
  async logoCard(logo: Buffer, opts: { durationMs: number; width: number; height: number; fps: number; background: string; fadeOut?: boolean }, signal: AbortSignal): Promise<Buffer> {
    assertDims(opts.width, opts.height, opts.fps);
    // A logo FFmpeg cannot decode would make the looped input stall until the timeout: check it first, fail clearly.
    const img = await this.probe(logo).catch(() => null);
    if (!img?.width) throw PermanentError('The brand logo is not a readable image. Upload a PNG, JPEG or WebP logo.');
    const frames = this.clipFrames(opts.durationMs, opts.fps);
    const D = (frames / opts.fps).toFixed(3);
    const bg = /^#?[0-9a-f]{6}$/i.test(opts.background) ? `0x${opts.background.replace('#', '')}` : '0x111111';
    const { width: W, height: H, fps } = opts;
    const zoom = `scale=w='trunc(iw*(1+0.04*t/${D})/2)*2':h=-2:eval=frame`;
    const graph = [
      `color=c=${bg}:s=${W}x${H}:r=${fps}:d=${D}[bg]`,
      `[0:v]scale=w=${Math.round(W * 0.5)}:h=${Math.round(H * 0.3)}:force_original_aspect_ratio=decrease,format=rgba,${zoom},fade=t=in:st=0:d=0.25:alpha=1${opts.fadeOut ? `,fade=t=out:st=${(frames / fps - 0.3).toFixed(3)}:d=0.3:alpha=1` : ''}[lg]`,
      `[bg][lg]overlay=x=(W-w)/2:y=(H-h)/2:eval=frame:shortest=1,format=yuv420p[v]`,
    ].join(';');
    return this.heavy(signal, 120_000, () => TransientError('Logo card render timed out'), async (scope) => {
      const tmp = await makeTempDir(this.opts.workDir);
      try {
        await fsp.writeFile(path.join(tmp.dir, 'logo.img'), logo);
        await ffmpeg(
          ['-y', '-loglevel', 'error', '-loop', '1', '-framerate', String(fps), '-t', D, '-i', 'logo.img', '-filter_complex', graph, '-map', '[v]', '-an',
            '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps * 2),
            '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', 'card.mp4'],
          { signal: scope.signal, cwd: tmp.dir },
        );
        return await fsp.readFile(path.join(tmp.dir, 'card.mp4'));
      } catch (e) {
        if ((e as Error).name === 'AbortError' || scope.signal.aborted) throw e;
        throw PermanentError(`The brand logo could not be used for the intro/outro (${(e as Error).message.slice(0, 160)}). Upload a PNG, JPEG or WebP logo.`);
      } finally {
        await tmp.cleanup();
      }
    });
  }

  /**
   * FR-REN-04: the master as another frame (docs/29 V9: from any of 9:16, 16:9 and 1:1 to another): the whole master,
   * fitted inside the frame, over a blurred and dimmed fill of itself, so nothing (captions, logo) is cropped. Audio is
   * copied as is (already loudness-normalised).
   */
  async reframe(mp4: Buffer, opts: { width: number; height: number; fps: number }, signal: AbortSignal): Promise<Buffer> {
    assertDims(opts.width, opts.height, opts.fps);
    return this.withWorkDir(async (dir) => {
      await fsp.writeFile(path.join(dir, 'in.mp4'), mp4);
      await this.reframeFile(path.join(dir, 'in.mp4'), path.join(dir, 'out.mp4'), opts, signal);
      return fsp.readFile(path.join(dir, 'out.mp4'));
    });
  }

  /** docs/29 §7 V12: {@link reframe} from a file to a file (nothing held in memory). */
  async reframeFile(inFile: string, outFile: string, opts: { width: number; height: number; fps: number }, signal: AbortSignal): Promise<void> {
    assertDims(opts.width, opts.height, opts.fps);
    const { width: W, height: H, fps } = opts;
    const input = path.resolve(inFile);
    const output = path.resolve(outFile);
    const blur = Math.max(2, Math.round(Math.min(W, H) / 40));
    const graph = [
      '[0:v]split=2[a][b]',
      `[a]scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bilinear,crop=${W}:${H},boxblur=${blur}:2,eq=brightness=-0.12:saturation=0.85[bg]`,
      `[b]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,setsar=1[fg]`,
      `[bg][fg]overlay=x=(W-w)/2:y=(H-h)/2,format=yuv420p[v]`,
    ].join(';');
    await this.heavy(signal, 15 * 60_000, () => TransientError('Reframe timed out'), async (scope) => {
      await encodeWithFallback(
        (video) => ['-y', '-loglevel', 'error', '-i', input, '-filter_complex', graph, '-map', '[v]', '-map', '0:a?',
          ...video, '-r', String(fps), '-g', String(fps * 2),
          '-c:a', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', output],
        20,
        { signal: scope.signal },
      );
    });
  }

  /** docs/38 §3.2: the audio of a long video as 16 kHz mono WAV for speech recognition (null: the file has no sound). */
  async extractAudio(inFile: string, outFile: string, signal: AbortSignal): Promise<{ durationMs: number } | null> {
    return this.heavy(signal, 30 * 60_000, () => TransientError('Audio extraction timed out'), (scope) => extractAudioFile(path.resolve(inFile), path.resolve(outFile), scope));
  }

  /** docs/38 §3.2: one moment of a long video → a 9:16 short (cut, reframed by mode, captions burned in, loudness-levelled). */
  async cutShort(inFile: string, outFile: string, input: CutShortInput, signal: AbortSignal): Promise<{ durationMs: number }> {
    assertDims(input.width, input.height, input.fps);
    return this.heavy(signal, 20 * 60_000, () => TransientError('Cutting the short timed out'), (scope) => cutShortFile(path.resolve(inFile), path.resolve(outFile), input, this.opts.workDir, scope));
  }

  /** docs/29 §7 V12: final assembly from files on disk to `outFile` (see assembleFiles). */
  async assembleFiles(input: AssembleFiles, outFile: string, signal: AbortSignal): Promise<{ durationMs: number }> {
    assertDims(input.width, input.height, input.fps);
    return this.heavy(signal, 15 * 60_000, () => TransientError('Final assembly timed out'), (scope) => assembleVideoFiles(input, outFile, this.opts.workDir, scope));
  }

  /** docs/39: an episode's voice + music bed → mastered WAV and an MP3 with tags, chapters and cover art (see episode.ts). */
  async masterEpisode(input: MasterEpisodeInput, out: { wav: string; mp3: string }, signal: AbortSignal): Promise<MasterEpisodeResult> {
    return this.heavy(signal, 15 * 60_000, () => TransientError('Mastering the episode timed out'), (scope) => masterEpisodeFile(input, out, this.opts.workDir, scope));
  }

  /** docs/39: how many chapters a media file holds (MP3 ID3 CHAP / MP4 chapter marks). */
  async chapterCount(file: string, signal: AbortSignal): Promise<number> {
    let n = 0;
    let input = true; // ffmpeg lists the output's chapters too: count the input's only
    await ffmpeg(['-hide_banner', '-loglevel', 'info', '-i', path.resolve(file), '-map_chapters', '-1', '-t', '0', '-f', 'null', '-'], {
      signal,
      onStderrLine: (l) => { if (/^Output #/.test(l)) input = false; else if (input && /^\s*Chapter #\d+:\d+/.test(l)) n++; },
    });
    return n;
  }

  /** docs/39: the 16:9 waveform video of an episode (cover card, live waveform, speaker names, captions). */
  async waveformVideo(input: WaveformVideoInput, outFile: string, signal: AbortSignal): Promise<{ durationMs: number }> {
    assertDims(input.width, input.height, input.fps);
    return this.heavy(signal, 20 * 60_000, () => TransientError('The waveform video timed out'), (scope) => waveformVideoFile(input, outFile, this.opts.workDir, scope));
  }

  /** docs/39: the waveform video's cover card as a PNG. */
  episodeCard(input: EpisodeCardInput, signal: AbortSignal): Promise<Buffer> {
    return this.svgImage(episodeCardSvg(input), input.width, input.height, signal);
  }

  /** docs/39: the speaker-name subtitle track of the waveform video. */
  speakersAss(spans: { name: string; role: string; startMs: number; endMs: number }[], o: { width: number; height: number; accent: string; font?: string }): string {
    return buildSpeakersAss(spans, o);
  }

  /**
   * docs/37 phase C: videos played one after another as one MP4 (a story's chapters). When every part has the same
   * size, frame rate and codecs, the pictures are stream-copied (concat demuxer); otherwise the parts are scaled to the
   * first one's frame and re-encoded. The sound always gets one loudness pass (`lufs`, EBU R128 single pass) and the
   * chapter marks (`titles[i]` from where part i starts) are written into the file.
   */
  async joinFiles(files: string[], outFile: string, opts: { titles: string[]; lufs?: number }, signal: AbortSignal): Promise<{ durationMs: number; startsMs: number[]; mode: 'copy' | 'encode' }> {
    if (!files.length || files.length !== opts.titles.length) throw PermanentError('Nothing to join');
    const inputs = files.map((f) => path.resolve(f));
    const output = path.resolve(outFile);
    const probes = await Promise.all(inputs.map((f) => probeFile(f, signal)));
    const first = probes[0]!;
    assertDims(first.width, first.height, Math.max(1, Math.round(first.fps)));
    const startsMs: number[] = [];
    let at = 0;
    for (const p of probes) { startsMs.push(at); at += p.durationMs; }
    const same = probes.every((p) => p.width === first.width && p.height === first.height && Math.abs(p.fps - first.fps) < 0.01 && p.videoCodec === first.videoCodec && p.audioCodec === first.audioCodec && p.audioSampleRate === first.audioSampleRate);
    const lufs = opts.lufs ?? -14;
    const loud = `loudnorm=I=${lufs}:TP=-1.5:LRA=11`;
    const dir = path.dirname(output);
    const meta = path.join(dir, `chapters-${path.basename(output)}.txt`);
    const esc = (t: string) => t.replace(/([=;#\\\n])/g, '\\$1');
    await fsp.writeFile(meta, [';FFMETADATA1', ...opts.titles.flatMap((t, i) => ['[CHAPTER]', 'TIMEBASE=1/1000', `START=${startsMs[i]}`, `END=${i + 1 < startsMs.length ? startsMs[i + 1] : at}`, `title=${esc(t)}`])].join('\n') + '\n');
    await this.heavy(signal, 30 * 60_000, () => TransientError('Joining the chapters timed out'), async (scope) => {
      if (same) {
        const list = path.join(dir, `list-${path.basename(output)}.txt`);
        await fsp.writeFile(list, inputs.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
        await ffmpeg(['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-i', meta, '-map', '0:v', '-map', '0:a?', '-map_metadata', '1', '-map_chapters', '1',
          '-c:v', 'copy', '-af', loud, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-f', 'mp4', output], { signal: scope.signal });
        return;
      }
      const W = first.width, H = first.height, fps = Math.max(1, Math.round(first.fps));
      const graph = inputs.map((_, i) => `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}];[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}]`).join(';')
        + `;${inputs.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${inputs.length}:v=1:a=1[v][a0];[a0]${loud}[a]`;
      await encodeWithFallback(
        (video) => ['-y', '-loglevel', 'error', ...inputs.flatMap((f) => ['-i', f]), '-i', meta, '-filter_complex', graph, '-map', '[v]', '-map', '[a]',
          '-map_metadata', String(inputs.length), '-map_chapters', String(inputs.length), ...video, '-r', String(fps), '-g', String(fps * 2),
          '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-f', 'mp4', output],
        20,
        { signal: scope.signal },
      );
    });
    const out = await probeFile(output, signal);
    return { durationMs: out.durationMs, startsMs, mode: same ? 'copy' : 'encode' };
  }

  /**
   * A private temp dir in the render work dir for the duration of `fn` (held, so the timed sweep leaves it alone),
   * removed afterwards whatever happens. For callers that stream media to disk and back (docs/29 §7 V12).
   */
  async withWorkDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const tmp = await makeTempDir(this.opts.workDir);
    try {
      return await fn(tmp.dir);
    } finally {
      await tmp.cleanup();
    }
  }

  /** {@link probe} of a file on disk. */
  async probePath(file: string): Promise<Probe> {
    const st = await fsp.stat(file);
    return { ...(await probeFile(path.resolve(file), this.shutdown.signal)), sizeBytes: st.size };
  }

  /** {@link analyze} of a file on disk. */
  async analyzePath(file: string, signal: AbortSignal): Promise<Analysis> {
    const f = path.resolve(file);
    return this.heavy(signal, 10 * 60_000, () => TransientError('Analysis timed out'), async (scope) => analyzeFile(f, await probeFile(f, scope.signal), scope.signal));
  }

  /**
   * FR-VO-03: replace [startS, endS) of a voice track with a new segment, joined with short equal-power crossfades so
   * there is no click. Output: 16-bit PCM WAV at the track's sample rate, mono (what the voice step stores).
   */
  async spliceAudio(track: Buffer, segment: Buffer, opts: { startS: number; endS: number; crossfadeS?: number }, signal: AbortSignal): Promise<Buffer> {
    const info = parseWavHeader(track);
    if (!info) throw PermanentError('The voice track is not a WAV file');
    const total = info.durationMs / 1000;
    const x = opts.crossfadeS ?? 0.03;
    const start = Math.max(0, Math.min(total, opts.startS));
    const end = Math.max(start, Math.min(total, opts.endS));
    const fmt = `aformat=sample_fmts=s16:sample_rates=${info.sampleRate}:channel_layouts=mono`;
    const head = start > x * 2; // enough audio before the line to crossfade into
    const tail = total - end > x * 2;
    const parts = [`[0:a]${fmt},asplit=2[t1][t2]`, `[1:a]${fmt},asetpts=PTS-STARTPTS[mid]`];
    parts.push(head ? `[t1]atrim=0:${start.toFixed(4)},asetpts=PTS-STARTPTS[a]` : '[t1]anullsink');
    parts.push(tail ? `[t2]atrim=start=${end.toFixed(4)},asetpts=PTS-STARTPTS[c]` : '[t2]anullsink');
    let cur = '[mid]';
    if (head) { parts.push(`[a]${cur}acrossfade=d=${x}:c1=qsin:c2=qsin[ab]`); cur = '[ab]'; }
    if (tail) { parts.push(`${cur}[c]acrossfade=d=${x}:c1=qsin:c2=qsin[abc]`); cur = '[abc]'; }
    parts.push(`${cur}anull[out]`);
    return this.heavy(signal, 120_000, () => TransientError('Voice splice timed out'), async (scope) => {
      const tmp = await makeTempDir(this.opts.workDir);
      try {
        await fsp.writeFile(path.join(tmp.dir, 'track.wav'), track);
        await fsp.writeFile(path.join(tmp.dir, 'seg.wav'), segment);
        await ffmpeg(['-y', '-loglevel', 'error', '-i', 'track.wav', '-i', 'seg.wav', '-filter_complex', parts.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-f', 'wav', 'out.wav'], { signal: scope.signal, cwd: tmp.dir });
        return await fsp.readFile(path.join(tmp.dir, 'out.wav'));
      } finally {
        await tmp.cleanup();
      }
    });
  }

  /**
   * docs/34 Phase 5 own voice: any uploaded recording (MP3, M4A, WAV) → 16-bit PCM mono 24 kHz WAV, the shape the voice
   * step stores and the aligner and the final mix read. A recording over `maxMs` is refused (a short video is ≤ 3 min).
   */
  async toVoiceWav(audio: Buffer, opts: { maxMs: number }, signal: AbortSignal): Promise<{ wav: Buffer; durationMs: number }> {
    return this.heavy(signal, 120_000, () => TransientError('Recording conversion timed out'), async (scope) => {
      const tmp = await makeTempDir(this.opts.workDir);
      try {
        await fsp.writeFile(path.join(tmp.dir, 'in.bin'), audio);
        await ffmpeg(['-y', '-loglevel', 'error', '-i', 'in.bin', '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', '-f', 'wav', 'out.wav'], { signal: scope.signal, cwd: tmp.dir });
        const wav = await fsp.readFile(path.join(tmp.dir, 'out.wav'));
        const info = parseWavHeader(wav);
        if (!info || info.durationMs < 500) throw PermanentError('The recording has no usable audio.');
        if (info.durationMs > opts.maxMs) throw PermanentError(`The recording is ${(info.durationMs / 1000).toFixed(0)} s long; the limit is ${(opts.maxMs / 1000).toFixed(0)} s.`);
        return { wav, durationMs: info.durationMs };
      } finally {
        await tmp.cleanup();
      }
    });
  }

  /** Premium stand-in: a cinematic move (dolly/truck/crane with keystone) + grade from the still. Same duration contract. */
  async simulatedVideoClip(png: Buffer, opts: { durationMs: number; width: number; height: number; fps: number; seed: string }, signal: AbortSignal): Promise<Buffer> {
    assertDims(opts.width, opts.height, opts.fps);
    const frames = this.clipFrames(opts.durationMs, opts.fps);
    return this.stillToClip(png, opts.fps, frames, cinematicFilter({ ...opts, frames }), signal);
  }

  /**
   * A provider's clip (Premium video, stock footage) → exactly this scene: W×H at fps, durationMs ±1 frame, no audio.
   * Assembly concatenates clips at their own length, so a clip that is not the scene's length would shift every later
   * scene against the voice. A short clip is slowed down (at most MAX_STRETCH) before the last frame is held, so a
   * 5 s clip in a 7.5 s scene moves the whole time instead of freezing for 2.5 s (QC flags frozen frames).
   */
  async conformClip(mp4: Buffer, opts: { durationMs: number; width: number; height: number; fps: number }, signal: AbortSignal): Promise<Buffer> {
    assertDims(opts.width, opts.height, opts.fps);
    const frames = this.clipFrames(opts.durationMs, opts.fps);
    const probe = await this.probe(mp4).catch(() => null);
    if (!probe || !(probe.durationMs > 0) || !probe.width) throw PermanentError('The provider returned a clip that is not a readable video.');
    const D = opts.durationMs / 1000;
    const stretch = Math.min(MAX_STRETCH, Math.max(1, opts.durationMs / probe.durationMs));
    const filter = [
      stretch > 1.001 ? `setpts=${stretch.toFixed(4)}*(PTS-STARTPTS)` : 'setpts=PTS-STARTPTS',
      `fps=${opts.fps}`,
      `scale=${opts.width}:${opts.height}:force_original_aspect_ratio=increase:flags=bicubic`,
      `crop=${opts.width}:${opts.height}`,
      'setsar=1',
      `tpad=stop_mode=clone:stop_duration=${D.toFixed(3)}`,
      `trim=duration=${D.toFixed(3)}`,
      'setpts=PTS-STARTPTS',
      'format=yuv420p',
    ].join(',');
    return this.heavy(signal, Math.max(120_000, frames * 1000), () => TransientError('Clip conform timed out'), async (scope) => {
      const tmp = await makeTempDir(this.opts.workDir);
      try {
        await fsp.writeFile(path.join(tmp.dir, 'in.mp4'), mp4);
        await ffmpeg(
          ['-y', '-loglevel', 'error', '-i', 'in.mp4', '-an', '-vf', filter, '-frames:v', String(frames),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(opts.fps), '-g', String(opts.fps * 2),
            '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', 'clip.mp4'],
          { signal: scope.signal, cwd: tmp.dir },
        );
        return await fsp.readFile(path.join(tmp.dir, 'clip.mp4'));
      } finally {
        await tmp.cleanup();
      }
    });
  }

  /**
   * docs/34: a style's finishing passes on a scene clip (already the scene's size, fps and length). The frame count and
   * size never change, so assembly timing is untouched. Unknown names are ignored; an empty list returns the clip as is.
   *   frame_step_12  stop-motion feel: each picture held for ~2.5 frames (12 pictures a second), then back to fps
   *   paper_grain    warm paper tone with a fine static grain
   *   halftone       comic print look: punchy colour, posterised tones and a dot-like grain
   *   film_grade     gentle contrast, cooler shadows, slight vignette
   *   scanlines      retro screen: dark every other line, a touch of saturation
   */
  async postFx(mp4: Buffer, fx: readonly string[], opts: { durationMs: number; width: number; height: number; fps: number }, signal: AbortSignal): Promise<Buffer> {
    const filters = fx.map((f) => POST_FX_FILTERS[f]?.(opts)).filter((f): f is string => !!f);
    if (!filters.length) return mp4;
    assertDims(opts.width, opts.height, opts.fps);
    const frames = this.clipFrames(opts.durationMs, opts.fps);
    // A frame-rate pass can end a frame short: hold the last frame, and -frames:v cuts to the exact count.
    const vf = [...filters, 'tpad=stop_mode=clone:stop_duration=0.5', `scale=${opts.width}:${opts.height}`, 'setsar=1', 'format=yuv420p'].join(',');
    return this.heavy(signal, Math.max(120_000, frames * 1000), () => TransientError('Style finishing timed out'), async (scope) => {
      const tmp = await makeTempDir(this.opts.workDir);
      try {
        await fsp.writeFile(path.join(tmp.dir, 'in.mp4'), mp4);
        await ffmpeg(
          ['-y', '-loglevel', 'error', '-i', 'in.mp4', '-an', '-vf', vf, '-frames:v', String(frames),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(opts.fps), '-g', String(opts.fps * 2),
            '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', 'fx.mp4'],
          { signal: scope.signal, cwd: tmp.dir },
        );
        return await fsp.readFile(path.join(tmp.dir, 'fx.mp4'));
      } finally {
        await tmp.cleanup();
      }
    });
  }

  // ---------------- captions and assembly ----------------

  /** ASS subtitles from word timings: short phrases, big bold text with outline, inside the platform safe area. */
  captionsAss(input: CaptionsInput): string {
    return buildCaptions(input);
  }

  /** Final assembly (docs/07 §9). Output duration = voice duration. */
  async assemble(
    input: { clips: Buffer[]; voiceWav: Buffer; captionsAss?: string | null; fonts?: { name: string; data: Buffer }[]; music?: 'calm' | 'upbeat' | 'cinematic' | 'lofi' | 'suspense' | 'ambient' | null; intro?: { clip: Buffer; ms: number } | null; outro?: { clip: Buffer; ms: number } | null; clipTrims?: ({ startS: number; endS: number } | null)[]; width: number; height: number; fps: number },
    signal: AbortSignal,
  ): Promise<{ mp4: Buffer; durationMs: number }> {
    assertDims(input.width, input.height, input.fps);
    return this.heavy(signal, 15 * 60_000, () => TransientError('Final assembly timed out'), (scope) => assembleVideo(input, this.opts.workDir, scope));
  }

  // ---------------- documents ----------------

  /**
   * docs/38 §3.9: a static HTML document → A4 PDF in the same locked-down Chromium (no network: inline CSS and data:
   * images only). Not on the heavy-job semaphore: a one-page document takes well under a second and a client waiting
   * for a PDF should not queue behind video renders.
   */
  async pdfFromHtml(html: string, opts: { timeoutMs?: number } = {}): Promise<Buffer> {
    const sb = await this.pool.load(html, 1240, 1754, opts.timeoutMs ?? 20_000);
    try {
      return Buffer.from(await sb.page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } }));
    } finally {
      await sb.close();
    }
  }

  // ---------------- inspection ----------------

  async probe(file: Buffer): Promise<Probe> {
    return this.withTempFile(file, 'probe', async (f) => ({ ...(await probeFile(f, this.shutdown.signal)), sizeBytes: file.length }));
  }

  /** Integrated loudness / true peak, black, silence (≥ 1.5 s at -45 dB), frozen (≥ 2 s). */
  async analyze(mp4: Buffer, signal: AbortSignal): Promise<Analysis> {
    return this.heavy(signal, 10 * 60_000, () => TransientError('Analysis timed out'), (scope) =>
      this.withTempFile(mp4, 'media', async (f) => analyzeFile(f, await probeFile(f, scope.signal), scope.signal)),
    );
  }

  /**
   * docs/27: measures a style reference (video or image) and cuts keyframe contact sheets. Rejects videos longer than
   * `maxVideoSeconds` (permanent: re-uploading the same file cannot help).
   */
  async measureReference(file: Buffer, kind: 'video' | 'image', opts: { maxVideoSeconds: number; maxKeyframes: number }, signal: AbortSignal): Promise<ReferenceResult> {
    return this.heavy(signal, 5 * 60_000, () => TransientError('Reference analysis timed out'), (scope) =>
      this.withTempFile(file, kind === 'video' ? 'reference' : 'reference-image', async (f) => {
        const info = await probeFile(f, scope.signal);
        if (kind === 'video') {
          if (!info.videoCodec || !info.width) throw PermanentError('This file has no video stream.');
          if (info.durationMs > opts.maxVideoSeconds * 1000 + 500) throw PermanentError(`Reference videos can be up to ${opts.maxVideoSeconds} seconds (this one is ${Math.round(info.durationMs / 1000)} s). Trim it and upload again.`);
        }
        return measureReference(f, kind, info, this.opts.workDir, opts.maxKeyframes, scope.signal);
      }),
    );
  }

  /** JPEG frame at atMs (for thumbnails), scaled to maxWidth. Works for MP4 and PNG/JPEG inputs. */
  async thumbnail(file: Buffer, opts: { atMs?: number; maxWidth?: number }): Promise<Buffer> {
    const still = isPng(file) || isJpeg(file);
    return this.withTempFile(file, still ? 'image' : 'media', (f) => this.thumbnailPath(f, { ...opts, still }));
  }

  /** {@link thumbnail} of a file on disk (`still`: the file is a PNG/JPEG, not a video). */
  async thumbnailPath(file: string, opts: { atMs?: number; maxWidth?: number; still?: boolean }): Promise<Buffer> {
    const maxW = Math.max(16, Math.round(opts.maxWidth ?? 540));
    const still = !!opts.still;
    const f = path.resolve(file);
    {
      const grab = async (atMs: number | null) => {
        const r = await ffmpeg(
          [
            ...(atMs !== null && !still ? ['-ss', (atMs / 1000).toFixed(3)] : []),
            '-loglevel', 'error', '-i', f, '-frames:v', '1',
            '-vf', `scale='min(iw,${maxW})':-2:flags=lanczos,format=yuvj420p`, '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', '-',
          ],
          { signal: this.shutdown.signal, stdout: true },
        );
        return r.stdout;
      };
      let jpg = await grab(Math.max(0, opts.atMs ?? 0));
      if (!jpg.length && !still) jpg = await grab(null); // past the end: fall back to the first frame
      if (!jpg.length) throw BadOutputError('Could not extract a frame for the thumbnail');
      return jpg;
    }
  }

  // ---------------- internals ----------------

  private clipFrames(durationMs: number, fps: number): number {
    if (!(durationMs > 0 && durationMs <= 10 * 60_000)) throw PermanentError(`durationMs must be in (0, 600000] (got ${durationMs})`);
    return frameCount(durationMs, fps);
  }

  private async stillToClip(png: Buffer, fps: number, frames: number, filter: string, signal: AbortSignal): Promise<Buffer> {
    if (!isPng(png) && !isJpeg(png)) throw PermanentError('The still must be a PNG or JPEG');
    return this.heavy(signal, Math.max(120_000, frames * 1000), () => TransientError('Clip encode timed out'), async (scope) => {
      const tmp = await makeTempDir(this.opts.workDir);
      try {
        const still = path.join(tmp.dir, isPng(png) ? 'still.png' : 'still.jpg');
        await fsp.writeFile(still, png);
        await ffmpeg(
          ['-y', '-loglevel', 'error', '-loop', '1', '-framerate', String(fps), '-i', still, '-vf', filter, '-frames:v', String(frames),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps * 2),
            '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', 'clip.mp4'],
          { signal: scope.signal, cwd: tmp.dir },
        );
        return await fsp.readFile(path.join(tmp.dir, 'clip.mp4'));
      } finally {
        await tmp.cleanup();
      }
    });
  }

  /**
   * Runs a heavy job: waits for a semaphore slot (abortable), then runs `fn` in a JobScope linked to the caller's
   * signal and the module shutdown, with a hard deadline that starts once the slot is acquired.
   */
  private async heavy<T>(signal: AbortSignal, timeoutMs: number, onTimeout: () => Error, fn: (scope: JobScope) => Promise<T>): Promise<T> {
    // CH-13: refuse new renders when the disk is almost full (retryable, so the step resumes once space is freed).
    const disk = await diskInfo(this.opts.workDir).catch(() => null);
    if (disk?.rendersPaused) {
      await purgeTemp(this.opts.workDir).catch(() => 0);
      throw TransientError(`Disk almost full (${disk.freePct}% free, minimum ${config.DISK_MIN_FREE_PCT}%): new renders are paused. Free some space; the step retries.`, 60_000);
    }
    const scope = new JobScope([signal, this.shutdown.signal]);
    let release: (() => void) | null = null;
    try {
      release = await this.sem.acquire(scope.signal);
      scope.deadline(timeoutMs, onTimeout);
      const result = await fn(scope);
      if (scope.signal.aborted) throw abortError(scope.signal);
      return result;
    } catch (e) {
      if (scope.signal.aborted) throw abortError(scope.signal);
      throw e;
    } finally {
      scope.dispose();
      release?.();
    }
  }

  private async withTempFile<T>(buf: Buffer, name: string, fn: (file: string) => Promise<T>): Promise<T> {
    const tmp = await makeTempDir(this.opts.workDir);
    try {
      const f = path.join(tmp.dir, name);
      await fsp.writeFile(f, buf);
      return await fn(f);
    } finally {
      await tmp.cleanup();
    }
  }

  private checkpointDirName(key: string): string {
    const k = safeKey(key);
    return k === 'tmp' ? safeKey(`${key}#`) : k;
  }

  /**
   * Removes what crashed or killed jobs left behind (docs/29 §7 V1): temp dirs older than RENDER_TEMP_TTL_MIN that no
   * job of this process holds, and Motion checkpoints older than RENDER_CHECKPOINT_TTL_H. Runs at startup and on a
   * timer. Returns how many dirs it removed.
   */
  async sweep(): Promise<number> {
    const now = Date.now();
    const checkpointCutoff = now - this.opts.checkpointTtlH * 3_600_000;
    const tempCutoff = now - this.opts.tempTtlMs;
    const root = this.opts.workDir;
    let removed = 0;
    const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const temp = e.name === 'tmp';
      const dirs = temp ? (await fsp.readdir(path.join(root, 'tmp')).catch(() => [])).map((d) => path.join(root, 'tmp', d)) : [path.join(root, e.name)];
      for (const d of dirs) {
        if (temp && isLiveTemp(d)) continue;
        const st = await fsp.stat(d).catch(() => null);
        if (!st || st.mtimeMs >= (temp ? tempCutoff : checkpointCutoff)) continue;
        await fsp.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).then(() => removed++, () => {});
      }
    }
    this.sweeps.runs++;
    this.sweeps.removed += removed;
    if (removed) logger.info({ removed, root }, 'render: swept abandoned temp files');
    return removed;
  }
}
