import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { MediaPatchBody, MediaQuery, UPLOAD_MAX_BYTES, UPLOAD_MIME, UploadQuery, type MediaItemView } from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { AuthContext, CurrentAuth } from '../../auth/public';
import { MediaService } from './media.service';
import { matchesMime, peek } from './sniff';

const EXT: Record<string, string> = { 'video/mp4': 'mp4', 'text/html': 'html', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'image/png': 'png', 'image/jpeg': 'jpg', 'application/json': 'json', 'text/x-ssa': 'ass', 'application/zip': 'zip' };

/** Media files and the Media Library (docs/09 §2.5). Files are reached through short-lived signed URLs (docs/11). */
@Controller('media')
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Any signed-in member of the asset's workspace. Other workspaces get 404 (existence is never leaked). `?download=1` saves it. */
  @Get(':id/file')
  async file(@Param('id') id: string, @Query('download') download: string | undefined, @CurrentAuth() auth: AuthContext, @Res() res: Response) {
    const asset = await this.media.findInWorkspace(id, auth.workspaceId);
    if (!asset) throw Errors.notFound('Media asset');
    const name = download ? (asset.name ?? `${asset.kind}-${asset.id.slice(0, 8)}.${EXT[asset.mime] ?? 'bin'}`) : undefined;
    const url = await this.media.signedUrl(asset.id, undefined, name);
    res.setHeader('Cache-Control', 'private, no-store'); // the target expires; never cache the redirect
    res.redirect(302, url);
  }

  /** The Media Library (FR-MED-01): every asset by type, project, client and date; newest first, cursor-paged. */
  @Get()
  async list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    const f = parse(MediaQuery, q);
    const projectIds = f.clientId ? (await this.prisma.project.findMany({ where: { workspaceId: a.workspaceId, clientId: f.clientId }, select: { id: true } })).map((p) => p.id) : null;
    const rows = await this.prisma.mediaAsset.findMany({
      where: {
        workspaceId: a.workspaceId,
        // Internal plumbing (timings, previews, thumbnails) is hidden unless asked for by kind.
        ...(f.kind ? { kind: f.kind } : { kind: { notIn: ['timings', 'preview', 'thumbnail'] } }),
        ...(f.projectId ? { projectId: f.projectId } : projectIds ? { projectId: { in: projectIds } } : {}),
        ...(f.from || f.to ? { createdAt: { ...(f.from ? { gte: new Date(f.from) } : {}), ...(f.to ? { lte: new Date(f.to) } : {}) } } : {}),
        ...(f.cursor ? { id: { lt: f.cursor } } : {}),
        ...(f.archived === 'no' ? { archivedAt: null } : f.archived === 'yes' ? { archivedAt: { not: null } } : {}),
      },
      orderBy: { id: 'desc' },
      take: f.limit + 1,
    });
    const page = rows.slice(0, f.limit);
    const projects = new Map((await this.prisma.project.findMany({ where: { id: { in: [...new Set(page.map((r) => r.projectId).filter((x): x is string => !!x))] } }, select: { id: true, title: true, client: { select: { name: true } } } })).map((p) => [p.id, p]));
    // Thumbnails for clips and renders were stored next to them by the pipeline (same run, kind thumbnail).
    const thumbs = await this.prisma.mediaVersion.findMany({ where: { assetId: { in: page.map((r) => r.id) } }, select: { assetId: true, thumbAssetId: true } });
    const thumbOf = new Map(thumbs.map((t) => [t.assetId, t.thumbAssetId]));
    const items: MediaItemView[] = page.map((r) => {
      const p = r.projectId ? projects.get(r.projectId) : undefined;
      const thumb = r.kind === 'image' || (r.kind === 'upload' && r.mime.startsWith('image/')) ? r.id : thumbOf.get(r.id) ?? null;
      return {
        id: r.id, kind: r.kind, mime: r.mime, bytes: r.bytes, durationMs: r.durationMs, projectId: r.projectId, projectTitle: p?.title ?? null, clientName: p?.client.name ?? null,
        providerId: r.providerId, createdAt: r.createdAt.toISOString(), url: this.media.fileUrl(r.id), thumbUrl: thumb ? this.media.fileUrl(thumb) : null, name: r.name,
        archivedAt: r.archivedAt?.toISOString() ?? null,
      };
    });
    return { items, nextCursor: rows.length > f.limit ? page[page.length - 1].id : null };
  }

  /** docs/35 G33: rename (the download name) and archive / restore. Any member; audited. */
  @Patch(':id')
  async patch(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(MediaPatchBody, body);
    const asset = await this.media.findInWorkspace(id, a.workspaceId);
    if (!asset) throw Errors.notFound('Media asset');
    const row = await this.prisma.mediaAsset.update({
      where: { id, workspaceId: a.workspaceId },
      data: { ...(b.name !== undefined ? { name: b.name } : {}), ...(b.archived !== undefined ? { archivedAt: b.archived ? asset.archivedAt ?? new Date() : null } : {}) },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: b.archived === undefined ? 'media.rename' : b.archived ? 'media.archive' : 'media.restore', targetType: 'media', targetId: id, before: { name: asset.name, archived: !!asset.archivedAt }, after: { name: row.name, archived: !!row.archivedAt }, ip: a.ip });
    return { id, name: row.name, archivedAt: row.archivedAt?.toISOString() ?? null };
  }

  /** docs/35 G33: refused (409, with where it is used) while anything still points at it; the stored file goes too. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    const asset = await this.media.findInWorkspace(id, a.workspaceId);
    if (!asset) throw Errors.notFound('Media asset');
    const uses = await this.media.usage(id);
    if (uses.length) {
      throw Errors.conflict(`This file is still used by ${uses.map((u) => (u.count > 1 ? `${u.count}× ${u.what.replace(/^an? /, '')}` : u.what)).join(', ')}. Archive it instead, or remove it there first.`, { uses });
    }
    await this.prisma.mediaAsset.delete({ where: { id, workspaceId: a.workspaceId } });
    await this.media.deleteUnreferencedObjects(a.workspaceId, [asset.storageKey]).catch(() => 0); // retention sweeps any leftover
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'media.delete', targetType: 'media', targetId: id, before: { kind: asset.kind, name: asset.name, mime: asset.mime, bytes: asset.bytes, sha256: asset.sha256 }, ip: a.ip });
  }

  /**
   * Upload (FR-MED-02): the raw file is the request body (Content-Type = its type, Content-Length required, ≤ 500 MB).
   * Streamed to storage through the API, so there is no bucket CORS and the checksum is computed on the way.
   */
  @Post('uploads')
  @HttpCode(201)
  async upload(@CurrentAuth() a: AuthContext, @Query() q: unknown, @Req() req: Request) {
    const { filename, projectId } = parse(UploadQuery, q);
    const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (!(UPLOAD_MIME as readonly string[]).includes(mime)) throw new AppError(415, 'VALIDATION_FAILED', `Unsupported file type ${mime || '(none)'}. Allowed: images (PNG, JPEG, WebP), video (MP4, MOV), audio (MP3, WAV, M4A).`);
    const bytes = Number(req.headers['content-length']);
    if (!Number.isInteger(bytes) || bytes <= 0) throw new AppError(411, 'VALIDATION_FAILED', 'Content-Length is required.');
    if (bytes > UPLOAD_MAX_BYTES) throw new AppError(413, 'VALIDATION_FAILED', 'Files can be up to 500 MB.');
    if (projectId && !(await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId }, select: { id: true } }))) throw Errors.notFound('Project');
    const { head, stream } = await peek(req);
    if (!matchesMime(head, mime)) throw new AppError(415, 'VALIDATION_FAILED', `The file's contents are not ${mime}. Upload the original file, not a renamed one.`);
    const asset = await this.media.putStream({ workspaceId: a.workspaceId, projectId: projectId ?? null, mime, bytes, name: filename, stream, idempotencyKey: `upload:${a.workspaceId}:${Date.now()}:${Math.random().toString(36).slice(2)}` });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'media.upload', targetType: 'media', targetId: asset.id, after: { filename, mime, bytes, sha256: asset.sha256 }, ip: a.ip });
    return { id: asset.id, sha256: asset.sha256, bytes: asset.bytes, url: this.media.fileUrl(asset.id) };
  }
}
