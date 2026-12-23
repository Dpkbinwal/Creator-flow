'use client';
// Review building blocks shared by the team's Client Approval page and the public review portal (FR-APR-02/03;
// prototype reviewerHtml / stageHtml / scrubHtml): a 9:16 player with comment markers on its timeline, a threaded
// comment list pinned to timestamps (click to seek), a composer that pins to the player's current time, and status
// badges. No data-layer imports here, so the portal bundle stays free of the app's session and socket code.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ApprovalStatus, ReviewCommentView, SceneSpan } from '../lib/api';
import { Icon } from './icons';
import { Badge, Button, Textarea } from './ui';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ───────────────────────── formatting ─────────────────────────

/** 7 400 ms → "0:07". */
export const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const fmtWhen = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
/** "just now", "5 min ago", "3 h ago", "2 days ago", then the date. Future times read "in 3 days". */
export function fmtAgo(iso: string, now = Date.now()) {
  const d = new Date(iso).getTime() - now;
  const a = Math.abs(d);
  const fut = d > 0;
  const say = (n: number, u: string) => (fut ? `in ${n} ${u}` : `${n} ${u} ago`);
  if (a < 60_000) return fut ? 'in a moment' : 'just now';
  if (a < 3_600_000) return say(Math.round(a / 60_000), 'min');
  if (a < 86_400_000) return say(Math.round(a / 3_600_000), 'h');
  if (a < 14 * 86_400_000) { const n = Math.round(a / 86_400_000); return say(n, n === 1 ? 'day' : 'days'); }
  return fmtDay(iso);
}
export const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

// ───────────────────────── status ─────────────────────────

export const APPROVAL_LABEL: Record<ApprovalStatus, string> = {
  pending: 'Awaiting review', changes_requested: 'Changes requested', approved: 'Approved', void: 'Replaced',
};
const APPROVAL_TONE: Record<ApprovalStatus, 'warn' | 'ok' | 'neutral' | 'info'> = { pending: 'warn', changes_requested: 'info', approved: 'ok', void: 'neutral' };

export function ApprovalBadge({ status, newerVersion }: { status: ApprovalStatus; newerVersion?: number | null }) {
  return (
    <span data-testid="approval-status" data-status={status} className="contents">
      <Badge tone={APPROVAL_TONE[status]}>
        <span className={cx('mr-1.5 inline-block h-1.5 w-1.5 rounded-full', status === 'approved' ? 'bg-ok' : status === 'pending' ? 'bg-warn' : status === 'changes_requested' ? 'bg-info' : 'bg-fg-3')} aria-hidden />
        {status === 'void' ? (newerVersion ? `Replaced by v${newerVersion}` : 'Withdrawn') : APPROVAL_LABEL[status]}
      </Badge>
    </span>
  );
}

// ───────────────────────── player ─────────────────────────

export interface PlayerApi {
  /** Callback ref for the <video>. */
  ref: (el: HTMLVideoElement | null) => void;
  el: HTMLVideoElement | null;
  t: number; // ms
  duration: number; // ms
  playing: boolean;
  buffering: boolean;
  seek: (ms: number) => void;
  toggle: () => void;
  pause: () => void;
}

/** State for one <video>: the parent owns it, so comments elsewhere on the page can seek and read the time. */
export function usePlayer(fallbackDurationMs?: number | null): PlayerApi {
  const [el, ref] = useState<HTMLVideoElement | null>(null);
  const [t, setT] = useState(0);
  const [duration, setDuration] = useState(fallbackDurationMs ?? 0);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);

  useEffect(() => {
    const v = el;
    if (!v) return;
    const time = () => setT(Math.round(v.currentTime * 1000));
    const meta = () => { if (Number.isFinite(v.duration) && v.duration > 0) setDuration(Math.round(v.duration * 1000)); };
    const play = () => setPlaying(true);
    const pause = () => setPlaying(false);
    const wait = () => setBuffering(true);
    const ready = () => setBuffering(false);
    const evs: [string, () => void][] = [
      ['timeupdate', time], ['seeked', time], ['loadedmetadata', meta], ['durationchange', meta], ['play', play], ['pause', pause], ['ended', pause],
      ['waiting', wait], ['playing', ready], ['canplay', ready], ['error', ready],
    ];
    evs.forEach(([e, f]) => v.addEventListener(e, f));
    meta();
    return () => evs.forEach(([e, f]) => v.removeEventListener(e, f));
  }, [el]);

  const seek = useCallback((ms: number) => {
    const v = el;
    const max = duration || ms;
    const at = Math.max(0, Math.min(ms, max));
    setT(at);
    if (v) { try { v.currentTime = at / 1000; } catch { /* metadata not loaded yet */ } }
  }, [duration, el]);
  const toggle = useCallback(() => {
    const v = el;
    if (!v) return;
    if (v.paused) { if (v.ended) v.currentTime = 0; v.play().catch(() => { /* autoplay policy or not loaded */ }); } else v.pause();
  }, [el]);
  const pause = useCallback(() => { el?.pause(); }, [el]);
  return { ref, el, t, duration, playing, buffering, seek, toggle, pause };
}

type Marker = { id: string; atMs: number; label: string; tone: 'open' | 'resolved' | 'decision' | 'team' };

export function markersFrom(comments: ReviewCommentView[]): Marker[] {
  return comments
    .filter((c) => !c.parentId)
    .map((c) => ({
      id: c.id,
      atMs: c.atMs,
      label: `${fmtClock(c.atMs)} · ${c.authorName}: ${c.body}`,
      tone: c.isDecision ? 'decision' : c.resolvedAt ? 'resolved' : c.authorKind === 'team' ? 'team' : 'open',
    }));
}

/**
 * The 9:16 review player (max 70 vh): poster, a big play button, a scrub bar with a marker per comment (click a
 * marker to jump there), time, mute and full screen. Keyboard: Space / K play-pause, J / L ±5 s, arrows ±1 s.
 */
export function ReviewPlayer({ player, src, poster, label, comments, activeId, onMarker, globalKeys, className, brand, size, scenes }: {
  player: PlayerApi; src: string; poster?: string | null; label: string; comments: ReviewCommentView[]; activeId?: string | null;
  /** docs/35 G11: scene bands under the scrub bar (click one to jump to its start). */
  scenes?: SceneSpan[];
  onMarker?: (id: string) => void; globalKeys?: boolean; className?: string; brand?: React.ReactNode;
  /** docs/29 V9: the video's frame; the player takes its shape (9:16 when unknown). */
  size?: { width?: number | null; height?: number | null } | null;
}) {
  const shape = frameStyle(size);
  const { ref, el, t, duration, playing, buffering, seek, toggle } = player;
  const [muted, setMuted] = useState(false);
  const [failed, setFailed] = useState(false);
  const rail = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const markers = useMemo(() => markersFrom(comments), [comments]);
  const sceneOfT = scenes?.find((s) => t >= s.startMs && t < s.endMs)?.sceneNo ?? null;
  // Signed URLs change on every refetch; swapping them would reload the video and lose the position. Keep the first
  // one unless the file itself changes, or loading failed (then the fresh URL is used on "Try again").
  const [file, setFile] = useState({ src, poster });
  const path = (u?: string | null) => (u ?? '').split('?')[0];
  useEffect(() => {
    if (path(src) !== path(file.src)) setFile({ src, poster });
  }, [src, poster, file.src]);
  const total = Math.max(1, duration);
  const pct = (ms: number) => `${Math.max(0, Math.min(100, (ms / total) * 100))}%`;

  const fromPointer = (clientX: number) => {
    const r = rail.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    seek(((clientX - r.left) / r.width) * total);
  };
  const onKey = (e: React.KeyboardEvent | KeyboardEvent) => {
    const k = e.key.toLowerCase();
    const step = k === 'j' ? -5000 : k === 'l' ? 5000 : e.key === 'ArrowLeft' ? -1000 : e.key === 'ArrowRight' ? 1000 : 0;
    if (step) { e.preventDefault(); seek(t + step); return true; }
    if (e.key === 'Home') { e.preventDefault(); seek(0); return true; }
    if (e.key === 'End') { e.preventDefault(); seek(total); return true; }
    if (k === 'k' || e.key === ' ') { e.preventDefault(); toggle(); return true; }
    return false;
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;

  // On the portal the shortcuts work anywhere on the page, except while typing or on another control.
  useEffect(() => {
    if (!globalKeys) return;
    const on = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(el.tagName) || el.getAttribute('role') === 'slider')) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (['j', 'l', 'k', ' '].includes(e.key.toLowerCase())) keyRef.current(e);
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, [globalKeys]);

  const fullscreen = () => {
    const v = el as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
    if (frame.current?.requestFullscreen) frame.current.requestFullscreen().catch(() => v?.webkitEnterFullscreen?.());
    else v?.webkitEnterFullscreen?.(); // iPhone Safari: native full screen on the video itself
  };

  return (
    <div className={cx('flex flex-col gap-2.5', className)} role="region" aria-label={`${label} player`}>
      <div ref={frame} className="relative mx-auto w-full max-h-[70vh] overflow-hidden rounded-[14px] bg-black" style={shape}>
        <video
          ref={ref}
          src={file.src}
          poster={file.poster ?? undefined}
          playsInline
          preload="metadata"
          muted={muted}
          onClick={toggle}
          onError={() => setFailed(true)}
          onLoadedData={() => setFailed(false)}
          aria-label={label}
          data-review-player
          className="h-full w-full cursor-pointer object-contain"
        />
        {brand && <span className="pointer-events-none absolute right-3 top-3">{brand}</span>}
        {!playing && !failed && (
          <button
            type="button"
            onClick={toggle}
            aria-label={`Play ${label}`}
            className="absolute inset-0 m-auto grid h-16 w-16 place-items-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-transform hover:scale-105 focus-visible:scale-105"
          >
            <Icon name="play" className="ml-0.5 h-6 w-6" />
          </button>
        )}
        {buffering && playing && (
          <span role="status" className="absolute left-3 top-3 rounded-md bg-black/55 px-2 py-1 text-xs text-white">Buffering…</span>
        )}
        {failed && (
          <div role="alert" className="absolute inset-0 grid place-items-center bg-black/70 p-4 text-center text-sm text-white">
            <span className="space-y-2">
              <span className="block">The video could not be loaded.</span>
              <button type="button" onClick={() => { setFailed(false); setFile({ src, poster }); requestAnimationFrame(() => el?.load()); }} className="rounded-ctl bg-white/15 px-3 py-1.5 font-medium hover:bg-white/25">Try again</button>
            </span>
          </div>
        )}
      </div>

      {/* Scrub bar with comment markers. The markers are a separate layer of buttons so the slider stays a single control. */}
      <div className="relative h-8 select-none">
        <div
          ref={rail}
          role="slider"
          tabIndex={0}
          aria-label={`${label} position`}
          aria-valuemin={0}
          aria-valuemax={Math.round(total / 1000)}
          aria-valuenow={Math.round(t / 1000)}
          aria-valuetext={`${fmtClock(t)} of ${fmtClock(total)}`}
          onKeyDown={(e) => { onKey(e); }}
          onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); fromPointer(e.clientX); }}
          onPointerMove={(e) => { if (e.buttons === 1) fromPointer(e.clientX); }}
          className="absolute inset-0 cursor-pointer touch-none rounded-md focus-visible:outline-offset-4"
        >
          <span className="absolute inset-x-0 top-[14px] h-1 rounded-full bg-surface-3" />
          <span className="absolute left-0 top-[14px] h-1 rounded-full bg-accent" style={{ width: pct(t) }} />
          <span className="absolute top-[9px] h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-fg shadow-[0_0_0_3px_var(--accent-soft)]" style={{ left: pct(t) }} />
        </div>
        {scenes?.map((s, i) => (
          <button
            key={s.sceneNo}
            type="button"
            data-testid="scene-band"
            title={`Scene ${s.sceneNo} · ${fmtClock(s.startMs)}–${fmtClock(s.endMs)}`}
            aria-label={`Jump to scene ${s.sceneNo} at ${fmtClock(s.startMs)}`}
            onClick={() => seek(s.startMs)}
            className={cx('absolute bottom-0 h-[5px] rounded-[2px] hover:h-[7px] focus-visible:outline-offset-2', i % 2 ? 'bg-fg/25' : 'bg-fg/15', sceneOfT === s.sceneNo && '!bg-accent/70')}
            style={{ left: `calc(${pct(s.startMs)} + 1px)`, width: `calc(${pct(s.endMs - s.startMs)} - 2px)` }}
          />
        ))}
        {markers.map((m) => (
          <button
            key={m.id}
            type="button"
            title={m.label}
            aria-label={`Jump to comment at ${m.label}`}
            onClick={() => { seek(m.atMs); onMarker?.(m.id); }}
            className={cx(
              'absolute top-[6px] h-5 w-3 -translate-x-1/2 rounded-[3px] before:absolute before:inset-x-[4px] before:inset-y-0 before:rounded-sm',
              m.tone === 'decision' ? 'before:bg-bad' : m.tone === 'resolved' ? 'before:bg-fg-3' : m.tone === 'team' ? 'before:bg-info' : 'before:bg-warn',
              activeId === m.id && 'ring-2 ring-accent',
            )}
            style={{ left: pct(m.atMs) }}
          />
        ))}
      </div>

      <div className="flex items-center gap-2">
        <Button variant="secondary" className="!h-8 !px-2.5 !text-sm" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          <Icon name={playing ? 'pause' : 'play'} className="h-3.5 w-3.5" /><span aria-hidden>{playing ? 'Pause' : 'Play'}</span>
        </Button>
        <span className="font-mono text-sm tabular-nums text-fg-2" aria-hidden>{fmtClock(t)} / {fmtClock(total)}</span>
        {sceneOfT !== null && <span className="text-xs text-fg-3" data-testid="player-scene">Scene {sceneOfT}</span>}
        <span className="flex-1" />
        <button type="button" onClick={() => setMuted((m) => !m)} aria-pressed={muted} aria-label={muted ? 'Unmute' : 'Mute'} className="grid h-8 w-8 place-items-center rounded-ctl text-fg-2 hover:bg-surface-2 hover:text-fg">
          <Icon name={muted ? 'mute' : 'volume'} className="h-4 w-4" />
        </button>
        <button type="button" onClick={fullscreen} aria-label="Full screen" className="grid h-8 w-8 place-items-center rounded-ctl text-fg-2 hover:bg-surface-2 hover:text-fg">
          <Icon name="expand" className="h-4 w-4" />
        </button>
      </div>
      {markers.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-3">
          <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm bg-warn" aria-hidden />Client comment</span>
          <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm bg-bad" aria-hidden />Change request</span>
          <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm bg-info" aria-hidden />Team note</span>
          <span className="inline-flex items-center gap-1"><span className="h-2.5 w-1 rounded-sm bg-fg-3" aria-hidden />Resolved</span>
        </p>
      )}
    </div>
  );
}

// ───────────────────────── captions ─────────────────────────

/** The caption text with times (click one to jump there); the line playing now is highlighted. */
export function Captions({ captions, player }: { captions: { startMs: number; endMs: number; text: string }[]; player: PlayerApi }) {
  const sorted = useMemo(() => [...captions].sort((a, b) => a.startMs - b.startMs), [captions]);
  if (!sorted.length) return null;
  const nowIdx = sorted.findIndex((c) => player.t >= c.startMs && player.t < c.endMs);
  return (
    <details className="group rounded-card border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="font-medium">Caption text <span className="font-mono text-sm text-fg-3">{sorted.length}</span></span>
        <Icon name="down" className="h-4 w-4 text-fg-3 transition-transform group-open:rotate-180" />
      </summary>
      <ol aria-label="Captions" className="divide-y divide-line border-t border-line">
        {sorted.map((c, i) => (
          <li key={i} className={cx('flex gap-3 px-4 py-2', i === nowIdx && 'bg-accent-soft')}>
            <TimeChip ms={c.startMs} onSeek={player.seek} />
            <span className="min-w-0 break-words text-base">{c.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

// ───────────────────────── comments ─────────────────────────

/** docs/29 V9: a player frame in the video's own shape, at most 70 % of the viewport high. */
export function frameStyle(size?: { width?: number | null; height?: number | null } | null): React.CSSProperties {
  const w = size?.width && size.width > 0 ? size.width : 9;
  const h = size?.height && size.height > 0 ? size.height : 16;
  return { aspectRatio: `${w} / ${h}`, maxWidth: `calc(70vh * ${w} / ${h})` };
}

/** "9:16", "16:9" or "1:1" for a frame size (9:16 when unknown). */
export function ratioLabel(width?: number | null, height?: number | null): string {
  if (!width || !height) return '9:16';
  return width > height ? '16:9' : width === height ? '1:1' : '9:16';
}

export function TimeChip({ ms, onSeek }: { ms: number; onSeek?: (ms: number) => void }) {
  const cls = 'rounded-[5px] bg-accent-soft px-1.5 py-px font-mono text-xs text-accent';
  if (!onSeek) return <span className={cls}>{fmtClock(ms)}</span>;
  return (
    <button type="button" onClick={() => onSeek(ms)} aria-label={`Jump to ${fmtClock(ms)}`} className={cx(cls, 'hover:bg-accent hover:text-white')}>
      {fmtClock(ms)}
    </button>
  );
}

/**
 * Comments pinned to timestamps, oldest moment first, with replies under each (FR-APR-03). Clicking a comment's
 * time jumps the player. Replies and Resolve are offered when the caller passes handlers.
 */
export function CommentThread({ comments, onSeek, activeId, onReply, onResolve, viewer, empty = 'No comments yet.' }: {
  comments: ReviewCommentView[]; onSeek?: (ms: number, id: string) => void; activeId?: string | null;
  onReply?: (parent: ReviewCommentView, body: string) => Promise<unknown>; onResolve?: (c: ReviewCommentView) => Promise<unknown>;
  viewer: 'client' | 'team'; empty?: string;
}) {
  const top = useMemo(
    () => comments.filter((c) => !c.parentId || !comments.some((p) => p.id === c.parentId)).sort((a, b) => a.atMs - b.atMs || a.createdAt.localeCompare(b.createdAt)),
    [comments],
  );
  const repliesOf = (id: string) => comments.filter((c) => c.parentId === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!comments.length) return <p className="py-4 text-base text-fg-3">{empty}</p>;
  return (
    <ul aria-label="Comments" className="divide-y divide-line">
      {top.map((c) => (
        <li key={c.id} data-comment={c.id} className={cx('py-3 transition-colors', activeId === c.id && 'rounded-ctl bg-accent-soft/60')}>
          <CommentItem c={c} viewer={viewer} onSeek={onSeek} onResolve={onResolve} />
          <div className="ml-10 mt-1 space-y-0">
            {repliesOf(c.id).map((r) => <div key={r.id} className="border-l-2 border-line pl-3 pt-2"><CommentItem c={r} viewer={viewer} reply /></div>)}
            {onReply && <ReplyBox parent={c} onReply={onReply} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

function CommentItem({ c, viewer, reply, onSeek, onResolve }: {
  c: ReviewCommentView; viewer: 'client' | 'team'; reply?: boolean; onSeek?: (ms: number, id: string) => void; onResolve?: (c: ReviewCommentView) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const who = c.authorKind === 'client' ? 'Client' : viewer === 'client' ? 'Production team' : 'Team';
  return (
    <div className={cx('grid grid-cols-[30px_minmax(0,1fr)] gap-2.5', c.resolvedAt && !reply && 'opacity-60')}>
      <span
        aria-hidden
        className={cx('grid h-[30px] w-[30px] place-items-center rounded-full text-[11px] font-semibold', c.authorKind === 'client' ? 'bg-accent-soft text-accent' : 'bg-surface-3 text-fg-2')}
      >
        {initials(c.authorName)}
      </span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <b className="text-sm font-semibold">{c.authorName}</b>
          <span className="text-xs text-fg-3">{who} · <time dateTime={c.createdAt} title={fmtWhen(c.createdAt)}>{fmtAgo(c.createdAt)}</time></span>
          {!reply && <TimeChip ms={c.atMs} onSeek={onSeek ? (ms) => onSeek(ms, c.id) : undefined} />}
          {!reply && c.sceneNo ? <span data-testid="comment-scene" className="rounded-full border border-line-2 px-1.5 text-xs text-fg-2">Scene {c.sceneNo}</span> : null}
          {c.isDecision && <Badge tone="bad">Change request</Badge>}
          {!reply && c.fromVersion ? <span data-testid="comment-from-version" title={`Still open from version ${c.fromVersion}. The time is where it was in that version.`} className="rounded-full bg-surface-2 px-1.5 text-xs text-fg-2">from v{c.fromVersion}</span> : null}
          {c.resolvedAt && <span className="inline-flex items-center gap-1 text-xs text-ok"><Icon name="check" className="h-3 w-3" />Resolved</span>}
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words text-base">{c.body}</p>
        {onResolve && !reply && !c.resolvedAt && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => { setBusy(true); setErr(''); try { await onResolve(c); } catch (e) { setErr(e instanceof Error ? e.message : 'Could not resolve.'); } finally { setBusy(false); } }}
            className="mt-1.5 inline-flex items-center gap-1 rounded-ctl px-1.5 py-0.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-50"
          >
            <Icon name="check" className="h-3.5 w-3.5" />{busy ? 'Resolving…' : 'Resolve'}
          </button>
        )}
        {err && <p role="alert" className="mt-1 text-sm text-bad">{err}</p>}
      </div>
    </div>
  );
}

function ReplyBox({ parent, onReply }: { parent: ReviewCommentView; onReply: (parent: ReviewCommentView, body: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (open) box.current?.focus(); }, [open]);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-1 inline-flex items-center gap-1 rounded-ctl px-1.5 py-0.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">
        <Icon name="retry" className="h-3.5 w-3.5 -scale-x-100" />Reply
      </button>
    );
  }
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setErr('');
    try { await onReply(parent, text.trim()); setText(''); setOpen(false); } catch (e) { setErr(e instanceof Error ? e.message : 'Could not send the reply.'); } finally { setBusy(false); }
  };
  return (
    <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label htmlFor={id} className="sr-only">Reply to {parent.authorName}</label>
      <Textarea id={id} ref={box} rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder={`Reply to ${parent.authorName}`}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } if (e.key === 'Escape') setOpen(false); }} />
      {err && <p role="alert" className="text-sm text-bad">{err}</p>}
      <div className="flex gap-2">
        <Button type="submit" className="!h-8 !px-3 !text-sm" disabled={!text.trim() || busy}>{busy ? 'Sending…' : 'Send reply'}</Button>
        <Button type="button" variant="ghost" className="!h-8 !px-3 !text-sm" onClick={() => { setOpen(false); setText(''); }}>Cancel</Button>
      </div>
    </form>
  );
}

/**
 * New comment pinned to the player's current time ("Comment at 0:07"). Focusing the box pauses the video so the
 * time stays put; clicking the timeline while typing moves the pin.
 */
export function CommentComposer({ atMs, onSubmit, onFocus, label = 'Add a comment', action = 'Comment', placeholder = 'What should change at this moment?', disabled, before }: {
  atMs: number; onSubmit: (body: string) => Promise<unknown>; onFocus?: () => void; label?: string; action?: string; placeholder?: string; disabled?: boolean;
  before?: () => boolean; // return false to stop (e.g. ask for the reviewer's name first)
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState('');
  const id = useId();
  const submit = async () => {
    const body = text.trim();
    if (!body || busy || disabled) return;
    if (before && !before()) return;
    setBusy(true); setErr(''); setSent('');
    try { await onSubmit(body); setText(''); setSent(`Comment added at ${fmtClock(atMs)}.`); } catch (e) { setErr(e instanceof Error ? e.message : 'Could not add the comment.'); } finally { setBusy(false); }
  };
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label htmlFor={id} className="block text-sm font-medium text-fg-2">{label} at <b className="font-mono text-fg">{fmtClock(atMs)}</b></label>
      <Textarea
        id={id}
        rows={2}
        maxLength={2000}
        value={text}
        disabled={disabled}
        onFocus={onFocus}
        onChange={(e) => { setText(e.target.value); setSent(''); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); } }}
        placeholder={placeholder}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-h-5 text-sm" aria-live="polite">
          {err ? <span role="alert" className="text-bad">{err}</span> : sent ? <span className="text-ok">{sent}</span> : <span className="text-fg-3">Pause or tap the timeline to pick the moment.</span>}
        </p>
        <Button type="submit" className="!h-8 !px-3 !text-sm" disabled={!text.trim() || busy || disabled}>
          <Icon name="pen" className="h-3.5 w-3.5" />{busy ? 'Sending…' : `${action} at ${fmtClock(atMs)}`}
        </Button>
      </div>
    </form>
  );
}
