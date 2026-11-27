import { Injectable } from '@nestjs/common';
import { config, emailMode, telegramMode } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';

export interface OutgoingMessage {
  workspaceId: string | null; channel: 'email' | 'telegram'; to: string; subject: string; body: string; kind: string;
  /** Secrets in the body (sign-in links) that are delivered but never kept in the outbox. */
  redact?: string[];
}
export type SendStatus = 'sent' | 'simulated' | 'failed';

/**
 * Email (Resend HTTP API) and Telegram (Bot API) delivery. Without a key the message is recorded as "simulated" in the
 * outbox (Ops → Messages) and nothing leaves the machine; nothing ever pretends a mail was sent. Secrets come from the
 * environment and are never stored or logged.
 */
@Injectable()
export class MessagesService {
  constructor(private readonly prisma: PrismaService) {}

  modes() { return { email: emailMode, telegram: telegramMode } as const; }

  async send(m: OutgoingMessage): Promise<{ id: string; status: SendStatus; error: string | null }> {
    let status: SendStatus = 'simulated';
    let error: string | null = null;
    try {
      if (m.channel === 'email' && emailMode === 'smtp') {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST', headers: { Authorization: `Bearer ${config.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: config.EMAIL_FROM, to: [m.to], subject: m.subject, text: m.body }), signal: AbortSignal.timeout(15_000),
        });
        status = r.ok ? 'sent' : 'failed';
        if (!r.ok) error = `Email provider answered ${r.status}`;
      } else if (m.channel === 'telegram' && telegramMode === 'bot') {
        const r = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: m.to, text: `${m.subject}\n\n${m.body}`, disable_web_page_preview: true }), signal: AbortSignal.timeout(15_000),
        });
        status = r.ok ? 'sent' : 'failed';
        if (!r.ok) error = `Telegram answered ${r.status}`;
      }
    } catch (e) {
      status = 'failed';
      error = (e as Error).name === 'TimeoutError' ? 'Timed out' : 'Network error';
      logger.warn({ channel: m.channel, kind: m.kind, err: error }, 'message delivery failed');
    }
    const stored = (m.redact ?? []).reduce((b, secret) => (secret ? b.split(secret).join('[redacted]') : b), m.body);
    const row = await this.prisma.outboundMessage.create({ data: { workspaceId: m.workspaceId, channel: m.channel, to: m.to, subject: m.subject, body: stored, kind: m.kind, status, error } });
    return { id: row.id, status, error };
  }

  /** One workspace's messages; null-workspace (platform) messages are listed with workspaceId = null (platform admin only). */
  async list(workspaceId: string | null, limit = 50) {
    const rows = await this.prisma.outboundMessage.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: limit });
    return { items: rows.map((r) => ({ id: r.id, channel: r.channel as 'email' | 'telegram', to: r.to, subject: r.subject, body: r.body, status: r.status as SendStatus, error: r.error, createdAt: r.createdAt.toISOString(), kind: r.kind })) };
  }
}
