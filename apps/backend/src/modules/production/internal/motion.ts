// Motion HTML writer (docs/07 §8): the prompt given to the writer model, the output schema, and a deterministic
// simulated writer used until real keys exist. The simulator writes genuine, contract-compliant animated HTML
// (one WAAPI timeline, window.__cf.seek(t)), so validation, rendering and preview all run for real.
import { createHash } from 'crypto';
import { z } from 'zod';

export const MotionOutput = z.object({
  html: z.string().min(200).max(400_000),
  duration: z.number().positive().max(60),
  notes: z.string().max(2000).optional(),
});
export type MotionOutput = z.infer<typeof MotionOutput>;

export interface MotionInput {
  sceneNo: number; caption: string; narration: string; durationS: number; width: number; height: number;
  palette: { bg: string; fg: string; accent: string }; style: string; brandName: string;
  words: { w: string; s: number; e: number }[]; // timings relative to the scene start (seconds)
  instructions: string | null; seed: string;
  /** FR-WS-02: the brand font family; the page gets it inlined, the writer only names it. */
  font?: string | null;
}
export type MotionFault = 'network' | 'no_cf' | 'loop' | 'blank';

export const MOTION_PROMPT_VERSION = 'motion@1';
export const motionSystem = [
  'You write ONE self-contained animated HTML file for a vertical short-video scene, following this contract exactly:',
  '- All CSS and JS inline. No external URLs, fonts, images or network requests of any kind.',
  '- Canvas is exactly the given width × height; background is the brand background colour.',
  '- All motion sits on one timeline (Web Animations API or GSAP), fully controllable by seeking.',
  '- Expose window.__cf = { duration: <seconds>, fps: 30, seek(t) { render the exact frame at time t }, ready: Promise }.',
  '- Math.random, Date.now and performance.now must not drive visuals.',
  '- Text comes only from the given caption and narration; no invented claims.',
  'Answer with JSON only: {"html": "...", "duration": <seconds>, "notes": "..."}.',
].join('\n');

export function motionUser(i: MotionInput) {
  return [
    `Scene ${i.sceneNo}, ${i.durationS.toFixed(2)} s, ${i.width}×${i.height} @ 30 fps.`,
    `Brand: ${i.brandName}. Colours: background ${i.palette.bg}, text ${i.palette.fg}, accent ${i.palette.accent}. Style: ${i.style}.`,
    ...(i.font ? [`Brand font: "${i.font}". It is added to the page for you: set font-family "${i.font}" on all text and do not load any font.`] : []),
    `On-screen caption: ${i.caption}`,
    `Narration (spoken during this scene, word timings in seconds from the scene start):`,
    i.words.map((w) => `${w.w}@${w.s.toFixed(2)}`).join(' ') || i.narration,
    i.instructions ? `Changes requested by the team: ${i.instructions}` : '',
  ].filter(Boolean).join('\n');
}

export const motionRepairUser = (original: string, problems: string[]) =>
  `${original}\n\nYour previous HTML failed the contract checks:\n- ${problems.join('\n- ')}\nReturn a corrected file (JSON only).`;

// ───────────────────────── preview driver ─────────────────────────

/**
 * Appended to a COPY of the scene HTML for the sandboxed preview only (FR-MOT-04): lets the parent page play, pause
 * and scrub through postMessage, and reports the playhead back. The rendered/downloaded HTML is never modified.
 */
const PREVIEW_DRIVER = `<script data-cf-preview>(function(){
var playing=false,t=0,last=null;function cf(){return window.__cf}
function dur(){return (cf()&&+cf().duration)||0}
function post(){try{parent.postMessage({cf:'state',t:t,duration:dur(),playing:playing},'*')}catch(e){}}
function tick(ts){if(!playing)return;if(last===null)last=ts;t+=(ts-last)/1000;last=ts;if(t>=dur()){t=dur();playing=false}if(cf())cf().seek(t);post();if(playing)requestAnimationFrame(tick)}
addEventListener('message',function(e){var m=e.data||{};if(m.cf==='play'){if(t>=dur())t=0;playing=true;last=null;requestAnimationFrame(tick)}else if(m.cf==='pause'){playing=false;post()}else if(m.cf==='seek'){playing=false;t=Math.max(0,Math.min(dur(),+m.t||0));if(cf())cf().seek(t);post()}});
Promise.resolve(cf()&&cf().ready).then(function(){if(cf())cf().seek(0);post()});
})();</script>`;
export const withPreviewDriver = (html: string) => (/<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${PREVIEW_DRIVER}</body>`) : `${html}${PREVIEW_DRIVER}`);

// ───────────────────────── simulated writer ─────────────────────────

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const hash = (s: string) => createHash('sha256').update(s).digest().readUInt32LE(0);

/** A real animated scene: shapes drifting on one timeline, the caption rising in, and narration words lighting up in sync. */
export function simulateMotion(i: MotionInput, fault?: MotionFault): MotionOutput {
  const h = hash(i.seed);
  const layout = h % 3; // three visual layouts so scenes don't all look the same
  const d = Math.max(0.5, i.durationS);
  const ms = Math.round(d * 1000);
  const words = (i.words.length ? i.words : i.narration.split(/\s+/).filter(Boolean).map((w, k, all) => ({ w, s: (k / all.length) * d, e: ((k + 1) / all.length) * d })))
    .map((w) => ({ w: esc(w.w), s: Math.max(0, Math.min(d, w.s)), e: Math.max(0, Math.min(d, w.e)) }));
  const fontPx = Math.round(i.width * 0.072);
  const smallPx = Math.round(i.width * 0.042);
  const blobs = [0, 1, 2, 3].map((k) => {
    const size = Math.round(i.width * (0.35 + ((h >> (k * 3)) % 30) / 100));
    const x = Math.round(((h >> (k * 5)) % 70) * i.width / 100 - size / 3);
    const y = Math.round(((h >> (k * 7)) % 80) * i.height / 100 - size / 3);
    return `<div class="blob" id="b${k}" style="width:${size}px;height:${size}px;left:${x}px;top:${y}px;background:${k % 2 ? i.palette.accent : i.palette.fg};opacity:${k % 2 ? 0.28 : 0.1}"></div>`;
  }).join('');
  const captionTop = layout === 0 ? 0.2 : layout === 1 ? 0.42 : 0.3;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Scene ${i.sceneNo}</title>
<style>
  html,body{margin:0;padding:0;width:${i.width}px;height:${i.height}px;overflow:hidden;background:${i.palette.bg};${fault === 'blank' ? 'visibility:hidden;' : ''}}
  body{font-family:"Segoe UI",Arial,Helvetica,sans-serif;color:${i.palette.fg};position:relative}
  .blob{position:absolute;border-radius:50%;filter:blur(${Math.round(i.width * 0.02)}px)}
  .bar{position:absolute;left:${Math.round(i.width * 0.08)}px;top:${Math.round(i.height * (captionTop - 0.04))}px;width:${Math.round(i.width * 0.18)}px;height:${Math.round(i.width * 0.016)}px;background:${i.palette.accent};border-radius:99px;transform-origin:left center}
  #cap{position:absolute;left:${Math.round(i.width * 0.08)}px;right:${Math.round(i.width * 0.08)}px;top:${Math.round(i.height * captionTop)}px;font-size:${fontPx}px;font-weight:800;line-height:1.08;letter-spacing:-0.01em}
  #words{position:absolute;left:${Math.round(i.width * 0.08)}px;right:${Math.round(i.width * 0.08)}px;bottom:${Math.round(i.height * 0.24)}px;font-size:${smallPx}px;font-weight:600;line-height:1.35}
  #words span{opacity:.28}
  #words span.on{opacity:1;color:${i.palette.accent}}
  #brand{position:absolute;left:${Math.round(i.width * 0.08)}px;top:${Math.round(i.height * 0.06)}px;font-size:${Math.round(smallPx * 0.8)}px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;opacity:.7}
  #num{position:absolute;right:${Math.round(i.width * 0.08)}px;top:${Math.round(i.height * 0.06)}px;font-size:${Math.round(smallPx * 0.8)}px;font-variant-numeric:tabular-nums;opacity:.6}
</style></head>
<body>
${blobs}
<div id="brand">${esc(i.brandName)}</div><div id="num">${String(i.sceneNo).padStart(2, '0')}</div>
<div class="bar" id="bar"></div>
<div id="cap">${esc(i.caption)}</div>
<div id="words">${words.map((w, k) => `<span data-k="${k}">${w.w}</span>`).join(' ')}</div>
<script>
${fault === 'loop' ? 'while (true) {}' : ''}
${fault === 'network' ? "fetch('https://cdn.example.com/track.js').catch(function(){});" : ''}
(function () {
  var D = ${ms};
  var W = ${JSON.stringify(words.map((w) => [Math.round(w.s * 1000), Math.round(w.e * 1000)]))};
  var anims = [];
  function add(el, frames, opts) { var a = el.animate(frames, Object.assign({ duration: D, fill: 'both', easing: 'linear' }, opts)); a.pause(); anims.push(a); }
  for (var k = 0; k < 4; k++) {
    var dx = ((k % 2) ? -1 : 1) * ${Math.round(i.width * 0.06)}, dy = ((k % 3) ? 1 : -1) * ${Math.round(i.height * 0.04)};
    add(document.getElementById('b' + k), [{ transform: 'translate(0,0) scale(1)' }, { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(1.12)' }]);
  }
  add(document.getElementById('bar'), [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: Math.min(700, D), easing: 'ease-out' });
  add(document.getElementById('cap'), [{ opacity: 0, transform: 'translateY(${Math.round(i.height * 0.025)}px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: Math.min(600, D), easing: 'ease-out' });
  var spans = document.querySelectorAll('#words span');
  function seek(t) {
    var ms = Math.max(0, Math.min(D, t * 1000));
    for (var i = 0; i < anims.length; i++) anims[i].currentTime = ms;
    for (var j = 0; j < spans.length; j++) spans[j].className = (W[j] && ms >= W[j][0]) ? 'on' : '';
  }
  seek(0);
  ${fault === 'no_cf' ? '' : `window.__cf = { duration: ${d.toFixed(3)}, fps: 30, seek: seek, ready: Promise.resolve() };`}
})();
</script>
</body></html>`;
  return { html, duration: Number(d.toFixed(3)), notes: `Layout ${layout + 1}: drifting shapes, caption rise, ${words.length} synced narration words.` };
}
