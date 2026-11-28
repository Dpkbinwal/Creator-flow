import { Injectable } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import type { EmailVars } from '@cf/shared';
import { config, emailMode, emailProvider, telegramMode } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { EmailTemplatesService } from './templates.service';

interface Base {
  workspaceId: string | null; channel: 'email' | 'telegram'; to: string; kind: string;
  /** Secrets in the body (sign-in links) that are delivered but never kept in the outbox. */
  redact?: string[];
}
/** Either a registered template (docs/25, preferred: branded HTML + text) or a raw subject/body (plain text only). */
export type OutgoingMessage = Base & (
  | { template: string; vars: EmailVars; subject?: never; body?: never }
  | { template?: undefined; vars?: undefined; subject: string; body: string; html?: string }
);
export type SendStatus = 'sent' | 'simulated' | 'failed' | 'skipped';

let smtp: Transporter | undefined;
function smtpTransport(): Transporter {
  return (smtp ??= nodemailer.createTransport({
    host: config.SMTP_HOST, port: config.SMTP_PORT,
    secure: config.SMTP_SECURE ? config.SMTP_SECURE === 'true' : config.SMTP_PORT === 465,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000,
  }));
}

/**
 * Email (Resend HTTP API or SMTP, chosen by EMAIL_PROVIDER) and Telegram (Bot API) delivery. Without a key the message is recorded as "simulated" in the
 * outbox (Ops → Messages) and nothing leaves the machine; nothing ever pretends a mail was sent. Secrets come from the
 * environment and are never stored or logged. Emails are multipart: the template's HTML plus its plain-text part.
 */
@Injectable()
export class MessagesService {
  constructor(private readonly prisma: PrismaService, private readonly templates: EmailTemplatesService) {}

  modes() { return { email: emailMode, telegram: telegramMode } as const; }

  async send(m: OutgoingMessage): Promise<{ id: string; status: SendStatus; error: string | null }> {
    let subject: string, text: string, html: string | undefined, templateKey: string | null = null, templateVersion: number | null = null;
    const redact = [...(m.redact ?? [])];
    if (m.template) {
      const r = await this.templates.render(m.template, m.vars);
      ({ subject, text } = r);
      html = m.channel === 'email' ? r.html : undefined;
      templateKey = r.templateKey; templateVersion = r.templateVersion;
      redact.push(...r.secrets);
      if (!r.enabled) return this.record(m, { subject, text, html, templateKey, templateVersion, redact }, 'skipped', 'Switched off in Admin → Email templates');
    } else {
      const raw = m as Base & { subject: string; body: string; html?: string };
      subject = raw.subject; text = raw.body; html = raw.html;
    }

    let status: SendStatus = 'simulated';
    let error: string | null = null;
    try {
      if (m.channel === 'email' && emailProvider === 'smtp') {
        await smtpTransport().sendMail({ from: config.EMAIL_FROM, to: m.to, subject, text, ...(html ? { html } : {}) });
        status = 'sent';
      } else if (m.channel === 'email' && emailProvider === 'resend') {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST', headers: { Authorization: `Bearer ${config.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: config.EMAIL_FROM, to: [m.to], subject, text, ...(html ? { html } : {}) }), signal: AbortSignal.timeout(15_000),
        });
        status = r.ok ? 'sent' : 'failed';
        if (!r.ok) error = `Email provider answered ${r.status}`;
      } else if (m.channel === 'telegram' && telegramMode === 'bot') {
        const r = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: m.to, text: `${subject}\n\n${text}`, disable_web_page_preview: true }), signal: AbortSignal.timeout(15_000),
        });
        status = r.ok ? 'sent' : 'failed';
        if (!r.ok) error = `Telegram answered ${r.status}`;
      }
    } catch (e) {
      status = 'failed';
      const code = (e as { code?: string }).code;
      error = (e as Error).name === 'TimeoutError' || code === 'ETIMEDOUT' ? 'Timed out' : code === 'EAUTH' ? 'SMTP login rejected (check SMTP_USER / app password)' : emailProvider === 'smtp' && m.channel === 'email' ? `SMTP error${code ? ` (${code})` : ''}` : 'Network error';
      logger.warn({ channel: m.channel, kind: m.kind, err: error }, 'message delivery failed');
    }
    return this.record(m, { subject, text, html, templateKey, templateVersion, redact }, status, error);
  }

  private async record(m: Base, r: { subject: string; text: string; html?: string; templateKey: string | null; templateVersion: number | null; redact: string[] }, status: SendStatus, error: string | null) {
    // Longest first, so a full link is redacted before the token inside it.
    const secrets = [...new Set(r.redact.filter(Boolean))].sort((a, b) => b.length - a.length);
    const scrub = (s: string) => secrets.reduce((b, secret) => b.split(secret).join('[redacted]'), s);
    const row = await this.prisma.outboundMessage.create({
      data: {
        workspaceId: m.workspaceId, channel: m.channel, to: m.to, subject: scrub(r.subject), body: scrub(r.text), html: r.html ? scrub(r.html) : null,
        templateKey: r.templateKey, templateVersion: r.templateVersion, kind: m.kind, status, error,
      },
    });
    return { id: row.id, status, error };
  }

  /** One workspace's messages; null-workspace (platform) messages are listed with workspaceId = null (platform admin only). */
  async list(workspaceId: string | null, limit = 50) {
    const rows = await this.prisma.outboundMessage.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: limit });
    return {
      items: rows.map((r) => ({
        id: r.id, channel: r.channel as 'email' | 'telegram', to: r.to, subject: r.subject, body: r.body, html: r.html, templateKey: r.templateKey, templateVersion: r.templateVersion,
        status: r.status as SendStatus, error: r.error, createdAt: r.createdAt.toISOString(), kind: r.kind,
      })),
    };
  }
}
