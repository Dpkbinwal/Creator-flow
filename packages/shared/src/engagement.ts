// Engagement inbox (docs/38 §3.8): every comment on every published post, across platforms, in one list. Each comment
// is sorted (lead / question / praise / needs care / spam, with a one-line reason) and gets a reply draft in the
// brand's voice that a person edits and sends. A comment can be hidden, or sent to the client as a lead by email.
import { z } from 'zod';
import type { SocialPlatform } from './publishing';

export const COMMENT_INTENTS = ['lead', 'question', 'praise', 'needs_care', 'spam'] as const;
export type CommentIntent = (typeof COMMENT_INTENTS)[number];
export const COMMENT_INTENT_LABELS: Record<CommentIntent, string> = { lead: 'Lead', question: 'Question', praise: 'Praise', needs_care: 'Needs care', spam: 'Spam' };
/** Filter tab labels (plural where it reads better). */
export const COMMENT_INTENT_TABS: Record<CommentIntent, string> = { lead: 'Leads', question: 'Questions', praise: 'Praise', needs_care: 'Needs care', spam: 'Spam' };

/** new = waiting for a person; replied = a reply was sent; hidden = hidden on the platform; dismissed = done without a reply. */
export const COMMENT_STATUSES = ['new', 'replied', 'hidden', 'dismissed'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

/** Comments are read for posts published within this many days... */
export const INBOX_FETCH_DAYS = 30;
/** ...every this many minutes (and on "Refresh"). */
export const INBOX_FETCH_MINUTES = 15;
export const REPLY_MAX = 2000;

export const InboxQuery = z.object({
  clientId: z.string().uuid().optional(),
  intent: z.enum(COMMENT_INTENTS).optional(),
  /** Absent = every comment except hidden ones. */
  status: z.enum(COMMENT_STATUSES).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export type InboxQuery = z.infer<typeof InboxQuery>;

export const SaveReplyDraftBody = z.object({ replyDraft: z.string().max(REPLY_MAX) }).strict();
export type SaveReplyDraftBody = z.infer<typeof SaveReplyDraftBody>;

export const SendReplyBody = z.object({ text: z.string().trim().min(1, 'Write a reply first').max(REPLY_MAX) }).strict();
export type SendReplyBody = z.infer<typeof SendReplyBody>;

export const InboxRefreshBody = z.object({ clientId: z.string().uuid().optional() }).strict();
export type InboxRefreshBody = z.infer<typeof InboxRefreshBody>;

export const InboxEnabledBody = z.object({ enabled: z.boolean() }).strict();
export type InboxEnabledBody = z.infer<typeof InboxEnabledBody>;

export interface CommentView {
  id: string;
  clientId: string;
  clientName: string;
  /** The client has a contact email, so "Send to client as a lead" can work. */
  clientHasContact: boolean;
  postId: string;
  videoId: string;
  platform: SocialPlatform;
  /** The video the comment is on (the post's title, else the video's, else the project's). */
  videoTitle: string;
  thumbUrl: string | null;
  /** The comment on the platform (YouTube) or the post it is on; null while unknown. */
  link: string | null;
  authorName: string;
  authorHandle: string | null;
  text: string;
  publishedAt: string;
  /** null = not sorted yet (the next read sorts it). */
  intent: CommentIntent | null;
  reason: string | null;
  /** ai = written by the model; rules = keyword rules (simulation, or the model was unavailable). */
  sortedBy: 'ai' | 'rules' | null;
  status: CommentStatus;
  /** The editable draft; empty for spam. */
  replyDraft: string;
  replyText: string | null;
  repliedAt: string | null;
  repliedByName: string | null;
  leadSentAt: string | null;
  /** Generated sample comment (simulation), never a real person. */
  simulated: boolean;
}

export type InboxCounts = Record<CommentIntent | 'all' | 'hidden', number>;

export interface InboxPermissionGap {
  platform: SocialPlatform;
  /** Live accounts whose connection lacks the comment permission (reconnect them after the platform review). */
  accounts: number;
}

export interface InboxView {
  enabled: boolean;
  items: CommentView[];
  nextCursor: string | null;
  /** Comments per intent (every status but hidden), with the same client filter. */
  counts: InboxCounts;
  /** Comments still waiting for a person (status new, not spam). */
  needReply: number;
  /** Platforms whose live accounts cannot be read yet (missing comment permission). */
  waiting: InboxPermissionGap[];
  /** Any listed comment is generated sample data. */
  simulated: boolean;
  lastFetchedAt: string | null;
  /** The brand kit notes of the listed comments' clients (the reply box warns about banned words as you type). */
  brands: Record<string, { tone: string | null; bannedWords: string[] }>;
}

export interface InboxSettingsView {
  enabled: boolean;
  clients: { clientId: string; name: string; enabled: boolean; hasContact: boolean }[];
  /** Per platform: connected accounts and how many can be read for comments. */
  platforms: { platform: SocialPlatform; accounts: number; withPermission: number; simulated: number }[];
  lastFetchedAt: string | null;
  fetchEveryMinutes: number;
  /** Platform calls need the optional comment permissions, which each platform grants only after its app review. */
  needsPlatformReview: boolean;
}

export interface InboxRefreshResult { posts: number; fetched: number; added: number; sorted: number; skipped: number }
