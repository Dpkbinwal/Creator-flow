// Pure pricing rules (Plans & pricing, Phase 2): GST on invoices to Indian customers, and coupons.
// No I/O here, so the rules are easy to test and the billing service stays about money flow.
import type { Coupon } from '@prisma/client';
import { couponSummary, fmtMoney, IN_STATE_NAME, type BillingInterval, type CouponKind, type Currency, type InvoiceLine, type InvoiceParty, type PlanId, type TaxLine } from '@cf/shared';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The seller side of a tax invoice and the GST rate (Admin → Plans & pricing → Tax). */
export interface TaxSettings { gstRatePct: number; sellerLegalName: string | null; sellerGstin: string | null; sellerState: string | null; sellerAddress: string | null; reportingInrPerUsd: number | null }
export const DEFAULT_TAX: TaxSettings = { gstRatePct: 18, sellerLegalName: null, sellerGstin: null, sellerState: null, sellerAddress: null, reportingInrPerUsd: null };

/**
 * A credit note's share of an invoice: `amount` (incl. GST) split over the invoice's taxable value and tax lines in the
 * invoice's own proportions, so the GST returned matches the GST charged.
 */
export function creditSplit(amount: number, inv: { subtotal: number; taxTotal: number; taxLines: TaxLine[] }) {
  const gross = inv.subtotal + inv.taxTotal;
  if (gross <= 0 || inv.taxTotal <= 0) return { subtotal: round2(amount), taxLines: [] as TaxLine[], taxTotal: 0 };
  const taxLines = inv.taxLines.map((t) => ({ ...t, amount: round2((amount * t.amount) / gross) }));
  const taxTotal = round2(taxLines.reduce((s, t) => s + t.amount, 0));
  return { subtotal: round2(amount - taxTotal), taxLines, taxTotal };
}

/**
 * GST on a supply to a buyer in India: CGST + SGST (half each) when the buyer is in the seller's state, IGST otherwise
 * (also when the seller's state is not set). Buyers outside India, or without a billing profile, pay no GST
 * (export of services). Each line is rounded to the paisa / cent.
 */
export function gstLines(subtotal: number, buyer: Pick<InvoiceParty, 'country' | 'state'> | null, tax: TaxSettings): TaxLine[] {
  if (!buyer || buyer.country !== 'IN' || subtotal <= 0 || tax.gstRatePct <= 0) return [];
  const rate = tax.gstRatePct;
  if (tax.sellerState && buyer.state === tax.sellerState) {
    const half = rate / 2;
    const each = round2((subtotal * half) / 100);
    return [{ label: `CGST ${half}%`, ratePct: half, amount: each }, { label: `SGST ${half}%`, ratePct: half, amount: each }];
  }
  return [{ label: `IGST ${rate}%`, ratePct: rate, amount: round2((subtotal * rate) / 100) }];
}

export const sellerParty = (t: TaxSettings): InvoiceParty | null =>
  t.sellerLegalName ? { legalName: t.sellerLegalName, country: 'IN', state: t.sellerState, gstin: t.sellerGstin, address: t.sellerAddress } : null;
export const stateName = (code: string | null | undefined) => (code ? IN_STATE_NAME[code] ?? code : null);

/** Why a coupon cannot be redeemed now for this plan and period, or null when it can. */
export function couponRefusal(c: Coupon, planId: PlanId, interval: BillingInterval, now = new Date()): string | null {
  if (!c.active) return 'This code is no longer active.';
  if (c.expiresAt && c.expiresAt <= now) return 'This code has expired.';
  if (c.maxRedemptions !== null && c.redemptions >= c.maxRedemptions) return 'This code has been used up.';
  return couponMismatch(c, planId, interval);
}
/** Whether a coupon (already redeemed) covers this plan and billing period. */
export function couponMismatch(c: Pick<Coupon, 'planIds' | 'intervals'>, planId: PlanId, interval: BillingInterval): string | null {
  if (c.planIds.length && !c.planIds.includes(planId)) return 'This code does not apply to this plan.';
  if (c.intervals.length && !c.intervals.includes(interval)) return `This code applies to ${interval === 'year' ? 'monthly' : 'yearly'} billing only.`;
  return null;
}

/** The discount a coupon gives on a plan charge, never more than the charge. */
export function couponDiscount(c: Pick<Coupon, 'kind' | 'percentOff' | 'amountOffUsd' | 'amountOffInr'>, base: number, currency: Currency): number {
  if (base <= 0) return 0;
  const off = c.kind === 'percent' ? (base * Number(c.percentOff ?? 0)) / 100 : Number((currency === 'INR' ? c.amountOffInr : c.amountOffUsd) ?? 0);
  return round2(Math.min(base, off));
}
export function discountLine(c: Coupon, amount: number, currency: Currency): InvoiceLine {
  const what = c.kind === 'percent' ? `${Number(c.percentOff)}% off` : `${fmtMoney(amount, currency)} off`;
  return { description: `Discount ${c.code} (${what})`, quantity: 1, unitUsd: -amount, amountUsd: -amount };
}
export const couponText = (c: Coupon) => couponSummary({ kind: c.kind as CouponKind, percentOff: c.percentOff === null ? null : Number(c.percentOff), amountOffUsd: c.amountOffUsd === null ? null : Number(c.amountOffUsd), amountOffInr: c.amountOffInr === null ? null : Number(c.amountOffInr), durationPeriods: c.durationPeriods });
