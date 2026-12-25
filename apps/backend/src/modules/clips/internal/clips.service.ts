import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type ClipCandidate, type SourceVideo } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { promises as fsp } from 'fs';
import * as path from 'path';
import {
  CLIP_MAX_CANDIDATES, CLIP_SOURCE_BUSY, CLIP_SOURCE_MAX_MS, CLIP_URL_MAX_BYTES, isPlatformPageUrl, PLATFORM_URL_MESSAGE, StepError,
  type CaptionStyle, type ClipCandidateView, type ClipMakeStatus, type ClipSourceDetail, type ClipSourceStatus, type ClipSourceSummary,
  type CreateClipSourceBody, type ReframeMode,
} from '@cf/shared';
import { renderFormat } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { LaneJobs } from '../../../platform/lane-jobs';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { QueueService } from '../../../platform/queues';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { resolveTarget, safeGet } from '../../../platform/ssrf';
import { refreshVideoStatus } from '../../../platform/videos';
import { AiBudget, AiGateway, GateRequired, type CallResult, type CallScope } from '../../ai-gateway/public';
import { ApprovalService } from '../../approval/public';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { EntitlementsService } from '../../billing/public/entitlements';
import { MediaService } from '../../media/public';
import { RenderService } from '../../render/public';
import { VideosService } from '../../workspace/public';
import { buildSentences, candidateWindows, rankMomentsPrompt, RankBody, simulatedTranscript, toMoments, type RankInput, type Sentence, type Word } from './moments';

const PREPARE_JOB = 'clips.prepare';
const MAKE_JOB = 'clips.make';
/** A source or a short stuck in a busy state this long was interrupted (the worker restarted): shown as failed, retryable. */
const STALE_MS = 2 * 3600_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

interface PrepareJob { sourceId: string; workspaceId: string }
interface MakeJob { sourceId: string; candidateIds: string[]; projectId: string; reframe: ReframeMode; captionStyle: CaptionStyle | 'none'; a: AuthContext }
interface Transcript { words: Word[]; sentences: Sentence[] }

/** A failure the person should read as is (bad file, no speech…), recorded on the source or the moment. */
class UserFacing extends Error {}

const message = (e: unknown) =>
  e instanceof UserFacing || e instanceof AppError || e instanceof GateRequired ? (e as Error).message
    : e instanceof StepError ? (e.errorClass === 'TransientError' ? `Something went wrong while processing (${e.message.slice(0, 200)}). Try again.` : e.message.slice(0, 400))
    : 'Something went wrong while processing this video. Try again.';

/**
 * docs/38 §3.2 Clip finder. One long video (an upload, or a direct MP4 link) → a transcript (the `transcribe` route's
 * free recognition: local Whisper, or Groq Whisper in the cloud) → candidate windows of whole sentences → the model
 * ranks, titles and scores them → moments. Chosen moments are cut into 9:16 shorts (reframed, captioned) and each
 * becomes a video in a project with its own media version and a pending approval, so review, scheduling and
 * analytics treat it like any rendered video. All AI and FFmpeg work runs on the render lane, never in a request.
 */
@Injectable()
export class ClipsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly realtime: RealtimePublisher,
    private readonly media: MediaService,
    private readonly render: RenderService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly videos: VideosService,
    private readonly approvals: ApprovalService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  onModuleInit() {
    LaneJobs.register('render', PREPARE_JOB, (d, signal) => this.prepare(d as PrepareJob, signal));
    LaneJobs.register('render', MAKE_JOB, (d, signal) => this.make(d as MakeJob, signal));
  }

  // ───────────────────────── reads ─────────────────────────

  private stale(row: { status: string; updatedAt: Date }) {
    return CLIP_SOURCE_BUSY.includes(row.status as ClipSourceStatus) && Date.now() - row.updatedAt.getTime() > STALE_MS;
  }

  private summary(s: SourceVideo, counts: { total: number; made: number }): ClipSourceSummary {
    const stale = this.stale(s);
    return {
      id: s.id, title: s.title, status: stale ? 'failed' : (s.status as ClipSourceStatus),
      error: stale ? 'Processing stopped part-way (the worker restarted). Try again.' : s.error,
      origin: s.origin === 'url' ? 'url' : 'upload', sourceUrl: s.sourceUrl, durationMs: s.durationMs, width: s.width, height: s.height,
      assetId: s.assetId, fileUrl: s.assetId ? this.media.fileUrl(s.assetId) : null, thumbUrl: s.thumbAssetId ? this.media.fileUrl(s.thumbAssetId) : null,
      clientId: s.clientId, projectId: s.projectId, candidateCount: counts.total, madeCount: counts.made,
      createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString(),
    };
  }

  private async find(a: AuthContext, id: string) {
    const s = await this.prisma.tenant(a.workspaceId).sourceVideo.findFirst({ where: { id } });
    if (!s) throw Errors.notFound('Source video');
    return s;
  }

  async list(a: AuthContext, limit: number): Promise<{ items: ClipSourceSummary[] }> {
    Policy.assert(a, 'clips.read');
    const rows = await this.prisma.tenant(a.workspaceId).sourceVideo.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
    const counts = rows.length
      ? await this.prisma.tenant(a.workspaceId).clipCandidate.groupBy({ by: ['sourceId', 'makeStatus'], where: { sourceId: { in: rows.map((r) => r.id) } }, _count: { _all: true } })
      : [];
    return {
      items: rows.map((r) => {
        const mine = counts.filter((c) => c.sourceId === r.id);
        return this.summary(r, { total: mine.reduce((n, c) => n + c._count._all, 0), made: mine.filter((c) => c.makeStatus === 'made').reduce((n, c) => n + c._count._all, 0) });
      }),
    };
  }

  async get(a: AuthContext, id: string): Promise<ClipSourceDetail> {
    Policy.assert(a, 'clips.read');
    return this.detail(a.workspaceId, await this.find(a, id));
  }

  private async detail(workspaceId: string, s: SourceVideo): Promise<ClipSourceDetail> {
    const db = this.prisma.tenant(workspaceId);
    const rows = await db.clipCandidate.findMany({ where: { sourceId: s.id }, orderBy: { rank: 'asc' } });
    const videoIds = rows.map((r) => r.videoId).filter((x): x is string => !!x);
    const videos = videoIds.length ? await db.video.findMany({ where: { id: { in: videoIds } }, select: { id: true, projectId: true, title: true, status: true } }) : [];
    const t = s.transcript as unknown as Transcript | null;
    const words = t?.words ?? [];
    const excerpt = (c: ClipCandidate) => {
      const text = words.filter((w) => w.s * 1000 >= c.startMs - 50 && w.s * 1000 < c.endMs).map((w) => w.w).join(' ');
      return text.length > 320 ? `${text.slice(0, 319).trimEnd()}…` : text;
    };
    const candidates: ClipCandidateView[] = rows.map((c) => {
      const v = videos.find((x) => x.id === c.videoId);
      const stale = (c.makeStatus === 'queued' || c.makeStatus === 'making') && Date.now() - c.updatedAt.getTime() > STALE_MS;
      return {
        id: c.id, rank: c.rank, startMs: c.startMs, endMs: c.endMs, title: c.title, hook: c.hook, reason: c.reason, score: c.score, selected: c.selected,
        excerpt: excerpt(c), thumbUrl: c.thumbAssetId ? this.media.fileUrl(c.thumbAssetId) : null,
        makeStatus: stale ? 'failed' : (c.makeStatus as ClipMakeStatus), makeError: stale ? 'Making stopped part-way (the worker restarted). Try again.' : c.makeError,
        video: v ? { id: v.id, projectId: v.projectId, title: v.title ?? c.title, status: v.status } : null,
      };
    });
    return {
      ...this.summary(s, { total: rows.length, made: rows.filter((r) => r.makeStatus === 'made').length }),
      language: s.language, wordCount: words.length, asrProvider: s.asrProvider, rankProvider: s.rankProvider, simulated: s.simulated, candidates,
    };
  }

  // ───────────────────────── writes ─────────────────────────

  async create(a: AuthContext, body: CreateClipSourceBody): Promise<ClipSourceDetail> {
    Policy.assert(a, 'clips.find');
    const db = this.prisma.tenant(a.workspaceId);
    let clientId = body.clientId ?? null;
    if (body.projectId) {
      const p = await db.project.findFirst({ where: { id: body.projectId }, select: { clientId: true } });
      if (!p) throw Errors.notFound('Project');
      if (clientId && clientId !== p.clientId) throw Errors.validation([{ path: 'projectId', message: 'This project belongs to another client.' }]);
      clientId = p.clientId;
    } else if (clientId && !(await db.client.findFirst({ where: { id: clientId }, select: { id: true } }))) throw Errors.notFound('Client');

    let data: Prisma.SourceVideoUncheckedCreateInput;
    if (body.assetId) {
      const asset = await this.media.findInWorkspace(body.assetId, a.workspaceId);
      if (!asset) throw Errors.notFound('Media asset');
      if (!['video/mp4', 'video/quicktime'].includes(asset.mime)) throw new AppError(415, 'VALIDATION_FAILED', 'The Clip finder takes a video file (MP4 or MOV).');
      const title = body.title ?? (asset.name ? asset.name.replace(/\.[a-z0-9]{2,4}$/i, '') : 'Uploaded video');
      data = { workspaceId: a.workspaceId, clientId, projectId: body.projectId ?? null, assetId: asset.id, origin: 'upload', title: title.slice(0, 200), createdBy: a.userId };
    } else {
      const raw = body.url!.trim();
      if (isPlatformPageUrl(raw)) throw new AppError(422, 'SOURCE_UNSUPPORTED', PLATFORM_URL_MESSAGE, { url: raw });
      const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
      try {
        await resolveTarget(url, false); // https only, public addresses only; checked again at every hop of the download
      } catch (e) {
        throw new AppError(422, 'VALIDATION_FAILED', `This link can't be used: ${(e as Error).message}`, [{ path: 'url', message: (e as Error).message }]);
      }
      const file = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[-_]+/g, ' ').trim();
      data = { workspaceId: a.workspaceId, clientId, projectId: body.projectId ?? null, origin: 'url', sourceUrl: url, title: (body.title ?? (file || 'Linked video')).slice(0, 200), createdBy: a.userId };
    }
    const row = await db.sourceVideo.create({ data });
    await this.enqueue(PREPARE_JOB, { sourceId: row.id, workspaceId: a.workspaceId } satisfies PrepareJob, `clips-prepare-${row.id}-${Date.now()}`);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'clips.source.create', targetType: 'source_video', targetId: row.id, after: { origin: row.origin, assetId: row.assetId, url: row.sourceUrl, title: row.title }, ip: a.ip });
    return this.detail(a.workspaceId, row);
  }

  /** A failed (or interrupted) source runs again from the start. */
  async retry(a: AuthContext, id: string): Promise<ClipSourceDetail> {
    Policy.assert(a, 'clips.find');
    const s = await this.find(a, id);
    if (s.status !== 'failed' && !this.stale(s)) throw Errors.conflict(s.status === 'ready' ? 'This video is already done.' : 'This video is still being processed.');
    const row = await this.prisma.tenant(a.workspaceId).sourceVideo.update({ where: { id }, data: { status: 'queued', error: null } });
    await this.enqueue(PREPARE_JOB, { sourceId: id, workspaceId: a.workspaceId } satisfies PrepareJob, `clips-prepare-${id}-${Date.now()}`);
    return this.detail(a.workspaceId, row);
  }

  async select(a: AuthContext, id: string, candidateIds: string[]): Promise<ClipSourceDetail> {
    Policy.assert(a, 'clips.manage');
    const s = await this.find(a, id);
    const db = this.prisma.tenant(a.workspaceId);
    const known = new Set((await db.clipCandidate.findMany({ where: { sourceId: id }, select: { id: true } })).map((c) => c.id));
    const bad = candidateIds.filter((c) => !known.has(c));
    if (bad.length) throw Errors.validation([{ path: 'candidateIds', message: 'Some moments are not part of this video.' }]);
    await db.clipCandidate.updateMany({ where: { sourceId: id, id: { notIn: candidateIds } }, data: { selected: false } });
    if (candidateIds.length) await db.clipCandidate.updateMany({ where: { sourceId: id, id: { in: candidateIds } }, data: { selected: true } });
    return this.detail(a.workspaceId, s);
  }

  async makeShorts(a: AuthContext, id: string, body: { candidateIds: string[]; projectId: string; reframe: ReframeMode; captionStyle: CaptionStyle | 'none' }): Promise<ClipSourceDetail> {
    Policy.assert(a, 'clips.make');
    Policy.assert(a, 'video.create');
    const s = await this.find(a, id);
    if (s.status !== 'ready' || !s.assetId) throw Errors.conflict('The moments are not ready yet.');
    const db = this.prisma.tenant(a.workspaceId);
    const project = await db.project.findFirst({ where: { id: body.projectId }, select: { id: true, status: true } });
    if (!project) throw Errors.notFound('Project');
    if (project.status === 'archived') throw Errors.conflict('This project is archived. Pick another project.');
    const rows = await db.clipCandidate.findMany({ where: { sourceId: id, id: { in: body.candidateIds } } });
    if (rows.length !== new Set(body.candidateIds).size) throw Errors.validation([{ path: 'candidateIds', message: 'Some moments are not part of this video.' }]);
    const busy = rows.filter((r) => (r.makeStatus === 'queued' || r.makeStatus === 'making') && Date.now() - r.updatedAt.getTime() < STALE_MS);
    if (busy.length) throw Errors.conflict(`${busy.length === 1 ? 'That moment is' : 'Some of those moments are'} already being made.`);
    const todo = rows.filter((r) => !(r.makeStatus === 'made' && r.videoId));
    if (!todo.length) throw Errors.conflict('Those moments are already made. Open their videos from the list.');
    // Each short is a new video: refuse up front when the plan has no room for all of them (none is made half-way).
    const lim = await this.entitlements.limits(a.workspaceId);
    if (lim.videos !== null) {
      const used = await this.entitlements.usage(a.workspaceId, 'video');
      if (used + todo.length > lim.videos) {
        throw Errors.planLimit({ resource: 'video', used, limit: lim.videos, plan: lim.planId, upgradeTo: null }, `Your plan has room for ${Math.max(0, lim.videos - used)} more video${lim.videos - used === 1 ? '' : 's'} this period, and ${todo.length} short${todo.length === 1 ? '' : 's'} would need ${todo.length}. Pick fewer moments or upgrade in Billing.`);
      }
    }
    await db.clipCandidate.updateMany({ where: { id: { in: todo.map((r) => r.id) } }, data: { makeStatus: 'queued', makeError: null, selected: true } });
    await db.sourceVideo.update({ where: { id }, data: { projectId: s.projectId ?? body.projectId } });
    const job: MakeJob = { sourceId: id, candidateIds: todo.sort((x, y) => x.rank - y.rank).map((r) => r.id), projectId: body.projectId, reframe: body.reframe, captionStyle: body.captionStyle, a };
    await this.enqueue(MAKE_JOB, job, `clips-make-${id}-${Date.now()}`);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'clips.make', targetType: 'source_video', targetId: id, after: { candidates: job.candidateIds.length, projectId: body.projectId, reframe: body.reframe, captionStyle: body.captionStyle }, ip: a.ip });
    return this.detail(a.workspaceId, await this.find(a, id));
  }

  async remove(a: AuthContext, id: string): Promise<void> {
    Policy.assert(a, 'clips.manage');
    const s = await this.find(a, id);
    const db = this.prisma.tenant(a.workspaceId);
    const making = await db.clipCandidate.count({ where: { sourceId: id, makeStatus: { in: ['queued', 'making'] }, updatedAt: { gt: new Date(Date.now() - STALE_MS) } } });
    if (making) throw Errors.conflict('Shorts from this video are being made. Wait until they finish, then delete it.');
    // The made videos and the uploaded file stay (they belong to their project and the Media Library).
    await db.sourceVideo.delete({ where: { id } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'clips.source.delete', targetType: 'source_video', targetId: id, before: { title: s.title, origin: s.origin }, ip: a.ip });
  }

  private async enqueue(name: string, data: unknown, jobId: string) {
    await this.queues.queue('render').add(name, data, { jobId, attempts: 1, removeOnComplete: 100, removeOnFail: 100 });
  }

  // ───────────────────────── jobs (render lane) ─────────────────────────

  private async setSource(id: string, data: Prisma.SourceVideoUncheckedUpdateInput) {
    await this.prisma.sourceVideo.update({ where: { id }, data });
  }

  /** Bills one provider call outside any run (an ai_usage row, settled against its budget hold). */
  private async bill(workspaceId: string, call: CallResult<unknown>, key: string) {
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`${key}:${call.holdId ?? randomUUID()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(workspaceId, e));
  }

  /** Fetch (links) → probe → thumbnail → transcript → candidate windows → ranking → moments. */
  async prepare(d: PrepareJob, signal: AbortSignal): Promise<void> {
    const src = await this.prisma.sourceVideo.findFirst({ where: { id: d.sourceId, workspaceId: d.workspaceId } });
    if (!src || src.status === 'ready') return;
    const ws = src.workspaceId;
    try {
      await this.render.withWorkDir(async (dir) => {
        const file = path.join(dir, 'source.mp4');
        let assetId = src.assetId;
        if (!assetId) {
          await this.setSource(src.id, { status: 'fetching', error: null });
          assetId = await this.fetchLink(src, file);
          await this.setSource(src.id, { assetId });
        } else {
          await this.media.downloadToFile(assetId, file);
        }
        const probe = await this.render.probePath(file).catch(() => null);
        if (!probe || !probe.width || !probe.height || !probe.durationMs) throw new UserFacing('This file has no readable video. Upload an MP4 or MOV file.');
        if (probe.durationMs > CLIP_SOURCE_MAX_MS) throw new UserFacing(`Videos can be up to ${CLIP_SOURCE_MAX_MS / 3600_000} hours long for the Clip finder (this one is ${Math.round(probe.durationMs / 60_000)} min). Trim it and upload again.`);
        const jpg = await this.render.thumbnailPath(file, { atMs: Math.min(5000, probe.durationMs / 3), maxWidth: 480 });
        const thumb = await this.media.put({ workspaceId: ws, projectId: src.projectId, kind: 'thumbnail', body: jpg, mime: 'image/jpeg', idempotencyKey: `clips:${src.id}:thumb:${sha(String(assetId)).slice(0, 12)}` });
        await this.setSource(src.id, { status: 'transcribing', durationMs: probe.durationMs, width: probe.width, height: probe.height, thumbAssetId: thumb.id, error: null });

        // 1. Transcript: free recognition on the `transcribe` route.
        const wavFile = path.join(dir, 'audio.wav');
        const audio = await this.render.extractAudio(file, wavFile, signal);
        if (!audio) throw new UserFacing('This video has no sound, so there is nothing to transcribe. The Clip finder needs speech.');
        const wav = await fsp.readFile(wavFile);
        await fsp.rm(wavFile, { force: true });
        const asrScope: CallScope = { workspaceId: ws, projectId: src.projectId ?? undefined, runId: null, node: 'voice', attempt: 1, label: 'Clip finder transcript' };
        const asr = await this.gateway.call<{ words: Word[]; text: string }>(asrScope, 'transcribe', {
          kind: 'asr', wav, durationMs: probe.durationMs, simulate: () => simulatedTranscript(probe.durationMs, `${assetId}`),
        }, signal);
        await this.bill(ws, asr, `clips-asr:${src.id}`);
        const words = (asr.data.words ?? []).filter((w) => w.w && Number.isFinite(w.s) && Number.isFinite(w.e));
        if (!words.length) throw new UserFacing('No speech was found in this video. The Clip finder works on talking videos (podcasts, interviews, talks).');
        const sentences = buildSentences(words);
        await this.setSource(src.id, { status: 'ranking', transcript: { words, sentences } as unknown as Prisma.InputJsonValue, language: 'en', asrProvider: asr.providerId });

        // 2. Ranking: heuristic windows, then the model picks, titles and scores them.
        const windows = candidateWindows(sentences, probe.durationMs);
        if (!windows.length) throw new UserFacing('This video is too short to find moments in.');
        const input: RankInput = { title: src.title, durationMs: probe.durationMs, windows, sentences };
        const rankScope: CallScope = { workspaceId: ws, projectId: src.projectId ?? undefined, runId: null, node: 'analytics', attempt: 1, label: 'Clip finder ranking' };
        const call = await this.gateway.call<string>(rankScope, 'text', {
          kind: 'text', promptId: rankMomentsPrompt.id, promptVersion: rankMomentsPrompt.version, system: rankMomentsPrompt.system,
          user: rankMomentsPrompt.render(input), maxOutTokens: rankMomentsPrompt.maxOutTokens, simulate: () => JSON.stringify(rankMomentsPrompt.simulate(input)),
        }, signal);
        await this.bill(ws, call, `clips-rank:${src.id}`);
        let parsed: RankBody | null = null;
        try { const r = RankBody.safeParse(JSON.parse(call.data)); parsed = r.success ? r.data : null; } catch { parsed = null; }
        let moments = parsed ? toMoments(parsed, input) : [];
        // An unusable answer is not the person's problem: the heuristic ranking stands in (the run log says so).
        if (!moments.length) {
          logger.warn({ sourceId: src.id, provider: call.providerId }, 'clip ranking answer unusable; using the heuristic ranking');
          moments = toMoments(rankMomentsPrompt.simulate(input), input);
        }

        // 3. A thumbnail per moment (its middle frame), then the moments, best first; the top three start ticked.
        const thumbs: (string | null)[] = [];
        for (const [k, m] of moments.entries()) {
          const at = Math.round((m.startMs + m.endMs) / 2);
          const img = await this.render.thumbnailPath(file, { atMs: at, maxWidth: 360 }).catch(() => null);
          thumbs.push(img ? (await this.media.put({ workspaceId: ws, projectId: src.projectId, kind: 'thumbnail', body: img, mime: 'image/jpeg', idempotencyKey: `clips:${src.id}:m${k}:${at}:${sha(String(assetId)).slice(0, 12)}` })).id : null);
        }
        await this.prisma.$transaction(async (tx) => {
          await tx.clipCandidate.deleteMany({ where: { sourceId: src.id, makeStatus: { not: 'made' } } });
          await tx.clipCandidate.createMany({
            data: moments.slice(0, CLIP_MAX_CANDIDATES).map((m, k) => ({
              workspaceId: ws, sourceId: src.id, rank: k + 1, startMs: m.startMs, endMs: m.endMs, title: m.title, hook: m.hook, reason: m.reason,
              score: Math.max(0, Math.min(100, m.score)), selected: k < 3, thumbAssetId: thumbs[k] ?? null,
            })),
          });
          await tx.sourceVideo.update({ where: { id: src.id }, data: { status: 'ready', error: null, rankProvider: call.providerId, simulated: asr.simulated || call.simulated } });
        });
      });
    } catch (e) {
      if (signal.aborted) {
        await this.setSource(src.id, { status: 'failed', error: 'Processing was interrupted (the worker shut down). Try again.' }).catch(() => {});
        return;
      }
      if (!(e instanceof UserFacing)) logger.warn({ sourceId: src.id, err: (e as Error).message }, 'clip finder: preparing the source failed');
      await this.setSource(src.id, { status: 'failed', error: message(e) }).catch(() => {});
    }
  }

  /** Downloads a direct video link (public https only, size-capped) into the Media Library. Returns the asset id. */
  private async fetchLink(src: SourceVideo, file: string): Promise<string> {
    let r;
    try {
      r = await safeGet(src.sourceUrl!, { allowPrivate: false, maxBytes: CLIP_URL_MAX_BYTES + 1, timeoutMs: 10 * 60_000, maxRedirects: 5, headers: { accept: 'video/mp4,video/quicktime,video/*;q=0.9,*/*;q=0.1' } });
    } catch (e) {
      throw new UserFacing(`The link could not be downloaded: ${(e as Error).message}`);
    }
    if (r.status !== 200) throw new UserFacing(`The link answered ${r.status}${r.status === 403 || r.status === 401 ? ' (it needs a sign-in)' : ''}. Use a public direct link to the video file, or upload the file.`);
    if (r.truncated) throw new UserFacing(`The file at this link is bigger than ${Math.round(CLIP_URL_MAX_BYTES / 1024 / 1024)} MB. Upload it instead (uploads can be up to 500 MB).`);
    const head = r.body.subarray(0, 12);
    const isMp4 = head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp';
    if (!isMp4) {
      const type = String(r.headers['content-type'] ?? '').split(';')[0];
      throw new UserFacing(type.includes('html') ? 'That link opens a web page, not a video file. Paste a direct link to an .mp4 file, or download the video and upload it.' : 'That link is not an MP4 or MOV video. Paste a direct link to an .mp4 file, or upload the file.');
    }
    await fsp.writeFile(file, r.body);
    const name = decodeURIComponent(new URL(r.url).pathname.split('/').pop() ?? '') || 'linked-video.mp4';
    const mime = head.toString('latin1', 8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4';
    const asset = await this.media.putFile({ workspaceId: src.workspaceId, projectId: src.projectId, kind: 'upload', file, mime, providerId: 'clip-finder-link', idempotencyKey: `clips:${src.id}:link` });
    await this.prisma.mediaAsset.updateMany({ where: { id: asset.id, workspaceId: src.workspaceId, name: null }, data: { name: name.slice(0, 200) } });
    return asset.id;
  }

  /** Cuts each chosen moment into a 9:16 short and turns it into a video with a media version and a pending approval. */
  async make(d: MakeJob, signal: AbortSignal): Promise<void> {
    const ws = d.a.workspaceId;
    const src = await this.prisma.sourceVideo.findFirst({ where: { id: d.sourceId, workspaceId: ws } });
    if (!src?.assetId) {
      await this.prisma.clipCandidate.updateMany({ where: { id: { in: d.candidateIds }, workspaceId: ws }, data: { makeStatus: 'failed', makeError: 'The source video is gone.' } });
      return;
    }
    const project = await this.prisma.project.findFirst({ where: { id: d.projectId, workspaceId: ws }, select: { id: true, clientId: true } });
    const kit = project ? await this.prisma.brandKit.findFirst({ where: { clientId: project.clientId, workspaceId: ws }, select: { colors: true } }) : null;
    const colors = (kit?.colors ?? {}) as Record<string, string>;
    const words = ((src.transcript as unknown as Transcript | null)?.words ?? []);
    const { width, height, fps } = renderFormat;
    try {
      await this.render.withWorkDir(async (dir) => {
        const file = path.join(dir, 'source.mp4');
        await this.media.downloadToFile(src.assetId!, file);
        const srcProbe = await this.render.probePath(file);
        for (const id of d.candidateIds) {
          if (signal.aborted) break;
          const c = await this.prisma.clipCandidate.findFirst({ where: { id, sourceId: src.id, workspaceId: ws } });
          if (!c || (c.makeStatus === 'made' && c.videoId)) continue;
          await this.prisma.clipCandidate.update({ where: { id }, data: { makeStatus: 'making', makeError: null } });
          try {
            await this.makeOne(d, src, c, file, dir, { words, colors, width, height, fps, hasAudio: !!srcProbe.audioCodec }, signal);
          } catch (e) {
            if (!(e instanceof UserFacing) && !(e instanceof AppError)) logger.warn({ candidateId: id, err: (e as Error).message }, 'clip finder: making a short failed');
            await this.prisma.clipCandidate.update({ where: { id }, data: { makeStatus: 'failed', makeError: signal.aborted ? 'Interrupted (the worker shut down). Try again.' : message(e) } }).catch(() => {});
          }
        }
      });
    } catch (e) {
      // The source could not be read at all: every short still waiting fails with the reason.
      await this.prisma.clipCandidate.updateMany({ where: { id: { in: d.candidateIds }, workspaceId: ws, makeStatus: { in: ['queued', 'making'] } }, data: { makeStatus: 'failed', makeError: message(e) } }).catch(() => {});
    }
    await this.prisma.clipCandidate.updateMany({ where: { id: { in: d.candidateIds }, workspaceId: ws, makeStatus: { in: ['queued', 'making'] } }, data: { makeStatus: 'failed', makeError: 'Interrupted (the worker shut down). Try again.' } }).catch(() => {});
  }

  private async makeOne(
    d: MakeJob, src: SourceVideo, c: ClipCandidate, file: string, dir: string,
    o: { words: Word[]; colors: Record<string, string>; width: number; height: number; fps: number; hasAudio: boolean }, signal: AbortSignal,
  ) {
    const ws = d.a.workspaceId;
    const startS = c.startMs / 1000;
    const durMs = c.endMs - c.startMs;
    // Captions: the moment's own words, timed from the start of the short.
    const words = o.words
      .filter((w) => w.s * 1000 >= c.startMs - 50 && w.s * 1000 < c.endMs)
      .map((w) => ({ w: w.w, s: Math.max(0, Math.round((w.s - startS) * 1000) / 1000), e: Math.min(durMs / 1000, Math.round((w.e - startS) * 1000) / 1000) }));
    const captions = d.captionStyle === 'none' || !words.length ? null
      : this.render.captionsAss({ words, width: o.width, height: o.height, durationMs: durMs, primary: '#FFFFFF', outline: '#000000', highlight: o.colors.primary ?? o.colors.accent ?? '#FFD84D', style: d.captionStyle });
    const out = path.join(dir, `short-${c.rank}.mp4`);
    const { durationMs } = await this.render.cutShort(file, out, { startMs: c.startMs, endMs: c.endMs, width: o.width, height: o.height, fps: o.fps, mode: d.reframe, captionsAss: captions }, signal);
    const probe = await this.render.probePath(out);
    const seconds = Math.round(durationMs / 1000);
    const video = await this.videos.create(d.a, d.projectId, {
      title: c.title.slice(0, 200),
      ...(seconds >= 15 && seconds <= 180 ? { targetSeconds: seconds } : {}),
      ...(d.captionStyle !== 'none' ? { captionStyle: d.captionStyle } : {}),
    });
    const meta = { workspaceId: ws, projectId: d.projectId, videoId: video.id, runId: null };
    const asset = await this.media.putFile({ ...meta, kind: 'render', file: out, mime: 'video/mp4', durationMs, providerId: 'ffmpeg-clip', idempotencyKey: `clips:${c.id}:render:${video.id}` });
    const jpg = await this.render.thumbnailPath(out, { atMs: Math.min(1500, durationMs / 3), maxWidth: 360 });
    const thumb = await this.media.put({ ...meta, kind: 'thumbnail', body: jpg, mime: 'image/jpeg', idempotencyKey: `clips:${c.id}:thumb:${video.id}` });
    await fsp.rm(out, { force: true });
    // A light check in place of the pipeline's QC: the right frame, a real length, and sound when the source had it.
    const qcStatus = probe.width === o.width && probe.height === o.height && durationMs > 500 && (!o.hasAudio || !!probe.audioCodec) ? 'pass' : 'warn';
    const versionId = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await this.approvals.voidForNewVersion(tx, video.id, versionId);
      const v = await tx.mediaVersion.create({
        data: {
          id: versionId, workspaceId: ws, projectId: d.projectId, videoId: video.id, runId: null, version: 1, format: '9x16', master: true,
          assetId: asset.id, thumbAssetId: thumb.id, sha256: asset.sha256, durationMs, width: probe.width, height: probe.height, fps: Math.round(probe.fps) || o.fps,
          sizeBytes: probe.sizeBytes, qcStatus, sourceKey: `clip:${c.id}:${video.id}`,
        },
      });
      // Waiting for the client's decision, like a pipeline render at its approval gate.
      await this.approvals.ensureLive(tx, v, d.a.userId);
      await refreshVideoStatus(tx, video.id); // planned → in_review, committed with the version
      await tx.clipCandidate.update({ where: { id: c.id }, data: { makeStatus: 'made', makeError: null, videoId: video.id } });
    });
    await this.audit.record({ workspaceId: ws, actorKind: 'user', actorId: d.a.userId, action: 'clips.short.made', targetType: 'project', targetId: d.projectId, after: { videoId: video.id, sourceId: src.id, candidateId: c.id, startMs: c.startMs, endMs: c.endMs, reframe: d.reframe, captionStyle: d.captionStyle }, ip: d.a.ip });
  }
}
