// Phase 8: analytics (docs/03 FR-ANL-01..03, docs/08 analytics_snapshots).
import { z } from 'zod';
import { SOCIAL_PLATFORMS, type SocialPlatform } from './publishing';

/** Metrics are pulled daily for this many days after a post is published (FR-ANL-01). */
export const ANALYTICS_TRACK_DAYS = 30;

export const AnalyticsQuery = z
  .object({
    range: z.coerce.number().int().refine((n) => [7, 30, 90].includes(n), 'range is 7, 30 or 90').default(30),
    clientId: z.string().uuid().optional(),
    projectId: z.string().uuid().optional(),
    platform: z.enum(SOCIAL_PLATFORMS).optional(),
  })
  .strict();
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>;

/** POST /analytics/pull (admin): run the daily pull now; `day` defaults to today (a partial day is fine: it is upserted again later). */
export const PullBody = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();

export interface MetricTotals { views: number; likes: number; comments: number; shares: number; watchTimeS: number }

export interface AnalyticsKpi {
  key: 'views' | 'likes' | 'comments' | 'shares' | 'watchTimeH' | 'engagementRate' | 'posts' | 'viewsPerUsd';
  label: string; value: number; previous: number | null; // previous period of the same length (null = no data then)
}

export interface AnalyticsSummary {
  range: number; from: string; to: string; // days (YYYY-MM-DD, UTC), inclusive
  kpis: AnalyticsKpi[];
  /** Daily NEW views per platform (differences of the lifetime totals the platforms report). */
  series: { platform: SocialPlatform; points: { day: string; views: number }[] }[];
  top: { postId: string; projectId: string; projectTitle: string; clientName: string; platform: SocialPlatform; title: string; permalink: string | null; publishedAt: string; totals: MetricTotals; engagementRate: number }[];
  campaigns: { projectId: string; projectTitle: string; clientName: string; posts: number; views: number; engagementRate: number; costUsd: number; viewsPerUsd: number | null }[];
  coverage: { trackedPosts: number; lastPulledDay: string | null; pendingFirstPull: number; note: string | null };
}

export interface PostAnalytics {
  postId: string; platform: SocialPlatform; publishedAt: string | null; trackingUntil: string | null;
  days: ({ day: string } & MetricTotals & { retention: number[] | null })[]; // lifetime totals as of each day
  totals: MetricTotals | null; engagementRate: number | null;
  /** docs/29 §9.1: how the post held attention, from the latest snapshot (null fields = the platform does not report it). */
  attention: { engagedViews: number | null; hookHold: number | null; completion: number | null; saves: number | null; reach: number | null; follows: number | null; retention: number[] | null } | null;
}

/** FR-ANL-03: cost per video next to its performance (project page). */
export interface ProjectAnalytics {
  projectId: string; costUsd: number; views: number; viewsPerUsd: number | null; costPer1kViews: number | null;
  posts: { postId: string; platform: SocialPlatform; accountName: string; permalink: string | null; publishedAt: string | null; totals: MetricTotals | null; engagementRate: number | null }[];
  lastPulledDay: string | null;
}

export interface PullResult { day: string; posts: number; snapshots: number; skipped: { postId: string; reason: string }[] }

// ───────── docs/35 G14: results the client can see ─────────
/** POST /clients/:id/report-links (admin). `monthlyEmail` mails the client the link at the start of each month. */
export const CreateReportLinkBody = z
  .object({
    rangeDays: z.coerce.number().int().refine((n) => [7, 30, 90].includes(n), 'rangeDays is 7, 30 or 90').default(30),
    expiresInDays: z.coerce.number().int().min(1).max(365).default(30),
    monthlyEmail: z.boolean().default(false),
  })
  .strict();
export type CreateReportLinkBody = z.infer<typeof CreateReportLinkBody>;

export interface ClientReportLinkView {
  id: string; clientId: string; rangeDays: number; monthlyEmail: boolean; expiresAt: string; revokedAt: string | null;
  createdAt: string; createdByName: string | null; lastEmailedAt: string | null; active: boolean;
}
/** The URL carries the token and is shown once, when the link is made. */
export interface CreateReportLinkResult { link: ClientReportLinkView; url: string }

/** GET /client-report (Authorization: Report <token>). Results only: never our costs or other clients. */
export interface ClientReportView {
  clientName: string; workspaceName: string; brandColor: string | null;
  range: number; from: string; to: string; generatedAt: string; expiresAt: string;
  kpis: AnalyticsKpi[];
  series: { platform: SocialPlatform; points: { day: string; views: number }[] }[];
  top: { platform: SocialPlatform; title: string; projectTitle: string; permalink: string | null; publishedAt: string; totals: MetricTotals; engagementRate: number }[];
  videos: { projectTitle: string; posts: number; views: number; engagementRate: number }[];
  note: string | null;
}
