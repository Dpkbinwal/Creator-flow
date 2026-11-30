// docs/27: project style references — the 2–3 videos or images a project's videos should look like.
import { z } from 'zod';

export const STYLE_REF_LIMITS = {
  /** References per project. */
  maxPerProject: 3,
  /** Longest reference video (seconds). */
  maxVideoSeconds: 90,
  /** Keyframes taken from one video (tiled 3×3 into contact sheets). */
  maxKeyframes: 27,
} as const;

/** Accepted reference files (a subset of the Media Library's upload types). */
export const STYLE_REF_MIME = ['video/mp4', 'video/quicktime', 'video/webm', 'image/png', 'image/jpeg', 'image/webp'] as const;

export const STYLE_REF_STATUSES = ['queued', 'analysing', 'ready', 'failed'] as const;
export type StyleRefStatus = (typeof STYLE_REF_STATUSES)[number];

export const AddStyleReferenceBody = z.object({
  /** A Media Library upload of this workspace (POST /media/uploads first). */
  assetId: z.string().uuid(),
  /** The uploader confirms the right to use the file as a style reference (docs/27 §9). */
  rightsConfirmed: z.literal(true, { errorMap: () => ({ message: 'Confirm that you may use this file as a style reference' }) }),
}).strict();
export type AddStyleReferenceBody = z.infer<typeof AddStyleReferenceBody>;

/** What phase A measures without any AI (docs/27 §4 ①). Video-only fields are null for images. */
export interface StyleMeasurements {
  /** Time (s) of each keyframe on the contact sheets, in order (9 per sheet). */
  keyframes?: number[];
  width: number;
  height: number;
  /** "9:16", "1:1", "16:9", "4:5" or the reduced ratio. */
  aspect: string;
  durationS: number | null;
  fps: number | null;
  /** Hard cuts found by scene detection. */
  cuts: number | null;
  cutsPerMinute: number | null;
  /** Median length of a shot between cuts (seconds). */
  shotSecondsMedian: number | null;
  /** When the first cut lands (seconds): how fast the hook moves. */
  firstCutS: number | null;
  /** Mean change between frames, 0 (still) … 1 (constant full-frame change). */
  motionEnergy: number | null;
  /** calm | medium | punchy, from cuts per minute and motion energy. */
  energy: 'calm' | 'medium' | 'punchy' | null;
  /** Dominant colours, most common first (hex). */
  palette: string[];
  /** Mean luma 0…1 and its spread 0…1. */
  brightness: number;
  contrast: number;
  base: 'dark' | 'light';
  hasAudio: boolean | null;
  /** Integrated loudness (LUFS), when there is audio. */
  loudnessLufs: number | null;
}

export interface StyleSheetView { url: string; fromS: number | null; toS: number | null }

export interface StyleReferenceView {
  id: string;
  assetId: string;
  kind: 'video' | 'image';
  name: string | null;
  status: StyleRefStatus;
  error: string | null;
  fileUrl: string;
  measurements: StyleMeasurements | null;
  sheets: StyleSheetView[];
  createdAt: string;
}

export interface StyleReferencesView {
  items: StyleReferenceView[];
  limits: typeof STYLE_REF_LIMITS;
}

// ───────────────────────── Style Pack (docs/27 phase B) ─────────────────────────

/** The Motion presets (backend production/internal/presets.ts keeps the same ids; a test checks they match). */
export const MOTION_PRESET_IDS = ['hook', 'kinetic', 'list_item', 'stat', 'compare', 'chat', 'quote', 'sketch'] as const;
export type MotionPresetId = (typeof MOTION_PRESET_IDS)[number];

export const STYLE_OVERLAYS = ['emoji', 'arrows', 'progress_bar', 'ui_cards', 'stickers', 'highlights', 'icons', 'lower_thirds', 'subscribe_prompt'] as const;
export const STYLE_TRANSITIONS = ['cut', 'whip', 'zoom_punch', 'flash', 'slide', 'fade', 'glitch', 'morph', 'match_cut'] as const;
export const STYLE_PACK_STATUSES = ['queued', 'building', 'draft', 'failed', 'active', 'archived'] as const;
export type StylePackStatus = (typeof STYLE_PACK_STATUSES)[number];

const s = (n: number) => z.string().trim().max(n);
const TileRef = z.object({ ref: z.number().int().min(1).max(3), sheet: z.number().int().min(1).max(3), tile: z.number().int().min(1).max(9) }).strict();
export type TileRef = z.infer<typeof TileRef>;

/**
 * What the vision model returns for a project's references, read together (docs/27 §4 ③–④). Style traits only, in
 * neutral words: never the names of artists, studios, brands, people or characters.
 */
export const StyleRead = z.object({
  summary: s(400).min(1),
  medium: s(120).min(1),
  visual: z.object({ rendering: s(200), lighting: s(160), colourGrade: s(160), camera: s(200), environments: s(200), texture: s(160) }).strict(),
  characters: z.object({ present: z.boolean(), designLanguage: s(300), count: z.enum(['none', 'one', 'few', 'many']) }).strict(),
  graphics: z.object({
    textPlacement: s(160),
    typography: z.object({ weight: z.enum(['regular', 'bold', 'black']), case: z.enum(['upper', 'sentence', 'mixed']), fontClass: z.enum(['condensed', 'geometric', 'serif', 'rounded', 'handwritten']) }).strict(),
    captionStyle: z.enum(['karaoke', 'word_pop', 'highlight', 'bounce', 'typewriter', 'clean']),
    overlays: z.array(z.enum(STYLE_OVERLAYS)).max(STYLE_OVERLAYS.length),
    transitions: z.array(z.enum(STYLE_TRANSITIONS)).max(STYLE_TRANSITIONS.length),
    motionEasing: z.enum(['smooth', 'snappy', 'bouncy']),
  }).strict(),
  /** Share of shots that are pictures (illustrated, rendered or filmed scenes) rather than graphics or text alone. */
  mix: z.object({ visualShare: z.number().min(0).max(1), liveAction: z.boolean(), faceCam: z.boolean() }).strict(),
  hook: z.object({ kind: z.enum(['text_slam', 'question', 'stat', 'visual', 'none']) }).strict(),
  presets: z.record(z.enum(MOTION_PRESET_IDS), z.number().min(0).max(100)) /* relative weights; normalised to sum 1 */,
  music: z.object({ mood: z.enum(['calm', 'upbeat', 'cinematic', 'lofi', 'none']), energy: z.number().min(0).max(1) }).strict(),
  stylePrompt: s(600).min(1),
  negativePrompt: s(400),
  /** An ORIGINAL character in the references' design language (null when they have no characters). */
  characterBrief: s(400).nullable(),
  /** The best key screens to use as style references (character, scenes, graphics). */
  keyScreens: z.array(TileRef.extend({ role: z.enum(['character', 'scene', 'graphic']) }).strict()).max(6),
  /** Things the references do that generation cannot (live action, a real presenter, 3D characters…). */
  gaps: z.array(s(160)).max(5),
  /** Where the references disagree (e.g. "reference 2 is much calmer"). */
  conflicts: z.array(s(160)).max(5),
}).strict();
export type StyleRead = z.infer<typeof StyleRead>;

/** The Style Pack generation follows: the read plus the measured pace and the chosen reference frames. */
export interface StylePack extends StyleRead {
  pace: { shotSecondsMedian: number | null; energy: 'calm' | 'medium' | 'punchy' | null; firstCutS: number | null };
  /** 'ai' = a vision model read the screens; 'measurements' = built from the numbers only (no vision model available). */
  source: 'ai' | 'measurements';
}

export interface StylePackView {
  id: string;
  version: number;
  status: StylePackStatus;
  error: string | null;
  pack: StylePack | null;
  styleRefs: { url: string; role: 'character' | 'scene' | 'graphic' }[];
  providerId: string | null;
  /** The references changed (added, removed or re-analysed) since this pack was built. */
  stale: boolean;
  editedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
  /** docs/27 phase C: the original character sheet (drawn from the character brief), if any. */
  characterSheet: string | null;
  /** docs/27 phase C: the latest test round. */
  tests: StyleTestsView;
}

// ───────────────────────── Test shots + approval (docs/27 phase C) ─────────────────────────

export const STYLE_TEST_STATUSES = ['none', 'queued', 'running', 'ready', 'failed'] as const;
export type StyleTestStatus = (typeof STYLE_TEST_STATUSES)[number];

export interface StyleTestShot {
  /** "Opening shot", "Character", "Detail", "Text space". */
  label: string;
  url: string;
  /** The full prompt sent to the image model (so the team sees what the pack produces). */
  prompt: string;
  providerId: string;
  simulated: boolean;
}

/** One test round: 3 stills for a sample sentence plus a short clip made from the first one. */
export interface StyleTestRound {
  round: number;
  sample: string;
  shots: StyleTestShot[];
  clip: { url: string; providerId: string; simulated: boolean } | null;
  /** Why something was skipped (e.g. no AI video provider), in plain words. */
  notes: string[];
  finishedAt: string;
}

export interface StyleTestsView {
  status: StyleTestStatus;
  error: string | null;
  /** The sample sentence of the round in progress or last finished. */
  sample: string | null;
  last: StyleTestRound | null;
  /** The pack was edited after the last round: its shots no longer show the current pack. */
  outdated: boolean;
}

export const STYLE_TEST_LIMITS = { sampleMin: 8, sampleMax: 200, shots: 3, clipSeconds: 4 } as const;

export const RunStyleTestsBody = z.object({
  /** What the sample scenes show; defaults to the project topic. */
  sample: z.string().trim().min(STYLE_TEST_LIMITS.sampleMin).max(STYLE_TEST_LIMITS.sampleMax).optional(),
  /** Draw the character sheet again even if the brief is unchanged. */
  newCharacter: z.boolean().optional(),
}).strict();
export type RunStyleTestsBody = z.infer<typeof RunStyleTestsBody>;

/** Fields the team can change on a draft pack. */
export const UpdateStylePackBody = z.object({
  summary: s(400).min(1).optional(),
  stylePrompt: s(600).min(1).optional(),
  negativePrompt: s(400).optional(),
  characterBrief: s(400).nullable().optional(),
  captionStyle: z.enum(['karaoke', 'word_pop', 'highlight', 'bounce', 'typewriter', 'clean']).optional(),
  musicMood: z.enum(['calm', 'upbeat', 'cinematic', 'lofi', 'none']).optional(),
  motionEasing: z.enum(['smooth', 'snappy', 'bouncy']).optional(),
  overlays: z.array(z.enum(STYLE_OVERLAYS)).max(STYLE_OVERLAYS.length).optional(),
  presets: z.record(z.enum(MOTION_PRESET_IDS), z.number().min(0).max(100)) /* relative weights; normalised to sum 1 */.optional(),
}).strict();
export type UpdateStylePackBody = z.infer<typeof UpdateStylePackBody>;

// ───────────────────────── Style match score (docs/27 phase E) ─────────────────────────

export const STYLE_SCORE_STATUSES = ['queued', 'running', 'ready', 'failed'] as const;
export type StyleScoreStatus = (typeof STYLE_SCORE_STATUSES)[number];

/** One part of the score, 0–100 (null = not measured, e.g. pace for a one-shot render). */
export interface StyleScorePart { key: 'look' | 'character' | 'graphics' | 'colour' | 'pace' | 'motion' | 'brightness'; label: string; score: number | null; detail: string }

/** What the vision judge returns when it compares a render's key screens with the references. */
export const StyleJudgement = z.object({
  look: z.number().min(0).max(100),
  character: z.number().min(0).max(100).nullable(),
  graphics: z.number().min(0).max(100),
  notes: z.array(z.string().trim().max(200)).max(4),
  /** How to get closer, phrased as an instruction for the image writer (neutral style words only). */
  guidance: z.string().trim().max(300),
}).strict();
export type StyleJudgement = z.infer<typeof StyleJudgement>;

export interface StyleScoreView {
  id: string;
  status: StyleScoreStatus;
  error: string | null;
  /** 0–100, advisory only: it never blocks publishing. */
  score: number | null;
  parts: StyleScorePart[];
  notes: string[];
  guidance: string | null;
  /** 'ai' = a vision model compared the screens; 'measured' = colour, pace and motion only. */
  source: 'ai' | 'measured' | null;
  providerId: string | null;
  stylePackVersion: number;
  mediaVersionId: string;
  createdAt: string;
}
