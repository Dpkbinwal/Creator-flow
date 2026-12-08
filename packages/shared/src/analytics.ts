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
