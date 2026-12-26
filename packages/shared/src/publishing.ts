// Phase 7: publishing (docs/03 FR-PUB-01..09, FR-CAL-01/02, docs/07 §7.3, docs/08 social_accounts/posts/publish_attempts).
import { z } from 'zod';

export const SOCIAL_PLATFORMS = ['youtube', 'instagram', 'facebook', 'threads'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const ACCOUNT_STATUSES = ['connected', 'expiring', 'needs_reconnect', 'disconnected'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/**
 * Post lifecycle. Published ONLY after the platform returned the live post id (FR-PUB-05).
 * scheduled → queued → uploading → processing → published | failed;
 * held = waiting for a daily limit or a reconnect (has holdReason + the next try time);
 * needs_decision = the slot was missed by more than the grace window (FR-PUB-04): publish now or reschedule;
 * cancelled = removed before it started;
 * removed = it went live, then was taken down (by us, or found gone on the platform: docs/35 G18).
 */
export const POST_STATUSES = ['scheduled', 'queued', 'uploading', 'processing', 'published', 'failed', 'held', 'needs_decision', 'cancelled', 'removed'] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const ATTEMPT_STATES = ['initiated', 'uploading', 'processing', 'published', 'failed'] as const;
export type AttemptState = (typeof ATTEMPT_STATES)[number];

export const VISIBILITIES = ['public', 'unlisted', 'private'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** Per-platform field limits and preview truncation (FR-PUB-02, FR-PUB-09). */
export const PLATFORM_RULES: Record<SocialPlatform, {
  /** The platform's own label for AI-generated or altered media (NFR-CMP-04). */
  name: string; aiLabel: string; titleMax: number | null; captionMax: number; hashtagsMax: number; visibilities: Visibility[];
  firstComment: boolean; previewChars: number; format: string; dailyLimit: number | null;
}> = {
  youtube: { name: 'YouTube', aiLabel: 'Altered or synthetic content', titleMax: 100, captionMax: 5000, hashtagsMax: 15, visibilities: ['public', 'unlisted', 'private'], firstComment: true, previewChars: 100, format: 'Shorts', dailyLimit: null },
  instagram: { name: 'Instagram', aiLabel: 'AI info', titleMax: null, captionMax: 2200, hashtagsMax: 30, visibilities: ['public'], firstComment: true, previewChars: 125, format: 'Reels', dailyLimit: 50 },
  facebook: { name: 'Facebook', aiLabel: 'AI info', titleMax: 255, captionMax: 5000, hashtagsMax: 30, visibilities: ['public'], firstComment: true, previewChars: 125, format: 'Page Reels', dailyLimit: 30 },
  threads: { name: 'Threads', aiLabel: 'AI info', titleMax: null, captionMax: 500, hashtagsMax: 1, visibilities: ['public'], firstComment: false, previewChars: 500, format: 'Video post', dailyLimit: 250 },
};

// ───────────────────────── bodies ─────────────────────────

/** Test/simulation-only fault injection on a post (accepted only while PUBLISH_SIMULATE is on). */
export const PostSimulate = z
  .object({
    crashAfterAccept: z.boolean().optional(), // CH-09: the worker dies right after the platform accepted the post
    timeoutAfterAccept: z.boolean().optional(), // TC-PUB-04: the publish call times out although the platform did post
    failUpload: z.enum(['transient', 'permanent', 'reconnect', 'quota']).optional(), // docs/29 §10.1 #1: one failure of that publish class
    slowProcessingMs: z.number().int().min(0).max(60_000).optional(),
  })
  .strict();
export type PostSimulate = z.infer<typeof PostSimulate>;

export const PostTarget = z
  .object({
    accountId: z.string().uuid(),
    title: z.string().trim().max(255).optional(),
    caption: z.string().max(5000).default(''),
    hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u, 'Hashtags are letters, numbers and _')).max(30).default([]),
    coverAssetId: z.string().uuid().optional(),
    visibility: z.enum(VISIBILITIES).default('public'),
    firstComment: z.string().max(2200).optional(),
    publishAt: z.string().datetime({ offset: true }).optional(), // omitted = publish now
    /** NFR-CMP-04: tell the platform the video is AI-generated (its "altered or synthetic content" label). On by default. */
    aiDisclosure: z.boolean().default(true),
  })
  .strict();
export type PostTarget = z.infer<typeof PostTarget>;

/** POST /versions/:id/posts. 409 APPROVAL_REQUIRED unless the version is approved and its hash matches (FR-PUB-03). */
export const CreatePostsBody = z.object({ targets: z.array(PostTarget).min(1).max(8), simulate: PostSimulate.optional() }).strict();
export type CreatePostsBody = z.infer<typeof CreatePostsBody>;

/** PATCH /posts/:id: edit or reschedule before it starts (FR-CAL-02). */
/**
 * Taking a live post down (docs/35 G18). `delete` asks the platform to delete it; `mark` only records that someone already
 * deleted it on the platform (the only way for Instagram, whose API cannot delete posts).
 */
export const UnpublishPostBody = z.object({ mode: z.enum(['delete', 'mark']).default('delete') });
export type UnpublishPostBody = z.infer<typeof UnpublishPostBody>;
/** Platforms whose API lets an app delete a post it published. */
export const PLATFORM_CAN_DELETE: Record<SocialPlatform, boolean> = { youtube: true, instagram: false, facebook: true, threads: true };

export const UpdatePostBody = z
  .object({
    title: z.string().trim().max(255).optional(),
    caption: z.string().max(5000).optional(),
    hashtags: PostTarget.shape.hashtags.optional(),
    visibility: z.enum(VISIBILITIES).optional(),
    firstComment: z.string().max(2200).nullable().optional(),
    publishAt: z.string().datetime({ offset: true }).nullable().optional(), // null = now
    aiDisclosure: z.boolean().optional(),
  })
  .strict();

export const PostsQuery = z
  .object({
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    clientId: z.string().uuid().optional(),
    projectId: z.string().uuid().optional(),
    videoId: z.string().uuid().optional(),
    platform: z.enum(SOCIAL_PLATFORMS).optional(),
    status: z.enum(POST_STATUSES).optional(),
    // docs/29 §4.3: keyset paging of the "most recent" list (no date range): pass the previous page's nextCursor.
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

export const AccountsQuery = z.object({ clientId: z.string().uuid().optional() }).strict();

// ───────────────────────── views ─────────────────────────

export interface SocialAccountView {
  id: string; clientId: string; clientName: string; platform: SocialPlatform; externalId: string; displayName: string; handle: string | null;
  status: AccountStatus; statusReason: string | null; expiresAt: string | null; scopes: string[];
  connectedAt: string; connectedByName: string | null; simulated: boolean;
  limit: { used: number; max: number | null; resetsAt: string | null } | null; // daily publishing limit (FR-PUB-07)
}

export interface PostView {
  id: string; projectId: string; projectTitle: string; clientId: string; clientName: string; runId: string | null;
  /** docs/23: the video this post publishes. */
  videoId?: string;
  mediaVersionId: string; version: number; accountId: string; accountName: string; platform: SocialPlatform;
  title: string | null; caption: string; hashtags: string[]; visibility: Visibility; firstComment: string | null; aiDisclosure: boolean; coverUrl: string | null; thumbUrl: string | null;
  publishAt: string | null; status: PostStatus; holdReason: string | null; nextTryAt: string | null;
  externalPostId: string | null; permalink: string | null; publishedAt: string | null; error: string | null;
  attempt: { state: AttemptState; attempts: number; updatedAt: string } | null;
  clientTimezone: string; createdAt: string; editable: boolean;
}

export interface PublishAttemptView {
  id: string; state: AttemptState; idempotencyKey: string; attempts: number; uploadUri: string | null; containerId: string | null;
  externalPostId: string | null; errorClass: string | null; error: string | null; startedAt: string; updatedAt: string;
  events: { at: string; message: string }[];
}

/** What the publish form needs for one approved version: accounts per platform and defaults from the script. */
export interface PublishSetupView {
  mediaVersionId: string; version: number; approved: boolean; approvalStatus: string | null; approvedBy: string | null;
  projectId: string; clientId: string; clientName: string; clientTimezone: string; projectPlatforms: SocialPlatform[]; publishAt: string | null;
  defaults: { title: string; caption: string; hashtags: string[] };
  accounts: SocialAccountView[]; existing: PostView[]; thumbUrl: string | null; durationMs: number;
}
