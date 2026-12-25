// Motion presets (docs/26 phase 2): tested, trend-led scene templates the writer picks and fills (JSON slots) instead
// of writing a whole HTML file. Each preset renders deterministic, self-contained HTML on the Motion contract
// (window.__cf = { duration, fps, seek, ready }): every frame is a pure function of t, so seeking, checkpointed
// rendering and the preview all agree. Every preset shows content on its first frame (the validator checks 0 %).
import type { MotionLook } from '../../style/public';
import { z } from 'zod';
import type { MotionInput } from './motion';

// ───────────────────────── catalogue ─────────────────────────

const txt = (n: number) => z.string().trim().min(1).max(n);

export const PRESET_SLOTS = {
  hook: z.object({ headline: txt(48), kicker: txt(32).optional() }).strict(),
  kinetic: z.object({ lines: z.array(txt(28)).min(1).max(3), emphasis: txt(28).optional() }).strict(),
  list_item: z.object({ number: z.number().int().min(1).max(99), total: z.number().int().min(2).max(12).optional(), title: txt(44), detail: txt(90).optional() }).strict(),
  stat: z.object({ value: z.number().finite().min(-1e9).max(1e9), prefix: z.string().max(3).optional(), suffix: z.string().max(4).optional(), decimals: z.number().int().min(0).max(2).optional(), label: txt(56) }).strict(),
  compare: z.object({ leftLabel: txt(16), leftText: txt(64), rightLabel: txt(16), rightText: txt(64) }).strict(),
  chat: z.object({ title: txt(24).optional(), messages: z.array(z.object({ from: z.enum(['them', 'me']), text: txt(90) }).strict()).min(2).max(4) }).strict(),
  quote: z.object({ quote: txt(150), by: txt(40).optional() }).strict(),
  sketch: z.object({ title: txt(32), points: z.array(txt(44)).min(1).max(3) }).strict(),
  // docs/34 style kits: used when the video's style asks for them (never offered to un-styled videos).
  comic_panel: z.object({ title: txt(32).optional(), panels: z.array(txt(70)).min(1).max(3) }).strict(),
  lowpoly_3d: z.object({ title: txt(40), subtitle: txt(60).optional(), shape: z.enum(['gem', 'mountain', 'globe', 'cube']).optional() }).strict(),
} as const;
export type PresetId = keyof typeof PRESET_SLOTS;
export type PresetSlots<P extends PresetId> = z.infer<(typeof PRESET_SLOTS)[P]>;
export const PRESET_IDS = Object.keys(PRESET_SLOTS) as [PresetId, ...PresetId[]];
/** docs/34: presets that belong to a video style's kit; the writer only sees them when the style allows them. */
export const KIT_PRESET_IDS: PresetId[] = ['comic_panel', 'lowpoly_3d'];
/** The presets any Motion scene may use (docs/26). */
export const BASE_PRESET_IDS = PRESET_IDS.filter((p) => !KIT_PRESET_IDS.includes(p)) as [PresetId, ...PresetId[]];

/** One line per preset for the writer prompt and the UI. */
export const PRESET_GUIDE: Record<PresetId, { label: string; slots: string; use: string }> = {
  hook: { label: 'Hook', slots: '{"headline": ≤48 chars, "kicker"?: ≤32}', use: 'big words slam in with a flash and a shake; best for scene 1' },
  kinetic: { label: 'Kinetic text', slots: '{"lines": [1–3 strings ≤28], "emphasis"?: one word from the lines}', use: 'words land in sync with the voice; the emphasis word gets a brand-colour block' },
  list_item: { label: 'List item', slots: '{"number": int, "total"?: int, "title": ≤44, "detail"?: ≤90}', use: 'countdown or numbered tip with progress dots' },
  stat: { label: 'Stat', slots: '{"value": number, "prefix"?: "$", "suffix"?: "%", "decimals"?: 0–2, "label": ≤56}', use: 'the number counts up with a ring (for %) or rising bars' },
  compare: { label: 'Compare', slots: '{"leftLabel": ≤16, "leftText": ≤64, "rightLabel": ≤16, "rightText": ≤64}', use: 'before/after, myth/fact, old/new split screen' },
  chat: { label: 'Chat', slots: '{"title"?: ≤24, "messages": [2–4 {"from": "them"|"me", "text": ≤90}]}', use: 'chat bubbles with typing dots, for questions and dialogue' },
  quote: { label: 'Quote', slots: '{"quote": ≤150, "by"?: ≤40}', use: 'quote card revealed word by word' },
  sketch: { label: 'Sketch explainer', slots: '{"title": ≤32, "points": [1–3 strings ≤44]}', use: 'chalk-style points with drawn ticks and a stick figure' },
  comic_panel: { label: 'Comic panels', slots: '{"title"?: ≤32, "panels": [1–3 strings ≤70]}', use: 'inked comic panels with halftone dots; each panel text pops in a speech bubble' },
  lowpoly_3d: { label: 'Low-poly 3D', slots: '{"title": ≤40, "subtitle"?: ≤60, "shape"?: "gem"|"mountain"|"globe"|"cube"}', use: 'a flat-shaded low-poly shape turning over a retro grid, with typed-on text' },
};

// ───────────────────────── helpers ─────────────────────────

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const r1 = (n: number) => Math.round(n * 10) / 10;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function rgb(css: string): [number, number, number] | null {
  const m = css.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}
const rgba = (css: string, a: number) => {
  const c = rgb(css);
  return c ? `rgba(${c[0]},${c[1]},${c[2]},${a})` : css;
};
function lum(css: string) {
  const c = rgb(css);
  if (!c) return 0.5;
  const ch = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
const contrastOf = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
/** Text colour that reads on `bg`: black or white. */
const onColor = (bg: string) => (contrastOf('#000000', bg) >= contrastOf('#FFFFFF', bg) ? '#000000' : '#FFFFFF');

/** Largest font size (px) that fits `text` in a box, wrapping on words (bold sans ≈ cw em per character). */
function fit(text: string, boxW: number, boxH: number, maxPx: number, cw = 0.6, lh = 1.12) {
  const chars = Math.max(1, text.length);
  const longest = Math.max(1, ...text.split(/\s+/).map((w) => w.length));
  return Math.max(10, Math.floor(Math.min(maxPx, boxW / (longest * cw), Math.sqrt((boxW * boxH) / (chars * cw * lh)))));
}

/**
 * When each token should appear: at its spoken time when it is in the narration (matched in order), otherwise evenly
 * between the known neighbours. The first token is always already arriving at t = 0, and all land by 80 % of the scene.
 */
export function syncTimes(tokens: string[], words: MotionInput['words'], D: number): number[] {
  const n = tokens.length;
  if (!n) return [];
  const found: (number | null)[] = [];
  let j = 0;
  for (const tok of tokens) {
    const k0 = norm(tok);
    let at: number | null = null;
    for (let k = j; k < words.length && k < j + 8; k++) {
      if (k0 && norm(words[k]!.w) === k0) { at = words[k]!.s; j = k + 1; break; }
    }
    found.push(at);
  }
  const last = D * 0.8;
  found[0] = -0.15;
  const out = found.slice();
  for (let k = 1; k < n; k++) {
    if (out[k] !== null) continue;
    let prev = k - 1;
    let next = k;
    while (next < n && found[next] === null) next++;
    const tPrev = out[prev]!;
    const tNext = next < n ? found[next]! : Math.max(tPrev + 0.1, Math.min(last, tPrev + (n - prev) * 0.35));
    for (let m = k; m < next; m++) out[m] = tPrev + ((tNext - tPrev) * (m - prev)) / (next - prev);
    k = next - 1;
  }
  // Monotonic, a little apart, never after 80 % of the scene.
  const res: number[] = [];
  for (let k = 0; k < n; k++) res.push(Math.min(last, Math.max(out[k]!, k ? res[k - 1]! + 0.06 : -0.15)));
  return res.map((x) => Math.round(x * 100) / 100);
}

// ───────────────────────── shell ─────────────────────────

interface Ctx { i: MotionInput; W: number; H: number; K: number; D: number; bg: string; fg: string; accent: string; onAccent: string }
interface Part { css: string; body: string; js: string }

const PRELUDE = `
function cl(x){return x<0?0:x>1?1:x}
function pr(t,a,d){return d<=0?(t>=a?1:0):cl((t-a)/d)}
function eo(x){return EO(x)}
function eio(x){return x<.5?4*x*x*x:1-Math.pow(-2*x+2,3)/2}
function eb(x){if(x>=1)return 1;var c=1.70158,c3=c+1;return 1+c3*Math.pow(x-1,3)+c*Math.pow(x-1,2)}
function lr(a,b,x){return a+(b-a)*x}
function $(id){return document.getElementById(id)}
function op(el,o,tr){if(!el)return;el.style.opacity=o;if(tr!==undefined)el.style.transform=tr}
`;

// docs/27 phase D: the approved look's style tokens (type, motion feel, energy). The brand font always wins.
const EASE: Record<MotionLook['easing'], string> = {
  smooth: 'function EO(x){return 1-Math.pow(1-x,3)}',
  snappy: 'function EO(x){return 1-Math.pow(1-x,5)}',
  bouncy: 'function EO(x){if(x>=1)return 1;var c=1.9,c3=c+1;return 1+c3*Math.pow(x-1,3)+c*Math.pow(x-1,2)}',
};
const FAMILY: Record<MotionLook['fontClass'], string> = {
  geometric: '"Segoe UI",Arial,Helvetica,sans-serif',
  condensed: '"Arial Narrow","Roboto Condensed","Segoe UI",Arial,sans-serif;font-stretch:condensed',
  serif: 'Georgia,"Times New Roman",serif',
  rounded: '"Segoe UI Rounded","Arial Rounded MT Bold","Nunito","Segoe UI",Arial,sans-serif',
  handwritten: '"Segoe Print","Comic Sans MS","Bradley Hand",cursive',
};
export function lookTokens(l: MotionLook | null | undefined, brandFont: string | null | undefined) {
  const css = [
    l?.case === 'upper' ? '#stage{text-transform:uppercase}' : '',
    l?.weight === 'regular' ? '#stage *{font-weight:500!important}' : '',
  ].filter(Boolean).join('\n  ');
  return {
    ease: EASE[l?.easing ?? 'smooth'],
    family: brandFont ? `"${brandFont.replace(/["\\]/g, '')}","Segoe UI",Arial,Helvetica,sans-serif` : FAMILY[l?.fontClass ?? 'geometric'],
    css,
    zoom: l?.energy === 'punchy' ? 1.06 : l?.energy === 'calm' ? 1.02 : 1.035,
  };
}

function shell(c: Ctx, name: PresetId, p: Part): string {
  const { i, W, H, K, D, bg, fg, accent } = c;
  const tk = lookTokens(i.look, i.font);
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Scene ${i.sceneNo} · ${name}</title>
<style>
  html,body{margin:0;padding:0;width:${W}px;height:${H}px;overflow:hidden;background:${bg}}
  body{font-family:${tk.family};color:${fg};position:relative}
  .abs{position:absolute}
  .w{display:inline-block;will-change:transform,opacity}
  #glow{left:-20%;top:-10%;width:140%;height:120%;background:radial-gradient(ellipse at 30% 32%,${rgba(accent, 0.3)} 0,rgba(0,0,0,0) 55%),radial-gradient(ellipse at 76% 78%,${rgba(fg, 0.08)} 0,rgba(0,0,0,0) 50%)}
  #stage{left:0;top:0;width:${W}px;height:${H}px;transform-origin:50% 45%}
  #brand{left:7%;top:5%;font-size:${Math.round(30 * K)}px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;opacity:.65}
${p.css}
  ${tk.css}
</style></head>
<body>
<div id="glow" class="abs"></div>
<div id="stage" class="abs">
${p.body}
</div>
<div id="brand" class="abs">${esc(i.brandName)}</div>
<script>
(function () {
var D = ${D.toFixed(3)};
${tk.ease}
${PRELUDE}
var stage = $('stage'), glow = $('glow');
${p.js}
function frame(t) {
  var u = t / D;
  stage.style.transform = 'scale(' + lr(1, ${tk.zoom}, u) + ')';
  glow.style.transform = 'translate(' + (Math.sin(u * 3.1) * 6) + '%,' + (Math.cos(u * 2.3) * 5) + '%) scale(' + lr(1, 1.15, u) + ')';
  draw(t);
}
function seek(t) { frame(Math.max(0, Math.min(D, +t || 0))); }
seek(0);
window.__cf = { duration: D, fps: 30, seek: seek, ready: Promise.resolve() };
})();
</script>
</body></html>`;
}

// ───────────────────────── presets ─────────────────────────

function hook(c: Ctx, s: PresetSlots<'hook'>): Part {
  const { W, H, K, D, accent, onAccent } = c;
  const words = s.headline.toUpperCase().split(/\s+/).filter(Boolean);
  const fs = fit(s.headline, W * 0.84, H * 0.3, 190 * K, 0.64, 1.0);
  const longest = words.reduce((a, w, k) => (w.length > words[a]!.length ? k : a), 0);
  const stagger = r1(Math.min(0.12, (D * 0.45) / Math.max(1, words.length)) * 100) / 100;
  return {
    css: `
  #hk{left:8%;right:8%;top:22%;height:38%;display:flex;flex-wrap:wrap;align-content:center;justify-content:center;gap:0 .26em;font-size:${fs}px;font-weight:900;line-height:1.02;text-align:center;letter-spacing:-.01em}
  #hk .acc{color:${accent}}
  #bar{left:30%;width:40%;top:62%;height:${Math.round(12 * K)}px;background:${accent};border-radius:99px;transform-origin:50% 50%}
  #kk{left:0;right:0;top:66%;text-align:center}
  #kk span{display:inline-block;background:${accent};color:${onAccent};font-weight:800;font-size:${Math.round(44 * K)}px;padding:.3em .8em;border-radius:99px}
  #fl{left:0;top:0;width:100%;height:100%;background:${accent}}`,
    body: `<div id="hk" class="abs">${words.map((w, k) => `<span class="w${k === longest ? ' acc' : ''}" id="w${k}">${esc(w)}</span>`).join('')}</div>
<div id="bar" class="abs"></div>
${s.kicker ? `<div id="kk" class="abs"><span>${esc(s.kicker)}</span></div>` : ''}
<div id="fl" class="abs"></div>`,
    js: `
var N = ${words.length}, T0 = -0.12, ST = ${stagger}, AMP = ${r1(16 * K)};
function draw(t) {
  for (var k = 0; k < N; k++) { var a = pr(t, T0 + k * ST, 0.3), e = eb(a); op($('w' + k), cl(a * 2.5), 'scale(' + lr(2.3, 1, e) + ') rotate(' + lr(k % 2 ? 7 : -7, 0, e) + 'deg)'); }
  var land = T0 + (N - 1) * ST + 0.3, s = pr(t, land, 0.25), amp = (s > 0 && s < 1) ? (1 - s) * AMP : 0;
  $('hk').style.transform = 'translate(' + (Math.sin(t * 95) * amp) + 'px,' + (Math.cos(t * 77) * amp) + 'px)';
  $('bar').style.transform = 'scaleX(' + eo(pr(t, land - 0.05, 0.35)) + ')';
  var kk = $('kk'); if (kk) { var b = eo(pr(t, land + 0.1, 0.35)); op(kk, b, 'translateY(' + lr(40, 0, b) + 'px)'); }
  $('fl').style.opacity = lr(0.45, 0, eo(pr(t, 0, 0.22)));
}`,
  };
}

function kinetic(c: Ctx, s: PresetSlots<'kinetic'>): Part {
  const { W, H, K, D, accent, onAccent } = c;
  const lines = s.lines.map((l) => l.split(/\s+/).filter(Boolean));
  const flat = lines.flat();
  const times = syncTimes(flat, c.i.words, D);
  const longestLine = Math.max(...s.lines.map((l) => l.length));
  const fs = Math.floor(Math.min(150 * K, (W * 0.84) / (longestLine * 0.58), (H * 0.42) / (lines.length * 1.2)));
  const em = s.emphasis ? flat.findIndex((w) => norm(w) === norm(s.emphasis!)) : -1;
  let k = 0;
  const rows = lines.map((ws) => `<div class="ln">${ws.map((w) => {
    const id = k++;
    return id === em
      ? `<span class="w em" id="w${id}"><i class="hl" id="hl"></i><b id="emt">${esc(w)}</b></span>`
      : `<span class="w" id="w${id}">${esc(w)}</span>`;
  }).join(' ')}</div>`).join('');
  return {
    css: `
  #kt{left:8%;right:8%;top:20%;height:46%;display:flex;flex-direction:column;justify-content:center;align-items:center;font-size:${fs}px;font-weight:900;line-height:1.05;text-align:center}
  .ln{overflow:hidden;padding:.04em .12em .1em;white-space:nowrap}
  .em{position:relative;z-index:0}
  .em b{position:relative;font-weight:900}
  .hl{position:absolute;left:-.1em;right:-.1em;top:.06em;bottom:-.02em;background:${accent};z-index:-1;transform-origin:0 50%;border-radius:.08em}`,
    body: `<div id="kt" class="abs">${rows}</div>`,
    js: `
var T = ${JSON.stringify(times)}, EM = ${em}, FG = ${JSON.stringify(c.fg)}, ON = ${JSON.stringify(onAccent)};
function draw(t) {
  for (var k = 0; k < T.length; k++) { var a = eo(pr(t, T[k], 0.32)); op($('w' + k), cl(a * 1.6), 'translateY(' + lr(105, 0, a) + '%) skewY(' + lr(6, 0, a) + 'deg)'); }
  if (EM >= 0) { var h = eo(pr(t, T[EM] + 0.15, 0.3)); $('hl').style.transform = 'scaleX(' + h + ')'; $('emt').style.color = h > 0.5 ? ON : FG; }
  var settle = pr(t, T[T.length - 1] + 0.4, 1); $('kt').style.transform = 'translateY(' + (Math.sin(t * 2.2) * ${r1(6 * K)} * settle) + 'px)';
}`,
  };
}

function listItem(c: Ctx, s: PresetSlots<'list_item'>): Part {
  const { W, H, K, D, fg, accent } = c;
  const titleWords = s.title.split(/\s+/).filter(Boolean);
  const times = syncTimes(titleWords, c.i.words, D).map((x) => Math.max(x, 0.25));
  const fsT = fit(s.title, W * 0.84, H * 0.18, 110 * K, 0.58, 1.1);
  const fsD = s.detail ? fit(s.detail, W * 0.8, H * 0.12, 54 * K, 0.52, 1.3) : 0;
  const total = s.total && s.total >= s.number ? s.total : 0;
  return {
    css: `
  #ghost{left:0;right:0;top:8%;text-align:center;font-size:${Math.round(H * 0.42)}px;font-weight:900;line-height:1;color:transparent;-webkit-text-stroke:${Math.max(2, Math.round(4 * K))}px ${rgba(fg, 0.14)}}
  #num{left:0;right:0;top:17%;text-align:center;font-size:${Math.round(H * 0.15)}px;font-weight:900;line-height:1;color:${accent}}
  #num small{font-size:.5em;vertical-align:.55em;margin-right:.04em;opacity:.85}
  #tt{left:8%;right:8%;top:39%;text-align:center;font-size:${fsT}px;font-weight:800;line-height:1.1}
  #dt{left:10%;right:10%;top:60%;text-align:center;font-size:${fsD}px;font-weight:500;line-height:1.3;opacity:.85}
  #dots{left:0;right:0;top:12.5%;display:flex;justify-content:center;gap:${Math.round(14 * K)}px}
  #dots i{display:block;width:${Math.round(18 * K)}px;height:${Math.round(18 * K)}px;border-radius:50%;border:${Math.max(2, Math.round(3 * K))}px solid ${rgba(fg, 0.5)}}
  #dots i.on{background:${accent};border-color:${accent}}`,
    body: `<div id="ghost" class="abs">${s.number}</div>
${total ? `<div id="dots" class="abs">${Array.from({ length: total }, (_, k) => `<i id="d${k}"${k === s.number - 1 ? ' class="on"' : ''}></i>`).join('')}</div>` : ''}
<div id="num" class="abs"><small>#</small>${s.number}</div>
<div id="tt" class="abs">${titleWords.map((w, k) => `<span class="w" id="w${k}">${esc(w)}</span>`).join(' ')}</div>
${s.detail ? `<div id="dt" class="abs">${esc(s.detail)}</div>` : ''}`,
    js: `
var T = ${JSON.stringify(times)}, TOT = ${total}, CUR = ${s.number - 1};
function draw(t) {
  var a = pr(t, -0.12, 0.42), e = eb(a); op($('num'), cl(a * 2), 'translateY(' + lr(60, 0, e) + '%) scale(' + lr(0.6, 1, e) + ')');
  $('ghost').style.transform = 'translateY(' + lr(4, -4, t / D) + '%) scale(' + lr(0.9, 1.05, eo(pr(t, 0, D))) + ')';
  for (var k = 0; k < T.length; k++) { var b = eo(pr(t, T[k], 0.3)); op($('w' + k), b, 'translateY(' + lr(30, 0, b) + 'px)'); }
  var dt = $('dt'); if (dt) { var d = eo(pr(t, T[T.length - 1] + 0.25, 0.4)); op(dt, d * 0.85, 'translateY(' + lr(20, 0, d) + 'px)'); }
  for (var j = 0; j < TOT; j++) { var g = eb(pr(t, 0.05 + j * 0.05, 0.3)); op($('d' + j), cl(g * 2), 'scale(' + (j === CUR ? lr(0.4, 1.25, g) : lr(0.4, 1, g)) + ')'); }
}`,
  };
}

function stat(c: Ctx, s: PresetSlots<'stat'>): Part {
  const { W, H, K, D, fg, accent } = c;
  const decimals = s.decimals ?? (Number.isInteger(s.value) ? 0 : Math.min(2, (String(s.value).split('.')[1] ?? '').length));
  const finalText = `${s.prefix ?? ''}${s.value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${s.suffix ?? ''}`;
  const ring = s.suffix === '%' && s.value > 0 && s.value <= 100;
  const fsN = Math.floor(Math.min(H * (ring ? 0.085 : 0.13), (W * (ring ? 0.5 : 0.84)) / (finalText.length * 0.6)));
  const fsL = fit(s.label, W * 0.82, H * 0.12, 70 * K, 0.56, 1.2);
  const R = Math.round(W * 0.3);
  const countS = r1(Math.min(1.4, D * 0.5) * 100) / 100;
  const bars = [0.35, 0.52, 0.44, 0.7, 1];
  return {
    css: `
  #nm{left:0;right:0;top:${ring ? '33.5%' : '22%'};text-align:center;font-size:${fsN}px;font-weight:900;line-height:1;font-variant-numeric:tabular-nums;color:${ring ? c.fg : accent}}
  #lb{left:9%;right:9%;top:${ring ? '58%' : '62%'};text-align:center;font-size:${fsL}px;font-weight:700;line-height:1.2}
  #rg{left:${Math.round(W / 2 - R)}px;top:${Math.round(H * 0.38 - R)}px}
  #bars{left:18%;right:18%;top:38%;height:20%;display:flex;align-items:flex-end;gap:4%}
  #bars i{display:block;flex:1;border-radius:${Math.round(10 * K)}px ${Math.round(10 * K)}px 0 0;background:${rgba(fg, 0.22)};transform-origin:50% 100%}
  #bars i.top{background:${accent}}`,
    body: `${ring
      ? `<svg id="rg" class="abs" width="${2 * R}" height="${2 * R}" viewBox="0 0 ${2 * R} ${2 * R}"><circle cx="${R}" cy="${R}" r="${Math.round(R * 0.88)}" fill="none" stroke="${rgba(fg, 0.14)}" stroke-width="${Math.round(R * 0.1)}"/><circle id="arc" cx="${R}" cy="${R}" r="${Math.round(R * 0.88)}" fill="none" stroke="${accent}" stroke-width="${Math.round(R * 0.1)}" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" transform="rotate(-90 ${R} ${R})"/></svg>`
      : `<div id="bars" class="abs">${bars.map((h, k) => `<i id="b${k}" style="height:${h * 100}%"${k === bars.length - 1 ? ' class="top"' : ''}></i>`).join('')}</div>`}
<div id="nm" class="abs">${esc(s.prefix ?? '')}0${esc(s.suffix ?? '')}</div>
<div id="lb" class="abs">${esc(s.label)}</div>`,
    js: `
var V = ${s.value}, DEC = ${decimals}, PRE = ${JSON.stringify(s.prefix ?? '')}, SUF = ${JSON.stringify(s.suffix ?? '')}, CT = ${countS}, RING = ${ring};
function fmt(x) { var s = Math.abs(x).toFixed(DEC), p = s.split('.'), i = p[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g, ','); return (x < 0 ? '-' : '') + i + (p[1] ? '.' + p[1] : ''); }
function draw(t) {
  var p = eo(pr(t, 0.05, CT));
  $('nm').textContent = PRE + fmt(V * p) + SUF;
  var pop = eb(pr(t, CT, 0.25)); $('nm').style.transform = 'scale(' + (1 + 0.08 * Math.sin(Math.PI * cl(pop))) + ')';
  if (RING) $('arc').setAttribute('stroke-dashoffset', String(1 - p * V / 100));
  else for (var k = 0; k < 5; k++) { var b = eo(pr(t, 0.05 + k * 0.08, CT)); $('b' + k).style.transform = 'scaleY(' + Math.max(0.02, b) + ')'; }
  var l = eo(pr(t, -0.1, 0.45)); op($('lb'), cl(0.25 + l), 'translateY(' + lr(24, 0, l) + 'px)');
}`,
  };
}

function compare(c: Ctx, s: PresetSlots<'compare'>): Part {
  const { W, H, K, D, fg, accent, onAccent } = c;
  const vertical = H >= W;
  const pw = vertical ? W * 0.84 : W * 0.4;
  const ph = vertical ? H * 0.22 : H * 0.5;
  const fs = Math.min(fit(s.leftText, pw * 0.86, ph * 0.6, 74 * K, 0.55, 1.2), fit(s.rightText, pw * 0.86, ph * 0.6, 74 * K, 0.55, 1.2));
  const rightAt = r1(Math.min(D * 0.45, 1.8) * 100) / 100;
  const pos = vertical
    ? { a: `left:8%;right:8%;top:16%;height:${Math.round(ph)}px`, b: `left:8%;right:8%;top:${Math.round(H * 0.16 + ph + H * 0.08)}px;height:${Math.round(ph)}px`, vs: `left:${Math.round(W / 2 - 60 * K)}px;top:${Math.round(H * 0.16 + ph + H * 0.04 - 60 * K)}px` }
    : { a: `left:6%;top:22%;width:${Math.round(pw)}px;height:${Math.round(ph)}px`, b: `right:6%;top:22%;width:${Math.round(pw)}px;height:${Math.round(ph)}px`, vs: `left:${Math.round(W / 2 - 60 * K)}px;top:${Math.round(H * 0.47 - 60 * K)}px` };
  return {
    css: `
  .pn{box-sizing:border-box;border-radius:${Math.round(28 * K)}px;padding:${Math.round(34 * K)}px;display:flex;flex-direction:column;justify-content:center;gap:${Math.round(18 * K)}px}
  #pa{${pos.a};background:${rgba(fg, 0.07)};border:${Math.max(2, Math.round(3 * K))}px solid ${rgba(fg, 0.14)}}
  #pb{${pos.b};background:${rgba(accent, 0.16)};border:${Math.max(2, Math.round(3 * K))}px solid ${accent}}
  .tg{align-self:flex-start;font-size:${Math.round(34 * K)}px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;padding:.25em .7em;border-radius:99px}
  #pa .tg{background:${rgba(fg, 0.16)}}
  #pb .tg{background:${accent};color:${onAccent}}
  .tx{font-size:${fs}px;font-weight:700;line-height:1.2}
  #vs{${pos.vs};width:${Math.round(120 * K)}px;height:${Math.round(120 * K)}px;border-radius:50%;background:${fg};color:${c.bg};display:flex;align-items:center;justify-content:center;font-size:${Math.round(44 * K)}px;font-weight:900}`,
    body: `<div id="pa" class="abs pn"><span class="tg">${esc(s.leftLabel)}</span><div class="tx">${esc(s.leftText)}</div></div>
<div id="pb" class="abs pn"><span class="tg">${esc(s.rightLabel)}</span><div class="tx">${esc(s.rightText)}</div></div>
<div id="vs" class="abs">VS</div>`,
    js: `
var RB = ${rightAt}, V = ${vertical};
function draw(t) {
  var a = eo(pr(t, -0.15, 0.45)); op($('pa'), cl(a * 1.5) * lr(1, 0.6, eo(pr(t, RB + 0.2, 0.4))), (V ? 'translateX(' : 'translateY(') + lr(-60, 0, a) + 'px)');
  var v = eb(pr(t, RB - 0.25, 0.35)); op($('vs'), cl(v * 2), 'scale(' + lr(0.2, 1, v) + ') rotate(' + lr(-90, 0, v) + 'deg)');
  var b = eb(pr(t, RB, 0.45)); op($('pb'), cl(b * 1.5), (V ? 'translateX(' : 'translateY(') + lr(60, 0, b) + 'px) scale(' + lr(0.94, 1, b) + ')');
}`,
  };
}

function chat(c: Ctx, s: PresetSlots<'chat'>): Part {
  const { W, H, K, D, fg, accent, onAccent } = c;
  const title = s.title ?? c.i.brandName;
  const n = s.messages.length;
  const gap = Math.min(1.4, (D * 0.75) / n);
  const at = s.messages.map((_, k) => (k === 0 ? -0.2 : r1(k * gap * 100) / 100));
  const fs = fit(s.messages.map((m) => m.text).join(' '), W * 0.6, H * 0.36, 54 * K, 0.55, 1.35);
  return {
    css: `
  #ph{left:8%;right:8%;top:${s.messages.length > 2 ? 16 : 22}%;max-height:60%;box-sizing:border-box;border-radius:${Math.round(40 * K)}px;background:${rgba(fg, 0.06)};border:${Math.max(2, Math.round(3 * K))}px solid ${rgba(fg, 0.12)};overflow:hidden}
  #hd{display:flex;align-items:center;gap:${Math.round(18 * K)}px;padding:${Math.round(26 * K)}px ${Math.round(30 * K)}px;border-bottom:${Math.max(1, Math.round(2 * K))}px solid ${rgba(fg, 0.1)}}
  #av{width:${Math.round(70 * K)}px;height:${Math.round(70 * K)}px;border-radius:50%;background:${accent};color:${onAccent};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:${Math.round(34 * K)}px}
  #hd b{font-size:${Math.round(36 * K)}px}
  #hd small{display:block;font-size:${Math.round(24 * K)}px;opacity:.6}
  #ms{display:flex;flex-direction:column;gap:${Math.round(18 * K)}px;padding:${Math.round(30 * K)}px}
  .bw{position:relative;display:flex}
  .bw.me{justify-content:flex-end}
  .bb{max-width:78%;font-size:${fs}px;line-height:1.35;font-weight:600;padding:.55em .85em;border-radius:1em}
  .them .bb{background:${rgba(fg, 0.13)};border-bottom-left-radius:.25em;transform-origin:0 100%}
  .me .bb{background:${accent};color:${onAccent};border-bottom-right-radius:.25em;transform-origin:100% 100%}
  .ty{position:absolute;left:0;top:0;display:flex;gap:.3em;padding:.75em .9em;border-radius:1em;background:${rgba(fg, 0.13)};font-size:${fs}px}
  .ty i{display:block;width:.42em;height:.42em;border-radius:50%;background:${fg};opacity:.6}`,
    body: `<div id="ph" class="abs"><div id="hd"><div id="av">${esc(title.trim().charAt(0).toUpperCase())}</div><div><b>${esc(title)}</b><small>online</small></div></div>
<div id="ms">${s.messages.map((m, k) => `<div class="bw ${m.from}"><div class="bb" id="m${k}">${esc(m.text)}</div>${m.from === 'them' && k > 0 ? `<div class="ty" id="y${k}"><i id="y${k}a"></i><i id="y${k}b"></i><i id="y${k}c"></i></div>` : ''}</div>`).join('')}</div></div>`,
    js: `
var A = ${JSON.stringify(at)};
function draw(t) {
  var p = eo(pr(t, -0.2, 0.4)); op($('ph'), cl(p * 1.5), 'translateY(' + lr(50, 0, p) + 'px)');
  for (var k = 0; k < A.length; k++) {
    var e = eb(pr(t, A[k], 0.35)); op($('m' + k), cl(e * 2), 'scale(' + lr(0.6, 1, e) + ') translateY(' + lr(20, 0, e) + 'px)');
    var y = $('y' + k); if (y) { var on = t >= A[k] - 0.55 && t < A[k]; y.style.opacity = on ? 1 : 0;
      var ds = ['a', 'b', 'c']; for (var j = 0; j < 3; j++) $('y' + k + ds[j]).style.transform = 'translateY(' + (on ? -Math.max(0, Math.sin((t * 9) - j * 0.9)) * 6 : 0) + 'px)'; }
  }
}`,
  };
}

function quote(c: Ctx, s: PresetSlots<'quote'>): Part {
  const { W, H, K, D, accent } = c;
  const words = s.quote.replace(/^["“”']+|["“”']+$/g, '').split(/\s+/).filter(Boolean);
  const times = syncTimes(words, c.i.words, D);
  const fs = fit(s.quote, W * 0.82, H * 0.34, 96 * K, 0.52, 1.25);
  return {
    css: `
  #qm{left:8%;top:12%;font-size:${Math.round(H * 0.2)}px;font-weight:900;line-height:1;color:${accent};font-family:Georgia,"Times New Roman",serif;transform-origin:0 0}
  #qt{left:9%;right:9%;top:26%;height:36%;display:flex;flex-wrap:wrap;align-content:center;gap:0 .26em;font-size:${fs}px;font-weight:700;line-height:1.25;font-family:Georgia,"Times New Roman",serif}
  #by{left:9%;right:9%;top:65%;display:flex;align-items:center;gap:${Math.round(20 * K)}px;font-size:${Math.round(40 * K)}px;font-weight:700;opacity:0}
  #by i{display:block;width:${Math.round(70 * K)}px;height:${Math.max(3, Math.round(6 * K))}px;background:${accent};border-radius:99px;transform-origin:0 50%}`,
    body: `<div id="qm" class="abs">&ldquo;</div>
<div id="qt" class="abs">${words.map((w, k) => `<span class="w" id="w${k}">${esc(w)}</span>`).join('')}</div>
${s.by ? `<div id="by" class="abs"><i id="byl"></i><span>${esc(s.by)}</span></div>` : ''}`,
    js: `
var T = ${JSON.stringify(times)};
function draw(t) {
  var q = eb(pr(t, -0.15, 0.45)); op($('qm'), cl(q * 2), 'scale(' + lr(0.4, 1, q) + ') rotate(' + lr(-12, 0, q) + 'deg)');
  for (var k = 0; k < T.length; k++) { var a = eo(pr(t, T[k], 0.28)); op($('w' + k), lr(0.18, 1, a), 'translateY(' + lr(10, 0, a) + 'px)'); }
  var by = $('by'); if (by) { var b = eo(pr(t, T[T.length - 1] + 0.3, 0.45)); op(by, b, 'translateX(' + lr(-30, 0, b) + 'px)'); $('byl').style.transform = 'scaleX(' + b + ')'; }
}`,
  };
}

function sketch(c: Ctx, s: PresetSlots<'sketch'>): Part {
  const { W, H, K, D, fg, accent } = c;
  const fsT = fit(s.title, W * 0.84, H * 0.1, 100 * K, 0.58, 1.1);
  const fsP = Math.min(...s.points.map((p) => fit(p, W * 0.7, H * 0.08, 72 * K, 0.5, 1.2)));
  const pts = syncTimes(s.points.map((p) => p.split(/\s+/)[0]!), c.i.words, D).map((x, k) => Math.max(x, 0.5 + k * 0.4));
  const fig = Math.round(H * 0.2);
  const chalk = `text-shadow:0 0 ${r1(2 * K)}px ${rgba(fg, 0.5)}`;
  return {
    css: `
  #tt{left:8%;right:8%;top:14%;font-size:${fsT}px;font-weight:800;line-height:1.1;${chalk}}
  #ul{left:8%;top:${Math.round(H * 0.14 + fsT * 1.25)}px}
  #pts{left:8%;right:8%;top:30%;display:flex;flex-direction:column;gap:${Math.round(44 * K)}px}
  .pt{display:flex;align-items:center;gap:${Math.round(22 * K)}px;font-size:${fsP}px;font-weight:600;line-height:1.25;${chalk}}
  .pt svg{flex:none}
  .pt span{display:block}
  #fg{left:7%;top:${Math.round(H * 0.77 - fig)}px}`,
    body: `<div id="tt" class="abs">${esc(s.title)}</div>
${(() => {
  // A hand-drawn wave in real pixels (dashes on a stretched viewBox break into pieces).
  const uw = Math.round(W * 0.5), uh = Math.round(30 * K), y = (f: number) => r1(uh * f);
  return `<svg id="ul" class="abs" width="${uw}" height="${uh}" viewBox="0 0 ${uw} ${uh}"><path id="ulp" d="M${r1(uw * 0.01)} ${y(0.6)} C ${r1(uw * 0.2)} ${y(0.2)}, ${r1(uw * 0.35)} ${y(0.9)}, ${r1(uw * 0.52)} ${y(0.5)} S ${r1(uw * 0.85)} ${y(0.3)}, ${r1(uw * 0.99)} ${y(0.6)}" fill="none" stroke="${accent}" stroke-width="${Math.max(4, Math.round(8 * K))}" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>`;
})()}
<div id="pts" class="abs">${s.points.map((p, k) => `<div class="pt" id="p${k}"><svg width="${Math.round(fsP * 1.3)}" height="${Math.round(fsP * 1.3)}" viewBox="0 0 40 40"><circle id="pc${k}" cx="20" cy="20" r="17" fill="none" stroke="${accent}" stroke-width="3.5" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" transform="rotate(-80 20 20)"/><path id="pk${k}" d="M12 21 L18 27 L29 14" fill="none" stroke="${fg}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg><span id="ps${k}">${esc(p)}</span></div>`).join('')}</div>
<svg id="fg" class="abs" width="${Math.round(fig * 0.7)}" height="${fig}" viewBox="0 0 70 100" fill="none" stroke="${fg}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
  <circle id="f0" cx="35" cy="16" r="11" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
  <path id="f1" d="M35 27 L35 64" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
  <path id="f2" d="M35 64 L22 94 M35 64 L48 94" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
  <path id="f3" d="M35 38 L18 54" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
  <g id="arm"><path id="f4" d="M35 38 L60 22" stroke="${accent}" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></g>
</svg>`,
    js: `
var P = ${JSON.stringify(pts)};
function dash(id, x) { var e = $(id); if (e) e.setAttribute('stroke-dashoffset', String(1 - cl(x))); }
function draw(t) {
  var w = eio(pr(t, -0.25, 0.7)); $('tt').style.clipPath = 'inset(-10% ' + ((1 - w) * 100) + '% -10% -2%)';
  dash('ulp', eio(pr(t, 0.35, 0.5)));
  for (var k = 0; k < P.length; k++) {
    dash('pc' + k, eio(pr(t, P[k], 0.4))); dash('pk' + k, eio(pr(t, P[k] + 0.3, 0.25)));
    var s = eio(pr(t, P[k] + 0.1, 0.55)); $('ps' + k).style.clipPath = 'inset(-10% ' + ((1 - s) * 100) + '% -10% -2%)';
  }
  dash('f0', eo(pr(t, -0.1, 0.35))); dash('f1', eo(pr(t, 0.15, 0.25))); dash('f2', eo(pr(t, 0.3, 0.3))); dash('f3', eo(pr(t, 0.45, 0.2))); dash('f4', eo(pr(t, 0.55, 0.2)));
  var wave = pr(t, 0.8, 0.01) * Math.sin((t - 0.8) * 5) * 10; $('arm').setAttribute('transform', 'rotate(' + wave + ' 35 38)');
}`,
  };
}

function comicPanel(c: Ctx, s: PresetSlots<'comic_panel'>): Part {
  const { W, H, K, D, accent, onAccent } = c;
  const n = s.panels.length;
  const wide = W > H;
  const top = s.title ? 0.15 : 0.07;
  const gap = Math.round(26 * K);
  // Panels stack in a vertical frame and sit side by side in a wide one.
  const area = { x: W * 0.06, y: H * top, w: W * 0.88, h: H * (0.9 - top) };
  const pw = wide ? (area.w - gap * (n - 1)) / n : area.w;
  const ph = wide ? area.h : (area.h - gap * (n - 1)) / n;
  const fsT = s.title ? fit(s.title, W * 0.8, H * 0.07, 70 * K, 0.62, 1.05) : 0;
  const fsP = Math.min(...s.panels.map((p) => fit(p, pw * 0.7, ph * 0.42, 62 * K, 0.55, 1.15)));
  const times = syncTimes(s.panels.map((p) => p.split(/\s+/)[0]!), c.i.words, D).map((x, k) => Math.max(x, k * 0.35 - 0.1));
  const border = Math.max(4, Math.round(10 * K));
  const dot = Math.max(6, Math.round(16 * K));
  return {
    css: `
  .pn{position:absolute;background:${rgba(accent, 0.22)} radial-gradient(circle,rgba(0,0,0,.22) 24%,rgba(0,0,0,0) 26%) 0 0/${dot}px ${dot}px;border:${border}px solid #111;box-shadow:${Math.round(10 * K)}px ${Math.round(10 * K)}px 0 #111;overflow:hidden}
  .bb{position:absolute;left:12%;right:12%;top:18%;background:#fff;color:#111;border:${Math.max(3, Math.round(6 * K))}px solid #111;border-radius:${Math.round(40 * K)}px;padding:.45em .7em;font-size:${fsP}px;font-weight:800;line-height:1.15;text-align:center}
  .bb:after{content:'';position:absolute;left:22%;bottom:-${Math.round(34 * K)}px;border:${Math.round(18 * K)}px solid transparent;border-top:${Math.round(22 * K)}px solid #111}
  .burst{position:absolute;right:-6%;bottom:-8%;width:46%;aspect-ratio:1;background:${accent};clip-path:polygon(50% 0,61% 30%,95% 20%,72% 47%,100% 62%,66% 68%,74% 100%,50% 78%,26% 100%,34% 68%,0 62%,28% 47%,5% 20%,39% 30%)}
  #ttl{left:6%;right:6%;top:${(H * 0.03).toFixed(0)}px;text-align:center}
  #ttl span{display:inline-block;background:${accent};color:${onAccent};border:${border}px solid #111;font-size:${fsT}px;font-weight:900;text-transform:uppercase;letter-spacing:.04em;padding:.15em .5em;transform:rotate(-2deg)}`,
    body: `${s.title ? `<div id="ttl" class="abs"><span>${esc(s.title)}</span></div>` : ''}
${s.panels.map((p, k) => {
  const x = wide ? area.x + k * (pw + gap) : area.x;
  const y = wide ? area.y : area.y + k * (ph + gap);
  return `<div class="pn" id="pn${k}" style="left:${x.toFixed(0)}px;top:${y.toFixed(0)}px;width:${pw.toFixed(0)}px;height:${ph.toFixed(0)}px"><div class="burst" id="bu${k}"></div><div class="bb" id="bb${k}">${esc(p)}</div></div>`;
}).join('\n')}`,
    js: `
var T = ${JSON.stringify(times)};
function draw(t) {
  var tt = $('ttl'); if (tt) { var a = eb(pr(t, -0.2, 0.35)); op(tt, cl(a * 2), 'scale(' + lr(1.6, 1, a) + ')'); }
  for (var k = 0; k < T.length; k++) {
    var p = eb(pr(t, T[k], 0.3)), b = eb(pr(t, T[k] + 0.18, 0.3));
    op($('pn' + k), cl(p * 2), 'scale(' + lr(0.6, 1, p) + ') rotate(' + lr(k % 2 ? 4 : -4, 0, p) + 'deg)');
    op($('bb' + k), cl(b * 2), 'scale(' + lr(0.3, 1, b) + ')');
    $('bu' + k).style.transform = 'rotate(' + (t * 18 + k * 40) + 'deg) scale(' + lr(0.2, 1, p) + ')';
  }
}`,
  };
}

const SHAPES: Record<'gem' | 'mountain' | 'globe' | 'cube', { v: number[][]; f: number[][] }> = {
  cube: { v: [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], f: [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]] },
  gem: { v: [[0, -1.4, 0], [1, 0, 0], [0.5, 0, 0.87], [-0.5, 0, 0.87], [-1, 0, 0], [-0.5, 0, -0.87], [0.5, 0, -0.87], [0, 0.6, 0]], f: [[0, 2, 1], [0, 3, 2], [0, 4, 3], [0, 5, 4], [0, 6, 5], [0, 1, 6], [7, 1, 2], [7, 2, 3], [7, 3, 4], [7, 4, 5], [7, 5, 6], [7, 6, 1]] },
  mountain: { v: [[0, -1.3, 0], [1.2, 0.8, 0], [0.37, 0.8, 1.14], [-0.97, 0.8, 0.7], [-0.97, 0.8, -0.7], [0.37, 0.8, -1.14], [0.55, -0.3, 0.2]], f: [[0, 2, 6], [6, 2, 1], [0, 6, 1], [0, 3, 2], [0, 4, 3], [0, 5, 4], [0, 1, 5]] },
  globe: { v: [[0, -1.2, 0], [0, 1.2, 0], [1.2, 0, 0], [-1.2, 0, 0], [0, 0, 1.2], [0, 0, -1.2], [0.7, -0.7, 0.7], [-0.7, -0.7, 0.7], [0.7, 0.7, 0.7], [-0.7, 0.7, 0.7]], f: [[0, 6, 2], [0, 4, 6], [6, 4, 2], [0, 7, 4], [0, 3, 7], [7, 3, 4], [1, 2, 8], [1, 8, 4], [8, 2, 4], [1, 4, 9], [1, 9, 3], [9, 4, 3], [0, 2, 5], [0, 5, 3], [1, 5, 2], [1, 3, 5]] },
};

function lowpoly3d(c: Ctx, s: PresetSlots<'lowpoly_3d'>): Part {
  const { W, H, K, D, bg, fg, accent } = c;
  const shape = SHAPES[s.shape ?? 'gem'];
  const fsT = fit(s.title, W * 0.84, H * 0.12, 96 * K, 0.62, 1.05);
  const fsS = s.subtitle ? fit(s.subtitle, W * 0.8, H * 0.08, 52 * K, 0.55, 1.2) : 0;
  const [ar, ag, ab] = rgb(accent) ?? [124, 108, 240];
  const [br, bgc, bb] = rgb(bg) ?? [20, 20, 26];
  return {
    css: `
  #cv{left:0;top:0}
  #lt{left:7%;right:7%;bottom:${(H * 0.2).toFixed(0)}px;font-size:${fsT}px;font-weight:900;line-height:1.05;text-transform:uppercase;letter-spacing:.06em;color:${fg};text-shadow:${Math.round(5 * K)}px ${Math.round(5 * K)}px 0 ${accent}}
  #ls{left:7%;right:7%;bottom:${(H * 0.13).toFixed(0)}px;font-size:${fsS}px;font-weight:700;color:${rgba(fg, 0.85)}}`,
    body: `<canvas id="cv" class="abs" width="${W}" height="${H}"></canvas>
<div id="lt" class="abs">${esc(s.title)}</div>${s.subtitle ? `<div id="ls" class="abs">${esc(s.subtitle)}</div>` : ''}`,
    js: `
var V = ${JSON.stringify(shape.v)}, F = ${JSON.stringify(shape.f)}, W = ${W}, H = ${H}, K = ${K.toFixed(3)};
var ctx = $('cv').getContext('2d'), TT = ${JSON.stringify(s.title)}, TS = ${JSON.stringify(s.subtitle ?? '')};
var AC = [${ar}, ${ag}, ${ab}], BG = [${br}, ${bgc}, ${bb}];
function rgbS(c, k) { return 'rgb(' + Math.round(c[0] * k) + ',' + Math.round(c[1] * k) + ',' + Math.round(c[2] * k) + ')'; }
function grid(t) {
  ctx.strokeStyle = rgbS(AC, 0.55); ctx.lineWidth = Math.max(1, 2 * K);
  var hy = H * 0.62;
  for (var i = -10; i <= 10; i++) { ctx.beginPath(); ctx.moveTo(W / 2 + i * W * 0.02, hy); ctx.lineTo(W / 2 + i * W * 0.22, H); ctx.stroke(); }
  for (var j = 0; j < 9; j++) { var f = ((j + (t * 0.8) % 1) / 9); var y = hy + (H - hy) * f * f; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
}
function draw(t) {
  var g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, rgbS(BG, 1)); g.addColorStop(0.62, rgbS(AC, 0.35)); g.addColorStop(1, rgbS(BG, 0.6));
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  grid(t);
  var ry = t * 0.9, rx = 0.35 + Math.sin(t * 0.6) * 0.12, cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
  var S = Math.min(W, H) * 0.22, ox = W / 2, oy = H * 0.36 + Math.sin(t * 1.4) * 10 * K;
  var P = V.map(function (v) { var x = v[0] * cy + v[2] * sy, z = -v[0] * sy + v[2] * cy, y = v[1] * cx - z * sx; z = v[1] * sx + z * cx; var k = 4 / (4 + z); return [ox + x * S * k, oy + y * S * k, z, x, y]; });
  var R = V.map(function (v) { var x = v[0] * cy + v[2] * sy, z = -v[0] * sy + v[2] * cy, y = v[1] * cx - z * sx; z = v[1] * sx + z * cx; return [x, y, z]; });
  var order = F.map(function (f, i) { var z = 0; for (var k = 0; k < f.length; k++) z += P[f[k]][2]; return [z / f.length, i]; }).sort(function (a, b) { return b[0] - a[0]; });
  for (var o = 0; o < order.length; o++) {
    var f = F[order[o][1]], a = R[f[0]], b = R[f[1]], c = R[f[2]];
    var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    if (nz / nl > 0.05) continue;
    var shade = 0.35 + 0.65 * Math.max(0, (-nx * 0.4 - ny * 0.6 - nz * 0.7) / nl);
    ctx.fillStyle = rgbS(AC, Math.min(1.25, shade)); ctx.strokeStyle = rgbS(AC, 0.25); ctx.lineWidth = Math.max(1, 1.5 * K);
    ctx.beginPath(); ctx.moveTo(P[f[0]][0], P[f[0]][1]); for (var k = 1; k < f.length; k++) ctx.lineTo(P[f[k]][0], P[f[k]][1]); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  var n = Math.max(1, Math.ceil(TT.length * cl((t + 0.3) / Math.max(0.6, ${(D * 0.45).toFixed(2)})))); $('lt').textContent = TT.slice(0, n);
  var ls = $('ls'); if (ls) { var m = Math.ceil(TS.length * cl((t - 0.5) / Math.max(0.6, ${(D * 0.4).toFixed(2)}))); ls.textContent = TS.slice(0, m); }
}`,
  };
}

const BUILDERS: { [P in PresetId]: (c: Ctx, s: PresetSlots<P>) => Part } = { hook, kinetic, list_item: listItem, stat, compare, chat, quote, sketch, comic_panel: comicPanel, lowpoly_3d: lowpoly3d };

// ───────────────────────── build + grounding ─────────────────────────

const digits = (s: string) => s.replace(/(\d),(?=\d{3}\b)/g, '$1');

/** Facts in slots must come from the scene's own text: a stat's number has to be said or shown. */
export function groundingProblems(preset: PresetId, slots: unknown, i: MotionInput): string[] {
  if (preset !== 'stat') return [];
  const v = (slots as PresetSlots<'stat'>).value;
  const source = digits(`${i.caption} ${i.narration}`);
  const forms = [String(v), String(Math.abs(v)), Math.abs(v).toFixed(0)];
  return forms.some((f) => new RegExp(`(^|[^\\d.])${f.replace('.', '\\.')}(?![\\d])`).test(source))
    ? []
    : [`stat.value ${v} does not appear in the caption or narration; use a number from the scene or another preset`];
}

export type PresetBuild = { ok: true; html: string } | { ok: false; problems: string[] };

/** Validates the slots and renders the preset's HTML (problems are phrased for the writer's repair prompt). */
export function buildPreset(preset: PresetId, slots: unknown, i: MotionInput): PresetBuild {
  const parsed = PRESET_SLOTS[preset].safeParse(slots);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((x) => `Preset "${preset}" slot ${x.path.join('.') || '(root)'}: ${x.message}`) };
  }
  const grounding = groundingProblems(preset, parsed.data, i);
  if (grounding.length) return { ok: false, problems: grounding };
  const W = i.width, H = i.height;
  const accent = i.palette.accent;
  const c: Ctx = { i, W, H, K: Math.min(W, H) / 1080, D: Math.max(0.5, i.durationS), bg: i.palette.bg, fg: i.palette.fg, accent, onAccent: onColor(accent) };
  const build = BUILDERS[preset] as (c: Ctx, s: unknown) => Part;
  return { ok: true, html: shell(c, preset, build(c, parsed.data)) };
}

// ───────────────────────── offline choice (simulated writer) ─────────────────────────

const clip = (s: string, n: number) => {
  const t = s.trim().replace(/\s+/g, ' ');
  if (t.length <= n) return t;
  const cut = t.slice(0, n + 1).replace(/\s+\S*$/, '');
  return (cut || t.slice(0, n)).replace(/[,;:–—-]+$/, '');
};
const sentences = (s: string) => s.split(/(?<=[.!?…])\s+/).map((x) => x.trim()).filter(Boolean);

/** A preset named in the team's change request ("make it a chat", "use the stat preset") wins. */
function requested(instructions: string | null): PresetId | null {
  const s = (instructions ?? '').toLowerCase();
  if (!s) return null;
  const rules: [PresetId, RegExp][] = [
    ['hook', /\bhook\b/], ['kinetic', /\bkinetic\b/], ['list_item', /\b(list|countdown|numbered)\b/], ['stat', /\b(stat|count.?up|number)\b/],
    ['compare', /\b(compare|comparison|split|versus|vs)\b/], ['chat', /\b(chat|message|text(ing)? bubble)/], ['quote', /\bquote\b/], ['sketch', /\b(sketch|chalk|stick.?figure|whiteboard|explainer)\b/],
  ];
  return rules.find(([, re]) => re.test(s))?.[0] ?? null;
}

/**
 * The simulated writer's pick: the scene's own text decides (a number → stat, "#3"/"step 3" → list item, versus/
 * before-after → compare, a question → chat, quoted words → quote, scene 1 → hook), else kinetic or sketch by seed.
 * Presets that cannot be filled from the text are skipped; hook is the last resort.
 */
export function choosePreset(i: MotionInput, seedHash: number): { preset: PresetId; slots: unknown } {
  const cap = i.caption.trim();
  const nar = i.narration.trim();
  const both = `${cap} ${nar}`;
  const firstSentence = clip(sentences(nar)[0] ?? cap, 90);

  const fills: { [P in PresetId]: () => PresetSlots<P> | null } = {
    hook: () => ({ headline: clip(cap, 48) }),
    kinetic: () => {
      const ws = clip(cap, 84).split(/\s+/);
      const lines: string[] = [];
      for (const w of ws) {
        const last = lines[lines.length - 1];
        if (last && `${last} ${w}`.length <= 16) lines[lines.length - 1] = `${last} ${w}`;
        else if (lines.length < 3) lines.push(clip(w, 28));
      }
      const emphasis = [...ws].sort((a, b) => b.replace(/\W/g, '').length - a.replace(/\W/g, '').length)[0]?.replace(/[^\p{L}\p{N}'-]/gu, '');
      return { lines, ...(emphasis && lines.join(' ').includes(emphasis) ? { emphasis } : {}) };
    },
    list_item: () => {
      const m = both.match(/(?:#|\b(?:step|tip|number|no\.?|rule|reason|mistake|day)\s*)(\d{1,2})\b/i) ?? cap.match(/^(\d{1,2})[.):]\s/);
      if (!m) return null;
      const label = /^(?:#|(?:step|tip|number|no\.?|rule|reason|mistake|day)\s*)?\d{1,2}\b[\s.):-]*/i;
      const title = clip(cap.replace(label, '') || cap, 44);
      // The detail is a real sentence of the narration, not just the "Tip 2." label or the title again.
      const detail = sentences(nar).map((x) => x.replace(label, '').trim()).find((x) => x.length > 12 && norm(x) !== norm(title));
      return { number: Number(m[1]), title: title.charAt(0).toUpperCase() + title.slice(1), ...(detail ? { detail: clip(detail, 90) } : {}) };
    },
    stat: () => {
      const src = digits(both);
      const m = src.match(/(\$|₹|€|£)?\s?(\d+(?:\.\d+)?)\s?(%|x\b|k\b|m\b)?/i);
      if (!m || (!m[1] && !m[3] && Number(m[2]) < 10)) return null; // "3 tips" is a list, not a stat
      const label = clip(cap.replace(m[0].trim(), '').replace(/\s+/g, ' ').trim() || firstSentence, 56) || clip(cap, 56);
      return { value: Number(m[2]), ...(m[1] ? { prefix: m[1] } : {}), ...(m[3] ? { suffix: m[3].toLowerCase() === 'x' ? 'x' : m[3].toUpperCase() === 'K' || m[3].toUpperCase() === 'M' ? m[3].toUpperCase() : '%' } : {}), label };
    },
    compare: () => {
      const side = (x: string) => clip(x.replace(/^[\s,:-]+|[.,;\s]+$/g, ''), 64);
      const ok = (x: RegExpMatchArray | null) => !!x && side(x[1]!).length > 3 && side(x[2]!).length > 3;
      // Narration first (the caption is often just "Myth vs fact"), then the caption.
      for (const src of [nar, cap]) {
        const mf = src.match(/\bmyth\b(.*?)\bfact\b(.*)$/i);
        if (ok(mf)) return { leftLabel: 'Myth', leftText: side(mf![1]!), rightLabel: 'Fact', rightText: side(mf![2]!) };
        const ba = src.match(/\bbefore\b(.*?)\bafter\b(.*)$/i);
        if (ok(ba)) return { leftLabel: 'Before', leftText: side(ba![1]!), rightLabel: 'After', rightText: side(ba![2]!) };
        const m = src.match(/^(.*?)\b(?:vs\.?|versus|instead of)\s(.*)$/i);
        if (ok(m)) return { leftLabel: 'Instead of', leftText: side(m![1]!), rightLabel: 'Do this', rightText: side(m![2]!) };
      }
      return null;
    },
    chat: () => {
      const q = [cap, ...sentences(nar)].find((x) => x.endsWith('?'));
      if (!q) return null;
      const reply = sentences(nar).find((x) => !x.endsWith('?'));
      return reply ? { messages: [{ from: 'them', text: clip(q, 90) }, { from: 'me', text: clip(reply, 90) }] } : null;
    },
    quote: () => {
      const m = both.match(/[“"]([^”"]{8,150})[”"]/);
      return m ? { quote: clip(m[1]!, 150) } : null;
    },
    sketch: () => {
      const pts = sentences(nar).slice(0, 3).map((x) => clip(x.replace(/[.!…]+$/, ''), 44)).filter((x) => x.length > 2);
      return pts.length ? { title: clip(cap, 32), points: pts } : null;
    },
    comic_panel: () => {
      const panels = sentences(nar).slice(0, 3).map((x) => clip(x, 70)).filter((x) => x.length > 2);
      return panels.length ? { ...(cap ? { title: clip(cap, 32) } : {}), panels } : { panels: [clip(cap || i.brandName, 70)] };
    },
    lowpoly_3d: () => {
      const shapes = ['gem', 'mountain', 'globe', 'cube'] as const;
      const sub = sentences(nar)[0];
      return { title: clip(cap || i.brandName, 40), ...(sub ? { subtitle: clip(sub, 60) } : {}), shape: shapes[seedHash % shapes.length]! };
    },
  };
  const tryFill = (p: PresetId) => {
    const s = fills[p]();
    return s && PRESET_SLOTS[p].safeParse(s).success && !groundingProblems(p, s, i).length ? { preset: p, slots: s } : null;
  };

  const asked = requested(i.instructions);
  // docs/27 phase D: with an approved look, content-led presets it never uses are skipped, and the free choice follows
  // its mix (a seeded weighted pick, then the rest by weight).
  const w = i.look?.presets;
  const weighted = !!w && Object.values(w).some((x) => (x ?? 0) > 0);
  const used = (p: PresetId) => !weighted || ((w as Partial<Record<PresetId, number>>)[p] ?? 0) > 0;
  const content = (['list_item', 'stat', 'compare', 'chat', 'quote'] as PresetId[]).filter(used);
  const free: PresetId[] = weighted ? weightedOrder(w!, seedHash) : ((seedHash % 2 ? ['sketch', 'kinetic'] : ['kinetic', 'sketch']) as PresetId[]);
  const order: PresetId[] = [
    ...(asked ? [asked] : []),
    ...(i.sceneNo === 1 && used('hook') ? (['hook'] as PresetId[]) : []),
    ...content,
    ...free,
    ...(weighted ? (['kinetic', 'sketch'] as PresetId[]) : []),
  ];
  // docs/29 V10: a project template narrows the choice to its presets (it always keeps one that fits any scene).
  const allowed = i.allowedPresets?.length ? new Set(i.allowedPresets) : null;
  const ok = (p: PresetId) => !allowed || allowed.has(p);
  // docs/34: a style kit is tried first when the video's style allows it; otherwise kits are never chosen.
  const kits = allowed ? KIT_PRESET_IDS.filter((p) => allowed.has(p)) : [];
  for (const p of [...kits, ...order, ...(allowed ? [...allowed] : [])].filter(ok)) {
    const got = tryFill(p);
    if (got) return got;
  }
  if (allowed && !allowed.has('hook')) return allowed.has('kinetic') ? { preset: 'kinetic', slots: { lines: [clip(cap || i.brandName, 28)] } } : { preset: 'sketch', slots: { title: clip(cap || i.brandName, 32), points: [clip(cap || i.brandName, 44)] } };
  return { preset: 'hook', slots: { headline: clip(cap || i.brandName, 48) } };
}

/** Presets by a seeded weighted pick first, then the rest by weight (zero weights left out). */
export function weightedOrder(w: Partial<Record<PresetId, number>>, seedHash: number): PresetId[] {
  const ids = (Object.keys(w) as PresetId[]).filter((p) => (w[p] ?? 0) > 0).sort((a, b) => (w[b] ?? 0) - (w[a] ?? 0) || a.localeCompare(b));
  const total = ids.reduce((n, p) => n + (w[p] ?? 0), 0);
  if (!ids.length || total <= 0) return [];
  let u = ((seedHash >>> 0) % 10_000) / 10_000 * total;
  const first = ids.find((p) => (u -= w[p] ?? 0) < 0) ?? ids[0]!;
  return [first, ...ids.filter((p) => p !== first)];
}
