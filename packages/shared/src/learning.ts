// The performance learning loop (docs/29 §9): frozen post outcomes, per-client playbooks and the next-video suggestion.
import { z } from 'zod';
import type { HookType } from './content';
import type { SocialPlatform } from './publishing';

/** What a client's videos are for. It sets the weights of the composite score (never views alone). */
export const CONTENT_GOALS = ['reach', 'community', 'conversion'] as const;
export type ContentGoal = (typeof CONTENT_GOALS)[number];

/** Outcome windows: platform numbers arrive 48–72 h late, so outcomes are frozen at fixed ages. */
export const OUTCOME_WINDOWS = { '72h': 72, '7d': 168, '30d': 720 } as const;
export type OutcomeWindow = keyof typeof OUTCOME_WINDOWS;

/**
 * Version of the metric definitions behind a frozen outcome; bump when a formula or a platform metric changes.
 * m1: views, likes, comments, shares, watch time. m2 (docs/29 §9.1): adds engaged views, hook hold (3-second skip rate
 * or the retention curve), completion, saves and follows; the composite uses them when the account's baseline has them.
 */
export const METRIC_DEF_VERSION = 'm2';

/** docs/29 §9.1: the richer numbers a platform may report beside the counters (null or absent = not reported). */
export interface RichMetrics {
  /** YouTube engagedViews (views past the first seconds), the basis YouTube itself moved to in 2025. */
  engagedViews?: number | null;
  /** Average share of the video watched, 0–100. */
  avgViewPct?: number | null;
  saves?: number | null;
  reach?: number | null;
  /** Share of plays skipped within 3 seconds, 0–1 (Instagram reels_skip_rate): a direct hook metric. */
  skipRate?: number | null;
  /** Followers or subscribers gained from the post. */
  follows?: number | null;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** Share still watching after the hook (0–1): 1 − the 3-second skip rate, else the retention curve's second point. */
export function hookHoldOf(m: RichMetrics & { retention?: number[] | null }): number | null {
  if (m.skipRate != null) return clamp01(1 - m.skipRate);
  return m.retention && m.retention.length > 1 ? clamp01(m.retention[1]! / 100) : null;
}
/** Average share of the video watched (0–1): the platform's average view %, else the curve's last point. */
export function completionOf(m: RichMetrics & { retention?: number[] | null }): number | null {
  if (m.avgViewPct != null) return clamp01(m.avgViewPct / 100);
  return m.retention?.length ? clamp01(m.retention[m.retention.length - 1]! / 100) : null;
}

/** Below these sample sizes the playbook says "not enough data" instead of guessing. */
export const PLAYBOOK_MIN_POSTS = 6;
export const PLAYBOOK_MIN_PER_VALUE = 3;

/** Features the insight job compares (one value per video or post). */
export const PLAYBOOK_FEATURES = ['hookType', 'length', 'captionStyle', 'music', 'videoMode', 'postHour', 'weekday', 'hashtags'] as const;
export type PlaybookFeature = (typeof PLAYBOOK_FEATURES)[number];
export const PLAYBOOK_FEATURE_LABELS: Record<PlaybookFeature, string> = {
  hookType: 'Hook', length: 'Length', captionStyle: 'Caption style', music: 'Music', videoMode: 'Video type', postHour: 'Posting time', weekday: 'Posting day', hashtags: 'Hashtags',
};

export interface PlaybookInsight {
  feature: PlaybookFeature;
  value: string;
  /** Human label, e.g. "Question hooks". */
  label: string;
  platform: SocialPlatform | 'all';
  /** Shrunken mean of the composite score in standard deviations from the account's own baseline. */
  effect: number;
  n: number;
  /** e.g. "Question hooks: +0.4σ on Instagram (n=23)". */
  text: string;
}

export interface PlaybookSuggestion {
  hookType: HookType;
  /** True when Thompson sampling picked a less-proven choice on purpose (about one video in five). */
  experiment: boolean;
  reason: string;
}

/** The insight-summariser's prose. Numbers in it come only from the playbook's insights (checked). */
export interface PlaybookSummary {
  text: string;
  bullets: string[];
  /** skill@major that wrote it. */
  skill: string;
  providerId: string;
  simulated: boolean;
  /** The playbook version it describes; older than the current version = the numbers have moved since. */
  forVersion: number;
  generatedAt: string;
}

export interface PlaybookView {
  clientId: string;
  goal: ContentGoal;
  status: 'not_enough_data' | 'ready';
  version: number;
  sampleSize: number;
  /** Posts still waiting for their first frozen outcome (published under 72 h ago, or no numbers yet). */
  pending: number;
  insights: PlaybookInsight[];
  suggestion: PlaybookSuggestion | null;
  /** The team's own notes; shown to the writer next to the numbers. */
  notes: string | null;
  /** docs/29 §9.3: plain-language summary written by the insight-summariser skill (null until someone asks for one). */
  summary: PlaybookSummary | null;
  /** Pinned = the nightly job keeps this version (numbers and notes) until someone unpins it. */
  pinned: boolean;
  generatedAt: string | null;
  editedAt: string | null;
}

export const PlaybookPatch = z.object({
  notes: z.string().trim().max(2000).nullable().optional(),
  pinned: z.boolean().optional(),
  goal: z.enum(CONTENT_GOALS).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: 'Change at least one field.' });
export type PlaybookPatch = z.infer<typeof PlaybookPatch>;
