// docs/27: a project's style references (the videos or images its videos should look like).
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { AddStyleReferenceBody, STYLE_REF_LIMITS, STYLE_REF_MIME, type StyleReferenceView, type StyleReferencesView } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { AuthContext, CurrentAuth } from '../../auth/public';
import { StyleService } from './style.service';

@Controller('projects/:id/style-references')
export class StyleController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly style: StyleService,
    private readonly audit: AuditService,
  ) {}

  private async project(a: AuthContext, id: string) {
    const p = await this.prisma.project.findFirst({ where: { id, workspaceId: a.workspaceId }, select: { id: true, status: true } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  @Get()
  async list(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<StyleReferencesView> {
    await this.project(a, id);
    const rows = await this.prisma.styleReference.findMany({ where: { projectId: id }, orderBy: { createdAt: 'asc' } });
    return { items: rows.map((r) => this.style.view(r)), limits: STYLE_REF_LIMITS };
  }

  /** Adds an uploaded file (POST /media/uploads first) as a reference; the worker analyses it. */
  @Post()
  @HttpCode(201)
  async add(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<StyleReferenceView> {
    const input = parse(AddStyleReferenceBody, body);
    const p = await this.project(a, id);
    if (p.status === 'archived') throw Errors.conflict('This project is archived.');
    const asset = await this.prisma.mediaAsset.findFirst({ where: { id: input.assetId, workspaceId: a.workspaceId }, select: { id: true, mime: true, name: true, projectId: true } });
    if (!asset) throw Errors.notFound('Media asset');
    if (!(STYLE_REF_MIME as readonly string[]).includes(asset.mime)) {
      throw Errors.validation({ assetId: 'Use a video (MP4, MOV, WebM) or an image (PNG, JPEG, WebP).' });
    }
    if (asset.projectId && asset.projectId !== id) throw Errors.validation({ assetId: 'This file belongs to another project.' });
    const count = await this.prisma.styleReference.count({ where: { projectId: id } });
    if (count >= STYLE_REF_LIMITS.maxPerProject) throw Errors.conflict(`A project can have up to ${STYLE_REF_LIMITS.maxPerProject} style references. Remove one first.`);
    if (await this.prisma.styleReference.findFirst({ where: { projectId: id, assetId: asset.id }, select: { id: true } })) throw Errors.conflict('This file is already a style reference of the project.');
    const now = new Date();
    const r = await this.prisma.$transaction(async (tx) => {
      const created = await tx.styleReference.create({
        data: {
          workspaceId: a.workspaceId, projectId: id, assetId: asset.id, kind: asset.mime.startsWith('video/') ? 'video' : 'image', name: asset.name,
          rightsConfirmedBy: a.userId, rightsConfirmedAt: now, createdBy: a.userId,
        },
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'style_reference.add', targetType: 'project', targetId: id, after: { styleReferenceId: created.id, assetId: asset.id, kind: created.kind, rightsConfirmed: true }, ip: a.ip }, tx);
      return created;
    });
    return this.style.view(r);
  }

  @Delete(':refId')
  @HttpCode(204)
  async remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('refId', ParseUUIDPipe) refId: string): Promise<void> {
    await this.project(a, id);
    const r = await this.prisma.styleReference.findFirst({ where: { id: refId, projectId: id } });
    if (!r) throw Errors.notFound('Style reference');
    await this.prisma.$transaction(async (tx) => {
      await tx.styleReference.delete({ where: { id: r.id } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'style_reference.remove', targetType: 'project', targetId: id, before: { styleReferenceId: r.id, assetId: r.assetId }, ip: a.ip }, tx);
    });
  }

  /** Analyse a failed reference again. */
  @Post(':refId/retry')
  async retry(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('refId', ParseUUIDPipe) refId: string): Promise<StyleReferenceView> {
    await this.project(a, id);
    const r = await this.prisma.styleReference.findFirst({ where: { id: refId, projectId: id } });
    if (!r) throw Errors.notFound('Style reference');
    if (r.status !== 'failed') throw Errors.conflict('Only a failed analysis can be retried.');
    const updated = await this.prisma.styleReference.update({ where: { id: r.id }, data: { status: 'queued', attempts: 0, error: null, lockedAt: null } });
    return this.style.view(updated);
  }
}
