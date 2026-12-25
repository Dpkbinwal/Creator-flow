// Clip finder (docs/38 §3.2): one long video in → transcript → ranked moments → chosen moments cut to 9:16 captioned
// shorts, each a video in a project (so approvals, scheduling and analytics work unchanged).
import { z } from 'zod';
import { CAPTION_STYLE_IDS } from './media';

/** How a wide source is fitted into 9:16. `track` follows the busiest part of the frame (the speaker), `centre` crops the middle, `split` stacks the left and right halves (two people side by side). */
export const REFRAME_MODES = ['track', 'centre', 'split'] as const;
export type ReframeMode = (typeof REFRAME_MODES)[number];
export const REFRAME_LABEL: Record<ReframeMode, string> = { track: 'Follow the speaker', centre: 'Centre crop', split: 'Split screen' };
export const REFRAME_HINT: Record<ReframeMode, string> = {
  track: 'The crop moves with whoever is talking or moving',
  centre: 'A fixed crop from the middle of the frame',
  split: 'Left and right halves stacked: good for two people side by side',
};

/** queued → (fetching a direct link) → transcribing → ranking → ready | failed. */
export const CLIP_SOURCE_STATUSES = ['queued', 'fetching', 'transcribing', 'ranking', 'ready', 'failed'] as const;
export type ClipSourceStatus = (typeof CLIP_SOURCE_STATUSES)[number];
export const CLIP_SOURCE_BUSY: readonly ClipSourceStatus[] = ['queued', 'fetching', 'transcribing', 'ranking'];

/** idle → queued → making → made | failed. */
export const CLIP_MAKE_STATUSES = ['idle', 'queued', 'making', 'made', 'failed'] as const;
export type ClipMakeStatus = (typeof CLIP_MAKE_STATUSES)[number];

/** Moments are 15–75 s on a normal source; shorter sources get proportionally shorter moments. */
export const CLIP_MIN_MS = 15_000;
export const CLIP_MAX_MS = 75_000;
/** At most this many moments are kept per source, and made per request. */
export const CLIP_MAX_CANDIDATES = 12;
export const CLIP_MAX_MAKE = 12;
/** Sources can be up to 2 hours long. */
export const CLIP_SOURCE_MAX_MS = 2 * 3600_000;
/** A direct MP4 link is downloaded up to this size; bigger files are uploaded instead. */
export const CLIP_URL_MAX_BYTES = 250 * 1024 * 1024;

/**
 * Pages on video platforms (YouTube, TikTok, Instagram, Vimeo, Facebook, X…). We never download from them (their terms
 * forbid it): the owner downloads their own file and uploads it.
 */
const PLATFORM_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|tiktok\.com|instagram\.com|vimeo\.com|facebook\.com|fb\.watch|twitter\.com|x\.com|twitch\.tv|dailymotion\.com|linkedin\.com|loom\.com)$/i;
export function isPlatformPageUrl(raw: string): boolean {
  try {
    return PLATFORM_HOSTS.test(new URL(/^[a-z]+:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`).hostname);
  } catch {
    return false;
  }
}
export const PLATFORM_URL_MESSAGE = 'We can\'t download from YouTube or other video sites (their terms don\'t allow it). Download your own video file and upload it here, or paste a direct link to an .mp4 file.';

export const CreateClipSourceBody = z
  .object({
    /** A video already uploaded through POST /media/uploads (MP4 or MOV). */
    assetId: z.string().uuid().optional(),
    /** Or a direct https link to an .mp4 file. */
    url: z.string().trim().min(4).max(2000).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    clientId: z.string().uuid().optional(),
    projectId: z.string().uuid().optional(),
  })
  .strict()
  .refine((b) => !!b.assetId !== !!b.url, { message: 'Give either an uploaded file or a link, not both.', path: ['assetId'] });
export type CreateClipSourceBody = z.infer<typeof CreateClipSourceBody>;

/** PUT /clips/sources/:id/selection: the moments that are ticked (all others are unticked). */
export const ClipSelectionBody = z.object({ candidateIds: z.array(z.string().uuid()).max(CLIP_MAX_CANDIDATES) }).strict();
export type ClipSelectionBody = z.infer<typeof ClipSelectionBody>;

export const MakeClipsBody = z
  .object({
    candidateIds: z.array(z.string().uuid()).min(1).max(CLIP_MAX_MAKE),
    projectId: z.string().uuid(),
    reframe: z.enum(REFRAME_MODES).default('track'),
    /** A burned-in caption look, or `none` for no captions. */
    captionStyle: z.union([z.enum(CAPTION_STYLE_IDS), z.literal('none')]).default('word_pop'),
  })
  .strict();
export type MakeClipsBody = z.input<typeof MakeClipsBody>;

export const ClipSourcesQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();

export interface ClipCandidateView {
  id: string;
  rank: number;
  startMs: number;
  endMs: number;
  title: string;
  hook: string;
  reason: string;
  /** 0–100. */
  score: number;
  selected: boolean;
  /** The words spoken in the moment (trimmed). */
  excerpt: string;
  thumbUrl: string | null;
  makeStatus: ClipMakeStatus;
  makeError: string | null;
  /** The video made from this moment, once made. */
  video: { id: string; projectId: string; title: string; status: string } | null;
}

export interface ClipSourceSummary {
  id: string;
  title: string;
  status: ClipSourceStatus;
  error: string | null;
  /** upload = a file uploaded here; url = downloaded from a direct link. */
  origin: 'upload' | 'url';
  sourceUrl: string | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  assetId: string | null;
  fileUrl: string | null;
  thumbUrl: string | null;
  clientId: string | null;
  projectId: string | null;
  candidateCount: number;
  madeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClipSourceDetail extends ClipSourceSummary {
  language: string | null;
  wordCount: number;
  /** Which engines did the work (shown in the summary; simulated runs say so). */
  asrProvider: string | null;
  rankProvider: string | null;
  simulated: boolean;
  candidates: ClipCandidateView[];
}

/** Rough wall-clock time to cut, reframe and caption `n` moments totalling `totalMs` (CPU encode ≈ real time + a few seconds each). */
export function clipMakeEstimate(n: number, totalMs: number): { minutes: number } {
  if (n <= 0) return { minutes: 0 };
  return { minutes: Math.max(1, Math.ceil((totalMs * 1.2 + n * 8000) / 60_000)) };
}

