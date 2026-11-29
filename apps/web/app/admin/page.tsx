'use client';
import Link from 'next/link';
import { fmtMoney } from '../../lib/api';
import { IconLink, Legend, Section } from '../../components/admin';
import { LineChart } from '../../components/analytics';
import { Icon, type IconName } from '../../components/icons';
import { cx, StatTile } from '../../components/list-kit';
import { ErrorBanner, PageHeader, Skeleton } from '../../components/ui';
import { fmtNum, fmtUsd, PLAN_NAME, usePlatform, type PlatformOverview } from '../../lib/platform';

const ATTENTION: Record<PlatformOverview['attention'][number]['kind'], { icon: IconName; tone: string; label: string }> = {
  past_due: { icon: 'card', tone: 'bg-bad-soft text-bad', label: 'Past due' },
  trial_ending: { icon: 'clock', tone: 'bg-info-soft text-info', label: 'Trial ending' },
  failed_runs: { icon: 'alert', tone: 'bg-warn-soft text-warn', label: 'Failing runs' },
  system_alert: { icon: 'pulse', tone: 'bg-bad-soft text-bad', label: 'System' },
  suspended: { icon: 'lock', tone: 'bg-surface-3 text-fg-2', label: 'Suspended' },
};

export default function AdminOverview() {
  const o = usePlatform<PlatformOverview>('/overview', { refetchInterval: 60_000 });
  const d = o.data;
  const days = d?.series.map((s) => s.day) ?? [];
  const sum = (k: 'signups' | 'runs' | 'failedRuns' | 'aiCostUsd') => d?.series.reduce((s, p) => s + p[k], 0) ?? 0;
  const failRate = d && d.runs.last7d ? Math.round((d.runs.failedLast7d / d.runs.last7d) * 100) : 0;

  return (
    <>
      <PageHeader title="Platform overview" subtitle="Every customer workspace on CreatorFlow, at a glance." />
      <ErrorBanner error={o.error} />
      <div className="mb-6 grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        {!d ? Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[76px] rounded-card" />) : <>
          <StatTile icon="building" label="Active workspaces" value={fmtNum(d.workspaces.active)} hint={`+${d.workspaces.newLast7d} this week · ${d.workspaces.suspended} suspended`} />
          <StatTile icon="users" label="Users" value={fmtNum(d.users.total)} hint={`${d.users.activeLast7d} active in 7 days · ${d.users.unverified} unverified`} />
          <StatTile icon="card" label="MRR (paid plans)" value={fmtUsd(d.money.mrrUsd)} hint={`${d.money.mrrInr ? `+ ${fmtMoney(d.money.mrrInr, 'INR')} · ` : ''}${d.money.pastDue} past due · ${d.money.trialsEndingIn7d} trials end ≤7 d`} tone={d.money.pastDue ? 'bad' : 'ok'} />
          <StatTile icon="wallet" label="AI spend this month" value={fmtUsd(d.money.aiSpendMonthUsd)} hint={`Last month ${fmtUsd(d.money.aiSpendLastMonthUsd)}`} />
          <StatTile icon="flow" label="Runs (7 days)" value={fmtNum(d.runs.last7d)} hint={`${d.runs.today} today · ${d.runs.active} active now`} />
          <StatTile icon="alert" label="Failed runs (7 days)" value={fmtNum(d.runs.failedLast7d)} hint={`${failRate}% of runs · ${d.runs.stuck} stuck`} tone={failRate >= 10 || d.runs.stuck ? 'bad' : 'ok'} />
          <StatTile icon="pulse" label="System alerts open" value={d.openSystemAlerts} hint="Disk, backups, queues" tone={d.openSystemAlerts ? 'bad' : 'ok'} />
          <StatTile icon="layers" label="Queue backlog" value={fmtNum(d.queues.reduce((s, q) => s + q.waiting, 0))} hint={d.queues.map((q) => `${q.name} ${q.active} active`).join(' · ') || 'Queues unavailable'} tone="accent" />
        </>}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <Section title="Runs, last 30 days" subtitle="Runs started per day and runs that failed (UTC)">
            {!d ? <Skeleton className="h-[280px] w-full" /> : <>
              <Legend items={[{ name: 'Runs started', color: 'var(--s1)', total: fmtNum(sum('runs')) }, { name: 'Failed', color: 'var(--s2)', total: fmtNum(sum('failedRuns')) }]} />
              <LineChart label="Runs per day" days={days} series={[
                { key: 'runs', name: 'Runs started', color: 'var(--s1)', values: d.series.map((s) => s.runs) },
                { key: 'failed', name: 'Failed', color: 'var(--s2)', values: d.series.map((s) => s.failedRuns) },
              ]} />
            </>}
          </Section>
          <div className="grid gap-4 lg:grid-cols-2">
            <Section title="AI cost per day" subtitle={d ? `${fmtUsd(sum('aiCostUsd'))} in 30 days, all workspaces` : undefined}>
              {!d ? <Skeleton className="h-[220px] w-full" /> : <LineChart label="AI cost per day (USD)" days={days} series={[{ key: 'cost', name: 'AI cost (USD)', color: 'var(--s1)', values: d.series.map((s) => s.aiCostUsd) }]} />}
            </Section>
            <Section title="New workspaces per day" subtitle={d ? `${fmtNum(sum('signups'))} in 30 days` : undefined}>
              {!d ? <Skeleton className="h-[220px] w-full" /> : <LineChart label="New workspaces per day" days={days} series={[{ key: 'signups', name: 'New workspaces', color: 'var(--s1)', values: d.series.map((s) => s.signups) }]} />}
            </Section>
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          <Section title="Needs attention" subtitle="Payments, trials, failing customers and system alerts">
            {!d ? <Skeleton className="h-40 w-full" /> : d.attention.length === 0 ? (
              <p className="flex items-center gap-2 py-6 text-sm text-fg-2"><Icon name="check" className="h-4 w-4 text-ok" />All clear: nothing needs you right now.</p>
            ) : (
              <ul className="divide-y divide-line">
                {d.attention.map((a, i) => {
                  const k = ATTENTION[a.kind];
                  const body = (
                    <span className="flex items-start gap-3 py-2.5">
                      <span className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-[8px]', k.tone)}><Icon name={k.icon} className="h-4 w-4" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{a.workspaceName ?? k.label}</span>
                        <span className="block truncate text-xs text-fg-3">{a.detail}</span>
                      </span>
                    </span>
                  );
                  return <li key={i}>{a.workspaceId ? <Link href={`/admin/workspaces/${a.workspaceId}`} className="block hover:bg-surface-2">{body}</Link> : <Link href="/admin/ops" className="block hover:bg-surface-2">{body}</Link>}</li>;
                })}
              </ul>
            )}
          </Section>
          <Section title="Top AI spenders" subtitle="This month" actions={<IconLink href="/admin/usage" icon="chevron">All usage</IconLink>}>
            {!d ? <Skeleton className="h-32 w-full" /> : d.topSpenders.length === 0 ? <p className="py-4 text-sm text-fg-3">No AI spend yet this month.</p> : (
              <ol className="space-y-2">
                {d.topSpenders.map((t, i) => (
                  <li key={t.workspaceId}>
                    <Link href={`/admin/workspaces/${t.workspaceId}`} className="flex items-center gap-3 rounded-ctl px-1 py-1 hover:bg-surface-2">
                      <span className="w-5 font-mono text-xs text-fg-3">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-sm">{t.name}</span>
                      <span className="font-mono text-sm">{fmtUsd(t.aiSpendMonthUsd)}</span>
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </Section>
          <Section title="Plans" subtitle="Subscriptions by plan and state">
            {!d ? <Skeleton className="h-28 w-full" /> : d.plans.length === 0 ? <p className="py-4 text-sm text-fg-3">No subscriptions yet.</p> : (
              <ul className="space-y-1.5 text-sm">
                {d.plans.sort((a, b) => b.count - a.count).map((p) => (
                  <li key={`${p.planId}-${p.status}`} className="flex items-center justify-between gap-2">
                    <span>{PLAN_NAME[p.planId] ?? p.planId} <span className="text-fg-3">· {p.status.replace('_', ' ')}</span></span>
                    <span className="font-mono">{p.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}
