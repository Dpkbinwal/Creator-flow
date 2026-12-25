// Trend and competitor radar (docs/38 §3.6): per client, the rising topics (the intel opportunities whose mentions grow
// fastest) and a competitor watch (competitors' recent public posts, the outliers that beat their own usual views, and
// why they worked). "Make our take" turns a topic or an outlier into an idea in a project's backlog: an idea, never a copy.
import { z } from 'zod';

export const COMPETITOR_PLATFORMS = ['youtube', 'instagram', 'facebook', 'threads'] as const;
export type CompetitorPlatform = (typeof COMPETITOR_PLATFORMS)[number];
export const COMPETITOR_PLATFORM_LABELS: Record<CompetitorPlatform, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };
/** active = posts are read on a schedule; manual = stored, but the platform has no public API for another account's stats yet; error = the last read failed. */
export const COMPETITOR_STATUSES = ['active', 'manual', 'error'] as const;
export type CompetitorStatus = (typeof COMPETITOR_STATUSES)[number];

export const MAX_COMPETITORS_PER_CLIENT = 10;
/** A post is an outlier when its views are at least this many times the channel's median... */
export const OUTLIER_RATIO = 1.5;
/** ...over its latest posts (at most this many)... */
export const OUTLIER_WINDOW_POSTS = 30;
/** ...and only once the channel has at least this many posts (a median of two posts says nothing). */
export const OUTLIER_MIN_POSTS = 5;
/** Competitors are read again every this many hours (and on add, and on "Refresh"). */
export const RADAR_POLL_HOURS = 6;
/** Rising topics shown per client. */
export const RADAR_TOPICS = 8;
/** Days in a topic's sparkline. */
export const RADAR_SPARK_DAYS = 7;

export const AddCompetitorBody = z.object({
  platform: z.enum(COMPETITOR_PLATFORMS),
  /** A profile or channel address, an @handle, or (YouTube) a UC… channel id. */
  handle: z.string().trim().min(2, 'Enter the profile address or @handle').max(300),
  name: z.string().trim().min(1).max(80).optional(),
}).strict();
export type AddCompetitorBody = z.infer<typeof AddCompetitorBody>;

export const RadarTakeBody = z.object({
  opportunityId: z.string().uuid().optional(),
  competitorPostId: z.string().uuid().optional(),
  /** The project whose idea backlog receives the idea; default: the client's most recently updated project. */
  projectId: z.string().uuid().optional(),
}).strict().refine((b) => !!b.opportunityId !== !!b.competitorPostId, { message: 'Pick either a topic or a competitor post', path: ['opportunityId'] });
export type RadarTakeBody = z.infer<typeof RadarTakeBody>;

/** The kinds of pattern a "why it worked" note can name (rule-based in simulation; the model picks from the same list). */
export const WHY_TAGS = ['number', 'question', 'list', 'behind_the_scenes', 'challenge', 'comparison', 'how_to', 'story', 'reveal'] as const;
export type WhyTag = (typeof WHY_TAGS)[number];
export const WHY_TAG_LABELS: Record<WhyTag, string> = {
  number: 'Number in the hook', question: 'Question hook', list: 'List or ranking', behind_the_scenes: 'Behind the scenes', challenge: 'Challenge',
  comparison: 'Side by side', how_to: 'How-to', story: 'Story', reveal: 'Held-back reveal',
};

export interface RadarWhy {
  text: string;
  tags: WhyTag[];
  /** ai = written by the model (or its simulation); rules = the fallback note when the model could not be used. */
  by: 'ai' | 'rules';
  simulated: boolean;
}

export interface RadarTopic {
  id: string;
  title: string;
  angle: string;
  /** Where it was seen: the intel sources' names ("Bean Times, Reddit +2"). */
  sourcesLabel: string;
  /** Running total of mentions at the end of each of the last RADAR_SPARK_DAYS days (oldest first). */
  points: number[];
  /** Mentions this week compared with the mentions before it, in percent; null = all mentions are new this week. */
  upPct: number | null;
  mentions: number;
  score: number;
  velocity: number;
  /** A cited page for the topic (null when only uploaded documents mention it). */
  url: string | null;
  /** The idea "Make our take" created (null until taken). */
  takenIdeaId: string | null;
}

export interface CompetitorPostView {
  id: string;
  externalId: string;
  title: string;
  url: string | null;
  publishedAt: string;
  views: number;
  likes: number | null;
  comments: number | null;
  /** views ÷ the channel's median over its latest posts (null below OUTLIER_MIN_POSTS). */
  ratio: number | null;
  isOutlier: boolean;
  why: RadarWhy | null;
  takenIdeaId: string | null;
}

export interface CompetitorView {
  id: string;
  clientId: string;
  platform: CompetitorPlatform;
  handle: string;
  url: string | null;
  externalId: string | null;
  name: string;
  status: CompetitorStatus;
  /** True when the posts are generated sample data (simulation, or no YouTube API key), never real numbers. */
  simulated: boolean;
  lastPolledAt: string | null;
  error: string | null;
  postsThisWeek: number;
  posts: number;
  medianViews: number | null;
  /** The best outlier of the last 30 days (highest ratio), when there is one. */
  best: CompetitorPostView | null;
  /** Up to three outliers of the last 30 days, best first (best included). */
  outliers: CompetitorPostView[];
  createdAt: string;
}

export interface RadarView {
  clientId: string;
  /** The project "Make our take" adds ideas to by default (and whose style references page is linked); null = the client has no project yet. */
  projectId: string | null;
  projectTitle: string | null;
  /** True when any competitor shows sample data. */
  simulated: boolean;
  pollEveryHours: number;
  topics: RadarTopic[];
  competitors: CompetitorView[];
}

export interface RadarTakeResult {
  ideaId: string;
  projectId: string;
  /** false when this topic or post had already been taken (the existing idea is returned). */
  created: boolean;
  hook: string;
  angle: string;
}
