import { Injectable } from '@nestjs/common';
import { ANALYTICS_TRACK_DAYS } from '@cf/shared';
import { PrismaService } from '../../../platform/platform.module';
import type { NodeRequest, NodeResult } from '../../ai-gateway/public';

/** The run's "Track performance" step: the run's posts are tracked by the daily pull for 30 days after publishing. */
@Injectable()
export class AnalyticsProcessor {
  constructor(private readonly prisma: PrismaService) {}
  handles(node: string) { return node === 'analytics'; }

  async process(req: NodeRequest): Promise<NodeResult> {
    const posts = await this.prisma.post.findMany({ where: { runId: req.runId, status: { not: 'cancelled' } }, select: { id: true } });
    const note = posts.length
      ? `${posts.length} post${posts.length === 1 ? '' : 's'} tracked daily for ${ANALYTICS_TRACK_DAYS} days after publishing; data appears the day after.`
      : 'Nothing was published in this run, so there is nothing to track.';
    return {
      data: { postIds: posts.map((p) => p.id), trackDays: ANALYTICS_TRACK_DAYS, note },
      calls: [{ providerId: 'internal', model: 'analytics', costUsd: 0, units: { calls: 1 }, holdId: null, notes: [], simulated: false, latencyMs: 0 }],
      providerId: 'internal', model: 'analytics', costUsd: 0, latencyMs: 0, units: { calls: 1 }, holdId: null, notes: [note], simulated: false,
    };
  }
}
