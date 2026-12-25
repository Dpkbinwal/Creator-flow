// docs/38 §3.4 Dub studio: one approved video → a derived video per language (script translated with a fit and
// back-translation check, voice remade in that language, captions re-timed from the new voice, rendered). Each dub is
// its own video, so it is reviewed, approved and published as its own post.
import { z } from 'zod';
import { SCRIPT_LANGUAGES, type ScriptLanguage } from './content';

/**
 * The language grid. `available` languages are script languages the pipeline can voice and caption (voice routing by
 * language: Kokoro for en/hi, the cloud voices for the rest; Whisper aligns each; caption fonts cover Latin and
 * Devanagari). The others are shown disabled until a voice route and a caption font serve them.
 */
export interface DubLanguageDef { id: string; label: string; native: string; captions: string; available: boolean; reason?: string }
const NATIVE: Record<ScriptLanguage, { native: string; captions: string }> = {
  en: { native: 'English', captions: 'Latin' },
  hi: { native: 'हिन्दी', captions: 'Devanagari' },
  mr: { native: 'मराठी', captions: 'Devanagari' },
  es: { native: 'Español', captions: 'Latin' },
  fr: { native: 'Français', captions: 'Latin' },
  de: { native: 'Deutsch', captions: 'Latin' },
  pt: { native: 'Português', captions: 'Latin' },
  it: { native: 'Italiano', captions: 'Latin' },
  id: { native: 'Bahasa', captions: 'Latin' },
};
export const DUB_UNAVAILABLE_REASON = 'No voice for this language yet';
export const DUB_LANGUAGES: DubLanguageDef[] = [
  ...SCRIPT_LANGUAGES.map((l) => ({ id: l.id, label: l.label, ...NATIVE[l.id], available: true })),
  ...[
    { id: 'ta', label: 'Tamil', native: 'தமிழ்', captions: 'Tamil' },
    { id: 'te', label: 'Telugu', native: 'తెలుగు', captions: 'Telugu' },
    { id: 'bn', label: 'Bengali', native: 'বাংলা', captions: 'Bengali' },
    { id: 'kn', label: 'Kannada', native: 'ಕನ್ನಡ', captions: 'Kannada' },
    { id: 'ar', label: 'Arabic', native: 'العربية', captions: 'Right to left' },
  ].map((l) => ({ ...l, available: false, reason: DUB_UNAVAILABLE_REASON })),
];
export const dubLanguage = (id: string) => DUB_LANGUAGES.find((l) => l.id === id);

export const DUB_VOICE_MODES = ['native', 'same'] as const;
export type DubVoiceMode = (typeof DUB_VOICE_MODES)[number];
export const DUB_VOICE_LABELS: Record<DubVoiceMode, string> = { native: 'Native stock voice', same: 'Same voice (cloned)' };
/** `audio_tracks` is stored as the team's intent only: each dub is still its own video until YouTube multi-audio publishing is built. */
export const DUB_PUBLISH_AS = ['posts', 'audio_tracks'] as const;
export type DubPublishAs = (typeof DUB_PUBLISH_AS)[number];
export const DUB_PUBLISH_LABELS: Record<DubPublishAs, string> = { posts: 'One post per language', audio_tracks: 'Extra audio tracks on YouTube' };

/** queued → translating (translate, fit, back-translate) → starting (video, script, storyboard copy) → producing (its run). */
export const DUB_STATUSES = ['queued', 'translating', 'starting', 'producing', 'failed'] as const;
export type DubStatus = (typeof DUB_STATUSES)[number];

/**
 * The dub's run starts at the voice: no niche, research, script or storyboard step (the translated script and the copied
 * storyboard are already saved). Image and video reuse the source's scene clips (library assets), so they cost nothing
 * unless a scene is redrawn (Motion scenes with on-screen text, when that text is translated).
 */
export const DUB_RUN_NODES = ['start', 'voice', 'image', 'video', 'edit', 'qc', 'approval'] as const;

/** A translated line may run this much longer (in characters) than the original before it is shortened, then flagged. */
export const DUB_FIT_RATIO = 1.25;
/** Credits per dub (display unit, as the prototype): the voice, alignment and render; a cloned voice costs one more. */
export const DUB_CREDITS = { base: 2, sameVoice: 1 } as const;
export const dubCredits = (voiceMode: DubVoiceMode) => DUB_CREDITS.base + (voiceMode === 'same' ? DUB_CREDITS.sameVoice : 0);

export const CreateDubsBody = z
  .object({
    languages: z.array(z.string().trim().min(2).max(8)).min(1).max(12),
    voiceMode: z.enum(DUB_VOICE_MODES).default('native'),
    translateOnScreen: z.boolean().default(true),
    publishAs: z.enum(DUB_PUBLISH_AS).default('posts'),
  })
  .strict();
export type CreateDubsBody = z.input<typeof CreateDubsBody>;

/** One spoken line of the fit report. `flag`: long = still too long after shortening; drift = the back-translation lost meaning. */
export interface DubFitLine { n: number; source: string; translated: string; back: string; ratio: number; shortened: boolean; flag: 'long' | 'drift' | null }

export interface DubView {
  id: string; sourceVideoId: string; projectId: string; language: string; languageLabel: string; nativeName: string; captions: string;
  voiceMode: DubVoiceMode; voice: string | null; translateOnScreen: boolean; publishAs: DubPublishAs; status: DubStatus; error: string | null;
  /** null until the translation is checked. */
  fitReport: DubFitLine[] | null; flagged: number; costCredits: number;
  target: { videoId: string; title: string; status: string } | null;
  run: { id: string; status: string } | null;
  createdAt: string; updatedAt: string;
}

export interface DubSourceView {
  videoId: string; projectId: string; title: string; language: string; languageLabel: string;
  /** The version that is dubbed: the newest approved (or final) master render. */
  version: { id: string; version: number; durationMs: number; thumbUrl: string | null; basis: 'approved' | 'final' } | null;
  /** Why it cannot be dubbed (null = it can). */
  blocked: string | null;
  /** The workspace has an own-voice consent record, so "Same voice" may be chosen. */
  sameVoiceAllowed: boolean;
  /** This video is itself a dub: of which video, in which language. */
  dubOf: { sourceVideoId: string; sourceTitle: string; language: string } | null;
}
export interface DubsView { source: DubSourceView; items: DubView[] }
export interface DubListItem extends DubView { sourceTitle: string; clientName: string }
export interface CreateDubsResult { items: DubView[] }
