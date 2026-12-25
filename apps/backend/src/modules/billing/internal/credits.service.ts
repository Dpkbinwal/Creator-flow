import { Injectable } from '@nestjs/common';
import {
  CREDIT_PACKS, CREDIT_USD, PACK_VALID_DAYS, PLAN_CREDITS, PLAN_TIERS, creditPack,
  type CreditLedgerEntryView, type CreditLedgerKind, type CreditLedgerPage, type CreditWalletView, type CreditsNeededDetails, type Currency, type PlanId, type QualityTier,
} from '@cf/shared';
import { Prisma, type CreditWallet } from '@prisma/client';
import { randomUUID } from 'crypto';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { EntitlementsService } from './entitlements.service';

type Tx = Prisma.TransactionClient;
const DAY = 86_400_000;

/**
 * docs/34 §4: credits on top of plans. One wallet per workspace:
 * - planBalance: this period's plan grant (PLAN_CREDITS), replaced at the next period (the rest expires);
 * - packBalance: purchased packs (spent after plan credits);
 * - held: set aside for paid-tier runs in progress (a hold per run, placed at start from the estimate).
 * Every change writes one append-only ledger row with the balances after it, unique per idempotency key, under a
 * row lock on the wallet, so concurrent calls are applied one after another and a retried call is charged once.
 * Credits are spent per paid style call (EngineService.recordUsage, the same transaction as its ai_usage row), so the
 * ledger always reconciles with ai_usage. A run's unspent hold is released when the run ends.
 * Depends on Prisma (+ the plan) only: lives in EntitlementsModule so orchestration can use it without cycles.
 */
@Injectable()
export class CreditsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** The quality tiers a workspace's plan allows. */
  async tiers(workspaceId: string, db: Tx | PrismaService = this.prisma): Promise<QualityTier[]> {
    const { planId } = await this.entitlements.plan(workspaceId, db);
    return [...PLAN_TIERS[planId]];
  }

  // ───────────────────────── reads ─────────────────────────

  /** GET /credits/wallet (applies a due plan grant first). */
  async wallet(workspaceId: string): Promise<CreditWalletView> {
    return this.prisma.$transaction(async (tx) => {
      const w = await this.refreshed(tx, workspaceId);
      const { planId } = await this.entitlements.plan(workspaceId, tx);
      return this.view(w, planId);
    });
  }

  /** GET /credits/ledger: newest first. */
  async ledger(workspaceId: string, q: { cursor?: string; limit: number }): Promise<CreditLedgerPage> {
    const rows = await this.prisma.creditLedger.findMany({
      where: { workspaceId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, q.limit);
    return {
      entries: page.map((r): CreditLedgerEntryView => ({
        id: r.id, kind: r.kind as CreditLedgerKind, credits: r.credits, planAfter: r.planAfter, packAfter: r.packAfter, heldAfter: r.heldAfter,
        runId: r.runId, packId: r.packId, reason: r.reason, createdAt: r.createdAt.toISOString(),
      })),
      nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null,
    };
  }

  /** What one run has spent so far (credits). */
  async spentOnRun(runId: string, db: Tx | PrismaService = this.prisma): Promise<number> {
    const r = await db.creditLedger.aggregate({ where: { runId, kind: 'spend' }, _sum: { credits: true } });
    return -(r._sum.credits ?? 0);
  }

  // ───────────────────────── run holds (start → spend → end) ─────────────────────────

  /**
   * At run start, in the start transaction: sets `credits` aside for the run, or throws 402 CREDITS_NEEDED when the
   * wallet cannot cover it. A run of 0 credits (Standard tier) holds nothing.
   */
  async hold(tx: Tx, workspaceId: string, runId: string, credits: number, reason: string): Promise<void> {
    if (credits <= 0) return;
    const w = await this.refreshed(tx, workspaceId);
    const available = w.planBalance + w.packBalance - w.held;
    if (available < credits) {
      const details: CreditsNeededDetails = { needed: credits, available: Math.max(0, available), packs: CREDIT_PACKS };
      throw Errors.creditsNeeded(details, `This video needs about ${credits} credits; ${Math.max(0, available)} are available. Top up or choose the Standard tier.`);
    }
    await tx.creditHold.create({ data: { runId, workspaceId, credits, remaining: credits } });
    await this.write(tx, w, { kind: 'hold', credits, held: credits, runId, reason, key: `hold:${runId}` });
  }

  /**
   * One paid style call, in the transaction that records its ai_usage row (`key` = that row's idempotency key, so a
   * replay is never charged twice). Plan credits go first, then purchased ones; the run's hold shrinks by the same
   * amount. A run that spends past its estimate still finishes: the purchased balance may go below 0 and the next pack
   * pays it back. Returns the credits charged (0 when already charged).
   */
  async spend(tx: Tx, c: { workspaceId: string; runId: string | null; credits: number; costUsd: number; key: string; reason: string }): Promise<number> {
    if (c.credits <= 0) return 0;
    const w = await this.locked(tx, c.workspaceId);
    if (await tx.creditLedger.findUnique({ where: { idempotencyKey: `spend:${c.key}` }, select: { id: true } })) return 0;
    const fromPlan = Math.min(Math.max(0, w.planBalance), c.credits);
    let fromHold = 0;
    if (c.runId) {
      const h = await tx.creditHold.findUnique({ where: { runId: c.runId } });
      if (h && h.status === 'open' && h.remaining > 0) {
        fromHold = Math.min(h.remaining, c.credits);
        await tx.creditHold.update({ where: { runId: c.runId }, data: { remaining: { decrement: fromHold } } });
      }
    }
    await this.write(tx, w, { kind: 'spend', credits: -c.credits, plan: -fromPlan, pack: -(c.credits - fromPlan), held: -fromHold, runId: c.runId, costUsd: c.costUsd, reason: c.reason, key: `spend:${c.key}` });
    return c.credits;
  }

  /** When a run ends (completed, failed or stopped): what is left of its hold goes back to the wallet. */
  async release(tx: Tx, runId: string, reason: string): Promise<void> {
    const h = await tx.creditHold.findUnique({ where: { runId } });
    if (!h || h.status !== 'open') return;
    const w = await this.locked(tx, h.workspaceId);
    await tx.creditHold.update({ where: { runId }, data: { status: 'closed', remaining: 0, closedAt: new Date() } });
    await this.write(tx, w, { kind: 'release', credits: -h.remaining, held: -Math.min(h.remaining, w.held), runId, reason, key: `release:${runId}` });
  }

  /** Credits given back for one call (e.g. a clip QC rejected twice): to purchased credits, once per key. */
  async refund(tx: Tx, c: { workspaceId: string; runId: string | null; credits: number; key: string; reason: string }): Promise<void> {
    if (c.credits <= 0) return;
    const w = await this.locked(tx, c.workspaceId);
    if (await tx.creditLedger.findUnique({ where: { idempotencyKey: `refund:${c.key}` }, select: { id: true } })) return;
    await this.write(tx, w, { kind: 'refund', credits: c.credits, pack: c.credits, runId: c.runId, reason: c.reason, key: `refund:${c.key}` });
  }

  // ───────────────────────── purchases and adjustments ─────────────────────────

  /** A paid credit pack (in the checkout's transaction, keyed by its invoice: applied once). */
  async purchase(tx: Tx, p: { workspaceId: string; packId: string; invoiceId: string; amount: number; currency: Currency; paymentRef: string }): Promise<void> {
    const pack = creditPack(p.packId);
    if (!pack) throw Errors.notFound('Credit pack');
    const w = await this.refreshed(tx, p.workspaceId);
    if (await tx.creditLedger.findUnique({ where: { idempotencyKey: `purchase:${p.invoiceId}` }, select: { id: true } })) return;
    await tx.creditPurchase.create({
      data: { workspaceId: p.workspaceId, packId: pack.id, credits: pack.credits, invoiceId: p.invoiceId, amount: p.amount, currency: p.currency, paymentRef: p.paymentRef, expiresAt: new Date(Date.now() + PACK_VALID_DAYS * DAY) },
    });
    await this.write(tx, w, { kind: 'purchase', credits: pack.credits, pack: pack.credits, packId: pack.id, reason: `Bought ${pack.label}`, key: `purchase:${p.invoiceId}` });
  }

  /** Super admin: add (or take) credits by hand. Goes to purchased credits (they do not expire with the period). */
  async adjust(workspaceId: string, credits: number, reason: string): Promise<CreditWalletView> {
    return this.prisma.$transaction(async (tx) => {
      const w = await this.refreshed(tx, workspaceId);
      const after = await this.write(tx, w, { kind: 'adjust', credits, pack: credits, reason, key: `adjust:${randomUUID()}` });
      const { planId } = await this.entitlements.plan(workspaceId, tx);
      return this.view(after, planId);
    });
  }

  // ───────────────────────── internals ─────────────────────────

  /** The wallet row, created on first use and locked for this transaction. */
  private async locked(tx: Tx, workspaceId: string): Promise<CreditWallet> {
    await tx.$executeRaw`INSERT INTO credit_wallets (workspace_id) VALUES (${workspaceId}::uuid) ON CONFLICT (workspace_id) DO NOTHING`;
    await tx.$queryRaw`SELECT 1 FROM credit_wallets WHERE workspace_id = ${workspaceId}::uuid FOR UPDATE`;
    return tx.creditWallet.findUniqueOrThrow({ where: { workspaceId } });
  }

  /**
   * Locked, with this period's plan grant applied: when the plan's period has moved on (or the first time), what is
   * left of the old grant expires and the plan's credits are granted for the new period. Without a paid subscription
   * the period rolls every 30 days from the trial's end.
   */
  private async refreshed(tx: Tx, workspaceId: string): Promise<CreditWallet> {
    let w = await this.locked(tx, workspaceId);
    const { planId, periodEnd } = await this.entitlements.plan(workspaceId, tx);
    const now = Date.now();
    let end = periodEnd.getTime();
    if (end <= now) end += Math.ceil((now - end + 1) / (30 * DAY)) * 30 * DAY;
    if (w.planPeriodEnd && w.planPeriodEnd.getTime() >= end) return w;
    const endIso = new Date(end).toISOString();
    if (w.planBalance > 0) {
      w = await this.write(tx, w, { kind: 'expire', credits: -w.planBalance, plan: -w.planBalance, reason: 'Plan credits of the last period expired', key: `expire:${workspaceId}:${endIso}` });
    }
    const grant = PLAN_CREDITS[planId] ?? 0;
    w = await this.write(tx, w, { kind: 'grant', credits: grant, plan: grant, reason: `${grant.toLocaleString('en-US')} plan credits for the period to ${endIso.slice(0, 10)}`, key: `grant:${workspaceId}:${endIso}`, periodEnd: new Date(end) });
    return w;
  }

  /** Applies one change to the wallet and writes its ledger row (balances after it). The wallet must be locked. */
  private async write(
    tx: Tx, w: CreditWallet,
    e: { kind: CreditLedgerKind; credits: number; plan?: number; pack?: number; held?: number; runId?: string | null; packId?: string; costUsd?: number; reason: string; key: string; periodEnd?: Date },
  ): Promise<CreditWallet> {
    const plan = Math.max(0, w.planBalance + (e.plan ?? 0));
    const pack = w.packBalance + (e.pack ?? 0);
    const held = Math.max(0, w.held + (e.held ?? 0));
    const ins = await tx.creditLedger.createMany({
      data: [{
        workspaceId: w.workspaceId, kind: e.kind, credits: e.credits, planAfter: plan, packAfter: pack, heldAfter: held, runId: e.runId ?? null, packId: e.packId ?? null,
        costUsd: e.costUsd !== undefined ? new Prisma.Decimal(e.costUsd.toFixed(6)) : null, reason: e.reason.slice(0, 300), idempotencyKey: e.key,
      }],
      skipDuplicates: true,
    });
    if (!ins.count) return w; // already applied
    return tx.creditWallet.update({
      where: { workspaceId: w.workspaceId },
      data: { planBalance: plan, packBalance: pack, held, ...(e.periodEnd ? { planPeriodEnd: e.periodEnd } : {}) },
    });
  }

  private view(w: CreditWallet, planId: PlanId): CreditWalletView {
    return {
      planId, planBalance: w.planBalance, packBalance: w.packBalance, held: w.held, available: w.planBalance + w.packBalance - w.held,
      planGrant: PLAN_CREDITS[planId] ?? 0, planPeriodEnd: w.planPeriodEnd?.toISOString() ?? null, tiers: [...PLAN_TIERS[planId]], creditUsd: CREDIT_USD,
    };
  }
}
