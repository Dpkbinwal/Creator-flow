import { Injectable } from '@nestjs/common';
import type { MediaVersion, QcReport, StepTask } from '@prisma/client';
import { effectiveMode, type MediaVersionView, type QcCheck, type QcReportView, type SceneStage, type VideoMode, type VideoSceneView, type VideoView, type NodeId } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { resolveVideo } from '../../../platform/videos';
import { AiGateway } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
import { runStoryboard, sceneSig } from './storyboard-lineage';

const stage = (status: string | undefined, stepStatus?: string): SceneStage =>
  status === 'succeeded' ? 'done' : status === 'failed' ? (stepStatus === 'waiting_gate' ? 'waiting' : 'failed') : status === 'running' || status === 'failed_retryable' ? 'running' : 'pending';

/** Which video: a video id, or a project id = that project's newest video (docs/23). */
export type VideoRef = { videoId: string } | { projectId: string };

/** Video Studio and final versions (FR-VID-01..05, FR-MOT-04/05, FR-REN-03, FR-QC-01). */
@Injectable()
export class ProductionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
  ) {}

  private async project(a: AuthContext, projectId: string) {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  private async names(ids: (string | null)[]) {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    const users = want.length ? await this.prisma.user.findMany({ where: { id: { in: want } }, select: { id: true, name: true } }) : [];
    return new Map(users.map((u) => [u.id, u.name]));
  }

  versionView(v: MediaVersion, extras: MediaVersion[] = []): MediaVersionView {
    const mine = extras.filter((x) => x.version === v.version && x.format !== v.format);
    return {
      ...(mine.length ? { extraFormats: mine.map((x) => ({ id: x.id, format: x.format, width: x.width, height: x.height, sizeBytes: x.sizeBytes, url: this.media.fileUrl(x.assetId), downloadUrl: `${this.media.fileUrl(x.assetId)}?download=1` })) } : {}),
      id: v.id, version: v.version, format: v.format, url: this.media.fileUrl(v.assetId), downloadUrl: `${this.media.fileUrl(v.assetId)}?download=1`,
      thumbUrl: v.thumbAssetId ? this.media.fileUrl(v.thumbAssetId) : null, sha256: v.sha256, durationMs: v.durationMs, width: v.width, height: v.height,
      fps: v.fps, sizeBytes: v.sizeBytes, runId: v.runId, createdAt: v.createdAt.toISOString(), qcStatus: v.qcStatus as MediaVersionView['qcStatus'],
    };
  }

  async qcView(r: QcReport | null): Promise<QcReportView | null> {
    if (!r) return null;
    const names = await this.names([r.overriddenBy]);
    return {
      id: r.id, overall: r.overall as QcReportView['overall'], checks: r.checks as unknown as QcCheck[], createdAt: r.createdAt.toISOString(), unchecked: Array.isArray(r.unchecked) ? (r.unchecked as string[]) : [],
      override: r.overriddenAt ? { by: names.get(r.overriddenBy!) ?? 'A teammate', reason: r.overrideReason!, at: r.overriddenAt.toISOString() } : null,
    };
  }

  /** `lite` (docs/35 B5): skips Motion previews (signed URLs), older versions and reframed copies; for phones. */
  async video(a: AuthContext, ref: VideoRef, opts: { lite?: boolean } = {}): Promise<VideoView> {
    const { project: p, video, settings } = await resolveVideo(this.prisma, a.workspaceId, ref);
    const projectId = p.id;
    const videoId = video.id;
    // The latest run that includes video generation, else the latest run.
    const runs = await this.prisma.workflowRun.findMany({ where: { videoId }, orderBy: { createdAt: 'desc' }, take: 10, include: { steps: { where: { node: { in: ['story', 'image', 'video'] } }, include: { tasks: true } } } });
    const run = runs.find((r) => r.steps.some((s) => s.node === 'video' && s.status !== 'disabled')) ?? runs[0] ?? null;
    const imageStep = run?.steps.find((s) => s.node === 'image');
    const videoStep = run?.steps.find((s) => s.node === 'video');
    // docs/35 G2: the run's storyboard with every scene edit saved since: what Regenerate scene and the render use.
    const sb = await runStoryboard(this.prisma, run?.id ?? null, videoId);

    const taskOf = (tasks: StepTask[] | undefined, n: number) => tasks?.find((t) => t.sceneNo === n);
    const costs = run ? await this.prisma.aiUsage.groupBy({ by: ['taskId'], where: { runId: run.id, taskId: { not: null } }, _sum: { cost: true } }) : [];
    const costOf = new Map(costs.map((c) => [c.taskId, Number(c._sum.cost ?? 0)]));
    const latestSb = sb ? await this.prisma.storyboard.findFirst({ where: { videoId }, orderBy: { version: 'desc' }, select: { id: true, scenes: { select: { sceneNo: true, videoModeOverride: true, assetId: true, entityIds: true } } } }) : null;
    const motions = opts.lite ? [] : await this.prisma.motionVersion.findMany({ where: { videoId }, orderBy: { version: 'desc' } });

    const scenes: VideoSceneView[] = [];
    for (const s of sb?.scenes ?? []) {
      const it = taskOf(imageStep?.tasks, s.sceneNo);
      const vt = taskOf(videoStep?.tasks, s.sceneNo);
      const io = (it?.output ?? null) as { imageAssetId?: string; providerId?: string; skipped?: string } | null;
      const vo = (vt?.output ?? null) as { clipAssetId?: string; thumbAssetId?: string; providerId?: string; mode?: VideoMode } | null;
      const m = motions.find((x) => x.sceneNo === s.sceneNo);
      // An override saved after this run's storyboard lives in a newer storyboard version.
      const later = latestSb && latestSb.id !== sb!.id ? latestSb.scenes.find((x) => x.sceneNo === s.sceneNo) : undefined;
      const override = later ? later.videoModeOverride : s.videoModeOverride;
      // Out of date: the picture or clip was made from an earlier state of this scene (made before docs/35 G2 = unknown).
      const sig = sceneSig(later ? { ...s, videoModeOverride: later.videoModeOverride, assetId: later.assetId, entityIds: later.entityIds } : s);
      const madeFrom = [(it?.output as { sceneSig?: string } | null)?.sceneSig, (vt?.output as { sceneSig?: string } | null)?.sceneSig].filter(Boolean);
      scenes.push({
        sceneNo: s.sceneNo, durationMs: s.durationMs, caption: s.caption, narration: s.narration, prompt: s.prompt,
        mode: effectiveMode(override, settings.videoMode as VideoMode), modeOverridden: !!override,
        image: {
          stage: io?.skipped ? 'done' : stage(it?.status, imageStep?.status), url: io?.imageAssetId ? this.media.fileUrl(io.imageAssetId) : null,
          thumbUrl: io?.imageAssetId ? this.media.fileUrl(io.imageAssetId) : null, providerId: io?.providerId ?? null, error: it?.error ?? null, attempt: it?.attempt ?? 0,
        },
        clip: {
          stage: stage(vt?.status, videoStep?.status), url: vo?.clipAssetId ? this.media.fileUrl(vo.clipAssetId) : null,
          thumbUrl: vo?.thumbAssetId ? this.media.fileUrl(vo.thumbAssetId) : io?.imageAssetId ? this.media.fileUrl(io.imageAssetId) : null,
          providerId: vo?.providerId ?? null, error: vt?.error ?? null, attempt: vt?.attempt ?? 0,
          costUsd: Math.round(((costOf.get(it?.id ?? '') ?? 0) + (costOf.get(vt?.id ?? '') ?? 0)) * 1e6) / 1e6,
          mode: vo?.clipAssetId ? vo.mode ?? null : null,
        },
        outdated: madeFrom.some((x) => x !== sig),
        motion: m ? {
          versionId: m.id, version: m.version, status: m.status as 'valid' | 'repaired' | 'failed', problems: m.problems, writerProviderId: m.writerProviderId,
          htmlUrl: `${this.media.fileUrl(m.htmlAssetId)}?download=1`,
          // The preview is served from the storage origin, not the app's: a sandboxed iframe there can't touch app cookies or storage (TC-MOT-06).
          previewUrl: await this.media.signedUrl(m.previewAssetId ?? m.htmlAssetId, 900, undefined, { preview: true }), // FR-MOT-04
          createdAt: m.createdAt.toISOString(),
        } : null,
      });
    }

    const versions = await this.prisma.mediaVersion.findMany({ where: { videoId, master: true }, orderBy: { version: 'desc' }, include: { qc: true }, ...(opts.lite ? { take: 1 } : {}) });
    const extras = opts.lite ? [] : await this.prisma.mediaVersion.findMany({ where: { videoId, master: false } });
    const final = versions[0] ?? null;
    const nodes = run ? (await this.prisma.workflowStep.findMany({ where: { runId: run.id, status: { not: 'disabled' } }, select: { node: true } })).map((x) => x.node as NodeId) : [];
    // docs/35 G22: priced on this video's scenes, each in its own mode and length.
    const shape = { targetSeconds: settings.targetSeconds, scenes: scenes.map((s) => ({ durationMs: s.durationMs, videoModeOverride: s.modeOverridden ? s.mode : null, assetId: sb?.scenes.find((x) => x.sceneNo === s.sceneNo)?.assetId ?? null })) };
    const estimate = nodes.length ? await this.gateway.estimate(a.workspaceId, nodes, projectId, settings.videoMode as VideoMode, shape) : { costUsd: 0 };
    return {
      projectId, videoId, runId: run?.id ?? null, runStatus: run?.status ?? null, videoMode: settings.videoMode as VideoMode, storyboardVersion: sb?.version ?? null,
      scenes, final: final ? this.versionView(final, extras) : null, versions: versions.map((v) => this.versionView(v, extras)), qc: await this.qcView(final?.qc ?? null),
      estimateUsd: estimate.costUsd, actualUsd: run ? Number(run.costActual) : 0,
    };
  }

  /** Project route = the project default; video route = that video's own mode (docs/23). */
  async setMode(a: AuthContext, ref: VideoRef, videoMode: VideoMode) {
    if ('videoId' in ref) {
      const { project, video, settings } = await resolveVideo(this.prisma, a.workspaceId, ref);
      await this.prisma.video.update({ where: { id: video.id }, data: { videoMode, version: { increment: 1 } } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.video_mode', targetType: 'project', targetId: project.id, before: { videoMode: settings.videoMode }, after: { videoMode, videoId: video.id }, ip: a.ip });
      return { videoMode };
    }
    const projectId = ref.projectId;
    const p = await this.project(a, projectId);
    await this.prisma.project.update({ where: { id: projectId }, data: { videoMode, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.video_mode', targetType: 'project', targetId: projectId, before: { videoMode: p.videoMode }, after: { videoMode }, ip: a.ip });
    return { videoMode };
  }

  async versions(a: AuthContext, ref: VideoRef) {
    const { video } = await resolveVideo(this.prisma, a.workspaceId, ref);
    const rows = await this.prisma.mediaVersion.findMany({ where: { videoId: video.id }, orderBy: { version: 'desc' } });
    // The masters (docs/29 V9: in the project's format), each with its reframed copies (FR-REN-04).
    return { items: rows.filter((v) => v.master).map((v) => this.versionView(v, rows)) };
  }

  async qc(a: AuthContext, versionId: string) {
    const v = await this.prisma.mediaVersion.findFirst({ where: { id: versionId, workspaceId: a.workspaceId }, include: { qc: true } });
    if (!v) throw Errors.notFound('Media version');
    if (!v.qc) throw Errors.notFound('QC report');
    return this.qcView(v.qc);
  }
}
