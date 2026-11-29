import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  AccountCreditBody,
  ApplyCouponBody,
  CreditNoteBody,
  MarkPaidBody,
  ProfitQuery,
  RevenueQuery,
  StaffTagsBody,
  UpdateNoteBody,
  VoidInvoiceBody,
  WorkspaceNoteBody,
  BillingSettingsBody,
  CreateCouponBody,
  UpdateCouponBody,
  CreateTenantBody,
  PLAN_IDS,
  UpdatePlanBody,
  EmailEnabledBody,
  EmailLayout,
  PreviewEmailBody,
  PublishEmailTemplateBody,
  SaveEmailDraftBody,
  TestEmailBody,
  ImpersonateBody,
  PlatformAuditQuery,
  PlatformRunsQuery,
  PlatformUsageQuery,
  PlatformUsersQuery,
  PlatformWorkspacesQuery,
  SuspendBody,
  TotpCodeBody,
  UpdatePlatformUserBody,
  UpdateTenantBody,
} from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import {
  AllowNoWorkspace,
  AuthService,
  cookieOpts,
  CurrentAuth,
  MfaExempt,
  PlatformAdmin,
  ReadOnlyAllowed,
  SESSION_COOKIE,
  SessionsService,
  type AuthContext,
} from '../../auth/public';
import { BillingService, CouponsService, PlanCatalogService } from '../../billing/public';
import { MessagesService } from '../../notifications/public';
import { EmailTemplatesAdminService } from './email-templates-admin.service';
import { PlatformAdminService } from './platform-admin.service';
import { PlatformReadService } from './platform-read.service';

/** While a platform admin is in a support view, their own session token waits here (HttpOnly) to be restored. */
const ADMIN_COOKIE = 'cf_session_admin';

/** Admin Panel API (ADR-010). Reads: support + superadmin. Changes: superadmin. All need TOTP unless exempt. */
@Controller('platform')
@PlatformAdmin()
export class PlatformController {
  constructor(
    private readonly read: PlatformReadService,
    private readonly admin: PlatformAdminService,
    private readonly messages: MessagesService,
    private readonly prisma: PrismaService,
    private readonly emails: EmailTemplatesAdminService,
    private readonly catalog: PlanCatalogService,
    private readonly coupons: CouponsService,
    private readonly billingSvc: BillingService,
  ) {}

  // ── two-factor (reachable before the TOTP check) ──
  @Get('mfa')
  @MfaExempt()
  mfa(@CurrentAuth() a: AuthContext) { return this.admin.mfaStatus(a); }

  @Post('mfa/setup')
  @MfaExempt()
  @HttpCode(200)
  async mfaSetup(@CurrentAuth() a: AuthContext) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { email: true } });
    return this.admin.mfaSetup(a, u.email);
  }

  @Post('mfa/verify')
  @MfaExempt()
  @HttpCode(200)
  mfaVerify(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.admin.mfaVerify(a, parse(TotpCodeBody, body).code); }

  // ── reads ──
  @Get('overview')
  overview() { return this.read.overview(); }

  @Get('workspaces')
  workspaces(@Query() q: unknown) { return this.read.workspaces(parse(PlatformWorkspacesQuery, q)); }

  @Get('workspaces/:id')
  workspace(@Param('id', ParseUUIDPipe) id: string) { return this.read.workspace(id); }

  @Get('users')
  users(@Query() q: unknown) { return this.read.users(parse(PlatformUsersQuery, q)); }

  @Get('users/:id')
  user(@Param('id', ParseUUIDPipe) id: string) { return this.read.user(id); }

  @Get('runs')
  runs(@Query() q: unknown) { return this.read.runs(parse(PlatformRunsQuery, q)); }

  @Get('usage')
  usage(@Query() q: unknown) { return this.read.usage(parse(PlatformUsageQuery, q)); }

  @Get('billing')
  billing() { return this.read.billing(); }

  @Get('audit')
  audit(@Query() q: unknown) { return this.read.audit(parse(PlatformAuditQuery, q)); }

  @Get('audit/export.csv')
  async auditCsv(@Query() q: unknown, @Res() res: Response) {
    const body = await this.read.auditCsv(parse(PlatformAuditQuery, q));
    res.type('text/csv').set('Content-Disposition', `attachment; filename="creatorflow-platform-audit-${new Date().toISOString().slice(0, 10)}.csv"`).send(body);
  }

  @Get('alerts')
  alerts() { return this.read.systemAlerts(); }

  /** Messages that belong to no workspace (sign-up verification, password resets); tokens are already redacted. */
  @Get('messages')
  messagesList(@Query('limit') limit?: string) { return this.messages.list(null, Math.min(200, Math.max(1, Number(limit) || 50))); }

  // ── email templates (docs/25): reads for support + superadmin, changes superadmin only ──
  @Get('email-templates')
  emailTemplates() { return this.emails.list(); }

  @Get('email-layout')
  emailLayout() { return this.emails.getLayout(); }

  @Patch('email-layout')
  @PlatformAdmin('superadmin')
  saveEmailLayout(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.emails.saveLayout(a, parse(EmailLayout, body)); }

  @Get('email-templates/:key')
  emailTemplate(@Param('key') key: string) { return this.emails.detail(key); }

  @Patch('email-templates/:key/draft')
  @PlatformAdmin('superadmin')
  saveEmailDraft(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Body() body: unknown) { return this.emails.saveDraft(a, key, parse(SaveEmailDraftBody, body)); }

  @Delete('email-templates/:key/draft')
  @PlatformAdmin('superadmin')
  discardEmailDraft(@CurrentAuth() a: AuthContext, @Param('key') key: string) { return this.emails.discardDraft(a, key); }

  @Post('email-templates/:key/preview')
  @HttpCode(200)
  previewEmail(@Param('key') key: string, @Body() body: unknown) { const b = parse(PreviewEmailBody, body); return this.emails.preview(key, b.content, b.vars, b.layout); }

  @Post('email-templates/:key/test')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  testEmail(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Body() body: unknown) { const b = parse(TestEmailBody, body); return this.emails.test(a, key, b.content, b.vars); }

  @Post('email-templates/:key/publish')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  publishEmail(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Body() body: unknown) { return this.emails.publish(a, key, parse(PublishEmailTemplateBody, body ?? {}).note); }

  @Post('email-templates/:key/restore/:version')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  restoreEmail(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Param('version') version: string) {
    const v = Number(version);
    if (!Number.isInteger(v) || v < 1) throw Errors.notFound('Template version');
    return this.emails.restore(a, key, v);
  }

  @Post('email-templates/:key/reset')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  resetEmail(@CurrentAuth() a: AuthContext, @Param('key') key: string) { return this.emails.reset(a, key); }

  @Patch('email-templates/:key')
  @PlatformAdmin('superadmin')
  setEmailEnabled(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Body() body: unknown) { return this.emails.setEnabled(a, key, parse(EmailEnabledBody, body).enabled); }

  // ── tenant changes (superadmin) ──
  // ── plans & pricing (Phase 1): reads for support + superadmin, changes for superadmin ──
  @Get('plans')
  plans() { return this.catalog.view(); }

  @Put('plans/:id')
  @PlatformAdmin('superadmin')
  async updatePlan(@CurrentAuth() a: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    const planId = this.planId(id);
    const r = await this.catalog.update(planId, parse(UpdatePlanBody, body), a.userId);
    await this.admin.recordPlatform(a, 'platform.plan_update', { type: 'plan', id: planId }, r.before, r.after);
    return this.catalog.view();
  }

  @Delete('plans/:id')
  @PlatformAdmin('superadmin')
  async resetPlan(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    const planId = this.planId(id);
    const r = await this.catalog.reset(planId);
    await this.admin.recordPlatform(a, 'platform.plan_reset', { type: 'plan', id: planId }, r.before, r.after);
    return this.catalog.view();
  }

  @Put('billing-settings')
  @PlatformAdmin('superadmin')
  async billingSettings(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const r = await this.catalog.updateSettings(parse(BillingSettingsBody, body), a.userId);
    await this.admin.recordPlatform(a, 'platform.billing_settings', { type: 'billing_settings', id: 'default' }, r.before, r.after);
    return this.catalog.view();
  }

  // ── revenue and profit (Phase 3) ──
  @Get('revenue')
  revenue(@Query() q: unknown) { return this.read.revenue(parse(RevenueQuery, q).months); }

  @Get('profit')
  profit(@Query() q: unknown) { return this.read.profit(parse(ProfitQuery, q).days); }

  // ── invoice actions (super admin) ──
  @Post('invoices/:id/mark-paid')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  async markPaid(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.billingSvc.adminMarkPaid(id, parse(MarkPaidBody, body).reference, { userId: a.userId, ip: a.ip });
    return { ok: true };
  }

  @Post('invoices/:id/void')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  async voidInvoice(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.billingSvc.adminVoid(id, parse(VoidInvoiceBody, body).reason, { userId: a.userId, ip: a.ip });
    return { ok: true };
  }

  @Post('invoices/:id/credit-note')
  @PlatformAdmin('superadmin')
  creditNote(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billingSvc.adminCreditNote(id, parse(CreditNoteBody, body), { userId: a.userId, ip: a.ip });
  }

  @Post('invoices/:id/resend')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  resendInvoice(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.admin.resendInvoice(a, id);
  }

  @Post('workspaces/:id/credit')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  accountCredit(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(AccountCreditBody, body);
    return this.billingSvc.adminAccountCredit(id, b.amount, b.reason, { userId: a.userId, ip: a.ip });
  }

  // ── staff notes and tags: any platform admin may write notes; tags are super admin ──
  @Post('workspaces/:id/notes')
  addNote(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(WorkspaceNoteBody, body);
    return this.admin.addNote(a, id, b.body, b.pinned);
  }

  @Patch('workspaces/:id/notes/:noteId')
  async pinNote(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('noteId', ParseUUIDPipe) noteId: string, @Body() body: unknown) {
    await this.admin.pinNote(a, id, noteId, parse(UpdateNoteBody, body).pinned);
    return { ok: true };
  }

  @Delete('workspaces/:id/notes/:noteId')
  async deleteNote(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('noteId', ParseUUIDPipe) noteId: string) {
    await this.admin.deleteNote(a, id, noteId);
    return { ok: true };
  }

  @Put('workspaces/:id/tags')
  @PlatformAdmin('superadmin')
  async setTags(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return { tags: await this.admin.setTags(a, id, parse(StaffTagsBody, body).tags) };
  }

  // ── coupons (Phase 2) ──
  @Get('coupons')
  listCoupons() { return this.coupons.list(); }

  @Post('coupons')
  @PlatformAdmin('superadmin')
  async createCoupon(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const c = await this.coupons.create(parse(CreateCouponBody, body), a.userId);
    await this.admin.recordPlatform(a, 'platform.coupon_create', { type: 'coupon', id: c.id }, undefined, c);
    return c;
  }

  @Patch('coupons/:id')
  @PlatformAdmin('superadmin')
  async updateCoupon(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const r = await this.coupons.update(id, parse(UpdateCouponBody, body));
    await this.admin.recordPlatform(a, 'platform.coupon_update', { type: 'coupon', id }, r.before, r.after);
    return r.after;
  }

  @Post('workspaces/:id/coupon')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  async applyCoupon(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.billingSvc.adminApplyCoupon(id, parse(ApplyCouponBody, body).code, { userId: a.userId, ip: a.ip });
    return { ok: true };
  }

  @Delete('workspaces/:id/coupon')
  @PlatformAdmin('superadmin')
  async removeCoupon(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.billingSvc.adminRemoveCoupon(id, { userId: a.userId, ip: a.ip });
    return { ok: true };
  }

  private planId(id: string) {
    if (!(PLAN_IDS as readonly string[]).includes(id)) throw Errors.notFound('Plan');
    return id as (typeof PLAN_IDS)[number];
  }

  @Post('workspaces')
  @PlatformAdmin('superadmin')
  createTenant(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.admin.createTenant(a, parse(CreateTenantBody, body)); }

  @Patch('workspaces/:id')
  @PlatformAdmin('superadmin')
  updateTenant(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.admin.updateTenant(a, id, parse(UpdateTenantBody, body)); }

  @Post('workspaces/:id/suspend')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  suspend(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.admin.suspend(a, id, parse(SuspendBody, body).reason); }

  @Post('workspaces/:id/reactivate')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  reactivate(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.admin.reactivate(a, id); }

  @Delete('workspaces/:id')
  @PlatformAdmin('superadmin')
  remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.admin.remove(a, id, parse(SuspendBody, body).reason); }

  // ── user changes (superadmin) ──
  @Post('users/:id/ban')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  ban(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.admin.ban(a, id, true); }

  @Post('users/:id/unban')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  unban(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.admin.ban(a, id, false); }

  @Post('users/:id/revoke-sessions')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  revokeSessions(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.admin.revokeSessions(a, id); }

  @Post('users/:id/send-reset')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  sendReset(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.admin.sendReset(a, id); }

  @Post('users/:id/reset-totp')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  resetTotp(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.admin.resetTotp(a, id); }

  @Patch('users/:id')
  @PlatformAdmin('superadmin')
  setRole(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.admin.setPlatformRole(a, id, parse(UpdatePlatformUserBody, body).platformRole); }

  // ── support view ──
  /** Starts a read-only support view of the workspace: swaps the session cookie, parking the admin's own one. */
  @Post('workspaces/:id/impersonate')
  @HttpCode(200)
  async impersonate(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { reason } = parse(ImpersonateBody, body);
    const { token, csrfToken } = await this.admin.impersonate(a, id, reason, req.header('user-agent') ?? null);
    res.cookie(ADMIN_COOKIE, req.cookies?.[SESSION_COOKIE], { ...cookieOpts, maxAge: SessionsService.TTL_MS });
    res.cookie(SESSION_COOKIE, token, { ...cookieOpts, maxAge: 30 * 60 * 1000 });
    return { csrfToken, workspaceId: id };
  }
}

/** Ending a support view runs INSIDE the support session (not a platform route, which support sessions cannot use). */
@Controller('platform/impersonation')
export class ImpersonationController {
  constructor(
    private readonly admin: PlatformAdminService,
    private readonly sessions: SessionsService,
    private readonly auth: AuthService,
  ) {}

  @Post('end')
  @AllowNoWorkspace()
  @ReadOnlyAllowed()
  @HttpCode(200)
  async end(@CurrentAuth() a: AuthContext, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.admin.endImpersonation(a);
    res.clearCookie(SESSION_COOKIE, cookieOpts);
    const parked = req.cookies?.[ADMIN_COOKIE] as string | undefined;
    res.clearCookie(ADMIN_COOKIE, cookieOpts);
    const own = await this.sessions.resolve(parked).catch(() => null);
    if (!own || own.userId !== a.userId || own.impersonatorUserId) throw Errors.unauthenticated('Support view ended. Sign in again.');
    res.cookie(SESSION_COOKIE, parked, { ...cookieOpts, maxAge: SessionsService.TTL_MS });
    return this.auth.profileFor(own.userId, own.workspaceId, own.csrfToken);
  }
}
