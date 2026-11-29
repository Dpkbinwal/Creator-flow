import { Body, Controller, Get, Headers, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, type RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { BillingProfileBody, ChangePlanBody, CheckoutBody, QuoteBody, StatementsQuery } from '@cf/shared';
import { billingSimulation } from '../../../platform/config';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, Public, Roles } from '../../auth/public';
import { BillingService } from './billing.service';
import { EntitlementsService } from './entitlements.service';

/** Billing & usage (docs/18 Admin › Billing). Admins only; the simulated checkout page is public behind a one-time token. */
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService, private readonly entitlements: EntitlementsService) {}

  /** Effective plan limits (plan + super-admin overrides) and current use: Billing → Plan and payment. */
  @Get('limits')
  @Roles('admin')
  limits(@CurrentAuth() a: AuthContext) {
    return this.entitlements.snapshot(a.workspaceId);
  }

  @Get()
  @Roles('admin')
  summary(@CurrentAuth() a: AuthContext) {
    return this.billing.summary(a);
  }

  /** Who invoices are made out to: India → INR with GST; elsewhere USD. */
  @Get('profile')
  @Roles('admin')
  profile(@CurrentAuth() a: AuthContext) {
    return this.billing.profile(a);
  }

  @Put('profile')
  @Roles('admin')
  saveProfile(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.billing.saveProfile(a, parse(BillingProfileBody, body));
  }

  /** What a checkout would charge now (price, discount code, GST), before paying. */
  @Post('quote')
  @Roles('admin')
  @HttpCode(200)
  quote(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.billing.quotePreview(a, parse(QuoteBody, body));
  }

  @Post('checkout')
  @Roles('admin')
  @HttpCode(200)
  checkout(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.billing.checkout(a, parse(CheckoutBody, body));
  }

  /** The payment provider sends the browser back here (Pay, Save card or Cancel). */
  @Get('checkout/return')
  @Roles('admin')
  async checkoutReturn(@CurrentAuth() a: AuthContext, @Query() q: Record<string, string | undefined>, @Res() res: Response) {
    res.redirect(302, await this.billing.complete(a, q));
  }

  /** Simulation only: the stand-in for the provider's hosted checkout page. */
  @Public()
  @Get('sim-checkout/:token')
  async simCheckout(@Param('token') token: string, @Res() res: Response) {
    if (!billingSimulation) throw new NotFoundException();
    res.type('html').set('Cache-Control', 'no-store').send(await this.billing.checkoutPage(token));
  }

  /** Razorpay webhook (payment_link.paid). Public; trusted only after the X-Razorpay-Signature check over the raw body. */
  @Public()
  @Post('webhooks/razorpay')
  @HttpCode(200)
  razorpayWebhook(@Req() req: Request, @Headers('x-razorpay-signature') signature: string | undefined) {
    // The exact bytes Razorpay signed (NestFactory.create(..., { rawBody: true })). Without them the signature cannot match.
    const raw = (req as RawBodyRequest<Request>).rawBody ?? Buffer.alloc(0);
    return this.billing.razorpayWebhook(raw, signature);
  }

  @Post('plan')
  @Roles('admin')
  @HttpCode(200)
  changePlan(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.billing.changePlan(a, parse(ChangePlanBody, body));
  }

  @Post('cancel')
  @Roles('admin')
  @HttpCode(200)
  cancel(@CurrentAuth() a: AuthContext) {
    return this.billing.cancel(a);
  }

  @Post('resume')
  @Roles('admin')
  @HttpCode(200)
  resume(@CurrentAuth() a: AuthContext) {
    return this.billing.resume(a);
  }

  @Get('invoices')
  @Roles('admin')
  invoices(@CurrentAuth() a: AuthContext) {
    return this.billing.invoices(a);
  }

  @Get('invoices/:id')
  @Roles('admin')
  invoice(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.invoice(a, id);
  }

  @Get('statements')
  @Roles('admin')
  statements(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.billing.statements(a, parse(StatementsQuery, q));
  }

  @Get('statements.csv')
  @Roles('admin')
  async statementsCsv(@CurrentAuth() a: AuthContext, @Query() q: unknown, @Res() res: Response) {
    const query = parse(StatementsQuery, q);
    const body = await this.billing.statementsCsv(a, query);
    res.type('text/csv').set('Content-Disposition', `attachment; filename="creatorflow-client-costs-${query.month ?? new Date().toISOString().slice(0, 7)}.csv"`).send(body);
  }
}
