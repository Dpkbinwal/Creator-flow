// QC measurements (FR-QC-01) in one decode pass: integrated loudness + true peak (ebur128), black (blackdetect),
// silence (silencedetect ≥ 1.5 s at -45 dB) and frozen video (freezedetect ≥ 2 s).
import { ffmpeg, type ProbeInfo } from './ffmpeg';
import type { Analysis } from './types';

type Span = { start: number; end: number };

export async function analyzeFile(file: string, info: ProbeInfo, signal: AbortSignal): Promise<Analysis> {
  const hasVideo = !!info.videoCodec && info.width > 0;
  const hasAudio = !!info.audioCodec;
  const res: Analysis = { lufs: null, truePeak: null, blackSegments: [], silences: [], frozenSegments: [] };
  if (!hasVideo && !hasAudio) return res;
  const parts: string[] = [];
  const maps: string[] = [];
  if (hasVideo) {
    parts.push('[0:v:0]blackdetect=d=0.5:pix_th=0.10:pic_th=0.98,freezedetect=n=-60dB:d=2[v]');
    maps.push('-map', '[v]');
  }
  if (hasAudio) {
    parts.push('[0:a:0]ebur128=peak=true:framelog=verbose,silencedetect=n=-45dB:d=1.5[a]');
    maps.push('-map', '[a]');
  }
  let section = '';
  let silenceStart: number | null = null;
  let freezeStart: number | null = null;
  await ffmpeg(['-loglevel', 'info', '-nostats', '-i', file, '-filter_complex', parts.join(';'), ...maps, '-f', 'null', '-'], {
    signal,
    onStderrLine: (l) => {
      if (/Integrated loudness:/.test(l)) section = 'I';
      else if (/True peak:/.test(l)) section = 'TP';
      else if (/Loudness range:/.test(l)) section = 'LRA';
      const mi = l.match(/^\s+I:\s+(-?[\d.]+|-inf)\s+LUFS/);
      if (mi && section === 'I') res.lufs = mi[1] === '-inf' ? null : +mi[1];
      const mp = l.match(/^\s+Peak:\s+(-?[\d.]+|-inf)\s+dBFS/);
      if (mp && section === 'TP') res.truePeak = mp[1] === '-inf' ? null : +mp[1];

      const b = l.match(/black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)/);
      if (b) res.blackSegments.push({ start: +b[1], end: +b[2] });
      const ss = l.match(/silence_start:\s*(-?[\d.]+)/);
      if (ss) silenceStart = Math.max(0, +ss[1]);
      const se = l.match(/silence_end:\s*(-?[\d.]+)/);
      if (se) {
        res.silences.push({ start: silenceStart ?? 0, end: +se[1] });
        silenceStart = null;
      }
      const fs = l.match(/freezedetect\.freeze_start:\s*(-?[\d.]+)/);
      if (fs) freezeStart = +fs[1];
      const fe = l.match(/freezedetect\.freeze_end:\s*(-?[\d.]+)/);
      if (fe) {
        res.frozenSegments.push({ start: freezeStart ?? 0, end: +fe[1] });
        freezeStart = null;
      }
    },
  });
  const end = info.durationMs / 1000;
  if (silenceStart !== null) res.silences.push({ start: silenceStart, end });
  if (freezeStart !== null) res.frozenSegments.push({ start: freezeStart, end });
  const round = (s: Span) => ({ start: Math.round(s.start * 1000) / 1000, end: Math.round(s.end * 1000) / 1000 });
  res.blackSegments = res.blackSegments.map(round);
  res.silences = res.silences.map(round);
  res.frozenSegments = res.frozenSegments.map(round);
  return res;
}
