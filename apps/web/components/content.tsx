'use client';
// Shared building blocks for the project content area (Phase 4): tab strip with status dots, empty states,
// the "Regenerate with guidance" dialog, a duration meter and a small accessible dialog.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { Dialog } from './dialog';
import type { Run } from '../lib/api';
import {
  BUSY_STEP, fmtClock, regenerateState, regenUsage, rerunsAfter, useContentStatus, useProjectRuns, useRegenerate, type ContentNode, type ContentState, type NodeStatus,
} from '../lib/content';
import { preparing as dubPreparing, useVideoDubs } from '../lib/dub';
import { useHookLab } from '../lib/hooks-lab';
import { usePosts } from '../lib/publishing';
import { useScope } from '../lib/video-scope';
import { Icon, type IconName } from './icons';
import { Button, Card, ErrorBanner, Textarea } from './ui';

export { Dialog };

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const CONTENT_PAGES: { node: ContentNode; slug: string; tab: string; title: string; open: string; icon: IconName; what: string }[] = [
  { node: 'niche', slug: 'niche', tab: 'Niche', title: 'Niche Discovery', open: 'Open Niche Discovery', icon: 'compass', what: '10 scored niches' },
  { node: 'research', slug: 'research', tab: 'Research', title: 'Content Research', open: 'Open Content Research', icon: 'search', what: '10 video ideas' },
  { node: 'script', slug: 'script', tab: 'Script', title: 'Script Studio', open: 'Open in Script Studio', icon: 'pen', what: 'Hook, body, CTA, scenes' },
  { node: 'story', slug: 'storyboard', tab: 'Storyboard', title: 'Storyboard Studio', open: 'Open in Storyboard Studio', icon: 'board', what: 'Scene-by-scene plan' },
  { node: 'voice', slug: 'voice', tab: 'Voice', title: 'Voice Studio', open: 'Open in Voice Studio', icon: 'mic', what: 'Narration + word timings' },
  { node: 'video', slug: 'video', tab: 'Video', title: 'AI Video Studio', open: 'Open in Video Studio', icon: 'video', what: 'Scenes, render, quality check' },
];
/** The studio for a pipeline step. Image, video, render and QC all live in the Video Studio. */
export const contentPage = (node: string) => CONTENT_PAGES.find((p) => p.node === (['image', 'edit', 'qc'].includes(node) ? 'video' : node));

const DOT: Record<ContentState, string> = {
  ready: 'bg-ok', none: 'border-[1.5px] border-fg-3 bg-transparent', stale: 'bg-warn', running: 'bg-accent', gate: 'bg-warn',
  error: 'bg-bad', loading: 'bg-line-2',
};
export function StateDot({ state }: { state: ContentState }) {
  return (
    <span className="relative inline-flex h-2 w-2 shrink-0" aria-hidden>
      {state === 'running' && <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-50" />}
      <span className={cx('relative inline-block h-full w-full rounded-full', DOT[state])} />
    </span>
  );
}

/** Project content sub-navigation. Each tab says, in words and a dot, whether its content exists. */
export function ContentTabs({ projectId }: { projectId: string }) {
  const path = usePathname();
  const status = useContentStatus(projectId);
  const scope = useScope(projectId);
  return (
    <nav aria-label="Project content" className="relative -mx-1 overflow-x-auto px-1 [scrollbar-width:none]"> {/* relative: contains the sr-only (absolute) labels so they cannot widen the page */}
      <ul className="flex min-w-max gap-1 border-b border-line">
        {CONTENT_PAGES.map((p) => {
          const href = scope.href(p.slug);
          const on = path === href;
          const s = status[p.node];
          return (
            <li key={p.node}>
              <Link
                href={href}
                aria-current={on ? 'page' : undefined}
                title={`${p.title}: ${s.note}`}
                className={cx(
                  '-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-base transition-colors',
                  on ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg',
                )}
              >
                <Icon name={p.icon} className="hidden h-4 w-4 sm:block" />
                {p.tab}
                <StateDot state={s.state} />
                <span className="sr-only">({s.note})</span>
              </Link>
            </li>
          );
        })}
        <PublishTab projectId={projectId} on={path === scope.href('publish')} />
        <DubTab projectId={projectId} on={path === scope.href('dub')} />
        <HooksTab projectId={projectId} on={path === scope.href('hooks')} />
      </ul>
    </nav>
  );
}

/** Publish (Phase 7) comes after Video: its dot says whether the project's posts are out, on their way or need someone. */
function PublishTab({ projectId, on }: { projectId: string; on: boolean }) {
  const scope = useScope(projectId);
  const posts = usePosts(scope.videoId ? { videoId: scope.videoId } : { projectId });
  const ps = (posts.data ?? []).filter((p) => p.status !== 'cancelled');
  const published = ps.filter((p) => p.status === 'published').length;
  const s: NodeStatus = posts.isLoading ? { state: 'loading', note: 'Loading' }
    : posts.error ? { state: 'error', note: 'Could not load' }
    : ps.some((p) => p.status === 'failed') ? { state: 'error', note: 'A post failed' }
    : ps.some((p) => p.status === 'held' || p.status === 'needs_decision') ? { state: 'gate', note: 'A post needs attention' }
    : ps.some((p) => ['queued', 'uploading', 'processing'].includes(p.status)) ? { state: 'running', note: 'Publishing now' }
    : published ? { state: 'ready', note: `Published · ${published} post${published > 1 ? 's' : ''}` }
    : ps.length ? { state: 'stale', note: `${ps.length} scheduled` }
    : { state: 'none', note: 'Not published yet' };
  return (
    <li>
      <Link
        href={scope.href('publish')}
        aria-current={on ? 'page' : undefined}
        title={`Publish: ${s.note}`}
        className={cx(
          '-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-base transition-colors',
          on ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg',
        )}
      >
        <Icon name="share" className="hidden h-4 w-4 sm:block" />
        Publish
        <StateDot state={s.state} />
        <span className="sr-only">({s.note})</span>
      </Link>
    </li>
  );
}

/** docs/38 §3.4 Dub studio: after Publish; its dot says whether this video has dubs and whether one is being made. */
function DubTab({ projectId, on }: { projectId: string; on: boolean }) {
  const scope = useScope(projectId);
  const dubs = useVideoDubs(scope.videoId);
  const items = dubs.data?.items ?? [];
  const s: NodeStatus = !scope.videoId ? { state: 'none', note: 'Dub the newest video into other languages' }
    : dubs.isLoading ? { state: 'loading', note: 'Loading' }
    : dubs.error ? { state: 'error', note: 'Could not load' }
    : items.some((d) => d.status === 'failed') ? { state: 'error', note: 'A dub failed' }
    : items.some(dubPreparing) ? { state: 'running', note: 'Translating' }
    : items.length ? { state: 'ready', note: `${items.length} dub${items.length > 1 ? 's' : ''}` }
    : { state: 'none', note: dubs.data?.source.blocked ? 'Opens once a render is approved' : 'No dubs yet' };
  return (
    <li>
      <Link
        href={scope.href('dub')}
        aria-current={on ? 'page' : undefined}
        title={`Dub: ${s.note}`}
        className={cx(
          '-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-base transition-colors',
          on ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg',
        )}
      >
        <Icon name="volume" className="hidden h-4 w-4 sm:block" />
        Dub
        <StateDot state={s.state} />
        <span className="sr-only">({s.note})</span>
      </Link>
    </li>
  );
}

/** docs/38 §3.7 Hook lab: its dot says whether openings exist, a live test runs, or a winner was picked. */
function HooksTab({ projectId, on }: { projectId: string; on: boolean }) {
  const scope = useScope(projectId);
  const hooks = useHookLab(scope.videoId);
  const h = hooks.data;
  const s: NodeStatus = !scope.videoId ? { state: 'none', note: 'Test openings for the newest video' }
    : hooks.isLoading ? { state: 'loading', note: 'Loading' }
    : hooks.error ? { state: 'error', note: 'Could not load' }
    : h?.test?.status === 'running' ? { state: 'running', note: 'Live test running' }
    : h?.test?.status === 'decided' ? { state: 'ready', note: `Variant ${h.test.winnerLabel} won` }
    : h?.variants.length ? { state: 'stale', note: '3 openings scored, not tested' }
    : { state: 'none', note: h?.blocked ? 'Opens once there is a script' : 'No openings yet' };
  return (
    <li>
      <Link
        href={scope.href('hooks')}
        aria-current={on ? 'page' : undefined}
        title={`Hook lab: ${s.note}`}
        className={cx(
          '-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-base transition-colors',
          on ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg',
        )}
      >
        <Icon name="flask" className="hidden h-4 w-4 sm:block" />
        Hook lab
        <StateDot state={s.state} />
        <span className="sr-only">({s.note})</span>
      </Link>
    </li>
  );
}

/** The same five steps as cards, for the project page. */
export function ContentOverview({ projectId }: { projectId: string }) {
  const status = useContentStatus(projectId);
  const scope = useScope(projectId);
  return (
    <ul className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Project content">
      {CONTENT_PAGES.map((p) => {
        const s = status[p.node];
        return (
          <li key={p.node}>
            <Link href={scope.href(p.slug)} className="flex h-full flex-col gap-1 rounded-card border border-line bg-surface px-3.5 py-3 hover:bg-surface-2">
              <span className="flex items-center gap-2 font-medium"><Icon name={p.icon} className="h-4 w-4 text-fg-2" />{p.tab}</span>
              <span className="flex items-center gap-1.5 text-sm text-fg-3"><StateDot state={s.state} />{s.note}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Nothing generated yet: say why and point at the run that will make it. */
export function NotGenerated({ projectId, node, title, body }: { projectId: string; node: ContentNode; title: string; body: string }) {
  const runs = useProjectRuns(projectId);
  const scope = useScope(projectId);
  const active = runs.data?.find((r) => ['running', 'paused', 'waiting'].includes(r.status));
  return (
    <Card className="flex flex-col items-center px-6 py-12 text-center">
      <span className="grid h-10 w-10 place-items-center rounded-ctl bg-surface-2 text-fg-2"><Icon name={contentPage(node)?.icon ?? 'spark'} className="h-5 w-5" /></span>
      <p className="mt-3 text-md font-medium">{title}</p>
      <p className="mt-1 max-w-md text-base text-fg-2">{body}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {active ? (
          <Link href={`/runs/${active.id}`}><Button>Open the active run</Button></Link>
        ) : (
          <Link href={scope.href('automation')}><Button>Start a run</Button></Link>
        )}
      </div>
      {active && <p className="mt-3 text-sm text-fg-3">A run is in progress. This page fills in on its own when the step finishes.</p>}
    </Card>
  );
}

/** Small, honest hint: text generation is simulated until a real model is connected. */
export function SimulatedHint({ what = 'text' }: { what?: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info"
      title={`Simulated ${what}: realistic, schema-valid content from the simulation provider. No real AI model was called.`}
    >
      <Icon name="flask" className="h-3 w-3" />Simulated {what}
    </span>
  );
}

export function Note({ tone, icon, children, action, label }: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral'; icon: IconName; children: React.ReactNode; action?: React.ReactNode; label?: string }) {
  const t = {
    ok: 'border-ok/30 bg-ok-soft [&>svg]:text-ok', warn: 'border-warn/40 bg-warn-soft [&>svg]:text-warn', bad: 'border-bad/40 bg-bad-soft [&>svg]:text-bad',
    info: 'border-info/30 bg-info-soft [&>svg]:text-info', neutral: 'border-line bg-surface-2 [&>svg]:text-fg-2',
  }[tone];
  return (
    <div role={tone === 'bad' ? 'alert' : 'note'} aria-label={label} className={cx('flex flex-wrap items-start gap-x-2.5 gap-y-2 rounded-card border px-4 py-3 text-base', t)}>
      <Icon name={icon} className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1 text-fg-2">{children}</div>
      {action && <div className="flex shrink-0 flex-wrap gap-2">{action}</div>}
    </div>
  );
}

/**
 * "Regenerate with guidance": runs the step again in its run (POST …/steps/:node/commands, command regenerate).
 * The new output is a new version; earlier versions are kept.
 */
export function RegenerateButton({ projectId, node, run, label = 'Regenerate', what, examples }: {
  projectId: string; node: ContentNode; run: Run | undefined; label?: string; what: string; examples?: string;
}) {
  const [open, setOpen] = useState(false);
  const [guidance, setGuidance] = useState('');
  const regen = useRegenerate(projectId, run, node);
  const state = regenerateState(run, node);
  const after = rerunsAfter(run, node);
  const usage = regenUsage(run, node);
  const running = !!run?.steps.find((s) => s.node === node && BUSY_STEP.includes(s.status));
  const close = () => { setOpen(false); regen.reset(); };
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} disabled={running} aria-haspopup="dialog">
        <Icon name="spark" className="h-3.5 w-3.5" />{running ? 'Regenerating…' : label}
      </Button>
      <Dialog
        open={open}
        onClose={close}
        title={label}
        footer={regen.isSuccess ? (
          <>
            {run && <Link href={`/runs/${run.id}`}><Button variant="secondary">Watch in Automation Studio</Button></Link>}
            <Button onClick={close}>Done</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button onClick={() => regen.mutate(guidance)} disabled={!state.ok || regen.isPending || guidance.length > 1000}>
              {regen.isPending ? 'Starting…' : 'Regenerate'}
            </Button>
          </>
        )}
      >
        {regen.isSuccess ? (
          <p role="status" className="text-base text-fg-2">Regenerating {what}. This page updates on its own when the new version is ready; the current version stays in the history.</p>
        ) : (
          <div className="space-y-3">
            <p className="text-base text-fg-2">Makes a new version of {what} in the run it came from. The current version is kept.</p>
            {usage && <p data-testid="regen-usage" className="text-sm text-fg-3">{usage}.</p>}
            {after.labels.length > 0 && (
              <Note tone="neutral" icon="info">
                <span data-testid="regen-reruns">Then these steps run again, so the video matches: {after.labels.join(', ')}.{after.approval ? ' Any open client review is closed; the client reviews the new version.' : ''}</span>
              </Note>
            )}
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-fg-2">Guidance (optional)</span>
              <Textarea rows={3} value={guidance} onChange={(e) => setGuidance(e.target.value)} placeholder={examples ?? 'What should change?'} maxLength={1000} />
              <span className="mt-1 block text-right text-xs text-fg-3">{guidance.length} / 1000</span>
            </label>
            {!state.ok && <Note tone="neutral" icon="info">{state.reason}</Note>}
            <ErrorBanner error={regen.error} />
          </div>
        )}
      </Dialog>
    </>
  );
}

/** Radio-style segmented control. */
export function Segmented<T extends string>({ label, options, value, onChange, size = 'md' }: {
  label: string; options: readonly { id: T; label: string }[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-ctl border border-line-2 bg-surface p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cx('rounded-[6px] px-2.5', size === 'sm' ? 'py-0.5 text-xs' : 'py-1 text-sm', value === o.id ? 'bg-surface-3 font-medium text-fg' : 'text-fg-3 hover:text-fg')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Estimated length against the target, with the allowed band drawn on the bar. */
export function DurationMeter({ estMs, targetMs, tolerance = 0.1, label = 'Estimated length' }: { estMs: number; targetMs: number; tolerance?: number; label?: string }) {
  const max = Math.max(targetMs * 1.5, estMs * 1.05, 1);
  const lo = targetMs * (1 - tolerance);
  const hi = targetMs * (1 + tolerance);
  const within = estMs >= lo && estMs <= hi;
  const diff = estMs - targetMs;
  const pct = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="text-fg-2">{label}</span>
        <span className="font-mono">
          {fmtClock(estMs)} <span className="text-fg-3">/ {fmtClock(targetMs)} target</span>
        </span>
      </div>
      <div
        className="relative mt-1.5 h-2 rounded-full bg-surface-3"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(max / 1000)}
        aria-valuenow={Math.round(estMs / 1000)}
        aria-valuetext={`${fmtClock(estMs)} of a ${fmtClock(targetMs)} target, ${within ? 'within' : 'outside'} ±${Math.round(tolerance * 100)}%`}
      >
        <span className="absolute inset-y-0 rounded-full bg-ok/20" style={{ left: pct(lo), width: `calc(${pct(hi)} - ${pct(lo)})` }} />
        <span className={cx('absolute inset-y-0 left-0 rounded-full', within ? 'bg-ok' : 'bg-warn')} style={{ width: pct(estMs) }} />
        <span className="absolute -inset-y-1 w-0.5 rounded-full bg-fg/60" style={{ left: pct(targetMs) }} />
      </div>
      <p className={cx('mt-1.5 text-sm', within ? 'text-ok' : 'text-warn')}>
        {within
          ? `Within ±${Math.round(tolerance * 100)}% of the target`
          : `${Math.abs(Math.round(diff / 1000))} s ${diff > 0 ? 'too long' : 'too short'}: aim for ${fmtClock(lo)}–${fmtClock(hi)}`}
      </p>
    </div>
  );
}

/** Label/value pairs in a compact grid. */
export function Facts({ items, className }: { items: [string, React.ReactNode][]; className?: string }) {
  return (
    <dl className={cx('grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm', className)}>
      {items.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-3">{k}</dt>
          <dd className="min-w-0 break-words text-fg">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 0–100 score as a ring with the number inside (the prototype's score chip). */
export function ScoreRing({ value, label = 'Score', size = 44 }: { value: number; label?: string; size?: number }) {
  const r = 16;
  const c = 2 * Math.PI * r;
  const tone = value >= 75 ? 'text-ok' : value >= 50 ? 'text-accent' : 'text-warn';
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }} role="img" aria-label={`${label} ${value} out of 100`}>
      <svg viewBox="0 0 40 40" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="20" cy="20" r={r} fill="none" strokeWidth="3.5" className="stroke-surface-3" />
        <circle cx="20" cy="20" r={r} fill="none" strokeWidth="3.5" strokeLinecap="round" stroke="currentColor" className={tone} strokeDasharray={`${(value / 100) * c} ${c}`} />
      </svg>
      <span className="font-mono text-sm font-medium" aria-hidden>{value}</span>
    </span>
  );
}

/** Skeleton blocks while a page loads (docs/18: "ten skeleton cards"). */
export function Skeleton({ count = 6, className = 'h-40' }: { count?: number; className?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => <div key={i} className={cx('animate-pulse rounded-card border border-line bg-surface-2', className)} />)}
    </div>
  );
}
