// Phase 6: client approval (docs/03 FR-APR-01..06, docs/08 approvals/review_links/review_comments, docs/09 §2.6).
import { z } from 'zod';

export const APPROVAL_STATUSES = ['pending', 'changes_requested', 'approved', 'void'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const REVIEW_TTL_DAYS_DEFAULT = 14;

// ───────────────────────── bodies ─────────────────────────

/** POST /versions/:id/approvals: send a version for review (creates the pending approval if needed + a new link). */
export const SendForReviewBody = z
  .object({
    dueAt: z.string().datetime({ offset: true }).optional(),
    message: z.string().trim().max(2000).optional(),
    clientEmail: z.string().trim().email().max(254).optional(),
    expiresInDays: z.number().int().min(1).max(60).optional(), // link lifetime; default REVIEW_TTL_DAYS_DEFAULT
  })
  .strict();
export type SendForReviewBody = z.infer<typeof SendForReviewBody>;

/** Team comment / reply on an approval (POST /approvals/:id/comments). */
export const TeamCommentBody = z
  .object({ atMs: z.number().int().min(0).max(3_600_000), body: z.string().trim().min(1).max(2000), parentId: z.string().uuid().optional() })
  .strict();

/** Client comment from the portal (POST /review/comments). The reviewer types their name once. */
export const ReviewCommentBody = z
  .object({
    atMs: z.number().int().min(0).max(3_600_000),
    body: z.string().trim().min(1).max(2000),
    parentId: z.string().uuid().optional(),
    authorName: z.string().trim().min(1).max(80),
  })
  .strict();
export type ReviewCommentBody = z.infer<typeof ReviewCommentBody>;

/** POST /review/decision. A comment is required to request changes (FR-APR-04). */
export const ReviewDecisionBody = z
  .object({
    decision: z.enum(['approve', 'request_changes']),
    comment: z.string().trim().max(2000).optional(),
    atMs: z.number().int().min(0).max(3_600_000).optional(), // where the change request points, if anywhere
    authorName: z.string().trim().min(1).max(80),
  })
  .strict()
  .refine((b) => b.decision === 'approve' || (b.comment?.length ?? 0) >= 3, { message: 'Say what should change (at least a few words).', path: ['comment'] });
export type ReviewDecisionBody = z.infer<typeof ReviewDecisionBody>;

/** docs/23, ADR-013: a team member approves (or asks for changes) in the app. */
export const TeamDecisionBody = z
  .object({ decision: z.enum(['approve', 'request_changes']), comment: z.string().trim().max(2000).optional() })
  .strict();
export type TeamDecisionBody = z.infer<typeof TeamDecisionBody>;

/**
 * GET /approvals (FR-APR-06): the queue sorted by due date (none last), then newest. Cursor-paged: pass the previous
 * page's `nextCursor` as `cursor`. `q` searches the project title and client name.
 */
export const ApprovalQuery = z
  .object({
    status: z.enum(['pending', 'changes_requested', 'approved', 'void', 'open', 'all']).default('open'),
    projectId: z.string().uuid().optional(),
    videoId: z.string().uuid().optional(),
    q: z.string().trim().max(100).optional(),
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

/** Counts for the queue's chips and stat tiles, over the same project/video/search filter, ignoring status and paging. */
export interface ApprovalCounts {
  open: number; pending: number; changes_requested: number; approved: number; void: number; all: number;
  overdue: number;
  /** Pending approvals whose newest link was sent but never opened. */
  unopened: number;
  /** Mean time from sending to the client's approval, over approved items; null when none. */
  avgTurnaroundMs: number | null;
}
export interface ApprovalPage { items: ApprovalView[]; nextCursor: string | null; counts: ApprovalCounts }

// ───────────────────────── views ─────────────────────────

export interface ReviewCommentView {
  id: string; atMs: number; authorKind: 'client' | 'team'; authorName: string; body: string; parentId: string | null;
  resolvedAt: string | null; createdAt: string; isDecision: boolean; // the comment that came with "Request changes"
  /** docs/35 G11: the scene playing at atMs in the reviewed version (null: logo intro/outro, a general note, or unknown). */
  sceneNo?: number | null;
  /** docs/35 G12: an open comment carried over from this earlier version (its time is where it was in that version). */
  fromVersion?: number | null;
}

/** docs/35 G11: where a scene sits in a rendered version (after the logo intro and any trims). */
export interface SceneSpan { sceneNo: number; startMs: number; endMs: number }

/** The scene playing at `atMs` in a version, or null (intro, outro, or no timeline). */
export function sceneAt(timeline: SceneSpan[] | null | undefined, atMs: number): number | null {
  if (!timeline?.length) return null;
  return timeline.find((s) => atMs >= s.startMs && atMs < s.endMs)?.sceneNo ?? null;
}

export interface ReviewLinkView {
  id: string; expiresAt: string; revokedAt: string | null; createdAt: string; lastUsedAt: string | null; createdByName: string | null;
  status: 'active' | 'expired' | 'revoked';
}

/** Team-side view (queue rows and the detail panel). */
export interface ApprovalView {
  id: string; status: ApprovalStatus; projectId: string; projectTitle: string; clientId: string; clientName: string;
  /** docs/23: the video under review and its title ("<project>" for video #1, "<project> #n" after). */
  videoId?: string; videoTitle?: string;
  runId: string | null; mediaVersionId: string; version: number; sha256: string;
  videoUrl: string; thumbUrl: string | null; durationMs: number | null;
  /** docs/29 V9: the version's frame (9:16, 16:9 or 1:1). */
  width?: number; height?: number;
  dueAt: string | null; overdue: boolean; message: string | null; clientEmail: string | null;
  decidedAt: string | null; decidedByName: string | null; decisionComment: string | null;
  createdAt: string; commentCount: number; openCommentCount: number;
  links: ReviewLinkView[];
  comments?: ReviewCommentView[]; // detail only
  /** docs/35 G11: the reviewed version's scene timeline (detail only). */
  scenes?: SceneSpan[];
  newerVersion: number | null; // set when voided by a newer render
}

/** Returned once when a link is created: the raw token is never stored or shown again. */
export interface SendForReviewResult { approval: ApprovalView; link: ReviewLinkView & { url: string }; emailed: boolean; emailNote: string }

/** Public portal data (GET /review with `Authorization: Review <token>`). Scoped to one version. */
export interface ReviewPortalView {
  approvalId: string; status: ApprovalStatus;
  workspaceName: string; clientName: string; projectTitle: string; brandColor: string | null;
  version: number; sha256: string; videoUrl: string; posterUrl: string | null; durationMs: number | null; width: number | null; height: number | null;
  captions: { startMs: number; endMs: number; text: string }[];
  platforms: string[]; publishAt: string | null;
  dueAt: string | null; message: string | null; expiresAt: string;
  decidedAt: string | null; decidedByName: string | null; decisionComment: string | null;
  comments: ReviewCommentView[];
  /** docs/35 G11: the scenes on the player's timeline. */
  scenes?: SceneSpan[];
  /**
   * Other versions of this video. docs/35 G12: `viewable` = an EARLIER version that was sent for review, which this link
   * can open read-only (GET /review/versions/:n) to compare. Later versions stay closed to it.
   */
  history: { version: number; createdAt: string; status: ApprovalStatus | null; current: boolean; viewable?: boolean }[];
  newerVersion: number | null; // this version was replaced; the team will send a new link
  /** docs/35 G12: an earlier version opened from a newer link, for comparison: no decisions or comments. */
  readOnly?: boolean;
}

// ───────────────────────── project review link (docs/23 P5, ADR-013) ─────────────────────────
// One link per project for the client: every video waiting for review and every late video, decided one by one.

export const CreateBatchLinkBody = z
  .object({
    expiresInDays: z.number().int().min(1).max(30).default(14),
    clientEmail: z.string().trim().email().max(200).optional(),
    message: z.string().trim().max(1000).optional(),
  })
  .strict();
export type CreateBatchLinkBody = z.infer<typeof CreateBatchLinkBody>;

export const BatchDecisionBody = z
  .object({
    decision: z.enum(['approve', 'request_changes']),
    comment: z.string().trim().max(2000).optional(),
    authorName: z.string().trim().min(1).max(80),
  })
  .strict();
export type BatchDecisionBody = z.infer<typeof BatchDecisionBody>;

/** POST /review/batch/approvals/:id/comments (docs/35 G13): same rules as the single-video portal. */
export const BatchCommentBody = ReviewCommentBody;

export const BatchLateBody = z.object({ decision: z.enum(['post_late', 'skip']), authorName: z.string().trim().min(1).max(80) }).strict();
export type BatchLateBody = z.infer<typeof BatchLateBody>;

export interface BatchLinkView {
  id: string; expiresAt: string; revokedAt: string | null; lastUsedAt: string | null; createdAt: string; createdByName: string | null;
  clientEmail: string | null; status: 'active' | 'expired' | 'revoked';
}
export interface BatchLinkCreated { link: BatchLinkView; url: string; emailed: boolean; emailNote: string }

export interface BatchPortalItem {
  videoId: string; seq: number; title: string; topic: string | null;
  /** The video's state: in_review (decide), late (post late / skip; maybe also decide), approved / scheduled / published (done). */
  videoStatus: string; slotAt: string | null; platforms: string[]; lateDecision: 'post_late' | 'skip' | null;
  /** The version waiting for a decision, if any (approve / request changes). */
  approval: {
    id: string; status: ApprovalStatus; version: number; sha256: string; videoUrl: string; posterUrl: string | null; durationMs: number | null; decidedByName: string | null; decisionComment: string | null;
    /** docs/35 G13: time-pinned comments, captions and the scene timeline, as on the single-video review page. */
    width?: number | null; height?: number | null;
    comments: ReviewCommentView[]; captions: { startMs: number; endMs: number; text: string }[]; scenes: SceneSpan[];
  } | null;
  /** docs/35 G13: where the video is live (published posts with their links) or scheduled. */
  posts: { platform: string; status: string; permalink: string | null; publishAt: string | null; publishedAt: string | null }[];
}
export interface BatchPortalView {
  workspaceName: string; clientName: string; projectTitle: string; brandColor: string | null; message: string | null; expiresAt: string;
  items: BatchPortalItem[];
  /** Counts for the header: waiting for you / late / done in the last 7 days. */
  counts: { toReview: number; late: number; done: number };
}
