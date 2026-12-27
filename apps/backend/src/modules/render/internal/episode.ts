// docs/39 Audio Mode: an episode's sound and its waveform video.
//   masterEpisode: voice track + music bed (ducked under speech, up for the intro and outro) → loudness to −16 LUFS
//   with a true-peak ceiling → a mastered WAV and an MP3 with ID3 tags, chapters and cover art.
//   waveformVideo: the cover card + a live waveform + speaker names + captions over the mastered sound (16:9 MP4).
import { promises as fsp } from 'fs';
import path from 'path';
import { PermanentError } from '@cf/shared';
import { measureLoudness } from './assemble';
import { musicBed, parseWavHeader, type BedStyle } from './audio';
import { encodeWithFallback, ffmpeg, probeFile } from './ffmpeg';
import { makeTempDir, type JobScope } from './util';

export const EPISODE_TARGET_I = -16;
const LIMIT_DB = -2.0; // sample-peak ceiling: true peak lands ≈ −1.5 dBTP
const TOLERANCE = 0.4;

export interface MasterEpisodeInput {
  /** The voice track (WAV) on disk. */
  voice: string;
  music: BedStyle | null;
  /** Music alone before the first word, and after the last. */
  introMs: number;
  outroMs: number;
  /** Chapter marks on the final timeline (the first starts at 0). */
  chapters: { title: string; startMs: number }[];
  tags: { title: string; artist: string; album: string; comment: string; language: string };
  /** Optional cover art (PNG) written into the MP3. */
  cover?: string | null;
}
export interface MasterEpisodeResult { durationMs: number; lufs: number | null; truePeak: number | null; voiceMs: number }

const esc = (t: string) => t.replace(/([=;#\\\n])/g, '\\$1');

/** FFMETADATA with the tags and one chapter per mark (END = the next start, the last = the end). */
export function episodeMetadata(tags: MasterEpisodeInput['tags'], chapters: { title: string; startMs: number }[], durationMs: number): string {
  const head = [';FFMETADATA1', `title=${esc(tags.title)}`, `artist=${esc(tags.artist)}`, `album=${esc(tags.album)}`, `comment=${esc(tags.comment)}`, `genre=Podcast`, `language=${esc(tags.language)}`];
  const marks = chapters.flatMap((c, i) => ['[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.startMs)}`, `END=${Math.round(i + 1 < chapters.length ? chapters[i + 1]!.startMs : durationMs)}`, `title=${esc(c.title)}`]);
  return [...head, ...marks].join('\n') + '\n';
}

/** One generated bed segment; longer episodes crossfade copies of it (generating a bed costs ~60 ms per second). */
const BED_SEGMENT_S = 60;
const BED_XFADE_S = 3;

/** Generated segments by style, made once per process (about 6 MB each). */
const bedCache = new Map<BedStyle, Promise<Buffer>>();
const bedSegment = (style: BedStyle, signal: AbortSignal) => {
  let p = bedCache.get(style);
  if (!p) {
    p = musicBed(style, BED_SEGMENT_S, signal);
    bedCache.set(style, p);
    p.catch(() => bedCache.delete(style));
  }
  return p;
};

/**
 * `music.wav` in `dir`: the bed for `durationS`, cut from one cached segment of the style (or crossfaded copies of it
 * for longer episodes). The mix fades it out at the end, so a cut segment never ends abruptly.
 */
export async function writeBed(style: BedStyle, durationS: number, dir: string, scope: JobScope): Promise<void> {
  await fsp.writeFile(path.join(dir, 'bed-seg.wav'), await bedSegment(style, scope.signal));
  const n = durationS <= BED_SEGMENT_S ? 1 : Math.ceil((durationS - BED_XFADE_S) / (BED_SEGMENT_S - BED_XFADE_S));
  const chain: string[] = [];
  let last = '[0:a]';
  for (let k = 1; k < n; k++) { chain.push(`${last}[${k}:a]acrossfade=d=${BED_XFADE_S}:c1=tri:c2=tri[x${k}]`); last = `[x${k}]`; }
  chain.push(`${last}atrim=0:${durationS.toFixed(3)},asetpts=PTS-STARTPTS[bed]`);
  await ffmpeg(['-y', '-loglevel', 'error', ...Array.from({ length: n }, () => ['-i', 'bed-seg.wav']).flat(), '-filter_complex', chain.join(';'), '-map', '[bed]', '-c:a', 'pcm_s16le', '-f', 'wav', 'music.wav'], { signal: scope.signal, cwd: dir });
}

export async function masterEpisode(input: MasterEpisodeInput, out: { wav: string; mp3: string }, workRoot: string, scope: JobScope): Promise<MasterEpisodeResult> {
  const tmp = await makeTempDir(workRoot);
  try {
    const voiceFile = path.resolve(input.voice);
    const wav = parseWavHeader(await fsp.readFile(voiceFile));
    const voiceMs = wav?.durationMs ?? (await probeFile(voiceFile, scope.signal)).durationMs;
    if (!(voiceMs > 0)) throw PermanentError('The voice track is empty or unreadable');
    const totalMs = input.introMs + voiceMs + input.outroMs;
    const D = (totalMs / 1000).toFixed(3);
    const hasMusic = !!input.music;
    if (hasMusic) await writeBed(input.music!, totalMs / 1000 + 0.1, tmp.dir, scope);

    const fmt = 'aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo';
    const i0 = input.introMs / 1000;
    const e0 = (input.introMs + voiceMs) / 1000;
    // The bed: full for the intro, down under the voice (and ducked further while anyone speaks), back up for the outro.
    const env = `if(lt(t,${Math.max(0, i0 - 0.6).toFixed(3)}),1,if(lt(t,${(i0 + 0.9).toFixed(3)}),1-0.78*(t-${Math.max(0, i0 - 0.6).toFixed(3)})/1.5,if(lt(t,${e0.toFixed(3)}),0.22,min(0.85,0.22+0.63*(t-${e0.toFixed(3)})/1.2))))`;
    const fadeAt = Math.max(0, totalMs / 1000 - 2.5).toFixed(3);
    const graph = (V: number, M: number) => {
      const voice = `[${V}:a:0]${fmt}${input.introMs > 0 ? `,adelay=${Math.round(input.introMs)}:all=1` : ''},apad=whole_dur=${D},atrim=0:${D},asetpts=PTS-STARTPTS`;
      if (!hasMusic) return `${voice}[mix]`;
      return [
        `${voice},asplit=2[vm][vsc]`,
        `[${M}:a:0]${fmt},volume=volume='${env}':eval=frame,apad=whole_dur=${D},atrim=0:${D},afade=t=out:st=${fadeAt}:d=2.5,asetpts=PTS-STARTPTS[mus]`,
        `[mus][vsc]sidechaincompress=threshold=0.02:ratio=6:attack=25:release=500[duck]`,
        `[vm][duck]amix=inputs=2:duration=first:normalize=0[mix]`,
      ].join(';');
    };
    const inputs = [voiceFile, ...(hasMusic ? ['music.wav'] : [])];
    const chain = (g: number) => `[mix]volume=${g.toFixed(2)}dB,alimiter=limit=${Math.pow(10, LIMIT_DB / 20).toFixed(4)}:attack=5:release=60:level=false:latency=true`;
    // Measured gain + limiter, re-measured until within tolerance (single-pass loudnorm undershoots on peaky speech).
    let gain = 0;
    let m = await measureLoudness(inputs, `${graph(0, 1)};${chain(0)}`, scope, tmp.dir);
    if (m.i !== null) {
      gain = EPISODE_TARGET_I - m.i;
      for (let k = 0; k < 3; k++) {
        m = await measureLoudness(inputs, `${graph(0, 1)};${chain(gain)}`, scope, tmp.dir);
        if (m.i === null || Math.abs(m.i - EPISODE_TARGET_I) <= TOLERANCE) break;
        gain += EPISODE_TARGET_I - m.i;
      }
    }
    gain = Math.max(-40, Math.min(40, gain));

    const wavOut = path.resolve(out.wav);
    await ffmpeg(['-y', '-loglevel', 'error', ...inputs.flatMap((f) => ['-i', f]), '-filter_complex', `${graph(0, 1)};${chain(gain)},aresample=44100[aout]`, '-map', '[aout]',
      '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2', '-t', D, '-map_metadata', '-1', '-f', 'wav', wavOut], { signal: scope.signal, cwd: tmp.dir });

    await fsp.writeFile(path.join(tmp.dir, 'meta.txt'), episodeMetadata(input.tags, input.chapters, totalMs), 'utf8');
    const cover = input.cover ? path.resolve(input.cover) : null;
    await ffmpeg(['-y', '-loglevel', 'error', '-i', wavOut, '-i', 'meta.txt', ...(cover ? ['-i', cover] : []),
      '-map', '0:a', ...(cover ? ['-map', '2:v', '-c:v', 'mjpeg', '-q:v', '3', '-vf', 'scale=1400:-2', '-disposition:v', 'attached_pic', '-metadata:s:v', 'title=Cover', '-metadata:s:v', 'comment=Cover (front)'] : []),
      '-map_metadata', '1', '-map_chapters', '1', '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', '-ac', '2', '-id3v2_version', '3', '-write_id3v1', '1', '-f', 'mp3', path.resolve(out.mp3)],
    { signal: scope.signal, cwd: tmp.dir });
    return { durationMs: totalMs, lufs: m.i, truePeak: m.tp, voiceMs };
  } finally {
    await tmp.cleanup();
  }
}

// ───────────────────────── waveform video ─────────────────────────

export interface WaveformVideoInput {
  /** The mastered sound (WAV). */
  audio: string;
  /** The cover card (PNG at width × height). */
  cover: string;
  captionsAss: string | null;
  speakersAss: string | null;
  fonts?: { name: string; data: Buffer }[];
  width: number;
  height: number;
  fps: number;
  wave: { color: string; top: number; height: number };
  onProgress?: (fraction: number) => void;
}

export async function waveformVideo(input: WaveformVideoInput, outFile: string, workRoot: string, scope: JobScope): Promise<{ durationMs: number }> {
  const tmp = await makeTempDir(workRoot);
  try {
    const { width: W, height: H, fps } = input;
    const audio = path.resolve(input.audio);
    const durationMs = (await probeFile(audio, scope.signal)).durationMs;
    const D = (durationMs / 1000).toFixed(3);
    const subs: string[] = [];
    const hasFonts = !!input.fonts?.length;
    if (hasFonts) {
      await fsp.mkdir(path.join(tmp.dir, 'fonts'), { recursive: true });
      for (const f of input.fonts!) await fsp.writeFile(path.join(tmp.dir, 'fonts', f.name.replace(/[^\w.-]/g, '_')), f.data);
    }
    for (const [name, text] of [['speakers.ass', input.speakersAss], ['captions.ass', input.captionsAss]] as const) {
      if (!text?.trim()) continue;
      await fsp.writeFile(path.join(tmp.dir, name), text, 'utf8');
      subs.push(`subtitles=filename=${name}${hasFonts ? ':fontsdir=fonts' : ''}`);
    }
    const waveH = Math.max(16, Math.round(input.wave.height / 2) * 2);
    const graph = [
      `[0:v]fps=${fps},scale=${W}:${H},setsar=1,format=yuv420p[bg]`,
      `[1:a]aformat=channel_layouts=mono,showwaves=s=${W}x${waveH}:mode=cline:rate=${fps}:scale=sqrt:draw=full:colors=${input.wave.color},format=rgba,colorchannelmixer=aa=0.9[w]`,
      `[bg][w]overlay=0:${Math.round(input.wave.top)}:shortest=1${subs.length ? `,${subs.join(',')}` : ''},format=yuv420p[v]`,
    ].join(';');
    const out = path.resolve(outFile);
    await encodeWithFallback(
      (video) => ['-y', '-loglevel', 'error', '-loop', '1', '-framerate', String(fps), '-i', path.resolve(input.cover), '-i', audio, '-filter_complex', graph,
        '-map', '[v]', '-map', '1:a', ...video, '-r', String(fps), '-g', String(fps * 4), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
        '-t', D, '-shortest', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', out],
      23,
      { signal: scope.signal, cwd: tmp.dir, progress: input.onProgress ? { totalMs: durationMs, onProgress: input.onProgress } : undefined },
    );
    return { durationMs: (await probeFile(out, scope.signal)).durationMs };
  } finally {
    await tmp.cleanup();
  }
}

// ───────────────────────── cover card + speaker labels ─────────────────────────

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Greedy word wrap to at most `lines` lines of `chars` characters (the last one ends with … when cut). */
export function wrapText(text: string, chars: number, lines: number): string[] {
  const words = text.trim().split(/\s+/);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= chars) cur += ' ' + w;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  if (out.length > lines) { const kept = out.slice(0, lines); kept[lines - 1] = `${kept[lines - 1]!.replace(/[.,;:!?]?$/, '')}…`; return kept; }
  return out;
}

export interface EpisodeCardInput { title: string; show: string; hosts: string[]; width: number; height: number; palette: { bg: string; fg: string; accent: string }; font?: string }

/**
 * The waveform video's still background: the show and the title on the left, an artwork tile with a microphone on the
 * right, and room for the waveform (`waveBand`) and the captions below. Plain SVG, so it renders the same everywhere.
 */
export function episodeCardSvg(c: EpisodeCardInput): string {
  const { width: W, height: H, palette: p } = c;
  const font = xml(c.font ? `${c.font}, Inter, 'Segoe UI', Arial, sans-serif` : `Inter, 'Segoe UI', Arial, sans-serif`);
  const u = H / 1080;
  const titleLines = wrapText(c.title, 26, 3);
  const titleSize = Math.round((titleLines.length > 2 ? 66 : 78) * u);
  const tile = Math.round(300 * u);
  const tx = W - tile - Math.round(110 * u), ty = Math.round(110 * u);
  const mic = (x: number, y: number, s: number) => `<g transform="translate(${x},${y}) scale(${s / 100})" fill="none" stroke="${xml(p.fg)}" stroke-width="7" stroke-linecap="round">
    <rect x="35" y="10" width="30" height="50" rx="15" fill="${xml(p.fg)}" fill-opacity="0.92" stroke="none"/><path d="M24 46a26 26 0 0 0 52 0"/><path d="M50 72v16"/><path d="M36 90h28"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${xml(p.bg)}"/><stop offset="1" stop-color="#05050a"/></linearGradient>
    <radialGradient id="glow" cx="0.82" cy="0.22" r="0.55"><stop offset="0" stop-color="${xml(p.accent)}" stop-opacity="0.38"/><stop offset="1" stop-color="${xml(p.accent)}" stop-opacity="0"/></radialGradient>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${xml(p.accent)}"/><stop offset="1" stop-color="${xml(p.bg)}"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <g font-family="${font}">
    <rect x="${Math.round(110 * u)}" y="${Math.round(118 * u)}" rx="${Math.round(22 * u)}" width="${Math.round((c.show.length * 15 + 150) * u)}" height="${Math.round(44 * u)}" fill="${xml(p.accent)}" fill-opacity="0.2" stroke="${xml(p.accent)}" stroke-opacity="0.6"/>
    <circle cx="${Math.round(140 * u)}" cy="${Math.round(140 * u)}" r="${Math.round(7 * u)}" fill="${xml(p.accent)}"/>
    <text x="${Math.round(160 * u)}" y="${Math.round(149 * u)}" font-size="${Math.round(24 * u)}" font-weight="700" letter-spacing="${(2 * u).toFixed(1)}" fill="${xml(p.fg)}">PODCAST · ${xml(c.show.toUpperCase().slice(0, 40))}</text>
    ${titleLines.map((l, k) => `<text x="${Math.round(110 * u)}" y="${Math.round(250 * u + k * titleSize * 1.12)}" font-size="${titleSize}" font-weight="800" fill="${xml(p.fg)}">${xml(l)}</text>`).join('\n    ')}
    <text x="${Math.round(110 * u)}" y="${Math.round(250 * u + titleLines.length * titleSize * 1.12 + 24 * u)}" font-size="${Math.round(30 * u)}" fill="${xml(p.fg)}" fill-opacity="0.7">with ${xml(c.hosts.join(' · ').slice(0, 80))}</text>
  </g>
  <rect x="${tx}" y="${ty}" width="${tile}" height="${tile}" rx="${Math.round(36 * u)}" fill="url(#tile)" stroke="${xml(p.fg)}" stroke-opacity="0.15"/>
  ${mic(tx + tile * 0.22, ty + tile * 0.16, tile * 0.56)}
  <rect x="0" y="${Math.round(H * 0.585)}" width="${W}" height="${Math.round(H * 0.2)}" fill="#000" fill-opacity="0.18"/>
</svg>`;
}

/** Where the waveform sits on the card (inside the darker band). */
export const waveBand = (H: number) => ({ top: Math.round(H * 0.6), height: Math.round(H * 0.17) });

const assTime = (ms: number) => {
  const t = Math.max(0, Math.round(ms / 10));
  const cs = t % 100, s = Math.floor(t / 100) % 60, m = Math.floor(t / 6000) % 60, h = Math.floor(t / 360000);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
};
const assColour = (css: string) => {
  const m = css.trim().match(/^#?([0-9a-f]{6})$/i);
  const hex = m ? m[1]! : 'FFFFFF';
  return `&H00${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}`.toUpperCase();
};

/** The current speaker's name above the waveform, one event per line (from the voice's line spans). */
export function speakersAss(spans: { name: string; role: string; startMs: number; endMs: number }[], o: { width: number; height: number; accent: string; font?: string }): string {
  const { width: W, height: H } = o;
  const size = Math.round(H * 0.04);
  const marginV = Math.round(H * 0.6 - size * 1.5);
  const style = `Style: Speaker,${o.font ?? 'Arial'},${size},${assColour('#FFFFFF')},${assColour(o.accent)},&H00000000,&H64000000,-1,0,0,0,100,100,1,0,1,0,0,7,${Math.round(W * 0.057)},${Math.round(W * 0.057)},${marginV},1`;
  // Merge back-to-back lines of the same person so the label does not flicker.
  const merged: typeof spans = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && last.name === s.name && s.startMs - last.endMs < 1500) last.endMs = s.endMs;
    else merged.push({ ...s });
  }
  const clean = (t: string) => t.replace(/[{}\\\n]/g, ' ');
  const events = merged.map((s) => `Dialogue: 0,${assTime(s.startMs)},${assTime(s.endMs)},Speaker,,0,0,0,,{\\c${assColour(o.accent)}}●{\\c${assColour('#FFFFFF')}} ${clean(s.name)}{\\alpha&H60&\\b0}  ${clean(s.role)}`);
  return ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style, '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', ...events, ''].join('\n');
}
