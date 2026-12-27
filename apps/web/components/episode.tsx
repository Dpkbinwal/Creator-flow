'use client';
// docs/39 Audio Mode: pieces shared by the episode pages (state badge, host colours, the segment strip, checks, the
// produced episode's player with chapter marks, and the run's live progress).
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRef, useState } from 'react';
import {
  EPISODE_FORMAT_LABELS, EPISODE_LUFS, EPISODE_SEGMENT_LABELS, MUSIC_TRACKS, storyStamp,
  type EpisodeCheck, type EpisodeFormat, type EpisodeMaster, type EpisodeSegmentKind, type EpisodeState,
} from '@cf/shared';
import { Icon, type IconName } from './icons';
import { cx } from './list-kit';
import { Badge, Card } from './ui';
import { api } from '../lib/api';

export const FORMAT_ICON: Record<EpisodeFormat, IconName> = { solo: 'mic', interview: 'message', cohost: 'users', narrative: 'film' };
export const formatLabel = (f: string) => EPISODE_FORMAT_LABELS[f as EpisodeFormat]?.label ?? f;
export const musicLabel = (m: string) => (m === 'none' ? 'No music' : MUSIC_TRACKS.find((t) => t.id === m)?.label ?? m);
export const fmtSec = (s: number) => storyStamp(s * 1000);

const STATE: Record<EpisodeState, { label: string; tone: 'neutral' | 'info' | 'warn' | 'ok' | 'bad' }> = {
  draft: { label: 'Draft', tone: 'neutral' }, producing: { label: 'Producing', tone: 'info' }, in_review: { label: 'In review', tone: 'warn' },
  approved: { label: 'Approved', tone: 'ok' }, failed: { label: 'Failed', tone: 'bad' },
};
export function EpisodeStateBadge({ state }: { state: EpisodeState }) {
  return <Badge tone={STATE[state].tone}>{state === 'producing' && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-info" />}{STATE[state].label}</Badge>;
}

/** A stable colour per host (h1 … h4) for avatars, speaker chips and the segment strip. */
const HOST_COLORS = ['#0f766e', '#7c3aed', '#c2410c', '#1d4ed8'];
export const hostColor = (id: string) => HOST_COLORS[(Number(id.slice(1)) - 1) % HOST_COLORS.length] ?? '#888';

const KIND_TONE: Record<EpisodeSegmentKind, string> = { cold_open: 'bg-warn/70', intro: 'bg-ok/60', segment: 'bg-ok', ad: 'bg-fg-3/50', outro: 'bg-ok/60' };

/** The episode at a glance: one block per segment, as wide as it is long; click to edit that segment. */
export function SegmentStrip({ segments, active, onPick }: { segments: { segmentNo: number; title: string; kind: EpisodeSegmentKind; estSeconds: number; speakers?: string[] }[]; active: number | null; onPick: (n: number) => void }) {
  const total = segments.reduce((t, s) => t + Math.max(1, s.estSeconds), 0) || 1;
  return (
    <ol className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1" aria-label="Segments">
      {segments.map((s) => (
        <li key={s.segmentNo} style={{ flexGrow: Math.max(1, s.estSeconds) / total, flexBasis: 0, minWidth: 104 }}>
          <button type="button" onClick={() => onPick(s.segmentNo)} aria-current={active === s.segmentNo}
            className={cx('group flex w-full flex-col items-start rounded-ctl border p-2 text-left transition-colors', active === s.segmentNo ? 'border-ok bg-ok-soft' : 'border-line hover:border-line-2')}>
            <span className={cx('mb-1.5 h-1.5 w-full rounded-full', KIND_TONE[s.kind])} />
            <span className="w-full truncate whitespace-nowrap text-[10.5px] font-medium uppercase tracking-[0.05em] text-fg-3">{EPISODE_SEGMENT_LABELS[s.kind]}</span>
            <span className="w-full truncate text-sm font-medium" title={s.title}>{s.title}</span>
            <span className="flex w-full items-center justify-between text-xs text-fg-3">
              <span className="font-mono">{fmtSec(s.estSeconds)}</span>
              {s.speakers && <span className="flex -space-x-1">{s.speakers.map((h) => <span key={h} className="h-2.5 w-2.5 rounded-full ring-1 ring-surface" style={{ background: hostColor(h) }} />)}</span>}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

export function EpisodeChecks({ checks }: { checks: EpisodeCheck[] }) {
  return (
    <ul className="space-y-2">
      {checks.map((c, k) => (
        <li key={`${c.key}-${k}`} className="flex gap-2.5 text-sm">
          <span className={cx('mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full', c.status === 'ok' ? 'bg-ok-soft text-ok' : c.status === 'warn' ? 'bg-warn-soft text-warn' : 'bg-surface-3 text-fg-3')}>
            <Icon name={c.status === 'ok' ? 'check' : c.status === 'warn' ? 'alert' : 'info'} className="h-3 w-3" />
          </span>
          <span><span className="font-medium">{c.label}</span> <span className="text-fg-2">{c.detail}</span></span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The produced episode: the MP3 with clickable chapter marks, the loudness numbers, the waveform video the client
 * reviews, the show notes to copy and where the approval stands.
 */
export function MasterPanel({ master, projectId, videoId, stale }: { master: EpisodeMaster; projectId: string; videoId: string; stale: boolean }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [at, setAt] = useState(0);
  const [tab, setTab] = useState<'audio' | 'video'>('audio');
  const [copied, setCopied] = useState(false);
  const total = master.durationMs || 1;
  const seek = (ms: number) => { if (audio.current) { audio.current.currentTime = ms / 1000; void audio.current.play().catch(() => {}); } };
  const lufsOk = master.lufs !== null && Math.abs(master.lufs - EPISODE_LUFS) <= 1;
  const approvalTone = master.approval === 'approved' ? 'ok' : master.approval === 'changes_requested' ? 'bad' : master.approval ? 'warn' : 'neutral';
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-ok-soft text-ok"><Icon name="wave" className="h-4 w-4" /></span>
          <div>
            <p className="font-semibold tracking-tight">Episode v{master.version}</p>
            <p className="text-xs text-fg-3">{storyStamp(master.durationMs)} · {master.chapters.length} chapters · {musicLabel(master.music)}</p>
          </div>
          {stale && <Badge tone="warn">Edited after production</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={approvalTone}>{master.approval ? `Approval: ${master.approval.replace('_', ' ')}` : 'Not sent for approval'}</Badge>
          {master.qcStatus && <Badge tone={master.qcStatus === 'pass' ? 'ok' : master.qcStatus === 'warn' ? 'warn' : 'bad'}>QC {master.qcStatus}</Badge>}
        </div>
      </div>
      <div className="p-5">
        <div className="mb-3 inline-flex rounded-ctl border border-line p-0.5 text-sm" role="tablist">
          {(['audio', 'video'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx('rounded-[6px] px-3 py-1', tab === t ? 'bg-surface-3 font-medium text-fg' : 'text-fg-2')}>
              {t === 'audio' ? 'Podcast MP3' : 'YouTube waveform video'}
            </button>
          ))}
        </div>
        {tab === 'audio' ? (
          <>
            {master.mp3Url && <audio ref={audio} controls preload="metadata" src={master.mp3Url} className="w-full" onTimeUpdate={(e) => setAt(e.currentTarget.currentTime * 1000)} />}
            {/* Chapter marks along the length of the episode; the one playing is lit. */}
            <div className="relative mt-3 h-2 rounded-full bg-surface-3" aria-hidden>
              <div className="absolute inset-y-0 left-0 rounded-full bg-ok/60" style={{ width: `${Math.min(100, (at / total) * 100)}%` }} />
              {master.chapters.map((c) => <span key={c.startMs} className="absolute top-[-3px] h-3.5 w-0.5 rounded bg-fg-2" style={{ left: `${(c.startMs / total) * 100}%` }} />)}
            </div>
            <ol className="mt-3 grid gap-1 sm:grid-cols-2">
              {master.chapters.map((c, k) => {
                const playing = at >= c.startMs && (k === master.chapters.length - 1 || at < master.chapters[k + 1]!.startMs);
                return (
                  <li key={c.startMs}>
                    <button type="button" onClick={() => seek(c.startMs)} className={cx('flex w-full items-center gap-2 rounded-ctl px-2 py-1 text-left text-sm hover:bg-surface-2', playing && 'bg-ok-soft')}>
                      <span className="w-12 shrink-0 font-mono text-xs text-fg-3">{storyStamp(c.startMs)}</span>
                      <span className="truncate">{c.title}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </>
        ) : master.videoUrl ? (
          <video controls preload="metadata" src={`${master.videoUrl}#t=1`} className="aspect-video w-full rounded-ctl bg-black" />
        ) : <p className="text-sm text-fg-3">The waveform video is not available.</p>}

        <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-ctl border border-line p-3"><dt className="text-xs text-fg-3">Loudness</dt><dd className={cx('font-mono text-md font-semibold', lufsOk ? 'text-ok' : 'text-warn')}>{master.lufs?.toFixed(1) ?? '—'} <span className="text-xs font-normal text-fg-3">LUFS</span></dd></div>
          <div className="rounded-ctl border border-line p-3"><dt className="text-xs text-fg-3">True peak</dt><dd className={cx('font-mono text-md font-semibold', master.truePeak !== null && master.truePeak <= -1 ? 'text-ok' : 'text-warn')}>{master.truePeak?.toFixed(1) ?? '—'} <span className="text-xs font-normal text-fg-3">dBTP</span></dd></div>
          <div className="rounded-ctl border border-line p-3"><dt className="text-xs text-fg-3">Length</dt><dd className="font-mono text-md font-semibold">{storyStamp(master.durationMs)}</dd></div>
          <div className="rounded-ctl border border-line p-3"><dt className="text-xs text-fg-3">Format</dt><dd className="text-md font-semibold">MP3 · 128k</dd></div>
        </dl>

        <div className="mt-4 flex flex-wrap gap-2">
          {master.mp3Url && <a href={`${master.mp3Url}?download=1`} className="inline-flex h-9 items-center gap-2 rounded-ctl bg-ink px-3.5 text-sm font-medium text-ink-fg hover:opacity-90"><Icon name="download" className="h-4 w-4" />Download MP3</a>}
          {master.videoUrl && <a href={`${master.videoUrl}?download=1`} className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 px-3.5 text-sm hover:bg-surface-2"><Icon name="video" className="h-4 w-4" />Download video</a>}
          <Link href={`/projects/${projectId}/videos/${videoId}`} className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 px-3.5 text-sm hover:bg-surface-2"><Icon name={master.approval === 'approved' ? 'share' : 'check'} className="h-4 w-4" />{master.approval === 'approved' ? 'Publish' : 'Review & approve'}</Link>
        </div>

        <div className="mt-5">
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-sm font-medium">Show notes</p>
            <button type="button" onClick={() => { void navigator.clipboard.writeText(master.showNotes).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }} className="inline-flex items-center gap-1 text-xs text-fg-2 hover:text-fg">
              <Icon name={copied ? 'check' : 'copy'} className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-ctl border border-line bg-surface-2 p-3 font-sans text-sm text-fg-2">{master.showNotes}</pre>
        </div>
      </div>
    </Card>
  );
}

interface RunView { id: string; status: string; gateReason: string | null; steps: { node: string; status: string; progress?: number | null }[] }
const RUN_STEPS: [string, string, IconName][] = [['voice', 'Voices', 'mic'], ['edit', 'Mix & master', 'sliders'], ['qc', 'Sound check', 'shield'], ['approval', 'Approval', 'check']];

/** The episode's run, step by step, refreshed while it works. */
export function RunProgress({ runId }: { runId: string }) {
  const run = useQuery({
    queryKey: ['run', runId], queryFn: async () => (await api<RunView>(`/runs/${runId}`)).data,
    refetchInterval: (q) => (q.state.data && ['completed', 'failed', 'cancelled'].includes(q.state.data.status) ? false : q.state.data?.status === 'waiting' ? 10_000 : 2_000),
  });
  const r = run.data;
  if (!r) return null;
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between text-sm">
        <span className="font-medium">Production</span>
        <Link href={`/runs/${runId}`} className="text-fg-2 hover:text-fg">Open run →</Link>
      </div>
      <ol className="grid grid-cols-4 gap-2">
        {RUN_STEPS.map(([node, label, icon]) => {
          const st = r.steps.find((x) => x.node === node);
          const s = st?.status ?? 'pending';
          const done = s === 'succeeded', live = s === 'running' || s === 'queued', wait = s === 'waiting_gate', bad = s === 'failed' || s === 'failed_retryable';
          return (
            <li key={node} className="min-w-0">
              <div className={cx('flex items-center gap-2 rounded-ctl border px-2.5 py-2', done ? 'border-ok/40 bg-ok-soft' : live ? 'border-info/50 bg-info-soft' : wait ? 'border-warn/50 bg-warn-soft' : bad ? 'border-bad/50 bg-bad-soft' : 'border-line')}>
                <Icon name={done ? 'check' : bad ? 'alert' : icon} className={cx('h-4 w-4 shrink-0', done ? 'text-ok' : live ? 'text-info' : wait ? 'text-warn' : bad ? 'text-bad' : 'text-fg-3')} />
                <span className="truncate text-sm">{label}</span>
              </div>
              {live && typeof st?.progress === 'number' && <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-info" style={{ width: `${Math.round(st.progress * 100)}%` }} /></div>}
            </li>
          );
        })}
      </ol>
      {r.status === 'waiting' && r.gateReason === 'qc_review' && <p className="mt-3 text-sm text-warn">The sound check failed. Open the run to see why, then override with a reason or edit and produce again.</p>}
      {r.status === 'failed' && <p className="mt-3 text-sm text-bad">Production failed. Open the run to see the error and retry.</p>}
    </Card>
  );
}
