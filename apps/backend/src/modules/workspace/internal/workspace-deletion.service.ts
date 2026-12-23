import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { WorkspaceDeletionView } from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';

export const WORKSPACE_DELETION_DAYS = 30;
const DAY = 86_400_000;

/**
 * docs/35 G36: the owner deletes the workspace themselves. Typing the workspace name starts a 30-day grace period
 * (anyone owner can cancel it); when it ends the workspace closes like a platform delete: status `deleted` and every
 * session in it signed out. The stored data then follows the platform's retention rules for deleted workspaces.
 */
@Injectable()
export class WorkspaceDeletionService implements OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  onApplicationBootstrap() {
    if (!runsWorker || config.NODE_ENV === 'test') return; // tests call finalizeDue() directly
    this.periodic.every('workspace.deletion', 3600_000, () => this.finalizeDue());
  }

  async get(a: AuthContext): Promise<WorkspaceDeletionView | null> {
    const w = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { deletionRequestedAt: true, deletionDueAt: true, deletionRequestedBy: true } });
    if (!w.deletionDueAt || !w.deletionRequestedAt) return null;
    const by = w.deletionRequestedBy ? await this.prisma.user.findUnique({ where: { id: w.deletionRequestedBy }, select: { name: true } }) : null;
    return { requestedAt: w.deletionRequestedAt.toISOString(), dueAt: w.deletionDueAt.toISOString(), requestedByName: by?.name ?? null };
  }

  async request(a: AuthContext, confirmName: string): Promise<WorkspaceDeletionView> {
    const w = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
    if (confirmName.trim() !== w.name.trim()) throw new AppError(400, 'VALIDATION_FAILED', 'Type the workspace name exactly to confirm.');
    if (w.deletionDueAt) return (await this.get(a))!;
    const now = new Date();
    const due = new Date(now.getTime() + WORKSPACE_DELETION_DAYS * DAY);
    await this.prisma.workspace.update({ where: { id: a.workspaceId }, data: { deletionRequestedAt: now, deletionDueAt: due, deletionRequestedBy: a.userId, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'workspace.deletion_requested', targetType: 'workspace', targetId: a.workspaceId, after: { dueAt: due.toISOString() }, ip: a.ip });
    return (await this.get(a))!;
  }

  async cancel(a: AuthContext): Promise<{ cancelled: boolean }> {
    const r = await this.prisma.workspace.updateMany({ where: { id: a.workspaceId, deletionDueAt: { not: null }, status: { not: 'deleted' } }, data: { deletionRequestedAt: null, deletionDueAt: null, deletionRequestedBy: null, version: { increment: 1 } } });
    if (!r.count) throw Errors.notFound('Pending deletion');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'workspace.deletion_cancelled', targetType: 'workspace', targetId: a.workspaceId, ip: a.ip });
    return { cancelled: true };
  }

  /** Closes every workspace whose grace period has ended. */
  async finalizeDue(now = new Date()): Promise<number> {
    const due = await this.prisma.workspace.findMany({ where: { deletionDueAt: { lte: now }, status: { not: 'deleted' } }, select: { id: true, status: true }, take: 20 });
    let n = 0;
    for (const w of due) {
      try {
        const r = await this.prisma.workspace.updateMany({ where: { id: w.id, deletionDueAt: { lte: now }, status: { not: 'deleted' } }, data: { status: 'deleted', suspendedAt: now, suspendReason: 'Deleted by the owner', version: { increment: 1 } } });
        if (!r.count) continue;
        await this.prisma.session.deleteMany({ where: { workspaceId: w.id } });
        await this.audit.record({ workspaceId: w.id, actorKind: 'system', action: 'workspace.deleted', targetType: 'workspace', targetId: w.id, before: { status: w.status }, after: { status: 'deleted' } });
        n++;
      } catch (e) {
        logger.warn({ workspaceId: w.id, err: (e as Error).message }, 'workspace deletion failed');
      }
    }
    return n;
  }
}
