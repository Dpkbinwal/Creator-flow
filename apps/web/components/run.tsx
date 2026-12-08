'use client';
// Automation Studio building blocks (docs/18 §3: "Step pulse on running nodes; failed node: reason + Retry / Regenerate / Skip;
// gate node: call to action").
import type { RunStatus, RunStep, StepStatus } from '../lib/api';
import { Badge } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const STATUS_LABEL: Record<StepStatus, string> = {
  pending: 'Pending', queued: 'Queued', running: 'Running', waiting_gate: 'Needs you', failed_retryable: 'Retrying',
  succeeded: 'Done', failed: 'Failed', skipped: 'Skipped', disabled: 'Off', cancelled: 'Cancelled',
};

export function StatusDot({ status, size = 10 }: { status: StepStatus; size?: number }) {
  const color: Record<StepStatus, string> = {
    pending: 'bg-line-2', queued: 'border-2 border-accent bg-transparent', running: 'bg-accent', waiting_gate: 'bg-warn',
    failed_retryable: 'bg-warn', succeeded: 'bg-ok', failed: 'bg-bad', skipped: 'bg-fg-3', disabled: 'bg-surface-3', cancelled: 'bg-fg-3',
  };
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }} aria-hidden>
      {(status === 'running' || status === 'failed_retryable') && <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-40" />}
      <span className={cx('relative inline-block h-full w-full rounded-full', color[status])} />
    </span>
  );
}

/** What a waiting run is waiting for, in a few words (GATE_REASONS in @cf/shared). */
export const GATE_LABEL: Record<string, string> = {
  pick_niche: 'Pick a niche', client_approval: 'Waiting for client', changes_requested: 'Changes requested', no_provider: 'Waiting: no AI provider', budget_reached: 'Waiting: budget reached',
  qc_review: 'QC needs review', fact_review: 'Fact check needs review',
};

export function RunStatusBadge({ status, gateReason }: { status: RunStatus; gateReason?: string | null }) {
  const map: Record<RunStatus, ['neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent', string]> = {
    running: ['accent', 'Running'], paused: ['neutral', 'Paused'], waiting: ['warn', (gateReason && GATE_LABEL[gateReason]) || 'Waiting'],
    completed: ['ok', 'Completed'], failed: ['bad', 'Failed'], cancelled: ['neutral', 'Stopped'],
  };
  const [tone, label] = map[status];
  return <span data-testid="run-status" data-status={status} className="contents"><Badge tone={tone}>{label}</Badge></span>;
}

export function SceneChips({ step, onRetryScene, disabled }: { step: RunStep; onRetryScene?: (sceneNo: number) => void; disabled?: boolean }) {
  if (!step.tasks.length) return null;
  const tone: Partial<Record<StepStatus, string>> = {
    succeeded: 'border-ok/40 bg-ok-soft text-ok', failed: 'border-bad/50 bg-bad-soft text-bad', running: 'border-accent bg-accent-soft text-fg',
    failed_retryable: 'border-warn/50 bg-warn-soft text-warn', queued: 'border-line-2 text-fg-2', cancelled: 'border-line text-fg-3',
  };
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" aria-label={`${step.label} scenes`}>
      {step.tasks.map((t) => {
        const canRetry = t.status === 'failed' && step.status === 'failed' && !!onRetryScene;
        return (
          <button
            key={t.id}
            type="button"
            disabled={!canRetry || disabled}
            onClick={() => canRetry && onRetryScene!(t.sceneNo)}
            title={t.error ? `Scene ${t.sceneNo}: ${t.error}${canRetry ? ' — click to retry' : ''}` : `Scene ${t.sceneNo}: ${STATUS_LABEL[t.status]}${t.attempt > 1 ? ` (attempt ${t.attempt})` : ''}`}
            className={cx('h-7 min-w-[2.25rem] rounded-ctl border px-2 font-mono text-xs', tone[t.status] ?? 'border-line text-fg-3', canRetry && 'cursor-pointer hover:bg-bad hover:text-white', t.status === 'running' && 'animate-pulse')}
          >
            {canRetry ? `↻ ${t.sceneNo}` : t.sceneNo}
          </button>
        );
      })}
    </div>
  );
}

/** Readable preview of a step's output. */
export function OutputPreview({ step }: { step: RunStep }) {
  const o = step.output;
  if (!o) return <p className="text-sm text-fg-3">No output yet.</p>;
  if (step.node === 'script') {
    return (
      <div className="space-y-2 text-base">
        <p><span className="text-fg-3">Hook · </span>{o.hook}</p>
        <p><span className="text-fg-3">Body · </span>{o.body}</p>
        <p><span className="text-fg-3">CTA · </span>{o.cta}</p>
      </div>
    );
  }
  if (step.node === 'niche' && Array.isArray(o.niches)) {
    const picked = (step.selection as { nicheIndex?: number } | null)?.nicheIndex;
    return (
      <ol className="space-y-1 text-base">
        {o.niches.map((n: { title: string; score: number }, i: number) => (
          <li key={i} className={cx('flex justify-between gap-3', picked === i && 'font-medium text-accent')}>
            <span>{i + 1}. {n.title}{picked === i && ' ✓'}</span><span className="font-mono text-fg-3">{n.score}</span>
          </li>
        ))}
      </ol>
    );
  }
  if (Array.isArray(o.ideas)) return <ul className="list-disc space-y-1 pl-5 text-base">{o.ideas.slice(0, 5).map((x: { hook: string }, i: number) => <li key={i}>{x.hook}</li>)}</ul>;
  if (Array.isArray(o.scenes) && o.scenes[0]?.prompt) return <ul className="space-y-1 text-base">{o.scenes.map((x: { sceneNo: number; prompt: string }) => <li key={x.sceneNo}><span className="font-mono text-fg-3">{x.sceneNo}.</span> {x.prompt}</li>)}</ul>;
  if (step.node === 'voice' && (typeof o.durationMs === 'number' || Array.isArray(o.words))) {
    return (
      <p className="text-base text-fg-2">
        Voice-over{typeof o.durationMs === 'number' ? ` · ${(o.durationMs / 1000).toFixed(1)} s` : ''}
        {Array.isArray(o.words) ? ` · ${o.words.length} timed words` : ''}{typeof o.voice === 'string' ? ` · ${o.voice}` : ''}
      </p>
    );
  }
  if (Array.isArray(o.checks)) {
    // Quality control: { overall, checks: [{ id, label, result: pass|warn|fail, detail }] } (older runs: { check, result }).
    const mark = { pass: ['✓', 'text-ok'], warn: ['!', 'text-warn'], fail: ['✕', 'text-bad'] } as Record<string, [string, string]>;
    return (
      <div className="space-y-2">
        {typeof o.overall === 'string' && <p className="text-sm text-fg-2">Overall: <span className={cx('font-medium', mark[o.overall]?.[1])}>{o.overall === 'warn' ? 'passed with warnings' : o.overall === 'pass' ? 'passed' : 'failed'}</span></p>}
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-1 text-base sm:grid-cols-2">
          {o.checks.map((c: { id?: string; label?: string; check?: string; result: string; detail?: string; scenes?: number[] }, i: number) => {
            const [sym, tone] = mark[c.result] ?? ['✓', 'text-ok'];
            return <li key={c.id ?? c.check ?? i} title={c.detail} className="flex gap-1.5"><span className={cx('w-3 shrink-0 text-center', tone)} aria-label={c.result}>{sym}</span><span className="min-w-0 truncate">{c.label ?? c.check}{c.scenes?.length ? <span className="text-fg-3"> · scene{c.scenes.length > 1 ? 's' : ''} {c.scenes.join(', ')}</span> : null}</span></li>;
          })}
        </ul>
      </div>
    );
  }
  if (step.node === 'edit' && typeof o.sha256 === 'string') {
    return (
      <p className="text-base text-fg-2">
        Final render{typeof o.durationMs === 'number' ? ` · ${(o.durationMs / 1000).toFixed(1)} s` : ''}{o.width ? ` · ${o.width}×${o.height}` : ''}{o.fps ? ` · ${Math.round(o.fps)} fps` : ''}
        <span className="mt-1 block font-mono text-xs text-fg-3" title={o.sha256}>sha256 {o.sha256.slice(0, 16)}…</span>
      </p>
    );
  }
  return <pre tabIndex={0} className="max-h-64 overflow-auto rounded-ctl bg-surface-2 p-3 font-mono text-xs text-fg-2">{JSON.stringify(o, null, 2)}</pre>;
}
