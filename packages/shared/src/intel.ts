// Content intelligence (docs/29 §8): per-client sources, the items fetched from them, and ranked, cited opportunities.
import { z } from 'zod';
import type { HookType } from './content';
import type { SocialPlatform } from './publishing';

export const SOURCE_KINDS = ['rss', 'web', 'youtube', 'upload'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const SOURCE_KIND_LABELS: Record<SourceKind, string> = { rss: 'RSS / Atom feed', web: 'Web page', youtube: 'YouTube channel', upload: 'Uploaded document' };
/** Uploaded documents are cited with this pseudo-address (no link): upload://<sourceId>. */
export const UPLOAD_URL_PREFIX = 'upload://';
export const UPLOAD_MAX_CHARS = 200_000;
/** How often a source may be fetched, in minutes (the default and the allowed range). */
export const SOURCE_FETCH_MINUTES = { default: 180, min: 30, max: 1440 } as const;
export const MAX_SOURCES_PER_CLIENT = 25;
/** Items older than this are not scored and are deleted by the pruner. */
export const INTEL_ITEM_DAYS = 90;
export const OPPORTUNITY_WINDOW_DAYS = 14;

export const CreateSourceBody = z.object({
  url: z.string().trim().url().max(2000),
  kind: z.enum(['rss', 'web', 'youtube']).optional(), // omitted = detect (YouTube channel addresses are recognised)
  title: z.string().trim().min(1).max(120).optional(),
  fetchEveryMinutes: z.number().int().min(SOURCE_FETCH_MINUTES.min).max(SOURCE_FETCH_MINUTES.max).optional(),
}).strict();
export type CreateSourceBody = z.infer<typeof CreateSourceBody>;

/** docs/29 §8: a document the team uploads (pasted text, or a text / Markdown / HTML file read in the browser). */
export const UploadSourceBody = z.object({
  title: z.string().trim().min(1).max(120),
  text: z.string().trim().min(200, 'Add at least a few paragraphs (200 characters).').max(UPLOAD_MAX_CHARS, `Keep it under ${UPLOAD_MAX_CHARS.toLocaleString('en')} characters (split long documents).`),
  /** html = strip tags first (an uploaded .html file). */
  format: z.enum(['text', 'html']).default('text'),
}).strict();
export type UploadSourceBody = z.infer<typeof UploadSourceBody>;

export const UpdateSourceBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  paused: z.boolean().optional(),
  fetchEveryMinutes: z.number().int().min(SOURCE_FETCH_MINUTES.min).max(SOURCE_FETCH_MINUTES.max).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: 'Change at least one field.' });
export type UpdateSourceBody = z.infer<typeof UpdateSourceBody>;

export interface SourceView {
  id: string; clientId: string; kind: SourceKind; url: string; title: string;
  status: 'active' | 'paused' | 'error';
  lastError: string | null; lastFetchedAt: string | null; nextFetchAt: string | null; fetchEveryMinutes: number;
  items: number; createdAt: string;
}

export interface OpportunityCitation { itemId: string; chunkId: string | null; url: string; title: string; quote: string; publishedAt: string | null }

export interface OpportunityView {
  id: string; clientId: string; title: string; angle: string;
  hooks: { type: HookType; text: string }[];
  format: string; lengthSeconds: number; platform: SocialPlatform | null;
  /** 0–100, and the four factors it is made of (each 0–1, prior around 1). */
  score: number; factors: { relevance: number; velocity: number; novelty: number; prior: number };
  mentions: number; sources: number;
  citations: OpportunityCitation[];
  status: 'new' | 'used' | 'dismissed';
  firstSeenAt: string; lastSeenAt: string;
}

export const OpportunityQuery = z.object({
  status: z.enum(['new', 'used', 'dismissed', 'all']).default('new'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const OpportunityPatch = z.object({ status: z.enum(['new', 'used', 'dismissed']) }).strict();
