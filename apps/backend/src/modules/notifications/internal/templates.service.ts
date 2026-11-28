import { Injectable } from '@nestjs/common';
import {
  DEFAULT_EMAIL_LAYOUT, EmailContent, EmailLayout, emailTemplateDef, renderEmail, validateEmailContent,
  type EmailTemplateDef, type EmailVars, type RenderedEmail,
} from '@cf/shared';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { compileMjml } from './mjml';

export interface ResolvedEmail extends RenderedEmail { templateKey: string; templateVersion: number | null; enabled: boolean; secrets: string[] }

const TTL_MS = 60_000;

/**
 * Email templates (docs/25). The published DB version wins; otherwise the code default from the registry. A stored
 * template that no longer parses or validates falls back to the default, so an edit can never stop sign-in emails.
 */
@Injectable()
export class EmailTemplatesService {
  private cache = new Map<string, { at: number; content: EmailContent; version: number | null; enabled: boolean }>();
  private layoutCache?: { at: number; layout: EmailLayout };

  constructor(private readonly prisma: PrismaService) {}

  invalidate(key?: string) {
    if (key) this.cache.delete(key); else this.cache.clear();
    this.layoutCache = undefined;
  }

  def(key: string): EmailTemplateDef {
    const d = emailTemplateDef(key);
    if (!d) throw new Error(`Unknown email template "${key}"`);
    return d;
  }

  async layout(): Promise<EmailLayout> {
    if (this.layoutCache && Date.now() - this.layoutCache.at < TTL_MS) return this.layoutCache.layout;
    const row = await this.prisma.emailLayoutSetting.findUnique({ where: { id: 'default' } });
    const parsed = row ? EmailLayout.safeParse({ ...DEFAULT_EMAIL_LAYOUT, ...(row.data as object) }) : null;
    const layout = parsed?.success ? parsed.data : DEFAULT_EMAIL_LAYOUT;
    this.layoutCache = { at: Date.now(), layout };
    return layout;
  }

  private async current(def: EmailTemplateDef) {
    const hit = this.cache.get(def.key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit;
    let content = def.defaults;
    let version: number | null = null;
    let enabled = true;
    try {
      const row = await this.prisma.emailTemplate.findUnique({ where: { key: def.key } });
      if (row) {
        enabled = row.enabled || !def.canDisable;
        if (row.publishedVersion) {
          const ver = await this.prisma.emailTemplateVersion.findUnique({ where: { key_version: { key: def.key, version: row.publishedVersion } } });
          const parsed = ver ? EmailContent.safeParse(ver.content) : null;
          if (parsed?.success && !validateEmailContent(def, parsed.data).length) { content = parsed.data; version = row.publishedVersion; }
          else logger.warn({ key: def.key, version: row.publishedVersion }, 'published email template is invalid; using the default');
        }
      }
    } catch (e) {
      logger.warn({ key: def.key, err: (e as Error).message }, 'email template lookup failed; using the default');
    }
    const entry = { at: Date.now(), content, version, enabled };
    this.cache.set(def.key, entry);
    return entry;
  }

  /** Render a template with real values. Telegram uses the `text` part. */
  async render(key: string, vars: EmailVars): Promise<ResolvedEmail> {
    const def = this.def(key);
    const cur = await this.current(def);
    const layout = await this.layout();
    let out: RenderedEmail;
    try { out = await renderEmail(cur.content, vars, layout, compileMjml); }
    catch (e) {
      logger.warn({ key, err: (e as Error).message }, 'email template render failed; using the default');
      out = await renderEmail(def.defaults, vars, layout, compileMjml);
    }
    const secrets = def.vars.filter((x) => x.secret).map((x) => vars[x.name]).filter((x): x is string => typeof x === 'string' && x.length > 0);
    return { ...out, templateKey: key, templateVersion: cur.version, enabled: cur.enabled, secrets };
  }
}
