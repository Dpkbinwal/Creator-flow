import { Injectable } from '@nestjs/common';
import { Prisma, type StyleLock } from '@prisma/client';
import { videoStyleDef, type QualityTier, type StyleLockView, type VideoStyleId } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { resolveVideo, videoTitle } from '../../../platform/videos';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';

/**
 * docs/34 Phase 5 "make one first, then the series": a finished pilot video's look (named style and tier, the
 * storyboard's character and its reference image, the caption style) is locked on the project. Every other video of
 * the project then starts from it (its own style choice still wins), so the series keeps one face and one look.
 */
@Injectable()
export class StyleLockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
  ) {}

  private async view(l: StyleLock): Promise<StyleLockView> {
    const db = this.prisma.tenant(l.workspaceId);
    const [project, video, version] = await Promise.all([
      db.project.findUniqueOrThrow({ where: { id: l.projectId } }),
      db.video.findUnique({ where: { id: l.pilotVideoId } }),
      l.pilotVersionId ? db.mediaVersion.findUnique({ where: { id: l.pilotVersionId }, select: { version: true } }) : null,
    ]);
    return {
      id: l.id, projectId: l.projectId, pilotVideoId: l.pilotVideoId, pilotTitle: video ? videoTitle(project, video) : 'A deleted video', pilotVersion: version?.version ?? null,
      style: (l.style as VideoStyleId | null) ?? null, qualityTier: (l.qualityTier as QualityTier | null) ?? null, recipeVersion: l.recipeVersion,
      character: (l.character as { description?: string } | null)?.description ?? null,
      characterRefUrl: l.characterRefAssetId ? this.media.fileUrl(l.characterRefAssetId) : null, captionStyle: l.captionStyle,
      createdBy: l.createdBy, createdAt: l.createdAt.toISOString(),
    };
  }

  async get(a: AuthContext, projectId: string): Promise<StyleLockView | null> {
    Policy.assert(a, 'project.read');
    const db = this.prisma.tenant(a.workspaceId);
    if (!(await db.project.findUnique({ where: { id: projectId } }))) throw Errors.notFound('Project');
    const l = await db.styleLock.findUnique({ where: { projectId } });
    return l ? this.view(l) : null;
  }

  /** Locks (or re-locks) the project's look to a finished pilot video of the same project. */
  async lock(a: AuthContext, projectId: string, videoId: string): Promise<StyleLockView> {
    Policy.assert(a, 'project.update');
    const db = this.prisma.tenant(a.workspaceId);
    const { project, video, settings } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (project.id !== projectId) throw Errors.validation([{ path: ['videoId'], message: 'The pilot must be a video of this project.' }]);
    if (project.status === 'archived') throw Errors.conflict('This project is archived.');
    const version = await db.mediaVersion.findFirst({ where: { videoId: video.id, master: true }, orderBy: { version: 'desc' } });
    if (!version) throw Errors.conflict('Render the pilot video first: a style lock copies a finished video.');
    if (version.qcStatus === 'fail') throw Errors.conflict('The pilot failed quality control. Fix it, or override QC with a reason, before locking its look.');
    const sb = await db.storyboard.findFirst({ where: { videoId: video.id }, orderBy: { version: 'desc' } });
    const def = settings.style ? videoStyleDef(settings.style) ?? null : null;
    const character = (sb?.character as { description?: string } | null)?.description?.trim() ? (sb!.character as { description: string }) : null;
    const captionStyle = video.captionStyle ?? def?.recipe.captionStyle ?? null;
    if (!def && !character && !captionStyle) throw Errors.conflict('The pilot has no named style, character or caption style to lock.');
    const data = {
      pilotVideoId: video.id, pilotVersionId: version.id, style: def?.id ?? null, qualityTier: def ? settings.qualityTier : null, recipeVersion: def?.version ?? null,
      character: character ? { description: character.description.slice(0, 600) } : Prisma.DbNull, characterRefAssetId: character ? sb!.characterRefAssetId : null,
      captionStyle, createdBy: a.userId, createdAt: new Date(),
    };
    const before = await db.styleLock.findUnique({ where: { projectId } });
    const l = await db.styleLock.upsert({
      where: { projectId },
      create: { workspaceId: a.workspaceId, projectId, ...data },
      update: data,
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.style_lock', targetType: 'project', targetId: projectId, before: before ? { pilotVideoId: before.pilotVideoId, style: before.style } : null, after: { pilotVideoId: video.id, mediaVersionId: version.id, style: l.style, qualityTier: l.qualityTier }, ip: a.ip });
    return this.view(l);
  }

  async unlock(a: AuthContext, projectId: string): Promise<void> {
    Policy.assert(a, 'project.update');
    const db = this.prisma.tenant(a.workspaceId);
    if (!(await db.project.findUnique({ where: { id: projectId } }))) throw Errors.notFound('Project');
    const r = await db.styleLock.deleteMany({ where: { projectId } });
    if (r.count) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.style_unlock', targetType: 'project', targetId: projectId, ip: a.ip });
  }
}
