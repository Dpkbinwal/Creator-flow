// docs/27 phase B: reading a project's style references into a Style Pack. One vision call sees every reference's
// contact sheets plus its measurements and answers one merged StyleRead (JSON). Without a vision model the pack is
// built from the measurements alone (source 'measurements').
import { MOTION_PRESET_IDS, type MotionPresetId, type StyleMeasurements, type StylePack, type StyleRead, type TileRef } from '@cf/shared';

export const STYLE_PROMPT_VERSION = 'style-read@1';

export interface RefInput {
  index: number; // 1-based, as the model sees it
  kind: 'video' | 'image';
  name: string | null;
  measurements: StyleMeasurements;
  sheets: number; // contact sheets sent for it
}

export const styleSystem = [
  'You are a short-form video art director. You study 1–3 reference videos or images a team likes and describe their STYLE so new, original videos can be made in the same look.',
  'Each reference arrives as contact sheets: up to 9 key screens per sheet in a 3×3 grid, tiles numbered 1–9 left to right, top to bottom, each stamped with its time. An image reference is one sheet whose tile 1 is the whole image.',
  '',
  'Rules:',
  '- Describe style only: medium, rendering, lighting, colour grade, camera, environments, texture, character design language, how text and graphics look and move, pacing.',
  '- Use neutral descriptive words. Never name artists, studios, brands, shows, games, films, real people or existing characters, and never ask to recreate them.',
  '- characterBrief: when the references feature characters, invent ONE ORIGINAL character in the same design language (proportions, shapes, materials, palette, expression); otherwise null.',
  '- stylePrompt: a reusable image-generation prompt (comma-separated traits, under 600 characters) that would give new scenes this look; negativePrompt: what to avoid to keep it.',
  '- Map screen design onto our catalogue: captionStyle (karaoke | word_pop | highlight | bounce | typewriter | clean), overlays, transitions, motionEasing.',
  `- presets: weights (0–1, summing to about 1) for our animated graphic scenes ${MOTION_PRESET_IDS.join(', ')}, by how often that kind of screen appears.`,
  '- mix.visualShare: share of shots that are pictures (illustrated, rendered or filmed scenes) rather than text or graphics alone.',
  '- keyScreens: up to 6 tiles that best show the style, each {ref, sheet, tile, role: character | scene | graphic}.',
  '- gaps: what the references do that AI images, image-to-video and motion graphics cannot reproduce faithfully (real presenters, live action, exact faces). conflicts: where the references disagree.',
  '',
  'Answer with JSON only, exactly this shape:',
  '{"summary": str, "medium": str, "visual": {"rendering": str, "lighting": str, "colourGrade": str, "camera": str, "environments": str, "texture": str},',
  ' "characters": {"present": bool, "designLanguage": str, "count": "none|one|few|many"},',
  ' "graphics": {"textPlacement": str, "typography": {"weight": "regular|bold|black", "case": "upper|sentence|mixed", "fontClass": "condensed|geometric|serif|rounded|handwritten"}, "captionStyle": str, "overlays": [str], "transitions": [str], "motionEasing": "smooth|snappy|bouncy"},',
  ' "mix": {"visualShare": 0-1, "liveAction": bool, "faceCam": bool}, "hook": {"kind": "text_slam|question|stat|visual|none"}, "presets": {"<preset>": 0-1},',
  ' "music": {"mood": "calm|upbeat|cinematic|lofi|none", "energy": 0-1}, "stylePrompt": str, "negativePrompt": str, "characterBrief": str|null,',
  ' "keyScreens": [{"ref": n, "sheet": n, "tile": n, "role": str}], "gaps": [str], "conflicts": [str]}',
].join('\n');

const fmt = (m: StyleMeasurements) => [
  `${m.aspect}${m.durationS !== null ? `, ${m.durationS} s` : ''}`,
  m.cuts !== null ? `${m.cuts} cuts (median shot ${m.shotSecondsMedian} s, first cut at ${m.firstCutS ?? '—'} s), energy ${m.energy}` : 'still image',
  `${m.base} base, contrast ${Math.round(m.contrast * 100)}%`,
  `palette ${m.palette.join(' ')}`,
  m.hasAudio === null ? '' : m.hasAudio ? `audio ${m.loudnessLufs ?? '?'} LUFS` : 'silent',
].filter(Boolean).join('; ');

export function styleUser(refs: RefInput[]): string {
  let n = 0;
  const order = refs.flatMap((r) => Array.from({ length: r.sheets }, (_, k) => `Image ${++n}: reference ${r.index}, sheet ${k + 1}`));
  return [
    `References (${refs.length}):`,
    ...refs.map((r) => `- Reference ${r.index} (${r.kind}${r.name ? `, "${r.name.replace(/["\n]/g, ' ').slice(0, 80)}"` : ''}): ${fmt(r.measurements)}`),
    '',
    'Images, in order:',
    ...order,
    '',
    'Describe the shared style as JSON.',
  ].join('\n');
}

export const styleRepairUser = (original: string, problems: string[]) =>
  `${original}\n\nYour previous answer did not match the required shape:\n- ${problems.slice(0, 12).join('\n- ')}\nReturn the corrected JSON only.`;

// ───────────────────────── without a vision model ─────────────────────────

const majority = <T>(xs: T[]): T | null => {
  if (!xs.length) return null;
  return [...xs].sort((a, b) => xs.filter((x) => x === b).length - xs.filter((x) => x === a).length)[0]!;
};

/** A plausible read from the measurements alone: pace, energy and colour decide; nothing is claimed about content. */
export function readFromMeasurements(refs: RefInput[]): StyleRead {
  const ms = refs.map((r) => r.measurements);
  const energy = majority(ms.map((m) => m.energy).filter((e): e is NonNullable<typeof e> => !!e)) ?? 'medium';
  const dark = ms.filter((m) => m.base === 'dark').length * 2 >= ms.length;
  const weights: Record<'calm' | 'medium' | 'punchy', Partial<Record<MotionPresetId, number>>> = {
    punchy: { hook: 0.25, kinetic: 0.3, stat: 0.15, list_item: 0.15, compare: 0.15 },
    medium: { kinetic: 0.25, list_item: 0.2, stat: 0.15, compare: 0.15, chat: 0.1, quote: 0.15 },
    calm: { quote: 0.25, sketch: 0.25, kinetic: 0.2, list_item: 0.15, chat: 0.15 },
  };
  const swatches = [...new Set(ms.flatMap((m) => m.palette.slice(0, 3)))].slice(0, 5);
  const pace = energy === 'punchy' ? 'fast cuts' : energy === 'calm' ? 'slow, steady shots' : 'moderate pacing';
  return {
    summary: `${dark ? 'Dark' : 'Light'}, ${energy} references with ${pace}. Built from measurements only: set up a vision-capable AI provider to read the art style and characters.`,
    medium: 'Not read (no vision model): motion graphics on the brand palette',
    visual: { rendering: '', lighting: '', colourGrade: `${dark ? 'dark' : 'light'} base, palette ${swatches.join(' ')}`, camera: '', environments: '', texture: '' },
    characters: { present: false, designLanguage: '', count: 'none' },
    graphics: {
      textPlacement: 'centre',
      typography: { weight: energy === 'calm' ? 'bold' : 'black', case: energy === 'punchy' ? 'upper' : 'sentence', fontClass: 'geometric' },
      captionStyle: energy === 'punchy' ? 'word_pop' : energy === 'calm' ? 'clean' : 'highlight',
      overlays: [],
      transitions: energy === 'punchy' ? ['cut', 'zoom_punch'] : ['cut', 'fade'],
      motionEasing: energy === 'punchy' ? 'snappy' : energy === 'calm' ? 'smooth' : 'bouncy',
    },
    mix: { visualShare: 0.3, liveAction: false, faceCam: false },
    hook: { kind: energy === 'punchy' ? 'text_slam' : 'none' },
    presets: weights[energy],
    music: { mood: energy === 'punchy' ? 'upbeat' : energy === 'calm' ? 'calm' : 'lofi', energy: energy === 'punchy' ? 0.8 : energy === 'calm' ? 0.3 : 0.55 },
    stylePrompt: `${dark ? 'dark moody' : 'bright clean'} colour palette (${swatches.join(', ')}), ${pace}, bold simple shapes, high contrast subject, vertical 9:16 framing`,
    negativePrompt: 'blurry, cluttered, watermark, text artifacts, low contrast',
    characterBrief: null,
    keyScreens: refs.slice(0, 3).map((r) => ({ ref: r.index, sheet: 1, tile: 1, role: 'scene' as const })),
    gaps: ['The art style and characters were not read: no vision-capable AI provider is available.'],
    conflicts: [],
  };
}

/** Normalises preset weights to sum to 1 (drops unknown and zero ones). */
export function normalisePresets(p: Partial<Record<string, number>>): Partial<Record<MotionPresetId, number>> {
  const entries = MOTION_PRESET_IDS.map((id) => [id, Math.max(0, p[id] ?? 0)] as const).filter(([, w]) => w > 0);
  const sum = entries.reduce((a, [, w]) => a + w, 0);
  return sum > 0 ? Object.fromEntries(entries.map(([id, w]) => [id, Math.round((w / sum) * 1000) / 1000])) : { kinetic: 1 };
}

/** The read plus the measured pace → the pack generation follows. */
export function toPack(read: StyleRead, refs: RefInput[], source: StylePack['source']): StylePack {
  const vids = refs.map((r) => r.measurements).filter((m) => m.shotSecondsMedian !== null && m.cuts);
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : null; };
  return {
    ...read,
    presets: normalisePresets(read.presets),
    pace: {
      shotSecondsMedian: med(vids.map((m) => m.shotSecondsMedian!)),
      energy: majority(refs.map((r) => r.measurements.energy).filter((e): e is NonNullable<typeof e> => !!e)),
      firstCutS: med(vids.map((m) => m.firstCutS).filter((x): x is number => x !== null)),
    },
    source,
  };
}

/** A tile on a reference's sheets → the time (s) of that key screen (null for an image: the whole image). */
export function tileTime(t: TileRef, kind: 'video' | 'image', m: StyleMeasurements): number | null | undefined {
  if (kind === 'image') return null;
  const k = (t.sheet - 1) * 9 + (t.tile - 1);
  return m.keyframes?.[k]; // undefined = no such tile
}
