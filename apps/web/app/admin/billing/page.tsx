'use client';
import Link from 'next/link';
import { Section } from '../../../components/admin';
import { fmtIn, StatTile } from '../../../components/list-kit';
import { Badge, ErrorBanner, PageHeader, Skeleton } from '../../../components/ui';
import { fmtMoney } from '../../../lib/api';
import { fmtDate, PLAN_NAME, usePlatform, type PlatformBillingView } from '../../../lib/platform';

/** Dollars always with cents, so a column never mixes "$249" with "$0.00". */
const usd = (n: number) => fmtMoney(n, 'USD');

export default function PlatformBillingPage() {
  const q = usePlatform<PlatformBillingView>('/billing');
  const d = q.data;
  const paying = d?.byPlan.reduce((s, p) => s + p.active, 0) ?? 0;
  const trialing = d?.byPlan.reduce((s, p) => s + p.trialing, 0) ?? 0;
  return (
    <>
      <PageHeader title="Billing" subtitle="Revenue across all customers, per currency (US dollars and Indian rupees are never added together; yearly plans count 1/12 a month). Prices and codes live in Plans & pricing and Coupons." />
      <ErrorBanner error={q.error} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {!d ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[76px] rounded-card" />) : <>
          <StatTile icon="card" label="MRR" value={usd(d.mrrUsd)} hint={`${fmtMoney(d.mrrInr, 'INR')} from INR plans · ARR ${usd(d.arrUsd)} + ${fmtMoney(d.arrInr, 'INR')}`} tone="ok" />
          <StatTile icon="users" label="Paying workspaces" value={paying} hint={`${d.byPlan.reduce((s, p) => s + p.yearly, 0)} yearly · ${d.coupons.inUse} with a coupon`} />
          <StatTile icon="clock" label="On trial" value={trialing} hint={`${d.trialsEnding.length} end within 14 days`} tone="accent" />
          <StatTile icon="alert" label="Past due" value={d.pastDue.length} hint={d.pastDue.length ? `${d.pastDue.length} with unpaid invoices` : 'All paid'} tone={d.pastDue.length ? 'bad' : 'ok'} />
        </>}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Section title="Plans" subtitle="Workspaces per plan and state">
          {!d ? <Skeleton className="h-40 w-full" /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs uppercase tracking-[0.04em] text-fg-3"><tr><th className="py-2 text-left font-medium">Plan</th><th className="py-2 text-right font-medium">Paid</th><th className="py-2 text-right font-medium">Trial</th><th className="py-2 text-right font-medium">Past due</th><th className="py-2 text-right font-medium">MRR (USD)</th><th className="py-2 text-right font-medium">MRR (INR)</th></tr></thead>
                <tbody className="divide-y divide-line">{d.byPlan.map((p) => (
                  <tr key={p.planId}><td className="py-2">{PLAN_NAME[p.planId]}</td><td className="py-2 text-right font-mono">{p.active}</td><td className="py-2 text-right font-mono">{p.trialing}</td><td className="py-2 text-right font-mono">{p.pastDue}</td><td className="py-2 text-right font-mono">{usd(p.mrrUsd)}</td><td className="py-2 text-right font-mono">{fmtMoney(p.mrrInr, 'INR')}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Section>
        <Section title="Past due" subtitle="Unpaid renewals; nothing is blocked during the grace period">
          {!d ? <Skeleton className="h-32 w-full" /> : d.pastDue.length === 0 ? <p className="text-sm text-fg-3">Nobody is past due.</p> : (
            <ul className="divide-y divide-line text-sm">{d.pastDue.map((p) => (
              <li key={p.workspaceId}><Link href={`/admin/workspaces/${p.workspaceId}`} className="flex items-center gap-3 py-2 hover:bg-surface-2"><span className="min-w-0 flex-1 truncate font-medium">{p.name}</span><span className="text-fg-3">{PLAN_NAME[p.planId]} · since {fmtDate(p.since)}</span><span className="font-mono">{fmtMoney(p.openUsd, p.currency)}</span></Link></li>
            ))}</ul>
          )}
        </Section>
        <Section title="Trials ending soon" subtitle="Within 14 days: a good moment to reach out">
          {!d ? <Skeleton className="h-32 w-full" /> : d.trialsEnding.length === 0 ? <p className="text-sm text-fg-3">No trials end in the next 14 days.</p> : (
            <ul className="divide-y divide-line text-sm">{d.trialsEnding.map((t) => (
              <li key={t.workspaceId}><Link href={`/admin/workspaces/${t.workspaceId}`} className="flex items-center gap-3 py-2 hover:bg-surface-2"><span className="min-w-0 flex-1 truncate font-medium">{t.name}</span><span className="text-fg-3">{PLAN_NAME[t.planId]}</span><span className="whitespace-nowrap">{fmtIn(t.trialEndsAt)}</span></Link></li>
            ))}</ul>
          )}
        </Section>
        <Section title="Recent invoices" subtitle="Last 50, all customers">
          {!d ? <Skeleton className="h-32 w-full" /> : d.invoices.length === 0 ? <p className="text-sm text-fg-3">No invoices yet.</p> : (
            <ul className="max-h-[420px] divide-y divide-line overflow-y-auto text-sm">{d.invoices.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="font-mono text-xs">{i.number}</span>
                <Link href={`/admin/workspaces/${i.workspaceId}`} className="min-w-0 flex-1 truncate hover:underline">{i.workspaceName}</Link>
                <Badge tone={i.status === 'paid' ? 'ok' : i.status === 'void' ? 'neutral' : 'bad'}><span className="capitalize">{i.status}</span></Badge>
                <span className="w-24 text-right font-mono">{fmtMoney(i.totalUsd, i.currency)}</span>
              </li>
            ))}</ul>
          )}
        </Section>
      </div>
    </>
  );
}
