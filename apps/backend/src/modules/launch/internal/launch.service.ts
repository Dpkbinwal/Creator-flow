import { Injectable } from '@nestjs/common';
import {
  DEFAULT_NOTIFICATION_SETTINGS, LAUNCH_ITEMS, UAT_MIN_CLIENTS, UAT_MIN_VIDEOS_PER_CLIENT,
  type AutoStatus, type GoLiveBody, type LaunchItemBody, type LaunchItemView, type LaunchView, type ManualStatus, type NotificationSettings,
  type UatFeedbackBody, type UatFeedbackView, type UatSummary,
} from '@cf/shared';
import type { z } from 'zod';
import { aiSimulation, billingSimulation, config, metaLive, publishSimulation, threadsLive, youtubeLive } from '../../../platform/config';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { buildInfo, productionChecks } from '../../../platform/production';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';

const DAY = 86_400_000;
/** docs/35 G28: the checklist is the installation's, stored under the nil UUID (launch_items has no workspace FK). */
export const INSTALLATION_ID = '00000000-0000-0000-0000-000000000000';
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
const isLocal = (u: string) => { try { return ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(new URL(u).hostname); } catch { return true; } };

/**
 * GA readiness (docs/15 §8, test strategy §6 + §8). Automatic items read the running system; manual items are signed
 * off by an admin with a note (a waiver needs a reason); the go-live decision is recorded only when nothing required
 * is blocking. Every sign-off and the decision are audited.
 */
@Injectable()
export class LaunchService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async auto(): Promise<Record<string, { status: AutoStatus; detail: string }>> {
    const now = Date.now();
    const [keys, backup, drill, realTest, simTest, workspaces, posts, uat] = await Promise.all([
      this.prisma.providerKey.count(),
      this.prisma.backup.findFirst({ where: { status: 'succeeded' }, orderBy: { startedAt: 'desc' } }),
      this.prisma.restoreDrill.findFirst({ where: { status: 'passed' }, orderBy: { startedAt: 'desc' } }),
      this.prisma.outboundMessage.findFirst({ where: { kind: 'alert.test', status: 'sent', createdAt: { gte: new Date(now - 30 * DAY) } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.outboundMessage.findFirst({ where: { kind: 'alert.test', status: 'simulated' }, orderBy: { createdAt: 'desc' } }),
      this.prisma.workspace.findMany({ where: { status: 'active' }, select: { aiMonthlyCap: true, notificationSettings: true } }),
      this.prisma.$queryRaw<{ total: number; labelled: number }[]>`
        SELECT count(*)::int AS total, count(*) FILTER (WHERE ai_disclosure)::int AS labelled FROM posts
        WHERE created_at >= ${new Date(now - 30 * DAY)}`,
      this.uatCounts(),
    ]);
    const prod = productionChecks();
    const prodBad = prod.filter((c) => !c.ok);
    // Every active workspace needs a monthly AI cap and someone who receives its alerts.
    const listenersOf = (w: (typeof workspaces)[number]) => {
      const ns = { ...DEFAULT_NOTIFICATION_SETTINGS, ...((w.notificationSettings ?? {}) as Partial<NotificationSettings>) };
      return (ns.email?.enabled && ns.email.recipients.length ? ns.email.recipients.length : 0) + (ns.telegram?.enabled && ns.telegram.chatId ? 1 : 0);
    };
    const noCap = workspaces.filter((w) => !(Number(w.aiMonthlyCap) > 0)).length;
    const deaf = workspaces.filter((w) => !listenersOf(w)).length;
    const p = posts[0] ?? { total: 0, labelled: 0 };
    const pilots = uat.filter((c) => c.videos >= UAT_MIN_VIDEOS_PER_CLIENT).length;
    const ago = (d: Date) => { const h = Math.round((now - d.getTime()) / 3_600_000); return h < 1 ? 'less than an hour ago' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`; };
    return {
      ai_disclosure: { status: 'pass', detail: p.total ? `${p.labelled} of ${p.total} posts in the last 30 days carry the label` : 'On by default for every new post' },
      production_config: prodBad.length
        ? { status: config.NODE_ENV === 'production' ? 'fail' : 'simulated', detail: `${config.NODE_ENV === 'production' ? 'Failing' : `Not production (${config.NODE_ENV})`}: ${prodBad.map((c) => c.label).join(', ')}` }
        : { status: 'pass', detail: 'All production checks pass' },
      ai_providers: aiSimulation
        ? { status: 'simulated', detail: `AI_SIMULATE is on${keys ? ` (${keys} key${keys === 1 ? '' : 's'} saved)` : ', no keys saved'}` }
        : keys ? { status: 'pass', detail: `${keys} provider key${keys === 1 ? '' : 's'} saved; live calls` } : { status: 'fail', detail: 'Simulation is off but no provider keys are saved' },
      platform_credentials: publishSimulation ? { status: 'simulated', detail: 'Publishing to simulated platforms' }
        : youtubeLive && metaLive ? { status: 'pass', detail: `Publishing to the real platforms (YouTube, Meta${threadsLive ? ', Threads' : ''})` }
        : { status: 'fail', detail: `Simulation is off but app credentials are missing: ${[!youtubeLive && 'YouTube', !metaLive && 'Meta'].filter(Boolean).join(', ')}` },
      alert_channel: realTest ? { status: 'pass', detail: `Test alert delivered ${ago(realTest.createdAt)} to ${realTest.to}` }
        : simTest ? { status: 'simulated', detail: 'Test alert sent, but email/Telegram are simulated (no keys)' } : { status: 'fail', detail: 'No test alert sent yet (Ops → Send test alert)' },
      payments: billingSimulation ? { status: 'simulated', detail: 'Simulated payments (test cards)' }
        : config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET ? { status: 'pass', detail: 'Payment provider connected' }
        : { status: 'fail', detail: 'Simulation is off but RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are missing' },
      backups: backup && now - (backup.finishedAt ?? backup.startedAt).getTime() < 26 * 3_600_000
        ? { status: 'pass', detail: `Last good backup ${ago(backup.finishedAt ?? backup.startedAt)}` }
        : { status: 'fail', detail: backup ? `Last good backup ${ago(backup.finishedAt ?? backup.startedAt)}` : 'No successful backup yet' },
      backups_offsite: isLocal(config.S3_ENDPOINT) ? { status: 'simulated', detail: 'Storage is on this machine (local S3)' } : { status: 'pass', detail: `Off-site storage: ${new URL(config.S3_ENDPOINT).hostname}` },
      restore_drill: drill && now - (drill.finishedAt ?? drill.startedAt).getTime() < 30 * DAY
        ? { status: 'pass', detail: `Passed ${ago(drill.finishedAt ?? drill.startedAt)}` }
        : { status: 'fail', detail: drill ? `Last passed ${ago(drill.finishedAt ?? drill.startedAt)} (older than 30 days)` : 'No restore drill has passed yet' },
      budgets_alerts: workspaces.length && !noCap && !deaf
        ? { status: 'pass', detail: `All ${workspaces.length} active workspace${workspaces.length === 1 ? ' has' : 's have'} a monthly AI cap and an alert recipient` }
        : { status: 'fail', detail: !workspaces.length ? 'No active workspace yet' : [noCap && `${noCap} of ${workspaces.length} active workspaces have no monthly AI cap`, deaf && `${deaf} have nobody receiving alerts`].filter(Boolean).join('; ') },
      uat_feedback: pilots >= UAT_MIN_CLIENTS
        ? { status: 'pass', detail: `${pilots} clients have feedback on ${UAT_MIN_VIDEOS_PER_CLIENT}+ videos` }
        : { status: 'fail', detail: uat.length ? `${uat.map((c) => `${c.name}: ${c.videos}`).join(', ')} (need ${UAT_MIN_VIDEOS_PER_CLIENT} videos for ${UAT_MIN_CLIENTS} clients)` : 'No UAT feedback yet' },
    };
  }

  private uatCounts() {
    return this.prisma.$queryRaw<{ client_id: string; name: string; videos: number }[]>`
      SELECT f.client_id, c.name, count(DISTINCT f.project_id)::int AS videos FROM uat_feedback f JOIN clients c ON c.id = f.client_id
      GROUP BY 1, 2 ORDER BY 3 DESC`.then((r) => r.map((x) => ({ clientId: x.client_id, name: x.name, videos: x.videos })));
  }

  /** docs/35 G28: platform staff only (not in a support session); customer admins never see the operator's checklist. */
  private staff(a: AuthContext) {
    if (a.platformRole === 'none' || a.impersonatorUserId) throw Errors.forbidden('The launch checklist is for the platform team.');
  }

  async view(a: AuthContext): Promise<LaunchView> {
    this.staff(a);
    const [auto, rows, uat] = await Promise.all([this.auto(), this.prisma.launchItem.findMany({ where: { workspaceId: INSTALLATION_ID } }), this.uat()]);
    const signed = new Map(rows.map((r) => [r.key, r]));
    const items: LaunchItemView[] = LAUNCH_ITEMS.map((d) => {
      if (d.kind === 'auto') {
        const r = auto[d.key] ?? { status: 'fail' as const, detail: 'Not measured' };
        return { ...d, status: r.status, detail: r.detail, blocking: d.required && r.status !== 'pass', signedBy: null, signedAt: null };
      }
      const s = signed.get(d.key);
      const status = (s?.status ?? 'open') as ManualStatus;
      return { ...d, status, detail: s?.note ?? '', blocking: d.required && status === 'open', signedBy: s?.byName ?? null, signedAt: s?.at.toISOString() ?? null };
    });
    const go = signed.get('go_live');
    const b = buildInfo();
    return {
      items,
      summary: {
        total: items.length,
        ready: items.filter((i) => ['pass', 'done', 'waived'].includes(i.status)).length,
        blocking: items.filter((i) => i.blocking).length,
        simulated: items.filter((i) => i.status === 'simulated').length,
      },
      decision: go ? { decidedBy: go.byName ?? 'Admin', decidedAt: go.at.toISOString(), note: go.note ?? '' } : null,
      uat,
      build: { version: b.version, commit: b.commit, environment: b.environment, startedAt: b.startedAt },
    };
  }

  async sign(a: AuthContext, key: string, body: LaunchItemBody): Promise<LaunchView> {
    this.staff(a);
    const def = LAUNCH_ITEMS.find((d) => d.key === key);
    if (!def) throw Errors.notFound('Checklist item');
    if (def.kind === 'auto') throw Errors.conflict('This item is checked automatically and cannot be signed off by hand.');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    const before = await this.prisma.launchItem.findUnique({ where: { workspaceId_key: { workspaceId: INSTALLATION_ID, key } } });
    await this.prisma.$transaction(async (tx) => {
      if (body.status === 'open') await tx.launchItem.deleteMany({ where: { workspaceId: INSTALLATION_ID, key } });
      else await tx.launchItem.upsert({
        where: { workspaceId_key: { workspaceId: INSTALLATION_ID, key } },
        create: { workspaceId: INSTALLATION_ID, key, status: body.status, note: body.note ?? null, byUserId: a.userId, byName: user.name },
        update: { status: body.status, note: body.note ?? null, byUserId: a.userId, byName: user.name, at: new Date() },
      });
      // Reopening anything after the decision withdraws the decision: it was taken on a different checklist.
      if (body.status === 'open') await tx.launchItem.deleteMany({ where: { workspaceId: INSTALLATION_ID, key: 'go_live' } });
      await this.audit.record({ workspaceId: null, actorKind: 'user', actorId: a.userId, action: 'launch.sign', targetType: 'launch_item', targetId: key, before: before ? { key, status: before.status, note: before.note } : { key, status: 'open' }, after: { key, ...body }, ip: a.ip }, tx);
    });
    return this.view(a);
  }

  /** The Business Owner's go-live decision (M6). Refused while any required item is blocking. */
  async decide(a: AuthContext, body: z.infer<typeof GoLiveBody>): Promise<LaunchView> {
    this.staff(a);
    const v = await this.view(a);
    const blocking = v.items.filter((i) => i.blocking);
    if (blocking.length) throw Errors.conflict(`${blocking.length} required item${blocking.length === 1 ? ' is' : 's are'} not ready.`, { blocking: blocking.map((i) => i.key) });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    await this.prisma.launchItem.upsert({
      where: { workspaceId_key: { workspaceId: INSTALLATION_ID, key: 'go_live' } },
      create: { workspaceId: INSTALLATION_ID, key: 'go_live', status: 'decided', note: body.note, byUserId: a.userId, byName: user.name },
      update: { status: 'decided', note: body.note, byUserId: a.userId, byName: user.name, at: new Date() },
    });
    await this.audit.record({ workspaceId: null, actorKind: 'user', actorId: a.userId, action: 'launch.go_live', targetType: 'installation', after: { note: body.note, build: v.build }, ip: a.ip });
    return this.view(a);
  }

  async withdraw(a: AuthContext): Promise<LaunchView> {
    this.staff(a);
    const r = await this.prisma.launchItem.deleteMany({ where: { workspaceId: INSTALLATION_ID, key: 'go_live' } });
    if (!r.count) throw Errors.conflict('There is no go-live decision to withdraw.');
    await this.audit.record({ workspaceId: null, actorKind: 'user', actorId: a.userId, action: 'launch.withdraw', targetType: 'installation', ip: a.ip });
    return this.view(a);
  }

  // ───────────────────────── UAT feedback (test strategy §8) ─────────────────────────

  private async project(a: AuthContext, projectId: string) {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId }, select: { id: true, clientId: true } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  private async feedbackViews(rows: { id: string; projectId: string; userId: string; usable: boolean; minutes: number; approvalClear: boolean | null; hadErrors: boolean; errors: string | null; notes: string | null; mediaVersionId: string | null; updatedAt: Date }[]): Promise<UatFeedbackView[]> {
    const [users, versions] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } }),
      this.prisma.mediaVersion.findMany({ where: { id: { in: rows.map((r) => r.mediaVersionId).filter((x): x is string => !!x) } }, select: { id: true, version: true } }),
    ]);
    return rows.map((r) => ({
      id: r.id, projectId: r.projectId, userId: r.userId, userName: users.find((u) => u.id === r.userId)?.name ?? 'Unknown', usable: r.usable, minutes: r.minutes,
      approvalClear: r.approvalClear, hadErrors: r.hadErrors, errors: r.errors, notes: r.notes, version: versions.find((v) => v.id === r.mediaVersionId)?.version ?? null, updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async feedback(a: AuthContext, projectId: string): Promise<{ items: UatFeedbackView[] }> {
    await this.project(a, projectId);
    const rows = await this.prisma.uatFeedback.findMany({ where: { projectId, workspaceId: a.workspaceId }, orderBy: { updatedAt: 'desc' } });
    return { items: await this.feedbackViews(rows) };
  }

  /** One answer per person per video; answering again replaces it (the latest final version is recorded). */
  async saveFeedback(a: AuthContext, projectId: string, body: UatFeedbackBody): Promise<UatFeedbackView> {
    const p = await this.project(a, projectId);
    const latest = await this.prisma.mediaVersion.findFirst({ where: { projectId, master: true }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!latest) throw Errors.conflict('This project has no finished video yet: UAT feedback is about a video.');
    const data = { usable: body.usable, minutes: body.minutes, approvalClear: body.approvalClear ?? null, hadErrors: body.hadErrors, errors: body.hadErrors ? body.errors ?? null : null, notes: body.notes ?? null, mediaVersionId: latest.id };
    const row = await this.prisma.uatFeedback.upsert({
      where: { projectId_userId: { projectId, userId: a.userId } },
      create: { workspaceId: a.workspaceId, projectId, clientId: p.clientId, userId: a.userId, ...data },
      update: data,
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'uat.feedback', targetType: 'project', targetId: projectId, after: { usable: body.usable, minutes: body.minutes, hadErrors: body.hadErrors }, ip: a.ip });
    return (await this.feedbackViews([row]))[0]!;
  }

  /** The installation's UAT picture (all pilot workspaces); each workspace still keeps its own feedback rows. */
  async uat(): Promise<UatSummary> {
    const rows = await this.prisma.$queryRaw<{ client_id: string; name: string; entries: number; videos: number; usable: number; minutes: number | null; clear_yes: number; clear_n: number; errs: number }[]>`
      SELECT f.client_id, c.name, count(*)::int AS entries, count(DISTINCT f.project_id)::int AS videos,
        count(*) FILTER (WHERE f.usable)::int AS usable, avg(f.minutes)::float AS minutes,
        count(*) FILTER (WHERE f.approval_clear)::int AS clear_yes, count(f.approval_clear)::int AS clear_n,
        count(*) FILTER (WHERE f.had_errors)::int AS errs
      FROM uat_feedback f JOIN clients c ON c.id = f.client_id GROUP BY 1, 2 ORDER BY 4 DESC, 2`;
    const recent = await this.prisma.$queryRaw<{ project_id: string; title: string; client: string; by: string; errors: string; at: Date }[]>`
      SELECT f.project_id, p.title, c.name AS client, u.name AS by, f.errors, f.updated_at AS at FROM uat_feedback f
      JOIN projects p ON p.id = f.project_id JOIN clients c ON c.id = f.client_id JOIN users u ON u.id = f.user_id
      WHERE f.had_errors ORDER BY f.updated_at DESC LIMIT 20`;
    const sum = (k: 'entries' | 'videos' | 'usable' | 'clear_yes' | 'clear_n' | 'errs') => rows.reduce((s, r) => s + r[k], 0);
    const entries = sum('entries');
    const minutes = entries ? rows.reduce((s, r) => s + (r.minutes ?? 0) * r.entries, 0) / entries : null;
    return {
      entries, videos: sum('videos'), usablePct: pct(sum('usable'), entries), avgMinutes: minutes === null ? null : Math.round(minutes * 10) / 10,
      approvalClearPct: pct(sum('clear_yes'), sum('clear_n')), errorPct: pct(sum('errs'), entries),
      perClient: rows.map((r) => ({ clientId: r.client_id, name: r.name, videos: r.videos, usablePct: pct(r.usable, r.entries), avgMinutes: r.minutes === null ? null : Math.round(r.minutes * 10) / 10 })),
      recentErrors: recent.map((r) => ({ projectId: r.project_id, projectTitle: r.title, clientName: r.client, by: r.by, errors: r.errors, at: r.at.toISOString() })),
    };
  }
}
