import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Prisma, type ClientReportLink } from '@prisma/client';
import {
  DEFAULT_REPORT_SECTIONS, reportSections,
  type ClientReportBranding, type ClientReportLinkView, type ClientReportNarrativeView, type ClientReportView, type CreateReportLinkBody, type CreateReportLinkResult,
  type ReportBrandingView, type ReportSections, type SendReportResult, type SocialPlatform, type UpdateReportBrandingBody, type UpdateReportLinkBody,
} from '@cf/shared';
import { webPublicUrl } from '../../../platform/config';
import { decryptSecret, encryptSecret, randomToken, sha256 } from '../../../platform/crypto';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
import { MessagesService } from '../../notifications/public';
import { RenderService } from '../../render/public';
import { AnalyticsService } from './analytics.service';
import { ClientReportNarrativeService } from './client-report-narrative.service';
import { monthKey } from './report-narrative';
import { reportHtml } from './report-html';

const DAY = 86_400_000;
const invalid = () => new AppError(401, 'REVIEW_LINK_INVALID', 'This report link is not valid any more. Ask the team for a new one.');
const fmtDate = (d: Date) => d.toUTCString().slice(0, 16);
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;
const LOGO_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
/** PDFs per link per 10 minutes (Chromium work on a public route) and at once per process. */
const PDF_PER_LINK = 10;
const PDF_CONCURRENT = 2;

/**
 * docs/35 G14: what the client receives about results. A private report link per client (token hashed, expiry, revoke),
 * a printable page that reads it, and an optional email with the link at the start of each month.
 * docs/38 §3.9 (v2): a narrative written from the numbers (cached per month by a job), sections on/off and white label
 * per link, the agency's name and logo, a PDF (server-built HTML printed by Chromium) and "Send now".
 * The report shows results only: never AI cost, other clients or internal notes.
 */
@Injectable()
export class ClientReportsService implements OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private readonly pdfHits = new Map<string, number[]>();
  private pdfBusy = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
    private readonly narratives: ClientReportNarrativeService,
    private readonly media: MediaService,
    private readonly render: RenderService,
  ) {}

  onApplicationBootstrap() {
    this.periodic.every('client-reports.monthly', 6 * 3600_000, () => this.sendMonthly());
  }

  private view(l: ClientReportLink, names: Map<string, string>, hasEmail: boolean): ClientReportLinkView {
    const active = !l.revokedAt && l.expiresAt.getTime() > Date.now();
    return {
      id: l.id, clientId: l.clientId, rangeDays: l.rangeDays, monthlyEmail: l.monthlyEmail, expiresAt: l.expiresAt.toISOString(),
      revokedAt: l.revokedAt?.toISOString() ?? null, createdAt: l.createdAt.toISOString(), createdByName: l.createdBy ? names.get(l.createdBy) ?? null : null,
      lastEmailedAt: l.lastEmailedAt?.toISOString() ?? null, active,
      sections: reportSections(l.sections), whiteLabel: l.whiteLabel, canSend: active && !!l.tokenEnc && hasEmail,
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

  private async link(a: AuthContext, id: string) {
    const l = await this.prisma.clientReportLink.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!l) throw Errors.notFound('Report link');
    return l;
  }

  private async one(l: ClientReportLink) {
    const c = await this.prisma.client.findUnique({ where: { id: l.clientId }, select: { contactEmail: true } });
    return this.view(l, await this.names([l]), !!c?.contactEmail);
  }

  async list(a: AuthContext, clientId: string): Promise<{ items: ClientReportLinkView[] }> {
    const c = await this.client(a, clientId);
    const rows = await this.prisma.clientReportLink.findMany({ where: { clientId }, orderBy: { createdAt: 'desc' }, take: 50 });
    const names = await this.names(rows);
    return { items: rows.map((r) => this.view(r, names, !!c.contactEmail)) };
  }

  async create(a: AuthContext, clientId: string, b: CreateReportLinkBody): Promise<CreateReportLinkResult> {
    const c = await this.client(a, clientId);
    if (b.monthlyEmail && !c.contactEmail) throw Errors.validation([{ path: ['monthlyEmail'], message: `Add a contact email for ${c.name} first, so the monthly report has somewhere to go.` }]);
    const token = randomToken(32);
    const sections: ReportSections = { ...DEFAULT_REPORT_SECTIONS, ...(b.sections ?? {}) };
    const row = await this.prisma.clientReportLink.create({
      data: {
        // v2: the token is kept encrypted for every link (not only monthly ones), so "Send now" can mail the same link.
        // Revoking clears it.
        workspaceId: a.workspaceId, clientId, tokenHash: sha256(token), tokenEnc: encryptSecret(token),
        rangeDays: b.rangeDays, monthlyEmail: b.monthlyEmail, expiresAt: new Date(Date.now() + b.expiresInDays * DAY), createdBy: a.userId,
        sections: sections as unknown as Prisma.InputJsonValue, whiteLabel: b.whiteLabel,
      },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client_report.link_created', targetType: 'client', targetId: clientId, after: { linkId: row.id, rangeDays: b.rangeDays, monthlyEmail: b.monthlyEmail, expiresAt: row.expiresAt.toISOString(), whiteLabel: b.whiteLabel }, ip: a.ip });
    // The month's narrative is written by a job (never in this request); until then the page shows the rule-based text.
    if (!(await this.prisma.clientReportNarrative.findFirst({ where: { clientId, month: monthKey(new Date()) }, select: { id: true } }))) await this.narratives.enqueue(a.workspaceId, clientId, a.userId);
    return { link: this.view(row, await this.names([row]), !!c.contactEmail), url: `${webPublicUrl}/report/${token}` };
  }

  /** docs/38 §3.9: sections, white label and the monthly email of a live link. */
  async update(a: AuthContext, id: string, b: UpdateReportLinkBody): Promise<ClientReportLinkView> {
    Policy.assert(a, 'client_report.manage');
    const l = await this.link(a, id);
    if (l.revokedAt || l.expiresAt.getTime() <= Date.now()) throw Errors.conflict('This link was revoked or has expired. Make a new one.');
    if (b.monthlyEmail && !l.monthlyEmail) {
      const c = await this.prisma.client.findUniqueOrThrow({ where: { id: l.clientId }, select: { name: true, contactEmail: true } });
      if (!c.contactEmail) throw Errors.validation([{ path: ['monthlyEmail'], message: `Add a contact email for ${c.name} first, so the monthly report has somewhere to go.` }]);
      if (!l.tokenEnc) throw Errors.conflict('This link was made before report emails could reuse it. Make a new link with the monthly email on.');
    }
    const data: Prisma.ClientReportLinkUpdateInput = {};
    if (b.sections) data.sections = { ...reportSections(l.sections), ...b.sections } as unknown as Prisma.InputJsonValue;
    if (b.whiteLabel !== undefined) data.whiteLabel = b.whiteLabel;
    if (b.monthlyEmail !== undefined) data.monthlyEmail = b.monthlyEmail;
    const row = await this.prisma.clientReportLink.update({ where: { id }, data });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client_report.link_updated', targetType: 'client', targetId: l.clientId, before: { sections: reportSections(l.sections), whiteLabel: l.whiteLabel, monthlyEmail: l.monthlyEmail }, after: { linkId: id, ...b }, ip: a.ip });
    return this.one(row);
  }

  async revoke(a: AuthContext, id: string): Promise<ClientReportLinkView> {
    const l = await this.link(a, id);
    const row = l.revokedAt ? l : await this.prisma.clientReportLink.update({ where: { id }, data: { revokedAt: new Date(), tokenEnc: null } });
    if (!l.revokedAt) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client_report.link_revoked', targetType: 'client', targetId: l.clientId, after: { linkId: id }, ip: a.ip });
    return this.one(row);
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
    return this.build(await this.resolve(header), { filter: true, logo: 'url' });
  }

  /**
   * The team's preview on the client page: every section's data (the page hides what is switched off, so toggles are
   * instant), with the settings of the chosen link, or the defaults for a new one.
   */
  async preview(a: AuthContext, clientId: string, linkId?: string): Promise<ClientReportView> {
    Policy.assert(a, 'client_report.read');
    await this.client(a, clientId);
    const l = linkId ? await this.link(a, linkId) : null;
    if (l && l.clientId !== clientId) throw Errors.notFound('Report link');
    const draft = l ?? ({ id: 'draft', workspaceId: a.workspaceId, clientId, rangeDays: 30, sections: DEFAULT_REPORT_SECTIONS, whiteLabel: false, expiresAt: new Date(Date.now() + 30 * DAY) } as unknown as ClientReportLink);
    return this.build(draft, { filter: false, logo: 'url' });
  }

  private async build(l: ClientReportLink, o: { filter: boolean; logo: 'url' | 'data' }): Promise<ClientReportView & { logoDataUrl?: string | null }> {
    const c = await this.prisma.client.findUniqueOrThrow({ where: { id: l.clientId }, include: { brandKit: true, workspace: { select: { name: true, agencyName: true, agencyLogoAssetId: true } } } });
    const s = await this.analytics.summary({ workspaceId: l.workspaceId } as AuthContext, { range: l.rangeDays, clientId: l.clientId });
    const colors = (c.brandKit?.colors ?? {}) as Record<string, string>;
    const sections = reportSections(l.sections);
    const on = (k: keyof ReportSections) => !o.filter || sections[k];
    const narrative: ClientReportNarrativeView = await this.narratives.current(l.workspaceId, l.clientId);
    const byPlatform = new Map<SocialPlatform, number>();
    for (const sr of s.series) byPlatform.set(sr.platform, (byPlatform.get(sr.platform) ?? 0) + sr.points.reduce((n, p) => n + p.views, 0));
    const accounts = await this.prisma.socialAccount.findMany({ where: { workspaceId: l.workspaceId, clientId: l.clientId }, select: { simulated: true } });

    const branding: ClientReportBranding = {
      agencyName: c.workspace.agencyName?.trim() || c.workspace.name,
      logoUrl: null, whiteLabel: l.whiteLabel, poweredBy: l.whiteLabel ? null : 'CreatorFlow',
    };
    let logoDataUrl: string | null = null;
    if (c.workspace.agencyLogoAssetId) {
      try {
        if (o.logo === 'url') branding.logoUrl = await this.media.signedUrl(c.workspace.agencyLogoAssetId, 3600);
        else {
          const asset = await this.prisma.mediaAsset.findFirst({ where: { id: c.workspace.agencyLogoAssetId, workspaceId: l.workspaceId }, select: { mime: true, bytes: true } });
          if (asset && LOGO_MIMES.includes(asset.mime) && Number(asset.bytes) <= 5 * 1024 * 1024) logoDataUrl = `data:${asset.mime};base64,${(await this.media.getBuffer(c.workspace.agencyLogoAssetId)).toString('base64')}`;
        }
      } catch (e) {
        logger.warn({ clientId: l.clientId, err: (e as Error).message }, 'client report: agency logo unavailable');
      }
    }

    return {
      clientName: c.name, workspaceName: branding.agencyName, brandColor: colors.primary ?? colors.accent ?? null,
      range: s.range, from: s.from, to: s.to, generatedAt: new Date().toISOString(), expiresAt: l.expiresAt.toISOString(),
      kpis: on('summary') ? s.kpis.filter((k) => k.key !== 'viewsPerUsd') : [], // our spend is not the client's business
      series: on('summary') ? s.series : [],
      top: on('top') ? s.top.map((t) => ({ platform: t.platform, title: t.title, projectTitle: t.projectTitle, permalink: t.permalink, publishedAt: t.publishedAt, totals: t.totals, engagementRate: t.engagementRate })) : [],
      videos: on('top') ? s.campaigns.map((x) => ({ projectTitle: x.projectTitle, posts: x.posts, views: x.views, engagementRate: x.engagementRate })) : [],
      note: s.coverage.note,
      platforms: on('platforms') ? [...byPlatform.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([platform, views]) => ({ platform, views })) : [],
      sections,
      narrative: {
        ...narrative,
        summary: on('summary') ? narrative.summary : null,
        worked: on('learned') ? narrative.worked : [],
        next: on('next') ? narrative.next : [],
      },
      branding,
      sample: narrative.simulated || (accounts.length > 0 && accounts.every((x) => x.simulated)),
      ...(o.logo === 'data' ? { logoDataUrl } : {}),
    };
  }

  // ───────────────────────── PDF ─────────────────────────

  private async pdfOf(l: ClientReportLink): Promise<{ pdf: Buffer; filename: string }> {
    const hits = (this.pdfHits.get(l.id) ?? []).filter((t) => t > Date.now() - 10 * 60_000);
    if (hits.length >= PDF_PER_LINK) throw Errors.rateLimited('This report was downloaded many times in the last few minutes. Try again shortly.');
    if (this.pdfBusy >= PDF_CONCURRENT) throw Errors.rateLimited('Several reports are being made right now. Try again in a moment.');
    hits.push(Date.now());
    this.pdfHits.set(l.id, hits);
    if (this.pdfHits.size > 5000) this.pdfHits.clear();
    this.pdfBusy++;
    try {
      const { logoDataUrl, ...view } = await this.build(l, { filter: true, logo: 'data' });
      let pdf: Buffer;
      try {
        pdf = await this.render.pdfFromHtml(reportHtml(view, logoDataUrl ?? null));
      } catch (e) {
        logger.warn({ linkId: l.id, err: (e as Error).message }, 'client report: PDF failed');
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'The PDF could not be made right now. Try again in a minute, or use Print → Save as PDF on the report page.');
      }
      const safe = view.clientName.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'client';
      return { pdf, filename: `${safe}-results-${view.narrative.month}.pdf` };
    } finally {
      this.pdfBusy--;
    }
  }

  /** The team's PDF of a link (as the client sees it: sections and white label applied). */
  async pdfForTeam(a: AuthContext, id: string) {
    Policy.assert(a, 'client_report.read');
    return this.pdfOf(await this.link(a, id));
  }

  /** The client's PDF: the token in `Authorization: Report <token>` or `?t=` (the query is redacted from logs). */
  async pdfForToken(header: string | undefined, t: string | undefined) {
    const auth = header?.trim() ? header : t && TOKEN.test(t) ? `Report ${t}` : undefined;
    return this.pdfOf(await this.resolve(auth));
  }

  // ───────────────────────── agency branding ─────────────────────────

  async branding(a: AuthContext): Promise<ReportBrandingView> {
    const w = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { name: true, agencyName: true, agencyLogoAssetId: true } });
    return { agencyName: w.agencyName, agencyLogoAssetId: w.agencyLogoAssetId, workspaceName: w.name };
  }

  async setBranding(a: AuthContext, b: UpdateReportBrandingBody): Promise<ReportBrandingView> {
    Policy.assert(a, 'client_report.manage');
    if (b.agencyLogoAssetId) {
      // Same rule as the brand kit logo: an image in this workspace (another workspace's asset looks like a missing one).
      const logo = await this.prisma.mediaAsset.findFirst({ where: { id: b.agencyLogoAssetId, workspaceId: a.workspaceId }, select: { mime: true } });
      if (!logo) throw Errors.validation([{ path: 'agencyLogoAssetId', message: 'Pick a logo from this workspace\u2019s Media Library.' }]);
      if (!LOGO_MIMES.includes(logo.mime)) throw Errors.validation([{ path: 'agencyLogoAssetId', message: 'The logo must be a PNG, JPEG or WebP image.' }]);
    }
    const before = await this.branding(a);
    const data: Prisma.WorkspaceUpdateInput = {};
    if (b.agencyName !== undefined) data.agencyName = b.agencyName?.trim() || null;
    if (b.agencyLogoAssetId !== undefined) data.agencyLogoAssetId = b.agencyLogoAssetId;
    await this.prisma.workspace.update({ where: { id: a.workspaceId }, data });
    const after = await this.branding(a);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client_report.branding', targetType: 'workspace', targetId: a.workspaceId, before: { agencyName: before.agencyName, agencyLogoAssetId: before.agencyLogoAssetId }, after: { agencyName: after.agencyName, agencyLogoAssetId: after.agencyLogoAssetId }, ip: a.ip });
    return after;
  }

  // ───────────────────────── email ─────────────────────────

  /** One report email through the normal email path (template client.report; the link is redacted from the stored copy). */
  private async deliver(l: ClientReportLink, to: string, token: string) {
    const r = await this.build(l, { filter: true, logo: 'url' });
    const c = await this.prisma.client.findUniqueOrThrow({ where: { id: l.clientId }, select: { name: true } });
    const views = r.kpis.find((k) => k.key === 'views')?.value ?? 0;
    const posts = r.kpis.find((k) => k.key === 'posts')?.value ?? 0;
    await this.messages.send({
      workspaceId: l.workspaceId, channel: 'email', to, kind: 'client.report', template: 'client.report', redact: [token],
      vars: {
        clientName: c.name, workspaceName: r.branding.agencyName, period: `the last ${l.rangeDays} days`, views: views.toLocaleString('en-US'), posts: String(posts),
        link: `${webPublicUrl}/report/${token}`, expiresAt: fmtDate(l.expiresAt), summary: r.narrative.summary ?? '',
      },
    });
  }

  /** "Send now": the same email as the monthly one, to the client's contact email, at once. */
  async sendNow(a: AuthContext, id: string): Promise<SendReportResult> {
    Policy.assert(a, 'client_report.send');
    const l = await this.link(a, id);
    if (l.revokedAt || l.expiresAt.getTime() <= Date.now()) throw Errors.conflict('This link was revoked or has expired. Make a new one.');
    const c = await this.prisma.client.findUniqueOrThrow({ where: { id: l.clientId }, select: { name: true, contactEmail: true } });
    if (!c.contactEmail) throw Errors.validation([{ path: 'contactEmail', message: `Add a contact email for ${c.name} first, so the report has somewhere to go.` }]);
    if (!l.tokenEnc) throw Errors.conflict('This link was made before reports could be sent from here. Make a new link, then press Send now.');
    await this.deliver(l, c.contactEmail, decryptSecret(l.tokenEnc));
    const row = await this.prisma.clientReportLink.update({ where: { id }, data: { lastEmailedAt: new Date() } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client_report.sent', targetType: 'client', targetId: l.clientId, after: { linkId: id, to: c.contactEmail }, ip: a.ip });
    return { sent: true, to: c.contactEmail, link: await this.one(row) };
  }

  /**
   * Monthly email: each live link with "email it monthly" gets one email per calendar month (UTC) to the client's contact
   * email, with the same link. Runs every 6 h; the first run in a new month sends. The month's narrative is written
   * first (this is a job, not a request), so the email and the page carry the new month's words.
   */
  async sendMonthly(now = new Date()) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const due = await this.prisma.clientReportLink.findMany({
      where: { monthlyEmail: true, revokedAt: null, expiresAt: { gt: now }, tokenEnc: { not: null }, OR: [{ lastEmailedAt: null }, { lastEmailedAt: { lt: monthStart } }] },
      take: 200,
    });
    let sent = 0;
    const written = new Set<string>();
    for (const l of due) {
      try {
        // Claim first, so two workers never both send.
        const claim = await this.prisma.clientReportLink.updateMany({ where: { id: l.id, OR: [{ lastEmailedAt: null }, { lastEmailedAt: { lt: monthStart } }] }, data: { lastEmailedAt: now } });
        if (!claim.count) continue;
        const c = await this.prisma.client.findUnique({ where: { id: l.clientId }, select: { contactEmail: true } });
        if (!c?.contactEmail) continue;
        if (!written.has(l.clientId)) {
          written.add(l.clientId);
          const cached = await this.prisma.clientReportNarrative.findFirst({ where: { clientId: l.clientId, month: monthKey(new Date()) }, select: { id: true } });
          if (!cached) await this.narratives.generateNow(l.workspaceId, l.clientId).catch((e: Error) => logger.warn({ clientId: l.clientId, err: e.message }, 'client report: monthly narrative failed'));
        }
        await this.deliver(l, c.contactEmail, decryptSecret(l.tokenEnc!));
        sent++;
      } catch (e) {
        logger.warn({ linkId: l.id, err: (e as Error).message }, 'client report: monthly email failed');
      }
    }
    return { due: due.length, sent };
  }
}
