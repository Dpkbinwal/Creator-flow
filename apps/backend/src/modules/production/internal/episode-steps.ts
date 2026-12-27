// docs/39 Audio Mode: the edit and QC steps of an audio project's run. The voice step (unchanged) has spoken every
// line in its host's voice; here the episode is mixed with its music bed, mastered for podcast apps (MP3 with chapters),
// rendered as a 16:9 waveform video (the master version the client approves) and checked.
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { writeFile } from 'fs/promises';
import {
  DEFAULT_CAPTION_STYLE, EPISODE_LUFS, EPISODE_TRUE_PEAK, episodeShowNotes, formatSize, PermanentError, QC_UNCHECKED_ALWAYS, speakerBreaks, storyStamp, voiceLines,
  type CaptionStyle, type EpisodeHost, type EpisodeSegment, type MusicTrack, type QcCheck, type SpokenScene,
} from '@cf/shared';
import { config } from '../../../platform/config';
import { brandFont } from '../../../platform/fonts';
import { PrismaService } from '../../../platform/platform.module';
import { GateRequired, type NodeRequest, type NodeResult, type UsageCall } from '../../ai-gateway/public';
import { ApprovalService } from '../../approval/public';
import { MediaService } from '../../media/public';
import { contrast, RenderService, waveBand, type WordTiming } from '../../render/public';

const FREE: Omit<UsageCall, 'latencyMs'> = { providerId: 'internal', model: 'local-render', costUsd: 0, units: { calls: 1 }, holdId: null, notes: [], simulated: false };
const DEFAULT_PALETTE = { bg: '#14141a', fg: '#f5f3ee', accent: '#7c6cf0' };
/** Music alone before the first word and after the last (none without a bed). */
const INTRO_MS = 3000;
const OUTRO_MS = 4000;
/** The waveform video is mostly a still: a lower frame rate keeps a 15-minute render short. */
const WAVE_FPS = 15;
const BEDS = new Set(['calm', 'upbeat', 'cinematic', 'lofi', 'suspense']);

type Scene = SpokenScene & { segmentNo?: number };
export interface EpisodeEditOutput {
  mediaVersionId: string; renderAssetId: string; mp3AssetId: string; captionsAssetId: string | null; durationMs: number; voiceMs: number; introMs: number; outroMs: number;
  chapters: { title: string; startMs: number }[]; lufs: number | null; truePeak: number | null; music: MusicTrack | 'none'; voiceTrackId: string; scriptVersion: number;
  format: '16x9'; formats: ['16x9']; width: number; height: number; fps: number; sha256: string; expectedSpeechMs: number;
}

@Injectable()
export class EpisodeSteps {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly render: RenderService,
    private readonly approvals: ApprovalService,
  ) {}

  /** True when the run's project is an audio episode (its edit and QC steps are these). */
  async isEpisode(runId: string): Promise<boolean> {
    const run = await this.prisma.workflowRun.findUnique({ where: { id: runId }, select: { projectId: true } });
    if (!run) return false;
    const project = await this.prisma.project.findUnique({ where: { id: run.projectId }, select: { kind: true } });
    return project?.kind === 'audio';
  }

  private result(data: Record<string, unknown>, calls: UsageCall[], persist?: NodeResult['persist']): NodeResult {
    const main = calls[0]!;
    return {
      data, calls, persist, providerId: main.providerId, model: main.model, costUsd: 0, latencyMs: calls.reduce((s, c) => s + c.latencyMs, 0), units: main.units, holdId: null,
      notes: calls.flatMap((c) => c.notes), simulated: calls.some((c) => c.simulated),
    };
  }

  // ───────────────────────── edit: mix, master, MP3, waveform video ─────────────────────────

  async edit(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    const t0 = Date.now();
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    const step = await this.prisma.workflowStep.findUniqueOrThrow({ where: { id: req.stepId }, select: { regen: true } });
    const sourceKey = `${req.stepId}:r${step.regen}`;
    const episode = await this.prisma.episode.findUnique({ where: { projectId: run.projectId } });
    if (!episode) throw PermanentError('This audio project has no episode. Create it from Audio → New episode.');
    const track = await this.prisma.voiceTrack.findFirst({ where: { videoId: run.videoId }, orderBy: { version: 'desc' } });
    if (!track) throw PermanentError('There is no voice track yet. Run the Voice step first.');
    const script = await this.prisma.script.findUniqueOrThrow({ where: { id: track.scriptId }, select: { scenes: true, version: true, estDurationMs: true } });
    const scenes = script.scenes as unknown as Scene[];
    const words = (JSON.parse((await this.media.getBuffer(track.timingsAssetId)).toString('utf8')) as { words: WordTiming[] }).words;
    const hosts = episode.hosts as unknown as EpisodeHost[];
    const segments = episode.segments as unknown as EpisodeSegment[];
    const video = await this.prisma.video.findUniqueOrThrow({ where: { id: run.videoId }, select: { music: true } });
    const music = (video.music ?? episode.music) as MusicTrack | 'none';
    const bed = BEDS.has(music) ? (music as Exclude<MusicTrack, 'none'>) : null;
    const introMs = bed ? INTRO_MS : 500;
    const outroMs = bed ? OUTRO_MS : 800;

    // Where each line is spoken (from the word timings), then where each segment starts on the final timeline.
    const lines = voiceLines(scenes.map((s) => s.text), words, track.durationMs);
    const chapters: { title: string; startMs: number }[] = [];
    scenes.forEach((s, k) => {
      const no = s.segmentNo ?? 1;
      if (chapters.length && (scenes[k - 1]?.segmentNo ?? 1) === no) return;
      const title = segments.find((x) => x.segmentNo === no)?.title ?? `Part ${chapters.length + 1}`;
      chapters.push({ title, startMs: chapters.length ? Math.round((lines[k]?.startMs ?? 0) + introMs) : 0 });
    });

    // Brand: card colours, caption look and font.
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: run.projectId }, include: { client: { include: { brandKit: true } } } });
    const colors = (project.client.brandKit?.colors ?? {}) as Record<string, string>;
    const palette = { bg: colors.background ?? colors.bg ?? DEFAULT_PALETTE.bg, fg: colors.text ?? colors.fg ?? DEFAULT_PALETTE.fg, accent: colors.primary ?? colors.accent ?? DEFAULT_PALETTE.accent };
    const font = brandFont((project.client.brandKit?.fonts as { heading?: string } | null)?.heading);
    const textOk = colors.text && contrast(colors.text, '#000000') >= 4.5;
    const caption = { primary: textOk ? colors.text! : '#FFFFFF', outline: '#000000', highlight: colors.primary ?? colors.accent, ...(font ? { font: font.family } : {}) };
    const captionStyle = (project.client.brandKit?.captionStyle as CaptionStyle | null) ?? DEFAULT_CAPTION_STYLE;
    const { width, height } = formatSize('16x9', config.RENDER_WIDTH, config.RENDER_HEIGHT);
    const fps = Math.min(WAVE_FPS, config.RENDER_FPS);
    const meta = { workspaceId: run.workspaceId, projectId: run.projectId, videoId: run.videoId, runId: run.id };
    const introS = introMs / 1000;
    const totalGuess = introMs + track.durationMs + outroMs;
    const captions = this.render.captionsAss({
      words: words.map((w) => ({ ...w, s: w.s + introS, e: w.e + introS })), width, height, durationMs: totalGuess, ...caption, style: captionStyle,
      breaks: speakerBreaks(scenes, words, track.durationMs).map((b) => b + introS),
    });
    const host = new Map(hosts.map((h) => [h.id, h] as const));
    const speakers = this.render.speakersAss(lines.map((l, k) => {
      const h = host.get(scenes[k]?.speaker ?? '') ?? hosts[0]!;
      return { name: h.name, role: h.role, startMs: l.startMs + introMs, endMs: l.endMs + introMs };
    }), { width, height, accent: palette.accent, ...(font ? { font: font.family } : {}) });

    const made = await this.render.withWorkDir(async (dir) => {
      const at = (n: string) => `${dir}/${n}`;
      await this.media.downloadToFile(track.audioAssetId, at('voice.wav'));
      const card = await this.render.episodeCard({ title: episode.title, show: project.client.name, hosts: hosts.map((h) => h.name), width, height, palette, ...(font ? { font: font.family } : {}) }, signal);
      await writeFile(at('cover.png'), card);
      const mastered = await this.render.masterEpisode({
        voice: at('voice.wav'), music: bed, introMs, outroMs, chapters, cover: at('cover.png'),
        tags: { title: episode.title, artist: hosts.map((h) => h.name).join(', '), album: project.client.name, comment: episode.summary, language: episode.language },
      }, { wav: at('master.wav'), mp3: at('episode.mp3') }, signal);
      let lastWrite = 0;
      const onProgress = (f: number) => {
        if (Date.now() - lastWrite < 2000 && f < 1) return;
        lastWrite = Date.now();
        void this.prisma.workflowStep.updateMany({ where: { id: req.stepId, status: 'running' }, data: { progress: Math.round(f * 1000) / 1000 } }).catch(() => {});
      };
      const wave = waveBand(height);
      await this.render.waveformVideo({
        audio: at('master.wav'), cover: at('cover.png'), captionsAss: captions, speakersAss: speakers, fonts: font ? [{ name: font.file, data: font.data }] : [],
        width, height, fps, wave: { color: `0x${palette.accent.replace('#', '').slice(0, 6)}`, top: wave.top, height: wave.height }, onProgress,
      }, at('final.mp4'), signal);
      const probe = await this.render.probePath(at('final.mp4'));
      const mp3 = await this.media.putFile({ ...meta, kind: 'render', file: at('episode.mp3'), mime: 'audio/mpeg', durationMs: mastered.durationMs, providerId: 'ffmpeg-episode', idempotencyKey: `${sourceKey}:mp3` });
      const mp4 = await this.media.putFile({ ...meta, kind: 'render', file: at('final.mp4'), mime: 'video/mp4', durationMs: probe.durationMs, providerId: 'ffmpeg-waveform', idempotencyKey: `${sourceKey}:render` });
      const jpg = await this.render.thumbnailPath(at('final.mp4'), { atMs: Math.min(introMs + 4000, probe.durationMs / 2), maxWidth: 360 });
      const thumb = await this.media.put({ ...meta, kind: 'thumbnail', body: jpg, mime: 'image/jpeg', idempotencyKey: `${sourceKey}:thumb` });
      return { mastered, probe, mp3, mp4, thumb };
    });
    const captionsAsset = await this.media.put({ ...meta, kind: 'timings', body: Buffer.from(captions, 'utf8'), mime: 'text/x-ssa', idempotencyKey: `${sourceKey}:captions` });
    const { mastered, probe, mp3, mp4, thumb } = made;
    const versionId = randomUUID();
    const out: EpisodeEditOutput = {
      mediaVersionId: versionId, renderAssetId: mp4.id, mp3AssetId: mp3.id, captionsAssetId: captionsAsset.id, durationMs: mastered.durationMs, voiceMs: mastered.voiceMs, introMs, outroMs,
      chapters, lufs: mastered.lufs, truePeak: mastered.truePeak, music, voiceTrackId: track.id, scriptVersion: script.version, format: '16x9', formats: ['16x9'],
      width: probe.width, height: probe.height, fps: probe.fps, sha256: mp4.sha256, expectedSpeechMs: script.estDurationMs,
    };
    const showNotes = episodeShowNotes(episode.summary, hosts, chapters);
    return this.result(
      { ...out, showNotes },
      [{ ...FREE, providerId: 'ffmpeg-episode', model: 'loudnorm+libmp3lame+showwaves', units: { seconds: Math.round(mastered.durationMs / 100) / 10 }, latencyMs: Date.now() - t0,
        notes: [`Episode ${storyStamp(mastered.durationMs)}, ${chapters.length} chapters, ${mastered.lufs?.toFixed(1) ?? '?'} LUFS${bed ? `, ${bed} music bed` : ', voice only'}`] }],
      async (tx) => {
        if (await tx.mediaVersion.findUnique({ where: { sourceKey } })) return;
        const v = (await tx.mediaVersion.aggregate({ where: { videoId: run.videoId, master: true }, _max: { version: true } }))._max.version ?? 0;
        await this.approvals.voidForNewVersion(tx, run.videoId, versionId);
        await tx.mediaVersion.create({
          data: { id: versionId, workspaceId: run.workspaceId, projectId: run.projectId, videoId: run.videoId, runId: run.id, version: v + 1, format: '16x9', master: true, assetId: mp4.id, thumbAssetId: thumb.id, sha256: mp4.sha256, durationMs: probe.durationMs, width: probe.width, height: probe.height, fps: Math.round(probe.fps), sizeBytes: probe.sizeBytes, sourceKey },
        });
        const master = { mediaVersionId: versionId, version: v + 1, mp3AssetId: mp3.id, durationMs: mastered.durationMs, lufs: mastered.lufs, truePeak: mastered.truePeak, music, chapters, showNotes, scriptVersion: script.version };
        await tx.episode.update({ where: { id: episode.id }, data: { master: master as unknown as Prisma.InputJsonValue } });
        // The download names: "<episode title>.mp3" / ".mp4".
        const base = episode.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, ' ').slice(0, 80) || 'episode';
        await tx.mediaAsset.update({ where: { id: mp3.id }, data: { name: `${base}.mp3` } });
        await tx.mediaAsset.update({ where: { id: mp4.id }, data: { name: `${base}.mp4` } });
      },
    );
  }

  // ───────────────────────── QC on the MP3 ─────────────────────────

  async qc(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    const t0 = Date.now();
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    const editStep = await this.prisma.workflowStep.findFirst({ where: { runId: run.id, node: 'edit', status: 'succeeded' }, select: { outputId: true } });
    const out = editStep?.outputId ? ((await this.prisma.stepOutput.findUnique({ where: { id: editStep.outputId } }))?.data as unknown as EpisodeEditOutput | null) : null;
    const version = out?.mediaVersionId ? await this.prisma.mediaVersion.findUnique({ where: { id: out.mediaVersionId } }) : null;
    if (!out || !version) throw PermanentError('There is no mastered episode to check. Run Auto edit & render first.');
    const { probe, analysis, chapterCount } = await this.render.withWorkDir(async (dir) => {
      const file = `${dir}/episode.mp3`;
      await this.media.downloadToFile(out.mp3AssetId, file);
      const probe = await this.render.probePath(file);
      const analysis = await this.render.analyzePath(file, signal);
      return { probe, analysis, chapterCount: await this.render.chapterCount(file, signal) };
    });
    const report = episodeQc({ probe, analysis, out, chapterCount, segments: out.chapters.length });
    const unchecked = [...QC_UNCHECKED_ALWAYS, 'Pictures and captions in the waveform video (the sound is what was checked)'];
    const calls: UsageCall[] = [{ ...FREE, providerId: 'ffmpeg-qc', model: 'ffprobe+ebur128', latencyMs: Date.now() - t0, notes: report.checks.filter((c) => c.result === 'warn').map((c) => `QC warning: ${c.label} (${c.detail})`) }];
    const reportId = randomUUID();
    const persist = async (tx: Prisma.TransactionClient) => {
      const existing = await tx.qcReport.findUnique({ where: { mediaVersionId: version.id } });
      if (existing?.overriddenAt) return;
      const data = { overall: report.overall, checks: report.checks as unknown as Prisma.InputJsonValue, unchecked: unchecked as unknown as Prisma.InputJsonValue };
      if (existing) await tx.qcReport.update({ where: { id: existing.id }, data });
      else await tx.qcReport.create({ data: { id: reportId, workspaceId: run.workspaceId, mediaVersionId: version.id, ...data } });
      await tx.mediaVersion.update({ where: { id: version.id }, data: { qcStatus: report.overall } });
    };
    const result = this.result({ overall: report.overall, mediaVersionId: version.id, reportId, checks: report.checks, unchecked }, calls, persist);
    if (report.overall === 'fail') {
      const failed = report.checks.filter((x) => x.result === 'fail').map((x) => `${x.label}: ${x.detail}`).join('; ');
      throw new GateRequired('qc_review', `Quality control failed: ${failed}. Override with a reason, or fix and produce again.`, result);
    }
    return result;
  }
}

/** docs/39 §5: the episode checks (loudness, true peak, dead air, length, voice, chapters). */
export function episodeQc(i: {
  probe: { durationMs: number; audioCodec?: string | null }; analysis: { lufs: number | null; truePeak: number | null; silences: { start: number; end: number }[] };
  out: Pick<EpisodeEditOutput, 'introMs' | 'outroMs' | 'voiceMs' | 'expectedSpeechMs'>; chapterCount: number; segments: number;
}): { overall: 'pass' | 'warn' | 'fail'; checks: QcCheck[] } {
  const checks: QcCheck[] = [];
  const add = (id: string, label: string, result: QcCheck['result'], detail: string) => checks.push({ id, label, result, detail });
  const { lufs, truePeak } = i.analysis;
  if (lufs === null) add('loudness', 'Loudness', 'fail', 'The episode is silent or could not be measured.');
  else {
    const off = Math.abs(lufs - EPISODE_LUFS);
    add('loudness', 'Loudness', off <= 1 ? 'pass' : off <= 2 ? 'warn' : 'fail', `${lufs.toFixed(1)} LUFS (podcast target ${EPISODE_LUFS} ±1).`);
  }
  if (truePeak === null) add('true_peak', 'True peak', 'warn', 'Could not be measured.');
  else add('true_peak', 'True peak', truePeak <= EPISODE_TRUE_PEAK ? 'pass' : truePeak <= 0 ? 'warn' : 'fail', `${truePeak.toFixed(1)} dBTP (at most ${EPISODE_TRUE_PEAK}; above 0 clips).`);
  // Dead air inside the speech (the music intro and outro tail are not counted).
  const from = i.out.introMs / 1000, to = (i.out.introMs + i.out.voiceMs) / 1000;
  const gaps = i.analysis.silences.map((s) => ({ start: Math.max(s.start, from), end: Math.min(s.end, to) })).filter((s) => s.end - s.start >= 3);
  const longest = gaps.reduce((m, s) => Math.max(m, s.end - s.start), 0);
  add('dead_air', 'Dead air', longest >= 8 ? 'fail' : gaps.length ? 'warn' : 'pass', gaps.length ? `${gaps.length} silence${gaps.length === 1 ? '' : 's'} of 3 s or more (longest ${longest.toFixed(1)} s at ${storyStamp(gaps[0]!.start * 1000)}).` : 'No silence of 3 s or more while people speak.');
  const expected = i.out.expectedSpeechMs;
  const ratio = expected > 0 ? i.out.voiceMs / expected : 1;
  add('length', 'Length', ratio >= 0.75 && ratio <= 1.25 ? 'pass' : 'warn', `${storyStamp(i.out.voiceMs)} of speech (the lines suggested ${storyStamp(expected)}).`);
  add('voice', 'Voice', i.out.voiceMs > 1000 && i.probe.audioCodec ? 'pass' : 'fail', i.out.voiceMs > 1000 ? 'The voice track is there.' : 'The voice track is missing or empty.');
  add('chapters', 'Chapters', i.chapterCount === i.segments ? 'pass' : 'warn', `${i.chapterCount} chapter${i.chapterCount === 1 ? '' : 's'} in the MP3 for ${i.segments} segment${i.segments === 1 ? '' : 's'}.`);
  const overall = checks.some((c) => c.result === 'fail') ? 'fail' : checks.some((c) => c.result === 'warn') ? 'warn' : 'pass';
  return { overall, checks };
}
