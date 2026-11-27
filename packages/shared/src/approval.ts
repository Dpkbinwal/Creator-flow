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

export const ApprovalQuery = z
  .object({ status: z.enum(['pending', 'changes_requested', 'approved', 'void', 'open', 'all']).default('open'), projectId: z.string().uuid().optional() })
  .strict();

// ───────────────────────── views ─────────────────────────

export interface ReviewCommentView {
  id: string; atMs: number; authorKind: 'client' | 'team'; authorName: string; body: string; parentId: string | null;
  resolvedAt: string | null; createdAt: string; isDecision: boolean; // the comment that came with "Request changes"
}

export interface ReviewLinkView {
  id: string; expiresAt: string; revokedAt: string | null; createdAt: string; lastUsedAt: string | null; createdByName: string | null;
  status: 'active' | 'expired' | 'revoked';
}

/** Team-side view (queue rows and the detail panel). */
export interface ApprovalView {
  id: string; status: ApprovalStatus; projectId: string; projectTitle: string; clientId: string; clientName: string;
  runId: string | null; mediaVersionId: string; version: number; sha256: string;
  videoUrl: string; thumbUrl: string | null; durationMs: number | null;
  dueAt: string | null; overdue: boolean; message: string | null; clientEmail: string | null;
  decidedAt: string | null; decidedByName: string | null; decisionComment: string | null;
  createdAt: string; commentCount: number; openCommentCount: number;
  links: ReviewLinkView[];
  comments?: ReviewCommentView[]; // detail only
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
  /** Other versions of this video (metadata only, no files: the token covers this version alone). */
  history: { version: number; createdAt: string; status: ApprovalStatus | null; current: boolean }[];
  newerVersion: number | null; // this version was replaced; the team will send a new link
}
