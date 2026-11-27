import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../../../platform/platform.module';
import { AnalyticsService } from '../../analytics/public';
import { AuthContext, CurrentAuth } from '../../auth/public';

interface Row {
  clients: number; projects: number; projects_month: number; videos: number; videos_month: number;
  approvals: number; oldest_approval: Date | null; runs_active: number; runs_month: number;
  published: number; published_month: number; scheduled: number; next_scheduled: Date | null;
  spend: string | null; cap: string | null;
}

/** Dashboard KPIs (docs/18 §3): real counts only; later-phase numbers are not faked. One round trip (NFR-PERF-02/07). */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService) {}

  @Get()
  async get(@CurrentAuth() a: AuthContext) {
    const ws = a.workspaceId;
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [rows, views] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        SELECT
          (SELECT count(*) FROM clients WHERE workspace_id = ${ws}::uuid AND archived_at IS NULL)::int AS clients,
          (SELECT count(*) FROM projects WHERE workspace_id = ${ws}::uuid)::int AS projects,
          (SELECT count(*) FROM projects WHERE workspace_id = ${ws}::uuid AND created_at >= ${monthStart})::int AS projects_month,
          (SELECT count(*) FROM media_versions WHERE workspace_id = ${ws}::uuid)::int AS videos,
          (SELECT count(*) FROM media_versions WHERE workspace_id = ${ws}::uuid AND created_at >= ${monthStart})::int AS videos_month,
          (SELECT count(*) FROM approvals WHERE workspace_id = ${ws}::uuid AND status = 'pending')::int AS approvals,
          (SELECT min(updated_at) FROM approvals WHERE workspace_id = ${ws}::uuid AND status = 'pending') AS oldest_approval,
          (SELECT count(*) FROM workflow_runs WHERE workspace_id = ${ws}::uuid AND status IN ('running', 'waiting', 'paused'))::int AS runs_active,
          (SELECT count(*) FROM workflow_runs WHERE workspace_id = ${ws}::uuid AND status = 'completed' AND finished_at >= ${monthStart})::int AS runs_month,
          (SELECT count(*) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'published')::int AS published,
          (SELECT count(*) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'published' AND published_at >= ${monthStart})::int AS published_month,
          (SELECT count(*) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'scheduled')::int AS scheduled,
          (SELECT min(publish_at) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'scheduled') AS next_scheduled,
          (SELECT sum(cost)::text FROM ai_usage WHERE workspace_id = ${ws}::uuid AND at >= ${monthStart}) AS spend,
          (SELECT ai_monthly_cap::text FROM workspaces WHERE id = ${ws}::uuid) AS cap`,
      this.analytics.views30(ws),
    ]);
    const r = rows[0]!;
    return {
      month: monthStart.toISOString().slice(0, 7),
      clients: r.clients,
      projects: { total: r.projects, thisMonth: r.projects_month },
      videos: { total: r.videos, thisMonth: r.videos_month },
      awaitingApproval: { count: r.approvals, oldestSince: r.oldest_approval?.toISOString() ?? null },
      runs: { active: r.runs_active, completedThisMonth: r.runs_month },
      published: { total: r.published, thisMonth: r.published_month },
      views,
      scheduled: { count: r.scheduled, nextAt: r.next_scheduled?.toISOString() ?? null },
      ai: { spentUsd: Math.round(Number(r.spend ?? 0) * 100) / 100, capUsd: r.cap === null ? null : Number(r.cap) },
    };
  }
}
