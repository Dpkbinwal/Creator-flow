import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { Project } from '@prisma/client';
import { CreateProjectBody, ListQuery, UpdateProjectBody } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { page, parse, requireIfMatch, setEtag } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { ApiKeyAllowed, AuthContext, CurrentAuth } from '../../auth/public';

const view = (p: Project & { client?: { name: string } }) => ({
  ...p,
  budgetCap: p.budgetCap === null ? null : Number(p.budgetCap), // Decimal → number for JSON
  voiceSpeed: Number(p.voiceSpeed),
});

/** Projects (docs/09 §2.2). EDT+; scoped to the caller's workspace. */
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async find(workspaceId: string, id: string) {
    const p = await this.prisma.project.findFirst({ where: { id, workspaceId }, include: { client: { select: { name: true } } } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  @ApiKeyAllowed('read')
  @Get()
  async list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    const { cursor, limit, clientId } = parse(ListQuery, q);
    const rows = await this.prisma.project.findMany({
      where: { workspaceId: a.workspaceId, ...(clientId ? { clientId } : {}), ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { client: { select: { name: true } } },
    });
    const r = page(rows, limit);
    // Per-project video counts for the project cards: all videos, ones with a final render, ones published.
    const ids = r.items.map((p) => p.id);
    const vids = ids.length ? await this.prisma.video.findMany({ where: { projectId: { in: ids }, workspaceId: a.workspaceId }, select: { id: true, projectId: true, status: true } }) : [];
    const rendered = new Set(vids.length ? (await this.prisma.mediaVersion.findMany({ where: { videoId: { in: vids.map((v) => v.id) }, format: '9x16' }, select: { videoId: true }, distinct: ['videoId'] })).map((m) => m.videoId) : []);
    const counts = (pid: string) => {
      const mine = vids.filter((v) => v.projectId === pid && v.status !== 'cancelled');
      return { total: mine.length, rendered: mine.filter((v) => rendered.has(v.id)).length, published: mine.filter((v) => v.status === 'published').length };
    };
    return { ...r, items: r.items.map((p) => ({ ...view(p), videos: counts(p.id) })) };
  }

  @ApiKeyAllowed('write')
  @Post()
  async create(@CurrentAuth() a: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const input = parse(CreateProjectBody, body);
    const client = await this.prisma.client.findFirst({ where: { id: input.clientId, workspaceId: a.workspaceId } });
    if (!client) throw Errors.notFound('Client');
    if (client.archivedAt) throw Errors.conflict('This client is archived.');
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });

    const p = await this.prisma.$transaction(async (tx) => {
      const created = await tx.project.create({
        data: {
          workspaceId: a.workspaceId,
          clientId: client.id,
          title: input.title,
          videoMode: input.videoMode ?? ws.defaultVideoMode,
          platforms: input.platforms ?? client.defaultPlatforms,
          language: input.language ?? client.language,
          publishAt: input.publishAt ? new Date(input.publishAt) : null,
          noFreeTiers: input.noFreeTiers,
          budgetCap: input.budgetCap ?? null,
          topic: input.topic ?? null,
          brief: input.brief ?? null,
          motionWriter: input.motionWriter ?? null,
          stockFootage: input.stockFootage ?? false,
          extraFormats: input.extraFormats ?? [],
          ...(input.targetSeconds ? { targetSeconds: input.targetSeconds } : {}),
        },
        include: { client: { select: { name: true } } },
      });
      // docs/23: every project starts with Video #1; its settings are the project's until the video overrides them.
      await tx.video.create({ data: { workspaceId: a.workspaceId, projectId: created.id, clientId: client.id, seq: 1, createdBy: a.userId } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.create', targetType: 'project', targetId: created.id, after: view(created), ip: a.ip }, tx);
      return created;
    });
    res.status(201);
    setEtag(res, p.version);
    return view(p);
  }

  @ApiKeyAllowed('read')
  @Get(':id')
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.find(a.workspaceId, id);
    setEtag(res, p.version);
    return view(p);
  }

  @Patch(':id')
  async update(
    @CurrentAuth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(UpdateProjectBody, body);
    const version = requireIfMatch(ifMatch);
    const before = await this.find(a.workspaceId, id);
    const data = {
      ...input,
      ...(input.publishAt !== undefined ? { publishAt: input.publishAt ? new Date(input.publishAt) : null } : {}),
    };
    const updated = await this.prisma.$transaction(async (tx) => {
      const r = await tx.project.updateMany({ where: { id, workspaceId: a.workspaceId, version }, data: { ...data, version: { increment: 1 } } });
      if (r.count === 0) throw Errors.precondition('This project was changed by someone else. Reload and try again.', { currentVersion: before.version });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.update', targetType: 'project', targetId: id, before: view(before), after: input, ip: a.ip }, tx);
      return tx.project.findUniqueOrThrow({ where: { id }, include: { client: { select: { name: true } } } });
    });
    setEtag(res, updated.version);
    return view(updated);
  }
}
