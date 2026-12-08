// docs/34: named video styles (cartoon, anime, claymation, sketch…) and quality tiers (Standard, Pro, Ultra).
//
// A user picks a style and a tier; `resolveStyleRoute` turns that into a render plan:
//   - lane: how scenes are made. `code` = Claude fills a vetted HTML/SVG/Three.js scene kit, rendered in Chromium
//     (Motion mode's engine). `hybrid` = an AI image model draws on-style stills, animated with Ken Burns / parallax.
//     `ai_video` = the still is animated by an image-to-video model on the hero scenes (keyframe-first).
//   - image / video: ordered provider ids, tried in order (the gateway's fallback and breakers still apply).
//   - heroSeconds: how many seconds of AI motion the tier buys per video (docs/34 §2). The rest stays code/hybrid.
//
// Recipes are data with a version: changing a prompt bumps the version, so an old video can be re-made as it was.
// Prompts use generic words only: no studio, brand or character names (`styleTermProblems`, enforced by a test).
import type { CaptionStyle, MusicTrack } from './media';

export const VIDEO_STYLE_IDS = [
  'cartoon_2d', 'anime', 'flat_vector', 'comic_book', 'storybook', 'sketch_whiteboard',
  'claymation', 'toy_bricks', '3d_animation', 'retro_low_poly', 'realistic_cinematic', 'motion_graphics',
] as const;
export type VideoStyleId = (typeof VIDEO_STYLE_IDS)[number];

export const QUALITY_TIERS = ['standard', 'pro', 'ultra'] as const;
export type QualityTier = (typeof QUALITY_TIERS)[number];
export const QUALITY_TIER_LABEL: Record<QualityTier, string> = { standard: 'Standard', pro: 'Pro', ultra: 'Ultra' };

export const RENDER_LANES = ['code', 'hybrid', 'ai_video'] as const;
export type RenderLane = (typeof RENDER_LANES)[number];

/** docs/34 §6c: lane A scene kits (Claude fills slots; never free-form HTML). `motion` = the existing Motion presets. */
export const SCENE_KITS = ['motion', 'svg_draw', 'puppet_2d', 'comic_panel', 'parallax_layers', 'lowpoly_3d'] as const;
export type SceneKit = (typeof SCENE_KITS)[number];

/** FFmpeg finishing passes applied after a clip is conformed to its scene (docs/34 §1). */
export const POST_FX = ['frame_step_12', 'paper_grain', 'halftone', 'film_grade', 'scanlines'] as const;
export type PostFx = (typeof POST_FX)[number];

export interface StyleRecipe {
  /** Appended to every scene's image prompt. */
  stylePrompt: string;
  negativePrompt: string;
  /** Camera language the storyboard director should use for this style. */
  camera: string;
  /** How things move (image-to-video prompt and kit timing). */
  motion: string;
  captionStyle: CaptionStyle;
  music: MusicTrack;
}

export interface StyleTierPlan {
  lane: RenderLane;
  /** Keyframe image providers, in order. Empty for the code lane (the kit draws everything). */
  image: string[];
  /** Image-to-video providers, in order. Empty unless lane = ai_video. */
  video: string[];
  /** Seconds of AI motion per 60 s of video (hero scenes). 0 unless lane = ai_video. */
  heroSeconds: number;
}

export interface VideoStyleDef {
  id: VideoStyleId;
  label: string;
  description: string;
  /** Bumped whenever the recipe or tier plan changes. */
  version: number;
  recipe: StyleRecipe;
  /** The code-lane kit used for non-hero scenes (and every scene on the code lane). */
  kit: SceneKit;
  postFx: PostFx[];
  tiers: Record<QualityTier, StyleTierPlan>;
  /** docs/34 R4: photoreal output always carries the AI-content label. */
  alwaysAiLabel?: boolean;
}

// ───────────────────────── provider orders (docs/34 §2; Phase 0 re-orders them from the benchmark) ─────────────────────────

/** Standard keyframes: free tier first, then cheap paid. */
const IMG_STANDARD = ['cloudflare-flux', 'fal-flux', 'comfyui-flux'];
/** Pro/Ultra keyframes: models that take the style/character reference, then the Standard ones. */
const IMG_PRO = ['fal-flux-kontext-pro', 'fal-flux-kontext-lora', ...IMG_STANDARD];
const IMG_LORA = ['fal-flux-kontext-lora', 'fal-flux-kontext-pro', ...IMG_STANDARD];
/** Video by band; every list ends with a cheaper model so a vendor outage degrades instead of failing. */
export const BAND_VIDEO = {
  budget: ['fal-veo-lite', 'fal-wan', 'replicate-wan'],
  mid: ['fal-kling-std', 'fal-hailuo', 'fal-veo-fast', 'fal-kling-pro', 'fal-wan', 'replicate-wan'],
  top: ['fal-veo', 'fal-seedance', 'fal-kling-pro', 'fal-kling-std', 'replicate-wan'],
} as const;
const MID = [...BAND_VIDEO.mid];
const TOP = [...BAND_VIDEO.top];

/** Default hero seconds per tier (per 60 s of video). */
export const HERO_SECONDS: Record<QualityTier, number> = { standard: 0, pro: 20, ultra: 40 };

const code = (): StyleTierPlan => ({ lane: 'code', image: [], video: [], heroSeconds: 0 });
const hybrid = (image = IMG_STANDARD): StyleTierPlan => ({ lane: 'hybrid', image, video: [], heroSeconds: 0 });
const ai = (tier: 'pro' | 'ultra', image = IMG_PRO, video = tier === 'pro' ? MID : TOP): StyleTierPlan =>
  ({ lane: 'ai_video', image, video, heroSeconds: HERO_SECONDS[tier] });
/** The usual ladder: hybrid stills on Standard, AI motion on Pro (mid band) and Ultra (top band). */
const ladder = (image = IMG_PRO) => ({ standard: hybrid(), pro: ai('pro', image), ultra: ai('ultra', image) });

const NEG_COMMON = 'text, watermark, logo, signature, blurry, deformed hands, extra fingers, distorted face';

export const VIDEO_STYLES: VideoStyleDef[] = [
  {
    id: 'cartoon_2d', label: 'Cartoon', description: 'Bold outlines, flat colours and expressive characters.', version: 1, kit: 'puppet_2d', postFx: [],
    recipe: { stylePrompt: '2D cartoon illustration, bold clean outlines, flat cel shading, bright saturated colours, expressive characters, simple backgrounds', negativePrompt: `photorealistic, 3D render, ${NEG_COMMON}`, camera: 'flat side and three-quarter views, gentle pans', motion: 'bouncy squash-and-stretch movement, snappy timing', captionStyle: 'bounce', music: 'upbeat' },
    tiers: ladder(),
  },
  {
    id: 'anime', label: 'Anime', description: 'Cel-shaded Japanese animation look with dramatic light.', version: 1, kit: 'parallax_layers', postFx: [],
    recipe: { stylePrompt: 'anime style illustration, cel shading, crisp line art, dramatic rim lighting, detailed painted background, vivid sky', negativePrompt: `photorealistic, 3D render, western cartoon, ${NEG_COMMON}`, camera: 'dynamic low angles, slow push-ins, speed-line cuts on action', motion: 'hair and cloth moving in the wind, subtle breathing, light particles', captionStyle: 'word_pop', music: 'cinematic' },
    tiers: ladder(),
  },
  {
    id: 'flat_vector', label: 'Flat vector', description: 'Clean geometric shapes in your brand colours.', version: 1, kit: 'svg_draw', postFx: [],
    recipe: { stylePrompt: 'flat vector illustration, geometric shapes, limited colour palette, no gradients, clean minimal composition', negativePrompt: `photorealistic, textures, 3D, ${NEG_COMMON}`, camera: 'static frames with elements sliding in', motion: 'smooth eased slides, scale pops, icon morphs', captionStyle: 'clean', music: 'upbeat' },
    tiers: { standard: code(), pro: hybrid(IMG_PRO), ultra: ai('ultra') },
  },
  {
    id: 'comic_book', label: 'Comic book', description: 'Inked panels, halftone dots and speech bubbles.', version: 1, kit: 'comic_panel', postFx: ['halftone'],
    recipe: { stylePrompt: 'comic book art, bold black ink lines, halftone dot shading, dramatic composition, vibrant primary colours', negativePrompt: `photorealistic, soft watercolour, ${NEG_COMMON}`, camera: 'panel-to-panel cuts, dramatic angles, zoom on reactions', motion: 'panel reveals, impact zooms, small character moves within a panel', captionStyle: 'highlight', music: 'upbeat' },
    tiers: { standard: hybrid(), pro: ai('pro'), ultra: ai('ultra') },
  },
  {
    id: 'storybook', label: 'Storybook', description: "Soft watercolour pages like a children's book.", version: 1, kit: 'parallax_layers', postFx: ['paper_grain'],
    recipe: { stylePrompt: "children's storybook illustration, soft watercolour and coloured pencil, warm gentle palette, paper texture, cosy whimsical scene", negativePrompt: `photorealistic, harsh contrast, 3D render, ${NEG_COMMON}`, camera: 'slow gentle pans across the page, page-turn transitions', motion: 'slow drifting, leaves and light floating, calm character moves', captionStyle: 'typewriter', music: 'calm' },
    tiers: ladder(),
  },
  {
    id: 'sketch_whiteboard', label: 'Sketch / whiteboard', description: 'Hand-drawn line art that draws itself, explainer style.', version: 1, kit: 'svg_draw', postFx: [],
    recipe: { stylePrompt: 'black marker line drawing on a white board, simple hand-drawn doodles, minimal colour accents', negativePrompt: `colour fill, photorealistic, shading, ${NEG_COMMON}`, camera: 'static board, a hand draws each element', motion: 'strokes drawing on in order, a hand cursor following the line', captionStyle: 'clean', music: 'lofi' },
    // The draw-on effect is code at every tier: AI video adds nothing a stroke animation does not do better.
    tiers: { standard: code(), pro: code(), ultra: code() },
  },
  {
    id: 'claymation', label: 'Claymation', description: 'Handmade plasticine figures in a stop-motion set.', version: 1, kit: 'parallax_layers', postFx: ['frame_step_12'],
    recipe: { stylePrompt: 'claymation stop-motion style, handmade plasticine figures with visible fingerprints, miniature handcrafted set, soft studio lighting, shallow depth of field', negativePrompt: `2D, flat illustration, photorealistic humans, ${NEG_COMMON}`, camera: 'fixed tabletop camera, small dolly moves', motion: 'stop-motion stepped movement, slightly jittery, handmade feel', captionStyle: 'bounce', music: 'upbeat' },
    tiers: ladder(IMG_LORA),
  },
  {
    id: 'toy_bricks', label: 'Toy bricks', description: 'Plastic building-brick figures and sets.', version: 1, kit: 'parallax_layers', postFx: [],
    recipe: { stylePrompt: 'scene built from plastic interlocking toy building bricks, minifigure-style characters, glossy plastic, studs visible, bright toy colours, macro photography', negativePrompt: `realistic humans, 2D, clay, ${NEG_COMMON}`, camera: 'macro lens, low tabletop angles', motion: 'stepped stop-motion moves, bricks snapping together', captionStyle: 'word_pop', music: 'upbeat' },
    tiers: ladder(IMG_LORA),
  },
  {
    id: '3d_animation', label: '3D animation', description: 'Stylised 3D animated-film look with soft lighting.', version: 1, kit: 'parallax_layers', postFx: [],
    recipe: { stylePrompt: 'stylised 3D animated film still, soft global illumination, expressive characters with large eyes, rich colours, subsurface skin', negativePrompt: `2D, flat, photorealistic humans, ${NEG_COMMON}`, camera: 'smooth cinematic dolly and crane moves', motion: 'fluid character animation, appealing arcs', captionStyle: 'karaoke', music: 'cinematic' },
    tiers: ladder(),
  },
  {
    id: 'retro_low_poly', label: 'Retro low-poly', description: 'Flat-shaded 3D shapes with a 90s console feel.', version: 1, kit: 'lowpoly_3d', postFx: ['scanlines'],
    recipe: { stylePrompt: 'retro low-poly 3D, flat shaded polygons, limited palette, 1990s video game aesthetic, simple geometry', negativePrompt: `photorealistic, high detail, smooth surfaces, ${NEG_COMMON}`, camera: 'slow orbit around the subject', motion: 'rigid rotations, floating objects, simple loops', captionStyle: 'typewriter', music: 'lofi' },
    tiers: { standard: code(), pro: code(), ultra: ai('ultra') },
  },
  {
    id: 'realistic_cinematic', label: 'Realistic', description: 'Real-looking, cinematic footage.', version: 1, kit: 'parallax_layers', postFx: ['film_grade'], alwaysAiLabel: true,
    recipe: { stylePrompt: 'cinematic photograph, 35mm film, natural light, shallow depth of field, realistic textures, colour graded', negativePrompt: `cartoon, illustration, 3D render, ${NEG_COMMON}`, camera: 'handheld and gimbal moves, rack focus, wide establishing shots', motion: 'natural real-world motion, subtle camera drift', captionStyle: 'karaoke', music: 'cinematic' },
    tiers: ladder(),
  },
  {
    id: 'motion_graphics', label: 'Motion graphics', description: 'Animated text, stats and icons (today’s Motion mode).', version: 1, kit: 'motion', postFx: [],
    recipe: { stylePrompt: '', negativePrompt: '', camera: 'static frames', motion: 'kinetic typography and eased transitions', captionStyle: 'karaoke', music: 'upbeat' },
    tiers: { standard: code(), pro: code(), ultra: code() },
  },
];

export const videoStyleDef = (id: string) => VIDEO_STYLES.find((s) => s.id === id);

// ───────────────────────── routing ─────────────────────────

export interface StyleRoute {
  style: VideoStyleId;
  /** The tier actually used: lowered to the best one the plan allows. */
  tier: QualityTier;
  requestedTier: QualityTier;
  downgraded: boolean;
  lane: RenderLane;
  kit: SceneKit;
  image: string[];
  video: string[];
  /** Hero seconds for this video's length. */
  heroSeconds: number;
  recipeVersion: number;
}

/**
 * docs/34 §3: style + tier (+ the plan's allowed tiers) → the render plan. `durationS` scales the tier's hero seconds
 * (they are per 60 s); `heroSeconds` overrides them (the user's slider), capped at the video's length.
 */
export function resolveStyleRoute(
  styleId: VideoStyleId,
  tier: QualityTier,
  opts: { allowedTiers?: readonly QualityTier[]; durationS?: number; heroSeconds?: number } = {},
): StyleRoute {
  const def = videoStyleDef(styleId);
  if (!def) throw new Error(`Unknown video style: ${styleId}`);
  const allowed = opts.allowedTiers?.length ? opts.allowedTiers : QUALITY_TIERS;
  let used: QualityTier = tier;
  while (!allowed.includes(used) && used !== 'standard') used = QUALITY_TIERS[QUALITY_TIERS.indexOf(used) - 1];
  const plan = def.tiers[used];
  const duration = Math.max(1, opts.durationS ?? 60);
  const hero = plan.lane !== 'ai_video' ? 0
    : Math.min(duration, Math.max(0, Math.round(opts.heroSeconds ?? (plan.heroSeconds * duration) / 60)));
  return {
    style: def.id, tier: used, requestedTier: tier, downgraded: used !== tier, lane: plan.lane, kit: def.kit,
    image: [...plan.image], video: [...plan.video], heroSeconds: hero, recipeVersion: def.version,
  };
}

// ───────────────────────── IP-safe prompts (docs/34 R3) ─────────────────────────

/**
 * Studio, brand, franchise and artist names a style prompt must never use: we describe a look in generic words. Also
 * checked on user-written style text before it reaches an image model.
 */
export const BANNED_STYLE_TERMS = [
  'pixar', 'disney', 'dreamworks', 'illumination entertainment', 'ghibli', 'miyazaki', 'aardman', 'wallace and gromit', 'laika',
  'lego', 'minifig', 'playmobil', 'duplo', 'marvel', 'dc comics', 'pokemon', 'pokémon', 'simpsons', 'family guy',
  'minecraft', 'roblox', 'fortnite', 'nintendo', 'mario', 'sanrio', 'hello kitty', 'naruto', 'one piece', 'dragon ball',
  'looney tunes', 'cartoon network', 'nickelodeon', 'spongebob', 'peppa pig', 'bluey', 'wes anderson', 'tim burton',
];

/** The banned terms found in `text` (whole words, any case). */
export function styleTermProblems(text: string): string[] {
  const t = text.toLowerCase();
  return BANNED_STYLE_TERMS.filter((term) => new RegExp(`(^|[^\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(t));
}

// ───────────────────────── scenes (docs/34 §5) ─────────────────────────

/**
 * Which scenes get AI motion: the hook (scene 1) first, then the last scene (the call to action), then the longest
 * remaining scenes, while the total stays within `heroSeconds` (a scene that would overflow is skipped, so a long
 * middle scene never eats the whole budget). Deterministic: the same storyboard always gets the same heroes.
 */
export function pickHeroScenes(scenes: { sceneNo: number; durationMs: number }[], heroSeconds: number): number[] {
  if (heroSeconds <= 0 || !scenes.length) return [];
  const budgetMs = heroSeconds * 1000;
  const sorted = [...scenes].sort((a, b) => a.sceneNo - b.sceneNo);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const rest = sorted.slice(1, -1).sort((a, b) => b.durationMs - a.durationMs || a.sceneNo - b.sceneNo);
  // The hook is always a hero, even when it alone is longer than the budget (the clip is the hook's length).
  const out: number[] = [first.sceneNo];
  let used = first.durationMs;
  for (const s of sorted.length > 1 ? [last, ...rest] : []) {
    if (used + s.durationMs > budgetMs) continue;
    out.push(s.sceneNo);
    used += s.durationMs;
  }
  return out.sort((a, b) => a - b);
}

/** The video mode a scene renders in for a style lane (a scene's own override still wins, see effectiveMode). */
export function laneSceneMode(lane: RenderLane, hero: boolean): 'cheap' | 'motion' | 'premium' {
  return lane === 'code' ? 'motion' : lane === 'ai_video' && hero ? 'premium' : 'cheap';
}

/** The run-level video mode for a style lane (what the pipeline uses outside the per-scene choice). */
export const laneVideoMode = (lane: RenderLane): 'cheap' | 'motion' => (lane === 'code' ? 'motion' : 'cheap');

/** Motion presets a code-lane scene may use, per kit (null = any of the standard presets). */
export const KIT_PRESETS: Record<SceneKit, string[] | null> = {
  motion: null,
  svg_draw: ['sketch'],
  comic_panel: ['comic_panel'],
  lowpoly_3d: ['lowpoly_3d'],
  puppet_2d: null,
  parallax_layers: null,
};

/** One line describing the style for the storyboard and the Motion writer. */
export const styleLine = (s: VideoStyleDef) => (s.recipe.stylePrompt ? `${s.label}: ${s.recipe.stylePrompt}` : s.label);

/** Lines for the storyboard writer: how to write scene prompts in this style. */
export function storyboardStyleLines(s: VideoStyleDef): string[] {
  if (!s.recipe.stylePrompt) return [`Video style: ${s.label}. Scenes are animated graphics (text, numbers, icons); keep prompts short.`];
  return [
    `Video style: ${s.label}. Every scene prompt must describe the picture in this look: ${s.recipe.stylePrompt}.`,
    `Camera language for this style: ${s.recipe.camera}. Motion: ${s.recipe.motion}.`,
    'Keep the same characters, palette and setting style in every scene. Describe the look in plain words only: no studio, brand, franchise or artist names.',
  ];
}
