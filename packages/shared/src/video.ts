// Multi-video projects (docs/23-Multi-Video-Projects-Plan.md, docs/16 ADR-013).
// A Project holds many Videos; a PostingSchedule turns time slots into videos ahead of time.
import { QUALITY_TIERS, VIDEO_STYLE_IDS, type QualityTier, type VideoStyleId } from './video-styles';
import { z } from 'zod';
import { SOCIAL_PLATFORMS } from './publishing';
import { SCRIPT_LANGUAGE_IDS, type ScriptLanguage } from './content';
import { CAPTION_STYLE_IDS, MUSIC_TRACK_IDS, type CaptionStyle, type MusicTrack } from './media';

/**
 * planned → producing → in_review → approved → scheduled → published.
 * late = not approved by its slot: the client or the team choose post late or skip (default: post late).
 * failed / skipped / cancelled end the video's slot.
 */
export const VIDEO_STATUSES = ['planned', 'producing', 'in_review', 'late', 'approved', 'scheduled', 'published', 'failed', 'skipped', 'cancelled'] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export const VIDEO_ORIGINS = ['manual', 'schedule'] as const;
export type VideoOrigin = (typeof VIDEO_ORIGINS)[number];

export const LATE_DECISIONS = ['post_late', 'skip'] as const;
export type LateDecision = (typeof LATE_DECISIONS)[number];

export const APPROVAL_MODES = ['team', 'client'] as const;
export type ScheduleApprovalMode = (typeof APPROVAL_MODES)[number];

/** docs/38 §3.5 Autopilot: where a scheduled video's topic comes from once the topic queue is empty. */
export const TOPIC_SOURCES = ['backlog', 'opportunities', 'both'] as const;
export type TopicSource = (typeof TOPIC_SOURCES)[number];

/** Hard ceiling for every plan and override (ADR-013): videos published per client per day, in the client's timezone. */
export const MAX_VIDEOS_PER_CLIENT_PER_DAY = 6;

// ───────────── timezone helpers (Intl only, no dependency) ─────────────

/** True if the IANA zone is known to this runtime. */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function partsIn(tz: string, at: Date) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

/** Offset of `tz` from UTC at instant `at`, in ms (e.g. +19_800_000 for Asia/Kolkata). */
export function tzOffsetMs(tz: string, at: Date): number {
  const p = partsIn(tz, at);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The instant at local wall time y-m-d h:mi in `tz`.
 * A time skipped by a DST jump resolves to the moment after the jump; a repeated time resolves to its first occurrence.
 */
export function zonedTimeToUtc(tz: string, y: number, m: number, d: number, h: number, mi: number): Date {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const o1 = tzOffsetMs(tz, new Date(wall));
  const t1 = wall - o1;
  const o2 = tzOffsetMs(tz, new Date(t1));
  if (o1 === o2) return new Date(t1);
  const t2 = wall - o2;
  // Repeated hour: both candidates map back to the wall time; take the earlier. Skipped hour: neither does; take the later.
  const back = (t: number) => { const p = partsIn(tz, new Date(t)); return p.h === h && p.mi === mi; };
  if (back(t1) && back(t2)) return new Date(Math.min(t1, t2));
  if (back(t1)) return new Date(t1);
  if (back(t2)) return new Date(t2);
  return new Date(Math.max(t1, t2));
}

/** Local calendar date (YYYY-MM-DD) of an instant in `tz` — the day a per-client daily cap counts against. */
export function localDate(tz: string, at: Date): string {
  const p = partsIn(tz, at);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

// ───────────── posting schedule ─────────────

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

export const ScheduleSlot = z.object({
  time: z.string().regex(HHMM, 'Use 24-hour HH:MM'),
  /** 0 = Sunday … 6 = Saturday. */
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7).transform((d) => [...new Set(d)].sort()),
  platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1).transform((p) => [...new Set(p)]),
});
export type ScheduleSlot = z.infer<typeof ScheduleSlot>;

export const PostingScheduleBody = z
  .object({
    enabled: z.boolean().default(false),
    timezone: z.string().refine(isTimeZone, 'Unknown timezone'),
    slots: z.array(ScheduleSlot).max(42),
    accountIds: z.array(z.string().uuid()).max(50).default([]),
    startDate: z.string().regex(YMD),
    endDate: z.string().regex(YMD).nullable().default(null),
    leadHours: z.number().int().min(1).max(168).default(36),
    topicQueue: z.array(z.string().trim().min(3).max(300)).max(500).default([]),
    topicSource: z.enum(TOPIC_SOURCES).default('backlog'),
    approvalMode: z.enum(APPROVAL_MODES).default('team'),
    autoApprove: z.boolean().default(false),
    lateDefault: z.enum(LATE_DECISIONS).default('post_late'),
    lateMaxHours: z.number().int().min(1).max(168).default(24),
    dailyBudgetCap: z.number().positive().max(100_000).nullable().default(null),
  })
  .superRefine((s, ctx) => {
    if (s.endDate && s.endDate < s.startDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'The end date is before the start date.' });
    s.slots.forEach((a, i) => {
      if (s.slots.some((b, j) => j < i && b.time === a.time && b.days.some((d) => a.days.includes(d)))) {
        ctx.addIssue({ code: 'custom', path: ['slots', i, 'time'], message: `Two slots at ${a.time} on the same day.` });
      }
    });
    for (let d = 0; d < 7; d++) {
      const n = slotsPerWeekday(s.slots)[d];
      if (n > MAX_VIDEOS_PER_CLIENT_PER_DAY) {
        ctx.addIssue({ code: 'custom', path: ['slots'], message: `At most ${MAX_VIDEOS_PER_CLIENT_PER_DAY} videos a day per client; ${WEEKDAYS[d]} has ${n}.` });
      }
    }
  });
export type PostingScheduleBody = z.infer<typeof PostingScheduleBody>;

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** Slots per weekday (index 0 = Sunday). */
export function slotsPerWeekday(slots: Pick<ScheduleSlot, 'days'>[]): number[] {
  const n = [0, 0, 0, 0, 0, 0, 0];
  for (const s of slots) for (const d of s.days) n[d]++;
  return n;
}

export interface ExpandedSlot {
  /** The UTC instant of the slot. */
  at: Date;
  /** Local date in the schedule's timezone (YYYY-MM-DD). */
  date: string;
  time: string;
  platforms: (typeof SOCIAL_PLATFORMS)[number][];
}

/**
 * Every slot instant in [from, to), in the schedule's timezone, within startDate..endDate (inclusive, local dates).
 * Pure and deterministic: the planner and the web preview both use it.
 */
export function expandSlots(
  s: { timezone: string; slots: ScheduleSlot[]; startDate: string; endDate: string | null },
  from: Date,
  to: Date,
): ExpandedSlot[] {
  if (to <= from || !s.slots.length) return [];
  const out: ExpandedSlot[] = [];
  // Walk local calendar days, starting one day early so slots just after `from` in a negative-offset zone are kept.
  const first = localDate(s.timezone, new Date(from.getTime() - 86_400_000));
  const last = localDate(s.timezone, new Date(to.getTime() + 86_400_000));
  let [y, m, d] = first.split('-').map(Number);
  for (let guard = 0; guard < 400; guard++) {
    const date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (date > last) break;
    if (date >= s.startDate && (!s.endDate || date <= s.endDate)) {
      const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      for (const slot of s.slots) {
        if (!slot.days.includes(weekday)) continue;
        const [hh, mm] = slot.time.split(':').map(Number);
        const at = zonedTimeToUtc(s.timezone, y, m, d, hh, mm);
        if (at >= from && at < to) out.push({ at, date, time: slot.time, platforms: slot.platforms });
      }
    }
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    [y, m, d] = [next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()];
  }
  // Two slot times can land on the same instant around a DST change: keep one.
  out.sort((a, b) => a.at.getTime() - b.at.getTime());
  return out.filter((x, i) => i === 0 || x.at.getTime() !== out[i - 1].at.getTime());
}

// ───────────── API bodies (docs/23 §5) ─────────────

const VIDEO_MODES = ['cheap', 'motion', 'premium'] as const;

/** A video's own settings. Omitted = unchanged; null (or [] for platforms) = use the project's value again. */
/** FR-REN-02 trim: cut this much from the start / end of a scene's clip, in the final assembly only. */
export const SceneTrim = z.object({ sceneNo: z.number().int().min(1).max(99), startMs: z.number().int().min(0).max(60_000), endMs: z.number().int().min(0).max(60_000) }).strict();
export type SceneTrim = z.infer<typeof SceneTrim>;

const VideoOverrides = z.object({
  title: z.string().trim().min(1).max(200).nullish(),
  topic: z.string().trim().min(3).max(300).nullish(),
  targetSeconds: z.number().int().min(15).max(180).nullish(),
  videoMode: z.enum(VIDEO_MODES).nullish(),
  language: z.enum(SCRIPT_LANGUAGE_IDS).nullish(),
  voice: z.string().min(1).max(60).nullish(),
  voiceSpeed: z.number().min(0.5).max(2).nullish(),
  /** FR-REN-02: this video's music track (null = the brand kit's music style). */
  music: z.enum(MUSIC_TRACK_IDS).nullish(),
  /** docs/26: this video's caption style (null = the brand kit's caption style). */
  captionStyle: z.enum(CAPTION_STYLE_IDS).nullish(),
  /** docs/34: the video style (null = the project's default style, or no named style). */
  style: z.enum(VIDEO_STYLE_IDS).nullish(),
  /** docs/34: Standard / Pro / Ultra (null = the project's, else Standard). */
  qualityTier: z.enum(QUALITY_TIERS).nullish(),
  /** docs/34 §2: seconds of AI motion for this video (null = the tier's default for the video's length). */
  heroSeconds: z.number().int().min(0).max(180).nullish(),
  /** FR-REN-02: per-scene trims (replaces the list; [] or null clears). One entry per scene. */
  sceneTrims: z.array(SceneTrim).max(99).refine((xs) => new Set(xs.map((x) => x.sceneNo)).size === xs.length, 'One trim per scene').nullish(),
  platforms: z.array(z.enum(SOCIAL_PLATFORMS)).max(4).optional(),
  /** When it should go out (the planner sets this for scheduled videos). */
  slotAt: z.string().datetime({ offset: true }).nullish(),
});

export const CreateVideoBody = VideoOverrides.strict();
export type CreateVideoBody = z.infer<typeof CreateVideoBody>;
export const UpdateVideoBody = VideoOverrides.strict();
export type UpdateVideoBody = z.infer<typeof UpdateVideoBody>;

export const VideosQuery = z.object({ status: z.enum(VIDEO_STATUSES).optional() }).strict();

/** Workspace-wide planned videos for the Content Calendar (docs/23 P5): slots in [from, to). */
export const WorkspaceVideosQuery = z
  .object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
    clientId: z.string().uuid().optional(),
  })
  .strict()
  .refine((q) => new Date(q.to).getTime() - new Date(q.from).getTime() <= 62 * 86_400_000, 'At most 62 days at a time.');

/** A video on the calendar or in "Needs you": where it belongs and when it goes out. */
export interface VideoBrief {
  id: string; projectId: string; projectTitle: string; clientId: string; clientName: string; seq: number; title: string;
  status: VideoStatus; statusReason: string | null; slotAt: string | null; platforms: (typeof SOCIAL_PLATFORMS)[number][]; origin: VideoOrigin;
  /** docs/35 G40: the calendar places the slot on its client's day, like posts. */
  clientTimezone: string;
}

/** Dashboard "Needs you" for multi-video projects. */
export interface VideoAttentionView {
  /** Missed their slot and nobody chose Post late / Skip yet. */
  late: VideoBrief[];
  /** Slot within the next 6 hours and not approved yet. */
  atRisk: VideoBrief[];
  /** Schedules the planner paused, with why. */
  pausedSchedules: { projectId: string; projectTitle: string; clientName: string; reason: string }[];
}

/** One idea of a project's backlog (all research sets), and the video that used it. */
export interface BacklogIdea {
  id: string; setVersion: number; rank: number; hook: string; angle: string; format: string; score: number; niche: string | null; createdAt: string;
  usedBy: { videoId: string; seq: number; title: string; status: VideoStatus } | null;
}

/** A late video (missed its slot): post it as soon as it is approved, or skip it (ADR-013). */
export const LateDecisionBody = z.object({ decision: z.enum(LATE_DECISIONS) }).strict();
export type LateDecisionBody = z.infer<typeof LateDecisionBody>;

export const SchedulePreviewQuery = z.object({ days: z.coerce.number().int().min(1).max(31).default(7) }).strict();

// ───────────── schedule views (docs/23 §5) ─────────────

export interface PostingScheduleView extends Omit<PostingScheduleBody, 'dailyBudgetCap'> {
  id: string;
  projectId: string;
  version: number;
  dailyBudgetCap: number | null;
  pausedReason: string | null;
  lastPlannedAt: string | null;
  updatedAt: string;
}

export interface ScheduleCapacity {
  /** The client's daily cap from the plan (≤ 6). */
  perClientPerDay: number;
  /** Most slots on one weekday across ALL of this client's enabled schedules, this one included as saved/proposed. */
  clientBusiestDay: number;
  /** Monthly video allowance of the workspace (null = unlimited) and what is used this period. */
  monthly: { used: number; limit: number | null };
  /** Videos this schedule makes in a 30-day month. */
  perMonth: number;
  /** Connected accounts per platform for this client (the schedule posts to these). */
  accounts: { platform: string; connected: number }[];
  /** Problems that stop the schedule from being turned on, in plain words. */
  blockers: string[];
  /** Things to know that do not block it. */
  warnings: string[];
}

export interface ScheduleView {
  /** null = this project has no schedule yet; `defaults` is what the form starts from. */
  schedule: PostingScheduleView | null;
  defaults: PostingScheduleBody;
  capacity: ScheduleCapacity;
}

export interface SchedulePreviewSlot {
  at: string;
  date: string;
  time: string;
  platforms: (typeof SOCIAL_PLATFORMS)[number][];
  /** The video already planned for this slot, if any. */
  video: { id: string; seq: number; status: VideoStatus; title: string } | null;
  /** Why the planner would not fill it (the client's daily cap is full …), if it would not. */
  blockedBy: string | null;
}

export interface SchedulePreview {
  timezone: string;
  from: string;
  to: string;
  slots: SchedulePreviewSlot[];
  capacity: ScheduleCapacity;
}

// ───────────── API views ─────────────

export interface VideoSummary {
  id: string;
  projectId: string;
  clientId: string;
  seq: number;
  /** Display title: its own, else "<project>" (video #1) or "<project> #n". */
  title: string;
  /** Its own topic (null = the project's). */
  topic: string | null;
  status: VideoStatus;
  statusReason: string | null;
  origin: VideoOrigin;
  slotAt: string | null;
  platforms: (typeof SOCIAL_PLATFORMS)[number][];
  targetSeconds: number;
  costActual: number;
  lateDecision: LateDecision | null;
  thumbUrl: string | null;
  latestVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Effective settings (own value, else the project's) plus which ones the video overrides. */
export interface VideoDetail extends VideoSummary {
  version: number;
  settings: { topic: string | null; language: ScriptLanguage; targetSeconds: number; videoMode: (typeof VIDEO_MODES)[number]; voice: string | null; voiceSpeed: number; platforms: (typeof SOCIAL_PLATFORMS)[number][]; publishAt: string | null };
  overrides: string[];
  /** FR-REN-02: this video's own music track; null = the brand kit's music style decides. */
  music: MusicTrack | null;
  /** docs/26: this video's own caption style; null = the brand kit's caption style decides. */
  captionStyle: CaptionStyle | null;
  /** docs/34: the effective style, tier and hero seconds (video's own, else the project's), and the video's own values. */
  videoStyle: { style: VideoStyleId | null; qualityTier: QualityTier; heroSeconds: number | null; own: { style: VideoStyleId | null; qualityTier: QualityTier | null; heroSeconds: number | null } };
  /** docs/27 phase D: the project's approved look (it sets captions and music when the video has no choice of its own). */
  projectLook: { version: number; captionStyle: CaptionStyle; music: MusicTrack } | null;
  /** FR-REN-02: per-scene trims applied in the final assembly. */
  sceneTrims: SceneTrim[];
  /** docs/34 Phase 5: the creator's own voice recording (replaces the synthetic voice-over), if any. */
  ownVoice: { assetId: string; url: string; durationMs: number | null } | null;
  /** docs/34 Phase 5: the project's style lock, and whether it applies to this video (it does unless the video picked another style). */
  styleLock: { id: string; pilotVideoId: string; style: VideoStyleId | null; qualityTier: QualityTier | null; applies: boolean } | null;
  projectTitle: string;
  latestRun: { id: string; status: string; startedAt: string } | null;
}

export interface VideosView {
  items: VideoSummary[];
  counts: Partial<Record<VideoStatus, number>>;
}
