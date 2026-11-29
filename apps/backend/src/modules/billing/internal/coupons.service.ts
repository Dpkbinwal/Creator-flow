// Admin → Coupons (Plans & pricing, Phase 2): discount codes created by CreatorFlow staff. A coupon's discount never
// changes once created (invoices already reference it); staff can switch it off or change its limits. Customers enter a
// code at checkout; staff can also give a code to one workspace (BillingService.adminApplyCoupon).
import { Injectable } from '@nestjs/common';
import type { Coupon } from '@prisma/client';
import type { BillingInterval, CouponKind, CouponView, CreateCouponBody, PlanId, UpdateCouponBody } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { couponText } from './pricing';

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

@Injectable()
export class CouponsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<CouponView[]> {
    const [rows, uses] = await Promise.all([
      this.prisma.coupon.findMany({ orderBy: { createdAt: 'desc' } }),
      this.prisma.subscription.groupBy({ by: ['couponId'], where: { couponId: { not: null } }, _count: { _all: true } }),
    ]);
    return rows.map((c) => this.view(c, uses.find((u) => u.couponId === c.id)?._count._all ?? 0));
  }

  async create(b: CreateCouponBody, userId: string): Promise<CouponView> {
    if (await this.prisma.coupon.findUnique({ where: { code: b.code } })) throw Errors.conflict(`The code ${b.code} already exists.`);
    const c = await this.prisma.coupon.create({
      data: {
        code: b.code, description: b.description ?? null, kind: b.kind,
        percentOff: b.kind === 'percent' ? b.percentOff! : null,
        amountOffUsd: b.kind === 'amount' ? b.amountOffUsd! : null,
        amountOffInr: b.kind === 'amount' ? b.amountOffInr! : null,
        durationPeriods: b.durationPeriods, maxRedemptions: b.maxRedemptions ?? null,
        expiresAt: b.expiresAt ? new Date(b.expiresAt) : null, planIds: b.planIds, intervals: b.intervals, createdBy: userId,
      },
    });
    return this.view(c, 0);
  }

  async update(id: string, b: UpdateCouponBody): Promise<{ before: CouponView; after: CouponView }> {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw Errors.notFound('Coupon');
    if (b.maxRedemptions != null && b.maxRedemptions < c.redemptions) throw Errors.validation([{ path: ['maxRedemptions'], message: `It has already been used ${c.redemptions} times.` }]);
    const updated = await this.prisma.coupon.update({
      where: { id },
      data: {
        ...(b.active !== undefined ? { active: b.active } : {}),
        ...(b.description !== undefined ? { description: b.description } : {}),
        ...(b.maxRedemptions !== undefined ? { maxRedemptions: b.maxRedemptions } : {}),
        ...(b.expiresAt !== undefined ? { expiresAt: b.expiresAt ? new Date(b.expiresAt) : null } : {}),
      },
    });
    const inUse = await this.prisma.subscription.count({ where: { couponId: id } });
    return { before: this.view(c, inUse), after: this.view(updated, inUse) };
  }

  view(c: Coupon, inUse: number): CouponView {
    return {
      id: c.id, code: c.code, description: c.description, kind: c.kind as CouponKind,
      percentOff: num(c.percentOff), amountOffUsd: num(c.amountOffUsd), amountOffInr: num(c.amountOffInr),
      durationPeriods: c.durationPeriods, maxRedemptions: c.maxRedemptions, redemptions: c.redemptions, expiresAt: c.expiresAt?.toISOString() ?? null,
      planIds: c.planIds as PlanId[], intervals: c.intervals as BillingInterval[], active: c.active, createdAt: c.createdAt.toISOString(),
      inUse, summary: couponText(c),
    };
  }
}
