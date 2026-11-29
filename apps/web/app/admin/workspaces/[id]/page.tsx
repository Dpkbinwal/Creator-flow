'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AuditTable } from '../../../../components/admin-audit';
import { DataTable, KV, Meter, PlanBadge, Section, SeverityBadge, WsStatusBadge } from '../../../../components/admin';
import { RUN_COLUMNS } from '../../../../components/admin-runs';
import { LineChart } from '../../../../components/analytics';
import { confirmDialog } from '../../../../components/confirm';
import { Dialog } from '../../../../components/dialog';
import { Icon } from '../../../../components/icons';
import { Avatar, cx, fmtAgo, Segmented } from '../../../../components/list-kit';
import { Badge, Button, ErrorBanner, Field, Input, PageHeader, Select, Skeleton, Textarea } from '../../../../components/ui';
import { api, ApiError, fmtMoney, IN_STATE_NAME, PLAN_IDS, setCsrf } from '../../../../lib/api';
import {
  fmtDate, fmtDateTime, PLAN_NAME, usePlatform, usePlatformAction,
  type LimitOverrides, type PlatformWorkspaceDetail,
} from '../../../../lib/platform';
import { useMe } from '../../../../lib/session';

/** Dollars always with cents, so a column never mixes "$249" with "$0.00". */
const usd = (n: number) => fmtMoney(n, 'USD');

type Tab = 'overview' | 'members' | 'runs' | 'billing' | 'audit' | 'manage';

export default function WorkspaceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: me } = useMe();
  const [tab, setTab] = useState<Tab>('overview');
  const [supportOpen, setSupportOpen] = useState(false);
  const d = usePlatform<PlatformWorkspaceDetail>(`/workspaces/${id}`);
  const superadmin = me?.platformRole === 'superadmin';
  const reactivate = usePlatformAction('POST', `/platform/workspaces/${id}/reactivate`);
  const [suspendMode, setSuspendMode] = useState<'suspend' | 'delete' | null>(null);

  if (d.isLoading) return <div className="space-y-4"><Skeleton className="h-16 w-1/2" /><Skeleton className="h-[400px] w-full rounded-card" /></div>;
  if (!d.data) return <ErrorBanner error={d.error ?? new Error('Workspace not found.')} />;
  const w = d.data;
  const ws = w.workspace;

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Workspaces', href: '/admin/workspaces' }, { label: ws.name }]}
        title={ws.name}
        subtitle={<span className="flex flex-wrap items-center gap-2"><WsStatusBadge status={ws.status} /><PlanBadge planId={w.subscription?.planId ?? null} status={w.subscription?.status} />{w.staffTags.map((t) => <span key={t} className="rounded-full bg-surface-3 px-2 py-0.5 text-xs text-fg-2">{t}</span>)}<span className="text-sm text-fg-3">Created {fmtDate(ws.createdAt)} via {ws.createdVia}</span></span>}
        actions={<>
          {ws.status !== 'deleted' && <Button variant="secondary" onClick={() => setSupportOpen(true)}><Icon name="eye" className="h-4 w-4" />View as support</Button>}
          {superadmin && ws.status === 'active' && <Button variant="danger" onClick={() => setSuspendMode('suspend')}><Icon name="lock" className="h-4 w-4" />Suspend</Button>}
          {superadmin && ws.status !== 'active' && !ws.purgedAt && (
            <Button variant="ok" disabled={reactivate.isPending} onClick={async () => { if (await confirmDialog({ title: ws.status === 'deleted' ? `Restore ${ws.name}?` : `Reactivate ${ws.name}?`, body: 'Its members can sign in and work again; scheduled posts resume (missed slots ask a person).', confirmLabel: ws.status === 'deleted' ? 'Restore' : 'Reactivate', icon: 'check' })) reactivate.mutate(undefined); }}>
              {ws.status === 'deleted' ? 'Restore' : 'Reactivate'}
            </Button>
          )}
        </>}
      />
      {ws.status !== 'active' && (
        <div className="mb-4 flex items-start gap-2 rounded-ctl border border-line bg-bad-soft px-3 py-2.5 text-sm text-bad">
          <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{ws.status === 'deleted' ? 'Deleted' : 'Suspended'} {fmtDateTime(ws.suspendedAt)}{ws.suspendReason ? `: ${ws.suspendReason}` : ''}. {ws.purgedAt ? `Data permanently erased on ${fmtDate(ws.purgedAt)}; only billing records and the audit log remain.` : ws.status === 'deleted' ? `Restorable until ${fmtDate(ws.purgeAt)}, when its data is erased for good.` : 'Members cannot open it; publishing is paused.'}</span>
        </div>
      )}
      <ErrorBanner error={reactivate.error} />
      <div className="mb-5 overflow-x-auto">
        <Segmented label="Section" value={tab} onChange={setTab} options={[
          { id: 'overview', label: 'Overview' }, { id: 'members', label: 'Members', count: w.members.filter((m) => !m.deactivated).length }, { id: 'runs', label: 'Runs', count: w.counts.runs },
          { id: 'billing', label: 'Billing', count: w.invoices.length }, { id: 'audit', label: 'Audit' }, ...(superadmin ? [{ id: 'manage' as const, label: 'Manage' }] : []),
        ]} />
      </div>

      {tab === 'overview' && <OverviewTab w={w} superadmin={superadmin} />}
      {tab === 'members' && <MembersTab w={w} />}
      {tab === 'runs' && <Section title="Recent runs" subtitle={`${w.counts.runs} runs in total`} actions={<Link href={`/admin/runs?workspaceId=${ws.id}`} className="text-sm font-medium text-accent hover:underline">All runs</Link>}>
        <DataTable label="Runs" rows={w.runs} columns={RUN_COLUMNS} rowKey={(r) => r.id} empty="No runs yet." />
      </Section>}
      {tab === 'billing' && <BillingTab w={w} superadmin={superadmin} />}
      {tab === 'audit' && <Section title="Audit log" subtitle="The 50 most recent entries in this workspace, including CreatorFlow staff actions"><AuditTable rows={w.audit} showWorkspace={false} /></Section>}
      {tab === 'manage' && superadmin && <ManageTab w={w} onDelete={() => setSuspendMode('delete')} />}

      <SupportDialog open={supportOpen} onClose={() => setSupportOpen(false)} workspaceId={ws.id} name={ws.name} />
      <ReasonDialog mode={suspendMode} onClose={() => setSuspendMode(null)} workspaceId={ws.id} name={ws.name} />
    </>
  );
}

function OverviewTab({ w, superadmin }: { w: PlatformWorkspaceDetail; superadmin: boolean }) {
  const owner = w.members.find((m) => m.role === 'owner' && !m.deactivated);
  const spend = w.aiDaily.reduce((s, x) => s + x.costUsd, 0);
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        <Section title="Plan usage" subtitle={w.subscription ? `Period ${fmtDate(w.subscription.periodStart)} – ${fmtDate(w.subscription.periodEnd)}` : 'Billing not opened yet (trial starts on first visit)'}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Meter label="Videos this period" used={w.usage.videos} limit={w.limits.videos} />
            <Meter label="Clients" used={w.usage.clients} limit={w.limits.clients} />
            <Meter label="Social accounts" used={w.usage.socialAccounts} limit={w.limits.socialAccounts} />
            <Meter label="Seats" used={w.usage.seats} limit={w.limits.seats} />
          </div>
          {w.workspace.limitOverrides && Object.keys(w.workspace.limitOverrides).length > 0 && <p className="mt-3 text-xs text-fg-3"><Badge tone="warn">Overrides</Badge> Some limits differ from the plan (see Manage).</p>}
        </Section>
        <Section title="AI cost, last 30 days" subtitle={`${usd(spend)} · cap ${usd(w.workspace.aiMonthlyCap)} / month, ${usd(w.workspace.aiRunCap)} / run`}>
          <LineChart label="AI cost per day (USD)" days={w.aiDaily.map((x) => x.day)} series={[{ key: 'cost', name: 'AI cost (USD)', color: 'var(--s1)', values: w.aiDaily.map((x) => x.costUsd) }]} />
        </Section>
      </div>
      <div className="min-w-0 space-y-4">
        <StaffNotes w={w} superadmin={superadmin} />
        <Section title="Workspace">
          <KV items={[
            ['Owner', owner ? <span>{owner.name}<span className="block text-xs text-fg-3">{owner.email}</span></span> : 'No active owner'],
            ['Members', `${w.members.filter((m) => !m.deactivated).length} active${w.invites.length ? `, ${w.invites.length} invited` : ''}`],
            ['Clients / projects', `${w.counts.clients} / ${w.counts.projects}`],
            ['Runs / videos', `${w.counts.runs} / ${w.counts.mediaVersions}`],
            ['Published posts', String(w.counts.publishedPosts)],
            ['Max parallel runs', w.limits.maxConcurrentRuns ?? '—'],
            ['Timezone', w.workspace.timezone],
            ['Id', <code key="id" className="break-all font-mono text-xs">{w.workspace.id}</code>],
          ]} />
        </Section>
        <Section title="AI spend by provider" subtitle="This month">
          {w.aiByProvider.length === 0 ? <p className="text-sm text-fg-3">No AI calls this month.</p> : (
            <ul className="space-y-1.5 text-sm">{w.aiByProvider.map((p) => <li key={p.providerId} className="flex justify-between gap-2"><span className="truncate">{p.providerId} <span className="text-fg-3">· {p.calls} calls</span></span><span className="font-mono">{usd(p.costUsd)}</span></li>)}</ul>
          )}
        </Section>
        <Section title="Alerts" subtitle="This workspace's alerts">
          {w.alerts.length === 0 ? <p className="text-sm text-fg-3">No alerts.</p> : (
            <ul className="space-y-2">{w.alerts.slice(0, 8).map((a) => <li key={a.id} className="flex items-start gap-2 text-sm"><SeverityBadge severity={a.severity} /><span className={cx('min-w-0 flex-1 truncate', a.resolvedAt && 'text-fg-3 line-through')}>{a.title}</span><span className="shrink-0 text-xs text-fg-3">{fmtAgo(a.lastAt)}</span></li>)}</ul>
          )}
        </Section>
      </div>
    </div>
  );
}

function MembersTab({ w }: { w: PlatformWorkspaceDetail }) {
  return (
    <div className="space-y-4">
      <Section title="Members" subtitle="Roles inside this workspace. Platform actions on a person live on their user page.">
        <ul className="divide-y divide-line">
          {w.members.map((m) => (
            <li key={m.userId}>
              <Link href={`/admin/users/${m.userId}`} className="flex flex-wrap items-center gap-3 py-2.5 hover:bg-surface-2">
                <Avatar name={m.name} round />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{m.name}</span><span className="block truncate text-xs text-fg-3">{m.email}</span></span>
                <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}><span className="capitalize">{m.role}</span></Badge>
                {m.deactivated && <Badge tone="bad">Removed</Badge>}
                <span className="w-28 text-right text-xs text-fg-3">{m.lastActiveAt ? `active ${fmtAgo(m.lastActiveAt)}` : m.lastLoginAt ? `signed in ${fmtAgo(m.lastLoginAt)}` : 'never signed in'}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
      {w.invites.length > 0 && (
        <Section title="Pending invites">
          <ul className="divide-y divide-line text-sm">{w.invites.map((i) => <li key={i.id} className="flex flex-wrap items-center gap-2 py-2"><span className="min-w-0 flex-1 truncate">{i.email}</span><Badge><span className="capitalize">{i.role}</span></Badge>{i.status === 'expired' ? <Badge tone="bad">Expired</Badge> : <span className="text-xs text-fg-3">until {fmtDateTime(i.expiresAt)}</span>}</li>)}</ul>
        </Section>
      )}
    </div>
  );
}

function BillingTab({ w, superadmin }: { w: PlatformWorkspaceDetail; superadmin: boolean }) {
  const s = w.subscription;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
      <div className="min-w-0 space-y-4">
      <Section title="Subscription">
        {!s ? <p className="text-sm text-fg-3">No subscription yet: the trial starts the first time someone opens Billing.</p> : (
          <KV items={[
            ['Plan', <PlanBadge key="p" planId={s.planId} status={s.status} />],
            ['Period', `${fmtDate(s.periodStart)} – ${fmtDate(s.periodEnd)}`],
            ['Price', s.price === null ? 'Custom (contact sales)' : <span key="pr">{fmtMoney(s.price, s.currency)} / {s.interval === 'year' ? 'year' : 'month'}{s.customPrice !== null ? <span className="ml-2"><Badge tone="accent">Negotiated</Badge></span> : s.catalogPrice !== null && s.price !== s.catalogPrice ? <span className="block text-xs text-fg-3">Catalog is now {fmtMoney(s.catalogPrice, s.currency)}; applies at renewal</span> : null}</span>],
            ['Currency', <span key="cur">{s.currency}{s.scheduledInterval ? <span className="block text-xs text-fg-3">Switches to {s.scheduledInterval === 'year' ? 'yearly' : 'monthly'} at renewal</span> : null}</span>],
            ['Account credit', s.creditBalance > 0 ? fmtMoney(s.creditBalance, s.currency) : 'None'],
            ['Coupon', s.coupon ? <span key="cp"><span className="font-mono">{s.coupon.code}</span> · {s.coupon.summary}{s.coupon.periodsLeft !== null ? ` (${s.coupon.periodsLeft} left)` : ''}</span> : 'None'],
            ['Trial ends', fmtDate(s.trialEndsAt)],
            ['Renewal', s.cancelAtPeriodEnd ? 'Cancels at period end' : 'Renews automatically'],
            ['Card', s.paymentMethod ?? 'None on file'],
          ]} />
        )}
      </Section>
        <Section title="Billing details" subtitle="Who invoices are made out to">
          {!w.billingProfile ? <p className="text-sm text-fg-3">Not set: billed in USD, no GST.</p> : (
            <KV items={[
              ['Legal name', w.billingProfile.legalName],
              ['Country', w.billingProfile.country === 'IN' ? `India · ${IN_STATE_NAME[w.billingProfile.state ?? ''] ?? '—'}` : w.billingProfile.country],
              ['GSTIN', w.billingProfile.gstin ? <span key="g" className="font-mono">{w.billingProfile.gstin}</span> : '—'],
              ['Billing e-mail', w.billingProfile.email ?? '—'],
              ['Currency', `${w.billingProfile.currency}${w.billingProfile.currency === 'INR' ? ' + GST' : ''}`],
            ]} />
          )}
        </Section>
        {superadmin && s && <CouponBox workspaceId={w.workspace.id} coupon={s.coupon} />}
        {superadmin && s && <CreditBox workspaceId={w.workspace.id} balance={s.creditBalance} currency={s.currency} />}
      </div>
      <div className="min-w-0 space-y-4">
      <Section title="Invoices">
        {w.invoices.length === 0 ? <p className="text-sm text-fg-3">No invoices yet.</p> : (
          <ul className="divide-y divide-line text-sm">
            {w.invoices.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="font-mono text-xs">{i.number}</span>
                <span className="min-w-0 flex-1 text-fg-2">{PLAN_NAME[i.planId] ?? i.planId} · {fmtDate(i.issuedAt)}</span>
                <Badge tone={i.status === 'paid' ? 'ok' : i.status === 'void' || i.status === 'refunded' ? 'neutral' : 'bad'}><span className="capitalize">{i.status}</span></Badge>
                <span className="w-24 text-right font-mono">{fmtMoney(i.totalUsd, i.currency)}</span>
                {superadmin && <InvoiceActions inv={i} />}
                {(i.refundedTotal > 0 || i.creditApplied > 0 || i.staffNote || (i.status === 'failed' && i.failureReason)) && (
                  <span className="w-full text-xs text-fg-3">
                    {i.creditApplied > 0 && <>Credit used {fmtMoney(i.creditApplied, i.currency)}. </>}
                    {i.refundedTotal > 0 && <>Refunded / credited {fmtMoney(i.refundedTotal, i.currency)}. </>}
                    {i.staffNote && <>Note: {i.staffNote}. </>}
                    {i.status === 'failed' && i.failureReason}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {w.creditNotes.length > 0 && (
        <Section title="Credit notes" subtitle="Refunds and account credit">
          <ul className="divide-y divide-line text-sm">{w.creditNotes.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="font-mono text-xs">{c.number}</span>
              <span className="min-w-0 flex-1 text-fg-2">{c.kind === 'refund' ? (c.refundMethod === 'provider' ? 'Refund via provider' : 'Refund by bank') : 'Credit'} on {c.invoiceNumber} · {fmtDate(c.createdAt)} · {c.reason}
                {c.refundError && <span className="block text-xs text-bad">{c.refundError}</span>}
                {c.providerRefundId && <span className="block font-mono text-[11px] text-fg-3">{c.providerRefundId}</span>}
              </span>
              {c.refundStatus && <Badge tone={c.refundStatus === 'processed' ? 'ok' : c.refundStatus === 'failed' ? 'bad' : 'warn'}><span className="capitalize">{c.refundStatus === 'requested' ? 'Sending' : c.refundStatus}</span></Badge>}
              <span className="w-24 text-right font-mono">{fmtMoney(c.total, c.currency)}</span>
            </li>
          ))}</ul>
        </Section>
      )}
      </div>
    </div>
  );
}

/** Super admin: mark paid (bank transfer), void, refund or credit, resend. */
function InvoiceActions({ inv }: { inv: PlatformWorkspaceDetail['invoices'][number] }) {
  const [mode, setMode] = useState<'paid' | 'void' | 'refund' | 'credit' | null>(null);
  const [text, setText] = useState('');
  const [amount, setAmount] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [method, setMethod] = useState<'provider' | 'manual'>(inv.providerRefundable ? 'provider' : 'manual');
  const markPaid = usePlatformAction<{ reference: string }>('POST', `/platform/invoices/${inv.id}/mark-paid`);
  const voidIt = usePlatformAction<{ reason: string }>('POST', `/platform/invoices/${inv.id}/void`);
  const note = usePlatformAction<{ kind: 'refund' | 'credit'; amount: number; reason: string; method?: 'provider' | 'manual' }>('POST', `/platform/invoices/${inv.id}/credit-note`);
  const resend = usePlatformAction<undefined, { sentTo: string[]; status: string }>('POST', `/platform/invoices/${inv.id}/resend`);
  const unpaid = inv.status === 'open' || inv.status === 'failed';
  const left = Math.round((inv.totalUsd - inv.refundedTotal) * 100) / 100;
  const open = (m: typeof mode) => { setMode(m); setText(''); setMethod(inv.providerRefundable ? 'provider' : 'manual'); setAmount(m === 'refund' || m === 'credit' ? String(left) : ''); markPaid.reset(); voidIt.reset(); note.reset(); };
  const act = mode === 'paid' ? markPaid : mode === 'void' ? voidIt : note;
  const fe = act.error instanceof ApiError ? act.error.fieldErrors() : {};
  const submit = () => {
    const done = { onSuccess: () => setMode(null) };
    if (mode === 'paid') markPaid.mutate({ reference: text.trim() }, done);
    else if (mode === 'void') voidIt.mutate({ reason: text.trim() }, done);
    else if (mode) note.mutate({ kind: mode, amount: Number(amount), reason: text.trim(), ...(mode === 'refund' ? { method } : {}) }, done);
  };
  const title = mode === 'paid' ? `Mark ${inv.number} as paid` : mode === 'void' ? `Void ${inv.number}?` : mode === 'refund' ? `Refund ${inv.number}` : `Credit from ${inv.number}`;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {unpaid && <Button variant="ghost" className="!h-7 !px-2 !text-xs" onClick={() => open('paid')}>Mark paid</Button>}
      {unpaid && <Button variant="ghost" className="!h-7 !px-2 !text-xs" onClick={() => open('void')}>Void</Button>}
      {inv.status === 'paid' && left > 0 && <Button variant="ghost" className="!h-7 !px-2 !text-xs" onClick={() => open('refund')}>Refund</Button>}
      {inv.status === 'paid' && left > 0 && <Button variant="ghost" className="!h-7 !px-2 !text-xs" onClick={() => open('credit')}>Credit</Button>}
      <Button variant="ghost" className="!h-7 !px-2 !text-xs" disabled={resend.isPending} onClick={() => resend.mutate(undefined, { onSuccess: (r) => setSent(`${r.status === 'sent' ? 'Sent' : r.status === 'simulated' ? 'Recorded (e-mail not configured)' : 'Failed'} to ${r.sentTo.join(', ')}`) })}>Resend</Button>
      {sent && <span className="text-xs text-fg-3">{sent}</span>}
      {resend.error && <span className="text-xs text-bad">{(resend.error as Error).message}</span>}
      <Dialog open={!!mode} onClose={() => setMode(null)} title={title}
        footer={<><Button variant="secondary" onClick={() => setMode(null)}>Cancel</Button><Button variant={mode === 'void' ? 'danger' : 'primary'} disabled={act.isPending || text.trim().length < 2} onClick={submit}>{act.isPending ? 'Saving…' : mode === 'paid' ? 'Mark paid' : mode === 'void' ? 'Void invoice' : mode === 'refund' ? (method === 'provider' ? 'Refund now' : 'Record refund') : 'Add credit'}</Button></>}>
        <div className="space-y-4">
          <p className="text-sm text-fg-2">
            {mode === 'paid' && `The customer paid ${fmtMoney(inv.totalUsd, inv.currency)} outside the app. The invoice becomes paid and a past-due workspace is active again.`}
            {mode === 'void' && 'The invoice is no longer due. Any account credit used on it goes back to the customer.'}
            {mode === 'refund' && (method === 'provider'
              ? 'Sends the money back to the card, UPI or bank account that paid, through the payment provider, and issues a credit note with its share of the GST. Razorpay refunds usually reach the customer in 5–7 working days.'
              : 'Records money you already returned by bank and issues a credit note with its share of the GST. Nothing is sent.')}
            {mode === 'credit' && 'Issues a credit note and adds the amount to the account credit, used up by the next charges.'}
          </p>
          {mode === 'refund' && (
            <fieldset className="space-y-1.5 text-sm">
              <legend className="mb-1 font-medium">How the money goes back</legend>
              <label className={cx('flex items-start gap-2', !inv.providerRefundable && 'opacity-60')}>
                <input type="radio" name={`m-${inv.id}`} className="mt-0.5" disabled={!inv.providerRefundable} checked={method === 'provider'} onChange={() => setMethod('provider')} />
                <span>Refund through the payment provider{!inv.providerRefundable && <span className="block text-xs text-fg-3">Not possible: this invoice was paid {inv.staffNote ? 'by bank transfer' : 'another way'}.</span>}</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" name={`m-${inv.id}`} className="mt-0.5" checked={method === 'manual'} onChange={() => setMethod('manual')} />
                <span>I already returned it by bank (record only)</span>
              </label>
            </fieldset>
          )}
          {(mode === 'refund' || mode === 'credit') && (
            <Field label={`Amount incl. GST (${inv.currency})`} error={fe.amount} hint={`Up to ${fmtMoney(left, inv.currency)}`}><Input type="number" min={0.01} step="0.01" max={left} value={amount} onChange={(e) => setAmount(e.target.value)} className="w-40" /></Field>
          )}
          <Field label={mode === 'paid' ? 'Payment reference' : 'Reason'} error={fe.reference ?? fe.reason} hint={mode === 'paid' ? 'e.g. NEFT UTR 1234567890' : 'Shown on the credit note / kept in the audit log'}>
            <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={300} autoFocus />
          </Field>
          {!Object.keys(fe).length && <ErrorBanner error={act.error} />}
        </div>
      </Dialog>
    </span>
  );
}

/** Super admin: goodwill credit (or a correction) on the account, without an invoice. */
function CreditBox({ workspaceId, balance, currency }: { workspaceId: string; balance: number; currency: 'USD' | 'INR' }) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const add = usePlatformAction<{ amount: number; reason: string }>('POST', `/platform/workspaces/${workspaceId}/credit`);
  const fe = add.error instanceof ApiError ? add.error.fieldErrors() : {};
  return (
    <Section title="Account credit" subtitle={`${fmtMoney(balance, currency)} now. Used up by the next charges, after GST.`}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate({ amount: Number(amount), reason: reason.trim() }, { onSuccess: () => { setAmount(''); setReason(''); } }); }}>
        <Field label={`Amount (${currency})`} error={fe.amount}><Input type="number" step="0.01" placeholder="500, or -200 to correct" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-48" /></Field>
        <Field label="Reason" error={fe.reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Goodwill: outage on 12 Nov" className="w-56" /></Field>
        <Button type="submit" disabled={!amount || reason.trim().length < 3 || add.isPending}>{add.isPending ? 'Saving…' : 'Apply'}</Button>
      </form>
      {!Object.keys(fe).length && <div className="mt-2"><ErrorBanner error={add.error} /></div>}
    </Section>
  );
}

/** Notes and tags only CreatorFlow staff see. Any staff member writes notes; tags are super admin. */
function StaffNotes({ w, superadmin }: { w: PlatformWorkspaceDetail; superadmin: boolean }) {
  const { data: me } = useMe();
  const [body, setBody] = useState('');
  const [tags, setTags] = useState(w.staffTags.join(', '));
  useEffect(() => setTags(w.staffTags.join(', ')), [w.staffTags]);
  const add = usePlatformAction<{ body: string }>('POST', `/platform/workspaces/${w.workspace.id}/notes`);
  const pin = usePlatformAction<{ id: string; pinned: boolean }>('PATCH', (v) => `/platform/workspaces/${w.workspace.id}/notes/${v.id}`, (v) => ({ pinned: v.pinned }));
  const del = usePlatformAction<string>('DELETE', (id) => `/platform/workspaces/${w.workspace.id}/notes/${id}`, () => undefined);
  const saveTags = usePlatformAction<{ tags: string[] }>('PUT', `/platform/workspaces/${w.workspace.id}/tags`);
  return (
    <Section title="Staff notes" subtitle="Only CreatorFlow staff see these">
      {superadmin && (
        <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); saveTags.mutate({ tags: tags.split(',').map((t) => t.trim()).filter(Boolean) }); }}>
          <Field label="Tags" hint="Comma separated, e.g. pilot, vip, at-risk"><Input value={tags} onChange={(e) => setTags(e.target.value)} className="w-56" /></Field>
          <Button type="submit" variant="secondary" disabled={saveTags.isPending}>Save tags</Button>
        </form>
      )}
      <ErrorBanner error={saveTags.error ?? add.error ?? pin.error ?? del.error} />
      <form className="mb-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate({ body: body.trim() }, { onSuccess: () => setBody('') }); }}>
        <Textarea rows={2} aria-label="New note" placeholder="What should the next person know about this customer?" value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} />
        <Button type="submit" className="self-start" disabled={!body.trim() || add.isPending}>{add.isPending ? 'Adding…' : 'Add note'}</Button>
      </form>
      {w.notes.length === 0 ? <p className="text-sm text-fg-3">No notes yet.</p> : (
        <ul className="space-y-2">{w.notes.map((n) => (
          <li key={n.id} className={cx('rounded-ctl border px-3 py-2 text-sm', n.pinned ? 'border-accent/40 bg-accent-soft' : 'border-line')}>
            <p className="whitespace-pre-wrap">{n.body}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-3">
              {n.authorName ?? 'Someone'} · {fmtAgo(n.createdAt)}
              <button type="button" className="underline-offset-2 hover:underline" onClick={() => pin.mutate({ id: n.id, pinned: !n.pinned })}>{n.pinned ? 'Unpin' : 'Pin'}</button>
              {(superadmin || n.authorId === me?.id) && <button type="button" className="text-bad underline-offset-2 hover:underline" onClick={async () => { if (await confirmDialog({ title: 'Delete this note?', body: 'It is removed for everyone on the staff.', confirmLabel: 'Delete', icon: 'trash' })) del.mutate(n.id); }}>Delete</button>}
            </p>
          </li>
        ))}</ul>
      )}
    </Section>
  );
}

/** Super admin: give this workspace a discount code, or take it off. */
function CouponBox({ workspaceId, coupon }: { workspaceId: string; coupon: { code: string; summary: string; periodsLeft: number | null } | null }) {
  const [code, setCode] = useState('');
  const apply = usePlatformAction<{ code: string }>('POST', `/platform/workspaces/${workspaceId}/coupon`);
  const remove = usePlatformAction<undefined>('DELETE', `/platform/workspaces/${workspaceId}/coupon`);
  return (
    <Section title="Discount" subtitle="A code discounts this workspace's next plan charges (first checkout or renewals)">
      {coupon ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="min-w-0 flex-1"><b className="font-mono font-medium">{coupon.code}</b> · {coupon.summary}{coupon.periodsLeft !== null ? ` · ${coupon.periodsLeft} charge${coupon.periodsLeft === 1 ? '' : 's'} left` : ''}</span>
          <Button variant="secondary" disabled={remove.isPending} onClick={async () => { if (await confirmDialog({ title: `Remove ${coupon.code}?`, body: 'Future charges are full price. The code stays used for this workspace.', confirmLabel: 'Remove', icon: 'x' })) remove.mutate(undefined); }}>Remove</Button>
        </div>
      ) : (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); apply.mutate({ code: code.trim().toUpperCase() }, { onSuccess: () => setCode('') }); }}>
          <Field label="Coupon code"><Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. PILOT50" className="w-44 font-mono uppercase" /></Field>
          <Button type="submit" disabled={!code.trim() || apply.isPending}>{apply.isPending ? 'Applying…' : 'Give code'}</Button>
        </form>
      )}
      <div className="mt-2"><ErrorBanner error={apply.error ?? remove.error} /></div>
    </Section>
  );
}

// ───────── manage (super admin) ─────────

type LimitKey = 'videos' | 'clients' | 'socialAccounts' | 'seats';
type Mode = 'plan' | 'custom' | 'unlimited';
const LIMIT_LABEL: Record<LimitKey, string> = { videos: 'Videos per period', clients: 'Clients', socialAccounts: 'Social accounts', seats: 'Seats (members)' };

function ManageTab({ w, onDelete }: { w: PlatformWorkspaceDetail; onDelete: () => void }) {
  const o = (w.workspace.limitOverrides ?? {}) as LimitOverrides;
  const init = () => ({
    name: w.workspace.name,
    planId: w.subscription?.planId ?? 'agency',
    status: w.subscription?.status ?? 'trialing',
    trialEndsAt: w.subscription?.trialEndsAt?.slice(0, 10) ?? '',
    aiMonthlyCap: String(w.workspace.aiMonthlyCap),
    aiRunCap: String(w.workspace.aiRunCap),
    limits: Object.fromEntries((Object.keys(LIMIT_LABEL) as LimitKey[]).map((k) => [k, { mode: (k in o ? (o[k] === null ? 'unlimited' : 'custom') : 'plan') as Mode, value: o[k] != null ? String(o[k]) : '' }])) as Record<LimitKey, { mode: Mode; value: string }>,
    maxConcurrentRuns: o.maxConcurrentRuns ? String(o.maxConcurrentRuns) : '',
    customPrice: w.subscription?.customPrice != null ? String(w.subscription.customPrice) : '',
  });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [w]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = usePlatformAction<object>('PATCH', `/platform/workspaces/${w.workspace.id}`);
  const [saved, setSaved] = useState(false);
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const overrides: Record<string, number | null> = {};
    for (const k of Object.keys(LIMIT_LABEL) as LimitKey[]) {
      const l = f.limits[k];
      if (l.mode === 'unlimited') overrides[k] = null;
      else if (l.mode === 'custom' && l.value !== '') overrides[k] = Number(l.value);
    }
    if (f.maxConcurrentRuns) overrides.maxConcurrentRuns = Number(f.maxConcurrentRuns);
    const body: Record<string, unknown> = {
      name: f.name.trim(), aiMonthlyCap: Number(f.aiMonthlyCap), aiRunCap: Number(f.aiRunCap),
      limitOverrides: Object.keys(overrides).length ? overrides : null,
    };
    if (f.planId !== w.subscription?.planId || f.status !== w.subscription?.status) { body.planId = f.planId; body.subscriptionStatus = f.status; }
    const custom = f.customPrice.trim() === '' ? null : Number(f.customPrice);
    if (custom !== (w.subscription?.customPrice ?? null)) body.customPrice = custom;
    if (f.status === 'trialing' && f.trialEndsAt && f.trialEndsAt !== w.subscription?.trialEndsAt?.slice(0, 10)) body.trialEndsAt = new Date(`${f.trialEndsAt}T23:59:59Z`).toISOString();
    setSaved(false);
    save.mutate(body, { onSuccess: () => setSaved(true) });
  }

  return (
    <form onSubmit={submit} className="grid gap-4 xl:grid-cols-2">
      <Section title="Plan and trial" subtitle="Changes apply now, without payment (sales deals, comps, fixes). Logged in the customer's audit log.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Plan"><Select value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value as typeof f.planId })}>{PLAN_IDS.map((p) => <option key={p} value={p}>{PLAN_NAME[p]}</option>)}</Select></Field>
          <Field label="Subscription state"><Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as typeof f.status })}>
            <option value="trialing">Trial</option><option value="active">Paid / active</option><option value="past_due">Past due</option><option value="canceled">Canceled</option>
          </Select></Field>
          {f.status === 'trialing' && <Field label="Trial ends" hint="UTC end of day"><Input type="date" value={f.trialEndsAt} onChange={(e) => setF({ ...f, trialEndsAt: e.target.value })} /></Field>}
          <Field label={`Negotiated price (${w.subscription?.currency ?? 'USD'} / ${w.subscription?.interval === 'year' ? 'year' : 'month'})`} error={fe.customPrice} hint={`Blank = catalog price${w.subscription?.catalogPrice != null ? ` (${fmtMoney(w.subscription.catalogPrice, w.subscription.currency)})` : ''}. Applies from the next charge; kept at renewal; dropped on a plan or period change.`}>
            <Input type="number" min={0} step="0.01" placeholder="Catalog price" value={f.customPrice} onChange={(e) => setF({ ...f, customPrice: e.target.value })} />
          </Field>
        </div>
      </Section>
      <Section title="Workspace" subtitle="Name and AI spend caps">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <span className="hidden sm:block" />
          <Field label="AI cap per month (USD)" error={fe.aiMonthlyCap}><Input type="number" min={0} step="1" value={f.aiMonthlyCap} onChange={(e) => setF({ ...f, aiMonthlyCap: e.target.value })} /></Field>
          <Field label="AI cap per run (USD)" error={fe.aiRunCap}><Input type="number" min={0} step="0.5" value={f.aiRunCap} onChange={(e) => setF({ ...f, aiRunCap: e.target.value })} /></Field>
        </div>
      </Section>
      <Section title="Limit overrides" subtitle={`Plan defaults come from ${PLAN_NAME[w.subscription?.planId ?? 'agency']}. Override only what this customer negotiated.`} className="xl:col-span-2">
        <div className="grid gap-3 md:grid-cols-2">
          {(Object.keys(LIMIT_LABEL) as LimitKey[]).map((k) => {
            const l = f.limits[k];
            const set = (p: Partial<typeof l>) => setF({ ...f, limits: { ...f.limits, [k]: { ...l, ...p } } });
            return (
              <div key={k} className="flex flex-wrap items-end gap-2 rounded-ctl border border-line p-3">
                <Field label={LIMIT_LABEL[k]}><Select value={l.mode} onChange={(e) => set({ mode: e.target.value as Mode })} className="w-40">
                  <option value="plan">Plan default</option><option value="custom">Custom</option><option value="unlimited">Unlimited</option>
                </Select></Field>
                {l.mode === 'custom' && <Input aria-label={`${LIMIT_LABEL[k]} limit`} type="number" min={0} className="w-28" value={l.value} onChange={(e) => set({ value: e.target.value })} />}
                <span className="pb-2 text-xs text-fg-3">now {w.limits[k] ?? '∞'}</span>
              </div>
            );
          })}
          <div className="flex flex-wrap items-end gap-2 rounded-ctl border border-line p-3">
            <Field label="Parallel runs" hint="Blank = plan default"><Input type="number" min={1} max={100} className="w-28" value={f.maxConcurrentRuns} onChange={(e) => setF({ ...f, maxConcurrentRuns: e.target.value })} /></Field>
            <span className="pb-2 text-xs text-fg-3">now {w.limits.maxConcurrentRuns ?? '—'}</span>
          </div>
        </div>
      </Section>
      <div className="flex flex-wrap items-center gap-3 xl:col-span-2">
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>
        <Button type="button" variant="ghost" onClick={() => setF(init())}>Reset</Button>
        {saved && <span className="flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}
        <span className="flex-1" />
        {w.workspace.status !== 'deleted' && <Button type="button" variant="danger" onClick={onDelete}><Icon name="trash" className="h-4 w-4" />Delete workspace</Button>}
      </div>
      {!Object.keys(fe).length && <div className="xl:col-span-2"><ErrorBanner error={save.error} /></div>}
    </form>
  );
}

function SupportDialog({ open, onClose, workspaceId, name }: { open: boolean; onClose: () => void; workspaceId: string; name: string }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { if (open) { setReason(''); setError(null); } }, [open]);
  async function start() {
    setBusy(true); setError(null);
    try {
      const { data } = await api<{ csrfToken: string }>(`/platform/workspaces/${workspaceId}/impersonate`, { method: 'POST', body: { reason } });
      setCsrf(data.csrfToken);
      window.location.assign('/');
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Dialog open={open} onClose={onClose} title={`View ${name} as support`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={start} disabled={busy || reason.trim().length < 5}>{busy ? 'Opening…' : 'Open read-only view'}</Button></>}>
      <div className="space-y-4">
        <ul className="space-y-1.5 text-sm text-fg-2">
          <li className="flex gap-2"><Icon name="eye" className="mt-0.5 h-4 w-4 shrink-0" />You see the workspace exactly as its owner does, but nothing can be changed.</li>
          <li className="flex gap-2"><Icon name="clock" className="mt-0.5 h-4 w-4 shrink-0" />The view ends by itself after 30 minutes.</li>
          <li className="flex gap-2"><Icon name="history" className="mt-0.5 h-4 w-4 shrink-0" />The start, your name and this reason are written to the customer's audit log.</li>
        </ul>
        <ErrorBanner error={error} />
        <Field label="Reason (shown to the customer)" hint="e.g. Ticket #1234: runs fail at the voice step"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus /></Field>
      </div>
    </Dialog>
  );
}

function ReasonDialog({ mode, onClose, workspaceId, name }: { mode: 'suspend' | 'delete' | null; onClose: () => void; workspaceId: string; name: string }) {
  const [reason, setReason] = useState('');
  const act = usePlatformAction<string>(mode === 'delete' ? 'DELETE' : 'POST', mode === 'delete' ? `/platform/workspaces/${workspaceId}` : `/platform/workspaces/${workspaceId}/suspend`, (r) => ({ reason: r }));
  useEffect(() => { if (mode) { setReason(''); act.reset(); } }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const del = mode === 'delete';
  return (
    <Dialog open={!!mode} onClose={onClose} title={del ? `Delete ${name}?` : `Suspend ${name}?`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" disabled={act.isPending || reason.trim().length < 3} onClick={() => act.mutate(reason.trim(), { onSuccess: onClose })}>{act.isPending ? 'Working…' : del ? 'Delete workspace' : 'Suspend workspace'}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-fg-2">
          {del
            ? 'Members lose access straight away and the workspace disappears from their switcher. Its data is kept for 30 days and can be restored from here until then.'
            : 'Everyone is signed out of this workspace now and cannot open it until you reactivate it. Nothing is deleted; scheduled posts wait.'}
        </p>
        <ErrorBanner error={act.error} />
        <Field label="Reason" hint={del ? 'Recorded in the audit log.' : 'Shown to the members on the suspended screen.'}><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus /></Field>
      </div>
    </Dialog>
  );
}
