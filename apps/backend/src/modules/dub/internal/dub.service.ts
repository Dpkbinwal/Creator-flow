import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type DubJob, type MediaVersion, type Scene, type Script, type Storyboard } from '@prisma/client';
import type { z } from 'zod';
import {
  CreateDubsBody, DUB_RUN_NODES, dubCredits, dubLanguage, languageDef, VOICES,
  type CreateDubsResult, type DubFitLine, type DubListItem, type DubPublishAs, type DubSourceView, type DubStatus, type DubsView,
  type DubView, type DubVoiceMode, type ScriptLanguage,
} from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { QueueService } from '../../../platform/queues';
import { resolveVideo, videoTitle, type VideoScope } from '../../../platform/videos';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { ContentService } from '../../content/public';
import { MediaService } from '../../media/public';
import { RunsService } from '../../orchestration/public';
import { VideosService } from '../../workspace/public';
import { DubAi } from './ai';
import { backPrompt, DRIFT_MIN, driftScore, fits, maxCharsFor, ratioOf, shortenPrompt, translatePrompt, type Item } from './prompts';

type CreateBody = z.output<typeof CreateDubsBody>;
type ProcessJob = { a: AuthContext; dubId: string };
type SrcScene = { sceneNo?: number; text: string; caption: string; assetId?: string | null };

export const PROCESS_JOB = 'dub.process';
/** A dub still translating/starting after this long lost its worker; it may be retried. */
export const DUB_STALE_MS = 3 * 60_000;
const FINAL_STATUSES = ['approved', 'scheduled', 'published'];
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a dub is translated from: the source video, its approved render, the script that render spoke and its storyboard. */
interface SourceCtx { scope: VideoScope; version: MediaVersion; script: Script; storyboard: Storyboard & { scenes: Scene[] }; tone: string | null }
/** The checked translation: the script fields, the captions (by original text) and the fit report. */
interface Translated { title: string; hook: string; body: string; cta: string; scenes: { text: string; caption: string; assetId?: string | null }[]; captions: Map<string, string>; fit: DubFitLine[]; providerId: string }

/**
 * docs/38 §3.4 Dub studio. A dub request makes one dub_jobs row per language and queues it; the worker translates the
 * approved script (fit + back-translation check), creates the derived video (same project, language and a native voice
 * set), saves the translated script, copies the storyboard with the source's scene clips bound as library assets, and
 * starts a run from the voice (DUB_RUN_NODES). No AI call is made in the request.
 */
@Injectable()
export class DubService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: InteractiveJobs,
    private readonly queues: QueueService,
    private readonly ai: DubAi,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly videos: VideosService,
    private readonly content: ContentService,
    private readonly runs: RunsService,
  ) {}

  onModuleInit() {
    this.jobs.register<ProcessJob>(PROCESS_JOB, (d) => this.process(d.a, d.dubId));
  }

  /** Queued on the interactive lane without waiting: the page polls the dub's status. */
  private async enqueue(a: AuthContext, dubId: string) {
    await this.queues.queue('interactive').add(PROCESS_JOB, { a, dubId } satisfies ProcessJob, { attempts: 1, removeOnComplete: { age: 300 }, removeOnFail: { age: 3600 } });
  }

  // ───────────────────────── source ─────────────────────────

  private async consent(workspaceId: string) {
    return (await this.prisma.tenant(workspaceId).voiceConsent.count({ where: { revokedAt: null } })) > 0;
  }

  /** The newest master render the client approved; else, for a video that is final (approved/scheduled/published), its newest master. */
  private async dubbableVersion(a: AuthContext, videoId: string, status: string): Promise<{ v: MediaVersion; basis: 'approved' | 'final' } | null> {
    const db = this.prisma.tenant(a.workspaceId);
    const approved = await db.mediaVersion.findFirst({ where: { videoId, master: true, approvals: { some: { status: 'approved' } } }, orderBy: { version: 'desc' } });
    if (approved) return { v: approved, basis: 'approved' };
    if (!FINAL_STATUSES.includes(status)) return null;
    const last = await db.mediaVersion.findFirst({ where: { videoId, master: true }, orderBy: { version: 'desc' } });
    return last ? { v: last, basis: 'final' } : null;
  }

  async source(a: AuthContext, videoId: string): Promise<DubSourceView> {
    const scope = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    const { project, video, settings } = scope;
    const db = this.prisma.tenant(a.workspaceId);
    const [found, sameVoiceAllowed, parent] = await Promise.all([
      this.dubbableVersion(a, video.id, video.status),
      this.consent(a.workspaceId),
      db.dubJob.findFirst({ where: { targetVideoId: video.id }, select: { sourceVideoId: true, language: true } }),
    ]);
    let dubOf: DubSourceView['dubOf'] = null;
    if (parent) {
      const sv = await db.video.findFirst({ where: { id: parent.sourceVideoId }, select: { title: true, seq: true } });
      dubOf = { sourceVideoId: parent.sourceVideoId, sourceTitle: sv ? videoTitle(project, sv) : 'the original video', language: parent.language };
    }
    const blocked = dubOf ? 'This video is a dub. Dub the original video instead, so each language is translated from the source.'
      : !found ? 'Dub a video once its client has approved a render (or it is final). Send this one for review first.'
      : null;
    return {
      videoId: video.id, projectId: project.id, title: settings.title, language: settings.language, languageLabel: languageDef(settings.language).label,
      version: found ? { id: found.v.id, version: found.v.version, durationMs: found.v.durationMs, thumbUrl: found.v.thumbAssetId ? this.media.fileUrl(found.v.thumbAssetId) : null, basis: found.basis } : null,
      blocked, sameVoiceAllowed, dubOf,
    };
  }

  async forVideo(a: AuthContext, videoId: string): Promise<DubsView> {
    Policy.assert(a, 'dub.read');
    const source = await this.source(a, videoId);
    const rows = await this.prisma.tenant(a.workspaceId).dubJob.findMany({ where: { sourceVideoId: source.videoId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    return { source, items: await this.views(a, rows) };
  }

  // ───────────────────────── create ─────────────────────────

  async create(a: AuthContext, videoId: string, body: CreateBody): Promise<CreateDubsResult> {
    Policy.assert(a, 'dub.make');
    const src = await this.source(a, videoId);
    const { project } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (project.status === 'archived') throw Errors.conflict('This project is archived.');
    if (src.dubOf) throw Errors.conflict(src.blocked!);
    if (!src.version) throw new AppError(409, 'DUB_SOURCE_NOT_APPROVED', src.blocked ?? 'This video has no approved render to dub yet.');
    if (body.voiceMode === 'same' && !src.sameVoiceAllowed) {
      throw new AppError(403, 'VOICE_CONSENT_REQUIRED', 'The same voice needs the speaker\'s recorded consent, kept with the own-voice upload. Choose the native stock voice, or add the consent first.');
    }
    const languages = [...new Set(body.languages.map((l) => l.toLowerCase()))];
    for (const l of languages) {
      const def = dubLanguage(l);
      if (!def) throw new AppError(422, 'LANGUAGE_UNSUPPORTED', `"${l}" is not a language Dub studio knows.`, { language: l });
      if (!def.available) throw new AppError(422, 'LANGUAGE_UNSUPPORTED', `${def.label}: ${def.reason?.toLowerCase() ?? 'not available yet'}.`, { language: l });
      if (l === src.language) throw new AppError(422, 'LANGUAGE_UNSUPPORTED', `The video is already in ${def.label}.`, { language: l });
    }
    const db = this.prisma.tenant(a.workspaceId);
    // One live dub per language: a failed one is retried, not asked for again; a cancelled dub video frees its language.
    const existing = await db.dubJob.findMany({ where: { sourceVideoId: src.videoId, language: { in: languages } }, select: { language: true, status: true, targetVideoId: true } });
    const targets = existing.map((e) => e.targetVideoId).filter((x): x is string => !!x);
    const cancelled = new Set((targets.length ? await db.video.findMany({ where: { id: { in: targets }, status: { in: ['cancelled', 'skipped'] } }, select: { id: true } }) : []).map((v) => v.id));
    const taken = existing.filter((e) => !(e.targetVideoId && cancelled.has(e.targetVideoId)));
    if (taken.length) {
      const names = [...new Set(taken.map((e) => dubLanguage(e.language)?.label ?? e.language))].join(', ');
      throw Errors.conflict(`${names} ${taken.length > 1 ? 'have' : 'has'} a dub already. Open it below${taken.some((e) => e.status === 'failed') ? ', or retry it' : ''}.`, { languages: taken.map((e) => e.language) });
    }
    const credits = dubCredits(body.voiceMode as DubVoiceMode);
    const rows = await this.prisma.$transaction((tx) => Promise.all(languages.map((language) => tx.dubJob.create({
      data: {
        workspaceId: a.workspaceId, projectId: src.projectId, sourceVideoId: src.videoId, sourceMediaVersionId: src.version!.id, language,
        voiceMode: body.voiceMode, translateOnScreen: body.translateOnScreen, publishAs: body.publishAs, costCredits: credits, createdBy: a.userId,
      },
    }))));
    await this.audit.record({
      workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'dub.create', targetType: 'project', targetId: src.projectId,
      after: { videoId: src.videoId, mediaVersionId: src.version.id, languages, voiceMode: body.voiceMode, translateOnScreen: body.translateOnScreen, publishAs: body.publishAs, dubIds: rows.map((r) => r.id) }, ip: a.ip,
    });
    for (const r of rows) await this.enqueue(a, r.id);
    return { items: await this.views(a, rows) };
  }

  // ───────────────────────── read / retry ─────────────────────────

  private async job(a: AuthContext, id: string) {
    const j = await this.prisma.tenant(a.workspaceId).dubJob.findFirst({ where: { id } });
    if (!j) throw Errors.notFound('Dub');
    return j;
  }

  async get(a: AuthContext, id: string): Promise<DubView> {
    Policy.assert(a, 'dub.read');
    return (await this.views(a, [await this.job(a, id)]))[0]!;
  }

  async list(a: AuthContext): Promise<{ items: DubListItem[] }> {
    Policy.assert(a, 'dub.read');
    const db = this.prisma.tenant(a.workspaceId);
    const rows = await db.dubJob.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    const views = await this.views(a, rows);
    const sources = rows.length ? await db.video.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.sourceVideoId))] } }, select: { id: true, title: true, seq: true, projectId: true, clientId: true } }) : [];
    const projects = new Map((sources.length ? await db.project.findMany({ where: { id: { in: [...new Set(sources.map((s) => s.projectId))] } }, select: { id: true, title: true } }) : []).map((p) => [p.id, p]));
    const clients = new Map((sources.length ? await db.client.findMany({ where: { id: { in: [...new Set(sources.map((s) => s.clientId))] } }, select: { id: true, name: true } }) : []).map((c) => [c.id, c.name]));
    const byId = new Map(sources.map((s) => [s.id, s]));
    return {
      items: views.map((v) => {
        const s = byId.get(v.sourceVideoId);
        const p = s ? projects.get(s.projectId) : undefined;
        return { ...v, sourceTitle: s && p ? videoTitle(p, s) : 'Video', clientName: (s && clients.get(s.clientId)) ?? 'Client' };
      }),
    };
  }

  /** Again after a failure, a lost worker, or a run that failed (a new run from the voice; the video and script stay). */
  async retry(a: AuthContext, id: string): Promise<DubView> {
    Policy.assert(a, 'dub.make');
    const j = await this.job(a, id);
    const stale = ['queued', 'translating', 'starting'].includes(j.status) && Date.now() - j.updatedAt.getTime() > DUB_STALE_MS;
    const run = j.runId ? await this.prisma.tenant(a.workspaceId).workflowRun.findFirst({ where: { id: j.runId }, select: { status: true } }) : null;
    const runFailed = j.status === 'producing' && (!run || run.status === 'failed' || run.status === 'cancelled');
    if (j.status !== 'failed' && !stale && !runFailed) throw Errors.conflict(j.status === 'producing' ? 'This dub is being made now. Retry once its run fails.' : 'This dub is being prepared now.');
    const next = await this.prisma.dubJob.update({ where: { id: j.id }, data: { status: 'queued', error: null, ...(runFailed || (run && ['failed', 'cancelled'].includes(run.status)) ? { runId: null } : {}) } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'dub.retry', targetType: 'project', targetId: j.projectId, after: { dubId: j.id, language: j.language, was: j.status }, ip: a.ip });
    await this.enqueue(a, j.id);
    return (await this.views(a, [next]))[0]!;
  }

  // ───────────────────────── the job (worker) ─────────────────────────

  private set(id: string, data: Prisma.DubJobUpdateInput) {
    return this.prisma.dubJob.update({ where: { id }, data });
  }

  /** Never throws: a failure is written on the dub as a sentence the person can act on. */
  async process(a: AuthContext, dubId: string): Promise<{ status: string }> {
    const stale = new Date(Date.now() - DUB_STALE_MS);
    const claimed = await this.prisma.dubJob.updateMany({
      where: { id: dubId, workspaceId: a.workspaceId, OR: [{ status: 'queued' }, { status: { in: ['translating', 'starting'] }, updatedAt: { lt: stale } }] },
      data: { status: 'translating', error: null },
    });
    if (!claimed.count) return { status: 'skipped' };
    const job = await this.prisma.dubJob.findUniqueOrThrow({ where: { id: dubId } });
    const label = languageDef(job.language).label;
    try {
      const src = await this.sourceCtx(a, job);
      const db = this.prisma.tenant(a.workspaceId);
      let targetId = job.targetVideoId;
      if (targetId && !(await db.video.findFirst({ where: { id: targetId, status: { notIn: ['cancelled', 'skipped'] } }, select: { id: true } }))) targetId = null;
      const hasScript = targetId ? !!(await db.script.findFirst({ where: { videoId: targetId, language: job.language }, select: { id: true } })) : false;
      const hasBoard = targetId ? !!(await db.storyboard.findFirst({ where: { videoId: targetId }, select: { id: true } })) : false;

      let plan: Translated | null = null;
      if (!hasScript || !hasBoard) {
        plan = await this.translate(a, job, src);
        await this.set(job.id, { fitReport: plan.fit as unknown as Prisma.InputJsonValue, flagged: plan.fit.filter((l) => l.flag).length, providerId: plan.providerId });
      }
      await this.set(job.id, { status: 'starting' });

      const voice = this.voiceFor(job.language, src.scope.video.voice ?? src.scope.settings.voice, job.voiceMode as DubVoiceMode);
      if (!targetId) {
        const { video, settings } = src.scope;
        const made = await this.videos.create(a, src.scope.project.id, {
          title: clip(`${settings.title} · ${label}`, 200), ...(settings.topic ? { topic: settings.topic } : {}),
          targetSeconds: settings.targetSeconds, videoMode: settings.videoMode, language: job.language as ScriptLanguage, voice,
          ...(video.voiceSpeed !== null ? { voiceSpeed: Number(video.voiceSpeed) } : {}),
          ...(video.music ? { music: video.music as never } : {}), ...(video.captionStyle ? { captionStyle: video.captionStyle as never } : {}),
          ...(Array.isArray(video.sceneTrims) && video.sceneTrims.length ? { sceneTrims: video.sceneTrims as never } : {}),
          ...(video.platforms.length ? { platforms: video.platforms as never } : {}),
        });
        targetId = made.id;
        await this.set(job.id, { targetVideoId: targetId, voice });
      }

      let script = await db.script.findFirst({ where: { videoId: targetId, language: job.language }, orderBy: { version: 'desc' } });
      if (!script) {
        await this.content.saveScript(a, { videoId: targetId }, {
          language: job.language as ScriptLanguage, basedOnVersion: 0, title: plan!.title, hook: plan!.hook, body: plan!.body, cta: plan!.cta, scenes: plan!.scenes,
        });
        script = await db.script.findFirstOrThrow({ where: { videoId: targetId, language: job.language }, orderBy: { version: 'desc' } });
      }
      if (!hasBoard) {
        await this.copyStoryboard(a, job, src, targetId, script.id, plan!);
      }

      let runId = job.runId;
      if (!runId) {
        try {
          runId = (await this.runs.start(a, { videoId: targetId }, { templateKey: 'custom', nodes: [...DUB_RUN_NODES] })).runId;
        } catch (e) {
          // The video, script and storyboard exist; Retry starts the run once the cause is fixed (e.g. the plan limit).
          throw new AppError(409, 'CONFLICT', `The ${label} video and script are ready, but its run did not start: ${msg(e)}`);
        }
      }
      await this.set(job.id, { status: 'producing', runId, error: null });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'system', actorId: a.userId, action: 'dub.started', targetType: 'project', targetId: job.projectId, after: { dubId: job.id, language: job.language, videoId: targetId, runId, flagged: plan?.fit.filter((l) => l.flag).length ?? null } });
      return { status: 'producing' };
    } catch (e) {
      const error = e instanceof AppError ? e.message : 'Something went wrong while preparing this dub. Try again.';
      if (!(e instanceof AppError)) logger.warn({ dubId, err: msg(e) }, 'dub: job failed');
      await this.set(job.id, { status: 'failed', error: clip(error, 500) }).catch(() => {});
      return { status: 'failed' };
    }
  }

  /** The approved render, the script its voice spoke, and the storyboard its run used. */
  private async sourceCtx(a: AuthContext, job: DubJob): Promise<SourceCtx> {
    const scope = await resolveVideo(this.prisma, a.workspaceId, { videoId: job.sourceVideoId });
    const db = this.prisma.tenant(a.workspaceId);
    const version = (job.sourceMediaVersionId ? await db.mediaVersion.findFirst({ where: { id: job.sourceMediaVersionId } }) : null)
      ?? (await this.dubbableVersion(a, scope.video.id, scope.video.status))?.v;
    if (!version) throw new AppError(409, 'DUB_SOURCE_NOT_APPROVED', 'The approved render of the source video is gone. Approve a render again, then retry.');
    const lang = scope.settings.language;
    const track = version.runId ? await db.voiceTrack.findFirst({ where: { videoId: scope.video.id, runId: version.runId }, orderBy: { version: 'desc' }, select: { scriptId: true } }) : null;
    const script = (track ? await db.script.findFirst({ where: { id: track.scriptId } }) : null)
      ?? await db.script.findFirst({ where: { videoId: scope.video.id, language: lang }, orderBy: { version: 'desc' } });
    if (!script) throw new AppError(409, 'CONFLICT', 'The source video has no script to translate.');
    const withScenes = { scenes: { orderBy: { sceneNo: 'asc' as const } } };
    const storyboard = (version.runId ? await db.storyboard.findFirst({ where: { videoId: scope.video.id, runId: version.runId }, orderBy: { version: 'desc' }, include: withScenes }) : null)
      ?? await db.storyboard.findFirst({ where: { videoId: scope.video.id }, orderBy: { version: 'desc' }, include: withScenes });
    if (!storyboard?.scenes.length) throw new AppError(409, 'CONFLICT', 'The source video has no storyboard, so its scenes cannot be reused. Dub a video made by the pipeline.');
    const tone = (await this.prisma.brandKit.findFirst({ where: { clientId: scope.project.clientId, workspaceId: a.workspaceId }, select: { tone: true } }))?.tone ?? null;
    return { scope, version, script, storyboard, tone };
  }

  /**
   * Translate → shorten the spoken lines that run past DUB_FIT_RATIO × the original → back-translate the spoken lines.
   * A line still too long is flagged `long`; a back-translation that lost the meaning (driftScore < DRIFT_MIN) `drift`.
   */
  private async translate(a: AuthContext, job: DubJob, src: SourceCtx): Promise<Translated> {
    const from = src.script.language;
    const to = job.language;
    const scenes = (src.script.scenes as unknown as SrcScene[]).filter((s) => s && typeof s.text === 'string');
    const captions = job.translateOnScreen
      ? [...new Set([...scenes.map((s) => s.caption), ...src.storyboard.scenes.map((s) => s.caption)].map((c) => (c ?? '').trim()).filter(Boolean))]
      : [];
    const items: Item[] = [
      { id: 'title', text: src.script.title, maxChars: maxCharsFor(src.script.title, 120) },
      { id: 'hook', text: src.script.hook, maxChars: maxCharsFor(src.script.hook, 200) },
      { id: 'body', text: src.script.body, maxChars: maxCharsFor(src.script.body, 4000) },
      { id: 'cta', text: src.script.cta, maxChars: maxCharsFor(src.script.cta, 200) },
      ...scenes.map((s, i) => ({ id: `s${i + 1}`, text: s.text, maxChars: maxCharsFor(s.text, 600) })),
      ...captions.map((c, i) => ({ id: `cap${i + 1}`, text: c, maxChars: maxCharsFor(c, 60) })),
    ];
    const key = `${job.id}:${Date.now()}`;
    const tr = await this.ai.json(a.workspaceId, translatePrompt, { from, to, tone: src.tone, items, seed: job.id }, `Dub: translate to ${languageDef(to).label}`, `${key}:t`);
    const out = new Map(tr.value.items.map((x) => [x.id, x.text.trim()]));
    const missing = items.filter((i) => !out.get(i.id));
    if (missing.length) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', `The translation missed ${missing.length} line${missing.length > 1 ? 's' : ''}. Retry the dub.`);

    // Shorten every spoken line (and caption) that runs long; keep the shorter answer only if it really is shorter.
    const long = items.filter((i) => i.id !== 'body' && i.id !== 'title' && !fits(out.get(i.id)!, i.text));
    const shortened = new Set<string>();
    if (long.length) {
      const sh = await this.ai.json(a.workspaceId, shortenPrompt, { to, seed: job.id, items: long.map((i) => ({ id: i.id, text: out.get(i.id)!, source: i.text, maxChars: i.maxChars })) }, `Dub: shorten long lines (${languageDef(to).label})`, `${key}:s`);
      for (const x of sh.value.items) {
        const before = out.get(x.id);
        if (before !== undefined && x.text.trim() && x.text.trim().length < before.length) { out.set(x.id, x.text.trim()); shortened.add(x.id); }
      }
    }

    const spoken = scenes.map((_, i) => `s${i + 1}`);
    const back = await this.ai.json(a.workspaceId, backPrompt, { from: to, to: from, seed: job.id, items: spoken.map((id) => ({ id, text: out.get(id)! })) }, `Dub: back-translate (${languageDef(to).label})`, `${key}:b`);
    const backs = new Map(back.value.items.map((x) => [x.id, x.text.trim()]));
    const fit: DubFitLine[] = scenes.map((s, i) => {
      const id = `s${i + 1}`;
      const translated = out.get(id)!;
      const b = backs.get(id) ?? '';
      const drift = driftScore(s.text, b) < DRIFT_MIN;
      const tooLong = !fits(translated, s.text);
      return { n: i + 1, source: s.text, translated, back: b, ratio: ratioOf(translated, s.text), shortened: shortened.has(id), flag: drift ? 'drift' : tooLong ? 'long' : null };
    });
    const capMap = new Map(captions.map((c, i) => [c, clip(out.get(`cap${i + 1}`)!, 60)]));
    const atLeast = (v: string, min: number, fallback: string) => (v.length >= min ? v : fallback);
    return {
      title: clip(atLeast(out.get('title')!, 3, src.script.title), 120), hook: clip(atLeast(out.get('hook')!, 3, src.script.hook), 200),
      body: clip(atLeast(out.get('body')!, 10, src.script.body), 4000), cta: clip(atLeast(out.get('cta')!, 3, src.script.cta), 200),
      scenes: scenes.map((s, i) => ({ text: clip(out.get(`s${i + 1}`)!, 600), caption: job.translateOnScreen ? capMap.get(s.caption.trim()) ?? clip(s.caption, 60) : clip(s.caption, 60), ...(s.assetId ? { assetId: s.assetId } : {}) })),
      captions: capMap, fit, providerId: tr.providerId,
    };
  }

  /**
   * The source storyboard, scene for scene, on the derived video: same durations, camera, style and character; the
   * narration and (when asked) the on-screen caption translated. Each scene reuses the clip the approved render used
   * (bound as a library asset, so Image and Video cost nothing), except a Motion scene whose on-screen text is
   * translated: that one is redrawn in Motion with the new caption.
   */
  private async copyStoryboard(a: AuthContext, job: DubJob, src: SourceCtx, targetId: string, scriptId: string, plan: Translated) {
    const clips = await this.sceneClips(a, src.version.runId);
    const sb = src.storyboard;
    await this.prisma.storyboard.create({
      data: {
        workspaceId: a.workspaceId, projectId: src.scope.project.id, videoId: targetId, runId: null, scriptId, version: 1, style: sb.style,
        character: sb.character === null ? Prisma.DbNull : (sb.character as Prisma.InputJsonValue), characterRefAssetId: sb.characterRefAssetId,
        source: 'dubbed', createdBy: a.userId,
        scenes: {
          create: sb.scenes.map((c, i) => {
            const made = clips.get(c.sceneNo);
            const caption = job.translateOnScreen ? plan.captions.get(c.caption.trim()) ?? c.caption : c.caption;
            const redraw = job.translateOnScreen && made?.mode === 'motion' && caption !== c.caption;
            return {
              workspaceId: a.workspaceId, sceneNo: c.sceneNo, durationMs: c.durationMs, narration: plan.scenes[i]?.text ?? c.narration, caption,
              prompt: c.prompt, camera: c.camera, movement: c.movement, transition: c.transition, hasCharacter: c.hasCharacter,
              videoModeOverride: redraw ? 'motion' : c.videoModeOverride, assetId: redraw ? null : made?.clipAssetId ?? c.assetId, entityIds: c.entityIds,
            };
          }),
        },
      },
    });
  }

  /** The clip each scene of the approved render was made from (its run's Video step), when the clip is still stored. */
  private async sceneClips(a: AuthContext, runId: string | null): Promise<Map<number, { clipAssetId: string | null; mode: string | null }>> {
    const out = new Map<number, { clipAssetId: string | null; mode: string | null }>();
    if (!runId) return out;
    const db = this.prisma.tenant(a.workspaceId);
    const step = await db.workflowStep.findFirst({ where: { runId, node: 'video' }, select: { id: true } });
    if (!step) return out;
    const tasks = await db.stepTask.findMany({ where: { stepId: step.id }, select: { sceneNo: true, output: true } });
    const ids = tasks.map((t) => (t.output as { clipAssetId?: string } | null)?.clipAssetId).filter((x): x is string => !!x);
    const ok = new Set((ids.length ? await db.mediaAsset.findMany({ where: { id: { in: ids } }, select: { id: true, mime: true } }) : []).filter((m) => m.mime.startsWith('video/')).map((m) => m.id));
    for (const t of tasks) {
      const o = (t.output ?? {}) as { clipAssetId?: string; mode?: string };
      out.set(t.sceneNo, { clipAssetId: o.clipAssetId && ok.has(o.clipAssetId) ? o.clipAssetId : null, mode: o.mode ?? null });
    }
    return out;
  }

  /**
   * The voice of the derived video, of the same gender as the source's: the local voice for English/Hindi, the cloud
   * voice (Gemini/ElevenLabs routes) for every other language. "Same voice" has the speaker's consent but no cloning
   * vendor is connected yet, so it uses the matching cloud voice until one is (the intent is kept on the dub).
   */
  voiceFor(language: string, sourceVoice: string | null, mode: DubVoiceMode): string {
    const male = VOICES.find((v) => v.id === sourceVoice)?.gender === 'male';
    if (mode === 'same') return male ? 'cloud_m' : 'cloud_f';
    if (language === 'hi') return male ? 'hm_omega' : 'hf_alpha';
    if (language === 'en') return male ? 'am_michael' : 'af_heart';
    return male ? 'cloud_m' : 'cloud_f';
  }

  // ───────────────────────── views ─────────────────────────

  private async views(a: AuthContext, rows: DubJob[]): Promise<DubView[]> {
    if (!rows.length) return [];
    const db = this.prisma.tenant(a.workspaceId);
    const targetIds = [...new Set(rows.map((r) => r.targetVideoId).filter((x): x is string => !!x))];
    const runIds = [...new Set(rows.map((r) => r.runId).filter((x): x is string => !!x))];
    const [targets, runs] = await Promise.all([
      targetIds.length ? db.video.findMany({ where: { id: { in: targetIds } }, select: { id: true, title: true, seq: true, status: true, projectId: true } }) : [],
      runIds.length ? db.workflowRun.findMany({ where: { id: { in: runIds } }, select: { id: true, status: true } }) : [],
    ]);
    const projects = new Map((targets.length ? await db.project.findMany({ where: { id: { in: [...new Set(targets.map((t) => t.projectId))] } }, select: { id: true, title: true } }) : []).map((p) => [p.id, p]));
    const t = new Map(targets.map((x) => [x.id, x]));
    const r = new Map(runs.map((x) => [x.id, x]));
    return rows.map((j) => {
      const def = dubLanguage(j.language);
      const tv = j.targetVideoId ? t.get(j.targetVideoId) : undefined;
      const p = tv ? projects.get(tv.projectId) : undefined;
      const run = j.runId ? r.get(j.runId) : undefined;
      return {
        id: j.id, sourceVideoId: j.sourceVideoId, projectId: j.projectId, language: j.language, languageLabel: def?.label ?? j.language, nativeName: def?.native ?? j.language,
        captions: def?.captions ?? 'Latin', voiceMode: j.voiceMode as DubVoiceMode, voice: j.voice, translateOnScreen: j.translateOnScreen, publishAs: j.publishAs as DubPublishAs,
        status: j.status as DubStatus, error: j.error, fitReport: (j.fitReport as unknown as DubFitLine[] | null) ?? null, flagged: j.flagged, costCredits: j.costCredits,
        target: tv && p ? { videoId: tv.id, title: videoTitle(p, tv), status: tv.status } : null,
        run: run ? { id: run.id, status: run.status } : null,
        createdAt: j.createdAt.toISOString(), updatedAt: j.updatedAt.toISOString(),
      };
    });
  }
}

