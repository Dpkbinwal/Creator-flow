// Motion HTML writer: Claude Sonnet 5.5 (docs/07 §8.2), structured JSON output.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';

export const MODEL = 'claude-sonnet-5-5';
const client = new Anthropic(); // reads ANTHROPIC_API_KEY

const OutputSchema = z.object({
  html: z.string().min(200),
  duration: z.number().positive(),
  notes: z.string(),
});

const JSON_SCHEMA = {
  type: 'object',
  properties: {
    html: { type: 'string', description: 'The complete single-file HTML document' },
    duration: { type: 'number', description: 'Scene duration in seconds' },
    notes: { type: 'string', description: 'One or two sentences on the animation approach' },
  },
  required: ['html', 'duration', 'notes'],
  additionalProperties: false,
};

const SYSTEM = `You write animated scenes for vertical short-form video as a single self-contained HTML file.
The file is rendered frame by frame by a headless browser and encoded to MP4, so it must follow this contract exactly:

1. One HTML document. All CSS and JS inline. No external URLs of any kind (no CDNs, fonts, images, or libraries). Use system fonts and inline SVG/CSS shapes only.
2. Canvas is exactly 1080x1920 CSS pixels: html and body have margin 0, overflow hidden, and a root stage element of 1080x1920. The background colour comes from the brand kit.
3. Expose a global:
   window.__cf = { duration: <seconds>, fps: 30, seek(t) { ... }, ready: <Promise that resolves when the page is ready> }
4. seek(t) must render the exact frame for time t (seconds) as a pure function of t: it sets styles, transforms, opacity and text directly from t. The same t must always produce the identical frame, regardless of the order seek is called in (the renderer may jump backwards). Do not rely on requestAnimationFrame, setTimeout, CSS transitions, or CSS @keyframes running on their own. If you use the Web Animations API, create animations paused and set currentTime from t.
5. Never use Math.random, Date.now, performance.now or the system clock to drive visuals. If you need variety, derive it deterministically from indices.
6. On-screen text must come only from the provided script lines (exact words; you may split a line into smaller caption chunks, but do not add, change or invent words). Do not add the brand name, numbers, statistics or claims that are not in the script. Decorative shapes have no text.
7. Show each script line as an on-screen caption starting at its given time, styled for mobile readability (large, high contrast, safe area: keep text at least 120px from every edge). Animate the visuals described in the brief in time with the lines.
8. Make it look polished: smooth easing, clear hierarchy, brand colours. Every frame must show visible content (no fully blank frames, including t=0 and the final frame).

Return the HTML in the "html" field, the scene duration in "duration", and a short "notes".`;

function userPrompt(scene, brand) {
  return [
    `Brand kit: ${JSON.stringify(brand)}`,
    `Scene duration: ${scene.duration} seconds (fps 30).`,
    `Script lines with start times (seconds from scene start):`,
    ...scene.lines.map((l) => `- t=${l.t}: "${l.text}"`),
    `Visual brief: ${scene.brief}`,
  ].join('\n');
}

/** One writer turn. `messages` is the running conversation (for the repair turn). */
async function call(messages) {
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // re-run on a fallback model if this one declines
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: JSON_SCHEMA } },
    system: SYSTEM,
    messages,
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error(`writer refused: ${JSON.stringify(msg.stop_details)}`);
  if (msg.stop_reason === 'max_tokens') throw new Error('writer hit max_tokens');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = OutputSchema.parse(JSON.parse(text));
  return { parsed, msg };
}

export async function writeScene(scene, brand) {
  const messages = [{ role: 'user', content: userPrompt(scene, brand) }];
  const { parsed, msg } = await call(messages);
  messages.push({ role: 'assistant', content: msg.content }); // keep full content for the repair turn
  return { ...parsed, messages, usage: [msg.usage] };
}

/** One repair turn: send the validation errors and the 3 probe frames back to the writer. */
export async function repairScene(prev, errors, frames) {
  const content = [
    { type: 'text', text: `The renderer rejected this scene. Fix every problem and return the complete corrected file.\nProblems:\n- ${errors.join('\n- ')}\nThe three probe frames (t=0, middle, end) follow.` },
    ...frames.map((png) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } })),
  ];
  const messages = [...prev.messages, { role: 'user', content }];
  const { parsed, msg } = await call(messages);
  return { ...parsed, messages: [...messages, { role: 'assistant', content: msg.content }], usage: [...prev.usage, msg.usage] };
}

// Sonnet 5.5 list prices, $ per 1M tokens (input, output).
export function costUSD(usages) {
  const inTok = usages.reduce((a, u) => a + (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), 0);
  const outTok = usages.reduce((a, u) => a + (u.output_tokens ?? 0), 0);
  return { inTok, outTok, usd: (inTok * 2 + outTok * 10) / 1e6 };
}
