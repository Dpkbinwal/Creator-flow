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
    /** docs/38 §3.9: which sections the client sees (missing keys = on) and white label (no CreatorFlow mention). */
    sections: z.lazy(() => ReportSectionsPatch).optional(),
    whiteLabel: z.boolean().default(false),
  })
  .strict();
export type CreateReportLinkBody = z.infer<typeof CreateReportLinkBody>;

// ───────── docs/38 §3.9: client results report v2 (narrative, sections, white label, PDF) ─────────
export const REPORT_SECTIONS = ['summary', 'top', 'platforms', 'learned', 'next'] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];
export type ReportSections = Record<ReportSection, boolean>;
export const DEFAULT_REPORT_SECTIONS: ReportSections = { summary: true, top: true, platforms: true, learned: true, next: true };
export const REPORT_SECTION_LABELS: Record<ReportSection, string> = {
  summary: 'Summary and numbers', top: 'Best videos', platforms: 'By platform', learned: 'What worked', next: 'Next month\u2019s plan',
};
export const ReportSectionsPatch = z.object({
  summary: z.boolean().optional(), top: z.boolean().optional(), platforms: z.boolean().optional(), learned: z.boolean().optional(), next: z.boolean().optional(),
}).strict();
/** Stored sections (any shape) → a full set; unknown keys dropped, missing keys on. */
export function reportSections(v: unknown): ReportSections {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  return Object.fromEntries(REPORT_SECTIONS.map((k) => [k, o[k] === undefined ? true : o[k] === true])) as ReportSections;
}

/** PATCH /report-links/:id (admin). */
export const UpdateReportLinkBody = z
  .object({ sections: ReportSectionsPatch.optional(), whiteLabel: z.boolean().optional(), monthlyEmail: z.boolean().optional() })
  .strict()
  .refine((b) => b.sections !== undefined || b.whiteLabel !== undefined || b.monthlyEmail !== undefined, 'Change at least one setting');
export type UpdateReportLinkBody = z.infer<typeof UpdateReportLinkBody>;

/** GET/PUT /report-branding (admin): the agency name and logo on every client report of the workspace. */
export const UpdateReportBrandingBody = z
  .object({
    agencyName: z.string().trim().max(80).nullable().optional(),
    agencyLogoAssetId: z.string().uuid().nullable().optional(),
  })
  .strict();
export type UpdateReportBrandingBody = z.infer<typeof UpdateReportBrandingBody>;
export interface ReportBrandingView { agencyName: string | null; agencyLogoAssetId: string | null; workspaceName: string }

/**
 * The report's words: one line on the month, what worked, the plan for next month. Written by a job (AI, simulated
 * in dev and tests) from the computed numbers and cached per client and month; every number in it is one of those
 * numbers (sentences with any other number are dropped). `source: 'rules'` = written from the numbers without AI
 * (nothing cached yet, or the AI call failed).
 */
export interface ClientReportNarrativeView {
  month: string; // YYYY-MM
  monthLabel: string; // e.g. "December 2026"
  summary: string | null;
  worked: string[];
  next: string[];
  source: 'ai' | 'rules';
  simulated: boolean;
  generatedAt: string | null;
}
export interface ClientReportBranding {
  /** The agency's name (the workspace name when none is set). */
  agencyName: string;
  /** Signed URL of the agency logo (1 h), or null. */
  logoUrl: string | null;
  whiteLabel: boolean;
  /** "CreatorFlow" unless white label (then null: the report never names CreatorFlow). */
  poweredBy: string | null;
}

export interface ClientReportLinkView {
  id: string; clientId: string; rangeDays: number; monthlyEmail: boolean; expiresAt: string; revokedAt: string | null;
  createdAt: string; createdByName: string | null; lastEmailedAt: string | null; active: boolean;
  /** docs/38 §3.9 */
  sections: ReportSections; whiteLabel: boolean;
  /** "Send now" works: the link's address is kept (encrypted) and the client has a contact email. */
  canSend: boolean;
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
  /** docs/38 §3.9: views per platform in the period (biggest first). */
  platforms: { platform: SocialPlatform; views: number }[];
  /** docs/38 §3.9: sections the client sees. Data of a section that is off is left out (empty), not only hidden. */
  sections: ReportSections;
  narrative: ClientReportNarrativeView;
  branding: ClientReportBranding;
  /** True when the numbers or the words are sample data (simulated accounts or simulated AI). */
  sample: boolean;
}
export interface SendReportResult { sent: boolean; to: string; link: ClientReportLinkView }
