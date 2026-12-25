'use client';
// Automation Studio list: what is running now, what needs a person, how runs went lately, and the full history.
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useDeferredValue, useMemo, useState } from 'react';
import { Icon } from '../../../components/icons';
import { Avatar, EmptyHero, fmtAgo, NoMatches, SearchBox, SearchPicker, Segmented, StatTile } from '../../../components/list-kit';
import { RunStatusBadge } from '../../../components/run';
import { fmtElapsed, isLive, LiveRunRow, RunActivityChart, runDuration, runNeed, StepSegments, TEMPLATE_NAME, useTick } from '../../../components/run-kit';
import { NODE_LABEL } from '../../../components/runs-list';
import { openNewAutomation } from '../../../components/shell';
import { Button, Card, ErrorBanner, Skeleton } from '../../../components/ui';
import { api, type Client, type Page, type Project, type RunStats, type RunSummary } from '../../../lib/api';
import { fmtUsd } from '../../../lib/content';
import { useLive } from '../../../lib/live';

type StatusFilter = 'all' | 'completed' | 'failed' | 'cancelled';

export default function RunsPage() {
  const runs = useQuery({ queryKey: ['runs', 'all'], queryFn: async () => (await api<{ items: RunSummary[] }>('/runs')).data.items });
  const projects = useQuery({ queryKey: ['projects'], queryFn: async () => (await api<Page<Project>>('/projects?limit=100')).data });
  useLive('workspace', [['runs', 'all'], ['runs', 'active'], ['runs', 'history'], ['runs', 'stats']]); // run.status events for the whole workspace

  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [clientId, setClientId] = useState('');
  // docs/35 G24: totals over every run, and the history filtered and paged on the server (no 50-run cap).
  const stats = useQuery({ queryKey: ['runs', 'stats', 'all'], queryFn: async () => (await api<RunStats>('/runs/stats')).data });
  const scoped = useQuery({ queryKey: ['runs', 'stats', clientId], enabled: !!clientId, queryFn: async () => (await api<RunStats>(`/runs/stats?clientId=${clientId}`)).data });
  const clientList = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const term = useDeferredValue(q.trim());
  const hist = useInfiniteQuery({
    queryKey: ['runs', 'history', status, clientId, term],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams({ status: status === 'all' ? 'finished' : status, limit: '50' });
      if (clientId) qs.set('clientId', clientId);
      if (term) qs.set('q', term);
      if (pageParam) qs.set('cursor', pageParam);
      return (await api<{ items: RunSummary[]; nextCursor: string | null }>(`/runs?${qs}`)).data;
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: (prev) => prev,
  });

  const all = runs.data ?? [];
  const live = all.filter(isLive);
  const now = useTick(live.length > 0, 1000);
  const byProject = useMemo(() => new Map((projects.data?.items ?? []).map((p) => [p.id, p])), [projects.data]);
  const clients = useMemo(() => (clientList.data?.items ?? []).map((c) => [c.id, c.name] as [string, string]).sort((a, b) => a[1].localeCompare(b[1])), [clientList.data]);
  const clientName = useMemo(() => new Map(clients), [clients]);
  const clientOf = (r: RunSummary) => byProject.get(r.projectId)?.client?.name ?? (clientId ? clientName.get(clientId) : undefined);

  const past = all.filter((r) => !isLive(r));
  const needYou = all.filter((r) => runNeed(r)?.yours && (isLive(r) || Date.now() - new Date(r.startedAt).getTime() < 7 * 86_400_000));
  const completed = stats.data?.completed ?? all.filter((r) => r.status === 'completed').length;
  const finished = stats.data ? stats.data.completed + stats.data.failed : all.filter((r) => ['completed', 'failed'].includes(r.status)).length;
  const spend = stats.data?.spendUsd ?? all.reduce((t, r) => t + r.costActual, 0);
  const done = all.filter((r) => r.status === 'completed');
  const avgDur = done.length ? done.reduce((t, r) => t + runDuration(r), 0) / done.length : null;
  const templates = Object.entries(all.reduce<Record<string, number>>((m, r) => ({ ...m, [r.templateKey]: (m[r.templateKey] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);

  const history = hist.data?.pages.flatMap((p) => p.items) ?? [];
  const st = clientId ? scoped.data : stats.data;
  const count = (s: StatusFilter) => {
    if (!st) return s === 'all' ? past.length : past.filter((r) => r.status === s).length;
    const ended = st.runs - st.live;
    return s === 'all' ? ended : s === 'completed' ? st.completed : s === 'failed' ? st.failed : ended - st.completed - st.failed;
  };

  return (
    <>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-1 text-xs text-fg-3">Workspace</p>
          <h1 className="text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">Automation Studio</h1>
          <p className="mt-1 text-base text-fg-2">Every pipeline run in this workspace: follow live runs, unblock the ones waiting on you, and look back at the rest.</p>
        </div>
        <Button onClick={() => openNewAutomation('project')}><Icon name="plus" className="h-4 w-4" />New automation</Button>
      </div>

      {runs.isLoading ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[76px] rounded-card" />)}</div>
          <Skeleton className="h-[220px] rounded-card" /><Skeleton className="h-[320px] rounded-card" />
        </div>
      ) : runs.error ? <ErrorBanner error={runs.error} /> : all.length === 0 ? (
        <EmptyHero icon="flow" title="No runs yet" body="Pick a project (or create one), choose a template and watch the pipeline build the video step by step."
          action={<Button onClick={() => openNewAutomation('project')}><Icon name="play" className="h-3.5 w-3.5" />Start an automation</Button>} />
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile icon="flow" label="Running now" value={live.length} hint={live.length ? `${live.filter((r) => r.status === 'running').length} working · ${live.filter((r) => r.status !== 'running').length} on hold` : 'Nothing in progress'} />
            <StatTile icon="alert" tone={needYou.length ? 'warn' : 'ok'} label="Needs you" value={needYou.length} hint={needYou.length ? 'Gates and failures to resolve' : 'All clear'} />
            <StatTile icon="check" tone="ok" label="Completed" value={completed} hint={finished ? `${Math.round((completed / finished) * 100)}% success${avgDur ? ` · avg ${fmtElapsed(avgDur)}` : ''}` : '—'} />
            <StatTile icon="wallet" label="AI spend" value={fmtUsd(spend)} hint={stats.data ? `across all ${stats.data.runs} runs` : `across the last ${all.length} runs`} />
          </div>

          {/* Live + needs you */}
          {(live.length > 0 || needYou.length > 0) && (
            <section aria-labelledby="live-h">
              <div className="mb-3 flex items-end justify-between gap-3">
                <div>
                  <h2 id="live-h" className="flex items-center gap-2 font-semibold tracking-tight">
                    {live.length > 0 && <span className="relative flex h-2 w-2"><span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-60" /><span className="relative h-2 w-2 rounded-full bg-accent" /></span>}
                    In progress{needYou.some((r) => !isLive(r)) ? ' and needing attention' : ''}
                  </h2>
                  <p className="text-sm text-fg-3">Runs that need a person come first. Updates arrive live.</p>
                </div>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2 min-[1700px]:grid-cols-3">
                {[...new Set([...needYou, ...live])].map((r) => <LiveRunRow key={r.id} r={r} client={clientOf(r)} now={now} />)}
              </div>
            </section>
          )}

          {/* Activity */}
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
            <Card className="p-5">
              <div className="mb-4">
                <h2 className="font-semibold tracking-tight">Run activity</h2>
                <p className="text-sm text-fg-3">Runs started per day over the last 14 days, by outcome.</p>
              </div>
              <RunActivityChart runs={all} />
            </Card>
            <Card className="p-5">
              <h2 className="font-semibold tracking-tight">Templates used</h2>
              <p className="text-sm text-fg-3">Share of the last {all.length} runs.</p>
              <ul className="mt-4 space-y-3">
                {templates.map(([k, n]) => (
                  <li key={k}>
                    <div className="flex items-baseline justify-between gap-2 text-sm"><span>{TEMPLATE_NAME[k] ?? k}</span><span className="font-mono text-fg-2">{n}<span className="text-fg-3"> · {Math.round((n / all.length) * 100)}%</span></span></div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-accent" style={{ width: `${(n / all.length) * 100}%` }} /></div>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          {/* History */}
          <section aria-labelledby="hist-h">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h2 id="hist-h" className="mr-auto font-semibold tracking-tight">History</h2>
              <SearchBox value={q} onChange={setQ} placeholder="Search project, client or template" label="Search runs" />
              {clients.length > 1 && <SearchPicker label="Filter by client" placeholder="All clients" value={clientId} onChange={setClientId} options={clients} />}
              <Segmented label="Show runs" value={status} onChange={setStatus} options={[
                { id: 'all', label: 'All', count: count('all') }, { id: 'completed', label: 'Completed', count: count('completed') },
                { id: 'failed', label: 'Failed', count: count('failed') }, { id: 'cancelled', label: 'Stopped', count: count('cancelled') },
              ]} />
            </div>
            {hist.error && <ErrorBanner error={hist.error} />}
            {past.length === 0 && !history.length && !term && !clientId && status === 'all' ? (
              <Card className="px-6 py-10 text-center text-sm text-fg-3">No finished runs yet. They show here with their outcome, duration and cost.</Card>
            ) : history.length === 0 ? (hist.isLoading ? <Skeleton className="h-[200px] rounded-card" /> : <NoMatches query={q} onClear={() => { setQ(''); setStatus('all'); setClientId(''); }} />) : (
              <Card className="overflow-hidden">
                <div className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)_140px_minmax(0,1.3fr)_110px_90px_80px] gap-4 border-b border-line bg-surface-2/50 px-5 py-2.5 text-xs font-medium text-fg-3 lg:grid">
                  <span>Project</span><span>Template</span><span>Status</span><span>Progress</span><span>Started</span><span className="text-right">Duration</span><span className="text-right">Cost</span>
                </div>
                <ul className="divide-y divide-line">
                  {history.map((r) => {
                    const client = clientOf(r);
                    return (
                      <li key={r.id}>
                        <Link href={`/runs/${r.id}`} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-5 py-3 hover:bg-surface-2/60 lg:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)_140px_minmax(0,1.3fr)_110px_90px_80px]">
                          <span className="flex min-w-0 items-center gap-3">
                            <Avatar name={client ?? r.projectTitle ?? '?'} size="sm" />
                            <span className="min-w-0">
                              <span className="block truncate font-medium group-hover:underline">{r.projectTitle ?? 'Project'}</span>
                              <span className="block truncate text-xs text-fg-3">{client ?? '—'}{r.status === 'failed' && r.currentNode ? ` · stopped at ${NODE_LABEL[r.currentNode] ?? r.currentNode}` : ''}</span>
                            </span>
                          </span>
                          <span className="hidden min-w-0 items-center gap-1.5 truncate text-sm text-fg-2 lg:flex"><Icon name={r.templateKey === 'scriptvoice' ? 'mic' : r.templateKey === 'topic' ? 'pen' : r.templateKey === 'custom' ? 'sliders' : 'flow'} className="h-3.5 w-3.5 shrink-0 text-fg-3" />{TEMPLATE_NAME[r.templateKey] ?? r.templateKey}</span>
                          <span className="justify-self-end lg:justify-self-start"><RunStatusBadge status={r.status} gateReason={r.gateReason} /></span>
                          <span className="col-span-2 flex items-center gap-2 lg:col-span-1">
                            <StepSegments r={r} className="flex-1" />
                            <span className="w-10 shrink-0 text-right font-mono text-xs text-fg-3">{r.progress.done}/{r.progress.total}</span>
                          </span>
                          <span className="hidden text-sm text-fg-2 lg:block" title={new Date(r.startedAt).toLocaleString()}>{fmtAgo(r.startedAt)}</span>
                          <span className="hidden text-right font-mono text-sm text-fg-2 lg:block">{fmtElapsed(runDuration(r))}</span>
                          <span className="hidden text-right font-mono text-sm lg:block">${r.costActual.toFixed(2)}</span>
                          <span className="col-span-2 flex justify-between text-xs text-fg-3 lg:hidden">
                            <span>{TEMPLATE_NAME[r.templateKey] ?? r.templateKey} · {fmtAgo(r.startedAt)} · {fmtElapsed(runDuration(r))}</span><span className="font-mono">${r.costActual.toFixed(2)}</span>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
            {hist.hasNextPage && (
              <div className="mt-3 flex justify-center">
                <Button variant="secondary" onClick={() => hist.fetchNextPage()} disabled={hist.isFetchingNextPage} data-testid="runs-more">{hist.isFetchingNextPage ? 'Loading…' : 'Load more runs'}</Button>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}

