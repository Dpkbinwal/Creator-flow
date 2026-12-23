// In-app AI assistant "Ask CreatorFlow" (Phase F5, FR-AST-*): contracts shared by backend and web.
import { z } from 'zod';
import type { PlanId } from './billing';

/** Where the panel was opened from. An "Ask why" link passes the problem it sits next to. */
export const ASSISTANT_CONTEXT_KINDS = ['general', 'run', 'billing', 'limit', 'post', 'account'] as const;
export type AssistantContextKind = (typeof ASSISTANT_CONTEXT_KINDS)[number];
export const AssistantContext = z
  .object({
    kind: z.enum(ASSISTANT_CONTEXT_KINDS).default('general'),
    /** The run, post or social account the question is about (must belong to the workspace). */
    id: z.string().uuid().optional(),
    /** Extra detail from the screen, e.g. the plan-limit resource ("video"). */
    detail: z.string().max(80).optional(),
    /** The app path the user was on, e.g. /runs/…; used only as a hint. */
    page: z.string().max(200).regex(/^\/[^/]/).or(z.literal('/')).optional(),
  })
  .strict();
export type AssistantContext = z.infer<typeof AssistantContext>;

export const AssistantAskBody = z
  .object({
    conversationId: z.string().uuid().optional(),
    message: z.string().trim().min(1).max(2000),
    context: AssistantContext.optional(),
  })
  .strict();
export type AssistantAskBody = z.infer<typeof AssistantAskBody>;

/**
 * Something the assistant suggests doing. Nothing runs until the user presses the button; the browser then calls the
 * normal API (same permission checks as the regular buttons). `open` only navigates inside the app.
 */
export type AssistantAction =
  | { kind: 'retry_step'; label: string; runId: string; node: string; sceneNo?: number; minRole: 'editor' }
  | { kind: 'resume_run'; label: string; runId: string; minRole: 'editor' }
  | { kind: 'pay_invoice'; label: string; minRole: 'admin' }
  | { kind: 'open'; label: string; href: string; minRole: 'editor' | 'admin' }
  | { kind: 'support_ticket'; label: string; subject: string; minRole: 'editor' };

export const ASSISTANT_ENGINES = ['guide', 'claude'] as const;
/** guide = the built-in troubleshooter (rules over the same tools, no AI cost); claude = Claude Haiku 5.5 with tools. */
export type AssistantEngine = (typeof ASSISTANT_ENGINES)[number];

export interface AssistantMessageView {
  id: string;
  role: 'user' | 'assistant';
  /** Plain text with light markdown: paragraphs, "- " bullets, **bold** and [label](/in-app/path) links. */
  text: string;
  actions: AssistantAction[];
  engine: AssistantEngine | null;
  at: string;
}
export interface AssistantConversationView {
  id: string;
  title: string;
  context: AssistantContext | null;
  updatedAt: string;
  messages: AssistantMessageView[];
}
export interface AssistantReply {
  conversationId: string;
  message: AssistantMessageView;
  /** Questions left today for this workspace (the daily cap below). */
  remainingToday: number;
}
export interface AssistantStatus {
  engine: AssistantEngine;
  dailyLimit: number;
  usedToday: number;
  openTickets: number;
  /** docs/35 G32: staff replies the user has not opened yet. */
  unreadReplies?: number;
}

/** Questions per workspace per UTC day. The platform pays for the AI, so the cap keeps the cost bounded. */
export const ASSISTANT_DAILY_LIMIT: Record<PlanId, number> = { free: 10, starter: 50, creator: 100, agency: 200, enterprise: 500 };

/** Starter questions shown in an empty panel. */
export const ASSISTANT_SUGGESTIONS = [
  'Why did my last run fail?',
  'Is anything wrong in my workspace?',
  'How do I connect a YouTube channel?',
  'How much of my plan have I used?',
] as const;

// ───────────── support tickets (hand-off to the CreatorFlow team) ─────────────

export const SUPPORT_TICKET_STATUSES = ['open', 'resolved'] as const;
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];

export const SupportTicketBody = z
  .object({
    conversationId: z.string().uuid(),
    subject: z.string().trim().min(3).max(140),
    /** What the user adds in their own words (optional). */
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
export const SupportTicketPatch = z
  .object({ status: z.enum(SUPPORT_TICKET_STATUSES), adminNote: z.string().trim().max(2000).optional() })
  .strict();

export interface SupportTicketView {
  id: string;
  number: number;
  subject: string;
  summary: string;
  status: SupportTicketStatus;
  adminNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
  workspace?: { id: string; name: string };
  user?: { id: string; email: string; name: string | null };
  /** Admin Panel only: the conversation that led to the ticket. */
  transcript?: { role: 'user' | 'assistant'; text: string; at: string }[];
  /** docs/35 G32: the thread (oldest first); in lists only the count and unread staff replies. */
  thread?: SupportTicketMessageView[];
  replies?: number;
  unread?: number;
  lastReplyAt?: string | null;
}
export interface SupportTicketMessageView { id: string; author: 'user' | 'staff'; authorName: string | null; body: string; at: string }
/** POST /assistant/tickets/:id/replies and /platform/support-tickets/:id/replies (docs/35 G32). */
export const TicketReplyBody = z.object({ body: z.string().trim().min(1).max(4000), resolve: z.boolean().optional() }).strict();
