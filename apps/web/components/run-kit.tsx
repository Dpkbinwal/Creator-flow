'use client';
// Shared pieces for run summaries (Dashboard, Automation Studio list): segmented progress, "what does this run need",
// live run rows and the runs-per-day activity chart.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { RunSummary } from '../lib/api';
import { Icon, NODE_ICON, type IconName } from './icons';
import { cx, fmtAgo } from './list-kit';
import { fmtDuration } from './pipeline-canvas';
import { RunStatusBadge } from './run';
import { NODE_LABEL } from './runs-list';

export const LIVE_STATUSES = ['running', 'paused', 'waiting'];
export const isLive = (r: RunSummary) => LIVE_STATUSES.includes(r.status);

export const TEMPLATE_NAME: Record<string, string> = { full: 'Full pipeline', scriptvoice: 'Script + voice-over', topic: 'Own topic', custom: 'Custom' };

/** Re-renders every `ms` while `on` (elapsed timers). */
export function useTick(on: boolean, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [on, ms]);
  return now;
}

export const runDuration = (r: RunSummary, now = Date.now()) => Math.max(0, (r.finishedAt ? new Date(r.finishedAt).getTime() : now) - new Date(r.startedAt).getTime());
export const fmtElapsed = (ms: number) => fmtDuration(ms).replace(/\.\d s$/, ' s');

/** What a run needs from a person, if anything: the label, how urgent, and the tone. */
export function runNeed(r: RunSummary): { label: string; tone: 'warn' | 'bad' | 'info'; icon: IconName; yours: boolean } | null {
  if (r.status === 'failed') return { label: `Failed at ${NODE_LABEL[r.currentNode ?? ''] ?? 'a step'}`, tone: 'bad', icon: 'alert', yours: true };
  if (r.status !== 'waiting') return null;
  switch (r.gateReason) {
    case 'pick_niche': return { label: 'Pick a niche to continue', tone: 'warn', icon: 'compass', yours: true };
    case 'changes_requested': return { label: 'Client asked for changes', tone: 'warn', icon: 'message', yours: true };
    case 'qc_review': return { label: 'Quality check needs review', tone: 'bad', icon: 'shield', yours: true };
    case 'fact_review': return { label: 'Fact check needs review', tone: 'bad', icon: 'shield', yours: true };
    case 'no_provider': return { label: 'No AI provider available', tone: 'bad', icon: 'cpu', yours: true };
    case 'budget_reached': return { label: 'Budget reached', tone: 'bad', icon: 'wallet', yours: true };
    case 'client_approval': return { label: 'Waiting for the client', tone: 'info', icon: 'clock', yours: false };
    default: return { label: 'Waiting', tone: 'warn', icon: 'clock', yours: true };
  }
}

/** One segment per enabled step: done, the current one, then the rest. */
export function StepSegments({ r, className }: { r: RunSummary; className?: string }) {
  const { done, total } = r.progress;
  const curTone = r.status === 'failed' ? 'bg-bad' : r.status === 'waiting' ? 'bg-warn' : r.status === 'paused' ? 'bg-fg-3' : 'bg-accent animate-pulse';
  return (
    <span className={cx('flex gap-[3px]', className)} role="img" aria-label={`${done} of ${total} steps done`}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={cx('h-1.5 min-w-[4px] flex-1 rounded-full',
          i < done ? (r.status === 'completed' ? 'bg-ok' : 'bg-ok/80') : i === done && isLive(r) || (i === done && r.status === 'failed') ? curTone : 'bg-surface-3')} />
      ))}
    </span>
  );
}

/** A run that is in progress: where it is, what it needs, how long it has been going. */
export function LiveRunRow({ r, client, now, compact }: { r: RunSummary; client?: string; now: number; compact?: boolean }) {
  const need = runNeed(r);
  const node = r.currentNode ?? '';
  return (
    <Link href={`/runs/${r.id}`} className={cx('group block min-w-0 rounded-[12px] border bg-surface transition-[border-color,box-shadow] hover:border-line-2 hover:shadow-md',
      need?.yours ? (need.tone === 'bad' ? 'border-bad/40' : 'border-warn/50') : 'border-line', compact ? 'p-3.5' : 'p-4')}>
      <span className="flex items-start gap-3">
        <span className={cx('relative grid h-9 w-9 shrink-0 place-items-center rounded-[10px]',
          r.status === 'running' ? 'bg-accent-soft text-accent' : r.status === 'failed' ? 'bg-bad/15 text-bad' : r.status === 'waiting' ? 'bg-warn/15 text-warn' : 'bg-surface-2 text-fg-2')}>
          <Icon name={NODE_ICON[node] ?? 'flow'} className="h-4 w-4" />
          {r.status === 'running' && <span aria-hidden className="absolute -right-0.5 -top-0.5 flex h-2.5 w-2.5"><span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-50" /><span className="relative h-2.5 w-2.5 rounded-full bg-accent ring-2 ring-surface" /></span>}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="min-w-0 truncate font-medium group-hover:underline">{r.projectTitle ?? 'Project'}</span>
            <span className="ml-auto shrink-0"><RunStatusBadge status={r.status} gateReason={r.gateReason} /></span>
          </span>
          <span className="mt-0.5 block truncate text-sm text-fg-3">
            {client ? `${client} · ` : ''}{r.status === 'failed' ? 'stopped' : 'at'} {NODE_LABEL[node] ?? '—'} · {r.progress.done}/{r.progress.total} steps
          </span>
        </span>
      </span>
      <StepSegments r={r} className="mt-3" />
      <span className="mt-2.5 flex items-center gap-3 text-xs text-fg-3">
        {need?.yours ? <span className={cx('inline-flex min-w-0 items-center gap-1.5 truncate font-medium', need.tone === 'bad' ? 'text-bad' : 'text-warn')}><Icon name={need.icon} className="h-3.5 w-3.5 shrink-0" />{need.label}</span>
          : <span className="inline-flex items-center gap-1.5"><Icon name="clock" className="h-3.5 w-3.5" />{r.finishedAt ? `ran ${fmtElapsed(runDuration(r, now))}` : `running ${fmtElapsed(runDuration(r, now))}`}</span>}
        <span className="ml-auto font-mono">${r.costActual.toFixed(2)}</span>
        <span className="hidden sm:inline">{TEMPLATE_NAME[r.templateKey] ?? r.templateKey}</span>
      </span>
    </Link>
  );
}

// ───────────────────────── activity chart ─────────────────────────

type Series = { key: 'completed' | 'failed' | 'cancelled' | 'live'; label: string; color: string; match: (r: RunSummary) => boolean };
// Run state, so the reserved status colours apply; every series is also named in the legend and the tooltip.
const SERIES: Series[] = [
  { key: 'completed', label: 'Completed', color: 'var(--ok)', match: (r) => r.status === 'completed' },
  { key: 'live', label: 'In progress', color: 'var(--accent)', match: isLive },
  { key: 'failed', label: 'Failed', color: 'var(--bad)', match: (r) => r.status === 'failed' },
  { key: 'cancelled', label: 'Stopped', color: 'var(--fg-3)', match: (r) => r.status === 'cancelled' },
];
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Runs started per day, stacked by outcome. */
export function RunActivityChart({ runs, days = 14 }: { runs: RunSummary[]; days?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const today = new Date();
  const cols = Array.from({ length: days }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1 - i));
    const dayRuns = runs.filter((r) => dayKey(new Date(r.startedAt)) === dayKey(d));
    return { d, counts: SERIES.map((s) => dayRuns.filter(s.match).length), total: dayRuns.length };
  });
  const max = Math.max(1, ...cols.map((c) => c.total));
  const totals = SERIES.map((_, i) => cols.reduce((t, c) => t + c.counts[i], 0));
  const H = 132;
  const fmtDay = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

  return (
    <div>
      <ul className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2" aria-label="Legend">
        {SERIES.map((s, i) => (
          <li key={s.key} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: s.color }} />{s.label}<span className="font-mono text-fg-3">{totals[i]}</span></li>
        ))}
      </ul>
      <div className="relative" onMouseLeave={() => setHover(null)}>
        {/* Recessive grid: the top value and the baseline. */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2"><span className="h-px flex-1 border-t border-dashed border-line" /><span className="font-mono text-[10.5px] text-fg-3">{max}</span></div>
        <div className="flex items-end gap-1.5 pr-6" style={{ height: H }} aria-hidden>
          {cols.map((c, i) => (
            <div key={i} className="relative flex h-full flex-1 flex-col justify-end" onMouseEnter={() => setHover(i)}>
              <div className={cx('absolute inset-x-[-3px] inset-y-0 rounded-[6px] transition-colors', hover === i && 'bg-surface-2')} />
              <div className="relative flex flex-col-reverse gap-[2px]">
                {SERIES.map((s, k) => c.counts[k] > 0 && (
                  <span key={s.key} className="block w-full first:rounded-b-[2px] last:rounded-t-[4px]" style={{ height: `${(c.counts[k] / max) * (H - 18) - 2}px`, minHeight: 3, background: s.color }} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-1.5 h-px bg-line-2" />
        <div className="mt-1.5 flex gap-1.5 pr-6 font-mono text-[10.5px] text-fg-3" aria-hidden>
          {cols.map((c, i) => <span key={i} className="flex-1 text-center">{i === 0 || i === cols.length - 1 || i % 3 === 0 ? c.d.getDate() : ''}</span>)}
        </div>
        {hover !== null && (
          <div className="pointer-events-none absolute -top-2 z-10 w-44 -translate-x-1/2 -translate-y-full rounded-ctl border border-line-2 bg-surface-solid p-2.5 text-xs shadow-lg"
            style={{ left: `calc(${((hover + 0.5) / days) * 100}% - ${((hover + 0.5) / days) * 24}px)` }}>
            <p className="font-medium text-fg">{fmtDay(cols[hover].d)}</p>
            {cols[hover].total === 0 ? <p className="mt-1 text-fg-3">No runs started</p> : SERIES.map((s, k) => cols[hover].counts[k] > 0 && (
              <p key={s.key} className="mt-1 flex items-center gap-1.5 text-fg-2"><span className="h-2 w-2 rounded-[2px]" style={{ background: s.color }} />{s.label}<span className="ml-auto font-mono text-fg">{cols[hover].counts[k]}</span></p>
            ))}
          </div>
        )}
      </div>
      {/* sr-only on a wrapper: a <table> ignores width:1px and grows to its content, which widened the page on phones. */}
      <div className="sr-only">
        <table>
          <caption>Runs started per day, last {days} days</caption>
          <thead><tr><th>Day</th>{SERIES.map((s) => <th key={s.key}>{s.label}</th>)}</tr></thead>
          <tbody>{cols.map((c, i) => <tr key={i}><td>{fmtDay(c.d)}</td>{c.counts.map((n, k) => <td key={k}>{n}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

export { fmtAgo };
