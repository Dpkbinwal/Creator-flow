import { Injectable } from '@nestjs/common';
import type { Project } from '@prisma/client';
import { opportunityDefaults, type CreateProjectBody, type ProjectListQuery, type UpdateProjectBody } from '@cf/shared';
import type { z } from 'zod';
import { Errors } from '../../../platform/errors';
import { page } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { plainTx } from '../../../platform/tenant';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';

export const projectView = (p: Project & { client?: { name: string } }) => ({
  ...p,
  budgetCap: p.budgetCap === null ? null : Number(p.budgetCap), // Decimal → number for JSON
  voiceSpeed: Number(p.voiceSpeed),
});
export type ProjectView = ReturnType<typeof projectView>;

/**
 * docs/29 §5.2 application service for projects: the one place their rules live (client must be active, Video #1 is
 * created with the project, optimistic versioning, audit). Controllers, MCP tools, agent tools and webhooks call it;
 * each method asserts the policy for the actor, so a caller outside HTTP cannot skip the check.
 */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async find(workspaceId: string, id: string) {
    const p = await this.prisma.tenant(workspaceId).project.findFirst({ where: { id }, include: { client: { select: { name: true } } } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  async list(a: AuthContext, q: z.infer<typeof ProjectListQuery>) {
    Policy.assert(a, 'project.read');
    const { cursor, limit, clientId, kind } = q;
    const db = this.prisma.tenant(a.workspaceId);
    const rows = await db.project.findMany({
      where: { ...(clientId ? { clientId } : {}), ...(kind ? { kind } : {}), ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { client: { select: { name: true } } },
    });
    const r = page(rows, limit);
    // Per-project video counts for the project cards: all videos, ones with a final render, ones published.
    const ids = r.items.map((p) => p.id);
    const vids = ids.length ? await db.video.findMany({ where: { projectId: { in: ids } }, select: { id: true, projectId: true, status: true } }) : [];
    const rendered = new Set(vids.length ? (await db.mediaVersion.findMany({ where: { videoId: { in: vids.map((v) => v.id) }, master: true }, select: { videoId: true }, distinct: ['videoId'] })).map((m) => m.videoId) : []);
    const counts = (pid: string) => {
      const mine = vids.filter((v) => v.projectId === pid && v.status !== 'cancelled');
      return { total: mine.length, rendered: mine.filter((v) => rendered.has(v.id)).length, published: mine.filter((v) => v.status === 'published').length };
    };
    return { ...r, items: r.items.map((p) => ({ ...projectView(p), videos: counts(p.id) })) };
  }

  async create(a: AuthContext, input: z.infer<typeof CreateProjectBody>): Promise<ProjectView> {
    Policy.assert(a, 'project.create');
    const db = this.prisma.tenant(a.workspaceId);
    const client = await db.client.findFirst({ where: { id: input.clientId } });
    if (!client) throw Errors.notFound('Client');
    if (client.archivedAt) throw Errors.conflict('This client is archived.');
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
    if (input.motionTemplateKey) await this.assertTemplate(a.workspaceId, input.motionTemplateKey);
    const opp = input.opportunityId
      ? await this.prisma.intelOpportunity.findFirst({ where: { id: input.opportunityId, workspaceId: a.workspaceId, clientId: client.id } })
      : null;
    if (input.opportunityId && !opp) throw Errors.notFound('Opportunity');
    const fromOpp = opp ? opportunityDefaults({ ...opp, lengthSeconds: opp.lengthS }) : null;

    const p = await db.$transaction(async (tx) => {
      const created = await tx.project.create({
        data: {
          workspaceId: a.workspaceId,
          clientId: client.id,
          title: input.title,
          videoMode: input.videoMode ?? ws.defaultVideoMode,
          platforms: input.platforms ?? fromOpp?.platforms ?? client.defaultPlatforms,
          language: input.language ?? client.language,
          publishAt: input.publishAt ? new Date(input.publishAt) : null,
          noFreeTiers: input.noFreeTiers,
          budgetCap: input.budgetCap ?? null,
          topic: input.topic ?? fromOpp?.topic ?? null,
          brief: input.brief ?? fromOpp?.brief ?? null,
          opportunityId: opp?.id ?? null,
          motionWriter: input.motionWriter ?? null,
          stockFootage: input.stockFootage ?? false,
          extraFormats: input.extraFormats ?? [],
          aspectRatio: input.aspectRatio ?? '9x16',
          motionTemplateKey: input.motionTemplateKey ?? null,
          defaultStyle: input.defaultStyle ?? null,
          defaultQualityTier: input.defaultQualityTier ?? null,
          ...(input.targetSeconds ? { targetSeconds: input.targetSeconds } : fromOpp ? { targetSeconds: fromOpp.targetSeconds } : {}),
        },
        include: { client: { select: { name: true } } },
      });
      // docs/23: every project starts with Video #1; its settings are the project's until the video overrides them.
      await tx.video.create({ data: { workspaceId: a.workspaceId, projectId: created.id, clientId: client.id, seq: 1, createdBy: a.userId } });
      if (opp) await tx.intelOpportunity.update({ where: { id: opp.id }, data: { status: 'used', statusBy: a.userId } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.create', targetType: 'project', targetId: created.id, after: projectView(created), ip: a.ip }, plainTx(tx));
      return created;
    });
    return projectView(p);
  }

  /** docs/29 V10: a project can only point at a live Motion template of its own workspace. */
  private async assertTemplate(workspaceId: string, key: string): Promise<void> {
    const t = await this.prisma.tenant(workspaceId).motionTemplate.findFirst({ where: { key, archivedAt: null }, select: { id: true } });
    if (!t) throw Errors.validation([{ path: 'motionTemplateKey', message: 'No Motion template with that key in this workspace.' }]);
  }

  async get(a: AuthContext, id: string): Promise<ProjectView> {
    Policy.assert(a, 'project.read');
    return projectView(await this.find(a.workspaceId, id));
  }

  /** Optimistic update: `version` is the caller's If-Match; a stale version is a 412. */
  async update(a: AuthContext, id: string, version: number, input: z.infer<typeof UpdateProjectBody>): Promise<ProjectView> {
    Policy.assert(a, 'project.update');
    const before = await this.find(a.workspaceId, id);
    if (input.motionTemplateKey) await this.assertTemplate(a.workspaceId, input.motionTemplateKey);
    const data = {
      ...input,
      ...(input.publishAt !== undefined ? { publishAt: input.publishAt ? new Date(input.publishAt) : null } : {}),
    };
    const updated = await this.prisma.tenant(a.workspaceId).$transaction(async (tx) => {
      const r = await tx.project.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
      if (r.count === 0) throw Errors.precondition('This project was changed by someone else. Reload and try again.', { currentVersion: before.version });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'project.update', targetType: 'project', targetId: id, before: projectView(before), after: input, ip: a.ip }, plainTx(tx));
      return tx.project.findUniqueOrThrow({ where: { id }, include: { client: { select: { name: true } } } });
    });
    return projectView(updated);
  }
}
