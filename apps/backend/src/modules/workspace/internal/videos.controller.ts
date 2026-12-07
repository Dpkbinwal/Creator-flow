import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Prisma, type Project, type Video } from '@prisma/client';
import { CreateVideoBody, UpdateVideoBody, VideosQuery, WorkspaceVideosQuery, type CaptionStyle, type MusicTrack, type SceneTrim, type VideoAttentionView, type VideoBrief, type VideoDetail, type VideoStatus, type VideoSummary, type VideosView } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { latestVideo, resolveVideo, settingsOf, videoTitle } from '../../../platform/videos';
import { AuditService } from '../../audit/public';
import { ApiKeyAllowed, AuthContext, CurrentAuth } from '../../auth/public';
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
  if (input.sceneTrims !== undefined) d.sceneTrims = input.sceneTrims?.filter((t) => t.startMs > 0 || t.endMs > 0).sort((a, b) => a.sceneNo - b.sceneNo) ?? Prisma.DbNull;
  if (input.platforms !== undefined) d.platforms = input.platforms;
  if (input.slotAt !== undefined) d.slotAt = input.slotAt ? new Date(input.slotAt) : null;
  return d;
}

/**
 * Videos inside a project (docs/23 §5, ADR-013). A project holds many videos; each one runs the pipeline on its own.
 * Per-video content routes live with their modules (videos/:videoId/scripts, /storyboard, /voice, /studio, /runs …).
 */
@Controller()
export class VideosController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
  ) {}

  private async summaries(project: Project, rows: Video[]): Promise<VideoSummary[]> {
    const finals = rows.length
      ? await this.prisma.mediaVersion.findMany({ where: { videoId: { in: rows.map((v) => v.id) }, format: '9x16' }, orderBy: { version: 'desc' }, select: { videoId: true, version: true, thumbAssetId: true } })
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

  private async detail(project: Project, v: Video): Promise<VideoDetail> {
    const [summary] = await this.summaries(project, [v]);
    const s = settingsOf(project, v);
    const run = await this.prisma.workflowRun.findFirst({ where: { videoId: v.id }, orderBy: { startedAt: 'desc' }, select: { id: true, status: true, startedAt: true } });
    // docs/27 phase D: the approved Style Pack (read directly: a summary, not the style module's logic).
    const look = await this.prisma.stylePack.findFirst({ where: { projectId: project.id, status: 'active' }, orderBy: { version: 'desc' }, select: { version: true, pack: true } });
    const lp = look?.pack as { graphics?: { captionStyle?: CaptionStyle }; music?: { mood?: MusicTrack } } | null | undefined;
    const own = (k: (typeof OVERRIDABLE)[number]) => (k === 'platforms' ? v.platforms.length > 0 : v[k] !== null);
    return {
      ...summary!, version: v.version, projectTitle: project.title,
      settings: { topic: s.topic, language: s.language, targetSeconds: s.targetSeconds, videoMode: s.videoMode, voice: s.voice, voiceSpeed: s.voiceSpeed, platforms: s.platforms, publishAt: s.publishAt?.toISOString() ?? null },
      overrides: OVERRIDABLE.filter(own),
      music: (v.music as MusicTrack | null) ?? null,
      captionStyle: (v.captionStyle as CaptionStyle | null) ?? null,
      projectLook: look && lp?.graphics?.captionStyle && lp.music?.mood ? { version: look.version, captionStyle: lp.graphics.captionStyle, music: lp.music.mood } : null,
      sceneTrims: (v.sceneTrims as SceneTrim[] | null) ?? [],
      latestRun: run ? { id: run.id, status: run.status, startedAt: run.startedAt.toISOString() } : null,
    };
  }

  /** Briefs (project, client, title, slot) for a set of videos, for the calendar and the dashboard. */
  private async briefs(rows: Video[]): Promise<VideoBrief[]> {
    if (!rows.length) return [];
    const projects = await this.prisma.project.findMany({ where: { id: { in: [...new Set(rows.map((v) => v.projectId))] } }, include: { client: { select: { name: true } } } });
    return rows.map((v) => {
      const p = projects.find((x) => x.id === v.projectId)!;
      const s = settingsOf(p, v);
      return {
        id: v.id, projectId: v.projectId, projectTitle: p.title, clientId: v.clientId, clientName: p.client.name, seq: v.seq, title: videoTitle(p, v),
        status: v.status as VideoStatus, statusReason: v.statusReason, slotAt: s.publishAt?.toISOString() ?? null, platforms: s.platforms, origin: v.origin as VideoBrief['origin'],
      };
    });
  }

  /** Planned videos of the workspace with a slot in [from, to) — the Content Calendar shows them next to posts. */
  @ApiKeyAllowed('read')
  @Get('videos')
  async planned(@CurrentAuth() a: AuthContext, @Query() q: unknown): Promise<{ items: VideoBrief[] }> {
    const { from, to, clientId } = parse(WorkspaceVideosQuery, q);
    const rows = await this.prisma.video.findMany({
      where: { workspaceId: a.workspaceId, slotAt: { gte: new Date(from), lt: new Date(to) }, status: { notIn: ['cancelled'] }, ...(clientId ? { clientId } : {}), project: { status: { not: 'archived' } } },
      orderBy: { slotAt: 'asc' }, take: 1000,
    });
    return { items: await this.briefs(rows) };
  }

  /** Dashboard "Needs you": late videos without an answer, videos due within 6 hours and not approved, paused schedules. */
  @Get('videos/attention')
  async attention(@CurrentAuth() a: AuthContext): Promise<VideoAttentionView> {
    const now = new Date();
    const [late, atRisk, paused] = await Promise.all([
      this.prisma.video.findMany({ where: { workspaceId: a.workspaceId, status: 'late', lateDecision: null }, orderBy: { slotAt: 'asc' }, take: 20 }),
      this.prisma.video.findMany({ where: { workspaceId: a.workspaceId, status: { in: ['planned', 'producing', 'in_review'] }, slotAt: { gte: now, lt: new Date(now.getTime() + 6 * 3_600_000) } }, orderBy: { slotAt: 'asc' }, take: 20 }),
      this.prisma.postingSchedule.findMany({ where: { workspaceId: a.workspaceId, enabled: false, pausedReason: { not: null } }, include: { project: { include: { client: { select: { name: true } } } } }, take: 20 }),
    ]);
    return {
      late: await this.briefs(late), atRisk: await this.briefs(atRisk),
      pausedSchedules: paused.map((s) => ({ projectId: s.projectId, projectTitle: s.project.title, clientName: s.project.client.name, reason: s.pausedReason! })),
    };
  }

  @ApiKeyAllowed('read')
  @Get('projects/:id/videos')
  async list(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown): Promise<VideosView> {
    const { status } = parse(VideosQuery, q);
    const project = await this.prisma.project.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!project) throw Errors.notFound('Project');
    await latestVideo(this.prisma, project); // projects made before videos get their Video #1
    const [rows, grouped] = await Promise.all([
      this.prisma.video.findMany({ where: { projectId: id, ...(status ? { status } : {}) }, orderBy: [{ slotAt: { sort: 'asc', nulls: 'last' } }, { seq: 'desc' }], take: 500 }),
      this.prisma.video.groupBy({ by: ['status'], where: { projectId: id }, _count: { _all: true } }),
    ]);
    return { items: await this.summaries(project, rows), counts: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])) };
  }

  @Post('projects/:id/videos')
  async create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<VideoDetail> {
    const input = parse(CreateVideoBody, body);
    const project = await this.prisma.project.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!project) throw Errors.notFound('Project');
    if (project.status === 'archived') throw Errors.conflict('This project is archived.');
    for (let attempt = 0; ; attempt++) {
      try {
        const v = await this.prisma.$transaction(async (tx) => {
          const last = await tx.video.aggregate({ where: { projectId: id }, _max: { seq: true } });
          const created = await tx.video.create({
            data: { ...(overrides(input) as Prisma.VideoUncheckedCreateInput), workspaceId: a.workspaceId, projectId: id, clientId: project.clientId, seq: (last._max.seq ?? 0) + 1, origin: 'manual', createdBy: a.userId },
          });
          await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.create', targetType: 'project', targetId: id, after: { videoId: created.id, seq: created.seq, ...input }, ip: a.ip }, tx);
          return created;
        });
        res.status(201);
        setEtag(res, v.version);
        return this.detail(project, v);
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
        const target = String((e.meta as { target?: unknown } | undefined)?.target ?? '');
        if (target.includes('slot_at')) throw Errors.conflict('Another video in this project already uses that time slot.');
        if (attempt >= 3) throw Errors.conflict('Someone added a video at the same moment. Try again.');
      }
    }
  }

  @ApiKeyAllowed('read')
  @Get('videos/:videoId')
  async get(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Res({ passthrough: true }) res: Response): Promise<VideoDetail> {
    const { project, video } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    setEtag(res, video.version);
    return this.detail(project, video);
  }

  @Patch('videos/:videoId')
  async update(
    @CurrentAuth() a: AuthContext,
    @Param('videoId', ParseUUIDPipe) videoId: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VideoDetail> {
    const input = parse(UpdateVideoBody, body);
    const version = requireIfMatch(ifMatch);
    const { project, video } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (['published', 'cancelled', 'skipped'].includes(video.status)) throw Errors.conflict(`This video is ${video.status}; it can no longer be changed.`);
    try {
      const r = await this.prisma.video.updateMany({ where: { id: videoId, version }, data: { ...(overrides(input) as Prisma.VideoUpdateManyMutationInput), version: { increment: 1 } } });
      if (!r.count) throw Errors.precondition('The video changed since you loaded it. Reload and try again.');
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('Another video in this project already uses that time slot.');
      throw e;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.update', targetType: 'project', targetId: project.id, after: { videoId, ...input }, ip: a.ip });
    const fresh = await this.prisma.video.findUniqueOrThrow({ where: { id: videoId } });
    setEtag(res, fresh.version);
    return this.detail(project, fresh);
  }

  /** Cancel a video that has not gone out. Stop its run and cancel its scheduled posts first. */
  @Post('videos/:videoId/cancel')
  @HttpCode(200)
  async cancel(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string): Promise<VideoDetail> {
    const { project, video } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (video.status === 'cancelled') return this.detail(project, video);
    if (video.status === 'published') throw Errors.conflict('This video is already published.');
    const active = await this.prisma.workflowRun.count({ where: { videoId, status: { in: ['running', 'paused', 'waiting'] } } });
    if (active) throw Errors.conflict('This video has an active run. Stop the run first.');
    const live = await this.prisma.post.count({ where: { videoId, status: { notIn: ['cancelled', 'failed'] } } });
    if (live) throw Errors.conflict('This video has scheduled posts. Cancel them on the Publish page first.');
    const v = await this.prisma.video.update({ where: { id: videoId }, data: { status: 'cancelled', statusReason: 'Cancelled by a teammate', version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.cancel', targetType: 'project', targetId: project.id, after: { videoId, seq: video.seq }, ip: a.ip });
    return this.detail(project, v);
  }
}
