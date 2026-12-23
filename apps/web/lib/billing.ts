'use client';
// Data layer for Billing & usage (Phase 9). The workspace's `billing.updated` event (checkout, plan change, renewal,
// card update) invalidates every billing query, so a renewal or a payment in another tab shows up at once.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type BillingInterval, type BillingProfileBody, type BillingSummary, type LimitsView, type CheckoutResult, type ClientStatementsView, type InvoiceView, type PlanId, type QuoteView } from './api';
import { useLive } from './live';

export const bk = {
  all: ['billing'] as const,
  summary: ['billing', 'summary'] as const,
  invoices: ['billing', 'invoices'] as const,
  invoice: (id: string) => ['billing', 'invoice', id] as const,
  statements: (month: string, markup: number) => ['billing', 'statements', month, markup] as const,
};

/** GET /billing/limits: effective limits (plan + support overrides) and current use, incl. seats and runs at once. */
export const useLimits = (enabled = true) => useQuery({ queryKey: ['billing', 'limits'] as const, queryFn: async () => (await api<LimitsView>('/billing/limits')).data, enabled });
export const useBillingSummary = () => useQuery({ queryKey: bk.summary, queryFn: async () => (await api<BillingSummary>('/billing')).data });
export const useInvoices = () => useQuery({ queryKey: bk.invoices, queryFn: async () => (await api<{ items: InvoiceView[] }>('/billing/invoices')).data.items });
export const useInvoice = (id: string) => useQuery({ queryKey: bk.invoice(id), queryFn: async () => (await api<InvoiceView>(`/billing/invoices/${id}`)).data, retry: false });
export const useStatements = (month: string, markup: number) =>
  useQuery({
    queryKey: bk.statements(month, markup),
    queryFn: async () => (await api<ClientStatementsView>(`/billing/statements?month=${month}&markupPct=${markup}`)).data,
    placeholderData: (prev) => prev,
  });
export const statementsCsvUrl = (month: string, markup: number) => `/api/v1/billing/statements.csv?month=${month}&markupPct=${markup}`;
export const useBillingLive = () => useLive('workspace', [[...bk.all], ['budgets'], ['dashboard']], ['billing.updated']);

/** Starts a checkout and sends the browser to the payment provider's page (simulated: test cards). */
export function useCheckout() {
  return useMutation({
    mutationFn: async (body: { mode: 'plan'; planId: PlanId; interval?: BillingInterval; coupon?: string } | { mode: 'card' }) => (await api<CheckoutResult>('/billing/checkout', { method: 'POST', body })).data,
    onSuccess: (r) => { window.location.assign(r.url); },
  });
}

function useBillingAction<B>(path: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body?: B) => (await api<BillingSummary>(path, { method: 'POST', body: body ?? {} })).data,
    onSuccess: (d) => { qc.setQueryData(bk.summary, d); void qc.invalidateQueries({ queryKey: bk.invoices }); },
  });
}
export const useChangePlan = () => useBillingAction<{ planId: PlanId; interval?: BillingInterval }>('/billing/plan');

/** POST /billing/quote: what a checkout would charge now (plan, discount code, GST). */
export const useQuote = (q: { planId: PlanId; interval: BillingInterval; coupon?: string } | null) =>
  useQuery({
    queryKey: ['billing', 'quote', q?.planId, q?.interval, q?.coupon ?? ''] as const,
    enabled: !!q,
    queryFn: async () => (await api<QuoteView>('/billing/quote', { method: 'POST', body: q! })).data,
    retry: false,
  });

/** PUT /billing/profile: who invoices are made out to (India → INR with GST). */
export function useSaveProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: BillingProfileBody) => (await api<BillingSummary>('/billing/profile', { method: 'PUT', body })).data,
    onSuccess: (d) => { qc.setQueryData(bk.summary, d); void qc.invalidateQueries({ queryKey: ['billing', 'quote'] }); },
  });
}
export const useCancel = () => useBillingAction('/billing/cancel');
export const useResume = () => useBillingAction('/billing/resume');

// ───────── formatting ─────────
export const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const usdShort = (n: number) => (n >= 1000 ? `$${(n / 1000).toFixed(1)}K` : n >= 100 ? `$${Math.round(n)}` : usd(n));
export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
export const monthName = (m: string, style: 'short' | 'long' = 'short') =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', style === 'long' ? { month: 'long', year: 'numeric', timeZone: 'UTC' } : { month: 'short', timeZone: 'UTC' });
export const daysLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
