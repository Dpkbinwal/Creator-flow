import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PermanentError } from '@cf/shared';
import { PrismaService } from '../../../platform/platform.module';
import type { NodeRequest, NodeResult } from '../../ai-gateway/public';
import { ApprovalService } from './approval.service';

/**
 * The "Client approval" step (FR-ORC-02, FR-APR-01): opens a pending approval for the run's final render. The step
 * then waits at the `client_approval` gate until the client decides in the review portal.
 */
@Injectable()
export class ApprovalProcessor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalService,
  ) {}

  handles(node: string) { return node === 'approval'; }

  async process(req: NodeRequest): Promise<NodeResult> {
    const t0 = Date.now();
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    // The version this run rendered (its Edit step), else the project's newest render.
    const edit = await this.prisma.workflowStep.findFirst({ where: { runId: run.id, node: 'edit', status: 'succeeded' }, select: { outputId: true } });
    const out = edit?.outputId ? await this.prisma.stepOutput.findUnique({ where: { id: edit.outputId } }) : null;
    const versionId = (out?.data as { mediaVersionId?: string } | null)?.mediaVersionId;
    const version = versionId
      ? await this.prisma.mediaVersion.findUnique({ where: { id: versionId } })
      : await this.prisma.mediaVersion.findFirst({ where: { projectId: run.projectId, format: '9x16' }, orderBy: { version: 'desc' } });
    if (!version) throw PermanentError('There is no rendered video to send for approval yet. Run Auto edit & render first.');
    const sameProjectNewer = await this.prisma.mediaVersion.count({ where: { projectId: run.projectId, format: '9x16', version: { gt: version.version } } });
    if (sameProjectNewer) throw PermanentError(`Version ${version.version} was replaced by a newer render. Re-render in this run to review the newest video.`);

    const live = await this.prisma.approval.findFirst({ where: { mediaVersionId: version.id, status: { not: 'void' } }, select: { id: true } });
    const approvalId = live?.id ?? randomUUID();
    const data = { approvalId, mediaVersionId: version.id, version: version.version, sha256: version.sha256 };
    return {
      data, calls: [{ providerId: 'internal', model: 'approval', costUsd: 0, units: { calls: 1 }, holdId: null, notes: [], simulated: false, latencyMs: Date.now() - t0 }],
      providerId: 'internal', model: 'approval', costUsd: 0, latencyMs: Date.now() - t0, units: { calls: 1 }, holdId: null,
      notes: [`Version ${version.version} is ready for the client. Send it for review to get a link.`], simulated: false,
      // Same transaction as the step output: the approval exists exactly when the step waits for it.
      persist: async (tx) => { await this.approvals.ensureLive(tx, version, run.createdBy ?? null, approvalId); },
    };
  }
}
