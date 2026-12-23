import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { ClientReportLink } from '@prisma/client';
import type { ClientReportLinkView, ClientReportView, CreateReportLinkBody, CreateReportLinkResult } from '@cf/shared';
import { webPublicUrl } from '../../../platform/config';
import { decryptSecret, encryptSecret, randomToken, sha256 } from '../../../platform/crypto';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MessagesService } from '../../notifications/public';
import { AnalyticsService } from './analytics.service';

const DAY = 86_400_000;
const invalid = () => new AppError(401, 'REVIEW_LINK_INVALID', 'This report link is not valid any more. Ask the team for a new one.');
const fmtDate = (d: Date) => d.toUTCString().slice(0, 16);

/**
 * docs/35 G14: what the client receives about results. A private report link per client (token hashed, expiry, revoke),
 * a printable page that reads it, and an optional email with the link at the start of each month.
 * The report shows results only: never AI cost, other clients or internal notes.
 */
@Injectable()
export class ClientReportsService implements OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
  ) {}

  onApplicationBootstrap() {
    this.periodic.every('client-reports.monthly', 6 * 3600_000, () => this.sendMonthly());
  }

  private view(l: ClientReportLink, names: Map<string, string>): ClientReportLinkView {
    return {
      id: l.id, clientId: l.clientId, rangeDays: l.rangeDays, monthlyEmail: l.monthlyEmail, expiresAt: l.expiresAt.toISOString(),
      revokedAt: l.revokedAt?.toISOString() ?? null, createdAt: l.createdAt.toISOString(), createdByName: l.createdBy ? names.get(l.createdBy) ?? null : null,
      lastEmailedAt: l.lastEmailedAt?.toISOString() ?? null, active: !l.revokedAt && l.expiresAt.getTime() > Date.now(),
    };
  }

  private async names(rows: ClientReportLink[]) {
    const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private async client(a: AuthContext, clientId: string) {
    const c = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId } });
    if (!c) throw Errors.notFound('Client');
    return c;
  }

  async list(a: AuthContext, clientId: string): Promise<{ items: ClientReportLinkView[] }> {
    await this.client(a, clientId);
    const rows = await this.prisma.clientReportLink.findMany({ where: { clientId }, orderBy: { createdAt: 'desc' }, take: 50 });
    const names = await this.names(rows);
    return { items: rows.map((r) => this.view(r, names)) };
  }

  async create(a: AuthContext, clientId: string, b: CreateReportLinkBody): Promise<CreateReportLinkResult> {
    const c = await this.client(a, clientId);
    if (b.monthlyEmail && !c.contactEmail) throw Errors.validation([{ path: ['monthlyEmail'], message: `Add a contact email for ${c.name} first, so the monthly report has somewhere to go.` }]);
    const token = randomToken(32);
    const row = await this.prisma.clientReportLink.create({
      data: {
        workspaceId: a.workspaceId, clientId, tokenHash: sha256(token), tokenEnc: b.monthlyEmail ? encryptSecret(token) : null,
        rangeDays: b.rangeDays, monthlyEmail: b.monthlyEmail, expiresAt: new Date(Date.now() + b.expiresInDays * DAY), createdBy: a.userId,
      },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client_report.link_created', targetType: 'client', targetId: clientId, after: { linkId: row.id, rangeDays: b.rangeDays, monthlyEmail: b.monthlyEmail, expiresAt: row.expiresAt.toISOString() }, ip: a.ip });
    return { link: this.view(row, await this.names([row])), url: `${webPublicUrl}/report/${token}` };
  }

  async revoke(a: AuthContext, id: string): Promise<ClientReportLinkView> {
    const l = await this.prisma.clientReportLink.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!l) throw Errors.notFound('Report link');
    const row = l.revokedAt ? l : await this.prisma.clientReportLink.update({ where: { id }, data: { revokedAt: new Date(), tokenEnc: null } });
    if (!l.revokedAt) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client_report.link_revoked', targetType: 'client', targetId: l.clientId, after: { linkId: id }, ip: a.ip });
    return this.view(row, await this.names([row]));
  }

  private async resolve(header: string | undefined) {
    const m = /^Report\s+([A-Za-z0-9_-]{20,200})$/.exec(header?.trim() ?? '');
    if (!m) throw invalid();
    const l = await this.prisma.clientReportLink.findUnique({ where: { tokenHash: sha256(m[1]!) } });
    if (!l || l.revokedAt || l.expiresAt.getTime() <= Date.now()) throw invalid();
    return l;
  }

  /** The report behind a link (public: the token is the only credential). */
  async report(header: string | undefined): Promise<ClientReportView> {
    return this.build(await this.resolve(header));
  }

  private async build(l: ClientReportLink): Promise<ClientReportView> {
    const c = await this.prisma.client.findUniqueOrThrow({ where: { id: l.clientId }, include: { brandKit: true, workspace: { select: { name: true } } } });
    const s = await this.analytics.summary({ workspaceId: l.workspaceId } as AuthContext, { range: l.rangeDays, clientId: l.clientId });
    const colors = (c.brandKit?.colors ?? {}) as Record<string, string>;
    return {
      clientName: c.name, workspaceName: c.workspace.name, brandColor: colors.primary ?? colors.accent ?? null,
      range: s.range, from: s.from, to: s.to, generatedAt: new Date().toISOString(), expiresAt: l.expiresAt.toISOString(),
      kpis: s.kpis.filter((k) => k.key !== 'viewsPerUsd'), // our spend is not the client's business
      series: s.series,
      top: s.top.map((t) => ({ platform: t.platform, title: t.title, projectTitle: t.projectTitle, permalink: t.permalink, publishedAt: t.publishedAt, totals: t.totals, engagementRate: t.engagementRate })),
      videos: s.campaigns.map((x) => ({ projectTitle: x.projectTitle, posts: x.posts, views: x.views, engagementRate: x.engagementRate })),
      note: s.coverage.note,
    };
  }

  /**
   * Monthly email: each live link with "email it monthly" gets one email per calendar month (UTC) to the client's contact
   * email, with the same link. Runs every 6 h; the first run in a new month sends.
   */
  async sendMonthly(now = new Date()) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const due = await this.prisma.clientReportLink.findMany({
      where: { monthlyEmail: true, revokedAt: null, expiresAt: { gt: now }, tokenEnc: { not: null }, OR: [{ lastEmailedAt: null }, { lastEmailedAt: { lt: monthStart } }] },
      take: 200,
    });
    let sent = 0;
    for (const l of due) {
      try {
        // Claim first, so two workers never both send.
        const claim = await this.prisma.clientReportLink.updateMany({ where: { id: l.id, OR: [{ lastEmailedAt: null }, { lastEmailedAt: { lt: monthStart } }] }, data: { lastEmailedAt: now } });
        if (!claim.count) continue;
        const c = await this.prisma.client.findUnique({ where: { id: l.clientId }, include: { workspace: { select: { name: true } } } });
        if (!c?.contactEmail) continue;
        const token = decryptSecret(l.tokenEnc!);
        const r = await this.build(l);
        const views = r.kpis.find((k) => k.key === 'views')?.value ?? 0;
        const posts = r.kpis.find((k) => k.key === 'posts')?.value ?? 0;
        await this.messages.send({
          workspaceId: l.workspaceId, channel: 'email', to: c.contactEmail, kind: 'client.report', template: 'client.report', redact: [token],
          vars: { clientName: c.name, workspaceName: c.workspace.name, period: `the last ${l.rangeDays} days`, views: views.toLocaleString('en-US'), posts: String(posts), link: `${webPublicUrl}/report/${token}`, expiresAt: fmtDate(l.expiresAt) },
        });
        sent++;
      } catch (e) {
        logger.warn({ linkId: l.id, err: (e as Error).message }, 'client report: monthly email failed');
      }
    }
    return { due: due.length, sent };
  }
}
