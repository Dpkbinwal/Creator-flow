// Razorpay Payment Links (India: cards, UPI, netbanking). REST API with Basic auth (key_id:key_secret).
// Formats checked against Razorpay's docs (payments/payment-links/apis, webhooks/payloads/payment-links):
// - Create: POST /v1/payment_links {amount (smallest unit), currency, reference_id (≤40), description, customer, notify,
//   callback_url, callback_method:'get', expire_by (unix s, ≥15 min ahead)} → {id, short_url, status}.
// - Browser return: razorpay_payment_id, razorpay_payment_link_id, razorpay_payment_link_reference_id,
//   razorpay_payment_link_status, razorpay_signature = HMAC-SHA256(key_secret, "link_id|reference_id|status|payment_id")
//   as hex (verified against the docs' own test vector).
// - Webhook: X-Razorpay-Signature = HMAC-SHA256(webhook_secret, raw request body) as hex.
import { createHmac, timingSafeEqual } from 'crypto';
import { PermanentError, TransientError } from '@cf/shared';
import { config } from '../../../platform/config';
import type { ChargeResult, LinkInput, LinkReturn, PaymentLink, PaymentsProvider } from './payments';

export interface RazorpayOptions {
  keyId: string;
  keySecret: string;
  webhookSecret?: string;
  currency: 'INR' | 'USD';
  /** Plans are priced in USD; for INR the owner sets the conversion rate used at checkout. */
  fxInrPerUsd?: number;
  apiUrl: string;
  fetch?: typeof fetch;
}

const hmacHex = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');
function safeEqualHex(a: string, b: string) {
  if (!/^[0-9a-f]+$/i.test(a) || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export class RazorpayPayments implements PaymentsProvider {
  readonly id = 'razorpay' as const;
  constructor(private readonly o: RazorpayOptions) {
    if (o.currency === 'INR' && !o.fxInrPerUsd) throw new Error('RAZORPAY_FX_INR_PER_USD must be set when RAZORPAY_CURRENCY=INR (plans are priced in USD).');
  }

  minorUnits(amountUsd: number) {
    return this.o.currency === 'INR' ? Math.round(amountUsd * this.o.fxInrPerUsd! * 100) : Math.round(amountUsd * 100);
  }

  /** No stored e-mandate: nothing is charged off-session; the invoice waits for a payment by link. */
  async charge(_card: unknown, amountUsd: number, key: string): Promise<ChargeResult> {
    if (amountUsd <= 0) return { ok: true, ref: `free_${key.slice(-12)}` };
    return { ok: false, pending: true, reason: 'Awaiting payment by link.' };
  }

  async createLink(i: LinkInput): Promise<PaymentLink> {
    const amount = this.minorUnits(i.amountUsd);
    if (this.o.currency === 'INR' && amount < 100) throw PermanentError('Razorpay needs at least ₹1 per payment.');
    const body = {
      amount, currency: this.o.currency, accept_partial: false,
      reference_id: i.reference.slice(0, 40), description: i.description.slice(0, 2048),
      ...(i.customer ? { customer: { name: i.customer.name, email: i.customer.email } } : {}),
      notify: { sms: false, email: false }, reminder_enable: false,
      callback_url: i.callbackUrl, callback_method: 'get',
      expire_by: Math.floor(i.expiresAt.getTime() / 1000),
    };
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(`${this.o.apiUrl}/v1/payment_links`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${this.o.keyId}:${this.o.keySecret}`).toString('base64')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw TransientError('Could not reach Razorpay. Try again in a minute.');
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string; short_url?: string; error?: { description?: string } };
    if (res.status >= 500) throw TransientError(`Razorpay is unavailable (${res.status}).`);
    if (!res.ok || !json.id || !json.short_url) throw PermanentError(`Razorpay refused the payment link (${res.status}): ${json.error?.description ?? 'unknown error'}`);
    return { id: json.id, url: json.short_url };
  }

  verifyReturn(q: Record<string, string | undefined>): LinkReturn {
    const paymentId = q.razorpay_payment_id ?? null;
    const linkId = q.razorpay_payment_link_id ?? null;
    const reference = q.razorpay_payment_link_reference_id ?? null;
    const status = q.razorpay_payment_link_status ?? null;
    const sig = q.razorpay_signature ?? '';
    if (!paymentId || !linkId || reference === null || !status) return { valid: false, paid: false, paymentId, linkId, reference };
    const valid = safeEqualHex(sig, hmacHex(this.o.keySecret, `${linkId}|${reference}|${status}|${paymentId}`));
    return { valid, paid: valid && status === 'paid', paymentId, linkId, reference };
  }

  verifyWebhook(raw: Buffer, signature: string | undefined): boolean {
    if (!this.o.webhookSecret || !signature) return false;
    return safeEqualHex(signature, hmacHex(this.o.webhookSecret, raw));
  }
}

/** Razorpay when its keys are configured; otherwise the simulated provider (test cards). */
export function razorpayFromConfig(fetchImpl?: typeof fetch): RazorpayPayments | null {
  if (!config.RAZORPAY_KEY_ID || !config.RAZORPAY_KEY_SECRET) return null;
  return new RazorpayPayments({
    keyId: config.RAZORPAY_KEY_ID, keySecret: config.RAZORPAY_KEY_SECRET, webhookSecret: config.RAZORPAY_WEBHOOK_SECRET,
    currency: config.RAZORPAY_CURRENCY, fxInrPerUsd: config.RAZORPAY_FX_INR_PER_USD, apiUrl: config.RAZORPAY_API_URL, fetch: fetchImpl,
  });
}
