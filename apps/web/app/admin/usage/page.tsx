'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Section } from '../../../components/admin';
import { LineChart } from '../../../components/analytics';
import { Segmented } from '../../../components/list-kit';
import { Button, ErrorBanner, PageHeader, Skeleton } from '../../../components/ui';
import { fmtNum, fmtUsd, qs, usePlatform, type PlatformUsageRow } from '../../../lib/platform';

type Group = 'workspace' | 'provider' | 'day';
type Range = 'month' | 'last' | '30d' | '90d';
interface Usage { from: string; to: string; totalUsd: number; rows: PlatformUsageRow[] }

function range(r: Range): { from: string; to?: string } {
  const now = new Date();
  const m0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  if (r === 'month') return { from: m0.toISOString() };
  if (r === 'last') return { from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString(), to: m0.toISOString() };
  return { from: new Date(now.getTime() - (r === '30d' ? 30 : 90) * 86_400_000).toISOString() };
}

function toCsv(rows: PlatformUsageRow[], group: Group) {
  const cell = (s: string) => (/[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : s);
  return [`${group},calls,cost_usd`, ...rows.map((r) => [cell(r.label), r.calls, r.costUsd.toFixed(2)].join(','))].join('\n') + '\n';
}

export default function UsagePage() {
  const [group, setGroup] = useState<Group>('workspace');
  const [r, setR] = useState<Range>('month');
  const q = usePlatform<Usage>(`/usage${qs({ groupBy: group, ...range(r) })}`);
  const rows = q.data?.rows ?? [];
  const max = Math.max(1, ...rows.map((x) => x.costUsd));
  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(rows, group)], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `creatorflow-ai-usage-${group}-${r}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <PageHeader title="Usage & cost" subtitle="What AI calls cost, across every customer." actions={<Button variant="secondary" onClick={download} disabled={!rows.length}>Download CSV</Button>} />
      <div className="mb-4 flex flex-wrap gap-2">
        <Segmented label="Period" value={r} onChange={setR} options={[{ id: 'month', label: 'This month' }, { id: 'last', label: 'Last month' }, { id: '30d', label: '30 days' }, { id: '90d', label: '90 days' }]} />
        <Segmented label="Group by" value={group} onChange={setGroup} options={[{ id: 'workspace', label: 'Workspace' }, { id: 'provider', label: 'Provider' }, { id: 'day', label: 'Day' }]} />
      </div>
      <ErrorBanner error={q.error} />
      <Section title={q.data ? `${fmtUsd(q.data.totalUsd)} total` : 'Loading…'} subtitle={q.data ? `${fmtNum(rows.reduce((s, x) => s + x.calls, 0))} AI calls · ${new Date(q.data.from).toLocaleDateString()} – ${new Date(q.data.to).toLocaleDateString()}` : undefined}>
        {!q.data ? <Skeleton className="h-64 w-full" /> : rows.length === 0 ? <p className="py-8 text-center text-sm text-fg-3">No AI usage in this period.</p> : group === 'day' ? (
          <LineChart label="AI cost per day (USD)" days={rows.map((x) => x.key)} series={[{ key: 'cost', name: 'AI cost (USD)', color: 'var(--s1)', values: rows.map((x) => x.costUsd) }]} />
        ) : (
          <ol className="space-y-2">
            {rows.map((x) => (
              <li key={x.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)_auto]">
                {group === 'workspace' ? <Link href={`/admin/workspaces/${x.key}`} className="truncate text-sm font-medium hover:underline">{x.label}</Link> : <span className="truncate text-sm font-medium">{x.label}</span>}
                <span className="col-span-2 row-start-2 h-2 overflow-hidden rounded-full bg-surface-3 sm:col-span-1 sm:row-start-auto" aria-hidden><span className="block h-full rounded-full bg-[var(--s1)]" style={{ width: `${Math.max(1, (x.costUsd / max) * 100)}%` }} /></span>
                <span className="text-right font-mono text-sm">{fmtUsd(x.costUsd)} <span className="text-xs text-fg-3">· {fmtNum(x.calls)}</span></span>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </>
  );
}
