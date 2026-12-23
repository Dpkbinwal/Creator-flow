// Content intelligence (docs/29 §8): per-client sources, the items fetched from them, and ranked, cited opportunities.
import { z } from 'zod';
import { PLATFORMS, type Platform } from './api';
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

/**
 * docs/35 G38: what an opportunity fills in on a new project when the form leaves it unset. The brief carries the angle,
 * hooks and the sources it was found in, so the script writer works from the same idea the card showed. The web form
 * shows the same values (editable) before the project is made.
 */
export function opportunityDefaults(o: { title: string; angle: string; hooks: unknown; lengthSeconds: number; platform: string | null; citations: unknown }) {
  const hooks = (Array.isArray(o.hooks) ? o.hooks : [])
    .map((h) => (h && typeof h === 'object' ? String((h as { text?: unknown }).text ?? '') : String(h ?? '')))
    .filter(Boolean)
    .slice(0, 4);
  const cites = (Array.isArray(o.citations) ? o.citations : []) as { title?: string; url?: string }[];
  const sources = [...new Map(cites.filter((c) => c?.url).map((c) => [c.url, c] as const)).values()].slice(0, 5);
  const brief = [
    `Idea: ${o.title}`,
    o.angle ? `Angle: ${o.angle}` : '',
    hooks.length ? `Hooks to try:\n${hooks.map((h) => `- ${h}`).join('\n')}` : '',
    sources.length ? `Found in:\n${sources.map((s) => `- ${s.title || s.url} (${s.url})`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n').slice(0, 4000);
  const platforms = o.platform && (PLATFORMS as readonly string[]).includes(o.platform) ? [o.platform as Platform] : undefined;
  return { topic: o.title.trim().slice(0, 300), brief, targetSeconds: Math.max(15, Math.min(180, Math.round(o.lengthSeconds || 60))), platforms };
}

export const OpportunityQuery = z.object({
  status: z.enum(['new', 'used', 'dismissed', 'all']).default('new'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const OpportunityPatch = z.object({ status: z.enum(['new', 'used', 'dismissed']) }).strict();
