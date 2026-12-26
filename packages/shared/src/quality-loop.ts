// docs/34 Phase 5: the quality loop. Platform safe zones, what QC does not check, the pilot → style lock → series
// flow, the post kit per rendered version, and the creator's own voice recording.
import { z } from 'zod';
import type { QualityTier, VideoStyleId } from './video-styles';

// ───────────────────────── safe zones ─────────────────────────

/**
 * Bands of the frame (fractions of width/height) that the platform's own UI covers on a phone: the account row at the
 * top, the caption/description and buttons at the bottom, and the like/comment/share rail on the right. Text and faces
 * belong outside them. Vertical = Reels / TikTok / Shorts; square = feed posts; horizontal = YouTube.
 */
export interface SafeZone { top: number; bottom: number; left: number; right: number }
export const SAFE_ZONES: Record<'vertical' | 'square' | 'horizontal', SafeZone> = {
  vertical: { top: 0.1, bottom: 0.2, left: 0.05, right: 0.12 },
  square: { top: 0.06, bottom: 0.08, left: 0.05, right: 0.05 },
  horizontal: { top: 0.05, bottom: 0.05, left: 0.05, right: 0.05 },
};
export const frameShape = (width: number, height: number): keyof typeof SAFE_ZONES => (width > height ? 'horizontal' : width === height ? 'square' : 'vertical');
export const safeZoneFor = (width: number, height: number): SafeZone => SAFE_ZONES[frameShape(width, height)];
/** One line for prompts: where text and faces must not go. */
export const safeZoneText = (width: number, height: number) => {
  const z = safeZoneFor(width, height);
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  return `Keep text and faces out of the top ${pct(z.top)}, the bottom ${pct(z.bottom)} and the right ${pct(z.right)} of the frame (the app's buttons cover them).`;
};

// ───────────────────────── honest QC ─────────────────────────

/** What automatic QC never checks: shown next to the checks, so "pass" is not read as "everything verified". */
export const QC_UNCHECKED_ALWAYS = [
  'Facts, prices and claims in the script (the claim check, when it ran, is on the script page)',
  'How the voice sounds: accent, pronunciation of names, emotion',
  'Whether the hook holds attention and the video fits the audience',
  'Rights to uploaded images, clips and music',
] as const;

// ───────────────────────── style lock (pilot → series) ─────────────────────────

/** POST /projects/:id/style-lock: lock the project's look to an approved pilot video. */
export const StyleLockBody = z.object({ videoId: z.string().uuid() }).strict();
export type StyleLockBody = z.infer<typeof StyleLockBody>;
export interface StyleLockView {
  id: string; projectId: string; pilotVideoId: string; pilotTitle: string; pilotVersion: number | null;
  style: VideoStyleId | null; qualityTier: QualityTier | null; recipeVersion: number | null;
  character: string | null; characterRefUrl: string | null; captionStyle: string | null;
  createdBy: string | null; createdAt: string;
}

// ───────────────────────── post kit ─────────────────────────

export const POST_KIT_HASHTAGS = { min: 3, max: 5 } as const;
export const PostKitAnswer = z.object({
  caption: z.string().trim().min(1).max(600),
  hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{2,40}$/u)).min(POST_KIT_HASHTAGS.min).max(8),
  coverLine: z.string().trim().min(1).max(60),
});
export type PostKitAnswer = z.infer<typeof PostKitAnswer>;
export interface PostKitView {
  mediaVersionId: string; version: number; caption: string; hashtags: string[]; coverLine: string;
  coverUrl: string | null; providerId: string; simulated: boolean; createdAt: string;
}
/** Hashtags as posted: '#' prefix, no duplicates (case-insensitive), at most 5. */
export const normalizeHashtags = (tags: string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const tag = `#${t.trim().replace(/^#+/, '')}`;
    if (tag.length < 3 || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length === POST_KIT_HASHTAGS.max) break;
  }
  return out;
};

// ───────────────────────── own voice ─────────────────────────

/** PUT /videos/:id/own-voice: an uploaded audio asset (null = back to the synthetic voice). */
export const OwnVoiceBody = z.object({ assetId: z.string().uuid().nullable() }).strict();
export type OwnVoiceBody = z.infer<typeof OwnVoiceBody>;
export const OWN_VOICE_MIME = ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/mp4'] as const;
