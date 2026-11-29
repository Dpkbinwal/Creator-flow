'use client';
// Admin → Plans & pricing (Phase 1): the live plan catalog and the trial. Prices, overage, limits, feature bullets and
// visibility per plan; the trial length and plan. A new price is charged to new buyers at once and to existing
// subscribers at their next renewal (or never, when the plan is grandfathered). Every change is audited.
import { useEffect, useState } from 'react';
import { Section } from '../../../components/admin';
import { confirmDialog } from '../../../components/confirm';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import { cx, fmtAgo } from '../../../components/list-kit';
import { Badge, Button, ErrorBanner, Field, Input, PageHeader, Select, Skeleton, Textarea } from '../../../components/ui';
import { ApiError, fmtMoney, IN_STATES, type AdminPlanRow, type AdminPlansView, type PlanDef } from '../../../lib/api';
import { usePlatform, usePlatformAction } from '../../../lib/platform';
import { useMe } from '../../../lib/session';

/** Dollars always with cents, so a column never mixes "$249" with "$0.00". */
const usd = (n: number) => fmtMoney(n, 'USD');

const TRIAL_PLANS = ['starter', 'creator', 'agency', 'enterprise'] as const;
const limit = (n: number | null) => (n === null ? 'Unlimited' : n.toLocaleString('en-US'));

export default function PlansPage() {
  const { data: me } = useMe();
  const superadmin = me?.platformRole === 'superadmin';
  const q = usePlatform<AdminPlansView>('/plans');
  const [editing, setEditing] = useState<AdminPlanRow | null>(null);
  const d = q.data;
  return (
    <>
      <PageHeader title="Plans & pricing" subtitle="What each plan costs and includes, in US dollars and Indian rupees, monthly and yearly. New prices apply to new buyers now and to existing customers at their next renewal." />
      <ErrorBanner error={q.error} />
      {!d ? <Skeleton className="h-[420px] w-full rounded-card" /> : (
        <div className="space-y-4">
          <div className="grid gap-4 xl:grid-cols-2">
            <TrialSettings view={d} canEdit={superadmin} />
            <TaxSettings view={d} canEdit={superadmin} />
          </div>
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {d.plans.map((r) => <PlanCard key={r.plan.id} row={r} canEdit={superadmin} onEdit={() => setEditing(r)} />)}
          </div>
        </div>
      )}
      <EditPlanDialog row={editing} onClose={() => setEditing(null)} />
    </>
  );
}

function TrialSettings({ view, canEdit }: { view: AdminPlansView; canEdit: boolean }) {
  const [days, setDays] = useState(String(view.settings.trialDays));
  const [plan, setPlan] = useState(view.settings.trialPlan);
  useEffect(() => { setDays(String(view.settings.trialDays)); setPlan(view.settings.trialPlan); }, [view.settings.trialDays, view.settings.trialPlan]);
  const save = usePlatformAction<object>('PUT', '/platform/billing-settings');
  const [saved, setSaved] = useState(false);
  const dirty = days !== String(view.settings.trialDays) || plan !== view.settings.trialPlan;
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const name = (id: string) => view.plans.find((p) => p.plan.id === id)?.plan.name ?? id;
  return (
    <Section title="Free trial" subtitle="Every new workspace starts on this trial. Changes apply to sign-ups from now on; running trials keep their end date.">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); setSaved(false); save.mutate({ trialDays: Number(days), trialPlan: plan }, { onSuccess: () => setSaved(true) }); }}>
        <Field label="Trial length (days)" error={fe.trialDays}><Input type="number" min={1} max={90} className="w-32" value={days} disabled={!canEdit} onChange={(e) => setDays(e.target.value)} /></Field>
        <Field label="Trial plan" error={fe.trialPlan}>
          <Select className="w-48" value={plan} disabled={!canEdit} onChange={(e) => setPlan(e.target.value as typeof plan)}>
            {TRIAL_PLANS.map((p) => <option key={p} value={p}>{name(p)}</option>)}
          </Select>
        </Field>
        {canEdit && <Button type="submit" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save trial'}</Button>}
        {saved && !dirty && <span className="flex items-center gap-1.5 pb-2 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}
      </form>
      {!Object.keys(fe).length && <div className="mt-3"><ErrorBanner error={save.error} /></div>}
    </Section>
  );
}

function TaxSettings({ view, canEdit }: { view: AdminPlansView; canEdit: boolean }) {
  const st = view.settings;
  const init = () => ({ gstRatePct: String(st.gstRatePct), sellerLegalName: st.sellerLegalName ?? '', sellerGstin: st.sellerGstin ?? '', sellerState: st.sellerState ?? '', sellerAddress: st.sellerAddress ?? '', reportingInrPerUsd: st.reportingInrPerUsd === null ? '' : String(st.reportingInrPerUsd) });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [st.gstRatePct, st.sellerLegalName, st.sellerGstin, st.sellerState, st.sellerAddress, st.reportingInrPerUsd]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = usePlatformAction<object>('PUT', '/platform/billing-settings');
  const [saved, setSaved] = useState(false);
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const set = (x: Partial<typeof f>) => { setF({ ...f, ...x }); setSaved(false); };
  return (
    <Section title="Tax & invoicing" subtitle="GST on invoices to Indian customers: CGST + SGST in your state, IGST elsewhere. Customers outside India pay no GST.">
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault(); setSaved(false);
        save.mutate({ gstRatePct: Number(f.gstRatePct), sellerLegalName: f.sellerLegalName.trim() || null, sellerGstin: f.sellerGstin.trim().toUpperCase() || null, sellerState: f.sellerState || null, sellerAddress: f.sellerAddress.trim() || null, reportingInrPerUsd: f.reportingInrPerUsd ? Number(f.reportingInrPerUsd) : null }, { onSuccess: () => setSaved(true) });
      }}>
        <Field label="Your legal name (seller)" error={fe.sellerLegalName}><Input value={f.sellerLegalName} disabled={!canEdit} onChange={(e) => set({ sellerLegalName: e.target.value })} placeholder="CreatorFlow Technologies Pvt Ltd" /></Field>
        <Field label="GST rate (%)" error={fe.gstRatePct}><Input type="number" min={0} max={28} step="0.5" value={f.gstRatePct} disabled={!canEdit} onChange={(e) => set({ gstRatePct: e.target.value })} className="w-28" /></Field>
        <Field label="Your GSTIN" error={fe.sellerGstin}><Input value={f.sellerGstin} disabled={!canEdit} onChange={(e) => set({ sellerGstin: e.target.value })} maxLength={15} className="font-mono uppercase" placeholder="29ABCDE1234F1Z5" /></Field>
        <Field label="Your state" error={fe.sellerState} hint="Same state as the buyer → CGST + SGST">
          <Select value={f.sellerState} disabled={!canEdit} onChange={(e) => set({ sellerState: e.target.value })}>
            <option value="">Not set (always IGST)</option>
            {IN_STATES.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}
          </Select>
        </Field>
        <Field label="Reporting rate (₹ per $)" error={fe.reportingInrPerUsd} hint="Reports only (Revenue → profit). Never used to charge."><Input type="number" min={1} step="0.01" value={f.reportingInrPerUsd} disabled={!canEdit} onChange={(e) => set({ reportingInrPerUsd: e.target.value })} className="w-32" placeholder="e.g. 84" /></Field>
        <div className="sm:col-span-2"><Field label="Registered address" error={fe.sellerAddress}><Textarea rows={2} value={f.sellerAddress} disabled={!canEdit} onChange={(e) => set({ sellerAddress: e.target.value })} /></Field></div>
        {canEdit && <div className="flex items-center gap-3 sm:col-span-2"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save tax settings'}</Button>{saved && <span className="flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}</div>}
      </form>
      {!Object.keys(fe).length && <div className="mt-3"><ErrorBanner error={save.error} /></div>}
      {!st.sellerLegalName && <p className="mt-3 text-xs text-warn">Without your legal name and GSTIN, invoices to Indian customers show GST but not who charged it. Fill these in before going live.</p>}
    </Section>
  );
}

function PlanCard({ row: r, canEdit, onEdit }: { row: AdminPlanRow; canEdit: boolean; onEdit: () => void }) {
  const p = r.plan;
  const priceChanged = r.changed.includes('priceUsd');
  const subs = r.subscribers.active + r.subscribers.pastDue;
  return (
    <article className={cx('flex min-w-0 flex-col rounded-card border bg-surface p-4 sm:p-5', p.hidden ? 'border-dashed border-line-2' : 'border-line')} data-plan={p.id}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-md font-semibold tracking-tight">{p.name}
            {p.hidden && <Badge tone="warn">Hidden</Badge>}
            {p.grandfather && <Badge tone="info">Grandfathered</Badge>}
            {r.changed.length > 0 && <Badge tone="accent">Edited</Badge>}
          </h2>
          <p className="mt-1">
            <span className="font-mono text-[28px] font-semibold leading-9 tracking-tight">{p.priceUsd === null ? 'Custom' : usd(p.priceUsd)}</span>
            {p.priceUsd !== null && <span className="text-sm text-fg-3"> / month</span>}
          </p>
          {p.priceInr !== null && <p className="font-mono text-sm text-fg-2">{fmtMoney(p.priceInr, 'INR')} <span className="font-sans text-fg-3">/ month + GST</span></p>}
          {p.yearlyPriceUsd !== null && p.yearlyPriceInr !== null
            ? <p className="text-xs text-fg-3">Yearly {usd(p.yearlyPriceUsd)} · {fmtMoney(p.yearlyPriceInr, 'INR')}</p>
            : p.id !== 'free' && p.id !== 'enterprise' && <p className="text-xs text-fg-3">Monthly only</p>}
          {priceChanged && <p className="text-xs text-fg-3">Default {r.defaults.priceUsd === null ? 'custom' : usd(r.defaults.priceUsd)}</p>}
        </div>
        {canEdit && <Button variant="secondary" onClick={onEdit}><Icon name="pen" className="h-4 w-4" />Edit</Button>}
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-fg-3">Videos / month</dt><dd className="text-right font-mono">{limit(p.videos)}</dd>
        <dt className="text-fg-3">Overage</dt><dd className="text-right font-mono">{p.overageUsd === null ? 'None' : `${usd(p.overageUsd)} · ${p.overageInr === null ? '—' : fmtMoney(p.overageInr, 'INR')}`}</dd>
        <dt className="text-fg-3">Clients</dt><dd className="text-right font-mono">{limit(p.clients)}</dd>
        <dt className="text-fg-3">Social accounts</dt><dd className="text-right font-mono">{limit(p.socialAccounts)}</dd>
        <dt className="text-fg-3">Seats</dt><dd className="text-right font-mono">{limit(p.seats)}</dd>
        <dt className="text-fg-3">Parallel runs</dt><dd className="text-right font-mono">{p.maxConcurrentRuns}</dd>
        <dt className="text-fg-3">Videos / client / day</dt><dd className="text-right font-mono">{p.videosPerClientPerDay}</dd>
      </dl>
      <ul className="mt-3 space-y-1 text-sm text-fg-2">{p.features.map((f) => <li key={f} className="flex gap-2"><Icon name="check" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />{f}</li>)}</ul>
      <div className="mt-auto border-t border-line pt-3 text-xs text-fg-3">
        <p><b className="font-medium text-fg-2">{subs}</b> paying · <b className="font-medium text-fg-2">{r.subscribers.trialing}</b> on trial{r.customPriced ? <> · <b className="font-medium text-fg-2">{r.customPriced}</b> negotiated</> : null}</p>
        {r.onOldPrice > 0 && <p className="mt-1 text-warn">{r.onOldPrice} still on an older price: {p.grandfather ? 'they keep it (grandfathered)' : 'they move to this price at their next renewal'}.</p>}
        {r.updatedAt && <p className="mt-1">Edited {fmtAgo(r.updatedAt)}{r.updatedBy ? ` by ${r.updatedBy}` : ''}</p>}
      </div>
    </article>
  );
}

type Form = { name: string; priceUsd: string; priceInr: string; yearlyPriceUsd: string; yearlyPriceInr: string; overageUsd: string; overageInr: string; videos: string; clients: string; socialAccounts: string; seats: string; maxConcurrentRuns: string; videosPerClientPerDay: string; features: string; hidden: boolean; grandfather: boolean };
const toForm = (p: PlanDef): Form => ({
  name: p.name, priceUsd: p.priceUsd === null ? '' : String(p.priceUsd), overageUsd: p.overageUsd === null ? '' : String(p.overageUsd),
  priceInr: p.priceInr === null ? '' : String(p.priceInr), yearlyPriceUsd: p.yearlyPriceUsd === null ? '' : String(p.yearlyPriceUsd),
  yearlyPriceInr: p.yearlyPriceInr === null ? '' : String(p.yearlyPriceInr), overageInr: p.overageInr === null ? '' : String(p.overageInr),
  videos: p.videos === null ? '' : String(p.videos), clients: p.clients === null ? '' : String(p.clients), socialAccounts: p.socialAccounts === null ? '' : String(p.socialAccounts), seats: p.seats === null ? '' : String(p.seats),
  maxConcurrentRuns: String(p.maxConcurrentRuns), videosPerClientPerDay: String(p.videosPerClientPerDay), features: p.features.join('\n'), hidden: !!p.hidden, grandfather: !!p.grandfather,
});
const num = (v: string) => (v.trim() === '' ? null : Number(v));

function EditPlanDialog({ row, onClose }: { row: AdminPlanRow | null; onClose: () => void }) {
  const [f, setF] = useState<Form | null>(null);
  const id = row?.plan.id ?? 'free';
  const save = usePlatformAction<object>('PUT', `/platform/plans/${id}`);
  const reset = usePlatformAction<undefined>('DELETE', `/platform/plans/${id}`);
  useEffect(() => { if (row) { setF(toForm(row.plan)); save.reset(); reset.reset(); } }, [row]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!row || !f) return null;
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const set = (p: Partial<Form>) => setF({ ...f, ...p });
  const free = id === 'free';
  const priceMoves = num(f.priceUsd) !== row.plan.priceUsd || num(f.priceInr) !== row.plan.priceInr || num(f.yearlyPriceUsd) !== row.plan.yearlyPriceUsd || num(f.yearlyPriceInr) !== row.plan.yearlyPriceInr;
  const affected = row.subscribers.active + row.subscribers.pastDue - row.customPriced;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (priceMoves && affected > 0 && !f!.grandfather && !(await confirmDialog({
      title: `Change the ${row!.plan.name} price?`,
      body: `New buyers pay the new price from now (${f!.priceUsd ? usd(Number(f!.priceUsd)) : 'custom'}${f!.priceInr ? ` · ${fmtMoney(Number(f!.priceInr), 'INR')}` : ''} a month). ${affected} paying workspace${affected === 1 ? '' : 's'} move${affected === 1 ? 's' : ''} to it at their next renewal. Negotiated prices are not changed.`,
      confirmLabel: 'Change price', icon: 'card',
    }))) return;
    save.mutate({
      name: f!.name.trim(), priceUsd: num(f!.priceUsd), overageUsd: num(f!.overageUsd),
      priceInr: num(f!.priceInr), yearlyPriceUsd: num(f!.yearlyPriceUsd), yearlyPriceInr: num(f!.yearlyPriceInr), overageInr: num(f!.overageInr),
      videos: num(f!.videos), clients: num(f!.clients), socialAccounts: num(f!.socialAccounts), seats: num(f!.seats),
      maxConcurrentRuns: Number(f!.maxConcurrentRuns), videosPerClientPerDay: Number(f!.videosPerClientPerDay),
      features: f!.features.split('\n').map((x) => x.trim()).filter(Boolean), hidden: f!.hidden, grandfather: f!.grandfather,
    }, { onSuccess: onClose });
  }
  async function toDefaults() {
    if (await confirmDialog({ title: `Reset ${row!.plan.name} to its defaults?`, body: 'Price, limits, features and visibility go back to the built-in values. Existing customers move at their next renewal.', confirmLabel: 'Reset', icon: 'history' })) reset.mutate(undefined, { onSuccess: onClose });
  }
  const limitField = (k: 'videos' | 'clients' | 'socialAccounts' | 'seats', label: string) => (
    <Field label={label} error={fe[k]} hint="Blank = unlimited"><Input type="number" min={0} placeholder="Unlimited" value={f[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<Form>)} /></Field>
  );

  return (
    <Dialog open={!!row} onClose={onClose} title={`Edit ${row.plan.name}`}
      footer={<>
        {row.changed.length > 0 && <Button type="button" variant="ghost" disabled={reset.isPending} onClick={toDefaults}>Reset to defaults</Button>}
        <span className="flex-1" />
        <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" form="plan-form" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save plan'}</Button>
      </>}>
      <form id="plan-form" onSubmit={submit} className="space-y-4">
        {!Object.keys(fe).length && <ErrorBanner error={save.error ?? reset.error} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={fe.name}><Input value={f.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Price (USD / month)" error={fe.priceUsd} hint={free ? 'Free is always $0' : id === 'enterprise' ? 'Blank = custom (contact sales)' : 'Charged at checkout and renewal'}>
            <Input type="number" min={0} step="0.01" disabled={free} placeholder={id === 'enterprise' ? 'Custom' : ''} value={f.priceUsd} onChange={(e) => set({ priceUsd: e.target.value })} />
          </Field>
          <Field label="Price (INR / month, before GST)" error={fe.priceInr} hint={free ? 'Free is always ₹0' : id === 'enterprise' ? 'Blank = custom' : 'Charged to customers in India'}>
            <Input type="number" min={0} step="1" disabled={free} placeholder={id === 'enterprise' ? 'Custom' : ''} value={f.priceInr} onChange={(e) => set({ priceInr: e.target.value })} />
          </Field>
          <Field label="Overage (INR per extra video)" error={fe.overageInr} hint="Blank = no overage billing"><Input type="number" min={0} step="1" placeholder="None" value={f.overageInr} onChange={(e) => set({ overageInr: e.target.value })} /></Field>
          {!free && <Field label="Yearly price (USD)" error={fe.yearlyPriceUsd} hint="Blank = no yearly billing"><Input type="number" min={0} step="0.01" placeholder="Monthly only" value={f.yearlyPriceUsd} onChange={(e) => set({ yearlyPriceUsd: e.target.value })} /></Field>}
          {!free && <Field label="Yearly price (INR, before GST)" error={fe.yearlyPriceInr} hint="Set both yearly prices, or neither"><Input type="number" min={0} step="1" placeholder="Monthly only" value={f.yearlyPriceInr} onChange={(e) => set({ yearlyPriceInr: e.target.value })} /></Field>}
          <Field label="Videos per month" error={fe.videos} hint="Blank = unlimited"><Input type="number" min={0} placeholder="Unlimited" value={f.videos} onChange={(e) => set({ videos: e.target.value })} /></Field>
          <Field label="Overage (USD per extra video)" error={fe.overageUsd} hint="Blank = no overage billing"><Input type="number" min={0} step="0.01" placeholder="None" value={f.overageUsd} onChange={(e) => set({ overageUsd: e.target.value })} /></Field>
          {limitField('clients', 'Clients')}
          {limitField('socialAccounts', 'Social accounts')}
          {limitField('seats', 'Seats (members)')}
          <Field label="Parallel runs" error={fe.maxConcurrentRuns}><Input type="number" min={1} max={100} value={f.maxConcurrentRuns} onChange={(e) => set({ maxConcurrentRuns: e.target.value })} /></Field>
          <Field label="Videos per client per day" error={fe.videosPerClientPerDay} hint="0–6"><Input type="number" min={0} max={6} value={f.videosPerClientPerDay} onChange={(e) => set({ videosPerClientPerDay: e.target.value })} /></Field>
        </div>
        <Field label="Feature bullets" error={fe.features} hint="One per line, up to 8. Shown on the customer's Billing page."><Textarea rows={4} value={f.features} onChange={(e) => set({ features: e.target.value })} /></Field>
        <div className="space-y-2 rounded-ctl border border-line p-3 text-sm">
          <label className="flex items-start gap-2.5">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent)]" checked={f.grandfather} onChange={(e) => set({ grandfather: e.target.checked })} />
            <span><b className="font-medium">Grandfather existing customers</b><span className="block text-xs text-fg-3">Workspaces already paying keep their current price at renewal. New buyers pay the new price.</span></span>
          </label>
          <label className={cx('flex items-start gap-2.5', free && 'opacity-60')}>
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent)]" disabled={free} checked={f.hidden} onChange={(e) => set({ hidden: e.target.checked })} />
            <span><b className="font-medium">Hide from new buyers</b><span className="block text-xs text-fg-3">Not offered on Billing or in upgrade hints. Current subscribers keep it until they change plan.</span></span>
          </label>
        </div>
        {priceMoves && affected > 0 && (
          <p className="flex items-start gap-2 rounded-ctl bg-warn-soft px-3 py-2 text-sm text-fg"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
            {f.grandfather ? `${affected} paying workspace${affected === 1 ? '' : 's'} keep their current price (grandfathered).` : `${affected} paying workspace${affected === 1 ? '' : 's'} move to the new price at their next renewal.`}
          </p>
        )}
      </form>
    </Dialog>
  );
}
