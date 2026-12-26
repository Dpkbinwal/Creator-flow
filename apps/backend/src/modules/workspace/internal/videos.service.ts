import { Injectable } from '@nestjs/common';
import { Prisma, type Project, type Video } from '@prisma/client';
import type { CaptionStyle, QualityTier, VideoStyleId, CreateVideoBody, MusicTrack, SceneTrim, UpdateVideoBody, VideoAttentionView, VideoBrief, VideoDetail, VideoStatus, VideoSummary, VideosView } from '@cf/shared';
import { OWN_VOICE_MIME } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { plainTx } from '../../../platform/tenant';
import { latestVideo, lockApplies, resolveVideo, settingsOf, videoTitle } from '../../../platform/videos';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';

const OVERRIDABLE = ['title', 'topic', 'targetSeconds', 'videoMode', 'language', 'voice', 'voiceSpeed', 'platforms', 'slotAt'] as const;

/** Body → Prisma data: undefined = unchanged, null / [] = back to the project's value. */
function overrides(input: CreateVideoBody | UpdateVideoBody): Prisma.VideoUncheckedUpdateInput {
  const d: Prisma.VideoUncheckedUpdateInput = {};
  if (input.title !== undefined) d.title = input.title;
  if (input.topic !== undefined) d.topic = input.topic;
  if (input.targetSeconds !== undefined) d.targetSeconds = input.targetSeconds;
  if (input.videoMode !== undefined) d.videoMode = input.videoMode;
  if (input.language !== undefined) d.language = input.language;
  if (input.voice !== undefined) d.voice = input.voice;
  if (input.voiceSpeed !== undefined) d.voiceSpeed = input.voiceSpeed;
  if (input.music !== undefined) d.music = input.music;
  if (input.captionStyle !== undefined) d.captionStyle = input.captionStyle;
  if (input.style !== undefined) d.style = input.style;
  if (input.qualityTier !== undefined) d.qualityTier = input.qualityTier;
  if (input.heroSeconds !== undefined) d.heroSeconds = input.heroSeconds;
  if (input.sceneTrims !== undefined) d.sceneTrims = input.sceneTrims?.filter((t) => t.startMs > 0 || t.endMs > 0).sort((a, b) => a.sceneNo - b.sceneNo) ?? Prisma.DbNull;
  if (input.platforms !== undefined) d.platforms = input.platforms;
  if (input.slotAt !== undefined) d.slotAt = input.slotAt ? new Date(input.slotAt) : null;
  return d;
}

/**
 * docs/29 §5.2 application service for videos inside a project (docs/23 §5, ADR-013): the one place their rules live
 * (archived projects take no new videos, slot uniqueness, optimistic versions, finished videos are frozen, a video with
 * a live run or scheduled posts cannot be cancelled, audit). Controllers, MCP tools and agent tools call it; each method
 * asserts the policy for the actor and reads through the tenant guard.
 */
@Injectable()
export class VideosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
  ) {}

  private async summaries(workspaceId: string, project: Project, rows: Video[]): Promise<VideoSummary[]> {
    const finals = rows.length
      ? await this.prisma.tenant(workspaceId).mediaVersion.findMany({ where: { videoId: { in: rows.map((v) => v.id) }, master: true }, orderBy: { version: 'desc' }, select: { videoId: true, version: true, thumbAssetId: true } })
      : [];
    return rows.map((v) => {
      const s = settingsOf(project, v);
      const last = finals.find((f) => f.videoId === v.id);
      return {
        id: v.id, projectId: v.projectId, clientId: v.clientId, seq: v.seq, title: s.title, topic: v.topic, status: v.status as VideoStatus, statusReason: v.statusReason,
        origin: v.origin as VideoSummary['origin'], slotAt: s.publishAt?.toISOString() ?? null, platforms: s.platforms, targetSeconds: s.targetSeconds,
        costActual: Number(v.costActual), lateDecision: (v.lateDecision as VideoSummary['lateDecision']) ?? null,
        thumbUrl: last?.thumbAssetId ? this.media.fileUrl(last.thumbAssetId) : null, latestVersion: last?.version ?? null,
        createdAt: v.createdAt.toISOString(), updatedAt: v.updatedAt.toISOString(),
      };
    });
  }

  private async detail(workspaceId: string, project: Project, v: Video): Promise<VideoDetail> {
    const db = this.prisma.tenant(workspaceId);
    const [summary] = await this.summaries(workspaceId, project, [v]);
    // docs/34 Phase 5: the project's style lock sits between the video's own style and the project default.
    const lock = await db.styleLock.findUnique({ where: { projectId: project.id } });
    const withLock = { ...project, styleLock: lock };
    const s = settingsOf(withLock, v);
    const voiceAsset = v.ownVoiceAssetId ? await db.mediaAsset.findUnique({ where: { id: v.ownVoiceAssetId }, select: { id: true, durationMs: true } }) : null;
    const run = await db.workflowRun.findFirst({ where: { videoId: v.id }, orderBy: { startedAt: 'desc' }, select: { id: true, status: true, startedAt: true } });
    // docs/27 phase D: the approved Style Pack (read directly: a summary, not the style module's logic).
    const look = await db.stylePack.findFirst({ where: { projectId: project.id, status: 'active' }, orderBy: { version: 'desc' }, select: { version: true, pack: true } });
    const lp = look?.pack as { graphics?: { captionStyle?: CaptionStyle }; music?: { mood?: MusicTrack } } | null | undefined;
    const own = (k: (typeof OVERRIDABLE)[number]) => (k === 'platforms' ? v.platforms.length > 0 : v[k] !== null);
    return {
      ...summary!, version: v.version, projectTitle: project.title,
      settings: { topic: s.topic, language: s.language, targetSeconds: s.targetSeconds, videoMode: s.videoMode, voice: s.voice, voiceSpeed: s.voiceSpeed, platforms: s.platforms, publishAt: s.publishAt?.toISOString() ?? null },
      overrides: OVERRIDABLE.filter(own),
      music: (v.music as MusicTrack | null) ?? null,
      captionStyle: (v.captionStyle as CaptionStyle | null) ?? null,
      videoStyle: { style: s.style, qualityTier: s.qualityTier, heroSeconds: s.heroSeconds, own: { style: (v.style as VideoStyleId | null) ?? null, qualityTier: (v.qualityTier as QualityTier | null) ?? null, heroSeconds: v.heroSeconds } },
      projectLook: look && lp?.graphics?.captionStyle && lp.music?.mood ? { version: look.version, captionStyle: lp.graphics.captionStyle, music: lp.music.mood } : null,
      sceneTrims: (v.sceneTrims as SceneTrim[] | null) ?? [],
      ownVoice: voiceAsset ? { assetId: voiceAsset.id, url: this.media.fileUrl(voiceAsset.id), durationMs: voiceAsset.durationMs } : null,
      styleLock: lock ? { id: lock.id, pilotVideoId: lock.pilotVideoId, style: (lock.style as VideoStyleId | null) ?? null, qualityTier: (lock.qualityTier as QualityTier | null) ?? null, applies: lockApplies(withLock, v) } : null,
      latestRun: run ? { id: run.id, status: run.status, startedAt: run.startedAt.toISOString() } : null,
    };
  }

  /** Briefs (project, client, title, slot) for a set of videos, for the calendar and the dashboard. */
  private async briefs(workspaceId: string, rows: Video[]): Promise<VideoBrief[]> {
    if (!rows.length) return [];
    const projects = await this.prisma.tenant(workspaceId).project.findMany({ where: { id: { in: [...new Set(rows.map((v) => v.projectId))] } }, include: { client: { select: { name: true, timezone: true } } } });
    return rows.map((v) => {
      const p = projects.find((x) => x.id === v.projectId)!;
      const s = settingsOf(p, v);
      return {
        id: v.id, projectId: v.projectId, projectTitle: p.title, clientId: v.clientId, clientName: p.client.name, seq: v.seq, title: videoTitle(p, v),
        status: v.status as VideoStatus, statusReason: v.statusReason, slotAt: s.publishAt?.toISOString() ?? null, platforms: s.platforms, origin: v.origin as VideoBrief['origin'],
        clientTimezone: p.client.timezone,
      };
    });
  }

  /** Planned videos of the workspace with a slot in [from, to): the Content Calendar shows them next to posts. */
  async planned(a: AuthContext, q: { from: string; to: string; clientId?: string }): Promise<{ items: VideoBrief[] }> {
    Policy.assert(a, 'video.read');
    const rows = await this.prisma.tenant(a.workspaceId).video.findMany({
      where: { slotAt: { gte: new Date(q.from), lt: new Date(q.to) }, status: { notIn: ['cancelled'] }, ...(q.clientId ? { clientId: q.clientId } : {}), project: { status: { not: 'archived' } } },
      orderBy: { slotAt: 'asc' }, take: 1000,
    });
    return { items: await this.briefs(a.workspaceId, rows) };
  }

  /** Dashboard "Needs you": late videos without an answer, videos due within 6 hours and not approved, paused schedules. */
  async attention(a: AuthContext): Promise<VideoAttentionView> {
    Policy.assert(a, 'video.read');
    const db = this.prisma.tenant(a.workspaceId);
    const now = new Date();
    const [late, atRisk, paused] = await Promise.all([
      db.video.findMany({ where: { status: 'late', lateDecision: null }, orderBy: { slotAt: 'asc' }, take: 20 }),
      db.video.findMany({ where: { status: { in: ['planned', 'producing', 'in_review'] }, slotAt: { gte: now, lt: new Date(now.getTime() + 6 * 3_600_000) } }, orderBy: { slotAt: 'asc' }, take: 20 }),
      db.postingSchedule.findMany({ where: { enabled: false, pausedReason: { not: null } }, include: { project: { include: { client: { select: { name: true } } } } }, take: 20 }),
    ]);
    return {
      late: await this.briefs(a.workspaceId, late), atRisk: await this.briefs(a.workspaceId, atRisk),
      pausedSchedules: paused.map((s) => ({ projectId: s.projectId, projectTitle: s.project.title, clientName: s.project.client.name, reason: s.pausedReason! })),
    };
  }

  async list(a: AuthContext, projectId: string, status?: string): Promise<VideosView> {
    Policy.assert(a, 'video.read');
    const db = this.prisma.tenant(a.workspaceId);
    const project = await db.project.findFirst({ where: { id: projectId } });
    if (!project) throw Errors.notFound('Project');
    await latestVideo(this.prisma, project); // projects made before videos get their Video #1
    const [rows, grouped] = await Promise.all([
      db.video.findMany({ where: { projectId, ...(status ? { status: status as Video['status'] } : {}) }, orderBy: [{ slotAt: { sort: 'asc', nulls: 'last' } }, { seq: 'desc' }], take: 500 }),
      db.video.groupBy({ by: ['status'], where: { projectId }, _count: { _all: true } }),
    ]);
    return { items: await this.summaries(a.workspaceId, project, rows), counts: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])) };
  }

  async create(a: AuthContext, projectId: string, input: CreateVideoBody): Promise<VideoDetail> {
    Policy.assert(a, 'video.create');
    const db = this.prisma.tenant(a.workspaceId);
    const project = await db.project.findFirst({ where: { id: projectId } });
    if (!project) throw Errors.notFound('Project');
    if (project.status === 'archived') throw Errors.conflict('This project is archived.');
    for (let attempt = 0; ; attempt++) {
      try {
        const v = await db.$transaction(async (tx) => {
          const last = await tx.video.aggregate({ where: { projectId }, _max: { seq: true } });
          const created = await tx.video.create({
            data: { ...(overrides(input) as Prisma.VideoUncheckedCreateInput), workspaceId: a.workspaceId, projectId, clientId: project.clientId, seq: (last._max.seq ?? 0) + 1, origin: 'manual', createdBy: a.userId },
          });
          await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.create', targetType: 'project', targetId: projectId, after: { videoId: created.id, seq: created.seq, ...input }, ip: a.ip }, plainTx(tx));
          return created;
        });
        return this.detail(a.workspaceId, project, v);
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
        const target = String((e.meta as { target?: unknown } | undefined)?.target ?? '');
        if (target.includes('slot_at')) throw Errors.conflict('Another video in this project already uses that time slot.');
        if (attempt >= 3) throw Errors.conflict('Someone added a video at the same moment. Try again.');
      }
    }
  }

  async get(a: AuthContext, videoId: string): Promise<VideoDetail> {
    Policy.assert(a, 'video.read');
    const { project, video } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    return this.detail(a.workspaceId, project, video);
  }

  /** Optimistic update: `version` is the caller's If-Match; a stale version is a 412. */
  async update(a: AuthContext, videoId: string, version: number, input: UpdateVideoBody): Promise<VideoDetail> {
    Policy.assert(a, 'video.update');
    const db = this.prisma.tenant(a.workspaceId);
    const { project, video } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (['published', 'cancelled', 'skipped'].includes(video.status)) throw Errors.conflict(`This video is ${video.status}; it can no longer be changed.`);
    try {
      const r = await db.video.updateMany({ where: { id: videoId, version }, data: { ...(overrides(input) as Prisma.VideoUpdateManyMutationInput), version: { increment: 1 } } });
      if (!r.count) throw Errors.precondition('The video changed since you loaded it. Reload and try again.');
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('Another video in this project already uses that time slot.');
      throw e;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.update', targetType: 'project', targetId: project.id, after: { videoId, ...input }, ip: a.ip });
    return this.detail(a.workspaceId, project, await db.video.findUniqueOrThrow({ where: { id: videoId } }));
  }

  /**
   * docs/34 Phase 5: the creator's own recording replaces the synthetic voice-over (null = back to synthetic). The next
   * run's Voice step aligns it to the script for caption timings, and makes no paid speech call.
   */
  async setOwnVoice(a: AuthContext, videoId: string, assetId: string | null): Promise<VideoDetail> {
    Policy.assert(a, 'video.update');
    const db = this.prisma.tenant(a.workspaceId);
    const { project, video } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (['published', 'cancelled', 'skipped'].includes(video.status)) throw Errors.conflict(`This video is ${video.status}; it can no longer be changed.`);
    if (assetId) {
      const asset = await db.mediaAsset.findUnique({ where: { id: assetId } });
      if (!asset) throw Errors.notFound('Recording');
      if (!(OWN_VOICE_MIME as readonly string[]).includes(asset.mime)) throw Errors.validation({ assetId: 'Upload an MP3, WAV or M4A recording.' });
      if (asset.projectId && asset.projectId !== project.id) throw Errors.validation({ assetId: 'That recording belongs to another project.' });
    }
    const v = await db.video.update({ where: { id: videoId }, data: { ownVoiceAssetId: assetId, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.own_voice', targetType: 'project', targetId: project.id, before: { assetId: video.ownVoiceAssetId }, after: { videoId, assetId }, ip: a.ip });
    return this.detail(a.workspaceId, project, v);
  }

  /** Cancel a video that has not gone out. Stop its run and cancel its scheduled posts first. */
  async cancel(a: AuthContext, videoId: string): Promise<VideoDetail> {
    Policy.assert(a, 'video.update');
    const db = this.prisma.tenant(a.workspaceId);
    const { project, video } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (video.status === 'cancelled') return this.detail(a.workspaceId, project, video);
    if (video.status === 'published') throw Errors.conflict('This video is already published.');
    const active = await db.workflowRun.count({ where: { videoId, status: { in: ['running', 'paused', 'waiting'] } } });
    if (active) throw Errors.conflict('This video has an active run. Stop the run first.');
    const live = await db.post.count({ where: { videoId, status: { notIn: ['cancelled', 'failed'] } } });
    if (live) throw Errors.conflict('This video has scheduled posts. Cancel them on the Publish page first.');
    const v = await db.video.update({ where: { id: videoId }, data: { status: 'cancelled', statusReason: 'Cancelled by a teammate', version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.cancel', targetType: 'project', targetId: project.id, after: { videoId, seq: video.seq }, ip: a.ip });
    return this.detail(a.workspaceId, project, v);
  }
}
