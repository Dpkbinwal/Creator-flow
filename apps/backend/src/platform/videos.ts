// Multi-video projects (docs/23, ADR-013). Every per-video row (run, script, storyboard, voice, media version,
// approval, post) belongs to one Video; a Video's settings are overrides on top of its Project's defaults.
import { Prisma, type PrismaClient, type Project, type StyleLock, type Video, type VideoStatus } from '@prisma/client';
import { isScriptLanguage, QUALITY_TIERS, videoStyleDef, type QualityTier, type ScriptLanguage, type SocialPlatform, type VideoStyleId } from '@cf/shared';
import { Errors } from './errors';

type Db = PrismaClient | Prisma.TransactionClient;

/** What the pipeline uses for a video: its own value when set, else the project's. */
export interface VideoSettings {
  title: string;
  topic: string | null;
  language: ScriptLanguage;
  targetSeconds: number;
  videoMode: Project['videoMode'];
  voice: string | null;
  voiceSpeed: number;
  platforms: SocialPlatform[];
  publishAt: Date | null;
  /** docs/34: the named style (null = none), its tier and the chosen hero seconds (null = the tier's default). */
  style: VideoStyleId | null;
  qualityTier: QualityTier;
  heroSeconds: number | null;
}

export function videoTitle(project: Pick<Project, 'title'>, video: Pick<Video, 'title' | 'seq'>) {
  return video.title ?? (video.seq === 1 ? project.title : `${project.title} #${video.seq}`);
}

/** docs/34 Phase 5: a project with its style lock loaded (resolveVideo / runVideo load it). */
export type ProjectWithLock = Project & { styleLock?: Pick<StyleLock, 'style' | 'qualityTier'> | null };

/** The project's style lock applies to a video unless the video picked a different style of its own. */
export const lockApplies = (project: ProjectWithLock, video: Pick<Video, 'style'>) =>
  !!project.styleLock && (video.style === null || video.style === project.styleLock.style);

export function settingsOf(project: ProjectWithLock, video: Video): VideoSettings {
  const lang = video.language ?? project.language;
  const lock = lockApplies(project, video) ? project.styleLock! : null;
  return {
    title: videoTitle(project, video),
    topic: video.topic ?? project.topic,
    language: isScriptLanguage(lang) ? lang : 'en',
    targetSeconds: video.targetSeconds ?? project.targetSeconds,
    videoMode: video.videoMode ?? project.videoMode,
    voice: video.voice ?? project.voice,
    voiceSpeed: Number(video.voiceSpeed ?? project.voiceSpeed),
    platforms: (video.platforms.length ? video.platforms : project.platforms) as SocialPlatform[],
    publishAt: video.slotAt ?? (video.seq === 1 ? project.publishAt : null),
    // Precedence: the video's own value → the project's style lock (pilot → series) → the project default.
    style: (videoStyleDef(video.style ?? lock?.style ?? project.defaultStyle ?? '')?.id ?? null),
    qualityTier: ([video.qualityTier, lock?.qualityTier, project.defaultQualityTier].find((t): t is QualityTier => QUALITY_TIERS.includes(t as QualityTier)) ?? 'standard'),
    heroSeconds: video.heroSeconds ?? null,
  };
}

/** The project's newest video; creates Video #1 for a project that has none (projects made before videos, tests). */
export async function latestVideo(db: Db, project: Pick<Project, 'id' | 'workspaceId' | 'clientId'>): Promise<Video> {
  const v = await db.video.findFirst({ where: { projectId: project.id }, orderBy: { seq: 'desc' } });
  if (v) return v;
  await db.video.createMany({ data: [{ workspaceId: project.workspaceId, projectId: project.id, clientId: project.clientId, seq: 1 }], skipDuplicates: true });
  return db.video.findFirstOrThrow({ where: { projectId: project.id }, orderBy: { seq: 'desc' } });
}

export interface VideoScope { project: ProjectWithLock; video: Video; settings: VideoSettings }

/**
 * Resolves the video a request is about, inside the caller's workspace (404 otherwise).
 * `{ videoId }` = that video; `{ projectId }` = the project's newest video (the pre-multi-video project routes).
 */
export async function resolveVideo(db: Db, workspaceId: string, ref: { videoId: string } | { projectId: string }): Promise<VideoScope> {
  if ('videoId' in ref) {
    const video = await db.video.findFirst({ where: { id: ref.videoId, workspaceId } });
    if (!video) throw Errors.notFound('Video');
    const project = await db.project.findUniqueOrThrow({ where: { id: video.projectId }, include: { styleLock: true } });
    return { project, video, settings: settingsOf(project, video) };
  }
  const project = await db.project.findFirst({ where: { id: ref.projectId, workspaceId }, include: { styleLock: true } });
  if (!project) throw Errors.notFound('Project');
  const video = await latestVideo(db, project);
  return { project, video, settings: settingsOf(project, video) };
}

/** The video a run belongs to, with its project and effective settings (pipeline steps). */
export async function runVideo(db: Db, run: { projectId: string; videoId: string }): Promise<VideoScope> {
  const [project, video] = await Promise.all([db.project.findUniqueOrThrow({ where: { id: run.projectId }, include: { styleLock: true } }), db.video.findUniqueOrThrow({ where: { id: run.videoId } })]);
  return { project, video, settings: settingsOf(project, video) };
}

const FINAL: VideoStatus[] = ['skipped', 'cancelled'];

/**
 * Recomputes a video's status from what happened to it (latest run, approvals, posts). Called after a run starts or
 * ends, an approval changes, or a post changes. `late` (set by the planner) is kept until the video is approved;
 * skipped / cancelled are final.
 */
export async function refreshVideoStatus(db: Db, videoId: string): Promise<VideoStatus | null> {
  const rows = await db.$queryRaw<{ status: VideoStatus; next: VideoStatus }[]>(Prisma.sql`
    SELECT v.status,
      (CASE
        WHEN EXISTS (SELECT 1 FROM posts x WHERE x.video_id = v.id AND x.status = 'published') THEN 'published'
        WHEN EXISTS (SELECT 1 FROM posts x WHERE x.video_id = v.id AND x.status NOT IN ('cancelled', 'failed')) THEN 'scheduled'
        WHEN EXISTS (SELECT 1 FROM approvals x WHERE x.video_id = v.id AND x.status = 'approved') THEN 'approved'
        WHEN v.status = 'late' THEN 'late'
        WHEN EXISTS (SELECT 1 FROM approvals x WHERE x.video_id = v.id AND x.status IN ('pending', 'changes_requested')) THEN 'in_review'
        WHEN (SELECT r.status::text FROM workflow_runs r WHERE r.video_id = v.id ORDER BY r.started_at DESC LIMIT 1) IN ('running', 'paused', 'waiting') THEN 'producing'
        WHEN (SELECT r.status::text FROM workflow_runs r WHERE r.video_id = v.id ORDER BY r.started_at DESC LIMIT 1) = 'failed' THEN 'failed'
        WHEN EXISTS (SELECT 1 FROM posts x WHERE x.video_id = v.id AND x.status = 'failed') THEN 'failed'
        ELSE 'planned'
      END)::"VideoStatus" AS next
    FROM videos v WHERE v.id = ${videoId}::uuid`);
  const r = rows[0];
  if (!r) return null;
  if (FINAL.includes(r.status) || r.status === r.next) return r.status;
  await db.video.update({ where: { id: videoId }, data: { status: r.next, version: { increment: 1 } } });
  return r.next;
}

/** Same, never throwing (status is a convenience view; it must not fail the work that triggered it). */
export function touchVideo(db: Db, videoId: string | null | undefined) {
  if (!videoId) return Promise.resolve(null);
  return refreshVideoStatus(db, videoId).catch(() => null);
}
