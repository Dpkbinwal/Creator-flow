'use client';
// Analytics (FR-ANL-01..03; prototype VIEWS.analytics; docs/18: empty state "Data appears the day after publishing",
// chart skeleton, partial-data note). KPIs for the last 7 / 30 / 90 UTC days with the change against the previous period,
// daily views by platform (chart or table), campaign comparison and top content, filtered by client, platform and project.
// Export CSV downloads the per-post, per-day numbers; admins can run the daily pull now ("Sync now").
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { CampaignCard, DailyViewsCard, KPI_ORDER, KpiCard, KpiSkeleton, TopContentCard } from '../../../components/analytics';
import { Icon } from '../../../components/icons';
import { cx } from '../../../components/publishing';
import { Button, ErrorBanner, PageHeader, Select, Spinner } from '../../../components/ui';
import { api, ANALYTICS_TRACK_DAYS, SOCIAL_PLATFORMS, type Client, type Page, type Project, type PullResult, type SocialPlatform, atLeast } from '../../../lib/api';
import { exportUrl, fmtDay, fmtSpan, RANGES, useAnalyticsLive, useAnalyticsSummary, usePull, type AnalyticsFilters, type Range } from '../../../lib/analytics';
import { platformName } from '../../../lib/publishing';
import { useMe } from '../../../lib/session';

const UUID = /^[0-9a-f-]{36}$/i;

export default function AnalyticsPage() {
  return <Suspense fallback={<Spinner />}><Analytics /></Suspense>;
}

function Analytics() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');

  const [range, setRange] = useState<Range>(() => { const r = Number(params.get('range')); return (RANGES as number[]).includes(r) ? (r as Range) : 30; });
  const [clientId, setClientId] = useState(() => { const c = params.get('clientId'); return c && UUID.test(c) ? c : ''; });
  const [projectId, setProjectId] = useState(() => { const c = params.get('projectId'); return c && UUID.test(c) ? c : ''; });
  const [platform, setPlatform] = useState<'' | SocialPlatform>(() => { const p = params.get('platform'); return (SOCIAL_PLATFORMS as readonly string[]).includes(p ?? '') ? (p as SocialPlatform) : ''; });

  const filters: AnalyticsFilters = useMemo(() => ({
    range, ...(clientId ? { clientId } : {}), ...(projectId ? { projectId } : {}), ...(platform ? { platform } : {}),
  }), [range, clientId, projectId, platform]);

  // Keep the address shareable: the filters live in the query string.
  useEffect(() => {
    const q = new URLSearchParams();
    if (range !== 30) q.set('range', String(range));
    if (clientId) q.set('clientId', clientId);
    if (projectId) q.set('projectId', projectId);
    if (platform) q.set('platform', platform);
    const next = q.toString();
    if (next !== params.toString()) router.replace(`${path}${next ? `?${next}` : ''}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, clientId, projectId, platform]);

  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const projects = useQuery({ queryKey: ['projects'], queryFn: async () => (await api<Page<Project>>('/projects?limit=100')).data, enabled: !!projectId });
  const summary = useAnalyticsSummary(filters);
  const live = useAnalyticsLive();
  const pull = usePull();
  const [pulled, setPulled] = useState<PullResult | null>(null);

  const s = summary.data;
  const stale = summary.isPlaceholderData; // the previous filter's data stays on screen while the new one loads
  const loading = summary.isLoading;
  const empty = !!s && s.coverage.trackedPosts === 0;
  const state = loading ? 'loading' : !s ? 'error' : empty ? 'empty' : 'ready';
  const hasCost = !!s && (s.campaigns.some((c) => c.costUsd > 0) || (s.kpis.find((k) => k.key === 'viewsPerUsd')?.value ?? 0) > 0);
  const kpis = s ? KPI_ORDER.map((k) => s.kpis.find((x) => x.key === k)).filter((k): k is NonNullable<typeof k> => !!k) : [];
  const project = projects.data?.items.find((p) => p.id === projectId) ?? (s?.campaigns.find((c) => c.projectId === projectId) ? { title: s.campaigns.find((c) => c.projectId === projectId)!.projectTitle } : null);

  const emptyNote = (
    <div data-testid="analytics-empty" className="flex flex-col items-center rounded-ctl border border-dashed border-line-2 px-6 py-12 text-center">
      <span className="grid h-10 w-10 place-items-center rounded-full bg-surface-2 text-fg-2"><Icon name="chart" className="h-5 w-5" /></span>
      <p className="mt-3 text-md font-medium">Data appears the day after publishing</p>
      <p className="mt-1 max-w-md text-sm text-fg-2">
        {s?.coverage.note ?? `Views, likes, comments, shares and watch time are pulled every day for ${ANALYTICS_TRACK_DAYS} days after a post goes live.`}
        {s && s.coverage.pendingFirstPull > 0 ? ` ${s.coverage.pendingFirstPull} published post${s.coverage.pendingFirstPull === 1 ? ' is' : 's are'} waiting for the first pull.` : ''}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Link href="/calendar" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 px-3 text-sm font-medium hover:bg-surface-2"><Icon name="calendar" className="h-4 w-4" />Content calendar</Link>
        {(clientId || platform || projectId) && (
          <button type="button" onClick={() => { setClientId(''); setPlatform(''); setProjectId(''); }} className="inline-flex h-9 items-center rounded-ctl px-3 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">Clear filters</button>
        )}
      </div>
    </div>
  );

  return (
    <div data-testid="analytics" data-state={state} data-range={s?.range ?? range} className="flex min-w-0 flex-col gap-5">
      <PageHeader
        title="Analytics"
        subtitle="How published posts perform on every connected platform, pulled daily. Days are UTC dates."
        actions={
          <>
            {isAdmin && (
              <Button
                variant="secondary"
                disabled={pull.isPending}
                onClick={() => { setPulled(null); pull.mutate(undefined, { onSuccess: setPulled }); }}
                title="Pull today's metrics for every tracked post now (the daily pull runs on its own)"
              >
                <Icon name="retry" className={cx('h-4 w-4', pull.isPending && 'animate-spin motion-reduce:animate-none')} />{pull.isPending ? 'Syncing…' : 'Sync now'}
              </Button>
            )}
            <a
              href={exportUrl(filters)}
              download
              data-testid="export-csv"
              className="inline-flex h-9 items-center justify-center gap-2 rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90"
            >
              <Icon name="download" className="h-4 w-4" />Export CSV
            </a>
          </>
        }
      />

      {/* filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Period" className="flex rounded-ctl border border-line-2 p-0.5">
          {RANGES.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)} className={cx('h-8 rounded-[6px] px-3 text-sm', range === r ? 'bg-ink font-medium text-ink-fg' : 'text-fg-2 hover:text-fg')}>
              {r} days
            </button>
          ))}
        </div>
        <Select aria-label="Filter by client" className="!h-9 !w-auto max-w-[220px] !text-sm" value={clientId} onChange={(e) => setClientId(e.target.value)}>
          <option value="">All clients</option>
          {clients.data?.items.filter((c) => !c.archivedAt || c.id === clientId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select aria-label="Filter by platform" className="!h-9 !w-auto !text-sm" value={platform} onChange={(e) => setPlatform(e.target.value as '' | SocialPlatform)}>
          <option value="">All platforms</option>
          {SOCIAL_PLATFORMS.map((p) => <option key={p} value={p}>{platformName(p)}</option>)}
        </Select>
        {projectId && (
          <span className="inline-flex h-9 max-w-full items-center gap-1.5 rounded-ctl border border-line-2 bg-surface-2 pl-3 pr-1 text-sm">
            <span className="min-w-0 truncate">Project: <span className="font-medium">{project?.title ?? 'selected project'}</span></span>
            <button type="button" onClick={() => setProjectId('')} aria-label="Remove the project filter" className="grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-fg-2 hover:bg-surface-3 hover:text-fg"><Icon name="x" className="h-3.5 w-3.5" /></button>
          </span>
        )}
      </div>

      <p className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-3" aria-live="polite">
        <span>
          {s ? <>{fmtSpan(s.from, s.to)} <span className="text-fg-3">(UTC)</span> · compared with the previous {s.range} days</> : `Last ${range} days (UTC)`}
        </span>
        {s?.coverage.lastPulledDay && <span>Last pull: {fmtDay(s.coverage.lastPulledDay, { month: 'short', day: 'numeric' })}</span>}
        <span className="flex items-center gap-1.5 text-xs" title={live ? 'Receiving live updates' : 'Reconnecting'}>
          <span className={cx('h-1.5 w-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn')} />{live ? 'Live' : 'Reconnecting…'}
        </span>
      </p>

      {/* sync result */}
      {(pulled || pull.error) && (
        <div data-testid="pull-result" className="min-w-0">
          {pull.error ? <ErrorBanner error={pull.error} /> : pulled && (
            <div role="status" className="flex items-start gap-2.5 rounded-card border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-fg">
              <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
              <div className="min-w-0 flex-1">
                <p>
                  Synced {fmtDay(pulled.day, { month: 'short', day: 'numeric', year: 'numeric' })} (UTC): <b className="font-medium">{pulled.posts} post{pulled.posts === 1 ? '' : 's'}</b> checked,{' '}
                  <b className="font-medium">{pulled.snapshots} snapshot{pulled.snapshots === 1 ? '' : 's'}</b> saved{pulled.skipped.length ? `, ${pulled.skipped.length} skipped` : ''}.
                </p>
                {pulled.skipped.length > 0 && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-fg-2">Why posts were skipped</summary>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-fg-2">
                      {Object.entries(pulled.skipped.reduce<Record<string, number>>((m, x) => ({ ...m, [x.reason]: (m[x.reason] ?? 0) + 1 }), {})).map(([reason, count]) => (
                        <li key={reason}>{reason}{count > 1 ? ` (${count} posts)` : ''}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
              <button type="button" onClick={() => setPulled(null)} aria-label="Dismiss" className="rounded-ctl p-1 text-fg-3 hover:bg-surface-2 hover:text-fg"><Icon name="x" className="h-3.5 w-3.5" /></button>
            </div>
          )}
        </div>
      )}

      {summary.error && !s && <ErrorBanner error={summary.error} />}

      {/* partial data */}
      {s && !empty && (s.coverage.note || s.coverage.pendingFirstPull > 0) && (
        <div role="note" data-testid="coverage-note" className="flex gap-2.5 rounded-card border border-info/30 bg-info-soft px-3.5 py-2.5 text-sm text-fg-2">
          <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
          <span>
            {s.coverage.note}
            {!s.coverage.note && s.coverage.pendingFirstPull > 0 && `${s.coverage.pendingFirstPull} published post${s.coverage.pendingFirstPull === 1 ? ' is' : 's are'} waiting for the first pull and not counted yet.`}
            {` ${s.coverage.trackedPosts} post${s.coverage.trackedPosts === 1 ? '' : 's'} tracked.`}
          </span>
        </div>
      )}

      {/* KPIs */}
      <section aria-label="Key figures" data-testid="analytics-kpis" className={cx('grid grid-cols-2 gap-3 transition-opacity lg:grid-cols-4', stale && 'opacity-60')} aria-busy={loading || stale}>
        {loading && !s ? KPI_ORDER.map((k) => <KpiSkeleton key={k} />) : kpis.map((k) => <KpiCard key={k.key} kpi={k} range={s!.range} hasCost={hasCost} />)}
      </section>

      <div className={cx('transition-opacity', stale && 'opacity-60')}>
        <DailyViewsCard key={platform || 'all'} summary={s} loading={loading} emptyNote={emptyNote} />
      </div>

      <div className={cx('grid grid-cols-[minmax(0,1fr)] gap-5 transition-opacity xl:grid-cols-2', stale && 'opacity-60')}>
        <CampaignCard summary={s} loading={loading} />
        <TopContentCard summary={s} loading={loading} />
      </div>

    </div>
  );
}
