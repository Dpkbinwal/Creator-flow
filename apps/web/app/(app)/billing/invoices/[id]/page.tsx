'use client';
// One invoice, laid out to print (or "Save as PDF") from the browser. Amounts are in the invoice's own currency (USD,
// or INR for Indian customers). An invoice with GST is a tax invoice: seller and buyer with their GSTINs and states,
// the taxable value, then CGST + SGST (same state) or IGST (other state). Simulated invoices say so on the page.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Icon } from '../../../../../components/icons';
import { Badge, Button, Card, Empty, ErrorBanner, PageHeader, Spinner } from '../../../../../components/ui';
import { fmtMoney, IN_STATE_NAME, PLANS, type InvoiceParty, type InvoiceStatus } from '../../../../../lib/api';
import { fmtDate, useInvoice } from '../../../../../lib/billing';

const STATUS: Record<InvoiceStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  paid: { label: 'Paid', tone: 'ok' }, open: { label: 'Open', tone: 'warn' }, failed: { label: 'Payment failed', tone: 'bad' }, void: { label: 'Void', tone: 'neutral' }, refunded: { label: 'Refunded', tone: 'neutral' },
};
const KIND = { subscription: 'Subscription', renewal: 'Renewal', upgrade: 'Upgrade (prorated)', credits: 'Credit pack' } as const;

function Party({ title, p, fallback }: { title: string; p: InvoiceParty | null; fallback: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs uppercase tracking-wide text-fg-3">{title}</p>
      <p className="font-medium">{p?.legalName ?? fallback}</p>
      {p?.address && <p className="whitespace-pre-line text-sm text-fg-2">{p.address}{p.postalCode ? ` ${p.postalCode}` : ''}</p>}
      {p?.state && <p className="text-sm text-fg-2">State: {IN_STATE_NAME[p.state] ?? p.state} ({p.state})</p>}
      {p && !p.state && p.country !== 'IN' && <p className="text-sm text-fg-2">{p.country}</p>}
      {p?.gstin && <p className="text-sm">GSTIN: <span className="font-mono">{p.gstin}</span></p>}
    </div>
  );
}

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const q = useInvoice(id);
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) {
    return (
      <>
        <PageHeader title="Invoice" crumbs={[{ label: 'Admin' }, { label: 'Billing', href: '/billing' }, { label: 'Invoice' }]} />
        {q.error && (q.error as { status?: number }).status !== 404 ? <ErrorBanner error={q.error} /> : <Empty title="Invoice not found" body="It may belong to another workspace." action={<Link href="/billing"><Button variant="secondary">Back to Billing</Button></Link>} />}
      </>
    );
  }
  const i = q.data;
  const st = STATUS[i.status];
  const money = (n: number) => fmtMoney(n, i.currency);
  const gst = i.taxLines.length > 0;
  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="invoice" data-status={i.status} data-currency={i.currency}>
      <div className="print:hidden">
        <PageHeader
          title={`${gst ? 'Tax invoice' : 'Invoice'} ${i.number}`}
          crumbs={[{ label: 'Admin' }, { label: 'Billing', href: '/billing' }, { label: i.number }]}
          actions={<Button variant="secondary" onClick={() => window.print()}><Icon name="download" className="h-4 w-4" />Print or save as PDF</Button>}
        />
      </div>
      <Card className="mx-auto w-full max-w-3xl p-6 sm:p-10 print:max-w-none print:border-0 print:p-0">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <p className="flex items-center gap-2 text-lg font-semibold">
              <span aria-hidden className="grid h-7 w-7 place-items-center rounded-[8px] bg-accent text-white">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4.5v15l13-7.5z" /></svg>
              </span>
              CreatorFlow AI
            </p>
            {gst && <p className="mt-1 text-xs font-medium uppercase tracking-wide text-fg-2">Tax invoice</p>}
          </div>
          <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
            <dt className="text-fg-3">Invoice</dt><dd className="text-right font-mono">{i.number}</dd>
            <dt className="text-fg-3">Issued</dt><dd className="text-right">{fmtDate(i.issuedAt)}</dd>
            <dt className="text-fg-3">Type</dt><dd className="text-right">{KIND[i.kind]}</dd>
            <dt className="text-fg-3">Plan</dt><dd className="text-right">{PLANS[i.planId]?.name ?? i.planId}</dd>
            <dt className="text-fg-3">Status</dt><dd className="text-right"><Badge tone={st.tone}>{st.label}</Badge></dd>
          </dl>
        </div>

        <div className="mt-6 grid gap-6 sm:grid-cols-2">
          {gst && <Party title="From" p={i.seller} fallback="CreatorFlow AI" />}
          <Party title="Billed to" p={i.buyer} fallback={i.workspaceName} />
        </div>

        <table className="mt-8 w-full text-sm">
          <caption className="sr-only">Invoice lines</caption>
          <thead><tr className="border-b border-line-2 text-xs text-fg-3">
            <th scope="col" className="py-2 text-left font-medium">Description</th>
            <th scope="col" className="py-2 pl-4 text-right font-medium">Qty</th>
            <th scope="col" className="py-2 pl-4 text-right font-medium">Unit</th>
            <th scope="col" className="py-2 pl-4 text-right font-medium">Amount</th>
          </tr></thead>
          <tbody>
            {i.lines.map((l, k) => (
              <tr key={k} className="border-b border-line">
                <td className={`py-3 ${l.amountUsd < 0 ? 'text-ok' : ''}`}>{l.description}</td>
                <td className="py-3 pl-4 text-right tabular-nums">{l.quantity}</td>
                <td className="py-3 pl-4 text-right tabular-nums">{money(l.unitUsd)}</td>
                <td className="py-3 pl-4 text-right tabular-nums">{money(l.amountUsd)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {gst && (
              <>
                <tr><th scope="row" colSpan={3} className="pt-4 text-right font-normal text-fg-2">Taxable value</th><td className="pt-4 pl-4 text-right tabular-nums">{money(i.subtotal)}</td></tr>
                {i.taxLines.map((t) => <tr key={t.label}><th scope="row" colSpan={3} className="pt-1 text-right font-normal text-fg-2">{t.label}</th><td className="pt-1 pl-4 text-right tabular-nums">{money(t.amount)}</td></tr>)}
              </>
            )}
            {i.creditApplied > 0 && <tr><th scope="row" colSpan={3} className="pt-1 text-right font-normal text-fg-2">Account credit used</th><td className="pt-1 pl-4 text-right tabular-nums text-ok">−{money(i.creditApplied)}</td></tr>}
            <tr><th scope="row" colSpan={3} className="pt-4 text-right font-medium">Total ({i.currency})</th><td className="pt-4 pl-4 text-right text-lg font-semibold tabular-nums" data-testid="invoice-total">{money(i.totalUsd)}</td></tr>
          </tfoot>
        </table>

        <div className="mt-8 grid gap-1 border-t border-line pt-4 text-sm text-fg-2">
          <p>Service period: {fmtDate(i.periodStart)} – {fmtDate(i.periodEnd)}</p>
          {i.buyer?.country === 'IN' && !gst && i.subtotal > 0 && <p>No GST charged on this invoice.</p>}
          {i.status === 'paid' && i.paidAt && <p>Paid on {fmtDate(i.paidAt)}{i.paymentMethod && <> with {i.paymentMethod.brand} •••• {i.paymentMethod.last4}</>}.</p>}
          {i.status === 'failed' && <p className="text-bad">Not paid: {i.failureReason ?? 'the payment failed'} ({i.attempts} attempt{i.attempts === 1 ? '' : 's'}). <Link href="/billing" className="underline underline-offset-2 print:hidden">Update the card in Billing</Link>.</p>}
          {i.status === 'void' && <p>This invoice was voided and is not due.</p>}
          {i.creditNotes.map((c) => <p key={c.id} data-testid="credit-note">Credit note <span className="font-mono">{c.number}</span> on {fmtDate(c.createdAt)}: {money(c.total)} {c.kind !== 'refund' ? 'added as account credit' : c.refundStatus === 'failed' ? 'refund failed (not refunded)' : c.refundStatus === 'processed' ? 'refunded' : 'refund on its way (usually 5–7 working days)'}{c.taxTotal > 0 ? ` (incl. ${money(c.taxTotal)} GST)` : ''}. {c.reason}</p>)}
          {i.simulated && <p className="mt-2 rounded-ctl bg-surface-2 px-3 py-2 text-xs text-fg-3">Simulated payment (test mode): no money was charged.</p>}
        </div>
      </Card>
    </div>
  );
}
