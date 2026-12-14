'use client';
// Dashboard: a greeting with the one big action, the month in numbers, what needs a person, live runs and recent projects.
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { GetStartedCard } from '../../components/onboarding';
import { openNewAutomation } from '../../components/shell';
import { Icon, NODE_ICON, type IconName } from '../../components/icons';
import { Avatar, cx, fmtAgo } from '../../components/list-kit';
import { isLive, LiveRunRow, runNeed, useTick } from '../../components/run-kit';
import { Badge, Card, Skeleton } from '../../components/ui';
import { api, type Page, type Project, type RunSummary } from '../../lib/api';
import type { VideoAttentionView } from '@cf/shared';
import { useLive } from '../../lib/live';
import { fmtCompact, fmtInt } from '../../lib/analytics';
import { fmtTz } from '../../lib/publishing';
import { useMe } from '../../lib/session';

interface DashboardData {
  month: string;
  clients: number;
  projects: { total: number; thisMonth: number };
  videos: { total: number; thisMonth: number };
  awaitingApproval: { count: number; oldestSince: string | null };
  runs: { active: number; completedThisMonth: number };
  ai: { spentUsd: number; capUsd: number | null };
  // Phase 7. Optional so a backend without them still renders (the tiles show —).
  published?: { total: number; thisMonth: number };
  scheduled?: { count: number; nextAt: string | null };
  // Phase 8: new social views in the last 30 UTC days and the 30 before.
  views?: { last30: number; previous30: number };
}

const PIPELINE: [string, string][] = [
  ['niche', 'Niche'], ['research', 'Ideas'], ['script', 'Script'], ['voice', 'Voice'], ['video', 'Video'],
  ['edit', 'Edit'], ['qc', 'QC'], ['approval', 'Approval'], ['publish', 'Publish'], ['analytics', 'Track'],
];
const STATUS_TONE = { active: 'ok', draft: 'neutral', archived: 'warn' } as const;
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
function since(iso: string | null) {
  if (!iso) return null;
  const h = Math.max(0, (Date.now() - new Date(iso).getTime()) / 3_600_000);
  return h < 1 ? 'under an hour' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`;
}
const greeting = (d = new Date()) => (d.getHours() < 5 ? 'Working late' : d.getHours() < 12 ? 'Good morning' : d.getHours() < 18 ? 'Good afternoon' : 'Good evening');

type Tone = 'accent' | 'ok' | 'warn' | 'bad' | 'info';
const CHIP: Record<Tone, string> = { accent: 'bg-accent-soft text-accent', ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad', info: 'bg-info-soft text-info' };

/** A number tile. Label and value stay sibling <p>s (the e2e checks read them that way). */
function Kpi({ label, value, note, tone, bar, icon, chip = 'accent', className }: {
  label: string; value: React.ReactNode; note?: React.ReactNode; tone?: 'ok'; bar?: number; icon: IconName; chip?: Tone; className?: string;
}) {
  return (
    <div className={cx('relative min-w-0 bg-surface p-5 transition-colors hover:bg-surface-2/40', className)}>
      <span aria-hidden className={cx('absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-[9px]', CHIP[chip])}><Icon name={icon} className="h-4 w-4" /></span>
      <p className="pr-10 text-sm text-fg-2">{label}</p>
      <p className="mt-2 text-[30px] font-semibold leading-none tracking-[-0.02em] tabular-nums">{value}</p>
      {bar !== undefined && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-3" role="presentation">
          <div className={`h-full rounded-full ${bar >= 1 ? 'bg-bad' : bar >= 0.8 ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${Math.min(100, Math.round(bar * 100))}%` }} />
        </div>
      )}
      <p className={`mt-2.5 text-sm ${tone === 'ok' ? 'text-ok' : 'text-fg-3'}`}>{note}</p>
    </div>
  );
}

/** Total social views: new views in the last 30 UTC days against the 30 before (GET /dashboard `views`). */
function ViewsTile({ views, className }: { views: DashboardData['views']; className?: string }) {
  if (!views) return <Kpi icon="eye" chip="info" label="Social views (30 days)" value="—" note="" className={className} />;
  const { last30, previous30 } = views;
  const pct = previous30 > 0 ? ((last30 - previous30) / previous30) * 100 : null;
  const dir = pct === null ? null : Math.abs(pct) < 0.05 ? 'flat' : pct > 0 ? 'up' : 'down';
  const mag = pct === null ? '' : Math.abs(pct).toFixed(1);
  return (
    <Kpi
      icon="eye"
      chip="info"
      label="Social views (30 days)"
      value={<span title={`${fmtInt(last30)} views`}>{fmtCompact(last30)}</span>}
      className={className}
      note={
        <Link href="/analytics" className="hover:text-fg hover:underline" data-testid="views-trend">
          {dir === null ? (
            last30 ? 'No views in the 30 days before' : 'Data appears the day after publishing'
          ) : (
            <>
              <span aria-hidden className={dir === 'up' ? 'text-ok' : dir === 'down' ? 'text-bad' : 'text-fg-2'}>{dir === 'up' ? '▲ +' : dir === 'down' ? '▼ −' : ''}{mag}%</span>
              <span aria-hidden> vs previous 30 days</span>
              <span className="sr-only">{dir === 'flat' ? 'No change from the previous 30 days' : `${dir === 'up' ? 'Up' : 'Down'} ${mag}% from the previous 30 days`}</span>
            </>
          )}
        </Link>
      }
    />
  );
}

export default function Dashboard() {
  const { data: me } = useMe();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: async () => (await api<DashboardData>('/dashboard')).data });
  // docs/23: scheduled videos that need a person (late, due soon and not approved) and paused schedules.
  const vids = useQuery({ queryKey: ['videos', 'attention'], refetchInterval: 60_000, queryFn: async () => (await api<VideoAttentionView>('/videos/attention')).data });
  const projects = useQuery({ queryKey: ['projects'], queryFn: async () => (await api<Page<Project>>('/projects?limit=100')).data });
  const runs = useQuery({ queryKey: ['runs', 'all'], queryFn: async () => (await api<{ items: RunSummary[] }>('/runs')).data.items });
  useLive('workspace', [['runs', 'all'], ['runs', 'active'], ['dashboard']]);

  const [last, setLast] = useState<string | null>(null);
  useEffect(() => { try { setLast(localStorage.getItem('cf:lastProject')); } catch { /* private mode */ } }, []);
  const items = projects.data?.items ?? [];
  const current = (last && items.find((p) => p.id === last)) || items[0] || null;
  const d = dash.data;
  // A failed request must never read as "nothing needs you" (docs/35 G6).
  const loadFailed = dash.isError || runs.isError || vids.isError;
  const retryAll = () => { void dash.refetch(); void runs.refetch(); void vids.refetch(); };
  const allRuns = runs.data ?? [];
  const live = allRuns.filter(isLive);
  const now = useTick(live.length > 0, 1000);
  const clientOf = (r: RunSummary) => items.find((p) => p.id === r.projectId)?.client?.name;
  const latestRun = new Map<string, RunSummary>();
  for (const r of allRuns) if (!latestRun.has(r.projectId)) latestRun.set(r.projectId, r); // newest first from the API

  // What needs a person, most urgent first.
  const blocked = allRuns.filter((r) => runNeed(r)?.yours && (isLive(r) || Date.now() - new Date(r.startedAt).getTime() < 7 * 86_400_000));
  const va = vids.data;
  const hoursTo = (iso: string | null) => (iso ? Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 3_600_000)) : 0);
  const todo: { key: string; icon: IconName; tone: Tone; title: string; body: string; href: string; cta: string }[] = [
    ...(va?.late ?? []).map((v) => ({
      key: `late-${v.id}`, icon: 'clock' as IconName, tone: 'bad' as Tone, title: `Video #${v.seq} missed its slot`,
      body: `${v.title} · ${v.clientName} · post late or skip`, href: `/projects/${v.projectId}/videos/${v.id}`, cta: 'Decide',
    })),
    ...(va?.pausedSchedules ?? []).map((s) => ({
      key: `paused-${s.projectId}`, icon: 'pause' as IconName, tone: 'warn' as Tone, title: `Schedule paused: ${s.projectTitle}`,
      body: `${s.clientName} · ${s.reason}`, href: `/projects/${s.projectId}`, cta: 'Open',
    })),
    ...(va?.atRisk ?? []).map((v) => ({
      key: `risk-${v.id}`, icon: 'alert' as IconName, tone: 'warn' as Tone, title: `Video #${v.seq} posts in ${hoursTo(v.slotAt) || '<1'} h, not approved yet`,
      body: `${v.title} · ${v.clientName}`, href: `/projects/${v.projectId}/videos/${v.id}`, cta: 'Open',
    })),
    ...blocked.map((r) => {
      const n = runNeed(r)!;
      return { key: r.id, icon: n.icon, tone: n.tone as Tone, title: n.label, body: `${r.projectTitle ?? 'Project'}${clientOf(r) ? ` · ${clientOf(r)}` : ''}`, href: `/runs/${r.id}`, cta: r.status === 'failed' ? 'Fix' : 'Resolve' };
    }),
    ...(d?.awaitingApproval.count ? [{
      key: 'approvals', icon: 'check' as IconName, tone: 'info' as Tone, title: `${d.awaitingApproval.count} video${d.awaitingApproval.count === 1 ? '' : 's'} with clients for approval`,
      body: d.awaitingApproval.oldestSince ? `Oldest waiting ${since(d.awaitingApproval.oldestSince)}` : 'Waiting on client review', href: '/approvals', cta: 'Review',
    }] : []),
    ...(d?.scheduled?.nextAt ? [{
      key: 'scheduled', icon: 'calendar' as IconName, tone: 'accent' as Tone, title: `${d.scheduled.count} post${d.scheduled.count === 1 ? '' : 's'} scheduled`,
      body: `Next ${fmtTz(d.scheduled.nextAt, Intl.DateTimeFormat().resolvedOptions().timeZone)}`, href: '/calendar', cta: 'Calendar',
    }] : []),
  ];
  const urgent = blocked.length + (va?.late.length ?? 0) + (va?.pausedSchedules.length ?? 0);

  const monthLabel = d ? new Date(`${d.month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
  const firstName = me?.name?.split(/\s+/)[0] ?? '';
  const actions: { label: string; icon: IconName; href: string }[] = [
    { label: 'New project', icon: 'folder', href: '/projects' },
    { label: 'Discover niches', icon: 'compass', href: current ? `/projects/${current.id}/niche` : '/projects' },
    { label: 'Automation Studio', icon: 'flow', href: '/runs' },
    { label: 'Social accounts', icon: 'share', href: '/social' },
    { label: 'Content calendar', icon: 'calendar', href: '/calendar' },
  ];

  return (
    <div className="flex flex-col gap-6">
      <GetStartedCard />
      {/* Hero */}
      <Card className="relative overflow-hidden">
        <div aria-hidden className="pointer-events-none absolute -left-24 -top-32 h-80 w-[640px] rounded-full bg-accent/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-24 right-0 h-64 w-[420px] rounded-full bg-info/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-6 p-6 sm:p-8">
          <div className="min-w-0 max-w-[760px]">
            <div className="flex flex-wrap items-center gap-2 text-sm text-fg-3">
              <h1 className="font-medium text-fg-2">Dashboard</h1><span aria-hidden>·</span><span>{me?.workspace?.name}</span>
              {monthLabel && <><span aria-hidden>·</span><span>{monthLabel}</span></>}
              {live.length > 0 && <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-2 py-0.5 text-xs text-accent"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />{live.length} run{live.length === 1 ? '' : 's'} live</span>}
            </div>
            <p suppressHydrationWarning className="mt-2 text-[28px] font-semibold leading-[34px] tracking-[-0.03em]">{greeting()}{firstName ? `, ${firstName}` : ''}</p>
            <p className="mt-2 text-md leading-[1.55] text-fg-2">
              From an empty idea to a published video in one run. CreatorFlow finds a niche, writes and voices the script, generates and edits the video,
              checks quality, gets client approval and publishes everywhere.
            </p>
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <button type="button" onClick={openNewAutomation}
              className="group inline-flex h-12 items-center gap-2.5 rounded-[12px] bg-ink px-5 text-sm font-semibold uppercase tracking-[0.06em] text-ink-fg shadow-lg transition-transform hover:-translate-y-px hover:opacity-95">
              <span className="grid h-6 w-6 place-items-center rounded-full bg-ink-fg/15"><Icon name="play" className="h-3 w-3" /></span>Start new automation
            </button>
            <span className="text-sm text-fg-3">{current ? <>Pick a project, e.g. <span className="text-fg-2">{current.title}</span>, or create one</> : 'Pick a project or create one'}</span>
          </div>
        </div>

        {/* The pipeline at a glance */}
        <ol tabIndex={0} className="relative flex items-center gap-0 overflow-x-auto border-t border-line px-6 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-8" aria-label="Pipeline steps">
          {PIPELINE.map(([n, label], i) => (
            <li key={n} className="flex shrink-0 items-center">
              <span className="flex flex-col items-center gap-1.5">
                <span className={cx('grid h-9 w-9 place-items-center rounded-[10px] border bg-surface', n === 'approval' ? 'border-warn/40 text-warn' : 'border-line-2 text-fg-2')}><Icon name={NODE_ICON[n] ?? 'spark'} className="h-4 w-4" /></span>
                <span className="text-[11px] text-fg-3">{label}</span>
              </span>
              {i < PIPELINE.length - 1 && <span aria-hidden className="mx-1.5 mb-5 h-px w-6 bg-gradient-to-r from-line-2 to-accent/40 sm:w-10 xl:w-14" />}
            </li>
          ))}
        </ol>
        <div className="relative flex flex-wrap gap-2 border-t border-line bg-surface-2/40 px-6 py-3 sm:px-8">
          {actions.map((a) => (
            <Link key={a.label} href={a.href} className="inline-flex h-8 items-center gap-2 rounded-full border border-line-2 bg-surface px-3 text-sm text-fg-2 hover:border-fg-3/40 hover:text-fg">
              <Icon name={a.icon} className="h-3.5 w-3.5" />{a.label}
            </Link>
          ))}
        </div>
      </Card>

      {dash.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-ctl border border-line bg-bad-soft px-4 py-3 text-sm text-bad">
          <span>The numbers could not be loaded. They are shown as — until they load.</span>
          <button type="button" onClick={retryAll} className="rounded-full border border-bad/40 px-3 py-1 text-xs font-medium hover:bg-bad/10">Retry</button>
        </div>
      )}

      {/* Numbers + needs you */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <section aria-label="This month in numbers">
          {/* Tiles are separated by 1 px of the line colour showing through the grid gap, whatever the count per row. */}
          <Card className="grid grid-cols-[minmax(0,1fr)] gap-px overflow-hidden !bg-line sm:grid-cols-2 lg:grid-cols-3">
            <Kpi icon="folder" label="Total projects" value={d?.projects.total ?? '—'} note={d ? `+${d.projects.thisMonth} this month` : ''} tone={d?.projects.thisMonth ? 'ok' : undefined} />
            <Kpi icon="video" label="Videos generated" value={d?.videos.total ?? '—'} note={d ? `+${d.videos.thisMonth} this month` : ''} tone={d?.videos.thisMonth ? 'ok' : undefined} />
            <Kpi icon="check" chip="warn" label="Awaiting approval" value={d?.awaitingApproval.count ?? '—'} note={d?.awaitingApproval.oldestSince ? `Oldest waiting ${since(d.awaitingApproval.oldestSince)}` : d ? 'Nothing waiting' : ''} />
            <Kpi
              icon="share"
              chip="ok"
              label="Published videos"
              value={d?.published?.total ?? '—'}
              note={d?.published ? <Link href="/calendar" className="hover:text-fg hover:underline">+{d.published.thisMonth} this month</Link> : ''}
              tone={d?.published?.thisMonth ? 'ok' : undefined}
            />
            <Kpi icon="flow" label="Active runs" value={d?.runs.active ?? '—'} note={d ? <Link href="/runs" className="hover:text-fg hover:underline">{d.runs.completedThisMonth} completed this month</Link> : ''} />
            <Kpi icon="building" label="Clients" value={d?.clients ?? '—'} note={<Link href="/clients" className="hover:text-fg hover:underline">Active, not archived</Link>} />
            <Kpi
              icon="wallet"
              chip={d?.ai.capUsd && d.ai.spentUsd / d.ai.capUsd >= 0.8 ? 'warn' : 'accent'}
              label="AI spend this month"
              value={d ? usd(d.ai.spentUsd) : '—'}
              bar={d?.ai.capUsd ? d.ai.spentUsd / d.ai.capUsd : undefined}
              note={d ? (d.ai.capUsd ? `of ${usd(d.ai.capUsd)} monthly budget` : 'No monthly cap set') : ''}
            />
            <Kpi
              icon="calendar"
              label="Scheduled videos"
              value={d?.scheduled?.count ?? '—'}
              note={d?.scheduled ? (d.scheduled.nextAt ? <Link href="/calendar" className="hover:text-fg hover:underline">Next {fmtTz(d.scheduled.nextAt, Intl.DateTimeFormat().resolvedOptions().timeZone)}</Link> : 'Nothing scheduled') : ''}
            />
            <ViewsTile views={d?.views} className="sm:col-span-2 lg:col-span-1" />
          </Card>
        </section>

        <Card className="flex flex-col overflow-hidden" aria-labelledby="todo-h" role="region">
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
            <div>
              <h2 id="todo-h" className="flex items-center gap-2 font-semibold tracking-tight">
                Needs you
                {urgent > 0 && <span className="rounded-full bg-warn/15 px-1.5 font-mono text-xs leading-5 text-warn">{urgent}</span>}
              </h2>
              <p className="text-sm text-fg-3">Gates, failures, late videos and what is coming up.</p>
            </div>
          </div>
          {dash.isLoading || runs.isLoading ? (
            <div className="space-y-3 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
          ) : loadFailed && !todo.length ? (
            <div role="alert" className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-bad-soft text-bad"><Icon name="alert" className="h-5 w-5" /></span>
              <p className="mt-3 font-medium">Couldn't check what needs you</p>
              <p className="mt-1 text-sm text-fg-2">Some of your runs or videos did not load, so this list may be incomplete.</p>
              <button type="button" onClick={retryAll} className="mt-4 inline-flex h-8 items-center rounded-full border border-line-2 px-3 text-sm text-fg-2 hover:text-fg">Retry</button>
            </div>
          ) : todo.length ? (
            <ul className="divide-y divide-line">
              {todo.slice(0, 7).map((t) => (
                <li key={t.key}>
                  <Link href={t.href} className="group flex items-center gap-3 px-5 py-3.5 hover:bg-surface-2/60">
                    <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-[10px]', CHIP[t.tone])}><Icon name={t.icon} className="h-4 w-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{t.title}</span>
                      <span className="block truncate text-xs text-fg-3">{t.body}</span>
                    </span>
                    <span className="shrink-0 rounded-full border border-line-2 px-2.5 py-0.5 text-xs text-fg-2 group-hover:border-fg-3/50 group-hover:text-fg">{t.cta}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-ok-soft text-ok"><Icon name="check" className="h-5 w-5" /></span>
              <p className="mt-3 font-medium">All clear</p>
              <p className="mt-1 text-sm text-fg-2">No run is waiting on you and nothing has failed this week.</p>
            </div>
          )}
          {todo.length > 7 && <Link href="/runs" className="border-t border-line px-5 py-2.5 text-sm text-fg-2 hover:text-fg">{todo.length - 7} more in Automation Studio →</Link>}
        </Card>
      </div>

      {/* Live runs + recent projects */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
            <div>
              <h2 className="flex items-center gap-2 font-semibold tracking-tight">
                {live.length > 0 && <span className="relative flex h-2 w-2"><span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-60" /><span className="relative h-2 w-2 rounded-full bg-accent" /></span>}
                Active runs
              </h2>
              <p className="text-sm text-fg-3">Live progress. Updates arrive without a reload.</p>
            </div>
            <Link href="/runs" className="text-sm text-fg-2 hover:text-fg">All runs →</Link>
          </div>
          {runs.isLoading ? <div className="grid gap-3 p-5 md:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-[118px] rounded-[12px]" />)}</div>
            : live.length ? (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 p-5 md:grid-cols-2">{live.slice(0, 6).map((r) => <LiveRunRow key={r.id} r={r} client={clientOf(r)} now={now} compact />)}</div>
            ) : (
              <div className="flex flex-col items-center px-6 py-12 text-center">
                <span className="grid h-12 w-12 place-items-center rounded-[14px] border border-line bg-surface-2 text-accent"><Icon name="flow" className="h-5 w-5" /></span>
                <p className="mt-3 font-medium">No runs in progress</p>
                <p className="mt-1 text-sm text-fg-2">Start an automation and watch it build here, step by step.</p>
                <button type="button" onClick={openNewAutomation} className="mt-4 inline-flex h-9 items-center gap-2 rounded-ctl bg-ink px-3.5 text-sm font-medium text-ink-fg hover:opacity-90"><Icon name="play" className="h-3.5 w-3.5" />Start an automation</button>
              </div>
            )}
        </Card>

        <Card className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
            <div><h2 className="font-semibold tracking-tight">Recent projects</h2><p className="text-sm text-fg-3">Most recently updated.</p></div>
            <Link href="/projects" className="text-sm text-fg-2 hover:text-fg">View all →</Link>
          </div>
          {projects.isLoading ? <div className="space-y-2 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-11" />)}</div> : items.length ? (
            <ul className="divide-y divide-line">
              {[...items].sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt)).slice(0, 6).map((p) => {
                const lr = latestRun.get(p.id);
                return (
                  <li key={p.id}>
                    <Link href={`/projects/${p.id}`} className="group flex items-center gap-3 px-5 py-3 hover:bg-surface-2/60">
                      <Avatar name={p.client?.name ?? p.title} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium group-hover:underline">{p.title}</span>
                        <span className="block truncate text-xs text-fg-3">{p.client?.name} · {fmtAgo(p.updatedAt)}</span>
                      </span>
                      {lr && isLive(lr) ? <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-accent"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />Running</span>
                        : <Badge tone={STATUS_TONE[p.status]}><span className="capitalize">{p.status}</span></Badge>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-5 py-8 text-center text-sm text-fg-3">No projects yet. <Link href="/projects" className="text-fg underline">Create one</Link>.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
