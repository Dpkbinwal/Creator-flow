import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, type Alert } from '@prisma/client';
import {
  ALERT_RULES, ALERT_SEVERITIES, DEFAULT_NOTIFICATION_SETTINGS, NOTICE_KINDS, NotificationSettingsBody,
  type AlertKind, type AlertSeverity, type Channel, type NotificationSettings, type OpsAlertView,
} from '@cf/shared';
import { config, runsWorker, webPublicUrl } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { diskInfo } from '../../../platform/disk';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { QUEUES, QueueService } from '../../../platform/queues';
import { RealtimePublisher } from '../../../platform/realtime';
import { AiCircuits } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MessagesService } from '../../notifications/public';

type Delivery = { channel: Channel; status: 'sent' | 'simulated' | 'failed' | 'skipped'; at: string; detail: string | null };
const RANK: Record<AlertSeverity, number> = { info: 0, medium: 1, high: 2, critical: 3 };
/** Phase 3 gateway alerts use dotted kinds; map them onto the runbook's rules. */
const LEGACY: Record<string, AlertKind> = { 'ai.circuit_open': 'provider_circuit_open', 'ai.no_provider': 'run_failed', 'budget.80': 'budget_80', 'budget.100': 'budget_100' };
const ruleOf = (kind: string) => ALERT_RULES[(LEGACY[kind] ?? kind) as AlertKind] ?? { label: kind, severity: 'medium' as AlertSeverity, runbook: '§6 Runbooks' };

export interface RaiseInput {
  workspaceId: string | null; kind: AlertKind; title: string; message: string; dedupeKey: string; link?: string | null; severity?: AlertSeverity;
  /** A one-off notice ("the post is live"): if this key was ever raised, do nothing, even when it was resolved since. */
  once?: boolean;
}

/** Notices clear by themselves this long after they last changed (docs/35 G9). */
const NOTICE_TTL_MS = 3 * 86_400_000;

/**
 * Alerts (docs/15 §5): rules are evaluated every ALERT_SCAN_MS from the database (so nothing is lost across restarts),
 * deduplicated by key (a repeat bumps count + lastAt), auto-resolved when the condition clears, shown in-app and
 * delivered by email / Telegram according to each workspace's settings.
 */
/** Order of ALERT_SEVERITIES (info < medium < high < critical); unknown values rank lowest. */
const severityRank = (s: string) => ALERT_SEVERITIES.indexOf(s as AlertSeverity);

@Injectable()
export class AlertsService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timers: NodeJS.Timeout[] = [];
  /** The scan in progress, if any: a direct call waits for it and then scans again (so its result reflects the call). */
  private inFlight: Promise<void> | null = null;
  private delivering = false;
  private lastScan = new Date(Date.now() - 24 * 3600_000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly realtime: RealtimePublisher,
    private readonly messages: MessagesService,
    private readonly circuits: AiCircuits,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    // One scan and one delivery pass per tick across all workers (docs/29 B10: no duplicate alerts or emails).
    this.periodic.every('alerts.scan', config.ALERT_SCAN_MS, () => (this.inFlight ? Promise.resolve() : this.scan()));
    this.periodic.every('alerts.deliver', config.ALERT_DELIVER_MS, () => this.deliver());
  }
  onModuleDestroy() { for (const t of this.timers) clearInterval(t); }

  // ───────────────────────── raise / view ─────────────────────────

  /** docs/35 G31: one notice per workspace, limit and day; repeated asks add to its count. */
  async limitRequest(a: AuthContext, b: { resource: string; used?: number; limit?: number }) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    const noun: Record<string, string> = { video: 'videos this period', client: 'clients', social_account: 'social accounts', seat: 'team seats', past_due: 'payment' };
    const what = b.resource === 'past_due' ? 'the overdue payment' : `the ${noun[b.resource]} limit${b.limit !== undefined ? ` (${b.used ?? b.limit} of ${b.limit})` : ''}`;
    const alert = await this.raise({
      workspaceId: a.workspaceId, kind: 'limit_request', title: 'Upgrade requested',
      message: `${u.name} reached ${what} and asked an owner or admin to upgrade the plan.`,
      dedupeKey: `limit_request:${a.workspaceId}:${b.resource}:${new Date().toISOString().slice(0, 10)}`, link: '/billing',
    });
    return { sent: true, alertId: alert.id };
  }

  async raise(i: RaiseInput): Promise<Alert> {
    const rule = ALERT_RULES[i.kind];
    const severity = i.severity ?? rule.severity;
    const existing = await this.prisma.alert.findUnique({ where: { dedupeKey: i.dedupeKey } });
    if (existing && i.once) return existing;
    // An open alert that gets worse (e.g. disk low → renders paused, CH-13) is escalated and delivered again; one that
    // stays the same only counts the repeat.
    const worse = !!existing && severityRank(severity) > severityRank(existing.severity);
    if (existing && !existing.resolvedAt && !worse) {
      return this.prisma.alert.update({ where: { id: existing.id }, data: { count: { increment: 1 }, lastAt: new Date(), message: i.message } });
    }
    const row = existing
      ? await this.prisma.alert.update({ where: { id: existing.id }, data: { severity, resolvedAt: null, readAt: null, acknowledgedBy: null, count: { increment: 1 }, lastAt: new Date(), message: i.message, deliveredAt: null, deliveries: [] } })
      : await this.prisma.alert.create({ data: { workspaceId: i.workspaceId, kind: i.kind, severity, title: i.title, message: i.message, link: i.link ?? null, dedupeKey: i.dedupeKey } });
    const payload = { alertId: row.id, kind: i.kind, severity, title: i.title, at: new Date().toISOString() };
    if (row.workspaceId) this.realtime.workspace(row.workspaceId, { type: 'alert.raised', payload });
    // System alerts belong to the platform operator (docs/29 B2): only workspaces where platform staff are members
    // get the live nudge, never every tenant.
    else for (const w of await this.staffWorkspaces()) this.realtime.workspace(w, { type: 'alert.raised', payload });
    return row;
  }

  /** Active platform staff (support + super admins). */
  private staff() {
    return this.prisma.user.findMany({ where: { platformRole: { not: 'none' }, deactivatedAt: null }, select: { id: true, email: true } });
  }

  private async staffWorkspaces(): Promise<string[]> {
    const ids = (await this.staff()).map((u) => u.id);
    if (!ids.length) return [];
    const m = await this.prisma.workspaceMember.findMany({ where: { userId: { in: ids }, deactivatedAt: null }, select: { workspaceId: true }, distinct: ['workspaceId'] });
    return m.map((x) => x.workspaceId);
  }

  /** System alerts: email the operator list (or every staff user) and the operator Telegram chat. No tenant is told. */
  private async deliverPlatform(view: OpsAlertView, force: boolean, out: Delivery[]) {
    const now = () => new Date().toISOString();
    if (!force && RANK[view.severity] < RANK[DEFAULT_NOTIFICATION_SETTINGS.minSeverity]) {
      out.push({ channel: 'email', status: 'skipped', at: now(), detail: `below the ${DEFAULT_NOTIFICATION_SETTINGS.minSeverity} threshold` });
      return;
    }
    const tpl = {
      template: 'alert', kind: `alert.${view.kind}`,
      vars: { severity: view.severity, title: view.title, message: view.message, runbook: view.runbook, link: view.link ? (view.link.startsWith('/') ? `${webPublicUrl}${view.link}` : view.link) : '', firstSeen: view.firstAt, count: view.count > 1 ? view.count : '' },
    };
    const listed = (config.PLATFORM_ALERT_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const to = listed.length ? listed : (await this.staff()).map((u) => u.email);
    if (!to.length) out.push({ channel: 'email', status: 'skipped', at: now(), detail: 'no platform staff or PLATFORM_ALERT_EMAILS' });
    for (const addr of to) {
      const m = await this.messages.send({ workspaceId: null, channel: 'email', to: addr, ...tpl });
      out.push({ channel: 'email', status: m.status, at: now(), detail: `${addr}${m.error ? `: ${m.error}` : ''}` });
    }
    if (config.PLATFORM_ALERT_TELEGRAM_CHAT) {
      const m = await this.messages.send({ workspaceId: null, channel: 'telegram', to: config.PLATFORM_ALERT_TELEGRAM_CHAT, ...tpl });
      out.push({ channel: 'telegram', status: m.status, at: now(), detail: m.error });
    }
  }

  private async resolveWhere(where: Prisma.AlertWhereInput) {
    await this.prisma.alert.updateMany({ where: { ...where, resolvedAt: null }, data: { resolvedAt: new Date() } });
  }

  /** For modules that raise their own alerts (billing): the condition cleared, resolve the open alert with this key. */
  async resolveKey(dedupeKey: string) {
    await this.resolveWhere({ dedupeKey });
  }

  async view(rows: Alert[]): Promise<OpsAlertView[]> {
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.acknowledgedBy).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    return rows.map((r) => {
      const rule = ruleOf(r.kind);
      return {
        id: r.id, kind: (LEGACY[r.kind] ?? r.kind) as AlertKind, severity: (r.severity || rule.severity) as AlertSeverity, title: r.title && r.title !== r.kind ? r.title : rule.label,
        message: r.message, link: r.link, runbook: rule.runbook, count: r.count, firstAt: r.at.toISOString(), lastAt: r.lastAt.toISOString(),
        acknowledgedAt: r.readAt?.toISOString() ?? null, acknowledgedByName: users.find((u) => u.id === r.acknowledgedBy)?.name ?? null,
        resolvedAt: r.resolvedAt?.toISOString() ?? null, deliveries: (r.deliveries as Delivery[]) ?? [],
      };
    });
  }

  private visible(a: AuthContext): Prisma.AlertWhereInput {
    // System-wide alerts (disk, backups, queues) belong to the platform operator, not to any tenant (ADR-010).
    return a.platformRole !== 'none' ? { OR: [...(a.workspaceId ? [{ workspaceId: a.workspaceId }] : []), { workspaceId: null }] } : { workspaceId: a.workspaceId };
  }

  async list(a: AuthContext, q: { status: 'open' | 'resolved' | 'all'; limit: number }) {
    const status = q.status === 'open' ? { resolvedAt: null } : q.status === 'resolved' ? { resolvedAt: { not: null } } : {};
    const [rows, unacknowledged] = await Promise.all([
      this.prisma.alert.findMany({ where: { ...this.visible(a), ...status }, orderBy: { lastAt: 'desc' }, take: q.limit }),
      this.prisma.alert.count({ where: { ...this.visible(a), resolvedAt: null, readAt: null } }),
    ]);
    return { items: await this.view(rows), unacknowledged };
  }

  private async find(a: AuthContext, id: string) {
    const r = await this.prisma.alert.findFirst({ where: { id, ...this.visible(a) } });
    if (!r) throw Errors.notFound('Alert');
    return r;
  }

  async ack(a: AuthContext, id: string) {
    const r = await this.find(a, id);
    const u = r.readAt ? r : await this.prisma.alert.update({ where: { id }, data: { readAt: new Date(), acknowledgedBy: a.userId } });
    return (await this.view([u]))[0]!;
  }

  async resolve(a: AuthContext, id: string) {
    const r = await this.find(a, id);
    const u = r.resolvedAt ? r : await this.prisma.alert.update({ where: { id }, data: { resolvedAt: new Date(), readAt: r.readAt ?? new Date(), acknowledgedBy: r.acknowledgedBy ?? a.userId } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'alert.resolve', targetType: 'alert', targetId: id, ip: a.ip });
    return (await this.view([u]))[0]!;
  }

  /** Go-live checklist: "Alert channel tested". Delivered right away through every enabled channel. */
  async test(a: AuthContext) {
    const r = await this.raise({ workspaceId: a.workspaceId, kind: 'test', title: 'Test alert', message: 'This is a test alert from CreatorFlow. If you received it, this channel works.', dedupeKey: `test:${a.workspaceId}:${Date.now()}`, link: '/ops', severity: 'high' });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'alert.test', targetType: 'alert', targetId: r.id, ip: a.ip });
    await this.deliverOne(r, true);
    return (await this.view([await this.prisma.alert.findUniqueOrThrow({ where: { id: r.id } })]))[0]!;
  }

  // ───────────────────────── settings ─────────────────────────

  async settings(workspaceId: string): Promise<NotificationSettings> {
    const w = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { notificationSettings: true } });
    const parsed = NotificationSettingsBody.safeParse(w.notificationSettings);
    return parsed.success ? parsed.data : DEFAULT_NOTIFICATION_SETTINGS;
  }
  async getSettings(a: AuthContext) { return { settings: await this.settings(a.workspaceId), channels: this.messages.modes() }; }
  async putSettings(a: AuthContext, s: NotificationSettings) {
    const before = await this.settings(a.workspaceId);
    await this.prisma.workspace.update({ where: { id: a.workspaceId }, data: { notificationSettings: s as unknown as Prisma.InputJsonValue, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'notifications.update', targetType: 'workspace', targetId: a.workspaceId, before, after: s, ip: a.ip });
    return this.getSettings(a);
  }

  // ───────────────────────── delivery ─────────────────────────

  async deliver() {
    if (this.delivering) return;
    this.delivering = true;
    try {
      const rows = await this.prisma.alert.findMany({ where: { deliveredAt: null, resolvedAt: null }, orderBy: { at: 'asc' }, take: 50 });
      for (const r of rows) await this.deliverOne(r, false);
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'alert delivery failed');
    } finally {
      this.delivering = false;
    }
  }

  private async deliverOne(r: Alert, force: boolean) {
    const claimed = await this.prisma.alert.updateMany({ where: { id: r.id, deliveredAt: null }, data: { deliveredAt: new Date() } });
    if (!claimed.count && !force) return;
    const view = (await this.view([r]))[0]!;
    const out: Delivery[] = [{ channel: 'in_app', status: 'sent', at: new Date().toISOString(), detail: null }];
    if (!r.workspaceId) {
      await this.deliverPlatform(view, force, out);
      await this.prisma.alert.update({ where: { id: r.id }, data: { deliveries: out as unknown as Prisma.InputJsonValue } });
      return;
    }
    for (const ws of [r.workspaceId]) {
      const s = await this.settings(ws);
      const skip = (why: string, channel: Channel) => out.push({ channel, status: 'skipped', at: new Date().toISOString(), detail: why });
      if (!force && s.muted.includes(view.kind)) { skip('muted in settings', 'email'); continue; }
      if (!force && RANK[view.severity] < RANK[s.minSeverity]) { skip(`below the ${s.minSeverity} threshold`, 'email'); continue; }
      const tpl = {
        template: 'alert', kind: `alert.${view.kind}`,
        vars: { severity: view.severity, title: view.title, message: view.message, runbook: view.runbook, link: view.link ? (view.link.startsWith('/') ? `${webPublicUrl}${view.link}` : view.link) : '', firstSeen: view.firstAt, count: view.count > 1 ? view.count : '' },
      };
      if (s.email.enabled) {
        const to = s.email.recipients.length ? s.email.recipients : (await this.prisma.workspaceMember.findMany({ where: { workspaceId: ws, role: { in: ['owner', 'admin'] }, deactivatedAt: null }, include: { user: { select: { email: true } } } })).map((m) => m.user.email);
        for (const addr of to) {
          const m = await this.messages.send({ workspaceId: ws, channel: 'email', to: addr, ...tpl });
          out.push({ channel: 'email', status: m.status, at: new Date().toISOString(), detail: `${addr}${m.error ? `: ${m.error}` : ''}` });
        }
      }
      if (s.telegram.enabled && s.telegram.chatId) {
        const m = await this.messages.send({ workspaceId: ws, channel: 'telegram', to: s.telegram.chatId, ...tpl });
        out.push({ channel: 'telegram', status: m.status, at: new Date().toISOString(), detail: m.error });
      }
    }
    await this.prisma.alert.update({ where: { id: r.id }, data: { deliveries: out as unknown as Prisma.InputJsonValue } });
  }

  // ───────────────────────── rules (docs/15 §5) ─────────────────────────

  /**
   * Evaluates every rule once. Exposed for tests. Scans never overlap: a call made while one runs waits for it and
   * then runs its own, so what changed before the call is always seen. The periodic tick skips while one runs.
   */
  async scan(): Promise<void> {
    while (this.inFlight) await this.inFlight;
    const run = this.scanOnce();
    this.inFlight = run;
    try { await run; } finally { if (this.inFlight === run) this.inFlight = null; }
  }

  private async scanOnce() {
    const since = this.lastScan;
    this.lastScan = new Date();
    try {
      await this.ruleRunsFailed();
      await this.ruleCircuits();
      await this.ruleBacklog();
      await this.ruleAccounts();
      await this.rulePublishFailed();
      await this.rulePublishDecision();
      await this.rulePublished();
      await this.ruleNoticesExpire();
      await this.ruleDisk();
      await this.ruleBackup();
    } catch (e) {
      logger.warn({ err: (e as Error).message, since }, 'alert scan failed');
    }
  }

  private async ruleRunsFailed() {
    const failed = await this.prisma.workflowRun.findMany({ where: { status: 'failed', updatedAt: { gte: new Date(Date.now() - 24 * 3600_000) } } });
    const titles = new Map((await this.prisma.project.findMany({ where: { id: { in: [...new Set(failed.map((r) => r.projectId))] } }, select: { id: true, title: true } })).map((p) => [p.id, p.title]));
    for (const r of failed) {
      await this.raise({ workspaceId: r.workspaceId, kind: 'run_failed', title: 'Run failed', message: `"${titles.get(r.projectId) ?? 'A project'}" stopped with a failed step. Retry or skip the step to continue.`, dedupeKey: `run_failed:${r.id}:${r.updatedAt.getTime()}`, link: `/runs/${r.id}` });
    }
    await this.prisma.$executeRaw`UPDATE alerts a SET resolved_at = now() FROM workflow_runs r WHERE a.resolved_at IS NULL AND a.kind = 'run_failed' AND a.link = '/runs/' || r.id AND r.status <> 'failed'`;
  }

  private async ruleCircuits() {
    const open = await this.circuits.listOpen();
    const minMs = config.CIRCUIT_ALERT_MIN * 60_000;
    for (const c of open.filter((x) => (x.openForMs ?? 0) >= minMs)) {
      await this.raise({ workspaceId: c.workspaceId, kind: 'provider_circuit_open', title: 'Provider circuit open', message: `${c.providerId} has been failing for ${Math.round((c.openForMs ?? 0) / 60_000)} min; calls go to the next provider.`, dedupeKey: `circuit:${c.workspaceId}:${c.providerId}:${Math.floor(Date.now() / 3600_000)}`, link: '/ai' });
    }
    const keys = new Set(open.map((c) => `${c.workspaceId}:${c.providerId}`));
    const openAlerts = await this.prisma.alert.findMany({ where: { kind: 'provider_circuit_open', resolvedAt: null }, select: { id: true, dedupeKey: true } });
    for (const a of openAlerts) { const [, ws, pid] = a.dedupeKey.split(':'); if (!keys.has(`${ws}:${pid}`)) await this.prisma.alert.update({ where: { id: a.id }, data: { resolvedAt: new Date() } }); }
  }

  async queueStats() {
    const out: { name: string; waiting: number; active: number; delayed: number; failed: number; oldestWaitingS: number | null }[] = [];
    for (const name of QUEUES) {
      const q = this.queues.queue(name);
      const [counts, oldest] = await Promise.all([q.getJobCounts('waiting', 'active', 'delayed', 'failed'), q.getJobs(['waiting'], 0, 0, true)]);
      out.push({ name, waiting: counts.waiting ?? 0, active: counts.active ?? 0, delayed: counts.delayed ?? 0, failed: counts.failed ?? 0, oldestWaitingS: oldest[0] ? Math.round((Date.now() - oldest[0].timestamp) / 1000) : null });
    }
    return out;
  }

  private async ruleBacklog() {
    const limit = config.QUEUE_BACKLOG_MIN * 60;
    const stats = await this.queueStats().catch(() => []);
    for (const q of stats) {
      if ((q.oldestWaitingS ?? 0) >= limit) {
        await this.raise({ workspaceId: null, kind: 'queue_backlog', title: 'Queue backlog', message: `The ${q.name} queue has ${q.waiting} waiting jobs; the oldest has waited ${Math.round(q.oldestWaitingS! / 60)} min.`, dedupeKey: `backlog:${q.name}:${new Date().toISOString().slice(0, 13)}`, link: '/ops' });
      } else await this.resolveWhere({ kind: 'queue_backlog', dedupeKey: { startsWith: `backlog:${q.name}:` } });
    }
  }

  private async ruleAccounts() {
    const accs = await this.prisma.socialAccount.findMany({ where: { status: 'needs_reconnect' } });
    for (const a of accs) {
      await this.raise({ workspaceId: a.workspaceId, kind: 'account_needs_reconnect', title: 'Account needs reconnect', message: `${a.displayName}: ${a.statusReason ?? 'the token can no longer be refreshed'}. Publishing to it is paused.`, dedupeKey: `reconnect:${a.id}:${a.updatedAt.getTime()}`, link: `/social?clientId=${a.clientId}` });
    }
    const ids = new Set(accs.map((a) => a.id));
    const open = await this.prisma.alert.findMany({ where: { kind: 'account_needs_reconnect', resolvedAt: null }, select: { id: true, dedupeKey: true } });
    for (const a of open) if (!ids.has(a.dedupeKey.split(':')[1]!)) await this.prisma.alert.update({ where: { id: a.id }, data: { resolvedAt: new Date() } });
  }

  private async rulePublishFailed() {
    const posts = await this.prisma.post.findMany({ where: { status: 'failed', updatedAt: { gte: new Date(Date.now() - 24 * 3600_000) } }, include: { account: { select: { displayName: true } } } });
    for (const p of posts) {
      await this.raise({ workspaceId: p.workspaceId, kind: 'publish_failed', title: 'Publish failed', message: `${p.account.displayName}: ${p.error ?? 'the post failed'}. Retry it from the calendar.`, dedupeKey: `publish_failed:${p.id}:${p.updatedAt.getTime()}`, link: `/calendar?post=${p.id}` });
    }
    const open = await this.prisma.alert.findMany({ where: { kind: 'publish_failed', resolvedAt: null }, select: { id: true, dedupeKey: true } });
    for (const a of open) {
      const post = await this.prisma.post.findUnique({ where: { id: a.dedupeKey.split(':')[1]! }, select: { status: true } });
      if (!post || post.status !== 'failed') await this.prisma.alert.update({ where: { id: a.id }, data: { resolvedAt: new Date() } });
    }
  }

  /** docs/35 G10: a missed slot (or a publish that may have gone live) waits for a person: publish now or reschedule. */
  private async rulePublishDecision() {
    const posts = await this.prisma.post.findMany({ where: { status: 'needs_decision' }, include: { account: { select: { displayName: true } } }, take: 500 });
    for (const p of posts) {
      await this.raise({ workspaceId: p.workspaceId, kind: 'publish_needs_decision', title: 'Post needs a decision', message: `${p.account.displayName}: ${p.holdReason ?? 'the posting time was missed'}. Publish it now or pick a new time.`, dedupeKey: `publish_decision:${p.id}`, link: `/calendar?post=${p.id}` });
    }
    const ids = new Set(posts.map((p) => p.id));
    const open = await this.prisma.alert.findMany({ where: { kind: 'publish_needs_decision', resolvedAt: null }, select: { id: true, dedupeKey: true } });
    for (const a of open) if (!ids.has(a.dedupeKey.split(':')[1]!)) await this.prisma.alert.update({ where: { id: a.id }, data: { resolvedAt: new Date() } });
  }

  /** docs/35 G10: say when a post went live, with its link. Once per post, never again after it clears. */
  private async rulePublished() {
    const posts = await this.prisma.post.findMany({ where: { status: 'published', publishedAt: { gte: new Date(Date.now() - 24 * 3600_000) } }, include: { account: { select: { displayName: true } } }, take: 500 });
    for (const p of posts) {
      const what = p.title?.trim() || p.caption.split('\n')[0]!.slice(0, 80) || 'The video';
      await this.raise({ workspaceId: p.workspaceId, kind: 'post_published', title: 'Post is live', message: `${what} is live on ${p.account.displayName}.`, dedupeKey: `post_published:${p.id}`, link: p.permalink ?? `/calendar?post=${p.id}`, once: true });
    }
  }

  /** Notices (approved, comments, live) are good news, not problems: they clear a few days after they last changed. */
  private async ruleNoticesExpire() {
    await this.resolveWhere({ kind: { in: [...NOTICE_KINDS] }, lastAt: { lt: new Date(Date.now() - NOTICE_TTL_MS) } });
  }

  private async ruleDisk() {
    const d = await diskInfo().catch(() => null);
    if (!d) return;
    if (d.freePct < config.DISK_ALERT_PCT) {
      await this.raise({ workspaceId: null, kind: 'disk_low', title: 'Disk space low', message: `${d.freePct}% free on ${d.path}${d.rendersPaused ? ': new renders are paused and old temp files were purged' : ''}.`, dedupeKey: `disk_low:${new Date().toISOString().slice(0, 10)}`, link: '/ops', severity: d.rendersPaused ? 'critical' : 'high' });
    } else await this.resolveWhere({ kind: 'disk_low' });
  }

  private async ruleBackup() {
    const last = await this.prisma.backup.findFirst({ where: { status: { in: ['succeeded', 'failed'] } }, orderBy: { startedAt: 'desc' } });
    if (last?.status === 'failed') {
      await this.raise({ workspaceId: null, kind: 'backup_failed', title: 'Backup failed', message: `The ${last.trigger} backup at ${last.startedAt.toISOString()} failed: ${last.error ?? 'unknown error'}.`, dedupeKey: `backup_failed:${last.id}`, link: '/ops' });
    } else if (last?.status === 'succeeded') await this.resolveWhere({ kind: 'backup_failed' });
  }

  counts(a: AuthContext) {
    return Promise.all(ALERT_SEVERITIES.map((s) => this.prisma.alert.count({ where: { ...this.visible(a), resolvedAt: null, severity: s } }))).then((n) => Object.fromEntries(ALERT_SEVERITIES.map((s, i) => [s, n[i]!])) as Record<AlertSeverity, number>);
  }
}
