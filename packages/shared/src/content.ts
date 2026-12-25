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
  source: z.object({ kind: z.enum(['youtube', 'google_trends', 'source', 'none']), label: z.string().max(160), url: z.string().url().nullable() }), // source = the client's own intel sources (docs/29 §8.3)
});
export const IdeaSet = z.object({ ideas: z.array(Idea).length(10) });
export type Idea = z.infer<typeof Idea>;

export const ScriptScene = z.object({
  sceneNo: z.number().int().min(1).max(20),
  text: z.string().trim().min(1).max(600), // narration for this scene
  caption: z.string().trim().min(1).max(60), // short on-screen caption
  /** docs/37 phase B: who speaks this line (a story's `narrator` or a character id); captions break where it changes. */
  speaker: z.string().trim().min(1).max(40).optional(),
  /** docs/37 phase B: the voice that speaks this line, when not the video's own voice. Ignored if it can't speak the script's language. */
  voice: z.string().trim().min(1).max(40).optional(),
});
/** docs/29 §9.2: the kind of opening line. The script step reports it, so the learning loop compares like with like. */
export const HOOK_TYPES = ['question', 'bold_claim', 'statistic', 'pattern_interrupt', 'story', 'how_to'] as const;
export type HookType = (typeof HOOK_TYPES)[number];
export const HOOK_TYPE_LABELS: Record<HookType, string> = {
  question: 'Question hooks', bold_claim: 'Bold-claim hooks', statistic: 'Statistic hooks', pattern_interrupt: 'Pattern-interrupt hooks', story: 'Story hooks', how_to: 'How-to hooks',
};
/** A best guess for a hook written by hand (or by an older script step that did not report its type). */
export function classifyHook(text: string): HookType {
  const t = text.trim().toLowerCase();
  if (/[?？]\s*$/.test(t)) return 'question';
  if (/\d/.test(t) || /\bpercent\b/.test(t)) return 'statistic';
  if (/^(how|here'?s how|the way to|try this|do this)\b/.test(t)) return 'how_to';
  if (/^(stop|wait|don'?t|never|hold on|pause)\b/.test(t)) return 'pattern_interrupt';
  if (/^(when i|i was|last (year|week|month)|once|yesterday|my )/.test(t)) return 'story';
  return 'bold_claim';
}

export const ScriptBody = z.object({
  title: z.string().trim().min(3).max(120),
  hook: z.string().trim().min(3).max(200), // spoken in ≤ 3 s
  hookType: z.enum(HOOK_TYPES).optional(),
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

/**
 * FR-SCR-02: script languages. All use spaces between words (captions align word by word) and scripts the caption
 * fonts cover (Latin, Devanagari). `local`: the local voice engine (Kokoro) speaks it; other languages are voiced by
 * cloud TTS (Gemini), and the router skips Kokoro for them. Whisper (local or Groq) aligns every one of them.
 */
export const SCRIPT_LANGUAGES = [
  { id: 'en', label: 'English', whisper: 'english', wordsPerSecond: 2.5, local: true },
  { id: 'hi', label: 'Hindi', whisper: 'hindi', wordsPerSecond: 2.2, local: true },
  { id: 'mr', label: 'Marathi', whisper: 'marathi', wordsPerSecond: 2.1, local: false },
  { id: 'es', label: 'Spanish', whisper: 'spanish', wordsPerSecond: 2.6, local: false },
  { id: 'fr', label: 'French', whisper: 'french', wordsPerSecond: 2.6, local: false },
  { id: 'de', label: 'German', whisper: 'german', wordsPerSecond: 2.2, local: false },
  { id: 'pt', label: 'Portuguese', whisper: 'portuguese', wordsPerSecond: 2.5, local: false },
  { id: 'it', label: 'Italian', whisper: 'italian', wordsPerSecond: 2.5, local: false },
  { id: 'id', label: 'Indonesian', whisper: 'indonesian', wordsPerSecond: 2.3, local: false },
] as const;
export type ScriptLanguage = (typeof SCRIPT_LANGUAGES)[number]['id'];
export const SCRIPT_LANGUAGE_IDS = SCRIPT_LANGUAGES.map((l) => l.id) as [ScriptLanguage, ...ScriptLanguage[]];
export const isScriptLanguage = (x: string): x is ScriptLanguage => (SCRIPT_LANGUAGE_IDS as readonly string[]).includes(x);
export const languageDef = (id: string) => SCRIPT_LANGUAGES.find((l) => l.id === id) ?? SCRIPT_LANGUAGES[0];
/** Languages the local voice engine (Kokoro) can speak. */
export const LOCAL_VOICE_LANGUAGES: readonly string[] = SCRIPT_LANGUAGES.filter((l) => l.local).map((l) => l.id);

/** `multi` = a cloud voice that speaks every script language (Gemini TTS); the local engine never uses it. */
export interface VoiceDef { id: string; label: string; language: ScriptLanguage | 'multi'; accent: string; gender: 'female' | 'male' }
/**
 * Kokoro-82M voices (Apache 2.0, runs locally) for English and Hindi, plus two cloud voices for every language.
 * In simulation, cloud voices are spoken by the local engine with a Kokoro voice of the same gender.
 */
export const VOICES: VoiceDef[] = [
  { id: 'cloud_f', label: 'Cloud voice (female)', language: 'multi', accent: 'Any language · Gemini TTS', gender: 'female' },
  { id: 'cloud_m', label: 'Cloud voice (male)', language: 'multi', accent: 'Any language · Gemini TTS', gender: 'male' },
  { id: 'af_heart', label: 'Heart', language: 'en', accent: 'American', gender: 'female' },
  { id: 'af_bella', label: 'Bella', language: 'en', accent: 'American', gender: 'female' },
  { id: 'am_michael', label: 'Michael', language: 'en', accent: 'American', gender: 'male' },
  { id: 'am_fenrir', label: 'Fenrir', language: 'en', accent: 'American', gender: 'male' },
  { id: 'bf_emma', label: 'Emma', language: 'en', accent: 'British', gender: 'female' },
  { id: 'bm_george', label: 'George', language: 'en', accent: 'British', gender: 'male' },
  { id: 'hf_alpha', label: 'Alpha', language: 'hi', accent: 'Hindi', gender: 'female' },
  { id: 'hm_omega', label: 'Omega', language: 'hi', accent: 'Hindi', gender: 'male' },
];
export const defaultVoice = (language: string) => (language === 'hi' ? 'hf_alpha' : language === 'en' ? 'af_heart' : 'cloud_f');
/** Voices that can speak `language`: its own local voices plus the cloud voices. */
export const voicesFor = (language: string) => VOICES.filter((v) => v.language === language || v.language === 'multi');

/**
 * Speaking rate used to estimate length (words per second). A script's estDurationMs is always
 * estimateSpeechMs(all scene narration joined with spaces, language): the scenes are the full spoken text.
 */
export const WORDS_PER_SECOND: Record<string, number> = Object.fromEntries(SCRIPT_LANGUAGES.map((l) => [l.id, l.wordsPerSecond]));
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
  /** docs/29 §8.3: the fact check of this version (generated versions of clients with sources). */
  factCheck?: FactCheckView | null;
}
export interface ScriptVersionSummary { id: string; version: number; language: string; source: ScriptView['source']; estDurationMs: number; createdAt: string; createdBy: string | null }
export interface ScriptsView { current: ScriptView | null; versions: ScriptVersionSummary[] }
export interface SceneView extends StoryScene {
  id: string; narration: string; caption: string;
  /** FR-MED-03: a Media Library picture or clip used instead of generating this scene's visual. */
  asset: { id: string; url: string; kind: 'image' | 'video' } | null;
  /** docs/29 V6: the scene library entities in this scene (characters, settings, props). */
  entities: { id: string; kind: 'character' | 'setting' | 'prop'; name: string; referenceUrl: string | null; archived: boolean }[];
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
  /** FR-VO-03: one line per script scene, with its span in the track (they tile the track). */
  lines: { lineNo: number; text: string; startMs: number; endMs: number; /** docs/37 phase B: the voice that speaks this line. */ voice?: string }[];
}
export interface VoicePreview { audioUrl: string; durationMs: number; providerId: string; simulated: boolean }

// ───────────────────────── request bodies ─────────────────────────

export const SaveScriptBody = z
  .object({
    language: z.enum(SCRIPT_LANGUAGE_IDS),
    // Optimistic concurrency: 412 if a newer version exists. 0 = the first script in this language (e.g. a Hindi version).
    basedOnVersion: z.number().int().min(0),
    title: ScriptBody.shape.title,
    hook: ScriptBody.shape.hook,
    body: ScriptBody.shape.body,
    cta: ScriptBody.shape.cta,
    // docs/38 §3.3: a scene may name a Media Library picture or clip (e.g. a product photo); the Storyboard step uses
    // it for that scene instead of generating one. Assets of other workspaces or other kinds are ignored.
    // Scenes are renumbered in order on save, so sceneNo may be left out.
    scenes: z.array(ScriptScene.extend({ sceneNo: ScriptScene.shape.sceneNo.optional(), assetId: z.string().uuid().nullish() })).min(3).max(20),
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
    /** docs/29 V6: the scene library entities (characters, settings, props) in this scene; [] = none. */
    entityIds: z.array(z.string().uuid()).max(8).optional(),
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

// ───────────────────────── scene asset library (docs/29 §7 V6) ─────────────────────────

export const SCENE_ENTITY_KINDS = ['character', 'setting', 'prop'] as const;
export type SceneEntityKind = (typeof SCENE_ENTITY_KINDS)[number];
export const SCENE_ENTITY_LABEL: Record<SceneEntityKind, string> = { character: 'Character', setting: 'Setting', prop: 'Prop' };
const entityName = z.string().trim().min(1, 'Give it a name.').max(60);
export const CreateSceneEntityBody = z
  .object({
    kind: z.enum(SCENE_ENTITY_KINDS),
    name: entityName,
    /** Other words scenes may use for it ("the café", "Maya"); matched like the name. */
    aliases: z.array(entityName).max(8).default([]),
    description: z.string().trim().min(10, 'Describe it in a sentence or two (10+ characters).').max(600),
    /** An image from the Media Library that shows it (a character sheet, the real kitchen, the product). */
    referenceAssetId: z.string().uuid().nullable().optional(),
    licence: z.string().trim().max(200).nullable().optional(),
    /** The client's main character: added to every scene with a character. */
    isDefault: z.boolean().optional(),
  })
  .strict()
  .refine((v) => !v.isDefault || v.kind === 'character', { message: 'Only a character can be the main character.', path: ['isDefault'] });
export const UpdateSceneEntityBody = z
  .object({
    name: entityName.optional(),
    aliases: z.array(entityName).max(8).optional(),
    description: z.string().trim().min(10).max(600).optional(),
    referenceAssetId: z.string().uuid().nullable().optional(),
    licence: z.string().trim().max(200).nullable().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export interface SceneEntityView {
  id: string;
  clientId: string;
  kind: SceneEntityKind;
  name: string;
  aliases: string[];
  description: string;
  referenceAssetId: string | null;
  referenceUrl: string | null;
  seed: number;
  licence: string | null;
  isDefault: boolean;
  /** Storyboard scenes that use it (all versions of every video of the client). */
  sceneCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * docs/29 V6: which library entities a scene shows, from its words. An entity matches when its name or an alias
 * appears as whole words in the scene's narration, caption or visual prompt (case-insensitive); the client's main
 * character joins every scene that has a character. The storyboard editor can change the result per scene.
 */
export function matchSceneEntities(
  scene: { narration?: string; caption?: string; prompt: string; hasCharacter: boolean },
  entities: { id: string; kind: string; name: string; aliases: string[]; isDefault: boolean }[],
): string[] {
  const text = ` ${[scene.narration ?? '', scene.caption ?? '', scene.prompt].join(' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const said = (w: string) => {
    const t = w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return t.length > 0 && text.includes(` ${t} `);
  };
  const out: string[] = [];
  for (const e of entities) {
    const hit = said(e.name) || e.aliases.some(said) || (e.isDefault && e.kind === 'character' && scene.hasCharacter);
    if (hit && !out.includes(e.id)) out.push(e.id);
  }
  return out.slice(0, 8);
}

// ───────────────────────── fact check (docs/29 §8.3) ─────────────────────────

export const CLAIM_VERDICTS = ['supported', 'contradicted', 'unsupported'] as const;
export type ClaimVerdict = (typeof CLAIM_VERDICTS)[number];
/** What the fact-check model returns; every quote is re-checked against the stored passage before it is kept. */
export const FactCheckBody = z.object({
  claims: z.array(z.object({
    sentence: z.number().int().min(1).max(200),
    text: z.string().trim().min(3).max(300),
    verdict: z.enum(CLAIM_VERDICTS),
    evidence: z.array(z.object({ ref: z.number().int().min(1).max(50), quote: z.string().trim().min(3).max(400), stance: z.enum(['supports', 'contradicts']) })).max(3),
  })).max(20),
});
export type FactCheckBody = z.infer<typeof FactCheckBody>;
export interface ClaimView {
  id: string; seq: number; text: string; verdict: ClaimVerdict;
  evidence: { url: string; title: string; quote: string; stance: 'supports' | 'contradicts' }[];
  overriddenAt: string | null; overrideReason: string | null;
}
/** scriptVersion: the version that was checked (an edited version shows the check of the version it came from). */
export interface FactCheckView { scriptVersion: number; claims: ClaimView[]; supported: number; contradicted: number; unsupported: number; droppedQuotes: number }
export const FactReviewBody = z.object({ reason: z.string().trim().min(5).max(500) }).strict();
