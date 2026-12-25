'use client';
// Billing & usage (prototype VIEWS.billing; build guide "billing in 9"). Prototype parity: spend this month, cost per
// video, plan usage, monthly AI spend, usage by category, budgets with editable limits and the plan cards. Beyond it:
// real numbers from the ai_usage ledger, a working (simulated) checkout with test cards, prorated upgrades, downgrades
// and cancellation at renewal, past-due recovery, invoices you can open and print, the next invoice with overage, and
// per-client cost statements with a markup and CSV for rebilling clients.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { BUDGETS_KEY, budgetState } from '../../../components/ai-budget';
import { CreditsPanel } from '../../../components/credits';
import { Dialog } from '../../../components/dialog';
import { AskWhy } from '../../../components/assistant';
import { Icon, type IconName } from '../../../components/icons';
import { Segmented } from '../../../components/list-kit';
import { Badge, Button, Card, Empty, ErrorBanner, Field, Input, PageHeader, Select, Skeleton, Spinner, Textarea } from '../../../components/ui';
import {
  api, ApiError, fmtMoney, IN_STATES, PLAN_IDS, planPrice, PLANS, type BillingInterval, type BillingSummary, type BudgetsView, type InvoiceStatus, type InvoiceView,
  type LimitUsage, type PlanDef, type PlanId, type PutBudgets, type SubscriptionStatus, atLeast } from '../../../lib/api';
import {
  daysLeft, fmtDate, monthName, statementsCsvUrl, usd, usdShort, useBillingLive, useBillingSummary, useCancel, useChangePlan, useCheckout,
  useInvoices, useLimits, useQuote, useResume, useSaveProfile, useStatements,
} from '../../../lib/billing';
import { useMe } from '../../../lib/session';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const STATUS: Record<SubscriptionStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' }> = {
  trialing: { label: 'Trial', tone: 'info' }, active: { label: 'Active', tone: 'ok' }, past_due: { label: 'Past due', tone: 'bad' }, canceled: { label: 'Canceled', tone: 'neutral' },
};
const INVOICE: Record<InvoiceStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  paid: { label: 'Paid', tone: 'ok' }, open: { label: 'Open', tone: 'warn' }, failed: { label: 'Failed', tone: 'bad' }, void: { label: 'Void', tone: 'neutral' }, refunded: { label: 'Refunded', tone: 'neutral' },
};
const CATEGORY: Record<string, string> = {
  text: 'Script and research', image: 'Image generation', video: 'Video generation', speech: 'Voice generation', transcribe: 'Word timings', motion_html: 'Motion graphics', internal: 'Rendering and internal steps',
};

export default function BillingPage() {
  return <Suspense fallback={<Spinner />}><Billing /></Suspense>;
}

function Billing() {
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');
  const summary = useBillingSummary();
  useBillingLive();

  if (!me) return <Spinner />;
  if (!isAdmin) {
    return (
      <>
        <PageHeader title="Billing & usage" crumbs={[{ label: 'Admin' }, { label: 'Billing' }]} />
        <Empty title="Only admins can see billing" body="Ask a workspace admin about the plan, invoices and spend." />
      </>
    );
  }
  const s = summary.data;
  return (
    <div data-testid="billing" data-state={summary.isLoading ? 'loading' : s ? 'ready' : 'error'} className="flex min-w-0 flex-col gap-5">
      <PageHeader
        title="Billing & usage"
        crumbs={[{ label: 'Admin' }, { label: 'Billing' }]}
        subtitle="Your plan, invoices and AI spend: by month, by category and by client."
      />
      <CheckoutResultBanner />
      {summary.error && !s && <ErrorBanner error={summary.error} />}
      {!s && summary.isLoading && <LoadingState />}
      {s && (
        <>
          {s.payments === 'simulated' && (
            <div data-testid="payments-simulated" className="flex gap-2.5 rounded-card border border-line bg-surface-2 px-3.5 py-2.5 text-sm">
              <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-fg-3" />
              <span><b className="font-medium">Simulated payments.</b> Checkout uses test cards (•••• 4242 is charged, •••• 0002 is declined) and no money moves. Plans, invoices and renewals work exactly as they will with a real payment provider.</span>
            </div>
          )}
          {s.provider === 'razorpay' && (
            <div data-testid="payments-razorpay" className="flex gap-2.5 rounded-card border border-line bg-surface-2 px-3.5 py-2.5 text-sm">
              <Icon name="card" className="mt-0.5 h-4 w-4 shrink-0 text-fg-3" />
              <span><b className="font-medium">Payments by Razorpay.</b> Pay by card, UPI or netbanking on Razorpay's secure page. Renewals arrive as an invoice with a pay link; nothing is charged automatically.</span>
            </div>
          )}
          <StatusBanner s={s} />
          <Kpis s={s} />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
            <MonthlySpend s={s} />
            <Categories s={s} />
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <PlanCard s={s} />
            <ClientBudgets />
          </div>
          <CreditsPanel />
          <Statements />
          <Plans s={s} />
          <BillingDetails s={s} />
          <Invoices />
        </>
      )}
    </div>
  );
}

function LoadingState() {
  return (
    <div className="flex flex-col gap-5" aria-busy="true" aria-label="Loading billing">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[108px]" />)}</div>
      <div className="grid gap-5 xl:grid-cols-2"><Skeleton className="h-[260px]" /><Skeleton className="h-[260px]" /></div>
    </div>
  );
}

// ───────────────────────── banners ─────────────────────────

const RESULT: Record<string, { tone: 'ok' | 'bad' | 'neutral'; text: string }> = {
  paid: { tone: 'ok', text: 'Payment received. Your plan is updated.' },
  card_saved: { tone: 'ok', text: 'Card saved. Unpaid invoices were charged with it.' },
  declined: { tone: 'bad', text: 'The card was declined. Nothing was charged and your plan is unchanged.' },
  canceled: { tone: 'neutral', text: 'Checkout canceled. Nothing was charged.' },
  expired: { tone: 'neutral', text: 'That checkout link expired (links work once, for 30 minutes). Start again below.' },
};

/** The provider sends the browser back to /billing?checkout=…; say what happened once, then clean the address. */
function CheckoutResultBanner() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [shown, setShown] = useState<{ key: string; invoice: string | null } | null>(null);
  useEffect(() => {
    const key = params.get('checkout');
    if (!key || !RESULT[key]) return;
    setShown({ key, invoice: params.get('invoice') });
    router.replace(path, { scroll: false });
  }, [params, path, router]);
  if (!shown) return null;
  const r = RESULT[shown.key]!;
  return (
    <div role="status" data-testid="checkout-result" data-result={shown.key}
      className={cx('flex items-start gap-2.5 rounded-card border px-3.5 py-2.5 text-sm', r.tone === 'ok' ? 'border-ok/30 bg-ok-soft' : r.tone === 'bad' ? 'border-bad/30 bg-bad-soft' : 'border-line bg-surface-2')}>
      <Icon name={r.tone === 'ok' ? 'check' : r.tone === 'bad' ? 'alert' : 'info'} className={cx('mt-0.5 h-4 w-4 shrink-0', r.tone === 'ok' ? 'text-ok' : r.tone === 'bad' ? 'text-bad' : 'text-fg-3')} />
      <span className="grow">{r.text}{shown.invoice && <> <Link href={`/billing/invoices/${shown.invoice}`} className="font-medium underline underline-offset-2">View the invoice</Link>.</>}</span>
      <button type="button" aria-label="Dismiss" onClick={() => setShown(null)} className="rounded p-0.5 text-fg-3 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button>
    </div>
  );
}

/** The live catalog from the API (prices and limits are editable by CreatorFlow); the built-in defaults are only a fallback. */
const planOf = (s: BillingSummary, id: PlanId): PlanDef => s.plans?.find((p) => p.id === id) ?? PLANS[id];

function StatusBanner({ s }: { s: BillingSummary }) {
  const sub = s.subscription;
  const checkout = useCheckout();
  const resume = useResume();
  const plan = planOf(s, sub.planId);
  let tone: 'info' | 'warn' | 'bad' = 'info';
  let body: React.ReactNode = null;
  let action: React.ReactNode = null;
  if (sub.status === 'trialing' && sub.trialEndsAt) {
    const d = daysLeft(sub.trialEndsAt);
    body = <><b className="font-medium">{plan.name} trial: {d} day{d === 1 ? '' : 's'} left.</b> {sub.paymentMethod ? `On ${fmtDate(sub.trialEndsAt)} your card is charged ${fmtMoney(planPrice(plan, s.currency, sub.interval) ?? 0, s.currency)} for the first ${sub.interval === 'year' ? 'year' : 'month'}.` : `It ends on ${fmtDate(sub.trialEndsAt)}. Choose a plan below to keep everything running.`}</>;
  } else if (sub.status === 'past_due') {
    tone = 'bad';
    const byLink = s.provider === 'razorpay';
    body = byLink
      ? <><b className="font-medium">Invoice due.</b> Pay the open invoice by card, UPI or netbanking, or switch to Free below. Nothing stops working for 7 days.</>
      : <><b className="font-medium">Payment failed.</b> {sub.paymentMethod ? `The card •••• ${sub.paymentMethod.last4} was declined.` : 'There is no card on file.'} Add a card to pay the open invoice, or switch to Free below. Nothing stops working meanwhile.</>;
    action = <Button onClick={() => checkout.mutate({ mode: 'card' })} disabled={checkout.isPending}><Icon name="card" className="h-4 w-4" />{checkout.isPending ? 'Opening…' : byLink ? 'Pay now' : 'Update card'}</Button>;
  } else if (sub.cancelAtPeriodEnd) {
    tone = 'warn';
    body = <><b className="font-medium">{plan.name} ends on {fmtDate(sub.periodEnd)}.</b> After that the workspace moves to Free (3 videos a month).</>;
    action = <Button variant="secondary" onClick={() => resume.mutate(undefined)} disabled={resume.isPending}>{resume.isPending ? 'Resuming…' : 'Keep my plan'}</Button>;
  } else if (sub.scheduledPlanId) {
    body = <><b className="font-medium">Switching to {planOf(s, sub.scheduledPlanId).name} on {fmtDate(sub.periodEnd)}.</b> You keep {plan.name} until then.</>;
  }
  if (!body) return null;
  return (
    <div role={tone === 'bad' ? 'alert' : 'status'} data-testid="billing-status" data-status={sub.status}
      className={cx('flex flex-wrap items-center gap-3 rounded-card border px-3.5 py-2.5 text-sm', tone === 'bad' ? 'border-bad/30 bg-bad-soft' : tone === 'warn' ? 'border-warn/30 bg-warn-soft' : 'border-info/30 bg-info-soft')}>
      <Icon name={tone === 'bad' ? 'alert' : tone === 'warn' ? 'clock' : 'info'} className={cx('h-4 w-4 shrink-0', tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : 'text-info')} />
      <span className="min-w-0 grow">{body}</span>
      {action}
      {sub.status === 'past_due' && <AskWhy context={{ kind: 'billing', page: '/billing' }} question="Why is my payment overdue, and what happens now?" />}
      {(checkout.error || resume.error) && <div className="w-full"><ErrorBanner error={checkout.error ?? resume.error} /></div>}
    </div>
  );
}

// ───────────────────────── KPIs ─────────────────────────

function Kpi({ icon, label, value, children, testid }: { icon: IconName; label: string; value: React.ReactNode; children?: React.ReactNode; testid: string }) {
  return (
    <Card className="min-w-0 p-4" data-kpi={testid}>
      <p className="flex items-center gap-1.5 text-sm text-fg-2"><Icon name={icon} className="h-3.5 w-3.5 shrink-0 text-fg-3" /><span className="truncate">{label}</span></p>
      <p className="mt-2 truncate text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums">{value}</p>
      <div className="mt-2.5 min-h-[18px] text-xs text-fg-3">{children}</div>
    </Card>
  );
}

function Kpis({ s }: { s: BillingSummary }) {
  const sp = s.spend;
  const cpv = sp.costPerVideoUsd;
  const prev = sp.costPerVideoLastMonthUsd;
  const change = cpv !== null && prev ? (cpv - prev) / prev : null;
  const v = s.usage.videos;
  const share = v.limit ? v.used / v.limit : 0;
  return (
    <section aria-label="Key figures" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi icon="wallet" label="AI spend this month" value={usd(sp.monthToDateUsd)} testid="spend">
        Projected {usd(sp.projectedUsd)} · cap {usd(sp.aiCapUsd)}
      </Kpi>
      <Kpi icon="video" label="Cost per video" value={cpv === null ? '—' : usd(cpv)} testid="cpv">
        {cpv === null ? 'No videos finished this month yet' : change === null ? `${sp.videosThisMonth} video${sp.videosThisMonth === 1 ? '' : 's'} this month` : (
          <><span className={cx('font-medium', change <= 0 ? 'text-ok' : 'text-bad')}>{change <= 0 ? '▼' : '▲'} {Math.abs(change * 100).toFixed(0)}%</span> vs {monthName(s.months[4]!.month, 'long')}</>
        )}
      </Kpi>
      <Kpi icon="zap" label="Plan usage" value={<>{v.used}<span className="text-base font-normal text-fg-3"> / {v.limit ?? '∞'} videos</span></>} testid="plan-usage">
        {v.limit !== null && <UsageBar share={share} label={`${v.used} of ${v.limit} videos used`} />}
        <p className="mt-1.5">{s.plan.name} · {s.subscription.status === 'trialing' ? `trial ends ${fmtDate(s.subscription.periodEnd)}` : s.subscription.cancelAtPeriodEnd ? `ends ${fmtDate(s.subscription.periodEnd)}` : `renews ${fmtDate(s.subscription.periodEnd)}`}</p>
      </Kpi>
      <Kpi icon="card" label="Next invoice" value={s.nextInvoice ? fmtMoney(s.nextInvoice.totalUsd, s.subscription.currency) : '—'} testid="next-invoice">
        {s.nextInvoice ? <>On {fmtDate(s.nextInvoice.at)}{s.usage.overageVideos > 0 && <> · includes {fmtMoney(s.usage.overageUsd, s.subscription.currency)} overage</>}{s.nextInvoice.taxLines.length > 0 && <> · incl. GST</>}</> : 'Nothing scheduled'}
      </Kpi>
    </section>
  );
}

function UsageBar({ share, label }: { share: number; label: string }) {
  const tone = share >= 1 ? 'bg-bad' : share >= 0.8 ? 'bg-warn' : 'bg-ok';
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, share) * 100)} className="h-1.5 overflow-hidden rounded-full bg-surface-3">
      <div className={cx('h-full transition-[width] duration-500', tone)} style={{ width: `${Math.min(100, share * 100)}%` }} />
    </div>
  );
}

// ───────────────────────── charts ─────────────────────────

function MonthlySpend({ s }: { s: BillingSummary }) {
  const max = Math.max(...s.months.map((m) => m.costUsd), 0.01);
  const [focus, setFocus] = useState<number | null>(null);
  const shown = focus ?? s.months.length - 1;
  const m = s.months[shown]!;
  return (
    <Card className="min-w-0" data-testid="monthly-spend">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div><h2 className="font-medium">Monthly AI spend</h2><p className="text-sm text-fg-3">{monthName(s.spend.month, 'long')} is month to date</p></div>
        <p className="text-right text-sm" aria-live="polite">
          <span className="font-medium">{monthName(m.month, 'long')}</span><br />
          <span className="tabular-nums">{usd(m.costUsd)}</span><span className="text-fg-3"> · {m.videos} video{m.videos === 1 ? '' : 's'}{m.videos ? ` · ${usd(m.costUsd / m.videos)} each` : ''}</span>
        </p>
      </div>
      <div className="px-4 pb-3 pt-4">
        <ol className="flex h-44 items-end gap-2 sm:gap-3" aria-label="AI spend by month">
          {s.months.map((x, i) => {
            const cur = i === s.months.length - 1;
            return (
              <li key={x.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
                <span className="text-[11px] tabular-nums text-fg-3">{usdShort(x.costUsd)}</span>
                <button
                  type="button"
                  onMouseEnter={() => setFocus(i)} onMouseLeave={() => setFocus(null)} onFocus={() => setFocus(i)} onBlur={() => setFocus(null)}
                  aria-label={`${monthName(x.month, 'long')}: ${usd(x.costUsd)}, ${x.videos} videos${cur ? ' (month to date)' : ''}`}
                  className={cx('w-full max-w-[48px] rounded-t-[5px] transition-[height,opacity] duration-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent', cur ? 'bg-accent' : 'bg-accent/35 hover:bg-accent/55', focus !== null && focus !== i && 'opacity-60')}
                  style={{ height: `${Math.max(2, (x.costUsd / max) * 100)}%` }}
                />
              </li>
            );
          })}
        </ol>
        <div className="mt-2 flex gap-2 sm:gap-3" aria-hidden>{s.months.map((x) => <span key={x.month} className="flex-1 text-center text-xs text-fg-3">{monthName(x.month)}</span>)}</div>
      </div>
    </Card>
  );
}

function Categories({ s }: { s: BillingSummary }) {
  const rows = s.categories.filter((r) => r.cost > 0 || r.calls > 0);
  const max = Math.max(...rows.map((r) => r.cost), 0.01);
  return (
    <Card className="min-w-0" data-testid="categories">
      <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div><h2 className="font-medium">Usage by category</h2><p className="text-sm text-fg-3">{monthName(s.spend.month, 'long')}</p></div>
        <Link href="/ai" className="text-sm text-accent underline underline-offset-2">Details in AI Model Settings</Link>
      </div>
      {rows.length === 0 ? <p className="px-4 py-10 text-center text-sm text-fg-3">No AI calls this month yet.</p> : (
        <ul className="flex flex-col gap-3 px-4 py-4">
          {rows.map((r) => (
            <li key={r.key} className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)_4.5rem] items-center gap-3 text-sm">
              <span className="truncate" title={CATEGORY[r.key] ?? r.label}>{CATEGORY[r.key] ?? r.label}</span>
              <span className="h-2 overflow-hidden rounded-full bg-surface-3" aria-hidden><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(1, (r.cost / max) * 100)}%` }} /></span>
              <span className="text-right tabular-nums">{usd(r.cost)}<span className="sr-only">, {r.calls} calls</span></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───────────────────────── plan + payment ─────────────────────────

function LimitRow({ label, u }: { label: string; u: LimitUsage }) {
  const share = u.limit ? u.used / u.limit : 0;
  return (
    <div className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)_5.5rem] items-center gap-3 text-sm">
      <span className="text-fg-2">{label}</span>
      {u.limit === null ? <span className="text-xs text-fg-3">Unlimited</span> : <UsageBar share={share} label={`${label}: ${u.used} of ${u.limit}`} />}
      <span className="text-right tabular-nums">{u.used}{u.limit !== null && <span className="text-fg-3"> / {u.limit}</span>}</span>
    </div>
  );
}

function PlanCard({ s }: { s: BillingSummary }) {
  const sub = s.subscription;
  const checkout = useCheckout();
  const cancel = useCancel();
  const resume = useResume();
  const [confirm, setConfirm] = useState(false);
  const lim = useLimits().data;
  const st = STATUS[sub.status];
  const paid = (sub.price ?? 0) > 0;
  return (
    <Card className="min-w-0 self-start" data-testid="plan-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex items-center gap-2 font-medium"><Icon name="card" className="h-4 w-4 text-fg-3" />Plan and payment</h2>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      <div className="flex flex-col gap-4 px-4 py-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p><span className="text-xl font-semibold" data-testid="current-plan">{s.plan.name}</span> <span className="text-fg-2" data-testid="current-price">{sub.price === null ? 'custom pricing' : `${fmtMoney(sub.price, sub.currency)} / ${sub.interval === 'year' ? 'year' : 'month'}`}</span>{sub.customPrice && <span className="ml-2"><Badge tone="accent">Agreed price</Badge></span>}</p>
          <p className="text-sm text-fg-3">{fmtDate(sub.periodStart)} – {fmtDate(sub.periodEnd)}</p>
        </div>
        <div className="flex flex-col gap-2.5">
          {lim ? (
            <>
              <LimitRow label="Videos" u={{ used: lim.usage.video, limit: lim.limits.videos }} />
              <LimitRow label="Clients" u={{ used: lim.usage.client, limit: lim.limits.clients }} />
              <LimitRow label="Social accounts" u={{ used: lim.usage.social_account, limit: lim.limits.socialAccounts }} />
              <LimitRow label="Team seats" u={{ used: lim.usage.seat, limit: lim.limits.seats }} />
              <LimitRow label="Runs at once" u={{ used: lim.runningRuns, limit: lim.limits.maxConcurrentRuns }} />
            </>
          ) : (
            <>
              <LimitRow label="Videos" u={s.usage.videos} />
              <LimitRow label="Social accounts" u={s.usage.socialAccounts} />
              <LimitRow label="Clients" u={s.usage.clients} />
            </>
          )}
        </div>
        {(sub.coupon || sub.scheduledInterval || sub.creditBalance > 0) && (
          <div className="flex flex-col gap-1.5 text-sm">
            {sub.coupon && <p className="flex items-center gap-2" data-testid="active-coupon"><Icon name="check" className="h-4 w-4 text-ok" /><span>Discount <b className="font-mono font-medium">{sub.coupon.code}</b>: {sub.coupon.summary}{sub.coupon.periodsLeft !== null && <span className="text-fg-3"> ({sub.coupon.periodsLeft} charge{sub.coupon.periodsLeft === 1 ? '' : 's'} left)</span>}</span></p>}
            {sub.creditBalance > 0 && <p className="text-fg-2" data-testid="credit-balance">Account credit: <b className="font-medium">{fmtMoney(sub.creditBalance, sub.currency)}</b>, used on your next charges.</p>}
            {sub.scheduledInterval && <p className="text-fg-2">Switching to {sub.scheduledInterval === 'year' ? 'yearly' : 'monthly'} billing on {fmtDate(sub.periodEnd)}.</p>}
          </div>
        )}
        {lim && lim.limits.overridden.length > 0 && <p className="text-xs text-fg-3" data-testid="custom-limits">Custom limits set by CreatorFlow support for this workspace.</p>}
        <p className="text-xs text-fg-3">At a limit, new videos, clients, accounts or invites wait for an upgrade; work already running always finishes. Extra runs queue until one ends.</p>
        {s.usage.overageVideos > 0 && (
          <p className="rounded-ctl bg-warn-soft px-3 py-2 text-sm">{s.usage.overageVideos} video{s.usage.overageVideos === 1 ? '' : 's'} finished over the plan (started before the limit was reached): {fmtMoney(s.usage.overageUsd, sub.currency)} is added to the next invoice.</p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-ctl border border-line px-3 py-2.5">
          <span className="flex items-center gap-2 text-sm" data-testid="payment-method">
            <Icon name="card" className="h-4 w-4 text-fg-3" />
            {s.provider === 'razorpay'
              ? <span>Razorpay: card, UPI or netbanking, paid by link</span>
              : sub.paymentMethod ? <>{sub.paymentMethod.brand} •••• {sub.paymentMethod.last4}</> : <span className="text-fg-3">No card on file</span>}
          </span>
          {s.provider === 'razorpay'
            ? sub.status === 'past_due' && <Button variant="secondary" onClick={() => checkout.mutate({ mode: 'card' })} disabled={checkout.isPending}>{checkout.isPending ? 'Opening…' : 'Pay now'}</Button>
            : <Button variant="secondary" onClick={() => checkout.mutate({ mode: 'card' })} disabled={checkout.isPending}>{checkout.isPending ? 'Opening…' : sub.paymentMethod ? 'Update card' : 'Add card'}</Button>}
        </div>
        {sub.status === 'active' && paid && (
          sub.cancelAtPeriodEnd
            ? <Button variant="secondary" className="self-start" onClick={() => resume.mutate(undefined)} disabled={resume.isPending}>Keep {s.plan.name}</Button>
            : <Button variant="danger" className="self-start" onClick={() => setConfirm(true)}>Cancel plan</Button>
        )}
        {sub.status === 'trialing' && <Button variant="ghost" className="self-start" onClick={() => setConfirm(true)}>End trial and use Free</Button>}
        {(checkout.error || cancel.error || resume.error) && <ErrorBanner error={checkout.error ?? cancel.error ?? resume.error} />}
      </div>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={sub.status === 'trialing' ? 'End the trial now?' : `Cancel ${s.plan.name}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirm(false)}>Keep {s.plan.name}</Button>
          <Button variant="danger" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined, { onSuccess: () => setConfirm(false) })}>{cancel.isPending ? 'Saving…' : sub.status === 'trialing' ? 'Switch to Free now' : 'Cancel at renewal'}</Button>
        </>}
      >
        <p className="text-base text-fg-2">
          {sub.status === 'trialing'
            ? 'The workspace moves to the Free plan now (3 videos a month). Nothing is deleted, and you can choose a paid plan at any time.'
            : `You keep ${s.plan.name} until ${fmtDate(sub.periodEnd)}; then the workspace moves to Free (3 videos a month) and no further invoices are issued. Nothing is deleted. You can change your mind before then.`}
        </p>
      </Dialog>
    </Card>
  );
}

// ───────────────────────── client budgets (prototype: "Project budgets & limits") ─────────────────────────

function ClientBudgets() {
  const qc = useQueryClient();
  const budgets = useQuery({ queryKey: BUDGETS_KEY, queryFn: async () => (await api<BudgetsView>('/budgets')).data });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (body: PutBudgets) => (await api<BudgetsView>('/budgets', { method: 'PUT', body })).data,
    onSuccess: (d) => { qc.setQueryData(BUDGETS_KEY, d); setDraft({}); },
  });
  const b = budgets.data;
  const parse = (t: string): number | null | 'bad' => { const v = t.trim(); if (!v) return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : 'bad'; };
  const changed = b ? b.clients.filter((c) => draft[c.clientId] !== undefined && parse(draft[c.clientId]!) !== c.cap) : [];
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const caps: { clientId: string; cap: number | null }[] = [];
    for (const c of changed) {
      const v = parse(draft[c.clientId]!);
      if (v === 'bad') { setErr(`Enter a limit for ${c.name} in dollars, or leave it empty for no limit.`); return; }
      caps.push({ clientId: c.clientId, cap: v });
    }
    setErr(null);
    save.mutate({ clientCaps: caps });
  }
  return (
    <Card className="min-w-0" data-testid="client-budgets">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div><h2 className="font-medium">Client budgets and limits</h2><p className="text-sm text-fg-3">AI spend this month. Alerts at 80%; at 100% new paid steps wait.</p></div>
      </div>
      {!b ? <div className="p-4"><Skeleton className="h-24" /></div> : b.clients.length === 0 ? <p className="px-4 py-10 text-center text-sm text-fg-3">No clients yet.</p> : (
        <form onSubmit={submit}>
          <div className="max-h-[440px] overflow-auto" tabIndex={0} role="region" aria-label="Client budgets">
            <table className="w-full min-w-[520px] text-sm">
              <caption className="sr-only">AI spend and monthly limit per client, {monthName(b.month, 'long')}</caption>
              <thead className="sticky top-0 z-[1] bg-surface"><tr className="border-b border-line text-xs text-fg-3">
                <th scope="col" className="px-4 py-2 text-left font-medium">Client</th>
                <th scope="col" className="px-2 py-2 text-left font-medium">Used</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Spent</th>
                <th scope="col" className="px-4 py-2 text-right font-medium">Monthly limit</th>
              </tr></thead>
              <tbody>
                {b.clients.map((c) => {
                  const st = c.cap !== null ? budgetState(c.spent, c.cap) : null;
                  return (
                    <tr key={c.clientId} className="border-b border-line last:border-0">
                      <td className="max-w-[12rem] truncate px-4 py-2.5" title={c.name}>{c.name}</td>
                      <td className="w-[38%] px-2 py-2.5">
                        {st ? (
                          <div className="flex items-center gap-2">
                            <UsageBar share={st.share} label={`${c.name}: ${Math.round(st.share * 100)}% of the limit`} />
                            <span className="w-10 shrink-0 text-right text-xs tabular-nums">{Math.round(st.share * 100)}%</span>
                          </div>
                        ) : <span className="text-xs text-fg-3">No limit (workspace cap applies)</span>}
                        {st?.tone === 'bad' && <p className="mt-1 text-xs text-bad">Limit reached: new paid steps wait</p>}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{usd(c.spent)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <Input aria-label={`Monthly limit for ${c.name}, USD`} inputMode="decimal" type="number" min={0} step="10" placeholder="No limit"
                          className="ml-auto h-8 w-28 text-right tabular-nums" value={draft[c.clientId] ?? (c.cap === null ? '' : String(c.cap))}
                          onChange={(e) => { setDraft({ ...draft, [c.clientId]: e.target.value }); save.reset(); }} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-3">
            <Button type="submit" disabled={!changed.length || save.isPending}>{save.isPending ? 'Saving…' : `Save limits${changed.length ? ` (${changed.length})` : ''}`}</Button>
            {changed.length > 0 && <Button type="button" variant="ghost" onClick={() => { setDraft({}); setErr(null); }}>Discard</Button>}
            {save.isSuccess && !changed.length && <span role="status" className="text-sm text-ok">Saved.</span>}
            {err && <p role="alert" className="text-sm text-bad">{err}</p>}
            {save.error && <ErrorBanner error={save.error} />}
          </div>
        </form>
      )}
    </Card>
  );
}

// ───────────────────────── client cost statements ─────────────────────────

function Statements() {
  const months = useMemo(() => {
    const now = new Date();
    return Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  }, []);
  const [month, setMonth] = useState(months[0]!);
  const [markupText, setMarkupText] = useState('0');
  const markupNum = Number(markupText);
  const markup = Number.isFinite(markupNum) && markupNum >= 0 && markupNum <= 500 ? Math.round(markupNum * 100) / 100 : 0;
  const q = useStatements(month, markup);
  const v = q.data;
  return (
    <Card className="min-w-0" data-testid="statements">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-4 py-3">
        <div><h2 className="font-medium">Client cost statements</h2><p className="text-sm text-fg-3">What each client cost you, ready to rebill with your markup.</p></div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-fg-3">Month
            <select value={month} onChange={(e) => setMonth(e.target.value)} className="mt-1 block h-9 rounded-ctl border border-line-2 bg-surface px-2.5 text-base text-fg">
              {months.map((m) => <option key={m} value={m}>{monthName(m, 'long')}</option>)}
            </select>
          </label>
          <label className="text-xs text-fg-3">Markup %
            <Input type="number" min={0} max={500} step={5} inputMode="decimal" value={markupText} onChange={(e) => setMarkupText(e.target.value)} className="mt-1 h-9 w-24 text-right tabular-nums" />
          </label>
          <a href={statementsCsvUrl(month, markup)} className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2" data-testid="statements-csv">
            <Icon name="download" className="h-4 w-4" />CSV
          </a>
        </div>
      </div>
      {!v ? <div className="p-4"><Skeleton className="h-24" /></div> : v.rows.length === 0 ? <p className="px-4 py-10 text-center text-sm text-fg-3">No client activity in {monthName(month, 'long')}.</p> : (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Client cost statements">
          <table className={cx('w-full min-w-[640px] text-sm transition-opacity', q.isFetching && 'opacity-70')}>
            <caption className="sr-only">Cost per client for {monthName(month, 'long')}, with a {v.markupPct}% markup</caption>
            <thead><tr className="border-b border-line text-xs text-fg-3">
              <th scope="col" className="px-4 py-2 text-left font-medium">Client</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">Projects</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">Videos</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">Published</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">AI cost</th>
              <th scope="col" className="px-4 py-2 text-right font-medium">Billable{v.markupPct ? ` (+${v.markupPct}%)` : ''}</th>
            </tr></thead>
            <tbody>
              {v.rows.map((r) => (
                <tr key={r.clientId} className="border-b border-line">
                  <td className="max-w-[14rem] truncate px-4 py-2.5"><Link href={`/clients/${r.clientId}`} className="underline-offset-2 hover:underline">{r.name}</Link></td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{r.projects}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{r.videos}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{r.published}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{usd(r.aiCostUsd)}</td>
                  <td className="px-4 py-2.5 text-right font-medium tabular-nums">{usd(r.billableUsd)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="font-medium">
              <th scope="row" className="px-4 py-2.5 text-left">Total</th>
              <td className="px-2 py-2.5 text-right tabular-nums">{v.total.projects}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{v.total.videos}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{v.total.published}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{usd(v.total.aiCostUsd)}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{usd(v.total.billableUsd)}</td>
            </tr></tfoot>
          </table>
          {(v.unassignedUsd > 0 || v.idleClients > 0) && (
            <p className="border-t border-line px-4 py-2.5 text-xs text-fg-3">
              {v.idleClients > 0 && <>{v.idleClients} client{v.idleClients === 1 ? '' : 's'} had no activity and {v.idleClients === 1 ? 'is' : 'are'} not listed. </>}
              {v.unassignedUsd > 0 && <>{usd(v.unassignedUsd)} of AI spend is not tied to a client (edits and previews outside runs).</>}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

// ───────────────────────── plans ─────────────────────────

type PlanAction = { label: string; variant: 'primary' | 'secondary'; disabled?: boolean; run?: () => void };

function Plans({ s }: { s: BillingSummary }) {
  const sub = s.subscription;
  const cur = s.currency;
  const money = (n: number) => fmtMoney(n, cur);
  const change = useChangePlan();
  const curPrice = sub.price ?? 0;
  const activePaid = sub.status === 'active' && curPrice > 0;
  const [interval, setPeriod] = useState<BillingInterval>(activePaid ? sub.interval : 'month');
  const [buying, setBuying] = useState<PlanDef | null>(null);
  const [downgrade, setDowngrade] = useState<{ plan: PlanDef; interval: BillingInterval } | null>(null);
  const plans = (s.plans ?? PLAN_IDS.map((id) => PLANS[id])).filter((p) => !p.hidden || p.id === sub.planId);
  const priceOf = (p: PlanDef, i: BillingInterval = interval) => planPrice(p, cur, i);
  // The best yearly saving across plans, e.g. "save 17%".
  const saving = Math.max(0, ...plans.map((p) => { const m = priceOf(p, 'month'); const y = priceOf(p, 'year'); return m && y ? 1 - y / (12 * m) : 0; }));
  const yearlyOffered = plans.some((p) => priceOf(p, 'year') !== null);

  function action(p: PlanDef): PlanAction {
    if (p.id === 'enterprise') return { label: 'Contact sales', variant: 'secondary' };
    if (p.id !== 'free' && priceOf(p) === null) return { label: 'Monthly only', variant: 'secondary', disabled: true };
    const isCur = p.id === sub.planId && sub.status === 'active';
    if (isCur && (p.id === 'free' || interval === sub.interval) && !sub.scheduledInterval) return { label: 'Your plan', variant: 'secondary', disabled: true };
    if ((sub.scheduledPlanId === p.id || (isCur && sub.scheduledInterval)) && (sub.scheduledInterval ?? sub.interval) === interval) return { label: `Starts ${fmtDate(sub.periodEnd)}`, variant: 'secondary', disabled: true };
    if (p.id === 'free') return { label: 'Switch to Free', variant: 'secondary', run: () => setDowngrade({ plan: p, interval: 'month' }) };
    if (activePaid) {
      const samePeriodPrice = priceOf(p, sub.interval) ?? 0;
      if (interval !== sub.interval) {
        // Changing the billing period happens at renewal (and never with an upgrade at the same time).
        return p.id === sub.planId || samePeriodPrice <= curPrice
          ? { label: `Switch to ${interval === 'year' ? 'yearly' : 'monthly'} at renewal`, variant: 'secondary', run: () => setDowngrade({ plan: p, interval }) }
          : { label: `Upgrade on ${sub.interval === 'year' ? 'yearly' : 'monthly'} first`, variant: 'secondary', disabled: true };
      }
      if (samePeriodPrice < curPrice) return { label: 'Switch at renewal', variant: 'secondary', run: () => setDowngrade({ plan: p, interval }) };
      if (isCur) return { label: 'Your plan', variant: 'secondary', disabled: true };
      return { label: `Upgrade to ${p.name}`, variant: 'primary', run: () => setBuying(p) };
    }
    return { label: `Choose ${p.name}`, variant: 'primary', run: () => setBuying(p) };
  }

  return (
    <section aria-labelledby="plans-h" data-testid="plans">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="plans-h" className="text-md font-semibold tracking-tight">Plans</h2>
          <p className="text-sm text-fg-3">Prices in {cur === 'INR' ? 'Indian rupees, plus 18% GST' : 'US dollars'}. Upgrades start now (you pay the difference for the rest of the period); downgrades and billing-period changes start at renewal.</p>
        </div>
        {yearlyOffered && (
          <div className="flex items-center gap-2">
            <Segmented label="Billing period" value={interval} onChange={setPeriod} options={[{ id: 'month', label: 'Monthly' }, { id: 'year', label: 'Yearly' }]} />
            {saving > 0.01 && <Badge tone="ok">Save up to {Math.round(saving * 100)}%</Badge>}
          </div>
        )}
      </div>
      {change.error && <div className="mb-3"><ErrorBanner error={change.error} /></div>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {plans.map((p) => {
          const id = p.id;
          const isCur = id === sub.planId;
          const a = action(p);
          const price = priceOf(p);
          const monthly = priceOf(p, 'month');
          return (
            <Card key={id} data-plan={id} className={cx('flex min-w-0 flex-col gap-3 p-4', isCur && 'border-accent ring-[3px] ring-accent-soft')}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">{p.name}</h3>
                {isCur && <Badge tone="accent">{sub.status === 'trialing' ? 'Trial' : 'Current'}</Badge>}
              </div>
              <div>
                <p className="text-[24px] font-semibold leading-none tracking-[-0.02em]" data-testid="plan-price">
                  {price === null ? (p.id === 'free' ? money(0) : 'Custom') : money(price)}
                  {price !== null && <span className="text-sm font-normal text-fg-3"> / {interval === 'year' ? 'yr' : 'mo'}</span>}
                </p>
                {interval === 'year' && price !== null && price > 0 && monthly ? <p className="mt-1 text-xs text-fg-3">{money(Math.round((price / 12) * 100) / 100)} a month, billed yearly</p> : null}
                {isCur && sub.status !== 'trialing' && sub.price !== null && sub.interval === interval && sub.price !== price && <p className="mt-1 text-xs text-fg-3">You pay {money(sub.price)}{sub.customPrice ? ' (your agreed price)' : ' until renewal'}</p>}
              </div>
              <ul className="flex flex-col gap-1.5 text-sm text-fg-2">
                {p.features.map((f) => <li key={f} className="flex gap-1.5"><Icon name="check" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />{f}</li>)}
                {(cur === 'INR' ? p.overageInr : p.overageUsd) !== null && <li className="text-xs text-fg-3">Videos finished past the limit {money((cur === 'INR' ? p.overageInr : p.overageUsd)!)} each</li>}
              </ul>
              <div className="mt-auto pt-1">
                {p.id === 'enterprise' ? (
                  <a href="mailto:sales@creatorflow.ai?subject=CreatorFlow%20Enterprise" className="inline-flex h-9 w-full items-center justify-center rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2">Contact sales</a>
                ) : (
                  <Button className="w-full" variant={a.variant} disabled={a.disabled || change.isPending} onClick={a.run}>{a.label}</Button>
                )}
              </div>
            </Card>
          );
        })}
      </div>
      <CheckoutDialog s={s} plan={buying} interval={interval} onClose={() => setBuying(null)} />
      <Dialog
        open={!!downgrade}
        onClose={() => setDowngrade(null)}
        title={downgrade ? (activePaid ? `Switch to ${downgrade.plan.name}${downgrade.plan.id !== 'free' && downgrade.interval !== sub.interval ? ` (${downgrade.interval === 'year' ? 'yearly' : 'monthly'})` : ''} at renewal?` : `Switch to ${downgrade.plan.name} now?`) : ''}
        footer={<>
          <Button variant="ghost" onClick={() => setDowngrade(null)}>Keep {s.plan.name}</Button>
          <Button disabled={change.isPending} onClick={() => downgrade && change.mutate({ planId: downgrade.plan.id, ...(downgrade.plan.id === 'free' ? {} : { interval: downgrade.interval }) }, { onSuccess: () => setDowngrade(null) })}>{change.isPending ? 'Saving…' : 'Confirm'}</Button>
        </>}
      >
        {downgrade && (() => {
          const next = downgrade.plan.id === 'free' ? 0 : priceOf(downgrade.plan, downgrade.interval) ?? 0;
          return (
            <p className="text-base text-fg-2">
              {activePaid
                ? `You keep ${s.plan.name} until ${fmtDate(sub.periodEnd)}. From then on it is ${downgrade.plan.name}${next ? ` at ${money(next)} a ${downgrade.interval === 'year' ? 'year' : 'month'}` : ' (no charge)'}${downgrade.plan.videos !== null ? `, with ${downgrade.plan.videos} videos a month` : ''}.`
                : `The workspace moves to ${downgrade.plan.name} now (${downgrade.plan.videos} videos a month, no charge).${sub.status === 'past_due' ? ' The unpaid invoice is voided.' : ''}`}
            </p>
          );
        })()}
      </Dialog>
    </section>
  );
}

/** Confirm a purchase: the exact charge (plan, discount code, GST) before going to the payment page. */
function CheckoutDialog({ s, plan, interval, onClose }: { s: BillingSummary; plan: PlanDef | null; interval: BillingInterval; onClose: () => void }) {
  const [code, setCode] = useState('');
  const [applied, setApplied] = useState<string | undefined>(undefined);
  useEffect(() => { if (plan) { setCode(''); setApplied(undefined); } }, [plan]);
  const upgrade = s.subscription.status === 'active' && (s.subscription.price ?? 0) > 0;
  const q = useQuote(plan ? { planId: plan.id, interval: upgrade ? s.subscription.interval : interval, coupon: applied } : null);
  const checkout = useCheckout();
  const d = q.data;
  const money = (n: number) => fmtMoney(n, d?.currency ?? s.currency);
  const couponOk = !!d?.coupon?.applied;
  if (!plan) return null;
  return (
    <Dialog
      open={!!plan}
      onClose={onClose}
      title={upgrade ? `Upgrade to ${plan.name}` : `Subscribe to ${plan.name}`}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button data-testid="checkout-continue" disabled={!d || checkout.isPending} onClick={() => checkout.mutate({ mode: 'plan', planId: plan.id, interval: upgrade ? s.subscription.interval : interval, ...(couponOk ? { coupon: applied } : {}) })}>
          {checkout.isPending ? 'Opening…' : d && d.total <= 0 ? 'Confirm' : d ? `Pay ${money(d.total)}` : 'Continue'}
        </Button>
      </>}
    >
      <div className="flex flex-col gap-4" data-testid="checkout-dialog">
        {q.error && <ErrorBanner error={q.error} />}
        {!d && q.isLoading && <Skeleton className="h-28" />}
        {d && (
          <table className="w-full text-sm" data-testid="checkout-quote">
            <caption className="sr-only">What you pay now</caption>
            <tbody>
              {d.lines.map((l, k) => <tr key={k}><td className={cx('py-1.5 pr-3', l.amountUsd < 0 && 'text-ok')}>{l.description}</td><td className="py-1.5 text-right tabular-nums">{money(l.amountUsd)}</td></tr>)}
              {d.taxLines.map((t) => <tr key={t.label} className="text-fg-2"><td className="py-1.5 pr-3">{t.label}</td><td className="py-1.5 text-right tabular-nums">{money(t.amount)}</td></tr>)}
            </tbody>
            <tfoot><tr className="border-t border-line font-semibold"><th scope="row" className="pt-2.5 text-left">Due today</th><td className="pt-2.5 text-right tabular-nums" data-testid="checkout-total">{money(d.total)}</td></tr></tfoot>
          </table>
        )}
        {!upgrade && (
          <form className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); setApplied(code.trim() ? code.trim().toUpperCase() : undefined); }}>
            <label htmlFor="coupon" className="text-sm font-medium">Discount code</label>
            <div className="flex gap-2">
              <Input id="coupon" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. LAUNCH20" className="font-mono uppercase" maxLength={40} />
              <Button type="submit" variant="secondary" disabled={!code.trim() || q.isFetching}>Apply</Button>
              {applied && <Button type="button" variant="ghost" onClick={() => { setApplied(undefined); setCode(''); }}>Remove</Button>}
            </div>
            {d?.coupon && (d.coupon.applied
              ? <p role="status" className="flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />{d.coupon.code}: {d.coupon.summary}</p>
              : <p role="alert" className="text-sm text-bad">{d.coupon.reason}</p>)}
          </form>
        )}
        <p className="text-xs text-fg-3">
          {upgrade ? 'You pay the difference for the rest of this period; the new price applies from renewal.' : `Renews every ${interval === 'year' ? 'year' : 'month'} until you cancel.`}
          {!s.profile && ' Billed in US dollars. Indian business? Add your billing details below to pay in rupees and get a GST invoice.'}
        </p>
        {checkout.error && <ErrorBanner error={checkout.error} />}
      </div>
    </Dialog>
  );
}

// ───────────────────────── billing details (who invoices are made out to) ─────────────────────────

function BillingDetails({ s }: { s: BillingSummary }) {
  const save = useSaveProfile();
  const p = s.profile;
  const init = () => ({
    legalName: p?.legalName ?? '', india: p ? p.country === 'IN' : true, country: p && p.country !== 'IN' ? p.country : '',
    state: p?.state ?? '', gstin: p?.gstin ?? '', address: p?.address ?? '', postalCode: p?.postalCode ?? '', email: p?.email ?? '',
  });
  const [f, setF] = useState(init);
  const [saved, setSaved] = useState(false);
  useEffect(() => setF(init()), [p]); // eslint-disable-line react-hooks/exhaustive-deps
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const set = (x: Partial<typeof f>) => { setF({ ...f, ...x }); setSaved(false); };
  const inr = f.india;
  function submit(e: React.FormEvent) {
    e.preventDefault();
    save.mutate({
      legalName: f.legalName.trim(), country: inr ? 'IN' : f.country.trim().toUpperCase(),
      state: inr ? f.state || null : null, gstin: inr && f.gstin.trim() ? f.gstin.trim().toUpperCase() : null,
      address: f.address.trim() || null, postalCode: f.postalCode.trim() || null, email: f.email.trim() || null,
    }, { onSuccess: () => setSaved(true) });
  }
  return (
    <Card className="min-w-0" data-testid="billing-details">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 font-medium"><Icon name="building" className="h-4 w-4 text-fg-3" />Billing details</h2>
          <p className="text-sm text-fg-3">Who invoices are made out to. {p ? (p.currency === 'INR' ? 'Billed in INR with 18% GST.' : 'Billed in USD, no GST.') : 'Not set: billed in USD.'}</p>
        </div>
        {p && <Badge tone={p.currency === 'INR' ? 'accent' : 'neutral'}>{p.currency}</Badge>}
      </div>
      <form onSubmit={submit} className="grid gap-4 px-4 py-4 md:grid-cols-2">
        <Field label="Legal or business name" error={fe.legalName}><Input value={f.legalName} onChange={(e) => set({ legalName: e.target.value })} maxLength={200} required /></Field>
        <Field label="Where is the business?" error={fe.country}>
          <Select value={inr ? 'IN' : 'OTHER'} onChange={(e) => set({ india: e.target.value === 'IN' })}>
            <option value="IN">India (pay in ₹, GST invoice)</option>
            <option value="OTHER">Outside India (pay in $)</option>
          </Select>
        </Field>
        {inr ? (
          <>
            <Field label="State" error={fe.state} hint="Decides CGST + SGST or IGST">
              <Select value={f.state} onChange={(e) => set({ state: e.target.value })} required>
                <option value="">Choose…</option>
                {IN_STATES.map((st) => <option key={st.code} value={st.code}>{st.name}</option>)}
              </Select>
            </Field>
            <Field label="GSTIN (optional)" error={fe.gstin} hint="For B2B: claim input tax credit"><Input value={f.gstin} onChange={(e) => set({ gstin: e.target.value })} placeholder="29ABCDE1234F1Z5" maxLength={15} className="font-mono uppercase" /></Field>
          </>
        ) : (
          <Field label="Country code" error={fe.country} hint="2 letters, e.g. US, GB, AE"><Input value={f.country} onChange={(e) => set({ country: e.target.value })} maxLength={2} className="w-24 uppercase" required /></Field>
        )}
        <Field label="Address" error={fe.address}><Textarea rows={2} value={f.address} onChange={(e) => set({ address: e.target.value })} maxLength={400} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="PIN / postal code" error={fe.postalCode}><Input value={f.postalCode} onChange={(e) => set({ postalCode: e.target.value })} maxLength={20} /></Field>
          <Field label="Billing e-mail" error={fe.email}><Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} maxLength={200} /></Field>
        </div>
        <div className="flex flex-wrap items-center gap-3 md:col-span-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save billing details'}</Button>
          {saved && <span role="status" className="flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}
          {!Object.keys(fe).length && save.error && <div className="w-full"><ErrorBanner error={save.error} /></div>}
        </div>
      </form>
    </Card>
  );
}

// ───────────────────────── invoices ─────────────────────────

function Invoices() {
  const q = useInvoices();
  const rows: InvoiceView[] = q.data ?? [];
  return (
    <Card className="min-w-0" data-testid="invoices">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex items-center gap-2 font-medium"><Icon name="table" className="h-4 w-4 text-fg-3" />Invoices</h2>
        {q.isFetching && <span className="text-xs text-fg-3">Updating…</span>}
      </div>
      {q.error && <div className="p-4"><ErrorBanner error={q.error} /></div>}
      {!q.data && q.isLoading ? <div className="p-4"><Skeleton className="h-20" /></div> : rows.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-fg-3">No invoices yet. The first one appears when you choose a paid plan.</p>
      ) : (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Invoices">
          <table className="w-full min-w-[680px] text-sm">
            <caption className="sr-only">Invoices, newest first</caption>
            <thead><tr className="border-b border-line text-xs text-fg-3">
              <th scope="col" className="px-4 py-2 text-left font-medium">Invoice</th>
              <th scope="col" className="px-2 py-2 text-left font-medium">Date</th>
              <th scope="col" className="px-2 py-2 text-left font-medium">For</th>
              <th scope="col" className="px-2 py-2 text-left font-medium">Status</th>
              <th scope="col" className="px-2 py-2 text-left font-medium">Card</th>
              <th scope="col" className="px-4 py-2 text-right font-medium">Amount</th>
            </tr></thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id} data-invoice={i.number} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs"><Link href={`/billing/invoices/${i.id}`} className="underline underline-offset-2">{i.number}</Link></td>
                  <td className="whitespace-nowrap px-2 py-2.5">{fmtDate(i.issuedAt)}</td>
                  <td className="max-w-[18rem] truncate px-2 py-2.5" title={i.lines.map((l) => l.description).join(' · ')}>{i.lines[0]?.description ?? '—'}{i.lines.length > 1 ? ` +${i.lines.length - 1}` : ''}</td>
                  <td className="px-2 py-2.5"><Badge tone={INVOICE[i.status].tone}>{INVOICE[i.status].label}</Badge>{i.status === 'failed' && i.failureReason && <span className="ml-2 text-xs text-fg-3">{i.failureReason}</span>}</td>
                  <td className="whitespace-nowrap px-2 py-2.5 text-fg-2">{i.paymentMethod ? `•••• ${i.paymentMethod.last4}` : '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-medium tabular-nums">{fmtMoney(i.totalUsd, i.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
