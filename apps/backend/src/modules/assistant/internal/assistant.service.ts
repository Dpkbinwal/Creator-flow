import { Injectable } from '@nestjs/common';
import {
  ASSISTANT_DAILY_LIMIT,
  type AssistantAction,
  type AssistantAskBody,
  type AssistantContext,
  type AssistantConversationView,
  type AssistantEngine,
  type AssistantMessageView,
  type AssistantReply,
  type AssistantStatus,
  type PlanId,
  type SupportTicketStatus,
  type SupportTicketView,
} from '@cf/shared';
import type { AssistantMessage, SupportTicket } from '@prisma/client';
import { config, webPublicUrl } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { EntitlementsService } from '../../billing/public/entitlements';
import { MessagesService } from '../../notifications/public';
import { askClaude, type HistoryTurn } from './claude-engine';
import { GuideEngine } from './guide';
import { AssistantTools } from './tools';

const HISTORY_TURNS = 10;
const startOfUtcDay = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; };
const FALLBACK_NOTE = '\n\n_(The AI assistant is unavailable right now, so this answer comes from the built-in troubleshooter.)_';

const messageView = (m: AssistantMessage): AssistantMessageView => ({
  id: m.id, role: m.role as 'user' | 'assistant', text: m.text, actions: (m.actions as unknown as AssistantAction[]) ?? [],
  engine: m.role === 'assistant' ? (m.engine as AssistantEngine) : null, at: m.createdAt.toISOString(),
});

@Injectable()
export class AssistantService {
  private readonly guide: GuideEngine;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tools: AssistantTools,
    private readonly entitlements: EntitlementsService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
  ) {
    this.guide = new GuideEngine(tools);
  }

  /** Which engine answers: Claude when the platform key is set, else the built-in troubleshooter. */
  get engine(): AssistantEngine { return config.ASSISTANT_ANTHROPIC_API_KEY ? 'claude' : 'guide'; }

  private async dailyLimit(workspaceId: string) {
    const plan = (await this.entitlements.limits(workspaceId)).planId as PlanId;
    return { plan, limit: ASSISTANT_DAILY_LIMIT[plan] ?? ASSISTANT_DAILY_LIMIT.free };
  }
  private usedToday(workspaceId: string) {
    return this.prisma.assistantMessage.count({ where: { workspaceId, role: 'user', createdAt: { gte: startOfUtcDay() } } });
  }

  async status(a: AuthContext): Promise<AssistantStatus> {
    const [{ limit }, used, openTickets] = await Promise.all([
      this.dailyLimit(a.workspaceId), this.usedToday(a.workspaceId),
      this.prisma.supportTicket.count({ where: { workspaceId: a.workspaceId, userId: a.userId, status: 'open' } }),
    ]);
    return { engine: this.engine, dailyLimit: limit, usedToday: used, openTickets, unreadReplies: await this.unreadFor(a) };
  }

  async ask(a: AuthContext, body: AssistantAskBody): Promise<AssistantReply> {
    const { plan, limit } = await this.dailyLimit(a.workspaceId);
    const used = await this.usedToday(a.workspaceId);
    if (used >= limit) {
      throw new AppError(429, 'RATE_LIMITED', `Your workspace has used today's ${limit} assistant questions. It resets at midnight UTC; the help articles and support are still available.`, { limit, plan, resetsAt: new Date(startOfUtcDay().getTime() + 86_400_000).toISOString() });
    }

    const ctx: AssistantContext | undefined = body.context;
    const conv = body.conversationId
      ? await this.prisma.assistantConversation.findFirst({ where: { id: body.conversationId, workspaceId: a.workspaceId, userId: a.userId } })
      : await this.prisma.assistantConversation.create({ data: { workspaceId: a.workspaceId, userId: a.userId, title: body.message.slice(0, 80), context: ctx ? (ctx as object) : undefined } });
    if (!conv) throw Errors.notFound('Conversation');
    const effectiveCtx = ctx ?? ((conv.context as AssistantContext | null) ?? undefined);

    const history: HistoryTurn[] = body.conversationId
      ? (await this.prisma.assistantMessage.findMany({ where: { conversationId: conv.id }, orderBy: { createdAt: 'desc' }, take: HISTORY_TURNS, select: { role: true, text: true } }))
          .reverse().map((m) => ({ role: m.role as 'user' | 'assistant', text: m.text }))
      : [];
    // The Messages API needs turns to alternate starting with the user; drop a leading assistant turn if the window cut one.
    while (history[0]?.role === 'assistant') history.shift();

    await this.prisma.assistantMessage.create({ data: { conversationId: conv.id, workspaceId: a.workspaceId, userId: a.userId, role: 'user', text: body.message } });

    let engine: AssistantEngine = 'guide';
    let answer: { text: string; actions: AssistantAction[]; tools: string[]; tokensIn?: number; tokensOut?: number; costUsd?: number };
    const key = config.ASSISTANT_ANTHROPIC_API_KEY;
    if (key) {
      try {
        answer = await askClaude(this.tools, a, body.message, effectiveCtx, history, key);
        engine = 'claude';
      } catch (e) {
        logger.warn({ err: (e as Error).message, workspaceId: a.workspaceId }, 'assistant: Claude unavailable, using the built-in troubleshooter');
        const g = await this.guide.answer(a, body.message, effectiveCtx);
        answer = { ...g, text: g.text + FALLBACK_NOTE };
      }
    } else {
      answer = await this.guide.answer(a, body.message, effectiveCtx);
    }

    const saved = await this.prisma.assistantMessage.create({
      data: {
        conversationId: conv.id, workspaceId: a.workspaceId, userId: a.userId, role: 'assistant', text: answer.text,
        actions: answer.actions as unknown as object, tools: answer.tools, engine,
        tokensIn: answer.tokensIn ?? 0, tokensOut: answer.tokensOut ?? 0, costUsd: answer.costUsd ?? 0,
      },
    });
    await this.prisma.assistantConversation.update({ where: { id: conv.id }, data: { updatedAt: new Date() } });
    return { conversationId: conv.id, message: messageView(saved), remainingToday: Math.max(0, limit - used - 1) };
  }

  async conversations(a: AuthContext) {
    const rows = await this.prisma.assistantConversation.findMany({ where: { workspaceId: a.workspaceId, userId: a.userId }, orderBy: { updatedAt: 'desc' }, take: 20, select: { id: true, title: true, updatedAt: true } });
    return rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updatedAt.toISOString() }));
  }

  async conversation(a: AuthContext, id: string): Promise<AssistantConversationView> {
    const c = await this.prisma.assistantConversation.findFirst({ where: { id, workspaceId: a.workspaceId, userId: a.userId }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!c) throw Errors.notFound('Conversation');
    return { id: c.id, title: c.title, context: (c.context as AssistantContext | null) ?? null, updatedAt: c.updatedAt.toISOString(), messages: c.messages.map(messageView) };
  }

  // ───────────────────────── support tickets ─────────────────────────

  async createTicket(a: AuthContext, body: { conversationId: string; subject: string; note?: string }): Promise<SupportTicketView> {
    const conv = await this.prisma.assistantConversation.findFirst({ where: { id: body.conversationId, workspaceId: a.workspaceId, userId: a.userId }, include: { messages: { orderBy: { createdAt: 'asc' }, take: 40 } } });
    if (!conv) throw Errors.notFound('Conversation');
    const open = await this.prisma.supportTicket.findFirst({ where: { conversationId: conv.id, status: 'open' } });
    if (open) return this.ticketView(open);
    const ctx = conv.context as AssistantContext | null;
    const lastQuestion = [...conv.messages].reverse().find((m) => m.role === 'user')?.text ?? conv.title;
    const summary = [
      body.note ? `In the user's words: ${body.note}` : null,
      `Last question: ${lastQuestion}`,
      ctx && ctx.kind !== 'general' ? `Opened from: ${ctx.kind}${ctx.id ? ` ${ctx.id}` : ''}${ctx.page ? ` on ${ctx.page}` : ''}` : null,
      `Role: ${a.role}. ${conv.messages.length} message(s) in the conversation.`,
    ].filter(Boolean).join('\n');
    const t = await this.prisma.supportTicket.create({ data: { workspaceId: a.workspaceId, userId: a.userId, conversationId: conv.id, subject: body.subject, summary } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'support.ticket_created', targetType: 'support_ticket', targetId: t.id, after: { number: t.number, subject: t.subject } });
    return this.ticketView(t);
  }

  async myTickets(a: AuthContext): Promise<SupportTicketView[]> {
    const rows = await this.prisma.supportTicket.findMany({
      where: { workspaceId: a.workspaceId, userId: a.userId }, orderBy: { updatedAt: 'desc' }, take: 20,
      include: { messages: { select: { authorKind: true, createdAt: true }, orderBy: { createdAt: 'asc' } } },
    });
    return rows.map((t) => ({
      ...this.ticketView(t),
      replies: t.messages.length,
      unread: t.messages.filter((m) => m.authorKind === 'staff' && (!t.userSeenAt || m.createdAt > t.userSeenAt)).length,
      lastReplyAt: t.messages.at(-1)?.createdAt.toISOString() ?? null,
    }));
  }

  // ── docs/35 G32: two-way threads ──

  private async unreadFor(a: AuthContext): Promise<number> {
    const r = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM support_ticket_messages m JOIN support_tickets t ON t.id = m.ticket_id
      WHERE t.workspace_id = ${a.workspaceId}::uuid AND t.user_id = ${a.userId}::uuid AND m.author_kind = 'staff'
        AND (t.user_seen_at IS NULL OR m.created_at > t.user_seen_at)`;
    return r[0]?.n ?? 0;
  }

  private async thread(ticketId: string) {
    const rows = await this.prisma.supportTicketMessage.findMany({ where: { ticketId }, orderBy: { createdAt: 'asc' }, take: 200 });
    const users = await this.users(rows.map((r) => r.authorId).filter((x): x is string => !!x));
    return rows.map((m) => ({
      id: m.id, author: m.authorKind as 'user' | 'staff', body: m.body, at: m.createdAt.toISOString(),
      // Staff show as the team, not by personal name; the user's own messages carry their name.
      authorName: m.authorKind === 'staff' ? 'CreatorFlow team' : users.get(m.authorId ?? '')?.name ?? null,
    }));
  }

  async myTicket(a: AuthContext, id: string): Promise<SupportTicketView> {
    const t = await this.prisma.supportTicket.findFirst({ where: { id, workspaceId: a.workspaceId, userId: a.userId } });
    if (!t) throw Errors.notFound('Request');
    if (!a.impersonatorUserId) await this.prisma.supportTicket.update({ where: { id }, data: { userSeenAt: new Date() } });
    return { ...this.ticketView(t), thread: await this.thread(id), unread: 0 };
  }

  /** The user answers; a resolved request opens again so support sees it. */
  async userReply(a: AuthContext, id: string, body: string): Promise<SupportTicketView> {
    const t = await this.prisma.supportTicket.findFirst({ where: { id, workspaceId: a.workspaceId, userId: a.userId } });
    if (!t) throw Errors.notFound('Request');
    await this.prisma.$transaction([
      this.prisma.supportTicketMessage.create({ data: { ticketId: id, authorKind: 'user', authorId: a.userId, body } }),
      this.prisma.supportTicket.update({ where: { id }, data: { status: 'open', resolvedAt: null, resolvedBy: null, userSeenAt: new Date() } }),
    ]);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'support.ticket_reply', targetType: 'support_ticket', targetId: id, after: { reopened: t.status === 'resolved' } });
    return this.myTicket(a, id);
  }

  async staffReply(admin: AuthContext, id: string, body: string, resolve: boolean): Promise<SupportTicketView> {
    const t = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!t) throw Errors.notFound('Ticket');
    await this.prisma.$transaction([
      this.prisma.supportTicketMessage.create({ data: { ticketId: id, authorKind: 'staff', authorId: admin.userId, body } }),
      this.prisma.supportTicket.update({ where: { id }, data: resolve ? { status: 'resolved', resolvedAt: t.resolvedAt ?? new Date(), resolvedBy: admin.userId } : { updatedAt: new Date() } }),
    ]);
    const u = await this.prisma.user.findUnique({ where: { id: t.userId }, select: { email: true, name: true } });
    if (u) {
      await this.messages.send({
        workspaceId: t.workspaceId, channel: 'email', to: u.email, kind: 'support.reply', template: 'support.reply',
        vars: { firstName: (u.name ?? '').split(' ')[0] || 'there', ticket: `#${t.number} ${t.subject}`, reply: body.length > 600 ? `${body.slice(0, 597)}…` : body, appUrl: webPublicUrl },
      }).catch((e: Error) => logger.warn({ err: e.message, ticket: t.id }, 'support reply email failed'));
    }
    await this.audit.record({ workspaceId: t.workspaceId, actorKind: 'platform', actorId: admin.userId, action: 'support.ticket_reply', targetType: 'support_ticket', targetId: id, after: { resolved: resolve } });
    return this.getTicket(id);
  }

  // Admin Panel (platform support + superadmin)

  async listTickets(status?: SupportTicketStatus): Promise<SupportTicketView[]> {
    const rows = await this.prisma.supportTicket.findMany({ where: status ? { status } : {}, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 200, include: { workspace: { select: { id: true, name: true } } } });
    const users = await this.users(rows.map((r) => r.userId));
    return rows.map((t) => ({ ...this.ticketView(t), workspace: t.workspace, user: users.get(t.userId) }));
  }

  async getTicket(id: string): Promise<SupportTicketView> {
    const t = await this.prisma.supportTicket.findUnique({ where: { id }, include: { workspace: { select: { id: true, name: true } } } });
    if (!t) throw Errors.notFound('Ticket');
    const msgs = t.conversationId ? await this.prisma.assistantMessage.findMany({ where: { conversationId: t.conversationId }, orderBy: { createdAt: 'asc' }, take: 100, select: { role: true, text: true, createdAt: true } }) : [];
    const users = await this.users([t.userId]);
    return { ...this.ticketView(t), workspace: t.workspace, user: users.get(t.userId), transcript: msgs.map((m) => ({ role: m.role as 'user' | 'assistant', text: m.text, at: m.createdAt.toISOString() })), thread: await this.thread(t.id) };
  }

  async updateTicket(admin: AuthContext, id: string, patch: { status: SupportTicketStatus; adminNote?: string }): Promise<SupportTicketView> {
    const before = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('Ticket');
    const resolved = patch.status === 'resolved';
    const t = await this.prisma.supportTicket.update({
      where: { id },
      data: { status: patch.status, ...(patch.adminNote !== undefined ? { adminNote: patch.adminNote || null } : {}), resolvedAt: resolved ? before.resolvedAt ?? new Date() : null, resolvedBy: resolved ? admin.userId : null },
    });
    await this.audit.record({ workspaceId: t.workspaceId, actorKind: 'platform', actorId: admin.userId, action: 'support.ticket_updated', targetType: 'support_ticket', targetId: t.id, before: { status: before.status }, after: { status: t.status, note: patch.adminNote !== undefined } });
    return this.getTicket(id);
  }

  private ticketView(t: SupportTicket): SupportTicketView {
    return { id: t.id, number: t.number, subject: t.subject, summary: t.summary, status: t.status as SupportTicketStatus, adminNote: t.adminNote, createdAt: t.createdAt.toISOString(), resolvedAt: t.resolvedAt?.toISOString() ?? null };
  }

  private async users(ids: string[]) {
    const rows = await this.prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, email: true, name: true } });
    return new Map(rows.map((u) => [u.id, u]));
  }
}
