import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  FIRST_RUN_NUDGE_DAYS, NotificationSettingsBody, PAYMENT_REMINDER_DAYS, PAST_DUE_GRACE_DAYS, PLANS, billingSettings, fmtMoney, TRIAL_ENDING_DAYS, type Currency,
  type DigestView, type LifecycleKind, type OnboardingStepView, type OnboardingView, type PlanId,
} from '@cf/shared';
import { config, runsWorker, webPublicUrl } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { EntitlementsService } from '../../billing/public/entitlements';
import { MessagesService } from '../../notifications/public';

const DAY = 86_400_000;
const usd = (n: number) => `$${n.toFixed(2)}`;
const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const link = (path: string) => `${webPublicUrl}${path}`;

/** Monday 00:00 UTC of the ISO week containing `d`, and its "YYYY-Www" label. */
function isoWeek(d: Date) {
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
  const thursday = new Date(monday.getTime() + 3 * DAY);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((thursday.getTime() - yearStart.getTime()) / DAY + 1) / 7);
  return { monday, label: `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}` };
}

interface Recipient { userId: string; email: string; name: string; role: string }

/**
 * Onboarding checklist and lifecycle emails. The checklist is computed from the workspace's real data on every read.
 * Emails run from the database every LIFECYCLE_TICK_MS on the worker: each one is claimed first in `lifecycle_emails`
 * (unique key), so a restart, a catch-up or two workers never send twice. Only active workspaces and verified,
 * active owners/admins receive them; email goes through MessagesService (Resend, or simulated without a key).
 */
@Injectable()
export class LifecycleService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
    private readonly entitlements: EntitlementsService,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('lifecycle.tick', config.LIFECYCLE_TICK_MS, () => this.safeTick());
    setTimeout(() => void this.periodic.run('lifecycle.tick'), 20_000).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async safeTick() {
    if (this.running) return;
    this.running = true;
    try { await this.tick(); } catch (e) { logger.error({ err: e }, 'lifecycle tick failed'); } finally { this.running = false; }
  }

  // ───────────────────────── onboarding checklist ─────────────────────────

  async onboarding(a: AuthContext): Promise<OnboardingView> {
    const ws = a.workspaceId;
    const [user, workspace, clients, firstClient, brandKits, accounts, runs, videos, members, invites, sub] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { emailVerifiedAt: true } }),
      this.prisma.workspace.findUniqueOrThrow({ where: { id: ws }, select: { onboardingDismissedAt: true } }),
      this.prisma.client.count({ where: { workspaceId: ws, archivedAt: null } }),
      this.prisma.client.findFirst({ where: { workspaceId: ws, archivedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }),
      this.prisma.brandKit.findMany({ where: { workspaceId: ws }, select: { logoAssetId: true, colors: true } }),
      this.prisma.socialAccount.count({ where: { workspaceId: ws, status: { not: 'disconnected' } } }),
      this.prisma.workflowRun.count({ where: { workspaceId: ws } }),
      this.prisma.mediaVersion.count({ where: { workspaceId: ws } }),
      this.prisma.workspaceMember.count({ where: { workspaceId: ws, deactivatedAt: null } }),
      this.prisma.invite.count({ where: { workspaceId: ws, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }),
      this.prisma.subscription.findUnique({ where: { workspaceId: ws }, select: { status: true, planId: true } }),
    ]);
    const kitDone = brandKits.some((k) => !!k.logoAssetId || Object.keys((k.colors ?? {}) as object).length > 0);
    const steps: OnboardingStepView[] = [
      { key: 'verify_email', title: 'Verify your email', body: 'Needed before you start videos, connect accounts or invite people.', href: null, cta: 'Resend the link', done: !!user.emailVerifiedAt, optional: false },
      { key: 'client', title: 'Add your first client', body: 'Each brand you make videos for is a client, with its own platforms and budget.', href: '/clients', cta: 'Add a client', done: clients > 0, optional: false },
      { key: 'brand_kit', title: 'Set up the brand kit', body: 'Colours, logo, tone and banned words: scripts, scenes and captions follow it.', href: firstClient ? `/clients/${firstClient.id}` : '/clients', cta: 'Open brand kit', done: kitDone, optional: false },
      { key: 'social_account', title: 'Connect a social account', body: 'YouTube, Instagram, Facebook or Threads, so approved videos can be published.', href: '/social', cta: 'Connect', done: accounts > 0, optional: false },
      { key: 'first_run', title: 'Start your first automation', body: 'Pick a project and run the pipeline: research, script, voice, visuals and edit.', href: '/projects', cta: 'New automation', done: runs > 0, optional: false },
      { key: 'first_video', title: 'Get your first finished video', body: 'The render lands in AI Video Studio, ready to send for client approval.', href: '/runs', cta: 'Open runs', done: videos > 0, optional: false },
      { key: 'invite', title: 'Invite a teammate', body: 'Editors make videos; admins also manage keys, budgets and billing.', href: '/team', cta: 'Invite', done: members > 1 || invites > 0, optional: true },
      { key: 'plan', title: 'Choose a plan', body: 'Keep going after the trial; you can change plans any time.', href: '/billing', cta: 'See plans', done: sub?.status === 'active', optional: true },
    ];
    const required = steps.filter((s) => !s.optional);
    return {
      steps, done: steps.filter((s) => s.done).length, total: steps.length,
      complete: required.every((s) => s.done), dismissed: !!workspace.onboardingDismissedAt,
    };
  }

  async setDismissed(a: AuthContext, dismissed: boolean): Promise<OnboardingView> {
    await this.prisma.workspace.update({ where: { id: a.workspaceId }, data: { onboardingDismissedAt: dismissed ? new Date() : null } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: dismissed ? 'onboarding.dismiss' : 'onboarding.restore', targetType: 'workspace', targetId: a.workspaceId, ip: a.ip });
    return this.onboarding(a);
  }

  // ───────────────────────── emails ─────────────────────────

  /** Owners (and, for billing and the digest, admins) who should hear from us: active, not banned, email verified. */
  private async recipients(workspaceId: string, roles: ('owner' | 'admin')[]): Promise<Recipient[]> {
    const rows = await this.prisma.workspaceMember.findMany({
      where: { workspaceId, deactivatedAt: null, role: { in: roles }, user: { deactivatedAt: null, emailVerifiedAt: { not: null } } },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    return rows.map((r) => ({ userId: r.user.id, email: r.user.email, name: r.user.name, role: r.role }));
  }

  /** Claims the email (unique key) and sends it. Returns false when it was already sent. */
  private async send(workspaceId: string, r: Recipient, kind: LifecycleKind, key: string, vars: Record<string, string | number>): Promise<boolean> {
    const claimed = await this.prisma.lifecycleEmail.createMany({ data: [{ workspaceId, userId: r.userId, kind, key }], skipDuplicates: true });
    if (!claimed.count) return false;
    const msg = await this.messages.send({
      workspaceId, channel: 'email', to: r.email, kind: `lifecycle.${kind}`, template: `lifecycle.${kind}`,
      vars: { firstName: r.name.split(' ')[0] || 'there', appUrl: webPublicUrl, ...vars },
    });
    await this.prisma.lifecycleEmail.update({ where: { key }, data: { messageId: msg.id } });
    return true;
  }

  /** One pass over every rule. `now` is injectable for tests. Returns the number of emails sent. */
  async tick(now = new Date()): Promise<number> {
    let sent = 0;
    sent += await this.welcome(now);
    sent += await this.firstRunNudge(now);
    sent += await this.trialEnding(now);
    sent += await this.paymentReminders(now);
    sent += await this.digests(now);
    if (sent) logger.info({ sent }, 'lifecycle emails sent');
    return sent;
  }

  /** New workspace (last 7 days): welcome its verified owners once, with the first steps. */
  private async welcome(now: Date) {
    let n = 0;
    const fresh = await this.prisma.workspace.findMany({ where: { status: 'active', createdVia: { not: 'seed' }, createdAt: { gte: new Date(now.getTime() - 7 * DAY) } }, select: { id: true, name: true } });
    for (const w of fresh) {
      for (const r of await this.recipients(w.id, ['owner'])) {
        const ok = await this.send(w.id, r, 'welcome', `welcome:${w.id}:${r.userId}`, { workspaceName: w.name, trialDays: billingSettings.trialDays });
        if (ok) n++;
      }
    }
    return n;
  }

  /** Workspace older than FIRST_RUN_NUDGE_DAYS (and younger than 14 days) that never started a run: one nudge. */
  private async firstRunNudge(now: Date) {
    let n = 0;
    const idle = await this.prisma.workspace.findMany({
      where: { status: 'active', createdVia: { not: 'seed' }, createdAt: { lte: new Date(now.getTime() - FIRST_RUN_NUDGE_DAYS * DAY), gte: new Date(now.getTime() - 14 * DAY) } },
      select: { id: true, name: true },
    });
    for (const w of idle) {
      if (await this.prisma.workflowRun.count({ where: { workspaceId: w.id } })) continue;
      for (const r of await this.recipients(w.id, ['owner'])) {
        const ok = await this.send(w.id, r, 'first_run_nudge', `first_run_nudge:${w.id}:${r.userId}`, { workspaceName: w.name });
        if (ok) n++;
      }
    }
    return n;
  }

  /** Trial ends within TRIAL_ENDING_DAYS and no card is on file: warn owners and admins once per trial. */
  private async trialEnding(now: Date) {
    let n = 0;
    const subs = await this.prisma.subscription.findMany({
      where: { status: 'trialing', pmLast4: null, periodEnd: { gt: now, lte: new Date(now.getTime() + TRIAL_ENDING_DAYS * DAY) }, workspace: { status: 'active' } },
      include: { workspace: { select: { name: true } } },
    });
    for (const s of subs) {
      const plan = PLANS[s.planId as PlanId];
      const days = Math.max(1, Math.ceil((s.periodEnd.getTime() - now.getTime()) / DAY));
      for (const r of await this.recipients(s.workspaceId, ['owner', 'admin'])) {
        const ok = await this.send(s.workspaceId, r, 'trial_ending', `trial_ending:${s.workspaceId}:${s.periodEnd.toISOString()}:${r.userId}`,
          { workspaceName: s.workspace.name, planName: plan.name, daysLeft: days, endDate: fmt(s.periodEnd) });
        if (ok) n++;
      }
    }
    return n;
  }

  /** Past due: reminders on days 0, 3 and 6 after the first unpaid invoice, before new runs stop on day 7. */
  private async paymentReminders(now: Date) {
    let n = 0;
    const subs = await this.prisma.subscription.findMany({ where: { status: 'past_due', workspace: { status: 'active' } }, include: { workspace: { select: { name: true } } } });
    for (const s of subs) {
      const inv = await this.prisma.invoice.findFirst({ where: { workspaceId: s.workspaceId, status: { in: ['open', 'failed'] } }, orderBy: { issuedAt: 'asc' } });
      if (!inv) continue;
      const days = Math.floor((now.getTime() - inv.issuedAt.getTime()) / DAY);
      const step = [...PAYMENT_REMINDER_DAYS].reverse().find((d) => days >= d);
      if (step === undefined || days >= PAST_DUE_GRACE_DAYS) continue; // after the block, the in-app banner and alert take over
      const left = PAST_DUE_GRACE_DAYS - days;
      const noCard = inv.failureReason === 'No card on file.';
      // Pay-by-link (Razorpay): nothing was declined; the invoice is simply due.
      const byLink = inv.status === 'open' && (inv.failureReason ?? '').startsWith('Awaiting payment');
      const subject = step === 0
        ? (byLink ? 'Your CreatorFlow invoice is due' : noCard ? 'Your trial ended: add a card to continue' : 'Payment failed for your CreatorFlow plan')
        : `Reminder: payment needed (${left} day${left === 1 ? '' : 's'} left)`;
      const why = byLink
        ? `Invoice ${inv.number} for "${s.workspace.name}" (${fmtMoney(Number(inv.total), inv.currency as Currency)}) is due. Pay it by card, UPI or netbanking`
        : `${noCard ? `The trial for "${s.workspace.name}" ended and there is no card on file` : `We could not charge the card for "${s.workspace.name}" (${inv.failureReason ?? 'declined'})`}. Invoice ${inv.number} for ${fmtMoney(Number(inv.total), inv.currency as Currency)} is unpaid`;
      for (const r of await this.recipients(s.workspaceId, ['owner', 'admin'])) {
        const ok = await this.send(s.workspaceId, r, 'payment_reminder', `payment_reminder:${inv.id}:d${step}:${r.userId}`,
          { workspaceName: s.workspace.name, headline: subject, reason: why, daysLeft: left, actionLabel: byLink ? 'Pay now' : 'Update the card' });
        if (ok) n++;
      }
    }
    return n;
  }

  /** Weekly digest to owners and admins (opt-out in Settings → Notifications), once per ISO week after Monday 08:00 UTC. */
  private async digests(now: Date) {
    const { monday, label } = isoWeek(now);
    if (now.getTime() < monday.getTime() + 8 * 3_600_000) return 0;
    let n = 0;
    const list = await this.prisma.workspace.findMany({ where: { status: 'active', createdAt: { lte: new Date(now.getTime() - 7 * DAY) } }, select: { id: true, notificationSettings: true } });
    for (const w of list) {
      const settings = NotificationSettingsBody.safeParse(w.notificationSettings ?? {});
      if (settings.success && settings.data.weeklyDigest === false) continue;
      const rec = await this.recipients(w.id, ['owner', 'admin']);
      if (!rec.length) continue;
      const already = await this.prisma.lifecycleEmail.count({ where: { workspaceId: w.id, kind: 'weekly_digest', key: { startsWith: `weekly_digest:${w.id}:${label}:` } } });
      if (already >= rec.length) continue;
      const d = await this.digest(w.id, now);
      const vars = {
        workspaceName: d.workspaceName, period: `${fmt(new Date(d.from))} – ${fmt(new Date(d.to))}`, videos: d.videos, runsCompleted: d.runsCompleted,
        runsFailed: d.runsFailed || '', published: d.published, views: d.views.toLocaleString('en-US'), aiSpend: usd(d.aiSpendUsd),
        planUsage: `${d.plan.name}, ${d.plan.videosUsed}${d.plan.videosLimit === null ? '' : ` of ${d.plan.videosLimit}`} videos used`, awaitingApproval: d.awaitingApproval || '',
      };
      for (const r of rec) if (await this.send(w.id, r, 'weekly_digest', `weekly_digest:${w.id}:${label}:${r.userId}`, vars)) n++;
    }
    return n;
  }

  /** The last 7 days of a workspace, as numbers and as the email text (also used for the Settings preview). */
  async digest(workspaceId: string, now = new Date()): Promise<DigestView> {
    const from = new Date(now.getTime() - 7 * DAY);
    const [ws, counts, snap] = await Promise.all([
      this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } }),
      this.prisma.$queryRaw<{ videos: number; done: number; failed: number; published: number; views: number; spend: number; approvals: number }[]>`
        SELECT
          (SELECT count(DISTINCT project_id) FROM media_versions WHERE workspace_id = ${workspaceId}::uuid AND created_at >= ${from} AND created_at < ${now})::int AS videos,
          (SELECT count(*) FROM workflow_runs WHERE workspace_id = ${workspaceId}::uuid AND status = 'completed' AND finished_at >= ${from} AND finished_at < ${now})::int AS done,
          (SELECT count(*) FROM workflow_runs WHERE workspace_id = ${workspaceId}::uuid AND status = 'failed' AND finished_at >= ${from} AND finished_at < ${now})::int AS failed,
          (SELECT count(*) FROM posts WHERE workspace_id = ${workspaceId}::uuid AND status = 'published' AND published_at >= ${from} AND published_at < ${now})::int AS published,
          (SELECT coalesce(sum(d_views), 0) FROM analytics_snapshots WHERE workspace_id = ${workspaceId}::uuid AND day >= ${from}::date AND day < ${now}::date)::int AS views,
          (SELECT coalesce(sum(cost), 0) FROM ai_usage WHERE workspace_id = ${workspaceId}::uuid AND at >= ${from} AND at < ${now})::float AS spend,
          (SELECT count(*) FROM approvals WHERE workspace_id = ${workspaceId}::uuid AND status = 'pending')::int AS approvals`,
      this.entitlements.snapshot(workspaceId),
    ]);
    const c = counts[0]!;
    const plan = PLANS[snap.limits.planId];
    const lim = snap.limits.videos;
    const lines = [
      `Here is the week for "${ws.name}" (${fmt(from)} – ${fmt(now)}):`,
      '',
      `• Videos finished: ${c.videos}`,
      `• Runs completed: ${c.done}${c.failed ? ` (${c.failed} failed: ${link('/runs')})` : ''}`,
      `• Posts published: ${c.published}`,
      `• New views: ${c.views.toLocaleString('en-US')}`,
      `• AI spend: ${usd(c.spend)}`,
      `• Plan: ${plan.name}, ${snap.usage.video}${lim === null ? '' : ` of ${lim}`} videos used this period`,
      ...(c.approvals ? ['', `${c.approvals} video${c.approvals === 1 ? ' is' : 's are'} waiting for client approval: ${link('/approvals')}`] : []),
      '',
      `Dashboard: ${link('/')}`,
      `Turn this email off: ${link('/settings#notifications')}`,
    ];
    return {
      workspaceName: ws.name, from: from.toISOString(), to: now.toISOString(), videos: c.videos, runsCompleted: c.done, runsFailed: c.failed,
      published: c.published, views: c.views, aiSpendUsd: Math.round(c.spend * 100) / 100, awaitingApproval: c.approvals,
      plan: { name: plan.name, videosUsed: snap.usage.video, videosLimit: lim },
      subject: `Your week in CreatorFlow: ${c.videos} video${c.videos === 1 ? '' : 's'}, ${c.published} post${c.published === 1 ? '' : 's'}`,
      body: lines.join('\n'),
    };
  }
}
