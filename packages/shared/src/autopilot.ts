// docs/38 §3.5 Autopilot series: a posting schedule that runs itself. Topics from the queue, the idea backlog or the
// client's intel opportunities; a best-time tip from the learning loop; a two-week view of the drafts; "approve the week".
import { z } from 'zod';
import type { SOCIAL_PLATFORMS } from './publishing';
import type { ScheduleSlot, TopicSource, VideoStatus } from './video';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** What a slot shows in the week view. */
export const AUTOPILOT_STATUSES = ['topic_picked', 'draft_ready', 'scheduled', 'posted', 'skipped'] as const;
export type AutopilotStatus = (typeof AUTOPILOT_STATUSES)[number];
export const AUTOPILOT_STATUS_LABEL: Record<AutopilotStatus, string> = {
  topic_picked: 'Topic picked', draft_ready: 'Draft ready', scheduled: 'Scheduled', posted: 'Posted', skipped: 'Skipped',
};

/** Where a slot's topic came from (or will come from, for a slot not planned yet). */
export type AutopilotTopicFrom = 'queue' | 'opportunity' | 'backlog' | 'research';

/** The best-time tip needs this many scored posts in all, and this many in each hour compared. */
export const BEST_TIME_MIN_POSTS = 6;
export const BEST_TIME_MIN_PER_HOUR = 2;
/** Posts looked at for the tip (days back from today). */
export const BEST_TIME_LOOKBACK_DAYS = 90;
/** An opportunity used as a topic is not used again for the same client within this many days. */
export const OPPORTUNITY_REUSE_DAYS = 60;

export const AutopilotWeeksQuery = z
  .object({
    /** Any day of the first week (YYYY-MM-DD, schedule timezone); default = today. The view starts on that week's Monday. */
    from: z.string().regex(YMD).optional(),
    weeks: z.coerce.number().int().min(1).max(4).default(2),
  })
  .strict();
export type AutopilotWeeksQuery = z.infer<typeof AutopilotWeeksQuery>;

export const ApproveWeekBody = z.object({ weekStart: z.string().regex(YMD, 'Use YYYY-MM-DD') }).strict();
export type ApproveWeekBody = z.infer<typeof ApproveWeekBody>;

export interface AutopilotSlotVideo {
  id: string;
  seq: number;
  title: string;
  status: VideoStatus;
  statusReason: string | null;
  /** The pending approval of its newest version (what "approve" decides), if one waits. */
  approvalId: string | null;
}

export interface AutopilotSlot {
  /** UTC instant of the slot. */
  at: string;
  date: string;
  time: string;
  platforms: (typeof SOCIAL_PLATFORMS)[number][];
  status: AutopilotStatus;
  topic: string | null;
  topicFrom: AutopilotTopicFrom | null;
  /** True when no video exists yet: the topic is the one the planner would take now (it can still change). */
  predicted: boolean;
  video: AutopilotSlotVideo | null;
}

export interface AutopilotDay {
  date: string;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  today: boolean;
  past: boolean;
  slots: AutopilotSlot[];
}

export interface AutopilotWeek {
  weekStart: string;
  weekEnd: string;
  /** Drafts that wait for an approval and whose slot is still ahead ("approve the week" approves these). */
  waiting: number;
  scheduled: number;
  posted: number;
  skipped: number;
  days: AutopilotDay[];
}

export interface AutopilotWeeksView {
  scheduleId: string;
  projectId: string;
  projectTitle: string;
  clientId: string;
  clientName: string;
  timezone: string;
  topicSource: TopicSource;
  enabled: boolean;
  from: string;
  to: string;
  weeks: AutopilotWeek[];
}

export interface AutopilotScheduleItem {
  id: string;
  projectId: string;
  projectTitle: string;
  clientId: string;
  clientName: string;
  enabled: boolean;
  pausedReason: string | null;
  timezone: string;
  topicSource: TopicSource;
  slots: ScheduleSlot[];
  version: number;
  /** Drafts of this schedule waiting for an approval. */
  waiting: number;
}

export interface BestTimeHint {
  hour: number;
  minute: number;
  /** "HH:MM", wall-clock time in the schedule timezone. */
  time: string;
  /** Average views at that hour ÷ average views at the slot's current hour (or all posts when it has too few). */
  lift: number;
  /** Scored posts the tip is based on. */
  sample: number;
  /** Of those, posts in the suggested hour. */
  bucketSample: number;
  /** The posting time the tip would move ("HH:MM"), and how many posts that hour has (0 = compared with all posts). */
  fromTime: string;
  fromSample: number;
  lookbackDays: number;
}

export interface BestTimeView {
  hint: BestTimeHint | null;
  /** Why there is no tip, in plain words (not enough posts yet, already at the best time, dismissed …). */
  why: string | null;
  state: { status: 'applied' | 'dismissed'; time: string; from: string | null; at: string } | null;
}

export interface ApproveWeekResult {
  weekStart: string;
  approved: number;
  /** Drafts of that week that could not be approved, and why (changed since review, decided by someone else …). */
  failed: { videoId: string; reason: string }[];
  /** Videos of that week past their slot (late): they need a per-video "post late / skip" decision, never a bulk one. */
  late: number;
  /** Videos of that week still being made (nothing to approve yet). */
  notReady: number;
}
