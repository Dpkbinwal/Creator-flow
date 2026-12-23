'use client';
// Automation Studio (docs/18 §3, POC-1 F1): run hero → 13-step canvas → step inspector + run log.
// All live: Socket.IO events invalidate the run and its log; nothing here is simulated in the browser.
// On wide screens the inspector docks to the right of the canvas (as in the prototype) and the log sits under the canvas.
import { confirmDialog } from '../../../../components/confirm';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { NODE_CAPABILITY, type NodeId } from '@cf/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CAP_SHORT } from '../../../../components/ai';
import { contentPage } from '../../../../components/content';
import { SpendBar } from '../../../../components/ai-budget';
import { ChangesRequestedGate, ClientApprovalGate } from '../../../../components/approval';
import { FactGate } from '../../../../components/fact-check';
import { Icon, NODE_ICON, type IconName } from '../../../../components/icons';
import { CanvasLegend, fmtDuration, PHASES, PipelineCanvas, STEP_ICON_TONE, stepDuration, stepMeta, useElementWidth } from '../../../../components/pipeline-canvas';
import { AskWhy } from '../../../../components/assistant';
import { PublishStepOutput } from '../../../../components/publishing';
import { OutputPreview, RunStatusBadge, SceneChips, STATUS_LABEL } from '../../../../components/run';
import { Badge, Breadcrumbs, Button, Card, ErrorBanner, Skeleton } from '../../../../components/ui';
import { OverrideNote, QcChecks, QcOverrideForm } from '../../../../components/video';
import { api, getOrNull, type BudgetsView, type NichesView, type Page, type Run, type RunEvent, type RunStatus, type RunStep, type StepStatus, type Template, atLeast } from '../../../../lib/api';
import { ck, fmtLeft, regenUsage, rerunsAfter, stepEta, useRunVideo } from '../../../../lib/content';
import { videoRoot } from '../../../../lib/video-scope';
import { useAiLive, useLive } from '../../../../lib/live';
import { useMe } from '../../../../lib/session';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const money = (n: number) => `$${n.toFixed(2)}`;
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const ACTIVE = ['running', 'waiting', 'paused'];
const NOW_STATUSES: StepStatus[] = ['running', 'queued', 'waiting_gate', 'failed', 'failed_retryable'];

/** The run's colour: drives the progress ring, the glow and the bar. */
const RUN_TONE: Record<RunStatus, { stroke: string; glow: string; bar: string }> = {
  running: { stroke: 'var(--accent)', glow: 'bg-accent/15', bar: 'bg-accent' },
  paused: { stroke: 'var(--fg-3)', glow: 'bg-fg-3/10', bar: 'bg-fg-3' },
  waiting: { stroke: 'var(--warn)', glow: 'bg-warn/15', bar: 'bg-warn' },
  completed: { stroke: 'var(--ok)', glow: 'bg-ok/15', bar: 'bg-ok' },
  failed: { stroke: 'var(--bad)', glow: 'bg-bad/15', bar: 'bg-bad' },
  cancelled: { stroke: 'var(--fg-3)', glow: 'bg-fg-3/10', bar: 'bg-fg-3' },
};
const SEGMENT: Record<StepStatus, string> = {
  pending: 'bg-surface-3', queued: 'bg-accent/50', running: 'bg-accent animate-pulse', waiting_gate: 'bg-warn', failed_retryable: 'bg-warn/70',
  succeeded: 'bg-ok', failed: 'bg-bad', skipped: 'bg-fg-3/40', disabled: 'bg-surface-3/60 [background-image:repeating-linear-gradient(135deg,transparent_0_3px,var(--line-2)_3px_4px)]', cancelled: 'bg-fg-3/30',
};

/** Re-renders every second while `on`, for the elapsed timer. */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export default function AutomationStudio() {
  const { id } = useParams<{ id: string }>();
  const { data: me } = useMe();
  useAiLive(); // docs/35 G42: a provider or budget gate updates as soon as an admin fixes AI models
  const qc = useQueryClient();
  const run = useQuery({ queryKey: ['run', id], queryFn: async () => (await api<Run>(`/runs/${id}`)).data, refetchInterval: (q) => (q.state.data && ['running', 'waiting'].includes(q.state.data.status) ? 15_000 : false) });
  const events = useQuery({ queryKey: ['run-events', id], queryFn: async () => (await api<Page<RunEvent>>(`/runs/${id}/events?limit=200`)).data });
  const templates = useQuery({ queryKey: ['templates'], queryFn: async () => (await api<{ items: Template[] }>('/templates')).data.items, staleTime: Infinity });
  const projectId = run.data?.projectId;
  // The QC gate card reads the project's Video Studio view, so run events refresh it too.
  // The approval cards read the approvals; a client's decision (approval.updated) refreshes them and the run.
  // The publish step's posts move on their own (post.updated reaches the workspace), so the publishing queries refresh too.
  const live = useLive(`run:${id}`, projectId ? [['run', id], ['run-events', id], ck.video(run.data?.videoId ? `v:${run.data.videoId}` : projectId), ['videos', projectId], ['approvals'], ['publishing']] : [['run', id], ['run-events', id], ['approvals'], ['publishing']]);
  const r = run.data;

  const enabledNodes = r?.steps.filter((s) => s.status !== 'disabled').map((s) => s.node).join(',');
  const estimate = useQuery({
    queryKey: ['estimate', r?.templateKey, enabledNodes, r?.videoId ?? r?.projectId ?? null],
    enabled: !!r,
    staleTime: Infinity,
    // docs/35 G22: sized by the run's own video (its storyboard, scene modes and length).
    queryFn: async () => (await api<{ costUsd: number }>(`/runs/estimate?templateKey=${r!.templateKey}${r!.templateKey === 'custom' ? `&nodes=${enabledNodes}` : ''}${r!.videoId ? `&videoId=${r!.videoId}` : r!.projectId ? `&projectId=${r!.projectId}` : ''}`)).data.costUsd,
  });

  // Follow mode: the inspector tracks whichever step needs attention (or is running) until the user picks one.
  const [picked, setPicked] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const focus = r?.steps.find((s) => s.status === 'waiting_gate' || s.status === 'failed')
    ?? r?.steps.find((s) => ['running', 'queued', 'failed_retryable'].includes(s.status))
    ?? [...(r?.steps ?? [])].reverse().find((s) => s.status === 'succeeded');
  const selected = follow ? focus?.node ?? picked : picked;
  const pick = (node: string) => { setPicked(node); setFollow(false); };

  const act = useMutation({
    mutationFn: async (a: { path: string; body: object }) => (await api<Run>(a.path, { method: 'POST', body: a.body })).data,
    onSuccess: (d) => { qc.setQueryData(['run', id], d); qc.invalidateQueries({ queryKey: ['run-events', id] }); qc.invalidateQueries({ queryKey: ['runs'] }); },
  });
  const runCmd = (command: string) => act.mutate({ path: `/runs/${id}/commands`, body: { command } });
  // docs/35 G21: a stopped run continues as a new run that keeps its finished steps.
  const router = useRouter();
  const restart = useMutation({
    mutationFn: async () => (await api<{ runId: string }>(`/runs/${id}/restart`, { method: 'POST', body: {} })).data,
    onSuccess: (d) => { qc.invalidateQueries({ queryKey: ['runs'] }); router.push(`/runs/${d.runId}`); },
  });
  const stepCmd = async (node: string, command: string, sceneNo?: number) => {
    // docs/35 G1: regenerating an early step reruns everything built on it; say which steps before doing it.
    const after = command === 'regenerate' && !sceneNo ? rerunsAfter(r, node) : null;
    if (after?.labels.length && !(await confirmDialog({
      title: `Regenerate ${r?.steps.find((s) => s.node === node)?.label ?? 'this step'}?`,
      body: <>These steps run again after it, so the video matches: {after.labels.join(', ')}.{after.approval ? ' Any open client review is closed; the client reviews the new version.' : ''}</>,
      confirmLabel: 'Regenerate', icon: 'spark',
    }))) return;
    act.mutate({ path: `/runs/${id}/steps/${node}/commands`, body: { command, ...(sceneNo ? { sceneNo } : {}) } });
  };

  const ordered = useMemo(() => [...(events.data?.items ?? [])].reverse(), [events.data]);
  // Actual spend per step from the ai_usage ledger (includes every scene of a fan-out step).
  const costByStep = useMemo(() => new Map((r?.steps ?? []).map((s) => [s.id, s.costUsd])), [r]);

  const now = useNow(!!r && ACTIVE.includes(r.status));
  // Wide: the inspector docks beside the canvas. Measured on the content area, so it follows the sidebar width too.
  const [studioRef, studioW] = useElementWidth<HTMLDivElement>();
  const wide = studioW >= 1340;

  if (run.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-4 w-72" />
        <Skeleton className="h-[230px] rounded-card" />
        <Skeleton className="h-[460px] rounded-card" />
      </div>
    );
  }
  if (!r) return <ErrorBanner error={run.error} />;

  const enabled = r.steps.filter((s) => s.status !== 'disabled');
  const done = enabled.filter((s) => s.status === 'succeeded' || s.status === 'skipped').length;
  const pct = enabled.length ? Math.round((done / enabled.length) * 100) : 0;
  const active = ACTIVE.includes(r.status);
  const finished = !active;
  const gate = r.steps.find((s) => s.status === 'waiting_gate');
  const failed = r.status === 'failed' ? r.steps.find((s) => s.status === 'failed') : undefined;
  const current = r.steps.find((s) => NOW_STATUSES.includes(s.status));
  const sel = r.steps.find((s) => s.node === selected) ?? null;
  const elapsed = Math.max(0, (r.finishedAt ? new Date(r.finishedAt).getTime() : now) - new Date(r.startedAt).getTime());
  const busy = act.isPending;
  const templateLabel = templates.data?.find((t) => t.key === r.templateKey)?.label ?? r.templateKey;
  const tone = RUN_TONE[r.status];
  const est = estimate.data;

  return (
    <>
      <Breadcrumbs className="mb-4" items={[
        { label: 'Automation Studio', href: '/runs' },
        { label: r.projectTitle ?? 'Project', href: `/projects/${r.projectId}` },
        ...(r.videoId && r.videoSeq ? [{ label: `Video #${r.videoSeq}`, href: videoRoot(r.projectId, r.videoId) }] : []),
        { label: `Run · ${new Date(r.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` },
      ]} />

      {/* Hero: where the run stands and what you can do about it. */}
      <Card className="relative mb-6 overflow-hidden">
        <div aria-hidden className={cx('pointer-events-none absolute -left-24 -top-28 h-72 w-[560px] rounded-full blur-3xl transition-colors duration-700', tone.glow)} />
        <div className="relative flex flex-wrap items-center gap-x-6 gap-y-4 p-6">
          <ProgressRing pct={pct} stroke={tone.stroke} spinning={r.status === 'running'} />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-[0.08em] text-fg-3">Automation run</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
              <h1 className="min-w-0 truncate text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">{r.projectTitle ?? 'Run'}</h1>
              <RunStatusBadge status={r.status} gateReason={r.gateReason} />
              {active && (
                <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs', live ? 'border-ok/30 text-ok' : 'border-warn/30 text-warn')} title={live ? 'Receiving live updates' : 'Reconnecting; the page also refreshes every 15 s'}>
                  <span className="relative flex h-1.5 w-1.5">{live && <span className="absolute inset-0 animate-ping rounded-full bg-ok opacity-60" />}<span className={cx('relative h-1.5 w-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn')} /></span>
                  {live ? 'Live' : 'Reconnecting…'}
                </span>
              )}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <Chip icon="flow">{templateLabel}</Chip>
              <Chip icon="calendar">Started {new Date(r.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</Chip>
              {r.finishedAt && <Chip icon="check">Finished {new Date(r.finishedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</Chip>}
              <Chip icon="code"><span className="font-mono">#{r.id.slice(0, 8)}</span></Chip>
              {!!r.options?.simulate && <Chip icon="flask">Test scenario</Chip>}
              {r.options?.restartedFrom && <Link href={`/runs/${r.options.restartedFrom}`} className="hover:underline"><Chip icon="retry">Restarted from #{r.options.restartedFrom.slice(0, 8)}</Chip></Link>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(r.status === 'running' || r.status === 'waiting') && <Button variant="secondary" onClick={() => runCmd('pause')} disabled={busy}><Icon name="pause" className="h-3.5 w-3.5" />Pause</Button>}
            {r.status === 'paused' && <Button onClick={() => runCmd('resume')} disabled={busy}><Icon name="play" className="h-3.5 w-3.5" />Resume</Button>}
            {active && <Button variant="danger" onClick={async () => (await confirmDialog({ title: 'Stop this run?', body: 'Work in progress is cancelled and the run cannot be resumed.', confirmLabel: 'Stop run', tone: 'danger', icon: 'stop' })) && runCmd('stop')} disabled={busy}><Icon name="stop" className="h-3.5 w-3.5" />Stop</Button>}
            <Link href={videoRoot(r.projectId, r.videoId)}><Button variant="secondary"><Icon name="folder" className="h-3.5 w-3.5" />{r.videoSeq ? `Open video #${r.videoSeq}` : 'Open project'}</Button></Link>
            {finished && <Link href={`${videoRoot(r.projectId, r.videoId)}/automation`}><Button><Icon name="retry" className="h-3.5 w-3.5" />New run</Button></Link>}
          </div>
        </div>

        {/* Stage ribbon: one segment per step, grouped Plan · Produce · Deliver. Click a segment to inspect it. */}
        <div className="relative grid gap-x-6 gap-y-3 border-t border-line px-6 py-4 sm:grid-cols-3">
          {PHASES.map((ph) => {
            const steps = r.steps.filter((s) => ph.nodes.includes(s.node));
            const on = steps.filter((s) => s.status !== 'disabled');
            const ok = on.filter((s) => s.status === 'succeeded' || s.status === 'skipped').length;
            const here = steps.some((s) => NOW_STATUSES.includes(s.status));
            return (
              <div key={ph.id} className="min-w-0">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className={cx('font-medium uppercase tracking-[0.06em]', here ? 'text-fg' : 'text-fg-3')}>{ph.label}{here && <span className="ml-1.5 normal-case tracking-normal text-accent">· now</span>}</span>
                  <span className="font-mono text-fg-3">{on.length ? `${ok}/${on.length}` : 'off'}</span>
                </div>
                <div className="mt-2 flex gap-1">
                  {steps.map((s) => (
                    <button key={s.id} type="button" onClick={() => pick(s.node)} title={`${s.label}: ${STATUS_LABEL[s.status]}`} aria-label={`Inspect ${s.label} (${STATUS_LABEL[s.status]})`}
                      className={cx('h-2 flex-1 rounded-full transition-[transform,box-shadow] hover:scale-y-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', SEGMENT[s.status], selected === s.node && 'ring-2 ring-fg/60 ring-offset-1 ring-offset-surface')} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Numbers */}
        <div className="relative grid grid-cols-2 border-t border-line lg:grid-cols-4">
          <Metric label="Progress">
            <span>{done} / {enabled.length} steps</span>
            <span className="ml-auto font-mono text-xs text-fg-3">{pct}%</span>
          </Metric>
          <Metric label="Elapsed"><span className="font-mono">{fmtDuration(elapsed).replace(/\.\d s$/, ' s')}</span>{active && <span className="text-xs text-fg-3">since {clock(r.startedAt)}</span>}</Metric>
          <Metric label="AI spend">
            <span className="font-mono">{money(r.costActual)}</span>
            {est !== undefined && <span className="text-xs text-fg-3">of ~{money(est)} est.</span>}
            {est !== undefined && est > 0 && <span className="ml-auto h-1 w-14 overflow-hidden rounded-full bg-surface-3"><span className={cx('block h-full rounded-full', r.costActual > est * 1.2 ? 'bg-warn' : 'bg-accent')} style={{ width: `${Math.min(100, (r.costActual / est) * 100)}%` }} /></span>}
          </Metric>
          <Metric label={finished ? 'Outcome' : 'Now'}>
            {current ? (
              <button type="button" onClick={() => pick(current.node)} className="flex min-w-0 items-center gap-2 hover:underline">
                <span className={cx('grid h-5 w-5 shrink-0 place-items-center rounded-[5px]', STEP_ICON_TONE[current.status] ?? 'bg-surface-2 text-fg-2')}><Icon name={NODE_ICON[current.node] ?? 'spark'} className="h-3 w-3" /></span>
                <span className="truncate">{current.label}</span>
                {(() => { const eta = stepEta(current, now); return eta.leftMs !== null && <span className="shrink-0 text-xs text-fg-3" data-testid="step-eta">· {fmtLeft(eta.leftMs)}</span>; })()}
              </button>
            ) : <span className="text-fg-2">{r.status === 'completed' ? 'All steps done' : r.status === 'cancelled' ? 'Stopped' : '—'}</span>}
          </Metric>
        </div>

        {failed && (
          <div className="relative flex flex-wrap items-center gap-3 border-t border-bad/30 bg-bad-soft px-6 py-3">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-bad/15 text-bad"><Icon name="alert" className="h-4 w-4" /></span>
            <p className="min-w-0 flex-1 text-base"><span className="font-medium text-bad">{failed.label} failed</span><span className="text-fg-2"> · {failed.fanOut ? `${failed.tasks.filter((t) => t.status === 'failed').length} scene(s) need attention. Retry them alone or skip the step.` : failed.errorMessage}</span></p>
            <Button onClick={() => stepCmd(failed.node, 'retry')} disabled={busy}><Icon name="retry" className="h-3.5 w-3.5" />{failed.fanOut ? 'Retry failed scenes' : 'Retry'}</Button>
            <Button variant="secondary" onClick={() => stepCmd(failed.node, 'skip')} disabled={busy}>Skip step</Button>
            <AskWhy context={{ kind: 'run', id: r.id, page: `/runs/${r.id}` }} question={`Why did ${failed.label} fail, and how do I fix it?`} />
          </div>
        )}
        {r.status === 'cancelled' && (
          <div data-testid="run-stopped" className="relative flex flex-wrap items-center gap-3 border-t border-line bg-surface-2/60 px-6 py-3">
            <Icon name="stop" className="h-4 w-4 shrink-0 text-fg-3" />
            <p className="min-w-0 flex-1 text-sm text-fg-2"><span className="font-medium text-fg">This run was stopped.</span> It can&apos;t be changed any more. Restart makes a new run that keeps the {done} finished step{done === 1 ? '' : 's'} and finished scenes, and continues from the first unfinished one.</p>
            <Button onClick={() => restart.mutate()} disabled={restart.isPending} data-testid="run-restart"><Icon name="retry" className="h-3.5 w-3.5" />{restart.isPending ? 'Restarting…' : 'Restart'}</Button>
          </div>
        )}
        {r.status === 'paused' && (
          <p className="relative flex items-center gap-2 border-t border-line bg-surface-2/60 px-6 py-2.5 text-sm text-fg-2">
            <Icon name="pause" className="h-3.5 w-3.5" />Paused. Steps already running finish; nothing new starts until you resume.
          </p>
        )}
      </Card>

      <ErrorBanner error={act.error ?? restart.error} />
      {gate && (
        <GateCard
          step={gate}
          run={r}
          isAdmin={atLeast(me?.role, 'admin')}
          busy={busy}
          onDone={(d) => qc.setQueryData(['run', id], d)}
          onSkip={() => stepCmd(gate.node, 'skip')}
          onContinue={() => stepCmd(gate.node, 'retry')}
          onRerender={() => stepCmd('edit', 'regenerate')}
          onRegenerate={() => stepCmd(gate.node, 'regenerate')}
        />
      )}

      <div ref={studioRef} className={cx('grid gap-6', wide ? 'grid-cols-[minmax(0,1fr)_420px]' : 'lg:grid-cols-2')}>
        <Card className={cx('min-w-0 p-5', wide ? 'col-start-1 row-start-1' : 'lg:col-span-2')}>
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold tracking-tight">Pipeline</h2>
              <p className="text-sm text-fg-3">Select a step to inspect it, or a segment in the stage ribbon above.</p>
            </div>
            <button type="button" role="switch" aria-checked={follow} onClick={() => setFollow(!follow)} className="inline-flex items-center gap-2 rounded-full border border-line-2 py-1 pl-1 pr-3 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">
              <span className={cx('flex h-4 w-7 items-center rounded-full p-0.5 transition-colors', follow ? 'bg-accent' : 'bg-surface-3')}><span className={cx('h-3 w-3 rounded-full bg-white shadow transition-transform', follow && 'translate-x-3')} /></span>
              Follow the active step
            </button>
          </div>
          <PipelineCanvas steps={r.steps} selected={selected ?? null} costByStep={costByStep} onSelect={pick}
            finale={<Finale run={r} done={done} total={enabled.length} elapsed={elapsed} estimate={est} onPick={pick} />} />
          <div className="mt-5 border-t border-line pt-4"><CanvasLegend /></div>
        </Card>

        <div className={cx('min-w-0', wide && 'col-start-2 row-span-2 row-start-1')}>
          <div className={wide ? 'sticky top-20' : ''}>
            {sel ? (
              <Inspector
                step={sel}
                index={r.steps.indexOf(sel)}
                steps={r.steps}
                run={r}
                events={ordered.filter((e) => e.stepId === sel.id)}
                cost={costByStep.get(sel.id)}
                busy={busy}
                follow={follow}
                scroll={wide}
                onFollow={() => setFollow(true)}
                onPick={pick}
                onCmd={(c, scene) => stepCmd(sel.node, c, scene)}
              />
            ) : (
              <Card className="flex flex-col items-center px-6 py-14 text-center">
                <span className="grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="flow" className="h-5 w-5" /></span>
                <p className="mt-3 font-medium">Select a step</p>
                <p className="mt-1 text-sm text-fg-2">Its status, cost, output and actions show here.</p>
              </Card>
            )}
          </div>
        </div>

        <div className={cx('min-w-0', wide && 'col-start-1 row-start-2')}>
          <RunLog events={ordered} steps={r.steps} selected={sel} onPick={pick} tall={!wide} />
        </div>
      </div>
    </>
  );
}

function Chip({ icon, children }: { icon: IconName; children: React.ReactNode }) {
  return <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/70 px-2 py-0.5 text-xs text-fg-2"><Icon name={icon} className="h-3 w-3" />{children}</span>;
}

function ProgressRing({ pct, stroke, spinning }: { pct: number; stroke: string; spinning?: boolean }) {
  const R = 30;
  const C = 2 * Math.PI * R;
  return (
    <div className="relative grid h-[76px] w-[76px] shrink-0 place-items-center" role="img" aria-label={`${pct}% of steps done`}>
      <svg viewBox="0 0 76 76" className="absolute inset-0 -rotate-90">
        <circle cx="38" cy="38" r={R} fill="none" strokeWidth="6" style={{ stroke: 'var(--surface-3)' }} />
        <circle cx="38" cy="38" r={R} fill="none" strokeWidth="6" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - pct / 100)}
          style={{ stroke, transition: 'stroke-dashoffset 600ms ease, stroke 400ms' }} />
      </svg>
      {spinning && <span aria-hidden className="absolute inset-[3px] animate-orbit-slow rounded-full border-2 border-transparent border-t-accent/40 motion-reduce:hidden" />}
      <span className="relative font-mono text-[17px] font-semibold tracking-tight">{pct}<span className="text-[11px] text-fg-3">%</span></span>
    </div>
  );
}

function Metric({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 border-line px-6 py-3.5 odd:border-r [&:nth-child(n+3)]:border-t lg:border-r lg:last:border-r-0 lg:[&:nth-child(n+3)]:border-t-0">
      <p className="text-xs text-fg-3">{label}</p>
      <div className="mt-1 flex min-h-[22px] items-center gap-2 text-base">{children}</div>
    </div>
  );
}

/** The empty slots after the last step: what the run delivered, or what is still ahead. */
function Finale({ run, done, total, elapsed, estimate, onPick }: { run: Run; done: number; total: number; elapsed: number; estimate?: number; onPick: (n: string) => void }) {
  const on = (n: string) => run.steps.some((s) => s.node === n && s.status !== 'disabled');
  const next = run.steps.find((s) => ['pending', 'queued', 'running'].includes(s.status));
  const ahead = run.steps.filter((s) => s.status === 'pending' && (s.node === 'niche' || s.node === 'approval'));
  const box = 'flex h-full min-h-[118px] flex-col justify-between gap-3 rounded-[12px] border p-4';

  if (run.status === 'completed') {
    return (
      <div className={cx(box, 'relative overflow-hidden border-ok/40 bg-ok-soft')}>
        <div aria-hidden className="absolute -right-10 -top-10 h-32 w-32 rounded-full bg-ok/20 blur-2xl" />
        <div className="relative flex items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ok text-bg"><Icon name="check" className="h-[18px] w-[18px]" /></span>
          <div className="min-w-0"><p className="font-semibold">Run complete</p><p className="text-sm text-fg-2">All {total} steps finished in {fmtDuration(elapsed)} for {money(run.costActual)}.</p></div>
        </div>
        <div className="relative flex flex-wrap gap-2">
          <Link href={videoRoot(run.projectId, run.videoId)}><Button variant="secondary" className="h-8 text-sm">View content</Button></Link>
          {on('publish') && <Link href={`${videoRoot(run.projectId, run.videoId)}/publish`}><Button variant="secondary" className="h-8 text-sm"><Icon name="share" className="h-3.5 w-3.5" />Posts</Button></Link>}
          {on('analytics') && <Link href="/analytics"><Button variant="ghost" className="h-8 text-sm"><Icon name="chart" className="h-3.5 w-3.5" />Analytics</Button></Link>}
        </div>
      </div>
    );
  }
  if (run.status === 'failed' || run.status === 'cancelled') {
    const at = run.steps.find((s) => s.status === 'failed') ?? run.steps.find((s) => s.status === 'cancelled');
    return (
      <div className={cx(box, run.status === 'failed' ? 'border-bad/40 bg-bad-soft' : 'border-dashed border-line-2')}>
        <div className="flex items-start gap-3">
          <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-full', run.status === 'failed' ? 'bg-bad/15 text-bad' : 'bg-surface-2 text-fg-3')}><Icon name={run.status === 'failed' ? 'alert' : 'stop'} className="h-[18px] w-[18px]" /></span>
          <div className="min-w-0">
            <p className="font-semibold">{run.status === 'failed' ? `Stopped at ${at?.label ?? 'a step'}` : 'Run stopped'}</p>
            <p className="text-sm text-fg-2">{done} of {total} steps done. {run.status === 'failed' ? 'Retry or skip the step to carry on.' : 'Start a new run when you are ready; finished work is kept.'}</p>
          </div>
        </div>
        {at && run.status === 'failed' && <button type="button" onClick={() => onPick(at.node)} className="self-start text-sm text-fg-2 underline-offset-4 hover:text-fg hover:underline">Inspect {at.label} →</button>}
      </div>
    );
  }
  return (
    <div className={cx(box, 'border-dashed border-line-2 bg-[radial-gradient(circle_at_1px_1px,var(--line-2)_1px,transparent_0)] [background-size:14px_14px]')}>
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-line-2 bg-surface text-fg-2"><Icon name="zap" className="h-4 w-4" /></span>
        <div className="min-w-0">
          <p className="font-semibold">Finish line</p>
          <p className="text-sm text-fg-2">{total - done} step{total - done === 1 ? '' : 's'} to go{estimate !== undefined ? ` · ~${money(estimate)} total` : ''}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 text-xs">
        {next && <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-fg-2">Up next: <span className="font-medium text-fg">{next.label}</span></span>}
        {ahead.map((s) => <span key={s.id} className="rounded-full border border-warn/30 bg-surface px-2 py-0.5 text-warn">{s.node === 'niche' ? 'You pick a niche' : 'Client approves'}</span>)}
      </div>
    </div>
  );
}

function Inspector({ step, index, steps, run, events, cost, busy, follow, scroll, onFollow, onPick, onCmd }: {
  step: RunStep; index: number; steps: RunStep[]; run: Run; events: RunEvent[]; cost?: number; busy: boolean; follow: boolean; scroll: boolean;
  onFollow: () => void; onPick: (node: string) => void; onCmd: (c: string, sceneNo?: number) => void;
}) {
  const dur = stepDuration(step);
  const provider = [...events].reverse().find((e) => e.provider)?.provider;
  const latencies = events.map((e) => e.latencyMs).filter((x): x is number => typeof x === 'number');
  const publishOn = run.steps.some((s) => s.node === 'publish' && s.status !== 'disabled');
  const approvalLocked = step.node === 'approval' && publishOn;
  const okScenes = step.tasks.filter((t) => t.status === 'succeeded').length;
  const aiGate = step.status === 'waiting_gate' && (step.gateReason === 'no_provider' || step.gateReason === 'budget_reached');
  const isAdmin = atLeast(useMe().data?.role, 'admin');
  const qcGate = step.status === 'waiting_gate' && step.gateReason === 'qc_review';
  const studio = contentPage(step.node);
  // Image, video, render and QC all open the Video Studio, on the matching tab.
  const studioHash = step.node === 'qc' ? '#qc' : step.node === 'edit' ? '#edit' : step.node === 'image' || step.node === 'video' ? '#scenes' : '';
  const prev = steps[index - 1];
  const next = steps[index + 1];
  // docs/35 G23 (FR-BUD-04): "2 of 10 regenerations used in this run"; the button stops at the limit.
  const usage = regenUsage(run, step.node);
  const regenFull = !!run.regenLimit && (step.regenerations ?? 0) >= run.regenLimit;

  const tone = { failed: 'bad', succeeded: 'ok', waiting_gate: 'warn', running: 'accent', queued: 'accent', failed_retryable: 'warn' } as const;
  const band = { failed: 'from-bad/10', succeeded: 'from-ok/10', waiting_gate: 'from-warn/15', running: 'from-accent/15', queued: 'from-accent/10', failed_retryable: 'from-warn/10' } as Record<string, string>;
  const actions = (run.status === 'running' || run.status === 'waiting' || run.status === 'failed') && (
    <div className="flex flex-wrap gap-2">
      {step.status === 'failed' && !step.fanOut && <Button disabled={busy} onClick={() => onCmd('retry')}><Icon name="retry" className="h-3.5 w-3.5" />Retry</Button>}
      {aiGate && <Button disabled={busy} onClick={() => onCmd('retry')}><Icon name="play" className="h-3.5 w-3.5" />Continue</Button>}
      {qcGate && <Button disabled={busy} onClick={() => onCmd('retry')}><Icon name="retry" className="h-3.5 w-3.5" />Re-run checks</Button>}
      {(step.status === 'succeeded' || (step.status === 'waiting_gate' && !aiGate && !qcGate)) && step.node !== 'approval' && step.node !== 'start' && run.status !== 'failed' && (
        <>
          <Button variant="secondary" disabled={busy || regenFull} title={regenFull ? 'The workspace limit for regenerating this step in this run is reached.' : undefined} onClick={() => onCmd('regenerate')}><Icon name="spark" className="h-3.5 w-3.5" />Regenerate</Button>
          {usage && <span data-testid="step-regen-usage" className={cx('self-center text-xs', regenFull ? 'text-warn' : 'text-fg-3')}>{usage}</span>}
        </>
      )}
      {['pending', 'failed', 'waiting_gate'].includes(step.status) && step.node !== 'start' && (
        <Button variant="ghost" disabled={busy || approvalLocked} title={approvalLocked ? 'Publishing needs approval, so this step cannot be skipped.' : undefined} onClick={() => onCmd('skip')}>
          <Icon name="skip" className="h-3.5 w-3.5" />Skip step
        </Button>
      )}
    </div>
  );

  return (
    <Card className={cx('relative overflow-hidden', scroll && 'flex max-h-[calc(100vh-6rem)] flex-col')} aria-label={`Step inspector: ${step.label}`} role="region">
      <div aria-hidden className={cx('pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b to-transparent', band[step.status] ?? 'from-surface-2')} />
      <div className="relative border-b border-line p-5">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-fg-3">STEP {String(index + 1).padStart(2, '0')} / {steps.length}</span>
          <span className="ml-auto flex items-center gap-1">
            <button type="button" disabled={!prev} onClick={() => prev && onPick(prev.node)} aria-label={prev ? `Previous step: ${prev.label}` : 'No previous step'} title={prev?.label}
              className="grid h-7 w-7 place-items-center rounded-ctl border border-line-2 bg-surface text-fg-2 hover:text-fg disabled:opacity-40"><Icon name="chevron" className="h-3.5 w-3.5 rotate-180" /></button>
            <button type="button" disabled={!next} onClick={() => next && onPick(next.node)} aria-label={next ? `Next step: ${next.label}` : 'No next step'} title={next?.label}
              className="grid h-7 w-7 place-items-center rounded-ctl border border-line-2 bg-surface text-fg-2 hover:text-fg disabled:opacity-40"><Icon name="chevron" className="h-3.5 w-3.5" /></button>
          </span>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-[12px]', STEP_ICON_TONE[step.status] ?? 'bg-surface-2 text-fg-2')}><Icon name={NODE_ICON[step.node] ?? 'spark'} className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-md font-semibold tracking-tight">{step.label}</h2>
            <p className="truncate text-sm text-fg-3">{stepMeta(step)}</p>
          </div>
          <Badge tone={(tone as Record<string, 'bad' | 'ok' | 'warn' | 'accent'>)[step.status] ?? 'neutral'}>{STATUS_LABEL[step.status]}</Badge>
        </div>
        {follow
          ? <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-fg-3"><span className="h-1.5 w-1.5 rounded-full bg-accent" />Following the active step</p>
          : <button type="button" onClick={onFollow} className="mt-3 text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline">Follow the active step</button>}
      </div>

      <div className={cx('relative space-y-5 p-5', scroll && 'min-h-0 flex-1 overflow-y-auto')}>
        {step.errorMessage && step.status !== 'succeeded' && !aiGate && !qcGate && (
          <div className="flex gap-2.5 rounded-ctl border border-bad/30 bg-bad-soft px-3 py-2.5 text-sm">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
            <span><span className="text-fg">{step.errorMessage}</span>{step.errorClass && <span className="ml-1.5 font-mono text-xs text-fg-3">{step.errorClass}</span>}</span>
          </div>
        )}
        {step.status === 'waiting_gate' && (
          <div className="flex gap-2.5 rounded-ctl border border-warn/30 bg-warn-soft px-3 py-2.5 text-sm text-fg-2">
            <Icon name="clock" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
            {aiGate ? (
              <span>
                <span className="font-medium text-fg">{step.gateReason === 'no_provider' ? 'No AI provider available.' : 'Budget reached.'}</span>{' '}
                {step.errorMessage ?? (step.gateReason === 'no_provider' ? 'No allowed provider is healthy with quota left.' : 'A paid call would go over a cap.')}{' '}
                {isAdmin
                  ? <Link href={step.gateReason === 'no_provider' ? '/ai#routing' : '/ai#budget'} className="text-fg underline underline-offset-2">{step.gateReason === 'no_provider' ? 'Open AI models' : 'See budget'}</Link>
                  : <span>{step.gateReason === 'no_provider' ? 'Ask an admin to add a key or a backup provider.' : 'Ask an admin to raise the budget.'}</span>}
              </span>
            ) : qcGate ? (
              <span>
                <span className="font-medium text-fg">Quality control found a problem.</span>{' '}
                {step.errorMessage ?? 'A check failed on the final render.'}{' '}
                <Link href={`${videoRoot(run.projectId, run.videoId)}/video#qc`} className="text-fg underline underline-offset-2">Review in Video Studio</Link>
              </span>
            ) : step.gateReason === 'changes_requested' ? (
              <span>
                <span className="font-medium text-fg">The client asked for changes.</span>{' '}
                Regenerate the affected scenes or re-render; the new version goes back to the client for approval.{' '}
                <Link href={`${videoRoot(run.projectId, run.videoId)}/video#edit`} className="text-fg underline underline-offset-2">Open Video Studio</Link>
              </span>
            ) : step.node === 'niche' ? 'Choose one of the scored niches above. Everything after this runs on its own until client approval.' : (
              <span>
                Nothing is published until the client approves this exact version.{' '}
                <Link href="/approvals" className="text-fg underline underline-offset-2">Open Client Approval</Link>
              </span>
            )}
          </div>
        )}
        {approvalLocked && step.status !== 'waiting_gate' && step.status !== 'succeeded' && (
          <div className="flex gap-2.5 rounded-ctl border border-line px-3 py-2.5 text-sm text-fg-2">
            <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0" />Approval is required while Publish is part of this run.
          </div>
        )}

        {step.fanOut && step.tasks.length > 0 && (
          <section>
            <div className="flex items-center justify-between text-sm">
              <SectionLabel>Scenes</SectionLabel>
              <span className="font-mono text-xs text-fg-3">{okScenes} / {step.tasks.length}</span>
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-ok transition-[width] duration-500" style={{ width: `${(okScenes / step.tasks.length) * 100}%` }} /></div>
            <SceneChips step={step} disabled={busy} onRetryScene={(n) => onCmd('retry', n)} />
            {step.tasks.some((t) => t.status === 'failed') && step.status === 'failed' && <p className="mt-2 text-xs text-fg-3">Click a red scene to retry only that scene. Scenes that succeeded are kept.</p>}
          </section>
        )}

        {actions}

        <section>
          <SectionLabel>Details</SectionLabel>
          <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            <KV icon="retry" k="Attempt" v={step.attempt ? `${step.attempt}` : '—'} />
            <KV icon="clock" k="Started" v={step.startedAt ? clock(step.startedAt) : '—'} />
            <KV icon="history" k="Duration" v={dur !== null ? fmtDuration(dur) : step.status === 'running' ? 'Running…' : '—'} />
            <KV icon="wallet" k="Cost" v={cost ? money(cost) : '—'} />
            <KV icon="cpu" k="Provider" v={provider ?? '—'} />
            <KV icon="layers" k="Versions" v={step.outputVersions ? `${step.outputVersions}` : '—'} />
            {latencies.length > 0 && <KV icon="pulse" k="Avg. latency" v={fmtDuration(Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length))} />}
          </dl>
        </section>

        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <SectionLabel>Output{step.outputVersions > 1 ? ` · version ${step.outputVersions}` : ''}</SectionLabel>
            {step.node === 'publish' && !step.output && (
              <Link href={`${videoRoot(run.projectId, run.videoId)}/publish`} className="inline-flex items-center gap-1 text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline">
                Open the Publish page<Icon name="chevron" className="h-3.5 w-3.5" />
              </Link>
            )}
            {studio && (
              <Link href={`${videoRoot(run.projectId, run.videoId)}/${studio.slug}${studioHash}`} className="inline-flex items-center gap-1 rounded-full border border-line-2 px-2.5 py-0.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">
                {studio.open}<Icon name="chevron" className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
          <div className="rounded-ctl border border-line bg-surface-2/40 p-3">
            {step.node === 'publish' ? <PublishStepOutput output={step.output} projectId={run.projectId} videoId={run.videoId} /> : <OutputPreview step={step} />}
          </div>
        </section>
      </div>
    </Card>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h3 className="text-[11px] font-medium uppercase tracking-[0.07em] text-fg-3">{children}</h3>;
}

function KV({ icon, k, v }: { icon: IconName; k: string; v: string }) {
  return (
    <div className="min-w-0 rounded-ctl border border-line bg-surface-2/50 px-2.5 py-2">
      <dt className="flex items-center gap-1.5 text-xs text-fg-3"><Icon name={icon} className="h-3 w-3" />{k}</dt>
      <dd className="mt-0.5 truncate font-mono text-sm" title={v}>{v}</dd>
    </div>
  );
}

type LogFilter = 'all' | 'problems' | 'step';
function RunLog({ events, steps, selected, onPick, tall }: { events: RunEvent[]; steps: RunStep[]; selected: RunStep | null; onPick: (node: string) => void; tall: boolean }) {
  const [filter, setFilter] = useState<LogFilter>('all');
  const [stick, setStick] = useState(true);
  const box = useRef<HTMLUListElement>(null);
  const byId = useMemo(() => new Map(steps.map((s) => [s.id, s])), [steps]);
  const problems = (e: RunEvent) => /fail|retry|requeue|stop|cancel|timeout/i.test(e.type);
  const shown = filter === 'problems' ? events.filter(problems) : filter === 'step' && selected ? events.filter((e) => e.stepId === selected.id) : events;
  const problemCount = events.filter(problems).length;
  const spend = events.reduce((t, e) => t + (e.costUsd ?? 0), 0);

  // Keep the newest line in view, unless the reader scrolled up to look at something.
  useEffect(() => {
    if (stick && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown.length, stick, filter]);

  const opts: { id: LogFilter; label: string; count?: number }[] = [
    { id: 'all', label: 'All', count: events.length },
    { id: 'problems', label: 'Problems', count: problemCount },
    ...(selected ? [{ id: 'step' as const, label: 'This step' }] : []),
  ];
  return (
    <Card className={cx('flex flex-col overflow-hidden', tall ? 'max-h-[680px]' : 'max-h-[560px]')}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="font-semibold tracking-tight">Run log</h2>
          <p className="text-sm text-fg-3">{events.length} events{spend ? ` · ${money(spend)} logged` : ''} · every step and retry is recorded</p>
        </div>
        <div className="inline-flex items-center gap-0.5 rounded-ctl border border-line bg-surface-2 p-0.5 text-xs" role="radiogroup" aria-label="Filter the run log">
          {opts.map((o) => (
            <button key={o.id} type="button" role="radio" aria-checked={filter === o.id} onClick={() => setFilter(o.id)}
              className={cx('inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1', filter === o.id ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-3 hover:text-fg')}>
              {o.label}{o.count !== undefined && <span className={cx('font-mono text-[10.5px]', o.id === 'problems' && o.count ? 'text-bad' : 'text-fg-3')}>{o.count}</span>}
            </button>
          ))}
        </div>
      </div>
      <ul
        ref={box}
        onScroll={(e) => { const el = e.currentTarget; setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 24); }}
        className="relative min-h-[220px] flex-1 overflow-auto py-2"
        tabIndex={0}
        aria-label="Run log"
        aria-live="polite"
      >
        {shown.map((e, i) => {
          const bad = /failed|stopped|cancel/.test(e.type);
          const warn = /retrying|requeued|timeout/.test(e.type);
          const good = /succeeded|completed|resolved/.test(e.type);
          const st = e.stepId ? byId.get(e.stepId) : undefined;
          return (
            <li key={e.id} className={cx('group relative grid grid-cols-[64px_16px_minmax(0,1fr)] gap-x-2 px-5 py-1.5 text-sm hover:bg-surface-2/60', bad && 'bg-bad-soft/60')}>
              <span className="font-mono text-xs leading-5 text-fg-3">{clock(e.at)}</span>
              <span className="relative flex justify-center">
                {i < shown.length - 1 && <span aria-hidden className="absolute left-1/2 top-[14px] h-[calc(100%+4px)] w-px -translate-x-1/2 bg-line" />}
                <span className={cx('relative mt-[6px] h-2 w-2 rounded-full ring-2 ring-surface', bad ? 'bg-bad' : warn ? 'bg-warn' : good ? 'bg-ok' : 'bg-line-2')} />
              </span>
              <span className="min-w-0">
                <span className={bad ? 'text-bad' : warn ? 'text-warn' : 'text-fg'}>{e.message}</span>
                <span className="ml-2 inline-flex flex-wrap items-center gap-1.5 align-middle text-xs text-fg-3">
                  {st && (
                    <button type="button" onClick={() => onPick(st.node)} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-1.5 leading-[18px] hover:border-line-2 hover:text-fg" title={`Inspect ${st.label}`}>
                      <Icon name={NODE_ICON[st.node] ?? 'spark'} className="h-2.5 w-2.5" />{st.label}
                    </button>
                  )}
                  {e.provider && <span className="font-mono">{e.provider}</span>}
                  {typeof e.latencyMs === 'number' && <span className="font-mono">{fmtDuration(e.latencyMs)}</span>}
                  {e.costUsd ? <span className="font-mono text-fg-2">{money(e.costUsd)}</span> : null}
                </span>
              </span>
            </li>
          );
        })}
        {shown.length === 0 && <li className="px-5 py-6 text-center text-sm text-fg-3">{filter === 'problems' ? 'No failures or retries in this run.' : filter === 'step' ? 'Nothing logged for this step yet.' : 'Nothing yet.'}</li>}
      </ul>
      {!stick && <button type="button" onClick={() => setStick(true)} className="flex items-center justify-center gap-1.5 border-t border-line bg-surface-2/60 px-5 py-2 text-xs font-medium text-fg-2 hover:text-fg"><Icon name="down" className="h-3.5 w-3.5" />Jump to latest</button>}
    </Card>
  );
}

function GateCard({ step, run, isAdmin, busy, onDone, onSkip, onContinue, onRerender, onRegenerate }: {
  step: RunStep; run: Run; isAdmin: boolean; busy: boolean; onDone: (r: Run) => void; onSkip: () => void; onContinue: () => void; onRerender: () => void; onRegenerate: () => void;
}) {
  const runId = run.id;
  const [pick, setPick] = useState<number | null>(null);
  const outputNiches = (step.output?.niches ?? []) as { title: string; score: number; why: string }[];
  const stored = useQuery({
    queryKey: ['content', run.projectId, 'niches', 'latest'],
    enabled: step.node === 'niche' && step.gateReason === 'pick_niche' && outputNiches.length === 0,
    queryFn: () => getOrNull<NichesView>(`/projects/${run.projectId}/niches`),
  });
  const resolve = useMutation({
    mutationFn: async (a: { path: string; body: object }) => (await api<Run>(a.path, { method: 'POST', body: a.body })).data,
    onSuccess: onDone,
  });

  // AI gateway gates (docs/07 §7.2, FR-BUD-02) can hold any AI step, including the niche step, so they are checked first.
  if (step.gateReason === 'no_provider') return <NoProviderGate step={step} isAdmin={isAdmin} busy={busy} onContinue={onContinue} onSkip={onSkip} />;
  if (step.gateReason === 'fact_review') return <FactGate step={step} run={run} busy={busy} onDone={onDone} onRegenerate={onRegenerate} />;
  if (step.gateReason === 'qc_review') return <QcGate step={step} run={run} busy={busy} onDone={onDone} onRerun={onContinue} />;
  if (step.gateReason === 'budget_reached') return <BudgetGate step={step} run={run} isAdmin={isAdmin} busy={busy} onContinue={onContinue} onSkip={onSkip} />;
  if (step.gateReason === 'changes_requested') return <ChangesRequestedGate step={step} run={run} busy={busy} onRerender={onRerender} />;

  if (step.node === 'niche') {
    const niches = outputNiches.length ? outputNiches : stored.data?.items ?? [];
    return (
      <Card className="mb-6 border-warn/50 p-5 shadow-[0_0_0_4px_var(--warn-soft)]">
        <div className="flex items-start gap-3">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-warn-soft text-warn"><Icon name="compass" /></span>
          <div>
            <p className="font-medium">Pick a niche</p>
            <p className="mt-0.5 text-base text-fg-2">The pipeline is waiting for your choice. Everything after this runs on its own until client approval.</p>
          </div>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3" role="group" aria-label="Niche choices">
          {niches.map((n, i) => (
            <button key={i} type="button" onClick={() => setPick(i)} aria-pressed={pick === i}
              className={cx('rounded-ctl border px-3 py-2.5 text-left transition-colors', pick === i ? 'border-accent bg-accent-soft' : 'border-line-2 hover:bg-surface-2')}>
              <span className="flex items-center justify-between gap-2">
                <span className="font-medium">{n.title}</span>
                <span className="flex items-center gap-1.5">
                  <span className="h-1 w-10 overflow-hidden rounded-full bg-surface-3"><span className="block h-full bg-accent" style={{ width: `${n.score}%` }} /></span>
                  <span className="font-mono text-sm text-fg-2">{n.score}</span>
                </span>
              </span>
              <span className="mt-0.5 block text-sm text-fg-2">{n.why}</span>
            </button>
          ))}
        </div>
        <ErrorBanner error={resolve.error} />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={pick === null || resolve.isPending} onClick={() => resolve.mutate({ path: `/runs/${runId}/gates/niche`, body: { nicheIndex: pick } })}>Use this niche</Button>
          <Button variant="ghost" onClick={onSkip}>Skip niche step</Button>
          <Link href={`/projects/${run.projectId}/niche`} className="ml-auto self-center text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline">Compare niches in detail</Link>
        </div>
      </Card>
    );
  }
  return (
    <ClientApprovalGate
      step={step}
      run={run}
      isAdmin={isAdmin}
      busy={resolve.isPending}
      approveError={resolve.error}
      onInternalApprove={() => resolve.mutate({ path: `/runs/${runId}/gates/approval`, body: { decision: 'approved' } })}
    />
  );
}

/** The router found no allowed, healthy provider with quota for this step (FR-AI-03/04). */
function NoProviderGate({ step, isAdmin, busy, onContinue, onSkip }: { step: RunStep; isAdmin: boolean; busy: boolean; onContinue: () => void; onSkip: () => void }) {
  const cap = NODE_CAPABILITY[step.node as NodeId];
  return (
    <Card className="mb-6 border-warn/50 p-5 shadow-[0_0_0_4px_var(--warn-soft)]" role="region" aria-label="No AI provider available">
      <div className="flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-warn-soft text-warn"><Icon name="alert" /></span>
        <div className="min-w-0">
          <p className="font-medium">No AI provider available</p>
          <p className="mt-0.5 text-base text-fg-2">
            {step.label} needs {cap ? CAP_SHORT[cap].toLowerCase() : 'an AI provider'}, and every provider in its list is down, out of quota, missing a key or not allowed by the mode.
            The run is held here; nothing done so far is lost.
          </p>
        </div>
      </div>
      {step.errorMessage && <p className="mt-3 rounded-ctl border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-fg">{step.errorMessage}</p>}
      {/* docs/35 G41: only admins can change AI models, so editors are told who can. */}
      <p className="mt-3 text-sm text-fg-2" data-testid="no-provider-advice">
        {isAdmin
          ? 'Fix it in AI models (add a key, add a backup provider, or allow a wider mode), then continue. If nothing can take the job yet, the step waits here again.'
          : 'Ask an admin to add a key or a backup provider in AI models. Once they have, press Continue; if nothing can take the job yet, the step waits here again.'}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={onContinue}><Icon name="play" className="h-3.5 w-3.5" />Continue</Button>
        {isAdmin && <Link href="/ai#routing"><Button variant="secondary">Open AI models</Button></Link>}
        <Button variant="ghost" disabled={busy} onClick={onSkip}><Icon name="skip" className="h-3.5 w-3.5" />Skip step</Button>
      </div>
    </Card>
  );
}

/** A paid call would cross a hard cap, so it never started (FR-BUD-02). */
function BudgetGate({ step, run, isAdmin, busy, onContinue, onSkip }: { step: RunStep; run: Run; isAdmin: boolean; busy: boolean; onContinue: () => void; onSkip: () => void }) {
  const budgets = useQuery({ queryKey: ['budgets'], enabled: isAdmin, queryFn: async () => (await api<BudgetsView>('/budgets')).data, refetchOnWindowFocus: true });
  const b = budgets.data;
  return (
    <Card className="mb-6 border-bad/40 p-5 shadow-[0_0_0_4px_var(--bad-soft)]" role="region" aria-label="Budget reached">
      <div className="flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-bad-soft text-bad"><Icon name="wallet" /></span>
        <div className="min-w-0">
          <p className="font-medium">Budget reached</p>
          <p className="mt-0.5 text-base text-fg-2">{step.label} would go over a spending cap, so its paid call did not start. The run is held here; nothing done so far is lost.</p>
        </div>
      </div>
      {step.errorMessage && <p className="mt-3 rounded-ctl border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-fg">{step.errorMessage}</p>}
      {isAdmin && b && (
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="flex justify-between text-sm"><span className="text-fg-2">Workspace this month</span><span className="font-mono">{money(b.workspace.spent + b.workspace.held)} / {money(b.workspace.cap)}</span></dt>
            <dd className="mt-1.5"><SpendBar spent={b.workspace.spent} held={b.workspace.held} cap={b.workspace.cap} label="Workspace spend this month" /></dd>
          </div>
          <div>
            <dt className="flex justify-between text-sm"><span className="text-fg-2">This run</span><span className="font-mono">{money(run.costActual)} / {money(b.runCap)}</span></dt>
            <dd className="mt-1.5"><SpendBar spent={run.costActual} held={0} cap={b.runCap} label="This run's spend" /></dd>
          </div>
        </dl>
      )}
      {isAdmin && budgets.isLoading && <p className="mt-3 text-sm text-fg-3">Loading budget…</p>}
      <p className="mt-3 text-sm text-fg-2">
        {isAdmin ? 'Raise the cap that was hit (workspace, per-run or this client’s), then continue. If the cap is still too low, the step waits here again.' : 'Ask an admin to raise the budget, then continue.'}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={onContinue}><Icon name="play" className="h-3.5 w-3.5" />Continue</Button>
        {isAdmin && <Link href="/ai#budget"><Button variant="secondary">Raise the budget</Button></Link>}
        <Button variant="ghost" disabled={busy} onClick={onSkip}><Icon name="skip" className="h-3.5 w-3.5" />Skip step</Button>
      </div>
    </Card>
  );
}

/**
 * Quality control failed on the final render (FR-QC-02): the run waits here. Shows the failing checks, and lets an
 * editor or admin override with an audited reason (the run continues to approval) or re-run the checks.
 */
function QcGate({ step, run, busy, onDone, onRerun }: { step: RunStep; run: Run; busy: boolean; onDone: (r: Run) => void; onRerun: () => void }) {
  const video = useRunVideo(run);
  const v = video.data;
  const report = v?.qc ?? null;
  const final = v?.final ?? null;
  const problems = report?.checks.filter((c) => c.result !== 'pass') ?? [];
  return (
    <Card className="mb-6 border-bad/40 p-5 shadow-[0_0_0_4px_var(--bad-soft)]" role="region" aria-label="Quality control needs review">
      <div className="flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-bad-soft text-bad"><Icon name="shield" /></span>
        <div className="min-w-0">
          <p className="font-medium">Quality control found a problem</p>
          <p className="mt-0.5 text-base text-fg-2">
            The final video{final ? ` (v${final.version})` : ''} failed an automatic check, so it is not sent for client approval. Fix the cause and re-render,
            re-run the checks, or override with a reason.
          </p>
        </div>
      </div>
      {video.isLoading ? (
        <p className="mt-3 text-sm text-fg-3">Loading the QC report…</p>
      ) : problems.length ? (
        <div className="mt-3 rounded-ctl border border-line px-3"><QcChecks checks={problems} label="Failing checks" /></div>
      ) : step.errorMessage ? (
        <p className="mt-3 rounded-ctl border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-fg">{step.errorMessage}</p>
      ) : null}
      {report?.override && <div className="mt-3"><OverrideNote report={report} /></div>}
      {final && report?.overall === 'fail' && !report.override && (
        <div className="mt-4 max-w-xl">
          <QcOverrideForm projectId={run.projectId} versionId={final.id} version={final.version} onDone={(r) => r && onDone(r)} />
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={onRerun}><Icon name="retry" className="h-3.5 w-3.5" />Re-run checks</Button>
        <Link href={`${videoRoot(run.projectId, run.videoId)}/video#qc`}><Button variant="ghost">Open in Video Studio<Icon name="chevron" className="h-3.5 w-3.5" /></Button></Link>
      </div>
    </Card>
  );
}

