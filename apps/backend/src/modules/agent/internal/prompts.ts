// docs/38 §3.1 Create chat prompts. Each is a gateway JSON call (no tool use) with a deterministic simulate(), so the
// chat works end to end with AI_SIMULATE=true and in tests. The server validates every answer with Zod and decides
// what may run; the model only proposes.
import { z } from 'zod';
import { AgentEditDraft, AgentPlanDraft, SCRIPT_LANGUAGES, VOICES, type AgentPlanDraft as Draft } from '@cf/shared';

export interface AgentPrompt<I, O> {
  id: string;
  version: string;
  schema: z.ZodType<O>;
  maxOutTokens: number;
  system: string;
  render: (input: I) => string;
  simulate: (input: I) => O;
}

const RULES = 'Answer with a single JSON object only: no prose, no markdown fences. Follow the JSON shape exactly.';
const VOICE_LIST = VOICES.map((v) => `${v.id} (${v.label}, ${v.accent}, ${v.gender})`).join('; ');
const LANGS = SCRIPT_LANGUAGES.map((l) => `${l.id} = ${l.label}`).join(', ');

// ───────────────────────── small text helpers (simulation) ─────────────────────────

const WORD_NUM: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const singular = (w: string) => (/ies$/i.test(w) ? w.replace(/ies$/i, 'y') : /ss$/i.test(w) ? w : w.replace(/s$/i, ''));

export function parseLength(t: string): number | null {
  const s = t.toLowerCase();
  const sec = s.match(/(\d{2,3})\s*(?:-|\s)?\s*(?:s\b|secs?\b|seconds?\b)/);
  if (sec) return Math.min(180, Math.max(15, Number(sec[1])));
  const min = s.match(/(\d)\s*(?:-|\s)?\s*(?:min\b|mins\b|minutes?\b)/);
  if (min) return Math.min(180, Math.max(15, Number(min[1]) * 60));
  return null;
}

const LOOKS: [RegExp, string][] = [
  [/clay/, 'Claymation'], [/anime/, 'Anime'], [/watercolou?r/, 'Watercolour'], [/\b3d\b|pixar/, '3D animated'],
  [/flat|illustrat/, 'Flat illustration'], [/photo|realistic|real-life/, 'Photo-real'], [/cinematic|film/, 'Cinematic'],
  [/retro|vintage/, 'Retro'], [/neon|cyber/, 'Neon'], [/minimal/, 'Minimal'], [/hand[- ]?drawn|sketch/, 'Hand-drawn'],
];
export function parseLook(t: string): string | null {
  const s = t.toLowerCase();
  return LOOKS.find(([re]) => re.test(s))?.[1] ?? null;
}

export function languageIn(t: string): string | null {
  const s = t.toLowerCase();
  return SCRIPT_LANGUAGES.find((l) => new RegExp(`\\b${l.label.toLowerCase()}\\b`).test(s))?.id ?? null;
}

/** A voice for a request: language first, then accent and gender words; null when the text names no voice. */
export function parseVoice(t: string, language: string, current?: string | null): string | null {
  const s = t.toLowerCase();
  const male = /\b(male|man|men|deep|masculine|guy)\b/.test(s);
  const female = /\b(female|woman|women|feminine|girl)\b/.test(s);
  if (language === 'hi') return male ? 'hm_omega' : 'hf_alpha';
  if (language !== 'en') return male ? 'cloud_m' : 'cloud_f';
  if (/brit|uk\b|english accent/.test(s)) return male ? 'bm_george' : 'bf_emma';
  if (male) return 'am_michael';
  if (female) return 'af_heart';
  if (/\bvoice\b/.test(s) && current) {
    // "another voice" with nothing else: the other gender of the current voice.
    const cur = VOICES.find((v) => v.id === current);
    return cur?.gender === 'male' ? 'af_heart' : 'am_michael';
  }
  return null;
}

function parsePlatforms(t: string): Draft['platforms'] {
  const s = t.toLowerCase();
  const out: Draft['platforms'] = [];
  if (/instagram|\breels?\b|\binsta\b/.test(s)) out.push('instagram');
  if (/youtube|\bshorts?\b/.test(s)) out.push('youtube');
  if (/facebook|\bfb\b/.test(s)) out.push('facebook');
  if (/threads/.test(s)) out.push('threads');
  return out;
}

/** "3 AI tools every café should use" → { n: 3, noun: 'AI tools', audience: 'café' }. */
function parseList(t: string): { n: number; noun: string; audience: string | null } | null {
  const re = /\b(\d|two|three|four|five|six|seven)\s+(?!-?\s*(?:s\b|sec|second|min))([a-z][\w'’-]*(?:\s+(?!every\b|for\b|that\b|to\b|you\b|in\b|on\b|should\b)[a-z][\w'’-]*){0,2})/gi;
  for (const m of t.matchAll(re)) {
    const n = WORD_NUM[m[1]!.toLowerCase()] ?? Number(m[1]);
    if (n < 2 || n > 7) continue;
    const noun = m[2]!.trim();
    const aud = t.slice((m.index ?? 0) + m[0].length).match(/^\s*(?:that\s+)?(?:every|for(?:\s+an?)?|each)\s+([\p{L}][\p{L}\s'’-]{1,30}?)(?=\s+(?:should|could|can|must|needs?|uses?|will)\b|[,.;:!?]|$)/iu);
    return { n, noun, audience: aud ? aud[1]!.trim() : null };
  }
  return null;
}

const firstSentence = (t: string) => (t.split(/(?<=[.!?])\s+/)[0] ?? t).trim();

// ───────────────────────── plan writer ─────────────────────────

export interface PlanInput {
  prompt: string;
  /** "Change the plan": what the person asked to change, with the plan it changes. */
  feedback: string | null;
  previous: Draft | null;
  clientName: string | null;
  tone: string | null;
  language: string;
  defaultVoice: string;
  defaultSeconds: number;
  seed: string;
}

export const planPrompt: AgentPrompt<PlanInput, Draft> = {
  id: 'agent-plan',
  version: 'agent-plan@1',
  schema: AgentPlanDraft,
  maxOutTokens: 1600,
  system: [
    'You plan short social videos (Reels, Shorts, TikTok) for a video studio. From the request, write a plan the person approves before anything is made.',
    'Write 3 to 8 outline lines: line 1 is the spoken hook (under 3 seconds), the last line is the call to action. Each line is what the voice says in that scene, plus a short on-screen caption (max 60 characters).',
    'Keep the total narration speakable in lengthSeconds (about 2.5 words per second in English).',
    `voice must be one of: ${VOICE_LIST}. language is one of: ${LANGS}.`,
    'look is a short visual style ("Claymation", "Photo-real", "Flat illustration"). platforms from: instagram, youtube, facebook, threads (empty = the client default).',
    'When a previous plan and a change request are given, return the whole plan with that change applied and everything else kept.',
    RULES,
    'Shape: {"title","topic","lengthSeconds","look","voice","language","platforms":[],"lines":[{"text","caption"}],"note"}',
  ].join('\n'),
  render: (i) => JSON.stringify({ request: i.prompt, client: i.clientName, brandTone: i.tone, defaultLanguage: i.language, defaultVoice: i.defaultVoice, defaultSeconds: i.defaultSeconds, previousPlan: i.previous, change: i.feedback }),
  simulate: (i) => simulatePlan(i),
};

function simulatePlan(i: PlanInput): Draft {
  const ask = i.feedback ?? i.prompt;
  const all = `${i.prompt} ${i.feedback ?? ''}`;
  const prev = i.previous;
  const language = languageIn(ask) ?? (prev?.language ?? languageIn(i.prompt) ?? i.language);
  const lengthSeconds = parseLength(ask) ?? prev?.lengthSeconds ?? parseLength(i.prompt) ?? (i.defaultSeconds <= 60 ? Math.max(15, i.defaultSeconds) : 30);
  const look = parseLook(ask) ?? prev?.look ?? 'Clean cinematic';
  const voice = parseVoice(ask, language, prev?.voice) ?? (prev && prev.language === language ? prev.voice : null) ?? (language === i.language ? i.defaultVoice : parseVoice('', language) ?? i.defaultVoice);
  const platforms = parsePlatforms(ask).length ? parsePlatforms(ask) : prev?.platforms ?? parsePlatforms(all);
  let lines = prev?.lines;
  const list = parseList(i.feedback && /\b(add|more|another|\d+\s+\w+)\b/i.test(i.feedback) ? i.feedback : '') ?? (prev ? null : parseList(i.prompt));
  if (!lines || list) {
    const topic = firstSentence(i.prompt).replace(/^(make|create|give me|i want|i need)\s+(me\s+)?(an?\s+)?/i, '');
    if (list) {
      const noun = singular(list.noun.split(/\s+/).pop()!);
      const label = list.noun.split(/\s+/).slice(0, -1).concat(noun).join(' ');
      const who = list.audience ?? 'you';
      lines = [
        { text: `${cap(who === 'you' ? 'You' : `Every ${who}`)} is losing hours a week to work these ${list.n} ${list.noun} can do.`, caption: clip(`${list.n} ${list.noun} you need`, 60) },
        ...Array.from({ length: list.n }, (_, k) => ({ text: `${cap(label)} ${k + 1}: what it does, and the one job it takes off your plate.`, caption: clip(`${cap(label)} ${k + 1}`, 60) })),
        { text: 'Save this for Monday, and follow for more.', caption: 'Save this for Monday' },
      ];
    } else {
      const subject = clip(topic.replace(/[.!?]+$/, ''), 80);
      lines = [
        { text: `Here is what nobody tells you about ${subject.toLowerCase()}.`, caption: clip(cap(subject), 60) },
        { text: 'First, the problem most people get wrong from day one.', caption: 'The problem' },
        { text: 'Then the simple fix that takes less than a minute.', caption: 'The fix' },
        { text: 'And the result you will see by the end of the week.', caption: 'The result' },
        { text: 'Save this, and follow for more.', caption: 'Save this' },
      ];
    }
  }
  if (i.feedback && /\b(shorter|tighter|fewer|less)\b/i.test(i.feedback) && lines.length > 3) lines = [...lines.slice(0, -2), lines[lines.length - 1]!];
  const hookChange = i.feedback?.match(/hook\s*(?:to|:|=)\s*["“]?([^"”]{3,200})["”]?/i);
  if (hookChange) lines = [{ text: hookChange[1]!.trim(), caption: clip(hookChange[1]!.trim(), 60) }, ...lines.slice(1)];
  const list0 = parseList(i.prompt);
  const title = prev?.title ?? clip(cap(list0 ? `${list0.n} ${list0.noun}${list0.audience ? ` for every ${list0.audience}` : ''}` : firstSentence(i.prompt).replace(/[.!?]+$/, '')), 80);
  const topic = prev?.topic ?? clip(firstSentence(i.prompt), 300);
  const changed = i.feedback ? `Updated the plan: ${clip(i.feedback, 120)}` : undefined;
  return {
    title: title.length >= 3 ? title : 'New video', topic: topic.length >= 3 ? topic : title, lengthSeconds, look, voice, language: language as Draft['language'], platforms, lines,
    ...(changed ? { note: changed } : {}),
  };
}

// ───────────────────────── edit planner ─────────────────────────

export interface EditInput {
  text: string;
  sceneCount: number;
  captions: string[];
  voice: string;
  language: string;
  seed: string;
}

export const editPrompt: AgentPrompt<EditInput, AgentEditDraft> = {
  id: 'agent-edit',
  version: 'agent-edit@1',
  schema: AgentEditDraft,
  maxOutTokens: 600,
  system: [
    'You turn a change request about a finished short video into ONE operation, choosing the smallest change that does it.',
    'Operations: regenerate_scene (remake scene sceneNo\'s picture and clip, guidance says how), restyle_scene (same, for a new visual style), revoice (new voice and/or language: voice, language), trim_hook (shorter opening line), rerender (render again, e.g. brand logo on the end card), regenerate (rework the whole storyboard with guidance), new_video (a different video: prompt).',
    'Use admin_only for budgets, limits, social accounts, billing or the team (the chat cannot change those). Use none for questions; answer in reply.',
    `Voices: ${VOICE_LIST}. Languages: ${LANGS}.`,
    'reply is one or two plain sentences saying what will change and what stays the same.',
    RULES,
    'Shape: {"op","sceneNo","guidance","voice","language","prompt","reply"} (omit fields that do not apply).',
  ].join('\n'),
  render: (i) => JSON.stringify({ request: i.text, scenes: i.captions.map((c, k) => `${k + 1}. ${c}`), voice: i.voice, language: i.language }),
  simulate: (i) => simulateEdit(i),
};

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8 };

function sceneIn(t: string, count: number): number | null {
  const m = t.match(/\bscene\s*#?\s*(\d{1,2})\b/) ?? t.match(/\b(?:shot|clip)\s*#?\s*(\d{1,2})\b/);
  if (m) return Number(m[1]);
  const o = t.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|last)\s+(?:scene|shot|clip)\b/);
  if (o) return o[1] === 'last' ? count : ORDINALS[o[1]!]!;
  return null;
}

function simulateEdit(i: EditInput): AgentEditDraft {
  const t = i.text.toLowerCase();
  if (/\b(budget|spend(ing)? limit|regeneration limit|raise .*limit|connect .*account|disconnect|api key|invite|billing|plan limit|team member)\b/.test(t)) {
    return { op: 'admin_only', reply: 'Budgets, limits, social accounts, billing and the team are changed in Settings by a workspace admin, not from this chat.' };
  }
  if (/\b(new|another|different|second)\s+(video|reel|short)\b/.test(t)) {
    return { op: 'new_video', prompt: i.text.slice(0, 2000), reply: 'That is a new video. I will start a fresh plan for it; this one stays as it is.' };
  }
  const scene = sceneIn(t, i.sceneCount);
  if (scene) {
    const light = t.match(/\b(brighter|lighter|daylight|sunny|darker|moodier|night|warmer|cooler)\b/);
    if (light) {
      const g = /dark|mood|night/.test(light[1]!) ? 'Darker, moodier light with deeper shadows' : /warm/.test(light[1]!) ? 'Warmer colours and golden light' : /cool/.test(light[1]!) ? 'Cooler, bluer colours' : 'Brighter: daylight look, lifted shadows, airy colours';
      return { op: 'regenerate_scene', sceneNo: scene, guidance: g, reply: `I will remake scene ${scene}'s picture with this look: ${g.toLowerCase()}. The other scenes stay untouched.` };
    }
    const look = parseLook(t);
    if (look || /\b(style|look|cartoon|colou?rs?)\b/.test(t)) {
      return { op: 'restyle_scene', sceneNo: scene, guidance: clip(i.text, 500), reply: `I will restyle scene ${scene}${look ? ` in a ${look.toLowerCase()} look` : ''}. The other scenes stay untouched.` };
    }
    return { op: 'regenerate_scene', sceneNo: scene, guidance: clip(i.text, 500), reply: `I will remake scene ${scene} with your note. The other scenes stay untouched.` };
  }
  if (/\b(shorter|faster|tighter|quicker|trim|cut)\b.*\b(intro|hook|start|opening|beginning)\b|\b(intro|hook|opening|beginning)\b.*\b(shorter|faster|tighter|quicker)\b/.test(t)) {
    return { op: 'trim_hook', reply: 'I will shorten the opening line, then re-voice and re-render. The pictures stay the same.' };
  }
  const language = languageIn(t);
  if ((language && language !== i.language) || /\b(voice|accent|narrat\w*|speaker|male|female)\b/.test(t)) {
    const lang = language ?? i.language;
    const voice = parseVoice(t, lang, i.voice) ?? i.voice;
    const langLabel = SCRIPT_LANGUAGES.find((l) => l.id === lang)?.label ?? lang;
    return {
      op: 'revoice', voice, ...(lang !== i.language ? { language: lang as AgentEditDraft['language'] } : {}),
      reply: lang !== i.language ? `I will re-voice all lines in ${langLabel}, re-time the captions and re-render. The pictures are unchanged.` : 'I will re-voice the video with the new voice and re-render. The pictures are unchanged.',
    };
  }
  if (/\b(logo|end card|endcard|outro|end screen)\b/.test(t)) {
    return { op: 'rerender', guidance: 'Brand logo on the end card', reply: 'I will re-render with the brand kit logo on the end card. Nothing else is regenerated.' };
  }
  return { op: 'regenerate', guidance: clip(i.text, 500), reply: 'I will rework the storyboard with your note, then remake the scenes and render again.' };
}

// ───────────────────────── translator (revoice in another language) ─────────────────────────

export interface TranslateInput { to: string; title: string; hook: string; body: string; cta: string; scenes: { text: string; caption: string }[] }
const TranslateOut = z.object({
  title: z.string().trim().min(3).max(120), hook: z.string().trim().min(3).max(200), body: z.string().trim().min(10).max(4000), cta: z.string().trim().min(3).max(200),
  scenes: z.array(z.object({ text: z.string().trim().min(1).max(600), caption: z.string().trim().min(1).max(60) })).min(3).max(20),
});
export type TranslateOut = z.infer<typeof TranslateOut>;

export const translatePrompt: AgentPrompt<TranslateInput, TranslateOut> = {
  id: 'agent-translate',
  version: 'agent-translate@1',
  schema: TranslateOut,
  maxOutTokens: 2400,
  system: [
    'Translate a short video script into the target language for a voice-over. Keep the meaning, keep each scene line about as long when spoken, keep captions under 60 characters.',
    'Return the same number of scenes in the same order.',
    RULES,
    'Shape: {"title","hook","body","cta","scenes":[{"text","caption"}]}',
  ].join('\n'),
  render: (i) => JSON.stringify(i),
  // Simulation cannot translate: the lines are kept as they are (the voice engine still speaks the new language's voice).
  simulate: (i) => ({ title: i.title, hook: i.hook, body: i.body, cta: i.cta, scenes: i.scenes }),
};
