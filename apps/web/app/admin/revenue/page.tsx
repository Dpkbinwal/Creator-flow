'use client';
// Admin → Revenue (Plans & pricing, Phase 3): money collected by month in each currency (USD and INR are never added
// together), refunds and account credit given back, new and lapsed paying customers, and profit per customer
// (revenue against AI cost). INR revenue is converted for profit only when a reporting rate is set (Plans & pricing → Tax).
import Link from 'next/link';
import { useState } from 'react';
import { Section } from '../../../components/admin';
import { LineChart } from '../../../components/analytics';
import { cx, StatTile } from '../../../components/list-kit';
import { ErrorBanner, PageHeader, Select, Skeleton } from '../../../components/ui';
import { fmtMoney } from '../../../lib/api';
import { PLAN_NAME, usePlatform } from '../../../lib/platform';
import type { PlatformProfitView, PlatformRevenueView } from '@cf/shared';

/** Dollars always with cents, so a column never mixes "$249" with "$0.00". */
const usd = (n: number) => fmtMoney(n, 'USD');

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });

export default function RevenuePage() {
  const [months, setMonths] = useState(12);
  const [days, setDays] = useState(30);
  const rev = usePlatform<PlatformRevenueView>(`/revenue?months=${months}`);
  const profit = usePlatform<PlatformProfitView>(`/profit?days=${days}`);
  const r = rev.data;
  const p = profit.data;
  const last = r?.months.at(-1);
  const prev = r?.months.at(-2);
  return (
    <>
      <PageHeader title="Revenue" subtitle="Money collected by month in each currency, what was given back, who started or stopped paying, and which customers make or lose money." />
      <ErrorBanner error={rev.error ?? profit.error} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {!r || !last ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[76px] rounded-card" />) : <>
          <StatTile icon="card" tone="ok" label="MRR" value={usd(r.mrr.usd)} hint={`+ ${fmtMoney(r.mrr.inr, 'INR')} from INR plans`} />
          <StatTile icon="chart" tone="accent" label="Collected this month (net)" value={usd(last.usd.net)} hint={`+ ${fmtMoney(last.inr.net, 'INR')}${prev ? ` · last month ${usd(prev.usd.net)}` : ''}`} />
          <StatTile icon="users" tone="ok" label="New paying this month" value={last.newPaying} hint={`${r.months.reduce((t, m) => t + m.newPaying, 0)} in ${months} months`} />
          <StatTile icon="alert" tone={last.lapsed ? 'warn' : 'ok'} label="Stopped paying this month" value={last.lapsed} hint={`${r.months.reduce((t, m) => t + m.lapsed, 0)} in ${months} months`} />
        </>}
      </div>

      <Section title="Collected per month" subtitle="Paid invoices by month issued, minus credit notes by month made" actions={
        <Select aria-label="Months" value={String(months)} onChange={(e) => setMonths(Number(e.target.value))} className="h-9 w-auto">
          {[6, 12, 24].map((m) => <option key={m} value={m}>Last {m} months</option>)}
        </Select>
      }>
        {!r ? <Skeleton className="h-64 w-full" /> : (
          <div className="space-y-4">
            <LineChart label="Net collected per month" days={r.months.map((m) => m.month)} fmtLabel={monthLabel} series={[
              { key: 'usd', name: 'USD', color: 'var(--s1)', values: r.months.map((m) => m.usd.net) },
              ...(r.months.some((m) => m.inr.net) && r.fx ? [{ key: 'inr', name: `INR in USD (₹${r.fx}/$)`, color: 'var(--s2)', values: r.months.map((m) => Math.round((m.inr.net / r.fx!) * 100) / 100) }] : []),
            ]} />
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="text-xs uppercase tracking-[0.04em] text-fg-3"><tr>
                  <th className="py-2 text-left font-medium">Month</th><th className="py-2 text-right font-medium">USD invoiced</th><th className="py-2 text-right font-medium">USD back</th><th className="py-2 text-right font-medium">USD net</th>
                  <th className="py-2 text-right font-medium">INR invoiced</th><th className="py-2 text-right font-medium">INR back</th><th className="py-2 text-right font-medium">INR net</th><th className="py-2 text-right font-medium">New</th><th className="py-2 text-right font-medium">Lapsed</th>
                </tr></thead>
                <tbody className="divide-y divide-line">{[...r.months].reverse().map((m) => (
                  <tr key={m.month}>
                    <td className="py-2">{monthLabel(m.month)}</td>
                    <td className="py-2 text-right font-mono">{usd(m.usd.invoiced)}</td>
                    <td className="py-2 text-right font-mono text-fg-2">{usd(m.usd.refunded + m.usd.credited)}</td>
                    <td className="py-2 text-right font-mono font-medium">{usd(m.usd.net)}</td>
                    <td className="py-2 text-right font-mono">{fmtMoney(m.inr.invoiced, 'INR')}</td>
                    <td className="py-2 text-right font-mono text-fg-2">{fmtMoney(m.inr.refunded + m.inr.credited, 'INR')}</td>
                    <td className="py-2 text-right font-mono font-medium">{fmtMoney(m.inr.net, 'INR')}</td>
                    <td className="py-2 text-right font-mono">{m.newPaying}</td>
                    <td className={cx('py-2 text-right font-mono', m.lapsed > 0 && 'text-warn')}>{m.lapsed}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        )}
      </Section>

      <div className="mt-4">
        <Section title="Profit per customer" subtitle="Revenue (net of refunds) against AI cost, least profitable first" actions={
          <Select aria-label="Window" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="h-9 w-auto">
            {[30, 90, 365].map((d) => <option key={d} value={d}>Last {d} days</option>)}
          </Select>
        }>
          {!p ? <Skeleton className="h-48 w-full" /> : (
            <>
              <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span>Revenue <b className="font-mono">{usd(p.totals.revenueUsd)}</b>{p.totals.revenueInr ? <> + <b className="font-mono">{fmtMoney(p.totals.revenueInr, 'INR')}</b></> : null}</span>
                <span>AI cost <b className="font-mono">{usd(p.totals.aiCostUsd)}</b></span>
                <span>Profit <b className="font-mono">{p.totals.profitUsd === null ? '—' : usd(p.totals.profitUsd)}</b></span>
              </div>
              {!p.fx && p.totals.revenueInr > 0 && <p className="mb-3 rounded-ctl bg-warn-soft px-3 py-2 text-sm">Set a reporting rate (₹ per $) in <Link href="/admin/plans" className="underline underline-offset-2">Plans & pricing → Tax & invoicing</Link> to see profit for customers who pay in rupees.</p>}
              {p.rows.length === 0 ? <p className="py-6 text-center text-sm text-fg-3">No revenue or AI cost in this window.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] text-sm">
                    <thead className="text-xs uppercase tracking-[0.04em] text-fg-3"><tr>
                      <th className="py-2 text-left font-medium">Workspace</th><th className="py-2 text-left font-medium">Plan</th><th className="py-2 text-right font-medium">Revenue</th>
                      <th className="py-2 text-right font-medium">AI cost</th><th className="py-2 text-right font-medium">Profit</th><th className="py-2 text-right font-medium">Margin</th><th className="py-2 text-right font-medium">Videos</th>
                    </tr></thead>
                    <tbody className="divide-y divide-line">{p.rows.map((x) => (
                      <tr key={x.workspaceId} data-ws={x.workspaceId}>
                        <td className="py-2"><Link href={`/admin/workspaces/${x.workspaceId}`} className="font-medium hover:underline">{x.name}</Link></td>
                        <td className="py-2 text-fg-2">{x.planId ? PLAN_NAME[x.planId] : '—'}</td>
                        <td className="py-2 text-right font-mono">{fmtMoney(x.revenue, x.currency)}</td>
                        <td className="py-2 text-right font-mono">{usd(x.aiCostUsd)}</td>
                        <td className={cx('py-2 text-right font-mono font-medium', x.profitUsd !== null && x.profitUsd < 0 && 'text-bad')}>{x.profitUsd === null ? '—' : usd(x.profitUsd)}</td>
                        <td className="py-2 text-right font-mono">{x.marginPct === null ? '—' : `${x.marginPct}%`}</td>
                        <td className="py-2 text-right font-mono">{x.videos}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </Section>
      </div>
    </>
  );
}
