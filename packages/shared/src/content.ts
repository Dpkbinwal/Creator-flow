// Content steps (Phase 4, docs/03 FR-NIC/RES/SCR/SB/VO, docs/08 §3.4). Every model output is validated
// against these schemas before it is saved; invalid output gets one repair attempt, then BadOutputError.
import { z } from 'zod';

// ───────────────────────── model output schemas ─────────────────────────

export const NicheItem = z.object({
  title: z.string().trim().min(3).max(80),
  score: z.number().int().min(0).max(100),
  audience: z.string().trim().min(3).max(160),
  competition: z.enum(['low', 'medium', 'high']),
  monetisation: z.string().trim().min(3).max(160),
  formats: z.array(z.string().trim().min(2).max(40)).min(1).max(4),
  why: z.string().trim().min(3).max(240),
});
export const NicheSet = z.object({ niches: z.array(NicheItem).length(10) });
export type NicheItem = z.infer<typeof NicheItem>;

export const IDEA_FORMATS = ['how-to', 'listicle', 'myth-busting', 'story', 'explainer', 'talking head'] as const;
export const Idea = z.object({
  hook: z.string().trim().min(5).max(140),
  angle: z.string().trim().min(3).max(200),
  format: z.enum(IDEA_FORMATS),
  whyNow: z.string().trim().min(3).max(200),
  score: z.number().int().min(0).max(100),
  source: z.object({ kind: z.enum(['youtube', 'google_trends', 'none']), label: z.string().max(160), url: z.string().url().nullable() }),
});
export const IdeaSet = z.object({ ideas: z.array(Idea).length(10) });
export type Idea = z.infer<typeof Idea>;

export const ScriptScene = z.object({
  sceneNo: z.number().int().min(1).max(20),
  text: z.string().trim().min(1).max(600), // narration for this scene
  caption: z.string().trim().min(1).max(60), // short on-screen caption
});
export const ScriptBody = z.object({
  title: z.string().trim().min(3).max(120),
  hook: z.string().trim().min(3).max(200), // spoken in ≤ 3 s
  body: z.string().trim().min(10).max(4000),
  cta: z.string().trim().min(3).max(200),
  scenes: z.array(ScriptScene).min(3).max(20),
});
export type ScriptBody = z.infer<typeof ScriptBody>;

export const CAMERAS = ['wide', 'medium', 'close-up', 'overhead', 'pov', 'tracking'] as const;
export const MOVEMENTS = ['static', 'slow push-in', 'pull-out', 'pan left', 'pan right', 'tilt up', 'handheld'] as const;
export const TRANSITIONS = ['cut', 'crossfade', 'whip', 'zoom', 'fade to black'] as const;
export const VIDEO_MODE_OVERRIDES = ['cheap', 'motion', 'premium'] as const;
export const StoryScene = z.object({
  sceneNo: z.number().int().min(1).max(20),
  durationMs: z.number().int().min(1000).max(30_000),
  prompt: z.string().trim().min(10).max(800),
  camera: z.enum(CAMERAS),
  movement: z.enum(MOVEMENTS),
  transition: z.enum(TRANSITIONS),
  hasCharacter: z.boolean(),
  videoModeOverride: z.enum(VIDEO_MODE_OVERRIDES).nullable(),
});
export const StoryboardBody = z.object({
  style: z.string().trim().min(3).max(200),
  character: z.object({ description: z.string().trim().min(10).max(600) }).nullable(),
  scenes: z.array(StoryScene).min(3).max(20),
});
export type StoryScene = z.infer<typeof StoryScene>;

// ───────────────────────── voices ─────────────────────────

export interface VoiceDef { id: string; label: string; language: 'en' | 'hi'; accent: string; gender: 'female' | 'male' }
/** Kokoro-82M voices (Apache 2.0, runs locally). Cloud TTS voices map onto these ids in simulation. */
export const VOICES: VoiceDef[] = [
  { id: 'af_heart', label: 'Heart', language: 'en', accent: 'American', gender: 'female' },
  { id: 'af_bella', label: 'Bella', language: 'en', accent: 'American', gender: 'female' },
  { id: 'am_michael', label: 'Michael', language: 'en', accent: 'American', gender: 'male' },
  { id: 'am_fenrir', label: 'Fenrir', language: 'en', accent: 'American', gender: 'male' },
  { id: 'bf_emma', label: 'Emma', language: 'en', accent: 'British', gender: 'female' },
  { id: 'bm_george', label: 'George', language: 'en', accent: 'British', gender: 'male' },
  { id: 'hf_alpha', label: 'Alpha', language: 'hi', accent: 'Hindi', gender: 'female' },
  { id: 'hm_omega', label: 'Omega', language: 'hi', accent: 'Hindi', gender: 'male' },
];
export const defaultVoice = (language: string) => (language === 'hi' ? 'hf_alpha' : 'af_heart');
export const SCRIPT_LANGUAGES = [{ id: 'en', label: 'English' }, { id: 'hi', label: 'Hindi' }] as const;

/**
 * Speaking rate used to estimate length (words per second). A script's estDurationMs is always
 * estimateSpeechMs(all scene narration joined with spaces, language): the scenes are the full spoken text.
 */
export const WORDS_PER_SECOND: Record<string, number> = { en: 2.5, hi: 2.2 };
export const estimateSpeechMs = (text: string, language = 'en') =>
  Math.round((text.trim().split(/\s+/).filter(Boolean).length / (WORDS_PER_SECOND[language] ?? 2.5)) * 1000);

// ───────────────────────── API views ─────────────────────────

export interface NichesView { id: string; version: number; runId: string | null; items: NicheItem[]; selectedIndex: number | null; guidance: string | null; providerId: string | null; createdAt: string; versions: number }
export interface IdeaView extends Idea { id: string; rank: number; chosen: boolean; chosenBy: 'auto' | 'user' | null; /** docs/23: the video that used this idea (ideas are a project-level backlog). */ usedByVideoId?: string | null }
export interface IdeasView { setVersion: number; runId: string | null; niche: string | null; items: IdeaView[]; createdAt: string }
export interface ScriptView extends ScriptBody {
  id: string; version: number; language: string; source: 'generated' | 'edited' | 'restored'; basedOnVersion: number | null;
  estDurationMs: number; targetMs: number; withinTarget: boolean; hookMs: number; bannedFound: string[];
  providerId: string | null; promptVersion: string | null; createdAt: string; createdBy: string | null;
}
export interface ScriptVersionSummary { id: string; version: number; language: string; source: ScriptView['source']; estDurationMs: number; createdAt: string; createdBy: string | null }
export interface ScriptsView { current: ScriptView | null; versions: ScriptVersionSummary[] }
export interface SceneView extends StoryScene {
  id: string; narration: string; caption: string;
  /** FR-MED-03: a Media Library picture or clip used instead of generating this scene's visual. */
  asset: { id: string; url: string; kind: 'image' | 'video' } | null;
}
export interface StoryboardView {
  id: string; version: number; scriptId: string; scriptVersion: number; stale: boolean; style: string;
  character: { description: string } | null; totalMs: number; scriptMs: number; scenes: SceneView[]; createdAt: string; versions: number;
  /** FR-SB-03: the character reference image every character scene uses (made by the first Image step that needs it). */
  characterRef?: { id: string; url: string } | null;
}
export interface WordTiming { w: string; s: number; e: number } // seconds
export interface VoiceView {
  id: string; version: number; scriptId: string; scriptVersion: number; stale: boolean; voice: string; speed: number; language: string;
  providerId: string; alignerId: string; simulated: boolean; durationMs: number; audioUrl: string; words: WordTiming[]; createdAt: string;
}
export interface VoicePreview { audioUrl: string; durationMs: number; providerId: string; simulated: boolean }

// ───────────────────────── request bodies ─────────────────────────

export const SaveScriptBody = z
  .object({
    language: z.enum(['en', 'hi']),
    // Optimistic concurrency: 412 if a newer version exists. 0 = the first script in this language (e.g. a Hindi version).
    basedOnVersion: z.number().int().min(0),
    title: ScriptBody.shape.title,
    hook: ScriptBody.shape.hook,
    body: ScriptBody.shape.body,
    cta: ScriptBody.shape.cta,
    scenes: ScriptBody.shape.scenes,
  })
  .strict();
export const PatchSceneBody = z
  .object({
    prompt: StoryScene.shape.prompt.optional(),
    durationMs: StoryScene.shape.durationMs.optional(),
    camera: StoryScene.shape.camera.optional(),
    movement: StoryScene.shape.movement.optional(),
    transition: StoryScene.shape.transition.optional(),
    hasCharacter: z.boolean().optional(),
    videoModeOverride: StoryScene.shape.videoModeOverride.optional(),
    /** FR-MED-03: use a Media Library asset for this scene; null = generate again. */
    assetId: z.string().uuid().nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const RegenerateSceneBody = z.object({ guidance: z.string().trim().max(500).optional() }).strict();
export const VoicePreviewBody = z
  .object({ voice: z.string().refine((v) => VOICES.some((x) => x.id === v), 'Unknown voice'), speed: z.number().min(0.5).max(2).default(1), text: z.string().trim().min(1).max(240) })
  .strict();
export const ProjectVoiceBody = z
  .object({ voice: z.string().refine((v) => VOICES.some((x) => x.id === v), 'Unknown voice'), speed: z.number().min(0.5).max(2) })
  .strict();
