// docs/27 phase E: how close a render is to the project's references. Measured parts (colour, pace, motion,
// brightness) come from the same ffmpeg measurements as the references; a vision judge, when one is available, compares
// the render's key screens with the references' (look, character, graphics) and says how to get closer. Advisory only.
import type { StyleJudgement, StyleMeasurements, StylePack, StyleScorePart } from '@cf/shared';

export const STYLE_JUDGE_VERSION = 'style-judge@1';

const clamp100 = (x: number) => Math.max(0, Math.min(100, Math.round(x)));
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : null; };

function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** Perceptually weighted RGB distance ("redmean"), 0 … ~765. */
function dist(a: [number, number, number], b: [number, number, number]) {
  const r = (a[0] + b[0]) / 2;
  const [dr, dg, db] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  return Math.sqrt((2 + r / 256) * dr * dr + 4 * dg * dg + (2 + (255 - r) / 256) * db * db);
}

/** Each of the render's main colours against the nearest reference colour: 100 = same colours, 0 = far apart. */
export function paletteScore(render: string[], refs: string[]): number | null {
  const a = render.slice(0, 3).map(rgb).filter((x): x is [number, number, number] => !!x);
  const b = refs.map(rgb).filter((x): x is [number, number, number] => !!x);
  if (!a.length || !b.length) return null;
  const avg = a.reduce((s, c) => s + Math.min(...b.map((d) => dist(c, d))), 0) / a.length;
  return clamp100(100 * (1 - avg / 300));
}

/** Two positive numbers as a closeness score (100 = equal, 50 = one is twice the other). */
export const ratioScore = (x: number | null | undefined, y: number | null | undefined): number | null =>
  x == null || y == null || x <= 0 || y <= 0 ? null : clamp100((100 * Math.min(x, y)) / Math.max(x, y));

/** The measured parts: the render against the references (medians across references). */
export function measuredParts(render: StyleMeasurements, refs: StyleMeasurements[]): StyleScorePart[] {
  const vids = refs.filter((m) => m.durationS !== null);
  const shot = median(vids.map((m) => m.shotSecondsMedian).filter((x): x is number => x !== null));
  const energy = median(vids.map((m) => m.motionEnergy).filter((x): x is number => x !== null));
  const bright = median(refs.map((m) => m.brightness));
  const pal = [...new Set(refs.flatMap((m) => m.palette.slice(0, 4)))];
  const colour = paletteScore(render.palette, pal);
  const pace = ratioScore(render.shotSecondsMedian, shot);
  const motion = ratioScore(render.motionEnergy, energy);
  const brightness = bright === null ? null : clamp100(100 - Math.abs(render.brightness - bright) * 200);
  const s = (x: number | null | undefined, unit = '') => (x == null ? '—' : `${Math.round(x * 100) / 100}${unit}`);
  return [
    { key: 'colour', label: 'Colour', score: colour, detail: `render ${render.palette.slice(0, 3).join(' ')} · references ${pal.slice(0, 4).join(' ')}` },
    { key: 'pace', label: 'Pace', score: pace, detail: `a cut every ${s(render.shotSecondsMedian, ' s')} · references ${s(shot, ' s')}` },
    { key: 'motion', label: 'Motion', score: motion, detail: `motion energy ${s(render.motionEnergy)} · references ${s(energy)}` },
    { key: 'brightness', label: 'Brightness', score: brightness, detail: `${render.base} (${Math.round(render.brightness * 100)}%) · references ${bright === null ? '—' : `${Math.round(bright * 100)}%`}` },
  ];
}

/** The judge's parts. */
export const judgedParts = (j: StyleJudgement): StyleScorePart[] => [
  { key: 'look', label: 'Look', score: clamp100(j.look), detail: 'Art style, rendering, lighting and colour grade, compared by AI' },
  { key: 'character', label: 'Character', score: j.character === null ? null : clamp100(j.character), detail: 'The character matches the project\'s character design' },
  { key: 'graphics', label: 'Graphics', score: clamp100(j.graphics), detail: 'Text, captions and graphic screens' },
];

const WEIGHTS: Record<StyleScorePart['key'], number> = { look: 0.45, character: 0.1, graphics: 0.15, colour: 0.12, pace: 0.08, motion: 0.06, brightness: 0.04 };

/** The overall score: a weighted mean of the parts that have a score (weights renormalised). */
export function overall(parts: StyleScorePart[]): number | null {
  const got = parts.filter((p) => p.score !== null);
  const w = got.reduce((n, p) => n + WEIGHTS[p.key], 0);
  return w > 0 ? clamp100(got.reduce((n, p) => n + p.score! * WEIGHTS[p.key], 0) / w) : null;
}

/** Plain-language notes from the measured parts (used alone when there is no judge). */
export function measuredNotes(parts: StyleScorePart[], render: StyleMeasurements, refs: StyleMeasurements[]): string[] {
  const notes: string[] = [];
  const get = (k: StyleScorePart['key']) => parts.find((p) => p.key === k)?.score ?? null;
  const shot = median(refs.map((m) => m.shotSecondsMedian).filter((x): x is number => x !== null));
  if ((get('pace') ?? 100) < 60 && shot && render.shotSecondsMedian) notes.push(render.shotSecondsMedian > shot ? 'Cuts are slower than in the references: try shorter scenes.' : 'Cuts are faster than in the references.');
  if ((get('colour') ?? 100) < 60) notes.push('The colours differ from the references (the brand palette is the default; edit the style prompt to bring in the reference colours).');
  if ((get('motion') ?? 100) < 50) notes.push('The amount of movement differs from the references.');
  if ((get('brightness') ?? 100) < 60) notes.push(`The video is ${render.base === 'dark' ? 'darker' : 'lighter'} than the references.`);
  return notes.slice(0, 4);
}

// ───────────────────────── vision judge ─────────────────────────

export const judgeSystem = [
  'You compare a newly generated short video with 1–3 reference videos or images a team wants it to look like.',
  'You get contact sheets (3×3 grids of key screens, time-stamped): first the NEW video, then the references.',
  'Score 0–100 how closely the new video matches the references\' STYLE (not their content):',
  '- look: medium, rendering, lighting, colour grade, texture, camera framing;',
  '- character: whether the characters follow the same design language (null when neither has characters);',
  '- graphics: on-screen text, captions and graphic screens (type, layout, colour, density).',
  'notes: up to 4 short, specific differences, most important first. guidance: ONE instruction (under 300 characters) for the image writer to get closer, in neutral style words.',
  'Never name artists, studios, brands, shows, real people or existing characters, and never ask to copy content.',
  'Answer with JSON only: {"look": n, "character": n|null, "graphics": n, "notes": [str], "guidance": str}.',
].join('\n');

export function judgeUser(pack: StylePack, renderSheets: number, refs: { index: number; kind: 'video' | 'image'; sheets: number }[]): string {
  let n = 0;
  const order = [
    ...Array.from({ length: renderSheets }, (_, k) => `Image ${++n}: NEW video, sheet ${k + 1}`),
    ...refs.flatMap((r) => Array.from({ length: r.sheets }, (_, k) => `Image ${++n}: reference ${r.index} (${r.kind}), sheet ${k + 1}`)),
  ];
  return [
    `The approved style: ${pack.summary}`,
    `Medium: ${pack.medium}. Style prompt: ${pack.stylePrompt}`,
    pack.characterBrief ? `The project's original character: ${pack.characterBrief}` : 'The project has no character.',
    '',
    'Images, in order:',
    ...order,
    '',
    'Compare and answer as JSON.',
  ].join('\n');
}

export const judgeRepairUser = (original: string, problems: string[]) =>
  `${original}\n\nYour previous answer did not match the required shape:\n- ${problems.slice(0, 8).join('\n- ')}\nReturn the corrected JSON only.`;

/** The simulated judge (no keys): derived from the measured score, so tests and demos run end to end. */
export function simulateJudgement(measured: number | null, pack: StylePack): StyleJudgement {
  const base = measured ?? 60;
  return {
    look: clamp100(base),
    character: pack.characterBrief ? clamp100(base - 5) : null,
    graphics: clamp100(base + 5),
    notes: ['Simulated comparison: connect a vision-capable AI provider for a real one.'],
    guidance: `Push the look further: ${pack.stylePrompt}`.slice(0, 300),
  };
}
