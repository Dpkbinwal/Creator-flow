'use client';
// docs/37 Story Mode: pieces shared by the story pages.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  estimateSpeechMs, STORY_GENRE_LABELS, type StoryBible, type StoryChapterState, type StoryCheck, type StoryEstimate, type StoryGenre, type StoryLine, type StoryRewrite,
  type StoryStyle, type StoryView, type VoicePreview, storyStamp,
} from '@cf/shared';
import { api } from '../lib/api';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Badge, Button, ErrorBanner, Input } from './ui';

export const STYLE_INFO: Record<StoryStyle, { label: string; blurb: string; swatch: [string, string, string] }> = {
  storybook: { label: 'Storybook', blurb: 'Hand-painted, warm, for folk tales and kids', swatch: ['#e9b872', '#9a5b3c', '#3d5a40'] },
  cinematic: { label: 'Cinematic', blurb: 'Film stills with real light, for drama and history', swatch: ['#1f2933', '#c08552', '#5b7083'] },
  anime: { label: 'Anime', blurb: 'Painterly skies and clean lines', swatch: ['#7fb7e6', '#f4c6d7', '#2e4a7d'] },
  clay: { label: 'Clay', blurb: 'Tactile miniature sets', swatch: ['#d9a68a', '#7a9e7e', '#f2e3c6'] },
  ink: { label: 'Ink & wash', blurb: 'Brush strokes in an earthy palette', swatch: ['#2b2b2b', '#a39171', '#efe7d6'] },
  watercolor: { label: 'Watercolour', blurb: 'Soft, loose and gentle', swatch: ['#9ec5d6', '#e6b8a2', '#c6d8a9'] },
};

export const genreLabel = (g: string) => STORY_GENRE_LABELS[g as StoryGenre] ?? g;

export function Swatch({ style, className }: { style: StoryStyle; className?: string }) {
  const [a, b, c] = STYLE_INFO[style]?.swatch ?? ['#888', '#aaa', '#ccc'];
  return (
    <span aria-hidden className={cx('inline-flex overflow-hidden rounded-ctl border border-line', className)}>
      <span className="flex-1" style={{ background: a }} /><span className="flex-1" style={{ background: b }} /><span className="flex-1" style={{ background: c }} />
    </span>
  );
}

const STATE: Record<StoryChapterState, { label: string; tone: 'neutral' | 'info' | 'accent' | 'ok' | 'bad' }> = {
  draft: { label: 'Not produced', tone: 'neutral' },
  producing: { label: 'Producing', tone: 'info' },
  in_review: { label: 'Waiting for approval', tone: 'accent' },
  approved: { label: 'Approved', tone: 'ok' },
  failed: { label: 'Needs attention', tone: 'bad' },
};
export const stateLabel = (s: StoryChapterState) => STATE[s].label;
export function ChapterState({ state }: { state: StoryChapterState }) {
  return <Badge tone={STATE[state].tone}>{STATE[state].label}</Badge>;
}
const STATE_BAR: Record<StoryChapterState, string> = { draft: 'bg-surface-3', producing: 'bg-info', in_review: 'bg-accent', approved: 'bg-ok', failed: 'bg-bad' };

/** The story's arc: one segment per chapter, as wide as it is long, coloured by where it is in production. */
export function ArcStrip({ chapters, onPick, active }: { chapters: { chapterNo: number; title: string; estSeconds: number; state: StoryChapterState; beat: string }[]; onPick?: (no: number) => void; active?: number | null }) {
  const total = chapters.reduce((t, c) => t + c.estSeconds, 0) || 1;
  return (
    <div className="flex h-9 w-full gap-1" role="list" aria-label="Chapters">
      {chapters.map((c) => (
        <button
          key={c.chapterNo} type="button" role="listitem" onClick={() => onPick?.(c.chapterNo)}
          title={`${c.chapterNo}. ${c.title} · ${fmtDur(c.estSeconds)} · ${stateLabel(c.state)}`}
          className={cx('group relative min-w-[28px] overflow-hidden rounded-[6px] border text-left transition-colors', active === c.chapterNo ? 'border-fg' : 'border-line hover:border-line-2')}
          style={{ flexGrow: c.estSeconds / total, flexBasis: 0 }}
        >
          <span className={cx('absolute inset-x-0 bottom-0 h-1', STATE_BAR[c.state])} />
          <span className="block truncate px-2 pt-1.5 text-xs text-fg-2"><span className="font-medium text-fg">{c.chapterNo}</span> {c.title}</span>
        </button>
      ))}
    </div>
  );
}

export const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** A stable colour per character id (c1, c2 …) for avatars and speaker chips. */
const CHAR_COLORS = ['#c2410c', '#0f766e', '#7c3aed', '#b45309', '#be123c', '#1d4ed8', '#4d7c0f', '#a21caf'];
export const charColor = (id: string) => (id === 'narrator' ? 'var(--fg-3, #888)' : CHAR_COLORS[(Number(id.slice(1)) - 1) % CHAR_COLORS.length] ?? '#888');

/**
 * docs/37 phase B: hear a voice say one of its own lines before producing (the project's voice preview, cached per
 * voice and text, so a second press replays at once).
 */
const heard = new Map<string, VoicePreview>();
export function HearVoice({ projectId, voice, text, label }: { projectId: string; voice: string; text: string; label: string }) {
  const player = useRef<HTMLAudioElement>(null);
  const line = text.trim().slice(0, 240) || 'Once upon a time, in a village by the river.';
  const key = `${voice}|${line}`;
  const hear = useMutation({
    mutationFn: async () => heard.get(key) ?? (await api<VoicePreview>(`/projects/${projectId}/voice/preview`, { method: 'POST', body: { voice, speed: 1, text: line } })).data,
    onSuccess: (r) => heard.set(key, r),
  });
  const url = hear.data?.audioUrl;
  useEffect(() => { if (url && player.current) { player.current.load(); player.current.play().catch(() => { /* autoplay blocked */ }); } }, [url]);
  return (
    <>
      <button type="button" onClick={() => (url && heard.has(key) ? player.current?.play() : hear.mutate())} disabled={hear.isPending}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-ctl border border-line px-2 text-xs text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-50"
        title={hear.isError ? 'Could not make the preview. Try again.' : `Hear ${label} say: ${line}`} aria-label={`Hear ${label}`}>
        <Icon name="play" className="h-3 w-3" />{hear.isPending ? '…' : hear.isError ? 'Retry' : 'Hear'}
      </button>
      {url && <audio ref={player} src={url} preload="auto" className="hidden" />}
    </>
  );
}

/**
 * docs/37 phase C: the full story. Before joining: how many chapters are approved and what each missing one needs.
 * After: the joined video with its chapter marks (click to jump), the full-story checks, the YouTube description to
 * copy, and where its own approval stands (publishing needs it approved, like any video).
 */
export function FullStory({ story, disabled }: { story: StoryView; disabled?: boolean }) {
  const qc = useQueryClient();
  const player = useRef<HTMLVideoElement>(null);
  const [copied, setCopied] = useState(false);
  const join = useMutation({
    mutationFn: () => api<StoryView>(`/stories/${story.id}/join`, { method: 'POST', body: {} }),
    onSuccess: (r) => qc.setQueryData(['story', story.id], r),
  });
  const cut = story.fullCut;
  const { ready, approved, total, blockers } = story.join;
  const seek = (ms: number) => { if (player.current) { player.current.currentTime = ms / 1000; void player.current.play().catch(() => {}); } };
  const copy = async () => { if (!cut) return; await navigator.clipboard?.writeText(cut.description).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1800); };
  const approval = !cut ? null : cut.approval === 'approved' ? { tone: 'ok' as const, label: 'Approved: ready to publish' } : cut.approval === 'changes_requested' ? { tone: 'bad' as const, label: 'Changes requested' } : { tone: 'accent' as const, label: 'Waiting for approval' };
  const joinButton = (label: string) => (
    <Button onClick={() => join.mutate()} disabled={!ready || disabled || join.isPending} title={disabled ? 'Save your edits first' : !ready ? 'Every chapter must be approved first' : undefined}>
      <Icon name="layers" className="h-4 w-4" />{join.isPending ? 'Joining…' : label}
    </Button>
  );

  return (
    <section aria-label="Full story" className="mb-5 rounded-card border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-ctl bg-accent-soft text-accent"><Icon name="film" className="h-4 w-4" /></span>
          <div>
            <p className="text-base font-semibold">Full story</p>
            <p className="text-sm text-fg-2">{cut ? `Version ${cut.version} · ${fmtDur(cut.durationMs / 1000)} · ${cut.chapters.length} chapters` : 'Approved chapters joined into one video with chapter marks'}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {approval && <Badge tone={approval.tone}>{approval.label}</Badge>}
          {cut && <Link href={`/projects/${story.projectId}/videos/${cut.videoId}`}><Button variant="secondary"><Icon name="external" className="h-4 w-4" />{cut.approval === 'approved' ? 'Publish' : 'Review & approve'}</Button></Link>}
          {(!cut || cut.outdated) && joinButton(cut ? 'Join again' : `Join ${total} chapters`)}
        </div>
      </div>
      <ErrorBanner error={join.error} />
      {join.isPending && (
        <div role="status" className="mb-3 space-y-1.5">
          <div className="h-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full w-1/3 animate-indeterminate rounded-full bg-accent" /></div>
          <p className="text-xs text-fg-3">Joining {total} chapters, levelling the sound and writing the chapter marks. This takes about a minute.</p>
        </div>
      )}

      {!cut && (
        <div className="rounded-ctl border border-dashed border-line px-3 py-3 text-sm">
          <div className="mb-2 flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-ok" style={{ width: `${(approved / Math.max(1, total)) * 100}%` }} /></div>
            <span className="shrink-0 font-mono text-xs text-fg-2">{approved} / {total} approved</span>
          </div>
          {ready
            ? <p className="text-fg-2">Every chapter is approved. Join them: the pictures are copied as they are, the sound is levelled once for streaming (-14 LUFS), and each chapter gets a mark in the video and a timestamp in the YouTube description.</p>
            : <ul className="space-y-0.5 text-fg-2">{blockers.slice(0, 5).map((b) => <li key={b}>· {b}</li>)}{blockers.length > 5 && <li>· and {blockers.length - 5} more</li>}</ul>}
        </div>
      )}

      {cut && (
        <>
          {cut.outdated && (
            <p className="mb-3 rounded-ctl border border-line bg-warn-soft px-3 py-2 text-sm text-warn">
              A chapter has a newer render than this cut. {ready ? 'Join again to use it.' : `Approve it, then join again (${blockers.length} waiting).`}
            </p>
          )}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div>
              <video ref={player} src={cut.url} poster={cut.thumbUrl ?? undefined} controls preload="metadata" className="aspect-video w-full rounded-ctl bg-black" />
              <ol className="mt-2 flex flex-wrap gap-1.5" aria-label="Chapter marks">
                {cut.chapters.map((c) => (
                  <li key={c.chapterNo}>
                    <button type="button" onClick={() => seek(c.startMs)} className="rounded-full border border-line px-2.5 py-1 text-xs hover:bg-surface-2">
                      <span className="font-mono text-fg-3">{storyStamp(c.startMs)}</span> {c.chapterNo}. {c.title}
                    </button>
                  </li>
                ))}
              </ol>
            </div>
            <div className="space-y-3">
              <div>
                <p className="mb-1 text-sm font-medium">Full-story checks</p>
                <ul className="space-y-1 text-sm">
                  {cut.qc.checks.map((c) => (
                    <li key={c.key} className="flex items-start gap-2">
                      <Icon name={c.ok ? 'check' : 'alert'} className={cx('mt-0.5 h-3.5 w-3.5 shrink-0', c.ok ? 'text-ok' : 'text-warn')} />
                      <span><span className="font-medium">{c.label}:</span> <span className="text-fg-2">{c.detail}</span></span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <p className="text-sm font-medium">YouTube description</p>
                  <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded-ctl px-2 py-0.5 text-xs text-fg-2 hover:bg-surface-2 hover:text-fg"><Icon name="copy" className="h-3 w-3" />{copied ? 'Copied' : 'Copy'}</button>
                </div>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-ctl border border-line bg-surface-2 p-2.5 font-sans text-xs text-fg-2">{cut.description}</pre>
                <p className="mt-1 text-xs text-fg-3">The publish form starts with this text, so YouTube shows the chapters.</p>
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

// ───────────────────────── docs/37 phase D ─────────────────────────

export const money = (n: number) => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);

/** Checks before producing, recomputed from the draft on screen. Warnings never block producing. */
export function StoryChecks({ checks }: { checks: StoryCheck[] }) {
  const warn = checks.filter((c) => c.status === 'warn').length;
  return (
    <section aria-label="YouTube checks" className="rounded-card border border-line bg-surface p-4">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-base font-semibold">YouTube checks</p>
        <Badge tone={warn ? 'warn' : 'ok'}>{warn ? `${warn} to look at` : 'All good'}</Badge>
      </div>
      <ul className="space-y-2 text-sm">
        {checks.map((c) => (
          <li key={c.key} className="flex items-start gap-2">
            <span className={cx('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full', c.status === 'ok' ? 'bg-ok-soft text-ok' : c.status === 'warn' ? 'bg-warn-soft text-warn' : 'bg-info-soft text-info')}>
              <Icon name={c.status === 'ok' ? 'check' : c.status === 'warn' ? 'alert' : 'info'} className="h-2.5 w-2.5" />
            </span>
            <span><span className="font-medium">{c.label}</span><span className="block text-xs text-fg-2">{c.detail}</span></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * What producing would cost, priced from the lines on screen (debounced, so typing does not send a request per key).
 * Shared by the cost card and the per-chapter chips.
 */
export function useStoryEstimate(storyId: string, chapters: { chapterNo: number; lines: { text: string; kind: StoryLine['kind'] }[] }[]) {
  const next = JSON.stringify({ chapters: chapters.map((c) => ({ chapterNo: c.chapterNo, lines: c.lines.map((l) => ({ text: l.text.slice(0, 600), kind: l.kind })) })) });
  const [key, setKey] = useState(next);
  useEffect(() => { const t = setTimeout(() => setKey(next), 700); return () => clearTimeout(t); }, [next]);
  return useQuery({
    queryKey: ['story-estimate', storyId, key],
    queryFn: async () => (await api<StoryEstimate>(`/stories/${storyId}/estimate`, { method: 'POST', body: JSON.parse(key) })).data,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export function StoryCost({ estimate, loading, error }: { estimate: StoryEstimate | undefined; loading: boolean; error: unknown }) {
  const toProduce = estimate?.chapters.filter((c) => c.toProduce) ?? [];
  const hero = toProduce.reduce((t, c) => t + c.hero, 0);
  return (
    <section aria-label="Cost to produce" className="rounded-card border border-line bg-surface p-4">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-base font-semibold">Cost to produce</p>
        {loading && <span className="text-xs text-fg-3">Updating…</span>}
      </div>
      <ErrorBanner error={error} />
      {!estimate ? <div className="h-16 animate-pulse rounded-ctl bg-surface-2" /> : (
        <>
          <p className="font-mono text-xl font-semibold tabular-nums">{money(estimate.remainingUsd)}</p>
          <p className="mb-3 text-xs text-fg-2">
            {toProduce.length ? `${toProduce.length} chapter${toProduce.length === 1 ? '' : 's'} to produce` : 'Every chapter is approved'}
            {hero ? ` · ${hero} hero clip${hero === 1 ? '' : 's'}` : ''}
            {estimate.references.missing ? ` · ${estimate.references.missing} character picture${estimate.references.missing === 1 ? '' : 's'} to draw` : ''}
            {estimate.totalUsd !== estimate.remainingUsd ? ` · whole story ${money(estimate.totalUsd)}` : ''}
          </p>
          <ul className="space-y-1 text-sm">
            {estimate.chapters.map((c) => (
              <li key={c.chapterNo} className={cx('flex items-center gap-2', !c.toProduce && 'text-fg-3')}>
                <span className="w-5 font-mono text-xs text-fg-3">{c.chapterNo}</span>
                <span className="flex-1 truncate text-xs">{fmtDur(c.seconds)} · {c.scenes} scenes{c.hero ? ` · ${c.hero} hero` : ''}{c.motion ? ` · ${c.motion} motion` : ''}</span>
                <span className="font-mono text-xs tabular-nums">{c.toProduce ? money(c.costUsd) : 'approved'}</span>
              </li>
            ))}
            {estimate.references.missing > 0 && (
              <li className="flex items-center gap-2">
                <span className="w-5" />
                <span className="flex-1 text-xs">Character pictures ({estimate.references.missing})</span>
                <span className="font-mono text-xs tabular-nums">{money(estimate.references.costUsd)}</span>
              </li>
            )}
          </ul>
          {estimate.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-ctl bg-warn-soft px-2.5 py-2 text-xs text-warn">
              {estimate.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          <p className="mt-2 text-xs text-fg-3">{estimate.simulated ? 'Simulation mode: realistic prices, no real AI calls yet.' : estimate.note}</p>
        </>
      )}
    </section>
  );
}

/** A character's reference picture in the story bible, with Draw / Redraw (drawn from the saved look). */
export function CharacterRef({ storyId, character, refs, lookUnsaved }: { storyId: string; character: StoryBible['characters'][number]; refs: StoryView['refs']; lookUnsaved: boolean }) {
  const qc = useQueryClient();
  const ref = refs.find((r) => r.characterId === character.id);
  const draw = useMutation({
    mutationFn: (redraw: boolean) => api<StoryView>(`/stories/${storyId}/characters/${character.id}/reference`, { method: 'POST', body: { redraw } }),
    onSuccess: (r) => { qc.setQueryData(['story', storyId], r); void qc.invalidateQueries({ queryKey: ['story-estimate', storyId] }); },
  });
  return (
    <div className="mb-2 flex items-start gap-2.5">
      <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-ctl border border-line bg-surface-2">
        {ref ? <img src={ref.url} alt={`${character.name}, reference picture`} className="h-full w-full object-cover" />
          : <span className="flex h-full w-full items-center justify-center text-lg font-semibold text-white" style={{ background: charColor(character.id) }}>{character.name.slice(0, 1)}</span>}
        {draw.isPending && <span className="absolute inset-0 animate-pulse bg-surface/60" />}
      </div>
      <div className="min-w-0 flex-1 text-xs text-fg-2">
        <p>{ref ? (ref.current ? 'Used in every scene they are in.' : 'Drawn from an older look; the next scene draws a new one.') : 'No picture yet: drawn from the look on first need, or now.'}</p>
        <button type="button" onClick={() => draw.mutate(!!ref && ref.current)} disabled={draw.isPending || lookUnsaved} title={lookUnsaved ? 'Save the new look first' : undefined}
          className="mt-1 inline-flex items-center gap-1 rounded-ctl border border-line px-2 py-0.5 text-xs text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-50">
          <Icon name={ref ? 'retry' : 'image'} className="h-3 w-3" />{draw.isPending ? 'Drawing…' : ref && ref.current ? 'Redraw' : 'Draw picture'}
        </button>
        {draw.isError && <p className="mt-1 text-bad">{(draw.error as Error).message}</p>}
      </div>
    </div>
  );
}

/** Rewrite one line with the story writer; the new text and caption go into the editor unsaved. */
export function RewriteLine({ storyId, chapterNo, line, text, onDone, onClose }: { storyId: string; chapterNo: number; line: number; text: string; onDone: (r: StoryRewrite) => void; onClose: () => void }) {
  const [ask, setAsk] = useState('');
  const go = useMutation({
    mutationFn: async () => (await api<StoryRewrite>(`/stories/${storyId}/rewrite`, { method: 'POST', body: { chapterNo, line, text: text.trim() || undefined, instruction: ask.trim() || undefined } })).data,
    onSuccess: (r) => { onDone(r); onClose(); },
  });
  return (
    <form className="flex flex-wrap items-center gap-1.5 rounded-ctl border border-line bg-surface-2 p-2" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
      <Icon name="spark" className="h-3.5 w-3.5 text-accent" />
      <Input value={ask} onChange={(e) => setAsk(e.target.value)} maxLength={200} placeholder="Optional: how to change it (shorter, scarier, more hopeful…)" className="h-7 min-w-0 flex-1 text-sm" aria-label="How to rewrite the line" />
      <Button type="submit" className="h-7 px-2.5 text-sm" disabled={go.isPending}>{go.isPending ? 'Writing…' : 'Rewrite'}</Button>
      <Button type="button" variant="secondary" className="h-7 px-2.5 text-sm" onClick={onClose}>Cancel</Button>
      {go.isError && <p className="w-full text-xs text-bad">{(go.error as Error).message}</p>}
    </form>
  );
}

const TIME_SKY: Record<string, [string, string]> = { dawn: ['#f0a08c', '#fde4c4'], day: ['#6aa6de', '#e0f0fb'], dusk: ['#4a2f6e', '#f2875a'], night: ['#0b1030', '#2b2f6c'] };
const KIND_TAG: Record<string, string | null> = { still: null, motion: 'Motion graphic', hero: 'AI hero clip' };

/**
 * A quick, free preview of one chapter before producing it: each line on screen for as long as it takes to say, read
 * by the browser's own voice (a different pitch per speaker), with the character's reference picture (slow camera
 * move), the caption and the speaker. The produced chapter uses the real voices, pictures and clips.
 */
export function ChapterPreview({ open, onClose, title, chapterNo, lines, bible, refs, language }: {
  open: boolean; onClose: () => void; title: string; chapterNo: number; lines: StoryLine[]; bible: StoryBible; refs: StoryView['refs']; language: string;
}) {
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const token = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const halt = useCallback(() => { token.current++; if (timer.current) clearTimeout(timer.current); if (canSpeak) window.speechSynthesis.cancel(); }, [canSpeak]);
  useEffect(() => { if (!open) { halt(); setPlaying(false); setI(0); } return halt; }, [open, halt]);

  const say = useCallback((k: number) => {
    const t = ++token.current;
    if (timer.current) clearTimeout(timer.current);
    if (canSpeak) window.speechSynthesis.cancel();
    if (k >= lines.length) { setPlaying(false); return; }
    setI(k);
    const l = lines[k];
    const next = () => { if (t === token.current) say(k + 1); };
    const ms = Math.max(1800, estimateSpeechMs(l.text, language));
    if (muted || !canSpeak) { timer.current = setTimeout(next, ms); return; }
    const u = new SpeechSynthesisUtterance(l.text);
    u.lang = language === 'hi' ? 'hi-IN' : language === 'en' ? 'en-IN' : language;
    const idx = l.speaker === 'narrator' ? 0 : Number(l.speaker.slice(1));
    u.pitch = idx ? [1.25, 0.8, 1.1, 0.9, 1.35, 0.75][(idx - 1) % 6] : 1;
    u.rate = 0.97;
    u.onend = next;
    u.onerror = next;
    timer.current = setTimeout(next, ms + 8000); // a voice that never ends must not stall the preview
    window.speechSynthesis.speak(u);
  }, [lines, language, muted, canSpeak]);

  const l = lines[Math.min(i, lines.length - 1)];
  if (!l) return null;
  const cast = l.cast.map((id) => bible.characters.find((c) => c.id === id)).filter((c): c is StoryBible['characters'][number] => !!c);
  const focus = cast.find((c) => c.id === l.speaker) ?? cast[0];
  const pic = focus ? refs.find((r) => r.characterId === focus.id)?.url : undefined;
  const place = bible.places.find((p) => p.id === l.place);
  const speaker = l.speaker === 'narrator' ? null : bible.characters.find((c) => c.id === l.speaker);
  const [a, b] = TIME_SKY[l.time] ?? TIME_SKY.day;
  const tag = KIND_TAG[l.kind];
  const toggle = () => { if (playing) { halt(); setPlaying(false); } else { setPlaying(true); say(i >= lines.length - 1 ? 0 : i); } };
  const jump = (k: number) => { const n = Math.max(0, Math.min(lines.length - 1, k)); if (playing) say(n); else { halt(); setI(n); } };

  return (
    <Dialog open={open} onClose={onClose} title={`Preview · ${chapterNo}. ${title}`} wide>
      <div className="relative aspect-video w-full overflow-hidden rounded-ctl bg-black" style={{ background: `linear-gradient(180deg, ${a}, ${b})` }}>
        {pic ? <img key={`${i}-${pic}`} src={pic} alt="" className="cf-kb absolute inset-0 h-full w-full object-cover" style={{ ['--kb-dur' as string]: `${Math.max(3, estimateSpeechMs(l.text, language) / 1000 + 1)}s` }} />
          : focus ? (
            <span className="absolute left-1/2 top-[38%] -translate-x-1/2 -translate-y-1/2">
              <span key={i} className="cf-kb flex h-24 w-24 items-center justify-center rounded-full text-3xl font-semibold text-white shadow-lg" style={{ background: charColor(focus.id) }}>{focus.name.slice(0, 1)}</span>
            </span>
          ) : null}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_45%,rgba(0,0,0,.45))]" />
        <div className="absolute left-3 top-3 flex flex-wrap gap-1.5 text-xs">
          {place && <span className="rounded-full bg-black/45 px-2 py-0.5 text-white">{place.name} · {l.time}</span>}
          {tag && <span className="rounded-full bg-accent px-2 py-0.5 text-white">{tag}</span>}
          <span className="rounded-full bg-black/45 px-2 py-0.5 text-white">{l.shot}</span>
        </div>
        {i === 0 && <div className="absolute inset-x-0 top-10 px-6 text-white drop-shadow"><p className="text-xs uppercase tracking-wide opacity-80">Chapter {chapterNo}</p><p className="text-xl font-semibold">{title}</p></div>}
        <div className="absolute inset-x-0 bottom-4 flex flex-col items-center gap-1.5 px-6">
          {speaker && <span className="rounded-full px-2.5 py-0.5 text-xs font-semibold text-white" style={{ background: charColor(speaker.id) }}>{speaker.name}</span>}
          <p className="max-w-[85%] rounded-[10px] bg-black/60 px-4 py-2 text-center text-sm font-medium leading-snug text-white sm:text-base">{l.text}</p>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button variant="secondary" className="h-9 w-9 p-0" onClick={() => jump(i - 1)} aria-label="Previous line"><Icon name="up" className="h-4 w-4 -rotate-90" /></Button>
        <Button className="h-9 w-9 p-0" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}><Icon name={playing ? 'pause' : 'play'} className="h-4 w-4" /></Button>
        <Button variant="secondary" className="h-9 w-9 p-0" onClick={() => jump(i + 1)} aria-label="Next line"><Icon name="up" className="h-4 w-4 rotate-90" /></Button>
        <div className="flex h-2 flex-1 gap-0.5" role="list" aria-label="Lines">
          {lines.map((x, k) => (
            <button key={k} type="button" role="listitem" onClick={() => jump(k)} title={`${k + 1}. ${x.caption}`} aria-label={`Line ${k + 1}`}
              className={cx('h-full rounded-full', k < i ? 'bg-accent' : k === i ? 'bg-accent/70' : 'bg-surface-3')} style={{ flexGrow: Math.max(1, x.text.length), flexBasis: 0 }} />
          ))}
        </div>
        <span className="font-mono text-xs tabular-nums text-fg-2">{i + 1}/{lines.length}</span>
        <Button variant="secondary" className="h-9 w-9 p-0" onClick={() => { setMuted((m) => !m); if (playing) { halt(); setPlaying(false); } }} aria-label={muted ? 'Turn voice on' : 'Turn voice off'}>
          <Icon name={muted ? 'mute' : 'volume'} className="h-4 w-4" />
        </Button>
      </div>
      <p className="mt-2 text-xs text-fg-3">
        Quick preview with your browser&apos;s voice{refs.length ? ' and the character pictures' : ''}. It is free and uses unsaved edits. The produced chapter uses the real voices, pictures, hero clips and music.
        {!canSpeak && ' This browser cannot speak, so lines advance on a timer.'}
      </p>
    </Dialog>
  );
}
