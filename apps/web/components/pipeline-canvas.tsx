'use client';
// The 13-step pipeline canvas (POC-1 finding F1: the canvas and the run log are the primary screen).
// Wide: a 5-5-3 "snake" so the whole pipeline is visible without scrolling, with a finish-line tile in the empty slots.
// Narrow: one column. The layout follows the canvas's own width (not the window), so it adapts to the sidebar width too.
// Everything on it is real run state: statuses, attempts, scene progress, durations and per-step cost.
import { useEffect, useState } from 'react';
import type { RunStep, StepStatus } from '../lib/api';
import { Icon, NODE_ICON } from './icons';
import { STATUS_LABEL, StatusDot } from './run';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/**
 * Width of an element, kept current with a ResizeObserver. A callback ref, so it also works when the element
 * mounts after the first render (e.g. after a loading skeleton).
 */
export function useElementWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

// Literal class names so Tailwind keeps them.
const COL = ['col-start-1', 'col-start-2', 'col-start-3', 'col-start-4', 'col-start-5'];
const ROW = ['row-start-1', 'row-start-2', 'row-start-3'];
function place(i: number) {
  if (i < 5) return { col: i, row: 0 };
  if (i < 10) return { col: 9 - i, row: 1 };
  return { col: i - 10, row: 2 };
}
/** Which way the connector from step i to step i+1 runs in the snake. */
function direction(i: number): 'right' | 'left' | 'down' {
  if (i === 4 || i === 9) return 'down';
  return i < 5 || i >= 10 ? 'right' : 'left';
}

/** The three stages of the pipeline; the snake's rows line up with them. */
export const PHASES: { id: string; label: string; nodes: string[] }[] = [
  { id: 'plan', label: 'Plan', nodes: ['start', 'niche', 'research', 'script', 'story'] },
  { id: 'produce', label: 'Produce', nodes: ['voice', 'image', 'video', 'edit', 'qc'] },
  { id: 'deliver', label: 'Deliver', nodes: ['approval', 'publish', 'analytics'] },
];

const NODE_META: Record<string, string> = {
  start: 'Trigger · manual', niche: '10 scored niches', research: '10 ideas with hooks', script: 'Hook · body · CTA',
  story: 'Scene-by-scene plan', voice: 'Narration + word timings', image: 'One frame per scene', video: 'One clip per scene',
  edit: 'Subtitles, music, 3 formats', qc: '8 automated checks', approval: 'Client signs off', publish: 'Only after approval',
  analytics: 'Daily sync for 30 days',
};

export const fmtDuration = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s` : ms < 86_400_000 ? `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m` : `${Math.floor(ms / 86_400_000)}d ${Math.floor((ms % 86_400_000) / 3_600_000)}h`);
export const stepDuration = (s: RunStep) => (s.startedAt && s.finishedAt ? new Date(s.finishedAt).getTime() - new Date(s.startedAt).getTime() : null);

export function stepMeta(s: RunStep) {
  if (s.status === 'disabled') return 'Not in this template';
  if (s.status === 'waiting_gate') {
    if (s.gateReason === 'no_provider') return 'No AI provider available';
    if (s.gateReason === 'budget_reached') return 'Budget reached';
    if (s.gateReason === 'qc_review') return 'Quality check needs review';
    if (s.gateReason === 'fact_review') return 'A source contradicts the script';
    if (s.gateReason === 'changes_requested') return 'Client asked for changes';
    return s.node === 'niche' ? 'Pick a niche to continue' : 'Waiting for the client';
  }
  if (s.status === 'failed' && !s.fanOut) return s.errorMessage ?? 'Needs attention';
  if (s.fanOut && s.tasks.length) {
    const ok = s.tasks.filter((t) => t.status === 'succeeded').length;
    const bad = s.tasks.filter((t) => t.status === 'failed').length;
    return `${ok}/${s.tasks.length} scenes${bad ? ` · ${bad} failed` : ''}`;
  }
  if (s.node === 'niche') {
    const i = (s.selection as { nicheIndex?: number } | null)?.nicheIndex;
    const title = i !== undefined ? (s.output?.niches?.[i]?.title as string | undefined) : undefined;
    if (title) return title;
  }
  return NODE_META[s.node] ?? '';
}

function progress(s: RunStep): { pct: number; indeterminate: boolean } {
  if (s.status === 'succeeded' || s.status === 'skipped') return { pct: 100, indeterminate: false };
  if (s.fanOut && s.tasks.length) return { pct: (s.tasks.filter((t) => t.status === 'succeeded').length / s.tasks.length) * 100, indeterminate: false };
  return { pct: 0, indeterminate: s.status === 'running' || s.status === 'queued' };
}

type Edge = 'done' | 'active' | 'off' | 'idle';
function edgeState(a: RunStep, b: RunStep): Edge {
  if (a.status === 'disabled' || b.status === 'disabled') return 'off';
  if (['running', 'queued', 'failed_retryable'].includes(b.status)) return 'active';
  if (['succeeded', 'skipped'].includes(a.status) && !['pending', 'cancelled'].includes(b.status)) return 'done';
  return 'idle';
}

function Connector({ dir, state, snake }: { dir: 'right' | 'left' | 'down'; state: Edge; snake: boolean }) {
  const pos = {
    right: 'left-full top-1/2 h-[3px] w-10 -translate-y-1/2',
    left: 'right-full top-1/2 h-[3px] w-10 -translate-y-1/2',
    down: cx('left-1/2 top-full w-[3px] -translate-x-1/2', snake ? 'h-12' : 'h-6'),
  }[dir];
  const tone = state === 'active'
    ? cx('bg-accent/25', dir === 'down'
      ? 'bg-[linear-gradient(180deg,var(--accent)_50%,transparent_50%)] bg-[length:100%_16px] animate-flow-y'
      : cx('bg-[linear-gradient(90deg,var(--accent)_50%,transparent_50%)] bg-[length:16px_100%]', dir === 'left' ? 'animate-flow-x-rev' : 'animate-flow-x'))
    : { done: 'bg-ok/60', off: 'bg-line', idle: 'bg-line-2' }[state];
  return <span aria-hidden className={cx('pointer-events-none absolute rounded-full motion-reduce:animate-none', pos, tone)} />;
}

const CARD_TONE: Partial<Record<StepStatus, string>> = {
  running: 'border-accent/70 shadow-[0_0_0_4px_var(--accent-soft)]',
  queued: 'border-accent/40',
  failed_retryable: 'border-warn/60',
  failed: 'border-bad/60 bg-bad-soft',
  waiting_gate: 'border-warn/70 bg-warn-soft shadow-[0_0_0_4px_var(--warn-soft)]',
  succeeded: 'border-line',
  disabled: 'border-dashed bg-surface-2 [&_*]:!text-fg-3', // no opacity: text keeps AA contrast
  cancelled: 'bg-surface-2 [&_*]:!text-fg-3',
};
export const STEP_ICON_TONE: Partial<Record<StepStatus, string>> = {
  running: 'bg-accent text-white', queued: 'bg-accent-soft text-accent', succeeded: 'bg-ok-soft text-ok', failed: 'bg-bad/15 text-bad',
  waiting_gate: 'bg-warn/15 text-warn', failed_retryable: 'bg-warn/15 text-warn', skipped: 'bg-surface-2 text-fg-3',
};

export function PipelineCanvas({ steps, selected, onSelect, costByStep, finale }: {
  steps: RunStep[]; selected: string | null; onSelect: (node: string) => void; costByStep: Map<string, number>; finale?: React.ReactNode;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  // The snake needs ~150 px per card; below that one column reads better than truncated labels.
  const snake = width >= 820;
  return (
    <div ref={ref} role="list" aria-label="Pipeline steps" className={cx('grid', snake ? 'grid-cols-5 gap-x-10 gap-y-12' : 'grid-cols-1 gap-6')}>
        {steps.map((s, i) => {
          const p = place(i);
          const next = steps[i + 1];
          const pr = progress(s);
          const dur = stepDuration(s);
          const cost = costByStep.get(s.id);
          const isSel = selected === s.node;
          return (
            <div key={s.id} role="listitem" className={cx('relative', snake && COL[p.col], snake && ROW[p.row])}>
              <button
                type="button"
                onClick={() => onSelect(s.node)}
                aria-pressed={isSel}
                aria-label={`Step ${i + 1}, ${s.label}: ${STATUS_LABEL[s.status]}`}
                className={cx(
                  'group relative flex h-full min-h-[118px] w-full flex-col overflow-hidden rounded-[12px] border bg-surface p-3 text-left transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-px hover:border-line-2 hover:shadow-md motion-reduce:hover:translate-y-0',
                  CARD_TONE[s.status] ?? 'border-line',
                  isSel && '!border-fg/70 ring-2 ring-fg/70 ring-offset-2 ring-offset-bg',
                )}
              >
                {s.status === 'running' && <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 overflow-hidden"><span className="block h-full w-2/5 animate-indeterminate bg-accent" /></span>}
                <span className="flex items-center gap-2">
                  <span className={cx('relative grid h-8 w-8 shrink-0 place-items-center rounded-[9px] transition-colors', STEP_ICON_TONE[s.status] ?? 'bg-surface-2 text-fg-2')}>
                    <Icon name={NODE_ICON[s.node] ?? 'spark'} className="h-4 w-4" />
                    {s.status === 'succeeded' && (
                      <span className="absolute -bottom-1 -right-1 grid h-3.5 w-3.5 place-items-center rounded-full bg-ok text-bg ring-2 ring-surface"><Icon name="check" className="h-2.5 w-2.5" /></span>
                    )}
                  </span>
                  <span className="font-mono text-[11px] text-fg-3">{String(i + 1).padStart(2, '0')}</span>
                  <span className={cx('ml-auto inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[11px]',
                    s.status === 'waiting_gate' ? 'bg-warn/15 font-medium text-warn' : s.status === 'failed' ? 'bg-bad/15 font-medium text-bad' : s.status === 'running' ? 'bg-accent-soft font-medium text-accent' : 'text-fg-3')}>
                    <StatusDot status={s.status} size={6} />
                    {STATUS_LABEL[s.status]}
                  </span>
                </span>
                <span className="mt-2.5 truncate font-medium leading-5">{s.label}</span>
                <span className={cx('truncate text-xs', s.status === 'failed' ? 'text-bad' : s.status === 'waiting_gate' ? 'text-warn' : 'text-fg-3')}>{stepMeta(s)}</span>
                <span className="mt-auto flex items-center gap-2 pt-2.5">
                  <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-surface-3">
                    {pr.indeterminate
                      ? <span className="absolute inset-y-0 w-2/5 animate-indeterminate rounded-full bg-accent" />
                      : <span className={cx('absolute inset-y-0 left-0 rounded-full transition-[width] duration-500', s.status === 'succeeded' ? 'bg-ok' : s.status === 'failed' ? 'bg-bad' : 'bg-accent')} style={{ width: `${pr.pct}%` }} />}
                  </span>
                  {(dur !== null || !!cost) && (
                    <span className="shrink-0 font-mono text-[11px] text-fg-3">
                      {dur !== null ? fmtDuration(dur) : ''}{dur !== null && cost ? ' · ' : ''}{cost ? `$${cost.toFixed(2)}` : ''}
                    </span>
                  )}
                </span>
              </button>
              {next && <Connector dir={snake ? direction(i) : 'down'} state={edgeState(s, next)} snake={snake} />}
            </div>
          );
        })}
      {finale && <div role="listitem" aria-label="Finish line" className={cx('min-w-0', snake && steps.length === 13 ? 'col-span-2 col-start-4 row-start-3' : '')}>{finale}</div>}
    </div>
  );
}

export function CanvasLegend() {
  const items: [StepStatus, string][] = [['pending', 'Pending'], ['running', 'Running'], ['succeeded', 'Done'], ['failed', 'Failed'], ['waiting_gate', 'Needs you'], ['skipped', 'Skipped'], ['disabled', 'Not in template']];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-fg-3">
      {items.map(([s, l]) => <span key={s} className="flex items-center gap-1.5"><StatusDot status={s} size={7} />{l}</span>)}
    </div>
  );
}
