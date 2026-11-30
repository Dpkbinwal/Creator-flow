// docs/27 phase D: how an approved Style Pack steers generation. Pure helpers used by the content (storyboard) and
// production (image, clip, Motion, captions, music) steps. Precedence everywhere: video override → the project's
// active Style Pack → brand kit → defaults. Brand colours stay the default palette (decision 2).
import type { CaptionStyle, MotionPresetId, MusicTrack, StylePack } from '@cf/shared';

/** What a generation step needs from the project's active pack. */
export interface ActiveLook {
  id: string;
  version: number;
  pack: StylePack;
  /** The original character sheet (reference image for character scenes), drawn in phase C. */
  characterSheetAssetId: string | null;
  /** The brief the sheet was drawn from (the sheet is used only while the storyboard character matches it). */
  characterSheetBrief: string | null;
}

/** Short record of the look a step used (stored in step outputs). */
export const lookRef = (l: ActiveLook | null) => (l ? { id: l.id, version: l.version } : null);

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const clamp = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/[\s,;]+\S*$/, '')}…`);

/** Lines for the storyboard writer: write every scene prompt in the pack's visual language. */
export function storyboardLookLines(p: StylePack): string[] {
  const v = p.visual;
  return [
    'Project look (approved; every scene prompt must follow it, in neutral words, never naming artists, studios or existing characters):',
    `- Medium: ${clean(p.medium)}. ${clean(p.summary)}`,
    ...[['Rendering', v.rendering], ['Lighting', v.lighting], ['Colour', v.colourGrade], ['Camera', v.camera], ['Settings', v.environments], ['Texture', v.texture]]
      .filter(([, x]) => clean(x)).map(([k, x]) => `- ${k}: ${clean(x)}`),
    p.characterBrief ? `- Character: use this original character in scenes that need one, and set "character" to it: ${clean(p.characterBrief)}` : '- Characters: none unless the script needs a person.',
    p.pace.energy ? `- Pace: ${p.pace.energy}${p.pace.shotSecondsMedian ? `, a cut about every ${p.pace.shotSecondsMedian} s` : ''}.` : '',
  ].filter(Boolean);
}

/** The storyboard's one-line style when a pack is active. */
export const storyboardStyle = (p: StylePack) => clamp(clean(`${p.medium}. ${p.visual.rendering || p.summary}`), 200);

/** The pack's look appended to an image prompt. */
export function styleSuffix(p: StylePack): string {
  const sentence = (s: string) => { const t = clean(s).replace(/[.\s]+$/, ''); return t ? `${t}.` : ''; };
  return [
    `Style: ${sentence(p.stylePrompt)}`,
    p.visual.lighting ? `Lighting: ${sentence(p.visual.lighting)}` : '',
    p.visual.colourGrade ? `Colour: ${sentence(p.visual.colourGrade)}` : '',
    'Original artwork: no text, no logos, no watermarks, no real or existing characters.',
    p.negativePrompt ? `Avoid: ${sentence(p.negativePrompt)}` : '',
  ].filter(Boolean).join(' ');
}

/** The camera move for an image-to-video clip, from the pack's pace and camera. */
export function clipMotion(p: StylePack): string {
  const move = p.pace.energy === 'punchy' ? 'quick, energetic push-in with a little camera shake'
    : p.pace.energy === 'calm' ? 'slow, gentle push-in' : 'steady push-in with subtle parallax';
  const cam = clean(p.visual.camera).replace(/\.$/, '');
  return `Camera: ${move}${cam ? `, ${cam}` : ''}. Keep the exact look of the first frame.`;
}

/** Caption look: the video's own choice, else the pack, else the brand kit (the caller passes that as `fallback`). */
export const captionStyleFor = (video: CaptionStyle | null, look: ActiveLook | null, fallback: CaptionStyle): CaptionStyle =>
  video ?? look?.pack.graphics.captionStyle ?? fallback;
/** Music bed: the video's own track, else the pack's mood, else the brand kit's (`fallback`). */
export const musicFor = (video: MusicTrack | null, look: ActiveLook | null, fallback: MusicTrack): MusicTrack =>
  video ?? (look?.pack.music.mood as MusicTrack | undefined) ?? fallback;

// ───────────────────────── picture / graphic mix ─────────────────────────

/** How well a scene suits an animated graphic (numbers, lists, contrasts, questions, quotes) rather than a picture. */
export function graphicScore(text: string): number {
  let s = 0;
  if (/\d/.test(text)) s += 2;
  if (/\b(step|tip|rule|reason|mistake|number)\s*\d|#\d/i.test(text)) s += 2;
  if (/\b(vs\.?|versus|instead of|myth|fact|before|after)\b/i.test(text)) s += 2;
  if (/\?/.test(text)) s += 1;
  if (/[“"][^”"]{8,}[”"]/.test(text)) s += 1;
  return s;
}

/**
 * The scenes to make as graphic (Motion) scenes so the video follows the references' mix: about (1 − visualShare) of
 * them, the most graphic-suited first; a text/stat/question hook makes scene 1 graphic. Only an AI-read pack sets a mix
 * (a measurements-only pack has no real read of it).
 */
export function graphicScenes(p: StylePack, scenes: { sceneNo: number; text: string; caption: string }[]): number[] {
  if (p.source !== 'ai' || !scenes.length) return [];
  const n = Math.max(0, Math.min(scenes.length, Math.round(scenes.length * (1 - p.mix.visualShare))));
  if (!n) return [];
  const hookGraphic = ['text_slam', 'stat', 'question'].includes(p.hook.kind);
  const ranked = scenes
    .map((s) => ({ no: s.sceneNo, score: graphicScore(`${s.caption} ${s.text}`) + (s.sceneNo === 1 && hookGraphic ? 5 : 0) }))
    .sort((a, b) => b.score - a.score || a.no - b.no);
  return ranked.slice(0, n).map((x) => x.no).sort((a, b) => a - b);
}

// ───────────────────────── Motion scenes ─────────────────────────

/** Style tokens for Motion presets (type, motion feel, energy) and the writer's preferred preset mix. */
export interface MotionLook {
  summary: string;
  weight: 'regular' | 'bold' | 'black';
  case: 'upper' | 'sentence' | 'mixed';
  fontClass: 'condensed' | 'geometric' | 'serif' | 'rounded' | 'handwritten';
  easing: 'smooth' | 'snappy' | 'bouncy';
  energy: 'calm' | 'medium' | 'punchy' | null;
  /** Relative weights (sum 1). */
  presets: Partial<Record<MotionPresetId, number>>;
}

export const motionLook = (p: StylePack): MotionLook => ({
  summary: clamp(clean(p.summary), 300),
  weight: p.graphics.typography.weight,
  case: p.graphics.typography.case,
  fontClass: p.graphics.typography.fontClass,
  easing: p.graphics.motionEasing,
  energy: p.pace.energy,
  presets: p.presets,
});
