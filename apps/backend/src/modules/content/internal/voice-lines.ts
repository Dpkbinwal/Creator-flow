// FR-VO-03: a voice track's lines. A line is one script scene's text; its span in the track comes from the word timings.
// The aligner returns about one timing per spoken word; when its count differs from the script's (numbers, hyphens,
// contractions), words are shared out in proportion to each line's word count.
import type { WordTiming } from '@cf/shared';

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
