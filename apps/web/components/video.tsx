'use client';
// AI Video Studio building blocks (Phase 5: FR-VID, FR-MOT, FR-REN, FR-QC; prototype VIEWS.video):
// mode picker with live estimates, stage badges, the sandboxed Motion preview player, scene media with
// hover playback, the edit timeline, the QC report and the audited QC override form.
import { FORMAT, type VideoMode } from '@cf/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { api, type QcCheck, type QcReportView, type Run, type RunEstimate, type SceneStage, type VideoSceneView, type WordTiming } from '../lib/api';
import { ck, fmtClock, fmtUsd, fmtWhen } from '../lib/content';
import { cx } from './content';
import { Icon, type IconName } from './icons';
import { Badge, Button, ErrorBanner, Textarea } from './ui';

// ───────────────────────── video mode ─────────────────────────

export const MODE_INFO: Record<VideoMode, { name: string; short: string; desc: string; icon: IconName }> = {
  cheap: { name: 'Cheap', short: 'Image + Ken Burns', desc: 'An AI image per scene with a slow zoom or pan, rendered locally. Almost free.', icon: 'image' },
  motion: { name: 'Motion', short: 'Animated HTML', desc: 'The AI writes an animated page per scene, rendered frame by frame. Crisp text in brand colours.', icon: 'code' },
  premium: { name: 'Premium', short: 'AI video', desc: 'An AI video model animates each scene. The most realistic, and the most expensive.', icon: 'video' },
};
const MODES: VideoMode[] = ['cheap', 'motion', 'premium'];

const STEP_LABEL: Record<string, string> = { image: 'Image generation', video: 'AI video generation', voice: 'Voice generation', script: 'Script generation', research: 'Content research', storyboard: 'Storyboard' };

/** Why a mode can't run: one line per step that has no available provider (undefined when every step has one). */
export function unavailableReason(e?: RunEstimate): string | undefined {
  const missing = e?.lines.filter((l) => l.providerId === null) ?? [];
  if (!missing.length) return undefined;
  return missing.map((l) => `${STEP_LABEL[l.node] ?? l.node}: ${l.reason ?? 'no provider available'}`).join('\n');
}

/** `unavailable` per mode, built from the three estimates (see unavailableReason). */
export function unavailableByMode(data: Partial<Record<VideoMode, RunEstimate | undefined>>): Partial<Record<VideoMode, string | undefined>> {
  return { cheap: unavailableReason(data.cheap), motion: unavailableReason(data.motion), premium: unavailableReason(data.premium) };
}

/** Three radio cards with a one-line explanation and the run estimate for each mode. A mode with a step that has no
 *  available provider shows "Unavailable" and an info icon with the reason, never a misleading $0.00. */
export function ModePicker({ value, onChange, estimates, unavailable, disabled, legend = 'Video mode', compact }: {
  value: VideoMode; onChange: (m: VideoMode) => void; estimates?: Partial<Record<VideoMode, number | undefined>>; unavailable?: Partial<Record<VideoMode, string | undefined>>; disabled?: boolean; legend?: string; compact?: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled}>
      <legend className="sr-only">{legend}</legend>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-3">
        {MODES.map((m) => {
          const on = value === m;
          const est = estimates?.[m];
          const why = unavailable?.[m];
          return (
            <label
              key={m}
              className={cx(
                'relative flex cursor-pointer flex-col gap-1 rounded-ctl border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
                on ? 'border-accent bg-accent-soft' : 'border-line-2 hover:bg-surface-2',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <input type="radio" name={name} value={m} checked={on} onChange={() => onChange(m)} className="sr-only" />
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-medium"><Icon name={MODE_INFO[m].icon} className="h-4 w-4 text-fg-2" />{MODE_INFO[m].name}</span>
                {why ? (
                  <span className="group/why relative inline-flex items-center gap-1 text-xs font-medium text-warn">
                    Unavailable
                    <span tabIndex={0} role="img" aria-label={`Why unavailable: ${why}`} className="inline-flex rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent" onClick={(e) => e.preventDefault()}>
                      <Icon name="info" className="h-3.5 w-3.5" />
                    </span>
                    <span role="tooltip" className="pointer-events-none absolute right-0 top-full z-20 mt-1 hidden w-64 whitespace-pre-line rounded-ctl border border-line-2 bg-surface-solid px-2.5 py-2 text-left text-xs font-normal text-fg-2 shadow-lg group-hover/why:block group-focus-within/why:block">
                      <span className="mb-1 block font-medium text-fg">This mode can't run yet</span>
                      {why}
                      <span className="mt-1.5 block text-fg-3">Add a real key in AI Model Settings, or pick another mode.</span>
                    </span>
                  </span>
                ) : (
                  <span className="font-mono text-sm text-fg-2" aria-label={est === undefined ? undefined : `estimated ${fmtUsd(est)} per run`}>
                    {est === undefined ? <span className="inline-block h-3 w-10 animate-pulse rounded bg-surface-3" /> : `~${fmtUsd(est)}`}
                  </span>
                )}
              </span>
              <span className="text-xs text-fg-3">{MODE_INFO[m].short}</span>
              {!compact && <span className="text-sm text-fg-2">{MODE_INFO[m].desc}</span>}
              {on && <span className="absolute -top-px right-3 h-0.5 w-8 rounded-b bg-accent" aria-hidden />}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ModeBadge({ mode, overridden }: { mode: VideoMode; overridden?: boolean }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-fg-2"
      title={overridden ? `${MODE_INFO[mode].name}: this scene's own mode` : `${MODE_INFO[mode].name}: the project mode`}
    >
      <Icon name={MODE_INFO[mode].icon} className="h-3 w-3" />{MODE_INFO[mode].name}{overridden && <span className="text-fg-3">· scene</span>}
    </span>
  );
}

const STAGE: Record<SceneStage, { tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'accent'; label: string }> = {
  pending: { tone: 'neutral', label: 'Pending' }, running: { tone: 'accent', label: 'Generating' }, done: { tone: 'ok', label: 'Ready' },
  failed: { tone: 'bad', label: 'Failed' }, waiting: { tone: 'warn', label: 'Waiting' },
};
export const stageLabel = (s: SceneStage) => STAGE[s].label;
export function StageBadge({ stage }: { stage: SceneStage }) {
  return <Badge tone={STAGE[stage].tone}>{stage === 'running' && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden />}{STAGE[stage].label}</Badge>;
}

// ───────────────────────── scene media ─────────────────────────

/** Scene thumbnail; the clip plays muted on hover or keyboard focus. Click opens the full player. */
export function SceneMedia({ scene, onOpen, className }: { scene: VideoSceneView; onOpen?: () => void; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const thumb = scene.clip.thumbUrl ?? scene.image.thumbUrl;
  const busy = scene.clip.stage === 'running' || scene.image.stage === 'running';
  const failed = scene.clip.stage === 'failed' || scene.image.stage === 'failed';
  const play = () => { video.current?.play().catch(() => { /* not loaded yet or blocked: the poster stays */ }); };
  const stop = () => { const v = video.current; if (v) { v.pause(); try { v.currentTime = 0; } catch { /* not seekable */ } } };
  const body = (
    <>
      {scene.clip.url ? (
        <video ref={video} src={scene.clip.url} poster={thumb ?? undefined} muted loop playsInline preload="none" className="h-full w-full object-cover" aria-hidden />
      ) : thumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumb} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
      ) : (
        <span className="grid h-full w-full place-items-center text-fg-3"><Icon name={MODE_INFO[scene.mode].icon} className="h-6 w-6" /></span>
      )}
      {busy && (
        <span className="absolute inset-x-0 bottom-0 h-1 overflow-hidden bg-black/20" aria-hidden>
          <span className="block h-full w-1/3 animate-indeterminate rounded-full bg-accent" />
        </span>
      )}
      {failed && <span className="absolute inset-0 grid place-items-center bg-bad/25 text-white" aria-hidden><Icon name="alert" className="h-6 w-6 drop-shadow" /></span>}
      {scene.clip.url && (
        <span className="absolute bottom-1.5 left-1.5 grid h-6 w-6 place-items-center rounded-full bg-black/55 text-white opacity-90 group-hover:opacity-100" aria-hidden>
          <Icon name="play" className="h-3 w-3" />
        </span>
      )}
      <span className="absolute left-1.5 top-1.5 rounded bg-black/55 px-1.5 py-0.5 font-mono text-[10px] text-white" aria-hidden>S{scene.sceneNo}</span>
    </>
  );
  const box = cx('group relative aspect-[9/16] shrink-0 overflow-hidden rounded-ctl bg-surface-3', className);
  if (!scene.clip.url || !onOpen) return <div className={box}>{body}</div>;
  return (
    <button type="button" onClick={onOpen} onMouseEnter={play} onMouseLeave={stop} onFocus={play} onBlur={stop} aria-label={`Play the scene ${scene.sceneNo} clip`} className={box}>
      {body}
    </button>
  );
}

// ───────────────────────── Motion preview ─────────────────────────

type PreviewState = { t: number; duration: number; playing: boolean };

/**
 * Sandboxed Motion preview (FR-MOT-04). The HTML runs in an iframe with sandbox="allow-scripts" only (no
 * allow-same-origin), served from the storage origin, so it cannot touch the app's cookies or storage.
 * It is laid out at the render size and scaled down with a CSS transform; play / pause / seek go in with
 * postMessage and the playhead comes back the same way (only messages from this frame are trusted).
 */
export function MotionPlayer({ src, label, durationMs, width = FORMAT.width, height = FORMAT.height, className }: {
  src: string; label: string; durationMs?: number; width?: number; height?: number; className?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // The signed preview URL changes on every refetch; keep the first one so the frame does not reload under you.
  const [frameSrc, setFrameSrc] = useState(src);
  const [nonce, setNonce] = useState(0);
  const [scale, setScale] = useState(0);
  const [st, setSt] = useState<PreviewState | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(el.clientWidth / width);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data as { cf?: unknown; t?: unknown; duration?: unknown; playing?: unknown } | null;
      if (!m || typeof m !== 'object' || m.cf !== 'state') return;
      setSt({ t: Number(m.t) || 0, duration: Number(m.duration) || 0, playing: m.playing === true });
      setScrub(null);
      setStalled(false);
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);

  // No word from the page in 12 s: it failed to load (expired link, broken HTML). Offer a reload.
  useEffect(() => {
    if (st) return;
    const t = setTimeout(() => setStalled(true), 12_000);
    return () => clearTimeout(t);
  }, [st, nonce]);

  // Not loaded yet and a fresher signed URL arrived (a cached one may have expired): use it.
  const loaded = !!st;
  useEffect(() => { if (!loaded) setFrameSrc(src); }, [src, loaded]);

  const send = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(m, '*');
  const reload = () => { setSt(null); setStalled(false); setFrameSrc(src); setNonce((n) => n + 1); };
  const dur = st?.duration || (durationMs ? durationMs / 1000 : 0);
  const t = scrub ?? st?.t ?? 0;
  const fmt = (s: number) => `${fmtClock(Math.floor(s) * 1000)}.${Math.floor((s % 1) * 10)}`;

  return (
    <div className={cx('space-y-2', className)}>
      <div ref={box} className="relative w-full overflow-hidden rounded-ctl bg-black" style={{ aspectRatio: `${width} / ${height}` }}>
        <iframe
          key={nonce}
          ref={frame}
          src={frameSrc}
          title={`${label} (sandboxed Motion preview)`}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          loading="lazy"
          tabIndex={-1}
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
          style={{ width, height, transform: `scale(${scale})`, visibility: scale ? 'visible' : 'hidden' }}
        />
        {!st && (
          <div className="absolute inset-0 grid place-items-center bg-black/60 p-3 text-center text-xs text-white">
            {stalled ? (
              <span className="space-y-2">
                <span className="block">The preview did not respond.</span>
                <button type="button" onClick={reload} className="rounded-ctl bg-white/15 px-2.5 py-1 font-medium hover:bg-white/25">Reload preview</button>
              </span>
            ) : <span role="status">Loading preview…</span>}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!st}
          onClick={() => send(st?.playing ? { cf: 'pause' } : { cf: 'play' })}
          aria-label={`${st?.playing ? 'Pause' : 'Play'} ${label}`}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink text-ink-fg hover:opacity-90 disabled:opacity-40"
        >
          <Icon name={st?.playing ? 'pause' : 'play'} className="h-3.5 w-3.5" />
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(0.01, dur)}
          step={0.01}
          value={Math.min(t, Math.max(0.01, dur))}
          disabled={!st}
          onChange={(e) => { const v = Number(e.target.value); setScrub(v); send({ cf: 'seek', t: v }); }}
          aria-label={`${label} position`}
          aria-valuetext={`${fmt(t)} of ${fmt(dur)}`}
          className="min-w-0 flex-1 accent-[var(--accent)]"
        />
        <span className="shrink-0 font-mono text-xs text-fg-3" aria-hidden>{fmt(t)} / {fmt(dur)}</span>
      </div>
    </div>
  );
}

// ───────────────────────── edit timeline ─────────────────────────

/**
 * The assembled edit (prototype "Auto edit & render" timeline): scenes proportional to their length with
 * thumbnails, the voice-over with its words, and the captions. Follows the final video's playhead; click a
 * scene to jump there.
 */
export function Timeline({ scenes, voice, totalMs, t, onSeek }: {
  scenes: VideoSceneView[]; voice: { durationMs: number; words: WordTiming[]; label: string } | null; totalMs: number; t: number | null; onSeek?: (ms: number) => void;
}) {
  const total = Math.max(1, totalMs);
  const pct = (ms: number) => `${Math.max(0, Math.min(100, (ms / total) * 100))}%`;
  let at = 0;
  const segs = scenes.map((s) => { const start = at; at += s.durationMs; return { s, start, end: at }; });
  const head = t !== null ? <span className="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 rounded-full bg-accent" style={{ left: pct(t) }} aria-hidden /> : null;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * total);
  const lane = 'relative h-11 overflow-hidden rounded-ctl bg-surface-2';
  return (
    <div className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 sm:grid-cols-[72px_minmax(0,1fr)]">
      <span />
      <div className="relative h-4 text-[10px] text-fg-3" aria-hidden>
        {ticks.map((ms, i) => (
          <span key={i} className={cx('absolute top-0 font-mono', i === 0 ? '' : i === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2')} style={{ left: pct(ms) }}>{fmtClock(ms)}</span>
        ))}
      </div>

      <span className="text-xs font-medium text-fg-2">Video</span>
      <div className={lane} role="group" aria-label="Video lane: scenes">
        {segs.map(({ s, start, end }) => {
          const thumb = s.clip.thumbUrl ?? s.image.thumbUrl;
          return (
            <button
              key={s.sceneNo}
              type="button"
              onClick={() => onSeek?.(start)}
              disabled={!onSeek}
              aria-label={`Scene ${s.sceneNo}, ${fmtClock(start)} to ${fmtClock(end)}`}
              title={`Scene ${s.sceneNo} · ${fmtClock(start)}–${fmtClock(end)}${s.caption ? ` · ${s.caption}` : ''}`}
              className={cx(
                'absolute inset-y-0 overflow-hidden border-r-2 border-surface bg-surface-3 bg-cover bg-center text-left',
                s.clip.stage === 'failed' && 'ring-2 ring-inset ring-bad', onSeek && 'hover:brightness-110',
              )}
              style={{ left: pct(start), width: pct(end - start), backgroundImage: thumb ? `url("${thumb}")` : undefined }}
            >
              <span className="absolute left-1 top-1 rounded bg-black/55 px-1 font-mono text-[10px] text-white">S{s.sceneNo}</span>
            </button>
          );
        })}
        {head}
      </div>

      <span className="text-xs font-medium text-fg-2">Voice</span>
      <div className={lane} aria-label={voice ? `Voice lane: ${voice.label}, ${fmtClock(voice.durationMs)}` : 'Voice lane: no voice-over'} role="img">
        {voice ? (
          <>
            <span className="absolute inset-y-1.5 left-0 rounded-[6px] bg-info-soft" style={{ width: pct(voice.durationMs) }} />
            {voice.words.map((w, i) => (
              <span key={i} className="absolute top-1/2 h-4 -translate-y-1/2 rounded-full bg-info/60" style={{ left: pct(w.s * 1000), width: `max(2px, ${pct((w.e - w.s) * 1000)})` }} />
            ))}
            <span className="absolute left-1.5 top-1 truncate text-[10px] text-fg-2">{voice.label}</span>
          </>
        ) : <span className="absolute inset-0 grid place-items-center text-xs text-fg-3">No voice-over</span>}
        {head}
      </div>

      <span className="text-xs font-medium text-fg-2">Captions</span>
      <div className={lane} role="img" aria-label={`Captions lane: ${segs.filter((x) => x.s.caption).length} captions`}>
        {segs.map(({ s, start, end }) => s.caption && (
          <span key={s.sceneNo} className="absolute inset-y-1.5 overflow-hidden rounded-[6px] border border-line bg-surface px-1 text-[10px] leading-[30px] text-fg-2" style={{ left: `calc(${pct(start)} + 2px)`, width: `calc(${pct(end - start)} - 4px)` }} title={s.caption}>
            {s.caption}
          </span>
        ))}
        {head}
      </div>
    </div>
  );
}

// ───────────────────────── quality check ─────────────────────────

const QC_TONE = { pass: { icon: 'check', cls: 'text-ok', badge: 'ok', label: 'Pass' }, warn: { icon: 'alert', cls: 'text-warn', badge: 'warn', label: 'Warning' }, fail: { icon: 'x', cls: 'text-bad', badge: 'bad', label: 'Fail' } } as const;
export const qcLabel = (r: QcCheck['result']) => QC_TONE[r].label;

export function QcBadge({ status }: { status: 'pending' | 'pass' | 'warn' | 'fail' | 'overridden' }) {
  if (status === 'pending') return <Badge>QC pending</Badge>;
  if (status === 'overridden') return <Badge tone="info">QC overridden</Badge>;
  return <Badge tone={QC_TONE[status].badge}>QC {QC_TONE[status].label.toLowerCase()}</Badge>;
}

export function QcChecks({ checks, label = 'Quality checks' }: { checks: QcCheck[]; label?: string }) {
  const order = { fail: 0, warn: 1, pass: 2 };
  return (
    <ul aria-label={label} className="divide-y divide-line">
      {[...checks].sort((a, b) => order[a.result] - order[b.result]).map((c) => {
        const tone = QC_TONE[c.result];
        return (
          <li key={c.id} className="flex items-start gap-3 py-2.5">
            <span className={cx('mt-0.5 shrink-0', tone.cls)}><Icon name={tone.icon} className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-base font-medium">{c.label}</span>
              <span className="block break-words text-sm text-fg-2">{c.detail}</span>
              {/* docs/29 §7 V7: a per-scene check names the scenes it blames; failing ones are remade automatically (twice at most). */}
              {!!c.scenes?.length && (
                <span className="mt-1.5 flex flex-wrap items-center gap-1" aria-label={`Scenes: ${c.scenes.join(', ')}`}>
                  {c.scenes.map((n) => (
                    <a key={n} href="#scenes" className={cx('rounded-[6px] px-1.5 py-0.5 text-xs font-medium hover:underline', c.result === 'fail' ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-fg-2')}>Scene {n}</a>
                  ))}
                  {c.id === 'scene_content' && c.result === 'fail' && <span className="text-xs text-fg-3">Failing scenes are regenerated automatically up to twice; after that you decide.</span>}
                </span>
              )}
            </span>
            <Badge tone={tone.badge}>{tone.label}</Badge>
          </li>
        );
      })}
    </ul>
  );
}

/** docs/34 Phase 5: an honest report lists what automatic QC did not check, so "pass" is never read as "all verified". */
export function QcUnchecked({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="border-t border-line py-3" role="region" aria-label="Not checked automatically">
      <p className="flex items-center gap-2 text-sm font-medium text-fg-2"><Icon name="eye" className="h-4 w-4" />Not checked automatically. A person should look at these:</p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-9 text-sm text-fg-3">
        {items.map((x) => <li key={x}>{x}</li>)}
      </ul>
    </div>
  );
}

export function qcCounts(r: QcReportView) {
  return { pass: r.checks.filter((c) => c.result === 'pass').length, warn: r.checks.filter((c) => c.result === 'warn').length, fail: r.checks.filter((c) => c.result === 'fail').length };
}

/**
 * FR-QC-02: an editor or admin overrides a failing QC report with a reason (≥ 10 characters). Audited; a run
 * waiting at the QC gate continues to client approval.
 */
export function QcOverrideForm({ projectId, versionId, version, onDone }: { projectId: string; versionId: string; version: number; onDone?: (r: Run | null) => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const id = useId();
  const len = reason.trim().length;
  const m = useMutation({
    mutationFn: async () => (await api<Run | null>(`/versions/${versionId}/qc/override`, { method: 'POST', body: { reason: reason.trim() } })).data,
    onSuccess: (r) => {
      if (r) { qc.setQueryData(['run', r.id], r); qc.invalidateQueries({ queryKey: ['run-events', r.id] }); }
      qc.invalidateQueries({ queryKey: ['runs'] });
      qc.invalidateQueries({ queryKey: ck.all(projectId) });
      setReason('');
      onDone?.(r ?? null);
    },
  });
  return (
    <form
      aria-label="Override quality check"
      className="space-y-2"
      onSubmit={(e) => { e.preventDefault(); if (len >= 10 && !m.isPending) m.mutate(); }}
    >
      <label htmlFor={id} className="block text-sm font-medium text-fg-2">Reason for overriding v{version}</label>
      <Textarea
        id={id}
        rows={3}
        maxLength={1000}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="e.g. The 2 s silence at the start is intentional: it is the brand's sound logo."
        aria-describedby={`${id}-hint`}
        aria-invalid={(len > 0 && len < 10) || undefined}
      />
      <p id={`${id}-hint`} className="flex flex-wrap justify-between gap-2 text-xs text-fg-3">
        <span><Icon name="lock" className="mr-1 inline h-3 w-3 align-[-2px]" />Recorded in the audit log with your name and the time.</span>
        <span className={cx('font-mono', len > 0 && len < 10 && 'text-bad')}>{len} / 1000{len < 10 ? ` · at least 10` : ''}</span>
      </p>
      <ErrorBanner error={m.error} />
      <Button type="submit" variant="danger" disabled={len < 10 || m.isPending}>{m.isPending ? 'Overriding…' : 'Override and continue'}</Button>
    </form>
  );
}

export function OverrideNote({ report }: { report: QcReportView }) {
  if (!report.override) return null;
  return (
    <div role="note" aria-label="QC override" className="flex gap-2.5 rounded-card border border-info/30 bg-info-soft px-4 py-3 text-base">
      <Icon name="shield" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
      <p className="min-w-0 text-fg-2">
        <b className="font-medium text-fg">Overridden by {report.override.by}</b> · {fmtWhen(report.override.at)}
        <span className="mt-0.5 block break-words">“{report.override.reason}”</span>
      </p>
    </div>
  );
}

// ───────────────────────── tabs ─────────────────────────

/** ARIA tabs (arrow keys move between tabs). The strip scrolls sideways on phones without widening the page. */
export function Tabs<T extends string>({ label, tabs, value, onChange, idBase }: {
  label: string; idBase: string; value: T; onChange: (v: T) => void; tabs: { id: T; label: string; icon?: IconName; extra?: React.ReactNode }[];
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (n === null) return;
    e.preventDefault();
    const next = tabs[(n + tabs.length) % tabs.length];
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`#${idBase}-tab-${next.id}`)?.focus();
  };
  return (
    <div className="relative overflow-x-auto [scrollbar-width:none]">
      <div ref={list} role="tablist" aria-label={label} className="flex min-w-max gap-1 border-b border-line">
        {tabs.map((t, i) => {
          const on = t.id === value;
          return (
            <button
              key={t.id}
              id={`${idBase}-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`${idBase}-panel-${t.id}`}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(t.id)}
              onKeyDown={(e) => onKey(e, i)}
              className={cx('-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm', on ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg')}
            >
              {t.icon && <Icon name={t.icon} className="hidden h-4 w-4 sm:block" />}
              {t.label}
              {t.extra}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Copyable short hash: shows the first 12 characters, copies all 64. */
export function Hash({ value, label = 'SHA-256' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <code className="truncate font-mono text-xs" title={`${label} ${value}`}>{value.slice(0, 12)}…</code>
      <button
        type="button"
        onClick={() => { navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }}
        aria-label={`Copy the full ${label} checksum`}
        className="rounded p-0.5 text-fg-3 hover:bg-surface-2 hover:text-fg"
      >
        <Icon name={copied ? 'check' : 'copy'} className="h-3.5 w-3.5" />
      </button>
      {copied && <span role="status" className="sr-only">Copied</span>}
    </span>
  );
}
