'use client';
// Voice-over player: real waveform (decoded from the audio file, or drawn from word timings if it cannot be
// decoded), keyboard-seekable timeline and word-by-word highlighting synced to playback (FR-VO-02 timings).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WordTiming } from '../lib/api';
import { fmtClock } from '../lib/content';
import { cx } from './content';
import { Icon } from './icons';

const BARS = 140;

/** Peak per bar from the decoded audio; null when the file cannot be fetched/decoded or is silent. */
function usePeaks(url: string | null) {
  const [peaks, setPeaks] = useState<number[] | null>(null);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    setPeaks(null);
    (async () => {
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        const audio = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(buf);
        const data = audio.getChannelData(0);
        const step = Math.max(1, Math.floor(data.length / BARS));
        const out: number[] = [];
        for (let b = 0; b < BARS; b++) {
          let max = 0;
          for (let i = b * step, end = Math.min(data.length, (b + 1) * step); i < end; i += 4) max = Math.max(max, Math.abs(data[i]));
          out.push(max);
        }
        const top = Math.max(...out);
        if (!cancelled && top > 0.01) setPeaks(out.map((v) => v / top));
      } catch {
        /* cross-origin redirect or undecodable: fall back to the word timeline */
      }
    })();
    return () => { cancelled = true; };
  }, [url]);
  return peaks;
}

/** A plausible envelope from word timings: speech where words are, quiet in the gaps. */
function wordEnvelope(words: WordTiming[], durS: number): number[] {
  const out: number[] = [];
  for (let b = 0; b < BARS; b++) {
    const t0 = (b / BARS) * durS;
    const t1 = ((b + 1) / BARS) * durS;
    const w = words.find((x) => x.e > t0 && x.s < t1);
    const seed = Math.abs(Math.sin(b * 12.9898) * 43758.5453) % 1;
    out.push(w ? 0.35 + 0.65 * (0.4 + 0.6 * seed) * Math.min(1, w.w.length / 6 + 0.3) : 0.06);
  }
  return out;
}

/** Index of the word being spoken at t: the last word that has started (kept lit through short gaps). */
export function wordAt(words: WordTiming[], t: number) {
  let lo = 0;
  let hi = words.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].s <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

export function TrackPlayer({ src, durationMs, words, lang }: { src: string; durationMs: number; words: WordTiming[]; lang: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const transcript = useRef<HTMLParagraphElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [rate, setRate] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [mediaDur, setMediaDur] = useState<number | null>(null);
  const dur = mediaDur && Number.isFinite(mediaDur) ? mediaDur : durationMs / 1000;
  const peaks = usePeaks(src);
  const bars = useMemo(() => peaks ?? wordEnvelope(words, dur), [peaks, words, dur]);
  const active = wordAt(words, t);

  // Smooth highlighting: poll currentTime every frame while playing (timeupdate fires only ~4×/s).
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => { if (audio.current) setT(audio.current.currentTime); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  // Keep the spoken word in view while playing.
  useEffect(() => {
    if (!playing || active < 0) return;
    const el = transcript.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    const box = transcript.current?.parentElement;
    if (el && box) {
      const top = el.offsetTop - box.offsetTop;
      if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 24) box.scrollTo({ top: top - 24, behavior: 'smooth' });
    }
  }, [active, playing]);

  const seek = useCallback((s: number) => {
    const v = Math.max(0, Math.min(dur, s));
    setT(v); // highlight right away, even before the media has loaded
    if (audio.current) {
      try { audio.current.currentTime = v; } catch { /* not seekable yet */ }
    }
  }, [dur]);

  const toggle = async () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) { a.pause(); return; }
    if (t >= dur - 0.05) seek(0);
    try { setError(null); await a.play(); } catch (e) { setError(e instanceof Error && e.name === 'NotAllowedError' ? 'The browser blocked playback. Click play again.' : 'This audio could not be played.'); }
  };

  const onBarKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowUp') seek(t + 2);
    else if (k === 'ArrowLeft' || k === 'ArrowDown') seek(t - 2);
    else if (k === 'PageUp') seek(t + 10);
    else if (k === 'PageDown') seek(t - 10);
    else if (k === 'Home') seek(0);
    else if (k === 'End') seek(dur);
    else if (k === ' ' || k === 'Enter') void toggle();
    else return;
    e.preventDefault();
  };

  const pos = dur ? t / dur : 0;
  return (
    <div className="space-y-4">
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => { setPlaying(false); if (audio.current) setT(audio.current.currentTime); }}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => { if (!playing) setT(e.currentTarget.currentTime); }}
        onLoadedMetadata={(e) => setMediaDur(e.currentTarget.duration)}
        onRateChange={(e) => setRate(e.currentTarget.playbackRate)}
        onError={() => setError('The audio file could not be loaded.')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? 'Pause voice-over' : 'Play voice-over'}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-ink text-ink-fg hover:opacity-90"
        >
          <Icon name={playing ? 'pause' : 'play'} className="h-4 w-4" />
        </button>
        <span className="font-mono text-sm" aria-live="off">{fmtClock(t * 1000)} <span className="text-fg-3">/ {fmtClock(dur * 1000)}</span></span>
        <label className="ml-auto flex items-center gap-2 text-sm text-fg-3">
          Speed
          <select
            className="h-8 rounded-ctl border border-line-2 bg-surface px-2 text-sm text-fg"
            value={rate}
            onChange={(e) => { const r = Number(e.target.value); setRate(r); if (audio.current) audio.current.playbackRate = r; }}
          >
            {[0.75, 1, 1.25, 1.5].map((r) => <option key={r} value={r}>{r}×</option>)}
          </select>
        </label>
        <a href={src} download className="inline-flex h-8 items-center gap-1.5 rounded-ctl px-2 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg"><Icon name="download" className="h-3.5 w-3.5" />Download</a>
      </div>

      {/* Waveform = seek bar. Keyboard: arrows ±2 s, Page Up/Down ±10 s, Home/End, Space plays. */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="Voice-over position"
        aria-valuemin={0}
        aria-valuemax={Math.round(dur)}
        aria-valuenow={Math.round(t)}
        aria-valuetext={`${fmtClock(t * 1000)} of ${fmtClock(dur * 1000)}${active >= 0 ? `, at “${words[active].w}”` : ''}`}
        onKeyDown={onBarKey}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * dur); }}
        className="relative h-20 cursor-pointer select-none rounded-ctl border border-line bg-surface-2 px-1"
      >
        <svg viewBox={`0 0 ${BARS} 40`} preserveAspectRatio="none" className="h-full w-full" aria-hidden>
          {bars.map((v, i) => {
            const h = Math.max(1.5, v * 34);
            return <rect key={i} x={i + 0.2} y={20 - h / 2} width={0.6} height={h} rx={0.3} className={i / BARS <= pos ? 'fill-accent' : 'fill-line-2'} />;
          })}
        </svg>
        <span className="pointer-events-none absolute inset-y-1 w-0.5 rounded-full bg-accent" style={{ left: `calc(${pos * 100}% - 1px)` }} aria-hidden />
        {!peaks && words.length > 0 && <span className="pointer-events-none absolute bottom-1 right-2 text-[10px] text-fg-3">timeline from word timings</span>}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}

      <div>
        <h3 className="mb-1.5 flex items-center justify-between text-sm font-medium text-fg-2">
          Transcript
          <span className="text-xs font-normal text-fg-3">{words.length} timed words · click a word to jump to it</span>
        </h3>
        <div tabIndex={0} role="region" aria-label="Transcript" className="max-h-56 overflow-auto rounded-ctl border border-line px-3 py-2.5">
          {words.length ? (
            <p ref={transcript} lang={lang} aria-label="Transcript with word timings" className="text-md leading-8">
              {words.map((w, i) => (
                <span key={i}>
                  <span
                    data-word
                    data-index={i}
                    aria-current={i === active ? 'true' : undefined}
                    title={`${w.s.toFixed(2)}–${w.e.toFixed(2)} s`}
                    onClick={() => seek(w.s)}
                    className={cx(
                      'cursor-pointer rounded-[4px] px-0.5 transition-colors',
                      i === active ? 'bg-accent text-ink-fg' : i < active ? 'text-fg' : 'text-fg-3 hover:text-fg-2',
                    )}
                  >
                    {w.w}
                  </span>{' '}
                </span>
              ))}
            </p>
          ) : (
            <p className="text-sm text-fg-3">No word timings were stored for this track.</p>
          )}
        </div>
      </div>
    </div>
  );
}
