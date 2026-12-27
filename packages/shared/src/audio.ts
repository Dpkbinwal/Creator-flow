// docs/39 Audio Mode: podcast-style episodes. An episode is an audio project (projects.kind = 'audio') with one video;
// the episode's lines (in segments, each line spoken by one host) are that video's script. One run speaks every line in
// its host's voice, mixes the music bed under it, masters it for podcast apps (MP3 with chapters) and renders a 16:9
// waveform video for YouTube, which is what the client approves.
import { z } from 'zod';
import { estimateSpeechMs, SCRIPT_LANGUAGE_IDS, VOICES, voicesFor } from './content';
import { MUSIC_TRACK_IDS, type MusicTrack } from './media';
import { storyStamp } from './story';

export const EPISODE_FORMATS = ['solo', 'interview', 'cohost', 'narrative'] as const;
export type EpisodeFormat = (typeof EPISODE_FORMATS)[number];
export const EPISODE_FORMAT_LABELS: Record<EpisodeFormat, { label: string; hint: string; hosts: [number, number] }> = {
  solo: { label: 'Solo', hint: 'One host talks straight to the listener', hosts: [1, 1] },
  interview: { label: 'Interview', hint: 'A host asks, a guest answers', hosts: [2, 3] },
  cohost: { label: 'Co-hosts', hint: 'Two or three hosts talk it through', hosts: [2, 3] },
  narrative: { label: 'Narrative', hint: 'A narrator tells it, with voices for quotes', hosts: [1, 4] },
};

export const EPISODE_SEGMENT_KINDS = ['cold_open', 'intro', 'segment', 'ad', 'outro'] as const;
export type EpisodeSegmentKind = (typeof EPISODE_SEGMENT_KINDS)[number];
export const EPISODE_SEGMENT_LABELS: Record<EpisodeSegmentKind, string> = { cold_open: 'Cold open', intro: 'Intro', segment: 'Segment', ad: 'Sponsor', outro: 'Outro' };

export const EPISODE_MIN_MINUTES = 3;
export const EPISODE_MAX_MINUTES = 15;
export const EPISODE_MAX_LINES = 160;
/** Steps an episode run takes: the lines are the script, there are no pictures. */
export const EPISODE_RUN_NODES = ['start', 'voice', 'edit', 'qc', 'approval'] as const;
/** Podcast loudness (Apple Podcasts / Spotify): integrated −16 LUFS, true peak at most −1 dBTP. */
export const EPISODE_LUFS = -16;
export const EPISODE_TRUE_PEAK = -1;

/** Main segments for a length: the rest of the plan is cold open + intro + … + outro. */
export const episodeMainSegments = (minutes: number) => (minutes <= 5 ? 2 : minutes <= 10 ? 3 : 4);
export function episodePlan(minutes: number): EpisodeSegmentKind[] {
  return ['cold_open', 'intro', ...Array.from({ length: episodeMainSegments(minutes) }, () => 'segment' as const), 'outro'];
}
/** The bed each format gets unless the person picks one. */
export const EPISODE_DEFAULT_MUSIC: Record<EpisodeFormat, MusicTrack> = { solo: 'lofi', interview: 'calm', cohost: 'upbeat', narrative: 'cinematic' };

const HostId = z.string().regex(/^h[1-4]$/, 'a host id like h1');
const VoiceId = z.string().refine((v) => VOICES.some((x) => x.id === v), 'Unknown voice');

export const EpisodeHost = z.object({
  id: HostId,
  name: z.string().trim().min(1).max(60),
  role: z.string().trim().min(1).max(120),
  voice: VoiceId,
});
export type EpisodeHost = z.infer<typeof EpisodeHost>;

export const EpisodeLine = z.object({
  speaker: HostId,
  text: z.string().trim().min(1).max(600),
});
export type EpisodeLine = z.infer<typeof EpisodeLine>;

export const EpisodeSegment = z.object({
  segmentNo: z.number().int().min(1).max(10),
  title: z.string().trim().min(2).max(120),
  kind: z.enum(EPISODE_SEGMENT_KINDS),
  lines: z.array(EpisodeLine).min(1).max(60),
});
export type EpisodeSegment = z.infer<typeof EpisodeSegment>;

/** What the episode writer returns (and what a person edits). */
export const EpisodeDraft = z.object({
  title: z.string().trim().min(3).max(120),
  summary: z.string().trim().min(10).max(600),
  hosts: z.array(EpisodeHost).min(1).max(4),
  segments: z.array(EpisodeSegment).min(2).max(10),
});
export type EpisodeDraft = z.infer<typeof EpisodeDraft>;

/** Rules the shape alone cannot say. Returns problems (empty = fine). */
export function episodeProblems(d: Pick<EpisodeDraft, 'hosts' | 'segments'>, language = 'en'): string[] {
  const out: string[] = [];
  const ids = d.hosts.map((h) => h.id);
  if (new Set(ids).size !== ids.length) out.push('Host ids must be unique.');
  const usable = new Set(voicesFor(language).map((v) => v.id));
  for (const h of d.hosts) if (!usable.has(h.voice)) out.push(`${h.name}'s voice cannot speak this language.`);
  d.segments.forEach((s, i) => { if (s.segmentNo !== i + 1) out.push(`Segments must be numbered 1..${d.segments.length} in order.`); });
  const known = new Set(ids);
  for (const s of d.segments) for (const [k, l] of s.lines.entries()) if (!known.has(l.speaker)) out.push(`Segment ${s.segmentNo} line ${k + 1}: unknown speaker "${l.speaker}".`);
  const lines = d.segments.reduce((n, s) => n + s.lines.length, 0);
  if (lines > EPISODE_MAX_LINES) out.push(`An episode has at most ${EPISODE_MAX_LINES} lines (this one has ${lines}).`);
  if (d.segments[d.segments.length - 1]?.kind !== 'outro') out.push('The last segment must be the outro.');
  const spoke = new Set(d.segments.flatMap((s) => s.lines.map((l) => l.speaker)));
  for (const h of d.hosts) if (!spoke.has(h.id)) out.push(`${h.name} never speaks.`);
  return [...new Set(out)];
}

export const segmentSpeechMs = (s: Pick<EpisodeSegment, 'lines'>, language: string) => estimateSpeechMs(s.lines.map((l) => l.text).join(' '), language);
export const episodeSpeechMs = (segments: Pick<EpisodeSegment, 'lines'>[], language: string) => segments.reduce((n, s) => n + segmentSpeechMs(s, language), 0);

/** One script scene per line, numbered across the episode (what the voice step reads). */
export function episodeScenes(d: Pick<EpisodeDraft, 'hosts' | 'segments'>) {
  const voice = new Map(d.hosts.map((h) => [h.id, h.voice] as const));
  let n = 0;
  return d.segments.flatMap((s) => s.lines.map((l) => {
    n += 1;
    const caption = l.text.split(/\s+/).slice(0, 6).join(' ').slice(0, 60);
    return { sceneNo: n, text: l.text, caption, speaker: l.speaker, voice: voice.get(l.speaker)!, segmentNo: s.segmentNo };
  }));
}

/** Show notes: the summary, the hosts, then one "m:ss Title" per segment (YouTube and podcast apps read these). */
export function episodeShowNotes(summary: string, hosts: Pick<EpisodeHost, 'name' | 'role'>[], chapters: { title: string; startMs: number }[]): string {
  return [summary.trim(), '', `With ${hosts.map((h) => `${h.name} (${h.role})`).join(', ')}.`, '', 'Chapters', ...chapters.map((c) => `${storyStamp(c.startMs)} ${c.title}`)].join('\n');
}

// ---------- checks (live, from the draft) ----------

export interface EpisodeCheck { key: 'hook' | 'voices' | 'balance' | 'length' | 'segments' | 'outro'; label: string; status: 'ok' | 'warn' | 'info'; detail: string }

/** Advice shown beside the editor. Warnings never block producing. */
export function episodeChecks(d: Pick<EpisodeDraft, 'hosts' | 'segments'>, o: { language: string; minutes: number; format: EpisodeFormat | string }): EpisodeCheck[] {
  const out: EpisodeCheck[] = [];
  const first = d.segments[0];
  const hookMs = first ? segmentSpeechMs(first, o.language) : 0;
  out.push(first?.kind === 'cold_open' && hookMs <= 30_000
    ? { key: 'hook', label: 'Hook', status: 'ok', detail: `Opens with a ${Math.round(hookMs / 1000)} s cold open.` }
    : { key: 'hook', label: 'Hook', status: 'warn', detail: first?.kind === 'cold_open' ? `The cold open runs ${Math.round(hookMs / 1000)} s; keep it under 30 s.` : 'Start with a short cold open: the most interesting moment, before the intro.' });

  const words = new Map<string, number>();
  for (const s of d.segments) for (const l of s.lines) words.set(l.speaker, (words.get(l.speaker) ?? 0) + l.text.split(/\s+/).filter(Boolean).length);
  const silent = d.hosts.filter((h) => !words.get(h.id));
  out.push(silent.length ? { key: 'voices', label: 'Everyone speaks', status: 'warn', detail: `${silent.map((h) => h.name).join(', ')} never speak${silent.length === 1 ? 's' : ''}.` } : { key: 'voices', label: 'Everyone speaks', status: 'ok', detail: `${d.hosts.length} voice${d.hosts.length === 1 ? '' : 's'}.` });
  const voiceIds = d.hosts.map((h) => h.voice);
  if (new Set(voiceIds).size < voiceIds.length) out.push({ key: 'voices', label: 'Distinct voices', status: 'warn', detail: 'Two hosts share a voice; listeners will not tell them apart.' });

  if (d.hosts.length > 1 && (o.format === 'cohost' || o.format === 'interview')) {
    const total = [...words.values()].reduce((a, b) => a + b, 0) || 1;
    const top = d.hosts.map((h) => ({ h, share: (words.get(h.id) ?? 0) / total })).sort((a, b) => b.share - a.share)[0]!;
    const limit = o.format === 'interview' ? 0.8 : 0.65;
    out.push(top.share > limit ? { key: 'balance', label: 'Balance', status: 'warn', detail: `${top.h.name} has ${Math.round(top.share * 100)}% of the words.` } : { key: 'balance', label: 'Balance', status: 'ok', detail: `Largest share ${Math.round(top.share * 100)}% (${top.h.name}).` });
  }

  const ms = episodeSpeechMs(d.segments, o.language);
  const target = o.minutes * 60_000;
  const off = Math.abs(ms - target) / target;
  out.push({ key: 'length', label: 'Length', status: off <= 0.25 ? 'ok' : 'warn', detail: `About ${storyStamp(ms)} of speech (target ${o.minutes} min).` });

  const short = d.segments.filter((s) => s.kind === 'segment' && segmentSpeechMs(s, o.language) < 30_000);
  out.push(short.length ? { key: 'segments', label: 'Segments', status: 'warn', detail: `${short.map((s) => `"${s.title}"`).join(', ')} under 30 s: merge or add more.` } : { key: 'segments', label: 'Segments', status: 'ok', detail: `${d.segments.length} segments, each a chapter in podcast apps.` });
  if (d.segments[d.segments.length - 1]?.kind !== 'outro') out.push({ key: 'outro', label: 'Outro', status: 'warn', detail: 'End with an outro (thanks, what is next, where to follow).' });
  return out;
}

// ---------- API ----------

export const CreateEpisodeBody = z.object({
  clientId: z.string().uuid(),
  topic: z.string().trim().min(10).max(2000),
  format: z.enum(EPISODE_FORMATS).default('cohost'),
  /** Hosts as the person set them; ids are given in order (h1 = lead). Empty = the writer picks names and voices. */
  hosts: z.array(z.object({ name: z.string().trim().min(1).max(60), role: z.string().trim().min(1).max(120), voice: VoiceId })).max(4).optional(),
  minutes: z.number().int().min(EPISODE_MIN_MINUTES).max(EPISODE_MAX_MINUTES).default(8),
  language: z.enum(SCRIPT_LANGUAGE_IDS).default('en'),
  music: z.enum(MUSIC_TRACK_IDS).or(z.literal('none')).optional(),
});
export type CreateEpisodeBody = z.infer<typeof CreateEpisodeBody>;

/** A person's edit (sent with If-Match; 412 if someone saved a newer version first). */
export const UpdateEpisodeBody = z.object({
  title: z.string().trim().min(3).max(120).optional(),
  summary: z.string().trim().min(10).max(600).optional(),
  music: z.enum(MUSIC_TRACK_IDS).or(z.literal('none')).optional(),
  hosts: z.array(EpisodeHost).min(1).max(4).optional(),
  segments: z.array(EpisodeSegment).min(2).max(10).optional(),
}).strict();
export type UpdateEpisodeBody = z.infer<typeof UpdateEpisodeBody>;

export const EPISODE_STATES = ['draft', 'producing', 'in_review', 'approved', 'failed'] as const;
export type EpisodeState = (typeof EPISODE_STATES)[number];

/** The produced episode (written by the run's edit step). */
export interface EpisodeMaster {
  mediaVersionId: string;
  version: number;
  mp3AssetId: string;
  mp3Url: string | null;
  videoUrl: string | null;
  durationMs: number;
  lufs: number | null;
  truePeak: number | null;
  music: MusicTrack | 'none';
  chapters: { title: string; startMs: number }[];
  showNotes: string;
  qcStatus: string | null;
  approval: string | null;
}

export interface EpisodeSegmentView extends EpisodeSegment { estSeconds: number }

export interface EpisodeView {
  id: string;
  projectId: string;
  videoId: string;
  clientId: string;
  title: string;
  summary: string;
  topic: string;
  format: EpisodeFormat;
  language: string;
  minutes: number;
  music: MusicTrack | 'none';
  hosts: EpisodeHost[];
  segments: EpisodeSegmentView[];
  estSeconds: number;
  state: EpisodeState;
  runId: string | null;
  runStatus: string | null;
  /** The master was made from older lines: produce again to pick up the edit. */
  stale: boolean;
  checks: EpisodeCheck[];
  master: EpisodeMaster | null;
  simulated: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface EpisodeSummary {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  format: EpisodeFormat;
  language: string;
  minutes: number;
  hosts: { name: string; voice: string }[];
  state: EpisodeState;
  durationMs: number | null;
  updatedAt: string;
}
