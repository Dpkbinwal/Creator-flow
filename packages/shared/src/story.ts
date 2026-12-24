// docs/37 Story Mode: long (3–12 minute) 16:9 narrated stories. A story is a project with a story bible (characters,
// places) and an outline of chapters; each chapter is one video in that project (≤ 180 s, ≤ 20 scenes), made and
// approved like any other video, and joined into the full story at the end.
import { z } from 'zod';
import { estimateSpeechMs, SCRIPT_LANGUAGE_IDS, VOICES } from './content';
import { MUSIC_TRACK_IDS, type MusicTrack } from './media';

export const STORY_GENRES = ['folk', 'mythology', 'kids', 'mystery', 'history', 'motivation', 'horror', 'adventure', 'romance', 'scifi'] as const;
export type StoryGenre = (typeof STORY_GENRES)[number];
export const STORY_GENRE_LABELS: Record<StoryGenre, string> = {
  folk: 'Folk tale', mythology: 'Mythology', kids: 'Kids bedtime', mystery: 'Mystery', history: 'History', motivation: 'Motivation',
  horror: 'Horror', adventure: 'Adventure', romance: 'Romance', scifi: 'Sci-fi',
};

/** The picture style every scene of the story shares; the storyboard and image prompts carry it. */
export const STORY_STYLES = ['storybook', 'cinematic', 'anime', 'clay', 'ink', 'watercolor'] as const;
export type StoryStyle = (typeof STORY_STYLES)[number];
export const STORY_STYLE_PROMPTS: Record<StoryStyle, string> = {
  storybook: 'Hand-painted storybook illustration, warm gouache textures, soft rim light',
  cinematic: 'Cinematic film still, anamorphic 16:9 framing, natural film grain, motivated lighting',
  anime: 'Hand-drawn anime background art, clean line work, painterly skies',
  clay: 'Claymation miniature set, tactile clay figures, shallow depth of field',
  ink: 'Ink and wash illustration, expressive brush strokes, limited earthy palette',
  watercolor: 'Loose watercolor illustration, paper texture, gentle bleeding colour',
};

/** Where a chapter sits in the story's arc; long-form watch time depends on a re-hook every chapter. */
export const STORY_BEATS = ['hook', 'rising', 'rehook', 'climax', 'cliffhanger', 'resolution'] as const;
export const STORY_TIMES = ['dawn', 'day', 'dusk', 'night'] as const;
export const STORY_SHOTS = ['wide', 'medium', 'close'] as const;
/** still = image + Ken Burns (cheap), motion = animated graphic, hero = an AI video clip (premium). */
export const STORY_KINDS = ['still', 'motion', 'hero'] as const;
export type StoryKind = (typeof STORY_KINDS)[number];
/** docs/37 phase D: the scene mode each kind of line is made in, whatever the project's own mode. */
export const STORY_KIND_MODE: Record<StoryKind, 'cheap' | 'motion' | 'premium'> = { still: 'cheap', motion: 'motion', hero: 'premium' };

/** Chapters are ~90 s: inside every per-video limit (QC 180 s, 20 scenes, voice watchdog) with room to edit. */
export const STORY_CHAPTER_SECONDS = 90;
export const STORY_MIN_MINUTES = 3;
export const STORY_MAX_MINUTES = 12;
export const storyChapterCount = (minutes: number) => Math.min(8, Math.max(2, Math.round((minutes * 60) / STORY_CHAPTER_SECONDS)));

const SpeakerId = z.string().regex(/^(narrator|c\d{1,2})$/, 'narrator or a character id like c1');
const VoiceId = z.string().refine((v) => VOICES.some((x) => x.id === v), 'Unknown voice');

export const StoryCharacter = z.object({
  id: z.string().regex(/^c\d{1,2}$/),
  name: z.string().trim().min(1).max(60),
  role: z.string().trim().min(1).max(120),
  /** The fixed visual description repeated in every scene the character is in (consistency across chapters). */
  look: z.string().trim().min(3).max(400),
  voice: VoiceId.nullable(),
});
export type StoryCharacter = z.infer<typeof StoryCharacter>;

export const StoryPlace = z.object({
  id: z.string().regex(/^p\d{1,2}$/),
  name: z.string().trim().min(1).max(60),
  look: z.string().trim().min(3).max(400),
});
export type StoryPlace = z.infer<typeof StoryPlace>;

export const StoryBible = z.object({
  characters: z.array(StoryCharacter).min(1).max(8),
  places: z.array(StoryPlace).min(1).max(10),
});
export type StoryBible = z.infer<typeof StoryBible>;

export const StoryLine = z.object({
  speaker: SpeakerId,
  text: z.string().trim().min(1).max(600),
  caption: z.string().trim().min(1).max(60),
  place: z.string().regex(/^p\d{1,2}$/).nullable(),
  /** Character ids in the frame. */
  cast: z.array(z.string().regex(/^c\d{1,2}$/)).max(4),
  time: z.enum(STORY_TIMES),
  shot: z.enum(STORY_SHOTS),
  kind: z.enum(STORY_KINDS),
});
export type StoryLine = z.infer<typeof StoryLine>;

export const StoryChapter = z.object({
  chapterNo: z.number().int().min(1).max(8),
  title: z.string().trim().min(3).max(120),
  beat: z.enum(STORY_BEATS),
  summary: z.string().trim().min(1).max(400),
  lines: z.array(StoryLine).min(3).max(20),
  /** docs/37 phase D: the chapter's music bed; null or absent = picked from its beat and the genre (storyMusicFor). */
  music: z.enum(MUSIC_TRACK_IDS).nullable().optional(),
});
export type StoryChapter = z.infer<typeof StoryChapter>;
export type StoryBeat = (typeof STORY_BEATS)[number];

/**
 * docs/37 phase D: the music bed for a chapter's beat. Tension beats (hook, re-hook, cliffhanger) get the suspense
 * bed, the climax the cinematic one, the rest a calm pad; a genre can change that (kids never get suspense).
 */
const BEAT_MUSIC: Record<StoryBeat, MusicTrack> = { hook: 'suspense', rising: 'calm', rehook: 'suspense', climax: 'cinematic', cliffhanger: 'suspense', resolution: 'calm' };
const GENRE_MUSIC: Partial<Record<StoryGenre, Partial<Record<StoryBeat, MusicTrack>>>> = {
  kids: { hook: 'lofi', rising: 'calm', rehook: 'lofi', climax: 'upbeat', cliffhanger: 'lofi', resolution: 'calm' },
  motivation: { hook: 'cinematic', rising: 'calm', rehook: 'upbeat', climax: 'upbeat', cliffhanger: 'cinematic', resolution: 'upbeat' },
  romance: { hook: 'calm', rising: 'lofi', rehook: 'cinematic', climax: 'cinematic', cliffhanger: 'cinematic', resolution: 'calm' },
  history: { hook: 'cinematic', rehook: 'cinematic', cliffhanger: 'cinematic' },
  adventure: { rising: 'upbeat' },
  mystery: { rising: 'suspense' },
  horror: { rising: 'suspense', resolution: 'suspense' },
};
export const storyMusicFor = (beat: StoryBeat, genre: StoryGenre | string): MusicTrack => GENRE_MUSIC[genre as StoryGenre]?.[beat] ?? BEAT_MUSIC[beat];
/** The bed a chapter is made with: its own choice, else the one its beat and the genre suggest. */
export const chapterMusic = (ch: { beat: StoryBeat; music?: MusicTrack | null }, genre: StoryGenre | string): MusicTrack => ch.music ?? storyMusicFor(ch.beat, genre);

/** What the story writer returns (and what a person edits). */
export const StoryDraft = z.object({
  title: z.string().trim().min(3).max(120),
  logline: z.string().trim().min(10).max(300),
  bible: StoryBible,
  chapters: z.array(StoryChapter).min(2).max(8),
});
export type StoryDraft = z.infer<typeof StoryDraft>;

/** Ids used in lines must exist in the bible; chapters are numbered 1..n. Returns problems (empty = fine). */
export function storyProblems(d: Pick<StoryDraft, 'bible' | 'chapters'>, language = 'en'): string[] {
  const chars = new Set(d.bible.characters.map((c) => c.id));
  const places = new Set(d.bible.places.map((p) => p.id));
  const out: string[] = [];
  if (chars.size !== d.bible.characters.length) out.push('Two characters share an id.');
  if (places.size !== d.bible.places.length) out.push('Two places share an id.');
  d.chapters.forEach((ch, k) => {
    if (ch.chapterNo !== k + 1) out.push(`Chapter ${k + 1} is numbered ${ch.chapterNo}.`);
    ch.lines.forEach((l, j) => {
      const at = `Chapter ${ch.chapterNo}, line ${j + 1}`;
      if (l.speaker !== 'narrator' && !chars.has(l.speaker)) out.push(`${at}: speaker ${l.speaker} is not in the story bible.`);
      if (l.place && !places.has(l.place)) out.push(`${at}: place ${l.place} is not in the story bible.`);
      for (const c of l.cast) if (!chars.has(c)) out.push(`${at}: ${c} is not in the story bible.`);
    });
    const ms = chapterSpeechMs(ch, language);
    if (ms > 180_000) out.push(`Chapter ${ch.chapterNo} runs about ${Math.round(ms / 1000)} s; keep each chapter under 180 s.`);
  });
  return out.slice(0, 20);
}

/** docs/37 phase D: the prompt a character's reference picture is drawn from (full figure, plain background, the story's style). */
export const storyRefPrompt = (c: { name: string; look: string }, style: StoryStyle | string) =>
  `Character reference sheet for an illustrated story: ${c.name}, ${c.look.trim()}. ${STORY_STYLE_PROMPTS[style as StoryStyle] ?? style}. Full figure, front view, neutral plain background, even light.`;

export const chapterSpeechMs = (ch: Pick<StoryChapter, 'lines'>, language: string) => estimateSpeechMs(ch.lines.map((l) => l.text).join(' '), language);

// ---------- docs/37 phase D: checks before producing ----------

/** One pre-production check, after what long-form story channels need on YouTube. Never blocks producing. */
export interface StoryCheck { key: 'hook' | 'rehooks' | 'chapters' | 'slideshow' | 'length' | 'disclosure'; label: string; status: 'ok' | 'warn' | 'info'; detail: string }

/**
 * Checks the story as written (the draft on screen, so they update while editing): a hook in the first 15 seconds,
 * re-hooks around 40% and 65% of the runtime, chapters YouTube will show, enough dialogue and movement not to read
 * as a templated slideshow, the length against the target, and whether the pictures need an AI label at upload.
 */
export function storyChecks(d: { chapters: Pick<StoryChapter, 'beat' | 'lines'>[] }, o: { language: string; minutes: number; style: StoryStyle | string }): StoryCheck[] {
  const lens = d.chapters.map((c) => chapterSpeechMs(c, o.language));
  const total = lens.reduce((t, x) => t + x, 0) || 1;
  const starts = lens.map((_, k) => lens.slice(0, k).reduce((t, x) => t + x, 0) / total);
  const lines = d.chapters.flatMap((c) => c.lines);
  const first = d.chapters[0]?.lines[0];
  const firstMs = first ? estimateSpeechMs(first.text, o.language) : 0;
  const tension = (lo: number, hi: number) => d.chapters.some((c, k) => k > 0 && ['rehook', 'climax', 'cliffhanger'].includes(c.beat) && starts[k]! >= lo && starts[k]! <= hi);
  const short = lens.filter((l) => l < YT_MIN_CHAPTER_MS).length;
  const dialogue = lines.filter((l) => l.speaker !== 'narrator').length / Math.max(1, lines.length);
  const moving = lines.filter((l) => l.kind !== 'still').length;
  const target = o.minutes * 60_000;
  const off = Math.abs(total - target) / target;
  const realistic = o.style === 'cinematic';
  const sec = (ms: number) => `${Math.round(ms / 1000)} s`;
  const clock = (ms: number) => storyStamp(ms);
  return [
    {
      key: 'hook', label: 'Hook in the first 15 seconds', status: d.chapters[0]?.beat === 'hook' && firstMs <= 15_000 ? 'ok' : 'warn',
      detail: d.chapters[0]?.beat !== 'hook' ? 'Chapter 1 is not marked as the hook.' : `The opening line runs about ${sec(firstMs)}${firstMs > 15_000 ? '; shorten it so the hook lands sooner' : ''}.`,
    },
    {
      key: 'rehooks', label: 'Re-hooks near 40% and 65%', status: tension(0.3, 0.5) && tension(0.55, 0.8) ? 'ok' : 'warn',
      detail: tension(0.3, 0.5) && tension(0.55, 0.8) ? 'A re-hook, climax or cliffhanger chapter starts in both windows, so viewers have a reason to stay past the middle.'
        : `Missing a re-hook, climax or cliffhanger chapter starting ${!tension(0.3, 0.5) ? 'around 40%' : 'around 65%'} of the runtime (${clock(target * (tension(0.3, 0.5) ? 0.65 : 0.4))}).`,
    },
    {
      key: 'chapters', label: 'YouTube chapters', status: d.chapters.length >= YT_MIN_CHAPTERS && !short ? 'ok' : 'warn',
      detail: d.chapters.length < YT_MIN_CHAPTERS ? `YouTube shows chapters only with ${YT_MIN_CHAPTERS} or more; this story has ${d.chapters.length}.`
        : short ? `${short} chapter${short === 1 ? ' is' : 's are'} under 10 s, so YouTube will not show chapters.` : `${d.chapters.length} chapters, each 10 s or longer.`,
    },
    {
      key: 'slideshow', label: 'Not a slideshow', status: dialogue >= 0.1 && moving >= 3 ? 'ok' : 'warn',
      detail: `${Math.round(dialogue * 100)}% of lines are dialogue and ${moving} scene${moving === 1 ? '' : 's'} move${moving === 1 ? 's' : ''} (motion or hero). YouTube does not monetise repetitive, templated videos; aim for 10%+ dialogue and 3+ moving scenes.`,
    },
    {
      key: 'length', label: `Length ${clock(total)}`, status: off <= 0.25 ? 'ok' : 'info',
      detail: `Target ${o.minutes} min.${off > 0.25 ? ` ${total < target ? 'Shorter' : 'Longer'} than planned by ${Math.round(off * 100)}%.` : ''}`,
    },
    {
      key: 'disclosure', label: 'AI disclosure', status: realistic ? 'warn' : 'info',
      detail: realistic ? 'Cinematic pictures can look real: tick "altered or synthetic content" when you upload to YouTube.' : 'Stylised art: YouTube only asks for a label when AI pictures look real.',
    },
  ];
}

export const CreateStoryBody = z.object({
  clientId: z.string().uuid(),
  idea: z.string().trim().min(10).max(2000),
  genre: z.enum(STORY_GENRES).default('folk'),
  style: z.enum(STORY_STYLES).default('storybook'),
  language: z.enum(SCRIPT_LANGUAGE_IDS).default('en'),
  minutes: z.number().int().min(STORY_MIN_MINUTES).max(STORY_MAX_MINUTES).default(8),
  narratorVoice: VoiceId.optional(),
});
export type CreateStoryBody = z.infer<typeof CreateStoryBody>;

/** A person's edit of the story (bible and/or chapters); sent with If-Match, 412 if someone saved a newer version first. */
export const UpdateStoryBody = z
  .object({
    title: z.string().trim().min(3).max(120).optional(),
    logline: z.string().trim().min(10).max(300).optional(),
    narratorVoice: VoiceId.optional(),
    bible: StoryBible.optional(),
    chapters: z.array(StoryChapter).min(2).max(8).optional(),
  })
  .strict();
export type UpdateStoryBody = z.infer<typeof UpdateStoryBody>;

// ---------- docs/37 phase D: cost estimate, character references, line rewrite ----------

/** Price the story as on screen (unsaved edits included): per chapter, each line's text and kind. Omitted = as saved. */
export const StoryEstimateBody = z.object({
  chapters: z.array(z.object({
    chapterNo: z.number().int().min(1).max(8),
    lines: z.array(z.object({ text: z.string().max(600), kind: z.enum(STORY_KINDS) })).max(20),
  })).max(8).optional(),
}).strict();
export type StoryEstimateBody = z.infer<typeof StoryEstimateBody>;

export interface StoryEstimateLine { node: string; providerId: string | null; costUsd: number; reason?: string; scenes?: number }
export interface StoryChapterEstimate {
  chapterNo: number; seconds: number; scenes: number; hero: number; motion: number; costUsd: number; lines: StoryEstimateLine[];
  /** False when the chapter is approved (it is not counted in `remainingUsd`). */
  toProduce: boolean;
}
export interface StoryEstimate {
  chapters: StoryChapterEstimate[];
  /** Character reference pictures still to draw (once per character and look). */
  references: { missing: number; costUsd: number };
  /** Chapters not approved yet, plus the missing references: what "Produce" would spend. */
  remainingUsd: number;
  /** Every chapter, as if produced from scratch. */
  totalUsd: number;
  simulated: boolean;
  note: string;
  /** Steps no provider can run right now (e.g. hero clips without a video provider): those scenes would wait. */
  warnings: string[];
}

/** A character's reference picture, drawn from their look and reused in every scene they are in. */
export interface StoryCharacterRef {
  characterId: string;
  url: string;
  /** False when the character's look was edited after it was drawn: the next scene draws a new one. */
  current: boolean;
  createdAt: string;
}

/** Rewrite one line with the story writer; the answer goes into the editor unsaved. */
export const StoryRewriteBody = z.object({
  chapterNo: z.number().int().min(1).max(8),
  line: z.number().int().min(0).max(19),
  /** The line as on screen (may differ from the saved one). */
  text: z.string().trim().min(1).max(600).optional(),
  instruction: z.string().trim().max(200).optional(),
}).strict();
export type StoryRewriteBody = z.infer<typeof StoryRewriteBody>;
export interface StoryRewrite { text: string; caption: string; simulated: boolean }

export const STORY_CHAPTER_STATES = ['draft', 'producing', 'in_review', 'approved', 'failed'] as const;
export type StoryChapterState = (typeof STORY_CHAPTER_STATES)[number];

export interface StoryChapterView extends StoryChapter {
  videoId: string | null;
  estSeconds: number;
  state: StoryChapterState;
  runId: string | null;
  runStatus: string | null;
  /** The chapter video was produced from an older version of these lines: run it again to pick up the edit. */
  stale: boolean;
}

export interface StoryView {
  id: string;
  projectId: string;
  clientId: string;
  title: string;
  logline: string;
  idea: string;
  genre: StoryGenre;
  style: StoryStyle;
  language: string;
  minutes: number;
  narratorVoice: string;
  bible: StoryBible;
  chapters: StoryChapterView[];
  estSeconds: number;
  approvedChapters: number;
  simulated: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** docs/37 phase C: the approved chapters joined into one video, once joined. */
  fullCut: StoryFullCut | null;
  /** docs/37 phase C: whether the chapters can be joined now (every chapter's newest render approved). */
  join: { ready: boolean; approved: number; total: number; blockers: string[] };
  /** docs/37 phase D: each character's newest reference picture (characters without one are left out). */
  refs: StoryCharacterRef[];
}

/** docs/37 phase C: one check of the full-story QC. Warnings never block publishing; they say what to look at. */
export interface StoryFullCutCheck { key: 'length' | 'chapters' | 'loudness' | 'format'; label: string; ok: boolean; detail: string }
export interface StoryFullCut {
  videoId: string;
  versionId: string;
  version: number;
  durationMs: number;
  url: string;
  thumbUrl: string | null;
  /** The full cut's own approval (publishing needs it approved). */
  approval: 'pending' | 'approved' | 'changes_requested' | null;
  chapters: { chapterNo: number; title: string; startMs: number }[];
  /** Ready-to-paste YouTube description: logline, then one timestamp per chapter (YouTube turns them into chapters). */
  description: string;
  qc: { status: 'pass' | 'warn'; checks: StoryFullCutCheck[] };
  lufs: number | null;
  /** 'copy' = pictures stream-copied; 'encode' = chapters differed in format and were re-encoded. */
  mode: 'copy' | 'encode';
  /** A chapter has a newer approved render than the one in this cut: join again to use it. */
  outdated: boolean;
  joinedAt: string;
}

/** "m:ss" (or "h:mm:ss" from an hour), as YouTube reads chapter timestamps. */
export function storyStamp(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** YouTube makes chapters from a description's timestamps when the first is 0:00, there are 3+, and each lasts 10 s+. */
export const YT_MIN_CHAPTERS = 3;
export const YT_MIN_CHAPTER_MS = 10_000;

/** The full cut's description: the logline, then "Chapters" with one "m:ss N. Title" line per chapter. */
export function storyDescription(logline: string, chapters: { chapterNo: number; title: string; startMs: number }[]): string {
  return [logline.trim(), '', 'Chapters', ...chapters.map((c) => `${storyStamp(c.startMs)} ${c.chapterNo}. ${c.title}`)].join('\n');
}

export interface StorySummary {
  id: string;
  projectId: string;
  title: string;
  logline: string;
  genre: StoryGenre;
  style: StoryStyle;
  language: string;
  minutes: number;
  chapters: number;
  approvedChapters: number;
  producingChapters: number;
  /** docs/37 phase C: the chapters have been joined into the full story. */
  joined: boolean;
  updatedAt: string;
}
