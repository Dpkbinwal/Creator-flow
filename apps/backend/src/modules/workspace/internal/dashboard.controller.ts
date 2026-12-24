import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DashboardQuery } from '@cf/shared';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AnalyticsService } from '../../analytics/public';
import { AuthContext, CurrentAuth } from '../../auth/public';

interface Row {
  clients: number; projects: number; projects_month: number; videos: number; videos_month: number;
  approvals: number; oldest_approval: Date | null; runs_active: number; runs_month: number;
  published: number; published_month: number; scheduled: number; next_scheduled: Date | null;
  spend: string | null; cap: string | null;
}

/**
 * Dashboard KPIs (docs/18 §3): real counts only; later-phase numbers are not faked. One round trip (NFR-PERF-02/07).
 * `?mode=shorts|story|audio` (the home mode switch, migration 0094) narrows project, video, approval, run and post counts
 * to projects of that kind. Clients, AI spend and social views stay workspace-wide; `mode` in the answer echoes the filter.
 */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService) {}

  @Get()
  async get(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    const ws = a.workspaceId;
    const { mode } = parse(DashboardQuery, q);
    // Rows of tables that carry project_id; projects itself is narrowed by kind.
    const byProject = mode ? Prisma.sql`AND project_id IN (SELECT id FROM projects WHERE workspace_id = ${ws}::uuid AND kind = ${mode})` : Prisma.empty;
    const byKind = mode ? Prisma.sql`AND kind = ${mode}` : Prisma.empty;
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [rows, views] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        SELECT
          (SELECT count(*) FROM clients WHERE workspace_id = ${ws}::uuid AND archived_at IS NULL)::int AS clients,
          (SELECT count(*) FROM projects WHERE workspace_id = ${ws}::uuid ${byKind})::int AS projects,
          (SELECT count(*) FROM projects WHERE workspace_id = ${ws}::uuid AND created_at >= ${monthStart} ${byKind})::int AS projects_month,
          (SELECT count(*) FROM media_versions WHERE workspace_id = ${ws}::uuid ${byProject})::int AS videos,
          (SELECT count(*) FROM media_versions WHERE workspace_id = ${ws}::uuid AND created_at >= ${monthStart} ${byProject})::int AS videos_month,
          (SELECT count(*) FROM approvals WHERE workspace_id = ${ws}::uuid AND status = 'pending' ${byProject})::int AS approvals,
          (SELECT min(updated_at) FROM approvals WHERE workspace_id = ${ws}::uuid AND status = 'pending' ${byProject}) AS oldest_approval,
          (SELECT count(*) FROM workflow_runs WHERE workspace_id = ${ws}::uuid AND status IN ('running', 'waiting', 'paused') ${byProject})::int AS runs_active,
          (SELECT count(*) FROM workflow_runs WHERE workspace_id = ${ws}::uuid AND status = 'completed' AND finished_at >= ${monthStart} ${byProject})::int AS runs_month,
          (SELECT count(*) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'published' ${byProject})::int AS published,
          (SELECT count(*) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'published' AND published_at >= ${monthStart} ${byProject})::int AS published_month,
          (SELECT count(*) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'scheduled' ${byProject})::int AS scheduled,
          (SELECT min(publish_at) FROM posts WHERE workspace_id = ${ws}::uuid AND status = 'scheduled' ${byProject}) AS next_scheduled,
          (SELECT sum(cost)::text FROM ai_usage WHERE workspace_id = ${ws}::uuid AND at >= ${monthStart}) AS spend,
          (SELECT ai_monthly_cap::text FROM workspaces WHERE id = ${ws}::uuid) AS cap`,
      this.analytics.views30(ws),
    ]);
    const r = rows[0]!;
    return {
      month: monthStart.toISOString().slice(0, 7),
      mode: mode ?? null,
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
