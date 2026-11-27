// Simulated image-provider art (until a real image model is wired): a polished, varied illustration built from the
// prompt — brand-palette gradients, soft light, a subject glyph chosen from the prompt's keywords, decorative shapes
// and a small caption. Pure SVG/CSS (no network), deterministic for the same input, rendered in Chromium to PNG.
import type { Palette } from './types';
import { prng } from './util';

export interface StillInput {
  prompt: string;
  caption: string;
  palette: Palette;
  sceneNo: number;
  seed: string;
  width: number;
  height: number;
}

// Subject glyphs in a 100×100 box. Classes: s = fg stroke, a = accent fill, f = fg fill, m = soft mix fill.
const ICONS: Record<string, string> = {
  clock: `<circle class="m s" cx="50" cy="54" r="36" stroke-width="6"/><circle class="a" cx="26" cy="20" r="9"/><circle class="a" cx="74" cy="20" r="9"/><path class="s" d="M50 54 V32 M50 54 L66 62" stroke-width="6" stroke-linecap="round" fill="none"/><circle class="a" cx="50" cy="54" r="5"/>`,
  sun: `<circle class="a" cx="50" cy="50" r="22"/><g class="s" stroke-width="5" stroke-linecap="round">${[0, 45, 90, 135, 180, 225, 270, 315].map((d) => `<line x1="50" y1="14" x2="50" y2="4" transform="rotate(${d} 50 50)"/>`).join('')}</g>`,
  moon: `<path class="a" d="M60 14 A36 36 0 1 0 86 66 A29 29 0 1 1 60 14 Z"/><circle class="f" cx="78" cy="22" r="3"/><circle class="f" cx="88" cy="40" r="2"/><circle class="f" cx="70" cy="36" r="1.6"/>`,
  coin: `<ellipse class="m s" cx="40" cy="76" rx="26" ry="8" stroke-width="4"/><ellipse class="m s" cx="40" cy="66" rx="26" ry="8" stroke-width="4"/><circle class="a s" cx="60" cy="42" r="28" stroke-width="5"/><circle class="s" cx="60" cy="42" r="18" stroke-width="3" fill="none"/><rect class="f" x="57" y="30" width="6" height="24" rx="3"/>`,
  chart: `<rect class="m" x="14" y="58" width="14" height="28" rx="3"/><rect class="m" x="34" y="46" width="14" height="40" rx="3"/><rect class="a" x="54" y="34" width="14" height="52" rx="3"/><rect class="a" x="74" y="20" width="14" height="66" rx="3"/><path class="s" d="M12 48 L36 34 L56 40 L86 12" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path class="s" d="M74 12 H87 V25" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  heart: `<path class="a" d="M50 84 C22 64 10 48 16 32 C22 16 42 14 50 30 C58 14 78 16 84 32 C90 48 78 64 50 84 Z"/><path class="s" d="M24 50 H38 L44 40 L52 60 L58 50 H76" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  bulb: `<path class="a" d="M50 10 C30 10 20 26 22 40 C24 54 36 60 38 72 H62 C64 60 76 54 78 40 C80 26 70 10 50 10 Z"/><rect class="f" x="38" y="76" width="24" height="6" rx="3"/><rect class="f" x="41" y="85" width="18" height="6" rx="3"/><path class="s" d="M44 60 L50 40 L56 60" stroke-width="3" fill="none"/>`,
  brain: `<path class="a" d="M48 16 C36 10 22 18 22 30 C12 34 12 50 20 56 C16 68 26 80 38 78 C42 86 48 86 48 86 Z"/><path class="m" d="M52 16 C64 10 78 18 78 30 C88 34 88 50 80 56 C84 68 74 80 62 78 C58 86 52 86 52 86 Z"/><path class="s" d="M30 36 C36 36 38 42 36 48 M70 36 C64 36 62 42 64 48 M32 62 C38 60 42 64 42 70 M68 62 C62 60 58 64 58 70" stroke-width="3" fill="none" stroke-linecap="round"/>`,
  phone: `<rect class="m s" x="28" y="8" width="44" height="84" rx="9" stroke-width="5"/><rect class="a" x="34" y="20" width="32" height="56" rx="3"/><rect class="f" x="43" y="12" width="14" height="3" rx="1.5"/><circle class="f" cx="50" cy="84" r="3"/><rect class="f" x="38" y="28" width="18" height="6" rx="3"/><rect class="f" x="44" y="40" width="18" height="6" rx="3"/>`,
  book: `<path class="m s" d="M50 24 C40 16 24 16 12 20 V82 C24 78 40 78 50 86 Z" stroke-width="4" stroke-linejoin="round"/><path class="a s" d="M50 24 C60 16 76 16 88 20 V82 C76 78 60 78 50 86 Z" stroke-width="4" stroke-linejoin="round"/><path class="s" d="M20 34 H40 M20 46 H40 M60 34 H80 M60 46 H80" stroke-width="3" stroke-linecap="round"/>`,
  cup: `<path class="a s" d="M20 38 H70 V66 C70 78 60 86 46 86 H44 C30 86 20 78 20 66 Z" stroke-width="4"/><path class="s" d="M70 46 H78 C86 46 86 62 78 62 H70" stroke-width="5" fill="none"/><path class="s" d="M34 28 C30 22 38 18 34 10 M48 28 C44 22 52 18 48 10 M62 28 C58 22 66 18 62 10" stroke-width="3.5" fill="none" stroke-linecap="round"/>`,
  rocket: `<path class="m s" d="M50 6 C66 18 72 40 66 66 H34 C28 40 34 18 50 6 Z" stroke-width="4"/><circle class="a s" cx="50" cy="36" r="9" stroke-width="4"/><path class="a" d="M34 50 L20 70 L34 66 Z M66 50 L80 70 L66 66 Z"/><path class="a" d="M40 70 C42 82 50 94 50 94 C50 94 58 82 60 70 Z"/>`,
  leaf: `<path class="a" d="M16 84 C14 44 44 14 88 12 C88 56 60 86 16 84 Z"/><path class="s" d="M16 84 C36 62 54 44 76 26" stroke-width="4" fill="none" stroke-linecap="round"/><path class="s" d="M38 62 L36 44 M50 50 L64 52 M58 40 L56 28" stroke-width="3" fill="none" stroke-linecap="round"/>`,
  globe: `<circle class="a s" cx="50" cy="50" r="38" stroke-width="5"/><ellipse class="s" cx="50" cy="50" rx="16" ry="38" stroke-width="3.5" fill="none"/><path class="s" d="M14 38 H86 M14 62 H86 M50 12 V88" stroke-width="3.5" fill="none"/>`,
  dumbbell: `<rect class="f" x="28" y="46" width="44" height="8" rx="4"/><rect class="a" x="14" y="28" width="14" height="44" rx="5"/><rect class="a" x="72" y="28" width="14" height="44" rx="5"/><rect class="m" x="6" y="36" width="8" height="28" rx="4"/><rect class="m" x="86" y="36" width="8" height="28" rx="4"/>`,
  apple: `<path class="a" d="M50 28 C38 18 16 22 16 48 C16 70 32 88 42 88 C46 88 48 86 50 86 C52 86 54 88 58 88 C68 88 84 70 84 48 C84 22 62 18 50 28 Z"/><path class="s" d="M50 28 C50 18 54 12 60 8" stroke-width="4" fill="none" stroke-linecap="round"/><path class="m" d="M54 20 C60 10 74 10 76 14 C70 22 60 24 54 20 Z"/>`,
  wave: `<path class="s" d="M8 34 C20 24 30 24 42 34 S64 44 76 34 S92 26 96 30" stroke-width="5" fill="none" stroke-linecap="round"/><path class="a" d="M4 60 C18 48 30 48 44 60 S70 72 84 60 S96 52 100 56 V96 H4 Z"/><path class="s" d="M8 52 C20 42 30 42 42 52 S64 62 76 52" stroke-width="3" fill="none" stroke-linecap="round" opacity=".6"/>`,
  mountain: `<path class="m" d="M4 88 L38 30 L60 66 L72 48 L96 88 Z"/><path class="a" d="M4 88 L38 30 L52 54 L40 88 Z"/><path class="f" d="M38 30 L46 44 L40 42 L34 46 L32 40 Z"/><path class="s" d="M38 30 V10" stroke-width="3"/><path class="a" d="M38 10 L54 15 L38 20 Z"/>`,
  people: `<circle class="a" cx="50" cy="32" r="13"/><path class="a" d="M26 82 C26 60 38 52 50 52 C62 52 74 60 74 82 Z"/><circle class="m" cx="22" cy="40" r="10"/><path class="m" d="M4 84 C4 66 12 60 22 60 C28 60 32 62 34 64 C28 70 26 76 26 84 Z"/><circle class="m" cx="78" cy="40" r="10"/><path class="m" d="M96 84 C96 66 88 60 78 60 C72 60 68 62 66 64 C72 70 74 76 74 84 Z"/>`,
  note: `<path class="a" d="M38 70 V22 L82 12 V60" stroke="none"/><path class="s" d="M38 70 V22 L82 12 V60" stroke-width="6" fill="none" stroke-linejoin="round"/><ellipse class="a" cx="28" cy="72" rx="13" ry="10"/><ellipse class="a" cx="72" cy="62" rx="13" ry="10"/>`,
  shield: `<path class="a" d="M50 8 L84 20 V46 C84 68 68 84 50 92 C32 84 16 68 16 46 V20 Z"/><path class="s" d="M34 50 L46 62 L68 38" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  target: `<circle class="m" cx="46" cy="54" r="38"/><circle class="a" cx="46" cy="54" r="26"/><circle class="m" cx="46" cy="54" r="14"/><circle class="a" cx="46" cy="54" r="5"/><path class="s" d="M46 54 L86 14" stroke-width="5" stroke-linecap="round"/><path class="f" d="M86 14 L92 6 L94 18 L82 20 Z"/>`,
  chat: `<path class="a" d="M10 18 H66 C70 18 72 20 72 24 V54 C72 58 70 60 66 60 H32 L18 72 V60 H10 C6 60 4 58 4 54 V24 C4 20 6 18 10 18 Z"/><path class="m s" d="M40 46 H90 C94 46 96 48 96 52 V78 C96 82 94 84 90 84 H84 V94 L72 84 H40 C36 84 34 82 34 78 V52 C34 48 36 46 40 46 Z" stroke-width="3"/><circle class="f" cx="24" cy="39" r="4"/><circle class="f" cx="38" cy="39" r="4"/><circle class="f" cx="52" cy="39" r="4"/>`,
  star: `<path class="a" d="M50 6 L62 36 L94 38 L69 58 L77 90 L50 72 L23 90 L31 58 L6 38 L38 36 Z"/><path class="s" d="M50 22 L57 40 L76 41" stroke-width="3" fill="none" stroke-linecap="round" opacity=".7"/>`,
  abstract: `<path class="a" d="M50 8 L86 29 V71 L50 92 L14 71 V29 Z"/><path class="m" d="M50 8 L86 29 L50 50 L14 29 Z"/><path class="s" d="M50 50 V92 M50 50 L86 29 M50 50 L14 29" stroke-width="3" fill="none"/>`,
};

const KEYWORDS: [string, string[]][] = [
  ['clock', ['clock', 'time', 'morning', 'alarm', 'hour', 'minute', 'schedule', 'deadline', 'routine', 'wake', 'late', 'early', 'habit']],
  ['moon', ['moon', 'night', 'sleep', 'dream', 'bed', 'evening', 'rest', 'tired', 'insomnia']],
  ['sun', ['sun', 'summer', 'sunrise', 'sunlight', 'daylight', 'bright', 'warm', 'energy', 'vitamin']],
  ['coin', ['money', 'cash', 'dollar', 'finance', 'price', 'budget', 'saving', 'invest', 'rich', 'pay', 'cost', 'income', 'salary', 'debt', 'wealth', 'rupee', 'profit', 'bank', 'tax']],
  ['chart', ['chart', 'growth', 'data', 'statistic', 'increase', 'grow', 'sales', 'market', 'trend', 'revenue', 'percent', 'metric', 'result', 'progress', 'business']],
  ['heart', ['heart', 'love', 'health', 'care', 'relationship', 'wellness', 'kind', 'emotion', 'feel', 'happy', 'happiness']],
  ['brain', ['brain', 'mind', 'think', 'thought', 'learn', 'smart', 'memory', 'psycholog', 'mental', 'cognit', 'neuro', 'intelligen', 'stress', 'anxiety']],
  ['bulb', ['idea', 'innovation', 'creative', 'tip', 'insight', 'solution', 'secret', 'hack', 'trick', 'discover', 'inspir']],
  ['phone', ['phone', 'app', 'social', 'mobile', 'screen', 'online', 'digital', 'tech', 'internet', 'instagram', 'tiktok', 'youtube', 'notification', 'scroll', 'ai']],
  ['book', ['book', 'read', 'study', 'school', 'knowledge', 'research', 'science', 'scientist', 'education', 'student', 'teacher', 'lesson', 'fact', 'history']],
  ['cup', ['coffee', 'tea', 'cafe', 'drink', 'breakfast', 'caffeine', 'latte']],
  ['rocket', ['rocket', 'launch', 'start', 'fast', 'speed', 'boost', 'productiv', 'startup', 'quick', 'accelerat', 'space']],
  ['leaf', ['leaf', 'plant', 'nature', 'green', 'eco', 'forest', 'tree', 'garden', 'organic', 'natural', 'climate', 'environment']],
  ['globe', ['globe', 'world', 'travel', 'earth', 'global', 'country', 'city', 'international', 'trip', 'planet']],
  ['dumbbell', ['fitness', 'exercise', 'gym', 'sport', 'workout', 'muscle', 'strength', 'training', 'run', 'walk', 'body', 'weight']],
  ['apple', ['food', 'meal', 'eat', 'diet', 'cook', 'kitchen', 'recipe', 'fruit', 'nutrition', 'healthy', 'apple', 'sugar', 'protein']],
  ['wave', ['water', 'ocean', 'sea', 'rain', 'wave', 'beach', 'swim', 'river', 'hydrat']],
  ['mountain', ['mountain', 'hike', 'adventure', 'climb', 'peak', 'success', 'challenge', 'journey', 'achieve', 'summit']],
  ['people', ['people', 'team', 'friend', 'family', 'community', 'person', 'user', 'customer', 'audience', 'together', 'society', 'human', 'kids', 'parent']],
  ['note', ['music', 'song', 'sound', 'audio', 'listen', 'podcast', 'voice', 'sing']],
  ['shield', ['security', 'safe', 'privacy', 'protect', 'lock', 'secure', 'trust', 'risk', 'danger', 'warning']],
  ['target', ['goal', 'target', 'aim', 'focus', 'plan', 'strategy', 'mission', 'objective', 'priority']],
  ['chat', ['chat', 'talk', 'message', 'conversation', 'question', 'answer', 'ask', 'communicat', 'speak', 'comment', 'reply']],
  ['star', ['star', 'best', 'top', 'quality', 'award', 'win', 'review', 'rating', 'favorite', 'amazing', 'great']],
];

/** Picks the subject glyph for a prompt: the glyph with the most keyword hits wins; ties go to the earliest hit. */
export function subjectFor(prompt: string): string {
  const words = prompt.toLowerCase().match(/[a-z]+/g) ?? [];
  const score = new Map<string, { hits: number; first: number }>();
  words.forEach((w, i) => {
    for (const [icon, keys] of KEYWORDS) {
      if (!keys.some((k) => w === k || (k.length >= 4 && w.startsWith(k)))) continue;
      const s = score.get(icon) ?? { hits: 0, first: i };
      s.hits++;
      score.set(icon, s);
    }
  });
  let best = 'abstract', bestHits = 0, bestFirst = Infinity;
  for (const [icon, s] of score) if (s.hits > bestHits || (s.hits === bestHits && s.first < bestFirst)) [best, bestHits, bestFirst] = [icon, s.hits, s.first];
  return best;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Only plain CSS colour tokens reach the page (no `;`, `}` or url()). */
const css = (c: string, fallback: string) => (/^[#\w\s(),.%-]+$/.test(c ?? '') && !/url|expression/i.test(c) ? c.trim() : fallback);
const mix = (a: string, b: string, pa: number) => `color-mix(in srgb, ${a} ${Math.round(pa)}%, ${b})`;

export function stillImageHtml(input: StillInput): string {
  const r = prng(`${input.seed}|${input.sceneNo}|${input.prompt}`);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const between = (a: number, b: number) => a + (b - a) * r();
  const bg = css(input.palette.bg, '#0F172A');
  const fg = css(input.palette.fg, '#F8FAFC');
  const accent = css(input.palette.accent, '#6366F1');
  const W = 1080;
  const H = Math.round((1080 * input.height) / input.width); // design space: 1080 wide, the requested aspect
  const icon = subjectFor(input.prompt);
  const layout = pick(['hero', 'horizon', 'card', 'orbit', 'split']);
  const angle = Math.round(between(100, 260));
  const glow1 = [between(15, 85), between(15, 55)];
  const glow2 = [between(10, 90), between(55, 95)];
  const cx = W / 2 + between(-90, 90);
  const cy = H * between(0.38, 0.48);
  const size = between(380, 520);
  const tilt = between(-10, 10);

  const blobs = Array.from({ length: 3 + Math.floor(r() * 3) }, () => {
    const c = pick([accent, accent, mix(accent, bg, 50), mix(accent, fg, 50), fg]);
    return `<circle cx="${between(0, W).toFixed(0)}" cy="${between(0, H).toFixed(0)}" r="${between(120, 360).toFixed(0)}" style="fill:${c}" opacity="${between(0.14, 0.32).toFixed(2)}" filter="url(#blur)"/>`;
  }).join('');
  const sparkles = Array.from({ length: 8 + Math.floor(r() * 10) }, () => {
    const x = between(40, W - 40), y = between(60, H - 60), s = between(4, 14);
    return r() < 0.5
      ? `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(s / 2).toFixed(1)}" style="fill:${fg}" opacity="${between(0.25, 0.7).toFixed(2)}"/>`
      : `<path d="M${x} ${y - s * 1.6} Q${x} ${y} ${x + s * 1.6} ${y} Q${x} ${y} ${x} ${y + s * 1.6} Q${x} ${y} ${x - s * 1.6} ${y} Q${x} ${y} ${x} ${y - s * 1.6} Z" style="fill:${pick([fg, accent])}" opacity="${between(0.4, 0.9).toFixed(2)}"/>`;
  }).join('');

  let stage = '';
  const glyph = (x: number, y: number, s: number, rot = 0) =>
    `<g transform="translate(${(x - s / 2).toFixed(1)} ${(y - s / 2).toFixed(1)}) rotate(${rot.toFixed(1)} ${s / 2} ${s / 2}) scale(${(s / 100).toFixed(3)})" filter="url(#shadow)">${ICONS[icon]}</g>`;
  switch (layout) {
    case 'hero':
      stage = `<circle cx="${cx}" cy="${cy}" r="${size * 0.78}" style="fill:${mix(accent, bg, 22)}"/>
        <circle cx="${cx}" cy="${cy}" r="${size * 0.95}" style="stroke:${fg}" stroke-opacity=".18" stroke-width="3" fill="none"/>
        <circle cx="${cx}" cy="${cy}" r="${size * 1.12}" style="stroke:${accent}" stroke-opacity=".25" stroke-width="2" stroke-dasharray="6 14" fill="none"/>
        ${glyph(cx, cy, size * 0.95)}`;
      break;
    case 'horizon': {
      const hy = H * 0.68;
      const hill = (y0: number, amp: number, col: string, op: number) =>
        `<path d="M0 ${y0} C${W * 0.2} ${y0 - amp} ${W * 0.4} ${y0 + amp * 0.4} ${W * 0.6} ${y0 - amp * 0.6} S${W * 0.9} ${y0 - amp * 0.2} ${W} ${y0 - amp * 0.5} V${H} H0 Z" style="fill:${col}" opacity="${op}"/>`;
      stage = `<circle cx="${cx}" cy="${hy - size * 0.35}" r="${size * 0.62}" style="fill:${mix(accent, fg, 70)}" opacity=".9" filter="url(#glow)"/>
        ${hill(hy, between(60, 140), mix(accent, bg, 45), 0.95)}${hill(hy + 120, between(40, 110), mix(fg, bg, 18), 1)}${hill(hy + 260, between(30, 90), bg, 1)}
        ${glyph(cx, hy - size * 0.35, size * 0.7)}`;
      break;
    }
    case 'card': {
      const cw = size * 1.25, chh = size * 1.45;
      stage = `<g transform="rotate(${tilt.toFixed(1)} ${cx} ${cy})" filter="url(#shadow)">
          <rect x="${cx - cw / 2 + 36}" y="${cy - chh / 2 + 30}" width="${cw}" height="${chh}" rx="56" style="fill:${accent}" opacity=".35"/>
          <rect x="${cx - cw / 2}" y="${cy - chh / 2}" width="${cw}" height="${chh}" rx="56" style="fill:${mix(fg, bg, 14)};stroke:${fg}" stroke-opacity=".25" stroke-width="3"/>
          <rect x="${cx - cw / 2 + 60}" y="${cy + chh / 2 - 150}" width="${cw * 0.55}" height="22" rx="11" style="fill:${fg}" opacity=".35"/>
          <rect x="${cx - cw / 2 + 60}" y="${cy + chh / 2 - 108}" width="${cw * 0.35}" height="22" rx="11" style="fill:${accent}" opacity=".6"/>
        </g>${glyph(cx, cy - chh * 0.08, size * 0.82, tilt)}`;
      break;
    }
    case 'orbit': {
      const orbits = [1.0, 1.35, 1.7]
        .map((k, i) => `<ellipse cx="${cx}" cy="${cy}" rx="${size * 0.62 * k}" ry="${size * 0.26 * k}" transform="rotate(${(-18 + i * 14).toFixed(0)} ${cx} ${cy})" style="stroke:${i % 2 ? accent : fg}" stroke-opacity=".35" stroke-width="4" fill="none"/>`)
        .join('');
      const moons = [0, 1, 2]
        .map((i) => {
          const a = between(0, Math.PI * 2), k = 1 + i * 0.35;
          return `<circle cx="${(cx + Math.cos(a) * size * 0.62 * k).toFixed(0)}" cy="${(cy + Math.sin(a) * size * 0.26 * k).toFixed(0)}" r="${between(14, 30).toFixed(0)}" style="fill:${i % 2 ? fg : accent}"/>`;
        })
        .join('');
      stage = `${orbits}<circle cx="${cx}" cy="${cy}" r="${size * 0.5}" style="fill:${mix(accent, bg, 30)}" filter="url(#glow)"/>${glyph(cx, cy, size * 0.72)}${moons}`;
      break;
    }
    default: {
      const y1 = H * between(0.25, 0.4), y2 = H * between(0.55, 0.7);
      stage = `<path d="M0 ${y1 + 220} L${W} ${y1} L${W} ${y1 + 360} L0 ${y2 + 200} Z" style="fill:${accent}" opacity=".85"/>
        <path d="M0 ${y2 + 230} L${W} ${y1 + 390} L${W} ${y1 + 410} L0 ${y2 + 250} Z" style="fill:${fg}" opacity=".5"/>
        <circle cx="${cx}" cy="${cy}" r="${size * 0.55}" style="fill:${bg}" opacity=".9" filter="url(#shadow)"/>${glyph(cx, cy, size * 0.75, tilt / 2)}`;
    }
  }

  const caption = esc((input.caption ?? '').trim()).slice(0, 140);
  const capPx = ((34 * input.width) / 1080).toFixed(2);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;padding:0;overflow:hidden;background:${bg}}
  #stage{position:relative;width:${input.width}px;height:${input.height}px;overflow:hidden;background:${bg}}
  svg{position:absolute;inset:0;width:100%;height:100%}
  .s{stroke:${fg}} .a{fill:${accent}} .f{fill:${fg}} .m{fill:${mix(fg, bg, 30)}}
  #cap{position:absolute;left:8%;right:8%;top:7%;display:flex;justify-content:center}
  #cap span{font:600 ${capPx}px/1.3 "Segoe UI",system-ui,Roboto,Arial,sans-serif;color:${fg};background:${mix(bg, 'transparent', 62)};
    padding:0.45em 0.9em;border-radius:1.2em;text-align:center;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
    border:1px solid ${mix(fg, 'transparent', 18)};letter-spacing:.01em}
</style></head><body><div id="stage">
<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgg" gradientTransform="rotate(${angle - 90} .5 .5)"><stop offset="0" style="stop-color:${bg}"/><stop offset="1" style="stop-color:${mix(accent, bg, 38)}"/></linearGradient>
    <radialGradient id="g1" cx="${glow1[0]}%" cy="${glow1[1]}%" r="55%"><stop offset="0" style="stop-color:${accent}" stop-opacity=".55"/><stop offset="1" style="stop-color:${accent}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="${glow2[0]}%" cy="${glow2[1]}%" r="45%"><stop offset="0" style="stop-color:${fg}" stop-opacity=".22"/><stop offset="1" style="stop-color:${fg}" stop-opacity="0"/></radialGradient>
    <radialGradient id="vig" cx="50%" cy="50%" r="75%"><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></radialGradient>
    <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="28"/></filter>
    <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#000" flood-opacity=".35"/></filter>
    <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="${Math.floor(r() * 1000)}"/><feColorMatrix type="saturate" values="0"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bgg)"/>
  <rect width="${W}" height="${H}" fill="url(#g1)"/>
  <rect width="${W}" height="${H}" fill="url(#g2)"/>
  ${blobs}
  ${stage}
  ${sparkles}
  <rect width="${W}" height="${H}" filter="url(#grain)" opacity=".07"/>
  <rect width="${W}" height="${H}" fill="url(#vig)"/>
</svg>
${caption ? `<div id="cap"><span>${caption}</span></div>` : ''}
</div></body></html>`;
}
