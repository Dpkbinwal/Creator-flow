import { randomToken } from '../../../platform/crypto';
import { SIM_CARDS, type SimCard } from '@cf/shared';

/** A stored card: only what a receipt shows. Real card data stays with the payment provider. */
export interface Card { brand: string; last4: string }
/** `pending`: nothing was charged off-session; the invoice waits for the customer to pay it (pay-by-link providers). */
export type ChargeResult = { ok: true; ref: string } | { ok: false; reason: string; pending?: boolean };

/** A hosted payment page for one amount (Razorpay Payment Link). */
export interface PaymentLink { id: string; url: string }
/** What the provider's browser return proves (the signature is checked before anything is trusted). */
export interface LinkReturn { valid: boolean; paid: boolean; paymentId: string | null; linkId: string | null; reference: string | null }
export interface LinkInput { amountUsd: number; description: string; reference: string; callbackUrl: string; customer: { name: string; email: string } | null; expiresAt: Date }

/**
 * Payment provider boundary.
 * - Simulated: test-mode cards (4242 charged, 0002 declined) on our own checkout page; stored "cards" are charged
 *   off-session at renewal.
 * - Razorpay (India): hosted Payment Links (cards, UPI, netbanking). Off-session card charges need RBI e-mandates,
 *   so renewals issue an open invoice that the customer pays by link (charge() answers `pending`).
 */
export interface PaymentsProvider {
  readonly id: 'simulated' | 'razorpay';
  /** Off-session charge. Must be idempotent per `key` (the invoice's idempotency key). */
  charge(card: Card | null, amountUsd: number, key: string): Promise<ChargeResult>;
  /** Hosted checkout for providers that have one. */
  createLink?(i: LinkInput): Promise<PaymentLink>;
  /** Checks the signature on the browser return from the hosted page. */
  verifyReturn?(q: Record<string, string | undefined>): LinkReturn;
  /** Checks a webhook's signature against the raw request body. */
  verifyWebhook?(raw: Buffer, signature: string | undefined): boolean;
  /** The amount the provider will charge for `amountUsd`, in its smallest currency unit (to verify paid webhooks). */
  minorUnits?(amountUsd: number): number;
}

export class SimulatedPayments implements PaymentsProvider {
  readonly id = 'simulated' as const;
  async charge(card: Card | null, amountUsd: number, key: string): Promise<ChargeResult> {
    if (amountUsd <= 0) return { ok: true, ref: `sim_free_${key.slice(-12)}` };
    if (!card) return { ok: false, reason: 'No card on file.' };
    const sim = SIM_CARDS[card.last4 as SimCard];
    if (!sim) return { ok: false, reason: 'Unknown test card.' };
    if (sim.outcome === 'declines') return { ok: false, reason: 'Card declined (simulated test card •••• 0002).' };
    return { ok: true, ref: `sim_ch_${randomToken(9)}` };
  }
}
