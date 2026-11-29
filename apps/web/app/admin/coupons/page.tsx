'use client';
// Admin → Coupons (Plans & pricing, Phase 2): discount codes for checkout. A code takes a % or a fixed amount (in both
// USD and INR) off plan charges, never overage, for a number of charges or forever; it can be limited to plans, to
// monthly or yearly billing, to a number of uses and to a date. Each workspace can use a code once. Staff can switch a
// code off or change its limits; the discount itself never changes once created (invoices reference it).
import { useState } from 'react';
import { Section } from '../../../components/admin';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import { cx, fmtAgo, StatTile } from '../../../components/list-kit';
import { Badge, Button, ErrorBanner, Field, Input, PageHeader, Select, Skeleton } from '../../../components/ui';
import { ApiError, type CouponView } from '../../../lib/api';
import { fmtDate, PLAN_NAME, usePlatform, usePlatformAction } from '../../../lib/platform';
import { useMe } from '../../../lib/session';

const PAID = ['starter', 'creator', 'agency'] as const;

function state(c: CouponView): { label: string; tone: 'ok' | 'warn' | 'neutral' | 'bad' } {
  if (!c.active) return { label: 'Off', tone: 'neutral' };
  if (c.expiresAt && Date.parse(c.expiresAt) <= Date.now()) return { label: 'Expired', tone: 'warn' };
  if (c.maxRedemptions !== null && c.redemptions >= c.maxRedemptions) return { label: 'Used up', tone: 'warn' };
  return { label: 'Active', tone: 'ok' };
}

export default function CouponsPage() {
  const { data: me } = useMe();
  const superadmin = me?.platformRole === 'superadmin';
  const q = usePlatform<CouponView[]>('/coupons');
  const [creating, setCreating] = useState(false);
  const toggle = usePlatformAction<{ id: string; active: boolean }>('PATCH', (v) => `/platform/coupons/${v.id}`, (v) => ({ active: v.active }));
  const rows = q.data ?? [];
  const live = rows.filter((c) => state(c).label === 'Active');
  return (
    <>
      <PageHeader
        title="Coupons"
        subtitle="Discount codes customers enter at checkout, or that you give a workspace from its Billing tab. Codes discount plan charges only, never overage."
        actions={superadmin ? <Button onClick={() => setCreating(true)}><Icon name="plus" className="h-4 w-4" />New coupon</Button> : undefined}
      />
      <ErrorBanner error={q.error ?? toggle.error} />
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        {!q.data ? Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-[76px] rounded-card" />) : <>
          <StatTile icon="check" tone="ok" label="Active codes" value={live.length} hint={`${rows.length} in total`} />
          <StatTile icon="users" tone="accent" label="Times used" value={rows.reduce((t, c) => t + c.redemptions, 0)} hint="Workspaces that redeemed a code" />
          <StatTile icon="card" label="Discounting now" value={rows.reduce((t, c) => t + c.inUse, 0)} hint="Workspaces with a code on their plan" />
        </>}
      </div>
      <Section title="All coupons" subtitle="Newest first">
        {!q.data ? <Skeleton className="h-40 w-full" /> : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-fg-3">No coupons yet.{superadmin ? ' Create one for a launch offer or a pilot customer.' : ''}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="text-xs uppercase tracking-[0.04em] text-fg-3"><tr>
                <th className="py-2 text-left font-medium">Code</th><th className="py-2 text-left font-medium">Discount</th><th className="py-2 text-left font-medium">Applies to</th>
                <th className="py-2 text-right font-medium">Used</th><th className="py-2 text-left font-medium pl-4">Expires</th><th className="py-2 text-left font-medium">State</th><th className="py-2" />
              </tr></thead>
              <tbody className="divide-y divide-line">{rows.map((c) => {
                const st = state(c);
                return (
                  <tr key={c.id} data-coupon={c.code} className={cx(!c.active && 'text-fg-3')}>
                    <td className="py-2.5"><span className="font-mono font-medium">{c.code}</span>{c.description && <span className="block max-w-[14rem] truncate text-xs text-fg-3" title={c.description}>{c.description}</span>}</td>
                    <td className="py-2.5">{c.summary}</td>
                    <td className="py-2.5 text-fg-2">{c.planIds.length ? c.planIds.map((p) => PLAN_NAME[p]).join(', ') : 'All paid plans'}{c.intervals.length === 1 ? ` · ${c.intervals[0] === 'year' ? 'yearly' : 'monthly'} only` : ''}</td>
                    <td className="py-2.5 text-right font-mono">{c.redemptions}{c.maxRedemptions !== null ? ` / ${c.maxRedemptions}` : ''}</td>
                    <td className="py-2.5 pl-4 whitespace-nowrap">{c.expiresAt ? fmtDate(c.expiresAt) : 'Never'}</td>
                    <td className="py-2.5"><Badge tone={st.tone}>{st.label}</Badge></td>
                    <td className="py-2.5 text-right">
                      {superadmin && <Button variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate({ id: c.id, active: !c.active })}>{c.active ? 'Switch off' : 'Switch on'}</Button>}
                      <span className="block text-[11px] text-fg-3">created {fmtAgo(c.createdAt)}</span>
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </Section>
      <CreateCouponDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function CreateCouponDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const blank = { code: '', description: '', kind: 'percent' as 'percent' | 'amount', percentOff: '20', amountOffUsd: '', amountOffInr: '', duration: 'once' as 'once' | 'n' | 'forever', periods: '3', maxRedemptions: '', expiresAt: '', plans: [] as string[], interval: 'any' as 'any' | 'month' | 'year' };
  const [f, setF] = useState(blank);
  const create = usePlatformAction<object>('POST', '/platform/coupons');
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x });
  const close = () => { setF(blank); create.reset(); onClose(); };
  function submit(e: React.FormEvent) {
    e.preventDefault();
    create.mutate({
      code: f.code.trim().toUpperCase(), description: f.description.trim() || null, kind: f.kind,
      ...(f.kind === 'percent' ? { percentOff: Number(f.percentOff) } : { amountOffUsd: Number(f.amountOffUsd), amountOffInr: Number(f.amountOffInr) }),
      durationPeriods: f.duration === 'forever' ? null : f.duration === 'once' ? 1 : Number(f.periods),
      maxRedemptions: f.maxRedemptions ? Number(f.maxRedemptions) : null,
      expiresAt: f.expiresAt ? new Date(`${f.expiresAt}T23:59:59Z`).toISOString() : null,
      planIds: f.plans, intervals: f.interval === 'any' ? [] : [f.interval],
    }, { onSuccess: close });
  }
  return (
    <Dialog open={open} onClose={close} title="New coupon"
      footer={<><Button variant="secondary" onClick={close}>Cancel</Button><Button type="submit" form="coupon-form" disabled={create.isPending || !f.code.trim()}>{create.isPending ? 'Creating…' : 'Create coupon'}</Button></>}>
      <form id="coupon-form" onSubmit={submit} className="space-y-4">
        {!Object.keys(fe).length && <ErrorBanner error={create.error} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Code" error={fe.code} hint="Letters, digits, - and _"><Input value={f.code} onChange={(e) => set({ code: e.target.value })} className="font-mono uppercase" placeholder="LAUNCH20" maxLength={32} autoFocus /></Field>
          <Field label="Note (staff only)" error={fe.description}><Input value={f.description} onChange={(e) => set({ description: e.target.value })} placeholder="Launch week offer" maxLength={200} /></Field>
          <Field label="Discount type"><Select value={f.kind} onChange={(e) => set({ kind: e.target.value as typeof f.kind })}><option value="percent">Percent off</option><option value="amount">Fixed amount off</option></Select></Field>
          {f.kind === 'percent'
            ? <Field label="% off" error={fe.percentOff}><Input type="number" min={1} max={100} value={f.percentOff} onChange={(e) => set({ percentOff: e.target.value })} className="w-28" /></Field>
            : <div className="grid grid-cols-2 gap-2">
                <Field label="USD off" error={fe.amountOffUsd}><Input type="number" min={0.01} step="0.01" value={f.amountOffUsd} onChange={(e) => set({ amountOffUsd: e.target.value })} /></Field>
                <Field label="INR off" error={fe.amountOffInr}><Input type="number" min={1} step="1" value={f.amountOffInr} onChange={(e) => set({ amountOffInr: e.target.value })} /></Field>
              </div>}
          <Field label="How long" error={fe.durationPeriods}>
            <Select value={f.duration} onChange={(e) => set({ duration: e.target.value as typeof f.duration })}><option value="once">First charge only</option><option value="n">A number of charges</option><option value="forever">Every charge (forever)</option></Select>
          </Field>
          {f.duration === 'n' && <Field label="Charges" hint="Months on monthly, years on yearly"><Input type="number" min={1} max={36} value={f.periods} onChange={(e) => set({ periods: e.target.value })} className="w-28" /></Field>}
          <Field label="Billing period"><Select value={f.interval} onChange={(e) => set({ interval: e.target.value as typeof f.interval })}><option value="any">Monthly and yearly</option><option value="month">Monthly only</option><option value="year">Yearly only</option></Select></Field>
          <Field label="Max uses" error={fe.maxRedemptions} hint="Blank = no limit"><Input type="number" min={1} value={f.maxRedemptions} onChange={(e) => set({ maxRedemptions: e.target.value })} className="w-32" /></Field>
          <Field label="Expires" error={fe.expiresAt} hint="Blank = never (UTC end of day)"><Input type="date" value={f.expiresAt} onChange={(e) => set({ expiresAt: e.target.value })} /></Field>
        </div>
        <fieldset className="rounded-ctl border border-line p-3">
          <legend className="px-1 text-sm font-medium">Plans</legend>
          <div className="flex flex-wrap gap-4 text-sm">
            {PAID.map((p) => (
              <label key={p} className="flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={f.plans.includes(p)} onChange={(e) => set({ plans: e.target.checked ? [...f.plans, p] : f.plans.filter((x) => x !== p) })} />{PLAN_NAME[p]}
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-fg-3">None ticked = every paid plan.</p>
        </fieldset>
      </form>
    </Dialog>
  );
}
