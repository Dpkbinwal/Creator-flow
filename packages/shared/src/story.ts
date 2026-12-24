// docs/37 Story Mode: long (3–12 minute) 16:9 narrated stories. A story is a project with a story bible (characters,
// places) and an outline of chapters; each chapter is one video in that project (≤ 180 s, ≤ 20 scenes), made and
// approved like any other video, and joined into the full story at the end.
import { z } from 'zod';
import { estimateSpeechMs, SCRIPT_LANGUAGE_IDS, VOICES } from './content';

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
});
export type StoryChapter = z.infer<typeof StoryChapter>;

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

export const chapterSpeechMs = (ch: Pick<StoryChapter, 'lines'>, language: string) => estimateSpeechMs(ch.lines.map((l) => l.text).join(' '), language);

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
  updatedAt: string;
}
