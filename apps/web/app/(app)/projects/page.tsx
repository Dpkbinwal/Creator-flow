'use client';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import { KindMark, MODE, TONE, useHomeMode } from '../../../components/home-mode';
import { Avatar, cx, EmptyHero, fmtAgo, NoMatches, SearchBox, SearchPicker, Segmented, StatTile, useView, ViewToggle } from '../../../components/list-kit';
import { PlatformMark } from '../../../components/publishing';
import { RunStatusBadge } from '../../../components/run';
import { TEMPLATE_NAME } from '../../../components/run-kit';
import { Badge, Button, Card, ErrorBanner, Field, Input, MODE_LABEL, PageHeader, PLATFORM_LABEL, Select, Skeleton, Spinner } from '../../../components/ui';
import { api, ApiError, type Client, type Page, type Project, type RunStats, type RunSummary } from '../../../lib/api';
import { fmtUsd } from '../../../lib/content';
import { useLive } from '../../../lib/live';

type StatusFilter = 'all' | 'active' | 'draft' | 'archived';
const STATUS_TONE = { active: 'ok', draft: 'neutral', archived: 'warn' } as const;
const MODE_ICON = { cheap: 'image', motion: 'code', premium: 'video' } as const;
const LIVE = ['running', 'paused', 'waiting'];

function ProjectsInner() {
  const qc = useQueryClient();
  const router = useRouter();
  const clientFilter = useSearchParams().get('clientId') ?? '';
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [view, setView] = useView('projects');
  const [form, setForm] = useState({ clientId: clientFilter, title: '', videoMode: '' });
  // The home mode (All · Shorts · Story · Audio) narrows the list on the server (GET /projects?kind=).
  const [mode, setMode] = useHomeMode();
  const spec = MODE[mode];

  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  // docs/35 G24: every project page by page (Load more), not just the first 100; AI spend summed on the server.
  const list = useInfiniteQuery({
    queryKey: ['projects', clientFilter, 'pages', mode],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => (await api<Page<Project>>(`/projects?limit=100${clientFilter ? `&clientId=${clientFilter}` : ''}${mode !== 'all' ? `&kind=${mode}` : ''}${pageParam ? `&cursor=${pageParam}` : ''}`)).data,
    getNextPageParam: (last) => last.nextCursor,
  });
  const runs = useQuery({ queryKey: ['runs', 'all'], queryFn: async () => (await api<{ items: RunSummary[] }>(`/runs?limit=200${clientFilter ? `&clientId=${clientFilter}` : ''}`)).data.items });
  const stats = useQuery({ queryKey: ['runs', 'stats', clientFilter || 'all'], queryFn: async () => (await api<RunStats>(`/runs/stats${clientFilter ? `?clientId=${clientFilter}` : ''}`)).data });
  const spendOf = useMemo(() => new Map((stats.data?.byProject ?? []).map((x) => [x.projectId, x.spendUsd])), [stats.data]);
  useLive('workspace', [['runs', 'all'], ['runs', 'stats']]);
  // Multi-select (table view): archive or restore several projects at once.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const bulk = useMutation({
    mutationFn: async (to: 'archived' | 'active') => {
      const items = (list.data?.pages.flatMap((p) => p.items) ?? []).filter((p) => picked.has(p.id) && p.status !== to);
      const out = await Promise.allSettled(items.map((p) => api<Project>(`/projects/${p.id}`, { method: 'PATCH', body: { status: to }, ifMatch: `"v${p.version}"` })));
      const failed = out.filter((r) => r.status === 'rejected').length;
      if (failed) throw new Error(`${failed} of ${items.length} project${items.length === 1 ? '' : 's'} could not be changed (someone may have edited them). Reload and try again.`);
      return items.length;
    },
    onSettled: () => { qc.invalidateQueries({ queryKey: ['projects'] }); setPicked(new Set()); },
  });

  const create = useMutation({
    mutationFn: () => api<Project>('/projects', { method: 'POST', body: { clientId: form.clientId, title: form.title.trim(), ...(form.videoMode ? { videoMode: form.videoMode } : {}) } }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['projects'] }); router.push(`/projects/${r.data.id}`); },
  });
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const activeClients = clients.data?.items.filter((c) => !c.archivedAt) ?? [];
  const filterName = clients.data?.items.find((c) => c.id === clientFilter)?.name;

  // Latest run per project (runs arrive newest first).
  const latest = useMemo(() => {
    const m = new Map<string, RunSummary>();
    for (const r of runs.data ?? []) if (!m.has(r.projectId) || +new Date(r.startedAt) > +new Date(m.get(r.projectId)!.startedAt)) m.set(r.projectId, r);
    return m;
  }, [runs.data]);

  const all = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const count = (s: StatusFilter) => (s === 'all' ? all.length : all.filter((p) => p.status === s).length);
  const live = all.filter((p) => { const r = latest.get(p.id); return r && LIVE.includes(r.status); }).length;
  const waiting = all.filter((p) => latest.get(p.id)?.status === 'waiting').length;
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return all
      .filter((p) => status === 'all' || p.status === status)
      .filter((p) => !t || p.title.toLowerCase().includes(t) || p.client?.name.toLowerCase().includes(t))
      .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  }, [all, q, status]);

  const openCreate = () => { setForm({ clientId: clientFilter || (activeClients.length === 1 ? activeClients[0]!.id : ''), title: '', videoMode: '' }); setOpen(true); };
  const closeDialog = () => { setOpen(false); create.reset(); };

  return (
    <>
      <PageHeader
        crumbs={clientFilter ? [{ label: 'Clients', href: '/clients' }, { label: filterName ?? 'Client', href: `/clients/${clientFilter}` }, { label: 'Projects' }] : undefined}
        title={filterName ? `${filterName} projects` : 'Projects'}
        subtitle={filterName ? 'Every video for this client.' : 'Every video starts as a project. Open one to edit its content, or start a run to automate it.'}
        actions={<>
          {clientFilter && <Link href="/projects"><Button variant="secondary">Show all clients</Button></Link>}
          {mode === 'story' ? <Link href="/stories/new"><Button><Icon name="plus" className="h-4 w-4" />New story</Button></Link>
            : mode === 'audio' ? <Link href="/episodes/new"><Button><Icon name="plus" className="h-4 w-4" />New episode</Button></Link>
            : <Button onClick={openCreate} disabled={!activeClients.length || spec.soon} title={spec.soon ? 'Audio projects arrive with Audio mode' : undefined}><Icon name="plus" className="h-4 w-4" />New project</Button>}
        </>}
      />

      {mode !== 'all' && (
        <div role="status" data-testid="projects-mode" className={cx('mb-4 flex flex-wrap items-center gap-2 rounded-card border border-line px-4 py-2.5 text-sm', TONE[spec.tone].soft)}>
          <KindMark kind={mode} title={false} />
          <span className="mr-auto">Showing <b className="font-medium">{spec.label}</b> projects only{spec.soon ? '. Audio mode is coming soon, so there are none yet.' : ', as chosen on the dashboard.'}</span>
          <button type="button" onClick={() => setMode('all')} className="rounded-full border border-line-2 bg-surface px-3 py-0.5 text-xs font-medium text-fg-2 hover:text-fg">Show all</button>
        </div>
      )}

      {list.isLoading ? (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[76px] rounded-card" />)}</div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[200px] rounded-card" />)}</div>
        </>
      ) : <ErrorBanner error={list.error} />}

      {!clients.isLoading && !activeClients.length ? (
        <EmptyHero icon="building" title="Add a client first" body="Projects belong to a client: the brand the video is for." action={<Link href="/clients"><Button>Go to clients</Button></Link>} />
      ) : list.data && (all.length === 0 ? (
        mode !== 'all' ? (
          <EmptyHero icon={mode === 'story' ? 'film' : mode === 'audio' ? 'wave' : 'video'} title={`No ${spec.label.toLowerCase()} projects${filterName ? ` for ${filterName}` : ''} yet`}
            body={mode === 'story' ? 'A story becomes one project with a video per chapter. Write one from an idea.' : mode === 'audio' ? 'An episode is one project: hosts, segments, one run that speaks, mixes and masters it.' : spec.soon ? 'Audio mode is planned: episodes made from a script, voices and music.' : 'Shorts projects make vertical videos for Reels, Shorts and TikTok.'}
            action={mode === 'story' ? <Link href="/stories/new"><Button><Icon name="plus" className="h-4 w-4" />New story</Button></Link>
              : mode === 'audio' ? <Link href="/episodes/new"><Button><Icon name="plus" className="h-4 w-4" />New episode</Button></Link>
              : spec.soon ? <Button variant="secondary" onClick={() => setMode('all')}>Show all projects</Button>
                : <Button onClick={openCreate}><Icon name="plus" className="h-4 w-4" />New project</Button>} />
        ) : (
        <EmptyHero icon="folder" title={filterName ? `No projects for ${filterName} yet` : 'Create your first project'} body="A project is one video: its script, voice, scenes and publishing. Create one, then start an automation to build it."
          action={<Button onClick={openCreate}><Icon name="plus" className="h-4 w-4" />New project</Button>} />
        )
      ) : (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile icon="folder" label="Projects" value={all.length} hint={`${count('active')} active · ${count('draft')} draft`} />
            <StatTile icon="flow" label="Runs in progress" value={live} hint="Running, paused or waiting" tone="accent" />
            <StatTile icon="check" label="Waiting on you or a client" value={waiting} hint="Gates such as approval" tone="warn" />
            <StatTile icon="building" label="Clients" value={new Set(all.map((p) => p.clientId)).size} hint={filterName ?? 'With at least one project'} tone="ok" />
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <SearchBox value={q} onChange={setQ} placeholder="Search projects or clients" label="Search projects" />
            {!clientFilter && activeClients.length > 1 && (
              <SearchPicker label="Filter by client" placeholder="All clients" value="" options={activeClients.map((c) => [c.id, c.name] as [string, string])} onChange={(cid) => cid && router.push(`/projects?clientId=${cid}`)} />
            )}
            <Segmented label="Status" value={status} onChange={setStatus} options={(['all', 'active', 'draft', 'archived'] as const).map((s) => ({ id: s, label: s[0]!.toUpperCase() + s.slice(1), count: count(s) }))} />
            <div className="ml-auto"><ViewToggle view={view} onChange={setView} /></div>
          </div>

          {view === 'list' && picked.size > 0 && (
            <div role="region" aria-label="Selected projects" data-testid="projects-bulk" className="mb-3 flex flex-wrap items-center gap-2 rounded-card border border-accent/40 bg-accent-soft px-4 py-2.5 text-sm">
              <b className="mr-auto font-medium">{picked.size} selected</b>
              <Button variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate('active')}>Set active</Button>
              <Button variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate('archived')}><Icon name="folder" className="h-3.5 w-3.5" />Archive</Button>
              <Button variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
            </div>
          )}
          {bulk.error && <ErrorBanner error={bulk.error} />}
          {shown.length === 0 ? <NoMatches query={q.trim()} onClear={() => { setQ(''); setStatus('all'); }} /> : view === 'grid' ? (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((p) => <li key={p.id}><ProjectCard p={p} run={latest.get(p.id)} /></li>)}
            </ul>
          ) : (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-base">
                <thead className="border-b border-line text-xs uppercase tracking-[0.04em] text-fg-3">
                  <tr>
                    <th className="w-10 py-2.5 pl-5"><input type="checkbox" aria-label="Select all shown projects" className="h-4 w-4 accent-[var(--accent)]" checked={shown.length > 0 && shown.every((p) => picked.has(p.id))} onChange={(e) => setPicked(e.target.checked ? new Set(shown.map((p) => p.id)) : new Set())} /></th>
                    <th className="px-3 py-2.5 font-medium">Project</th><th className="px-3 py-2.5 font-medium">Latest run</th><th className="px-3 py-2.5 font-medium">Mode</th><th className="px-3 py-2.5 font-medium">Platforms</th><th className="px-3 py-2.5 text-right font-medium">AI spend</th><th className="px-3 py-2.5 font-medium">Updated</th><th className="px-5 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shown.map((p) => {
                    const r = latest.get(p.id);
                    return (
                      <tr key={p.id} className={cx('cursor-pointer hover:bg-surface-2', picked.has(p.id) && 'bg-accent-soft/40')} onClick={() => router.push(projectHref(p))}>
                        <td className="py-3 pl-5" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" aria-label={`Select ${p.title}`} className="h-4 w-4 accent-[var(--accent)]" checked={picked.has(p.id)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(p.id); else n.delete(p.id); setPicked(n); }} />
                        </td>
                        <td className="px-3 py-3">
                          <Link href={projectHref(p)} onClick={(e) => e.stopPropagation()} className="flex items-center gap-3">
                            <Avatar name={p.client?.name ?? p.title} size="sm" />
                            <span className="min-w-0"><span className="flex max-w-[320px] items-center gap-1.5"><KindMark kind={p.kind ?? 'shorts'} /><span className="truncate font-medium">{p.title}</span></span><span className="block truncate text-xs text-fg-3">{p.client?.name}</span></span>
                          </Link>
                        </td>
                        <td className="px-3 py-3">{r ? <RunStatusBadge status={r.status} gateReason={r.gateReason} /> : <span className="text-sm text-fg-3">No runs</span>}</td>
                        <td className="px-3 py-3 text-sm">{MODE_LABEL[p.videoMode]}</td>
                        <td className="px-3 py-3"><span className="flex gap-1">{p.platforms.map((x) => <PlatformMark key={x} platform={x as never} size="xs" />)}{!p.platforms.length && <span className="text-sm text-fg-3">None</span>}</span></td>
                        <td className="px-3 py-3 text-right font-mono text-sm" data-testid="project-spend">{spendOf.has(p.id) ? fmtUsd(spendOf.get(p.id)!) : <span className="text-fg-3">—</span>}</td>
                        <td className="px-3 py-3 text-sm text-fg-2">{fmtAgo(p.updatedAt)}</td>
                        <td className="px-5 py-3 text-right"><Badge tone={STATUS_TONE[p.status]}><span className="capitalize">{p.status}</span></Badge></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          )}
          {list.hasNextPage && (
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage} data-testid="projects-more">{list.isFetchingNextPage ? 'Loading…' : 'Load more projects'}</Button>
            </div>
          )}
        </>
      ))}

      <Dialog open={open} onClose={closeDialog} title="New project"
        footer={<><Button variant="secondary" onClick={closeDialog}>Cancel</Button><Button type="submit" form="new-project" disabled={create.isPending || !form.clientId || !form.title.trim()}>{create.isPending ? 'Creating…' : 'Create project'}</Button></>}>
        <form id="new-project" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <p className="text-sm text-fg-2">A project is one video for one client. After creating it you can fill in the content by hand or start an automation.</p>
          <Field label="Client" error={fe.clientId}>
            <Select value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} required>
              <option value="">Choose a client…</option>
              {activeClients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Title" error={fe.title} hint="Usually the video's working title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. 5 AI tools for café owners" required /></Field>
          <Field group label="Video mode">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[['', 'Default', 'Workspace setting'], ['cheap', 'Cheap', '≈ $0'], ['motion', 'Motion', '≈ $0.05'], ['premium', 'Premium', '≈ $1–4']].map(([id, label, hint]) => (
                <button key={id} type="button" aria-pressed={form.videoMode === id} onClick={() => setForm({ ...form, videoMode: id! })}
                  className={cx('rounded-ctl border px-3 py-2 text-left transition-colors', form.videoMode === id ? 'border-accent bg-accent-soft' : 'border-line-2 hover:bg-surface-2')}>
                  <span className="block text-sm font-medium">{label}</span><span className="block text-xs text-fg-3">{hint}</span>
                </button>
              ))}
            </div>
          </Field>
          {!Object.keys(fe).length && <ErrorBanner error={create.error} />}
        </form>
      </Dialog>
    </>
  );
}

function ProjectCard({ p, run }: { p: Project; run?: RunSummary }) {
  const pct = run && run.progress.total ? Math.round((run.progress.done / run.progress.total) * 100) : 0;
  const bar = run?.status === 'completed' ? 'bg-ok' : run?.status === 'failed' ? 'bg-bad' : run?.status === 'waiting' ? 'bg-warn' : 'bg-accent';
  return (
    <Card className="group relative flex h-full flex-col overflow-hidden transition-all hover:-translate-y-0.5 hover:border-line-2 hover:shadow-lg">
      <div className="flex items-start gap-3 p-5 pb-3">
        <Avatar name={p.client?.name ?? p.title} />
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5"><KindMark kind={p.kind ?? 'shorts'} /><Link href={projectHref(p)} className="block min-w-0 truncate font-semibold tracking-tight after:absolute after:inset-0" title={p.title}>{p.title}</Link></span>
          <p className="truncate text-sm text-fg-3">{p.client?.name}</p>
        </div>
        <Badge tone={STATUS_TONE[p.status]}><span className="capitalize">{p.status}</span></Badge>
      </div>

      <div className="px-5 pb-4">
        {run ? (
          <div className="rounded-ctl border border-line bg-surface-2/50 p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <RunStatusBadge status={run.status} gateReason={run.gateReason} />
              <span className="font-mono text-fg-3">{run.progress.done}/{run.progress.total} steps</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3"><div className={cx('h-full rounded-full transition-[width] duration-500', bar)} style={{ width: `${pct}%` }} /></div>
            <p className="mt-1.5 flex items-center justify-between gap-2 text-xs text-fg-3">
              <span>Started {fmtAgo(run.startedAt)}</span>
              <span title={run.templateKey === 'full' ? 'Every step, through render and publish' : 'Some steps were off in this run, so it may not make a finished video'}
                className={cx('rounded-full border px-1.5 py-px', run.templateKey === 'full' ? 'border-ok/40 text-ok' : 'border-warn/40 text-warn')}>
                {run.templateKey === 'full' ? 'Full pipeline' : `Partial · ${TEMPLATE_NAME[run.templateKey] ?? run.templateKey}`}
              </span>
            </p>
          </div>
        ) : (
          <div className="rounded-ctl border border-dashed border-line-2 p-3 text-xs text-fg-3">No runs yet. Start an automation to build this video.</div>
        )}
        {p.videos && (
          <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-2">
            <span className="inline-flex items-center gap-1"><Icon name="video" className="h-3.5 w-3.5 text-fg-3" /><b className="font-mono font-medium text-fg">{p.videos.total}</b> {p.videos.total === 1 ? 'video' : 'videos'}</span>
            <span><b className={cx('font-mono font-medium', p.videos.rendered ? 'text-ok' : 'text-fg-3')}>{p.videos.rendered}</b> rendered</span>
            <span><b className="font-mono font-medium text-fg">{p.videos.published}</b> published</span>
          </p>
        )}
      </div>

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line px-5 py-3">
        <span className="flex items-center gap-2 text-xs text-fg-2">
          <span className="inline-flex items-center gap-1"><Icon name={MODE_ICON[p.videoMode]} className="h-3.5 w-3.5" />{MODE_LABEL[p.videoMode]}</span>
          <span className="flex gap-1">{p.platforms.map((x) => <span key={x} title={PLATFORM_LABEL[x]}><PlatformMark platform={x as never} size="xs" /></span>)}</span>
        </span>
        <span className="relative z-10 flex items-center gap-1">
          {run && <Link href={`/runs/${run.id}`} className="rounded-ctl px-2 py-1 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">Run</Link>}
          <Link href={`/projects/${p.id}/automation`} className="inline-flex items-center gap-1 rounded-ctl px-2 py-1 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg"><Icon name="play" className="h-3 w-3" />New run</Link>
        </span>
      </div>
    </Card>
  );
}

/** docs/39: an audio project opens its episode workspace (it has no shorts studios). */
const projectHref = (p: { id: string; kind?: string | null }) => (p.kind === 'audio' ? `/episodes?project=${p.id}` : `/projects/${p.id}`);

export default function ProjectsPage() {
  return <Suspense fallback={<Spinner />}><ProjectsInner /></Suspense>;
}
