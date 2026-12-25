// Burned-in captions as ASS (docs/07 §9): short phrases timed to the voice's word timings, big bold text with an
// outline, karaoke fill as each word is spoken, kept clear of the platform UI (bottom ~20 % and the right-hand rail).
import type { CaptionStyle } from '@cf/shared';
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
  /** docs/26: the animated look. Default karaoke (the original style, output unchanged). */
  style?: CaptionStyle;
  /** docs/37 phase B: times (seconds) where another speaker starts. A caption never runs across one. */
  breaks?: number[];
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

/** Greedy phrasing: ≤ 2 lines of ≤ maxChars, breaking early at sentence punctuation, at pauses and where the speaker changes. */
function phrase(words: WordTiming[], maxChars: number, breaks: number[] = []): Phrase[] {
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
    const turn = next ? breaks.some((b) => b > w.s && b <= next.s + 0.05) : false;
    const softBreak = /[,;:–—]["')\]]*$/.test(w.w) && len(lines.flat()) >= maxChars * 0.6;
    if (endsSentence || pause || softBreak || turn) flush();
  }
  flush();
  return out;
}

/** How long a phrase stays up: until the next starts if the gap is short (no flicker), at most +0.6 s otherwise. */
function span(phrases: Phrase[], pi: number, durationMs: number | undefined): [number, number] {
  const p = phrases[pi];
  const start = p.words[0].s;
  const lastEnd = Math.max(start + 0.05, p.words[p.words.length - 1].e);
  const nextStart = phrases[pi + 1]?.words[0].s;
  const held = nextStart !== undefined ? (nextStart - lastEnd < 0.4 ? nextStart : Math.min(nextStart, lastEnd + 0.6)) : lastEnd + 0.4;
  const end = durationMs ? Math.max(start + 0.05, Math.min(held, durationMs / 1000)) : held;
  return [start, end];
}

/** CSS hex → ASS colour override value (&HBBGGRR&, no alpha). */
const assRgb = (css: string | undefined, fallback: string) => `${assColor(css, fallback).replace(/^&H../, '&H')}&`;

/** Splits phrases into single-line beats of at most `maxWords` words (word pop). */
function beats(phrases: Phrase[], maxWords: number): Phrase[] {
  const out: Phrase[] = [];
  for (const p of phrases) {
    for (const line of p.lines) {
      for (let i = 0; i < line.length; i += maxWords) {
        const b = line.slice(i, i + maxWords);
        out.push({ words: b, lines: [b] });
      }
    }
  }
  return out;
}

/**
 * docs/26: the animated styles. Every one is plain ASS override tags in one Dialogue per phrase (\t transforms timed
 * from the phrase start), so libass renders them frame-exact with no extra tooling. Scale pops only grow the vertical
 * axis where words share a line, so the line does not jump sideways while it plays.
 */
/**
 * docs/29 V9: caption placement per frame shape. Vertical (Reels/Shorts) keeps the bottom ~20 % clear for the platform's
 * own UI; a horizontal video only needs a small margin and has room for longer lines; square sits in between.
 * Vertical returns 1s, so 9:16 captions are byte-identical to before.
 */
export function captionShape(W: number, H: number) {
  if (W > H) return { margin: 0.45, size: 1.3, chars: 1.7 };
  if (W === H) return { margin: 0.7, size: 1.1, chars: 1.25 };
  return { margin: 1, size: 1, chars: 1 };
}

function styledCaptions(input: CaptionsInput, style: Exclude<CaptionStyle, 'karaoke'>): string {
  const { width: W, height: H } = input;
  const marginL = Math.round(W * 0.08);
  const marginR = Math.round(W * 0.12);
  const font = (input.font ?? 'Arial').replace(/[,\r\n]/g, ' ').trim() || 'Arial';
  const outlineCss = luminance(input.outline) === null ? '#000000' : input.outline!;
  const textCss = luminance(input.primary) === null ? '#FFFFFF' : input.primary!;
  // The "active word" colour: the brand highlight when it stands out on the outline, else a high-contrast yellow.
  const accentCss = input.highlight && contrast(input.highlight, outlineCss) >= 3 ? input.highlight : '#FFD400';
  // Highlight: the word on the marker reads in black or white, whichever contrasts more with the marker.
  const onMarkerCss = contrast('#000000', accentCss) >= contrast(textCss, accentCss) ? '#000000' : textCss;

  const cfg = {
    word_pop: { maxChars: 12, size: 0.07, alignV: 0.3, charW: 0.62 },
    highlight: { maxChars: 18, size: 0.05, alignV: 0.24, charW: 0.6 },
    bounce: { maxChars: 18, size: 0.052, alignV: 0.24, charW: 0.6 },
    typewriter: { maxChars: 20, size: 0.047, alignV: 0.22, charW: 0.58 },
    clean: { maxChars: 26, size: 0.038, alignV: 0.2, charW: 0.55 },
  }[style];
  const shape = captionShape(W, H);
  const maxChars = Math.max(8, Math.min(shape.chars > 1 ? 48 : 40, Math.round(input.maxCharsPerLine ?? cfg.maxChars * shape.chars)));
  const marginV = Math.round(H * cfg.alignV * shape.margin);
  const fontSize = Math.max(8, Math.round(Math.min(H * cfg.size * shape.size, (W - marginL - marginR) / (maxChars * cfg.charW))));
  const outlineW = style === 'clean' ? Math.round(fontSize * 0.35) : Math.max(1, Math.round(fontSize * (style === 'word_pop' ? 0.12 : 0.09) * 10) / 10);
  const shadow = style === 'clean' ? 0 : Math.max(0, Math.round(fontSize * 0.05));
  // Clean = BorderStyle 3: the outline colour becomes a translucent box behind the text.
  const borderStyle = style === 'clean' ? 3 : 1;
  const outlineAss = style === 'clean' ? assColor('#000000', '#000000', 0x60) : assColor(outlineCss, '#000000');

  const header = [
    '[Script Info]',
    '; Generated by CreatorFlow render engine',
    `; Caption style: ${style}`,
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${font},${fontSize},${assColor(textCss, '#FFFFFF')},${assColor(textCss, '#FFFFFF')},${outlineAss},&H80000000,-1,0,0,0,100,100,${style === 'word_pop' ? 1 : 0},0,${borderStyle},${outlineW},${shadow},2,${marginL},${marginR},${marginV},1`,
    // Highlight: an opaque box (BorderStyle 3) in the accent colour, drawn on a layer above only behind the spoken word.
    ...(style === 'highlight' ? [`Style: Marker,${font},${fontSize},${assColor(onMarkerCss, '#000000')},${assColor(onMarkerCss, '#000000')},${assColor(accentCss, '#FFD400')},&H00000000,-1,0,0,0,100,100,0,0,3,${Math.round(fontSize * 0.08)},0,2,${marginL},${marginR},${marginV},1`] : []),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const text = assRgb(textCss, '#FFFFFF');
  const accent = assRgb(accentCss, '#FFD400');

  const words = [...input.words].filter((w) => Number.isFinite(w.s) && Number.isFinite(w.e)).sort((a, b) => a.s - b.s);
  let phrases = phrase(words, maxChars, input.breaks);
  if (style === 'word_pop') phrases = beats(phrases, 3);

  const events: string[] = [];
  phrases.forEach((p, pi) => {
    const [start, end] = span(phrases, pi, input.durationMs);
    const total = Math.round((end - start) * 1000);
    const rel = (s: number) => Math.max(0, Math.min(total, Math.round((s - start) * 1000)));
    const flat = p.words;
    const tagged = (w: WordTiming) => {
      const k = flat.indexOf(w);
      const t0 = rel(w.s);
      const t1 = flat[k + 1] ? rel(flat[k + 1].s) : total; // the word is "active" until the next one starts
      const label = style === 'word_pop' ? clean(w.w).toUpperCase() : clean(w.w);
      // Override tags carry over to the following words of a line, so each word first resets what it animates.
      switch (style) {
        case 'word_pop':
          return `{\\1c${text}\\fscx100\\fscy100\\t(${t0},${t0 + 1},\\1c${accent})\\t(${t0},${t0 + 80},\\fscx116\\fscy116)\\t(${t0 + 80},${t0 + 170},\\fscx100\\fscy100)${flat[k + 1] ? `\\t(${t1},${t1 + 1},\\1c${text})` : ''}}${label}`;
        case 'highlight':
          // Base layer: plain text. The marker layer (below) draws the same line with only the spoken word visible.
          return label;
        case 'bounce':
          return `{\\alpha&HFF&\\fscy40\\t(${t0},${t0 + 1},\\alpha&H00&)\\t(${t0},${t0 + 90},\\fscy125)\\t(${t0 + 90},${t0 + 170},\\fscy100)}${label}`;
        case 'typewriter':
          return `{\\alpha&HFF&\\t(${t0},${t0 + 1},\\alpha&H00&)}${label}`;
        case 'clean':
          return label;
      }
    };
    const body = p.lines.map((line) => line.map(tagged).join(' ')).join('\\N');
    // Word pop: each beat snaps in; clean: a soft fade. The rest reveal word by word, so they need no fade.
    const lead = style === 'word_pop' ? `{\\fad(40,0)}` : style === 'clean' ? `{\\fad(120,120)}` : '';
    events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Caption,,0,0,0,,${lead}${body}`);
    if (style === 'highlight') {
      // Same text and layout as the base line, all transparent except the word being spoken (box included: \alpha
      // covers the box colour too), so the marker jumps from word to word in step with the voice.
      const marker = (w: WordTiming) => {
        const k = flat.indexOf(w);
        const t0 = rel(w.s);
        const off = flat[k + 1] ? `\\t(${rel(flat[k + 1].s)},${rel(flat[k + 1].s) + 1},\\alpha&HFF&)` : '';
        return `{\\alpha&HFF&\\t(${t0},${t0 + 1},\\alpha&H00&)${off}}${clean(w.w)}`;
      };
      events.push(`Dialogue: 1,${assTime(start)},${assTime(end)},Marker,,0,0,0,,${p.lines.map((line) => line.map(marker).join(' ')).join('\\N')}`);
    }
  });
  return [...header, ...events, ''].join('\n');
}

export function captionsAss(input: CaptionsInput): string {
  if (input.style && input.style !== 'karaoke') return styledCaptions(input, input.style);
  const { width: W, height: H } = input;
  const shape = captionShape(W, H);
  const maxChars = Math.max(8, Math.min(shape.chars > 1 ? 48 : 40, Math.round(input.maxCharsPerLine ?? 18 * shape.chars)));
  const marginL = Math.round(W * 0.08);
  const marginR = Math.round(W * 0.12); // right-hand action rail (like/comment/share)
  const marginV = Math.round(H * 0.22 * shape.margin); // vertical: the bottom ~20 % holds the caption/description UI
  // Big, but a full line must fit between the margins (bold sans ≈ 0.58 em per character).
  const fontSize = Math.max(8, Math.round(Math.min(H * 0.047 * shape.size, (W - marginL - marginR) / (maxChars * 0.58))));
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
  const phrases = phrase(words, maxChars, input.breaks);
  const events: string[] = [];
  phrases.forEach((p, pi) => {
    const [start, end] = span(phrases, pi, input.durationMs);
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
