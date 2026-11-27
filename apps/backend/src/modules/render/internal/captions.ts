// Burned-in captions as ASS (docs/07 §9): short phrases timed to the voice's word timings, big bold text with an
// outline, karaoke fill as each word is spoken, kept clear of the platform UI (bottom ~20 % and the right-hand rail).
import type { WordTiming } from './types';

export interface CaptionsInput {
  words: WordTiming[];
  width: number;
  height: number;
  durationMs?: number; // the video length: no caption is shown past it
  primary?: string; // CSS colour of the text
  outline?: string; // CSS colour of the outline
  /** FR-WS-02: the brand colour each word fills with as it is spoken (karaoke). Ignored when it would not stand out
   *  against the outline (WCAG contrast < 3); then the spoken fill is the text colour, as before. */
  highlight?: string;
  font?: string;
  maxCharsPerLine?: number;
}

/** CSS hex colour (#rgb, #rrggbb, #rrggbbaa) → ASS &HAABBGGRR. Unknown formats fall back to `fallback`. */
export function assColor(css: string | undefined, fallback: string, alpha = 0): string {
  const parse = (c: string | undefined) => {
    const m = (c ?? '').trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (!m) return null;
    return m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  };
  const hex = parse(css) ?? parse(fallback) ?? 'FFFFFF';
  const [r, g, b] = [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)];
  const a = hex.length === 8 ? 255 - parseInt(hex.slice(6, 8), 16) : alpha;
  return `&H${a.toString(16).padStart(2, '0')}${b}${g}${r}`.toUpperCase();
}

/** WCAG relative luminance of a CSS hex colour, or null when it is not one. */
export function luminance(css: string | undefined): number | null {
  const m = (css ?? '').trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i);
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  const ch = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
/** WCAG contrast ratio of two CSS hex colours (1 when either is not one). */
export function contrast(a: string | undefined, b: string | undefined): number {
  const la = luminance(a), lb = luminance(b);
  if (la === null || lb === null) return 1;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const clean = (w: string) => w.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();

function assTime(s: number): string {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const sec = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

interface Phrase {
  words: WordTiming[];
  lines: WordTiming[][];
}

/** Greedy phrasing: ≤ 2 lines of ≤ maxChars, breaking early at sentence punctuation and at pauses. */
function phrase(words: WordTiming[], maxChars: number): Phrase[] {
  const out: Phrase[] = [];
  let lines: WordTiming[][] = [[]];
  const len = (l: WordTiming[]) => l.reduce((a, w, i) => a + clean(w.w).length + (i ? 1 : 0), 0);
  const flush = () => {
    const ls = lines.filter((l) => l.length);
    if (ls.length) out.push({ words: ls.flat(), lines: ls });
    lines = [[]];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!clean(w.w)) continue;
    let cur = lines[lines.length - 1];
    const fits = len(cur) + (cur.length ? 1 : 0) + clean(w.w).length <= maxChars;
    if (!fits && cur.length) {
      if (lines.length >= 2) flush();
      else lines.push([]);
      cur = lines[lines.length - 1];
    }
    cur.push(w);
    const next = words[i + 1];
    const endsSentence = /[.!?…]["')\]]*$/.test(w.w);
    const pause = next ? next.s - w.e > 0.6 : false;
    const softBreak = /[,;:–—]["')\]]*$/.test(w.w) && len(lines.flat()) >= maxChars * 0.6;
    if (endsSentence || pause || softBreak) flush();
  }
  flush();
  return out;
}

export function captionsAss(input: CaptionsInput): string {
  const { width: W, height: H } = input;
  const maxChars = Math.max(8, Math.min(40, Math.round(input.maxCharsPerLine ?? 18)));
  const marginL = Math.round(W * 0.08);
  const marginR = Math.round(W * 0.12); // right-hand action rail (like/comment/share)
  const marginV = Math.round(H * 0.22); // bottom ~20 % holds the caption/description UI
  // Big, but a full line must fit between the margins (bold sans ≈ 0.58 em per character).
  const fontSize = Math.max(8, Math.round(Math.min(H * 0.047, (W - marginL - marginR) / (maxChars * 0.58))));
  const outlineW = Math.max(1, Math.round(fontSize * 0.09) * 10) / 10;
  const shadow = Math.max(0, Math.round(fontSize * 0.04));
  const font = (input.font ?? 'Arial').replace(/[,\r\n]/g, ' ').trim() || 'Arial';
  const outlineCss = luminance(input.outline) === null ? '#000000' : input.outline!;
  const highlight = input.highlight && contrast(input.highlight, outlineCss) >= 3 ? input.highlight : null;
  // Karaoke: SecondaryColour before a word is spoken, PrimaryColour once it is. With a brand highlight, words light up
  // in the brand colour; without one, they go from translucent to solid text colour.
  const primary = assColor(highlight ?? input.primary, '#FFFFFF');
  const secondary = highlight ? assColor(input.primary, '#FFFFFF') : assColor(input.primary, '#FFFFFF', 0x70);
  const outline = assColor(outlineCss, '#000000');
  const back = '&H80000000';

  const header = [
    '[Script Info]',
    '; Generated by CreatorFlow render engine',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${font},${fontSize},${primary},${secondary},${outline},${back},-1,0,0,0,100,100,0,0,1,${outlineW},${shadow},2,${marginL},${marginR},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const words = [...input.words].filter((w) => Number.isFinite(w.s) && Number.isFinite(w.e)).sort((a, b) => a.s - b.s);
  const phrases = phrase(words, maxChars);
  const events: string[] = [];
  phrases.forEach((p, pi) => {
    const start = p.words[0].s;
    const lastEnd = Math.max(start + 0.05, p.words[p.words.length - 1].e);
    const nextStart = phrases[pi + 1]?.words[0].s;
    // Hold the phrase until the next one starts if the gap is short (no flicker), at most +0.6 s otherwise.
    const held = nextStart !== undefined ? (nextStart - lastEnd < 0.4 ? nextStart : Math.min(nextStart, lastEnd + 0.6)) : lastEnd + 0.4;
    const end = input.durationMs ? Math.max(start + 0.05, Math.min(held, input.durationMs / 1000)) : held;
    const flat = p.words;
    const parts = p.lines.map((line) =>
      line
        .map((w) => {
          const k = flat.indexOf(w);
          const nx = flat[k + 1];
          const dur = nx ? nx.s - w.s : w.e - w.s;
          return `{\\kf${Math.max(1, Math.round(dur * 100))}}${clean(w.w)}`;
        })
        .join(' '),
    );
    events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Caption,,0,0,0,,${parts.join('\\N')}`);
  });
  return [...header, ...events, ''].join('\n');
}
