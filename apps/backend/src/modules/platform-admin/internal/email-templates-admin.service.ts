import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_EMAIL_LAYOUT, EMAIL_TEMPLATE_KEYS, EmailContent, EmailLayout, renderEmail, sampleVars, validateEmailContent,
  type EmailTemplateDetail, type EmailTemplateRow,
} from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { compileMjml, EmailTemplatesService, MessagesService } from '../../notifications/public';

const DAY = 86_400_000;

/** Admin → Email templates (docs/25): drafts, preview, test send, publish with history, restore, reset, on/off, layout. */
@Injectable()
export class EmailTemplatesAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly templates: EmailTemplatesService,
    private readonly messages: MessagesService,
  ) {}

  private record(a: AuthContext, action: string, key: string, after?: unknown) {
    return this.audit.record({ workspaceId: null, actorKind: 'platform', actorId: a.userId, action, targetType: 'email_template', targetId: key, after, ip: a.ip });
  }

  private def(key: string) {
    if (!EMAIL_TEMPLATE_KEYS.includes(key)) throw Errors.notFound('Email template');
    return this.templates.def(key);
  }

  private check(key: string, content: EmailContent) {
    const errs = validateEmailContent(this.def(key), content);
    if (errs.length) throw Errors.validation({ template: errs });
  }

  private async names(ids: (string | null)[]) {
    const list = ids.filter((x): x is string => !!x);
    if (!list.length) return new Map<string, string>();
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(list)] } }, select: { id: true, name: true, email: true } });
    return new Map(users.map((u) => [u.id, u.name || u.email]));
  }

  async list(): Promise<EmailTemplateRow[]> {
    const since = new Date(Date.now() - 30 * DAY);
    const [rows, stats] = await Promise.all([
      this.prisma.emailTemplate.findMany(),
      this.prisma.outboundMessage.groupBy({ by: ['templateKey', 'status'], where: { channel: 'email', createdAt: { gte: since }, templateKey: { not: null } }, _count: { _all: true } }),
    ]);
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const names = await this.names(rows.map((r) => r.updatedBy));
    return EMAIL_TEMPLATE_KEYS.map((key) => {
      const d = this.templates.def(key);
      const r = byKey.get(key);
      const s = stats.filter((x) => x.templateKey === key);
      return {
        key, name: d.name, category: d.category, trigger: d.trigger, canDisable: d.canDisable,
        enabled: r ? r.enabled || !d.canDisable : true, status: r?.publishedVersion ? 'custom' : 'default', version: r?.publishedVersion ?? null, hasDraft: !!r?.draft,
        updatedAt: r?.updatedAt.toISOString() ?? null, updatedBy: r?.updatedBy ? names.get(r.updatedBy) ?? null : null,
        sent30d: s.filter((x) => x.status === 'sent' || x.status === 'simulated').reduce((n, x) => n + x._count._all, 0),
        failed30d: s.filter((x) => x.status === 'failed').reduce((n, x) => n + x._count._all, 0),
      };
    });
  }

  async detail(key: string): Promise<EmailTemplateDetail> {
    const d = this.def(key);
    const row = (await this.list()).find((r) => r.key === key)!;
    const t = await this.prisma.emailTemplate.findUnique({ where: { key }, include: { versions: { orderBy: { version: 'desc' }, take: 50 } } });
    const names = await this.names(t?.versions.map((x) => x.createdBy) ?? []);
    const pub = t?.publishedVersion ? t.versions.find((x) => x.version === t.publishedVersion) : undefined;
    const parse = (x: unknown) => { const p = EmailContent.safeParse(x); return p.success ? p.data : null; };
    return {
      ...row, vars: d.vars, defaults: d.defaults, published: pub ? parse(pub.content) : null, draft: t?.draft ? parse(t.draft) : null,
      versions: (t?.versions ?? []).map((x) => ({ version: x.version, subject: parse(x.content)?.subject ?? '', note: x.note, createdAt: x.createdAt.toISOString(), createdBy: x.createdBy ? names.get(x.createdBy) ?? null : null })),
    };
  }

  async saveDraft(a: AuthContext, key: string, content: EmailContent) {
    this.def(key);
    await this.prisma.emailTemplate.upsert({
      where: { key }, create: { key, draft: content as Prisma.InputJsonValue, updatedBy: a.userId }, update: { draft: content as Prisma.InputJsonValue, updatedBy: a.userId },
    });
    return this.detail(key);
  }

  async discardDraft(a: AuthContext, key: string) {
    this.def(key);
    await this.prisma.emailTemplate.updateMany({ where: { key }, data: { draft: Prisma.DbNull, updatedBy: a.userId } });
    return this.detail(key);
  }

  async preview(key: string, content: EmailContent, vars?: Record<string, string>, layout?: EmailLayout) {
    const d = this.def(key);
    return { ...(await renderEmail(content, { ...sampleVars(d), ...(vars ?? {}) }, layout ?? (await this.templates.layout()), compileMjml)), problems: validateEmailContent(d, content) };
  }

  /** Sends the given (unsaved) content with sample values to the admin's own address. */
  async test(a: AuthContext, key: string, content: EmailContent, vars?: Record<string, string>) {
    const d = this.def(key);
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { email: true } });
    const r = await renderEmail(content, { ...sampleVars(d), ...(vars ?? {}) }, await this.templates.layout(), compileMjml);
    const m = await this.messages.send({ workspaceId: null, channel: 'email', to: u.email, kind: 'template.test', subject: `[Test] ${r.subject}`, body: r.text, html: r.html });
    await this.record(a, 'email_template.test', key, { to: u.email, status: m.status });
    return { to: u.email, status: m.status, error: m.error };
  }

  async publish(a: AuthContext, key: string, note?: string) {
    const t = await this.prisma.emailTemplate.findUnique({ where: { key } });
    const parsed = t?.draft ? EmailContent.safeParse(t.draft) : null;
    if (!parsed?.success) throw Errors.precondition('There is no valid draft to publish. Save your changes first.');
    this.check(key, parsed.data);
    const version = await this.prisma.$transaction(async (tx) => {
      const last = await tx.emailTemplateVersion.findFirst({ where: { key }, orderBy: { version: 'desc' }, select: { version: true } });
      const v = (last?.version ?? 0) + 1;
      await tx.emailTemplateVersion.create({ data: { key, version: v, content: parsed.data as Prisma.InputJsonValue, note: note || null, createdBy: a.userId } });
      await tx.emailTemplate.update({ where: { key }, data: { publishedVersion: v, draft: Prisma.DbNull, updatedBy: a.userId } });
      return v;
    });
    this.templates.invalidate(key);
    await this.record(a, 'email_template.publish', key, { version, note: note || null });
    return this.detail(key);
  }

  async restore(a: AuthContext, key: string, version: number) {
    this.def(key);
    const v = await this.prisma.emailTemplateVersion.findUnique({ where: { key_version: { key, version } } });
    if (!v) throw Errors.notFound('Template version');
    await this.prisma.emailTemplate.update({ where: { key }, data: { publishedVersion: version, updatedBy: a.userId } });
    this.templates.invalidate(key);
    await this.record(a, 'email_template.restore', key, { version });
    return this.detail(key);
  }

  async reset(a: AuthContext, key: string) {
    this.def(key);
    await this.prisma.emailTemplate.updateMany({ where: { key }, data: { publishedVersion: null, draft: Prisma.DbNull, updatedBy: a.userId } });
    this.templates.invalidate(key);
    await this.record(a, 'email_template.reset', key);
    return this.detail(key);
  }

  async setEnabled(a: AuthContext, key: string, enabled: boolean) {
    const d = this.def(key);
    if (!d.canDisable && !enabled) throw Errors.precondition('This email cannot be switched off: people need it to sign in or act.');
    await this.prisma.emailTemplate.upsert({ where: { key }, create: { key, enabled, updatedBy: a.userId }, update: { enabled, updatedBy: a.userId } });
    this.templates.invalidate(key);
    await this.record(a, enabled ? 'email_template.enable' : 'email_template.disable', key);
    return this.detail(key);
  }

  async getLayout() { return { layout: await this.templates.layout(), defaults: DEFAULT_EMAIL_LAYOUT }; }

  async saveLayout(a: AuthContext, layout: EmailLayout) {
    await this.prisma.emailLayoutSetting.upsert({ where: { id: 'default' }, create: { id: 'default', data: layout as Prisma.InputJsonValue, updatedBy: a.userId }, update: { data: layout as Prisma.InputJsonValue, updatedBy: a.userId } });
    this.templates.invalidate();
    await this.audit.record({ workspaceId: null, actorKind: 'platform', actorId: a.userId, action: 'email_layout.update', targetType: 'email_layout', targetId: 'default', after: layout, ip: a.ip });
    return this.getLayout();
  }
}
