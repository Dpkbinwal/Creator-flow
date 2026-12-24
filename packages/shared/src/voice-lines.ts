// FR-VO-03: a voice track's lines. A line is one script scene's text; its span in the track comes from the word timings.
// The aligner returns about one timing per spoken word; when its count differs from the script's (numbers, hyphens,
// contractions), words are shared out in proportion to each line's word count.
import type { WordTiming } from './content';

export interface VoiceLine { lineNo: number; text: string; startMs: number; endMs: number }

const tokens = (t: string) => t.split(/\s+/).filter(Boolean).length;

/**
 * Line spans that tile the whole track: each boundary sits halfway through the pause between two lines, so a line can
 * be cut out and replaced without clipping its neighbours. The first line starts at 0, the last ends at the track end.
 */
export function voiceLines(texts: string[], words: WordTiming[], durationMs: number): VoiceLine[] {
  const counts = texts.map(tokens);
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const n = words.length;
  let acc = 0;
  const ranges = counts.map((c) => {
    const from = Math.round((acc * n) / total);
    acc += c;
    return [from, Math.round((acc * n) / total)] as const;
  });
  const endS = durationMs / 1000;
  const bounds: number[] = [0];
  for (let i = 1; i < texts.length; i++) {
    const [from] = ranges[i]!;
    const prevEnd = from > 0 ? words[from - 1]!.e : 0;
    const nextStart = from < n ? words[from]!.s : prevEnd;
    bounds.push(Math.min(endS, Math.max(bounds[i - 1]!, (prevEnd + nextStart) / 2)));
  }
  bounds.push(endS);
  return texts.map((text, i) => ({ lineNo: i + 1, text, startMs: Math.round(bounds[i]! * 1000), endMs: Math.round(bounds[i + 1]! * 1000) }));
}

/** A script scene as the voice step reads it: its text, and (docs/37 phase B) who speaks it and in which voice. */
export interface SpokenScene { text: string; speaker?: string; voice?: string }

/**
 * docs/37 phase B: the times (seconds into the track) where a different speaker starts. Captions break there, so one
 * caption never shows two people's words. Empty when one person speaks the whole track.
 */
export function speakerBreaks(scenes: SpokenScene[], words: WordTiming[], durationMs: number): number[] {
  const who = (s: SpokenScene) => s.speaker ?? s.voice ?? '';
  if (new Set(scenes.map(who)).size < 2) return [];
  const lines = voiceLines(scenes.map((s) => s.text), words, durationMs);
  return lines.filter((_, i) => i > 0 && who(scenes[i]!) !== who(scenes[i - 1]!)).map((l) => l.startMs / 1000);
}

/**
 * docs/37 phase B: consecutive scenes spoken by the same voice, joined into one text each, so a track is made with one
 * speech call per turn rather than per line. `voices[i]` is scene i's voice.
 */
export function voiceTurns(texts: string[], voices: string[]): { voice: string; text: string; from: number; to: number }[] {
  const out: { voice: string; text: string; from: number; to: number }[] = [];
  texts.forEach((text, i) => {
    const last = out[out.length - 1];
    if (last && last.voice === voices[i]) { last.text += ` ${text}`; last.to = i; }
    else out.push({ voice: voices[i]!, text, from: i, to: i });
  });
  return out;
}
