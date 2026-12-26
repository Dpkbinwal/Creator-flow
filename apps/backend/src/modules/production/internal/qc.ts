// Automatic quality checks on a final render (FR-QC-01). Each check is pass / warn / fail with a plain reason.
import { frameShape, safeZoneFor, type QcCheck } from '@cf/shared';
import type { Analysis, Probe, WordTiming } from '../../render/public';

const PLATFORM_MAX_S = 180; // YouTube Shorts / Instagram Reels limit
const SIZE_WARN = 250 * 1024 * 1024;
const SIZE_FAIL = 1024 * 1024 * 1024;

const s = (sec: number) => `${sec.toFixed(1)} s`;
const spans = (xs: { start: number; end: number }[]) => xs.map((x) => `${x.start.toFixed(1)}–${x.end.toFixed(1)} s`).join(', ');

/** Reads the caption style's margins from an ASS file (for the safe-area check). */
function assMargins(ass: string) {
  const playX = Number(/PlayResX:\s*(\d+)/.exec(ass)?.[1] ?? 0);
  const playY = Number(/PlayResY:\s*(\d+)/.exec(ass)?.[1] ?? 0);
  const fmt = /\[V4\+ Styles\][\s\S]*?Format:\s*(.+)/.exec(ass)?.[1]?.split(',').map((x) => x.trim().toLowerCase());
  const style = /\nStyle:\s*(.+)/.exec(ass)?.[1]?.split(',').map((x) => x.trim());
  if (!fmt || !style) return null;
  const get = (k: string) => Number(style[fmt.indexOf(k)]);
  return { playX, playY, left: get('marginl'), right: get('marginr'), vertical: get('marginv'), alignment: get('alignment') };
}

/** Dialogue lines of an ASS file: start/end seconds and plain text. */
function assDialogue(ass: string) {
  const t = (x: string) => { const [h, m, sec] = x.split(':'); return Number(h) * 3600 + Number(m) * 60 + Number(sec); };
  return ass.split(/\r?\n/).filter((l) => l.startsWith('Dialogue:')).map((l) => {
    const parts = l.slice(9).split(',');
    return { start: t(parts[1].trim()), end: t(parts[2].trim()), text: parts.slice(9).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/g, ' ').trim() };
  });
}

export function runQc(i: {
  probe: Probe; analysis: Analysis; expected: { width: number; height: number; fps: number; voiceMs: number | null };
  words: WordTiming[]; captions: string | null; bannedWords: string[];
}): { overall: 'pass' | 'warn' | 'fail'; checks: QcCheck[] } {
  const { probe, analysis } = i;
  const dur = probe.durationMs / 1000;
  const checks: QcCheck[] = [];
  const add = (id: string, label: string, result: QcCheck['result'], detail: string) => checks.push({ id, label, result, detail });

  // Duration: matches the voice-over, and fits the platforms.
  if (dur > PLATFORM_MAX_S) add('duration', 'Duration', 'fail', `${s(dur)} is longer than the ${PLATFORM_MAX_S} s short-video limit`);
  else if (i.expected.voiceMs) {
    const diff = Math.abs(probe.durationMs - i.expected.voiceMs);
    add('duration', 'Duration', diff <= 500 ? 'pass' : diff <= 2000 ? 'warn' : 'fail', `${s(dur)} (voice-over ${s(i.expected.voiceMs / 1000)}, difference ${(diff / 1000).toFixed(2)} s)`);
  } else add('duration', 'Duration', 'warn', `${s(dur)}; there is no voice-over to compare with`);

  add('resolution', 'Resolution', probe.width === i.expected.width && probe.height === i.expected.height ? 'pass' : 'fail', `${probe.width}×${probe.height} (expected ${i.expected.width}×${i.expected.height}, 9:16)`);
  add('fps', 'Frame rate', Math.abs(probe.fps - i.expected.fps) < 0.5 ? 'pass' : 'fail', `${probe.fps.toFixed(2)} fps (expected ${i.expected.fps})`);
  add('codecs', 'Codecs', probe.videoCodec === 'h264' && probe.audioCodec === 'aac' ? 'pass' : 'fail', `video ${probe.videoCodec ?? 'none'}, audio ${probe.audioCodec ?? 'none'}${probe.audioSampleRate ? ` @ ${probe.audioSampleRate / 1000} kHz` : ''}`);

  // Loudness: −14 LUFS ±1 (FR-REN-01).
  if (analysis.lufs === null) add('loudness', 'Loudness', 'fail', 'Could not measure loudness (no audio?)');
  else {
    const off = Math.abs(analysis.lufs + 14);
    add('loudness', 'Loudness', off <= 1 ? 'pass' : off <= 2 ? 'warn' : 'fail', `${analysis.lufs.toFixed(1)} LUFS integrated (target −14 ±1)${analysis.truePeak !== null ? `, true peak ${analysis.truePeak.toFixed(1)} dBTP` : ''}`);
  }

  // docs/29 §7 V7: true peak. Platforms re-encode to AAC, and a mix over −1 dBTP can clip after that; over 0 dBTP it already clips.
  if (analysis.truePeak !== null) {
    const tp = analysis.truePeak;
    add('true_peak', 'True peak', tp <= -1 ? 'pass' : tp <= 0 ? 'warn' : 'fail', `${tp.toFixed(1)} dBTP (limit −1 dBTP${tp > 0 ? '; the audio clips' : ''})`);
  }

  // Silence gaps > 1.5 s.
  const longest = Math.max(0, ...analysis.silences.map((x) => x.end - x.start));
  add('silence', 'Silence gaps', !analysis.silences.length ? 'pass' : longest > 3 ? 'fail' : 'warn', analysis.silences.length ? `${analysis.silences.length} gap(s) over 1.5 s: ${spans(analysis.silences)}` : 'No gaps over 1.5 s');

  // Black and frozen frames.
  const black = analysis.blackSegments.filter((x) => x.end - x.start >= 0.5);
  add('black', 'Black frames', black.length ? 'fail' : 'pass', black.length ? `Black picture at ${spans(black)}` : 'None');
  add('frozen', 'Frozen frames', analysis.frozenSegments.length ? 'warn' : 'pass', analysis.frozenSegments.length ? `Still picture for 2 s or more at ${spans(analysis.frozenSegments)}` : 'None');

  // Captions: present, in order, and within the video.
  const lines = i.captions ? assDialogue(i.captions) : [];
  if (!i.captions) add('captions', 'Caption sync', 'warn', 'No captions (there is no voice-over to time them)');
  else {
    const ordered = lines.every((l, k) => l.end >= l.start && (k === 0 || l.start >= lines[k - 1].start - 0.01));
    const lastEnd = lines.length ? lines[lines.length - 1].end : 0;
    const wordsOk = i.words.every((w, k) => w.e >= w.s && (k === 0 || w.s >= i.words[k - 1].s - 0.01));
    const ok = lines.length > 0 && ordered && wordsOk && lastEnd <= dur + 0.25;
    add('captions', 'Caption sync', ok ? 'pass' : 'fail', ok ? `${lines.length} caption lines, timed from ${i.words.length} voice word timings; last ends at ${s(lastEnd)}` : `Captions out of order or past the end (last ends at ${s(lastEnd)}, video ${s(dur)})`);
  }

  // Banned words in what's shown or said.
  const text = `${lines.map((l) => l.text).join(' ')} ${i.words.map((w) => w.w).join(' ')}`;
  const banned = i.bannedWords.filter((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu').test(text));
  add('banned', 'Banned words', banned.length ? 'fail' : 'pass', banned.length ? `Found: ${banned.join(', ')}` : i.bannedWords.length ? `None of ${i.bannedWords.length} banned words` : 'No banned words set');

  // Captions inside the platform safe area (clear of the bottom UI and the side buttons).
  const m = i.captions ? assMargins(i.captions) : null;
  if (!m) add('safe_area', 'Safe area', i.captions ? 'warn' : 'pass', i.captions ? 'Could not read the caption style' : 'No captions to place');
  else {
    // docs/29 V9 + docs/34 Phase 5: the bands the platform UI covers depend on the frame shape (shared SAFE_ZONES):
    // vertical keeps the bottom 20 % and the right-hand button rail (12 %) clear.
    const zone = safeZoneFor(m.playX, m.playY);
    const top = m.alignment >= 7;
    const band = top ? zone.top : zone.bottom;
    const vOk = m.vertical >= m.playY * band - 1;
    const hOk = m.left >= m.playX * zone.left - 1 && m.right >= m.playX * zone.right - 1;
    const where = `Captions ${Math.round((m.vertical / m.playY) * 100)} % from the ${top ? 'top' : 'bottom'} (needs ${Math.round(band * 100)} %), side margins ${Math.round((m.left / m.playX) * 100)} % / ${Math.round((m.right / m.playX) * 100)} % (needs ${Math.round(zone.left * 100)} % / ${Math.round(zone.right * 100)} %, ${frameShape(m.playX, m.playY)})`;
    add('safe_area', 'Safe area', vOk && hOk ? 'pass' : 'fail', where);
  }

  const mb = probe.sizeBytes / 1024 / 1024;
  add('size', 'File size', probe.sizeBytes > SIZE_FAIL ? 'fail' : probe.sizeBytes > SIZE_WARN ? 'warn' : 'pass', `${mb.toFixed(1)} MB (platform limit 1 GB)`);

  const overall = checks.some((c) => c.result === 'fail') ? 'fail' : checks.some((c) => c.result === 'warn') ? 'warn' : 'pass';
  return { overall, checks };
}
