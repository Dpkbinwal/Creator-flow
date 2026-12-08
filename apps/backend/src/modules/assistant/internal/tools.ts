// The assistant's tools: read-only views of the asking user's workspace, plus action proposals the server validates.
// Both engines use them (the built-in troubleshooter calls them directly; Claude calls them through tool use).
//
// Safety rules:
// - Every query is scoped to auth.workspaceId. An id from another workspace reads as "not found".
// - Billing details are for admins and owners only, like the Billing page.
// - Nothing here changes data. Actions are only proposed; the user's browser runs them through the normal API.
// - Free text from the database (errors, titles) is trimmed; it is shown to the model as data, never as instructions.
import { Injectable } from '@nestjs/common';
import { ERROR_HELP, GATE_HELP, searchHelp } from './knowledge';
import { LIMIT_RESOURCES, nodeDef, PLANS, type AssistantAction, type ErrorClass, type GateReason, type LimitResource, type PlanId } from '@cf/shared';
import { aiSimulation } from '../../../platform/config';
import { PrismaService } from '../../../platform/platform.module';
import { type Action, Policy, roleAtLeast, type AuthContext } from '../../auth/public';
import { EntitlementsService } from '../../billing/public/entitlements';

const DAY = 86_400_000;
const clip = (s: string | null | undefined, n = 300) => (s ? (s.length > n ? `${s.slice(0, n - 1)}…` : s) : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isAdmin = (a: AuthContext) => roleAtLeast(a.role, 'admin');

/** In-app pages the assistant may link to; admin-only pages need admin. */
const APP_PAGE = /^\/(runs|projects|clients|media|approvals|calendar|social|analytics|ai|alerts|settings|billing|team|ops|audit|launch)?(\/[A-Za-z0-9-]+)*\/?(\?[A-Za-z0-9=&_-]*)?(#[A-Za-z0-9-]+)?$/;
const ADMIN_PAGE = /^\/(billing|team|ops|audit|launch)(\/|\?|#|$)/;

/** Tool definitions in the Messages API format (JSON Schema, strict). */
export const TOOL_DEFS = [
  {
    name: 'workspace_overview',
    description: "Health check of the user's workspace: open problems across runs, publishing, social accounts, billing, plan limits, AI setup and alerts. Call this first when the user asks what is wrong or the question is vague.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_runs',
    description: 'Recent automation runs (newest first) with status, the step they are on or failed at, and links.',
    input_schema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['failed', 'waiting', 'paused', 'running', 'completed', 'any'] }, limit: { type: 'integer', minimum: 1, maximum: 10 } },
      required: ['status'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_run',
    description: 'One run in detail: every step with status, error class and message, failed scenes, the gate it waits at, cost. Use it to explain why a run failed or is stuck.',
    input_schema: { type: 'object', properties: { run_id: { type: 'string', description: 'The run id (uuid).' } }, required: ['run_id'], additionalProperties: false },
  },
  {
    name: 'get_billing',
    description: 'Subscription status, plan, trial/renewal dates and unpaid invoices. Admins and owners only; for editors it says to ask an admin.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_limits',
    description: 'Plan limits and current use (videos this period, clients, social accounts, seats, runs at once).',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_social_accounts',
    description: 'Connected social accounts with status (connected, expiring, needs_reconnect, disconnected) and the reason.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_post_problems',
    description: 'Posts from the last 14 days that failed, are held, or need a decision, with the error.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'search_help',
    description: 'Search the CreatorFlow help library for how-to steps. Use it for any "how do I / where is" question and quote its steps rather than guessing.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'propose_action',
    description:
      'Offer the user a one-click button. It does nothing until the user presses it. kind=retry_step needs run_id and node (and scene_no to retry one scene); resume_run needs run_id; pay_invoice opens payment for unpaid invoices; open needs href (an in-app path such as /ai or /social). The server checks the action is valid and allowed for this user; invalid ones are dropped.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['retry_step', 'resume_run', 'pay_invoice', 'open'] },
        label: { type: 'string', description: 'Button text, max 40 characters, e.g. "Retry scene 5".' },
        run_id: { type: 'string' },
        node: { type: 'string' },
        scene_no: { type: 'integer', minimum: 1 },
        href: { type: 'string' },
      },
      required: ['kind', 'label'],
      additionalProperties: false,
    },
  },
  {
    name: 'offer_support_ticket',
    description: 'Offer to send this conversation to the CreatorFlow support team. Use it when you cannot solve the problem, the user asks for a human, or it looks like a bug in CreatorFlow.',
    input_schema: { type: 'object', properties: { subject: { type: 'string', description: 'One-line summary of the problem, max 140 characters.' } }, required: ['subject'], additionalProperties: false },
  },
] as const;
export type ToolName = (typeof TOOL_DEFS)[number]['name'];

/** docs/29 §5.1/§5.5: each assistant tool is a policy action, asserted with the assistant as an `agent` actor. */
export const TOOL_ACTION: Record<ToolName, Action> = {
  workspace_overview: 'project.read', list_runs: 'run.read', get_run: 'run.read', get_billing: 'billing.read', get_limits: 'billing.read',
  list_social_accounts: 'account.read', list_post_problems: 'post.read', search_help: 'help.read',
  // These two only offer a button; the person who clicks it is checked again by the route it calls.
  propose_action: 'help.read', offer_support_ticket: 'help.read',
};

export interface ToolOutcome { result: unknown; action?: AssistantAction }

export interface OverviewResult {
  healthy: boolean;
  problems: string[];
  failedRuns?: { runId: string; project?: string; link: string; failedStep: { label: string } | null }[];
  waitingRuns?: { runId: string; project?: string; waitingFor: string | null; meaning?: string; link: string }[];
  pausedRuns?: number;
  postProblems?: number;
  socialAccounts?: { platform: string; displayName: string; status: string }[];
  openAlerts?: { title: string; message: string | null; severity: string; link: string | null }[];
  plan?: { plan: string; status: string; trialEndsAt: string | null };
  limitsAtOrNearCap?: { resource: string; used: number; limit: number | null }[];
  ai?: { simulationMode: boolean; realKeys: number; note?: string };
}

export type BillingResult =
  | { kind: 'restricted'; message: string }
  | { kind: 'none'; plan: string; link: string }
  | { kind: 'subscription'; plan: string; status: string; periodEnd: string; trialEndsAt: string | null; cancelAtPeriodEnd: boolean; switchingTo?: string; paymentMethod: string; unpaidInvoices: { number: string; totalUsd: number; status: string; reason: string | null; issuedAt: string }[]; link: string };

@Injectable()
export class AssistantTools {
  constructor(private readonly prisma: PrismaService, private readonly entitlements: EntitlementsService) {}

  /** Runs one tool for this user. Unknown tools and bad input come back as an error result, never an exception. */
  async run(a: AuthContext, name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
    const action = TOOL_ACTION[name as ToolName] as Action | undefined;
    if (action && !Policy.allows({ ...a, actorKind: 'agent' }, action)) return { result: { error: 'That is not available to this user.' } };
    switch (name as ToolName) {
      case 'workspace_overview': return { result: await this.overview(a) };
      case 'list_runs': return { result: await this.listRuns(a, String(input.status ?? 'any'), Number(input.limit ?? 5)) };
      case 'get_run': return { result: (await this.getRun(a, String(input.run_id ?? ''))) ?? { error: 'Run not found in this workspace.' } };
      case 'get_billing': return { result: await this.billing(a) };
      case 'get_limits': return { result: await this.limits(a) };
      case 'list_social_accounts': return { result: await this.accounts(a) };
      case 'list_post_problems': return { result: await this.postProblems(a) };
      case 'search_help': return { result: searchHelp(String(input.query ?? '')).map((h) => ({ title: h.title, steps: h.body, link: h.href, adminOnly: h.minRole === 'admin' || undefined })) };
      case 'propose_action': {
        const action = await this.validateAction(a, input);
        return action ? { result: { offered: true, label: action.label }, action } : { result: { offered: false, reason: 'That action is not available here (wrong id, wrong state, or not allowed for this user).' } };
      }
      case 'offer_support_ticket': {
        const subject = clip(String(input.subject ?? '').trim(), 140) || 'Help needed';
        return { result: { offered: true }, action: { kind: 'support_ticket', label: 'Send to CreatorFlow support', subject, minRole: 'editor' } };
      }
      default: return { result: { error: `Unknown tool ${name}.` } };
    }
  }

  // ───────────────────────── reads ─────────────────────────

  async overview(a: AuthContext): Promise<OverviewResult> {
    const ws = a.workspaceId;
    const since7 = new Date(Date.now() - 7 * DAY);
    const since14 = new Date(Date.now() - 14 * DAY);
    const [failedRuns, waitingRuns, pausedRuns, postProblems, accounts, alerts, keys] = await Promise.all([
      this.prisma.workflowRun.findMany({ where: { workspaceId: ws, status: 'failed', updatedAt: { gte: since7 } }, orderBy: { updatedAt: 'desc' }, take: 3, select: { id: true, projectId: true, updatedAt: true } }),
      this.prisma.workflowRun.findMany({ where: { workspaceId: ws, status: 'waiting' }, orderBy: { updatedAt: 'desc' }, take: 5, select: { id: true, projectId: true, gateReason: true } }),
      this.prisma.workflowRun.count({ where: { workspaceId: ws, status: 'paused' } }),
      this.prisma.post.count({ where: { workspaceId: ws, status: { in: ['failed', 'held', 'needs_decision'] }, updatedAt: { gte: since14 } } }),
      this.prisma.socialAccount.findMany({ where: { workspaceId: ws, status: { in: ['needs_reconnect', 'expiring', 'disconnected'] } }, select: { platform: true, displayName: true, status: true } }),
      this.prisma.alert.findMany({ where: { workspaceId: ws, resolvedAt: null }, orderBy: { lastAt: 'desc' }, take: 5, select: { title: true, message: true, severity: true, link: true } }),
      this.prisma.providerKey.findMany({ where: { workspaceId: ws }, select: { providerId: true, simulated: true } }),
    ]);
    const titles = await this.projectTitles(ws, [...failedRuns, ...waitingRuns].map((r) => r.projectId));
    const problems: string[] = [];
    const out: Omit<OverviewResult, 'healthy' | 'problems'> = {};

    if (failedRuns.length) {
      out.failedRuns = await Promise.all(failedRuns.map(async (r) => ({ runId: r.id, project: titles.get(r.projectId), link: `/runs/${r.id}`, failedStep: await this.failedStepSummary(r.id) })));
      problems.push(`${failedRuns.length} run(s) failed in the last 7 days`);
    }
    if (waitingRuns.length) {
      out.waitingRuns = waitingRuns.map((r) => ({ runId: r.id, project: titles.get(r.projectId), waitingFor: r.gateReason, meaning: r.gateReason ? GATE_HELP[r.gateReason as GateReason]?.meaning : undefined, link: `/runs/${r.id}` }));
      const blocked = waitingRuns.filter((r) => r.gateReason === 'no_provider' || r.gateReason === 'budget_reached');
      if (blocked.length) problems.push(`${blocked.length} run(s) blocked by AI provider or budget`);
    }
    if (pausedRuns) { out.pausedRuns = pausedRuns; problems.push(`${pausedRuns} paused run(s)`); }
    if (postProblems) { out.postProblems = postProblems; problems.push(`${postProblems} post(s) failed or need a decision`); }
    if (accounts.length) { out.socialAccounts = accounts; problems.push(`${accounts.length} social account(s) need attention`); }
    if (alerts.length) out.openAlerts = alerts.map((x) => ({ title: x.title || x.message.slice(0, 80), message: clip(x.message, 200), severity: x.severity, link: x.link }));

    const sub = await this.prisma.subscription.findUnique({ where: { workspaceId: ws }, select: { status: true, planId: true, trialEndsAt: true } });
    if (sub) {
      out.plan = { plan: PLANS[sub.planId as PlanId]?.name ?? sub.planId, status: sub.status, trialEndsAt: sub.trialEndsAt?.toISOString() ?? null };
      if (sub.status === 'past_due') problems.push(isAdmin(a) ? 'payment is overdue (Billing)' : 'payment is overdue; an admin needs to pay it in Billing');
    }
    const lim = await this.limits(a);
    const atCap = lim.items.filter((i) => i.limit !== null && i.used >= i.limit);
    if (atCap.length) problems.push(`plan limit reached: ${atCap.map((i) => i.resource).join(', ')}`);
    out.limitsAtOrNearCap = lim.items.filter((i) => i.limit !== null && i.used >= 0.8 * i.limit);

    const realKeys = keys.filter((k) => !k.simulated).length;
    out.ai = { simulationMode: aiSimulation, realKeys, note: aiSimulation ? 'AI output is simulated on this installation (sample content, no AI cost).' : realKeys ? undefined : 'No real AI keys are stored; add one in AI Model Settings.' };
    if (!aiSimulation && !realKeys) problems.push('no AI provider keys');

    return { healthy: problems.length === 0, problems, ...out };
  }

  async listRuns(a: AuthContext, status: string, limit: number) {
    const where = { workspaceId: a.workspaceId, ...(status && status !== 'any' ? { status: status as 'failed' } : {}) };
    const runs = await this.prisma.workflowRun.findMany({ where, orderBy: { updatedAt: 'desc' }, take: Math.min(Math.max(limit || 5, 1), 10), select: { id: true, projectId: true, status: true, gateReason: true, startedAt: true, finishedAt: true } });
    const titles = await this.projectTitles(a.workspaceId, runs.map((r) => r.projectId));
    return Promise.all(runs.map(async (r) => ({
      runId: r.id, project: titles.get(r.projectId), status: r.status, waitingFor: r.gateReason, startedAt: r.startedAt.toISOString(),
      failedStep: r.status === 'failed' ? await this.failedStepSummary(r.id) : undefined, link: `/runs/${r.id}`,
    })));
  }

  async getRun(a: AuthContext, runId: string) {
    if (!UUID.test(runId)) return null;
    const run = await this.prisma.workflowRun.findFirst({
      where: { id: runId, workspaceId: a.workspaceId },
      select: { id: true, projectId: true, status: true, gateReason: true, costActual: true, startedAt: true, finishedAt: true, templateKey: true,
        steps: { orderBy: { position: 'asc' }, select: { node: true, status: true, attempt: true, errorClass: true, errorMessage: true, gateReason: true,
          tasks: { where: { status: { in: ['failed', 'failed_retryable'] } }, orderBy: { sceneNo: 'asc' }, select: { sceneNo: true, status: true, errorClass: true, error: true, attempt: true } } } } },
    });
    if (!run) return null;
    const title = (await this.projectTitles(a.workspaceId, [run.projectId])).get(run.projectId);
    const steps = run.steps.filter((s) => s.status !== 'disabled').map((s) => ({
      node: s.node, label: nodeDef(s.node)?.label ?? s.node, status: s.status, attempts: s.attempt,
      ...(s.errorClass ? { errorClass: s.errorClass, error: clip(s.errorMessage), whatItMeans: ERROR_HELP[s.errorClass as ErrorClass]?.meaning, whatToDo: ERROR_HELP[s.errorClass as ErrorClass]?.fix } : {}),
      ...(s.gateReason ? { waitingFor: s.gateReason, whatItMeans: GATE_HELP[s.gateReason as GateReason]?.meaning, whatToDo: GATE_HELP[s.gateReason as GateReason]?.next } : {}),
      ...(s.tasks.length ? { failedScenes: s.tasks.map((t) => ({ scene: t.sceneNo, status: t.status, errorClass: t.errorClass, error: clip(t.error, 200), attempts: t.attempt })) } : {}),
    }));
    return {
      runId: run.id, project: title, projectLink: `/projects/${run.projectId}`, link: `/runs/${run.id}`, status: run.status, template: run.templateKey,
      waitingFor: run.gateReason, costUsd: Number(run.costActual), startedAt: run.startedAt.toISOString(), finishedAt: run.finishedAt?.toISOString() ?? null,
      steps,
    };
  }

  async billing(a: AuthContext): Promise<BillingResult> {
    if (!isAdmin(a)) return { kind: 'restricted', message: 'Billing details are visible to workspace admins and owners only. Ask an admin to check Billing.' };
    const sub = await this.prisma.subscription.findUnique({ where: { workspaceId: a.workspaceId } });
    if (!sub) return { kind: 'none', plan: 'Agency trial (starts on the first visit to Billing)', link: '/billing' };
    const unpaid = await this.prisma.invoice.findMany({ where: { workspaceId: a.workspaceId, status: { in: ['open', 'failed'] } }, orderBy: { issuedAt: 'desc' }, take: 5, select: { number: true, total: true, status: true, failureReason: true, issuedAt: true } });
    return {
      kind: 'subscription', plan: PLANS[sub.planId as PlanId]?.name ?? sub.planId, status: sub.status, periodEnd: sub.periodEnd.toISOString(), trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd, switchingTo: sub.scheduledPlanId ? PLANS[sub.scheduledPlanId as PlanId]?.name : undefined,
      paymentMethod: sub.provider === 'razorpay' ? 'Razorpay (card, UPI or netbanking, paid by link)' : sub.pmLast4 ? `${sub.pmBrand} •••• ${sub.pmLast4}` : 'none on file',
      unpaidInvoices: unpaid.map((i) => ({ number: i.number, totalUsd: Number(i.total), status: i.status, reason: clip(i.failureReason, 160), issuedAt: i.issuedAt.toISOString() })),
      link: '/billing',
    };
  }

  async limits(a: AuthContext) {
    const v = await this.entitlements.snapshot(a.workspaceId);
    const L = v.limits;
    const limitOf: Record<LimitResource, number | null> = { video: L.videos, client: L.clients, social_account: L.socialAccounts, seat: L.seats };
    const items = LIMIT_RESOURCES.map((r) => ({ resource: r, used: v.usage[r], limit: limitOf[r] }));
    return { plan: PLANS[L.planId]?.name ?? L.planId, items, runningRuns: v.runningRuns, maxConcurrentRuns: L.maxConcurrentRuns, periodEnd: v.periodEnd, upgradeLink: '/billing' };
  }

  async accounts(a: AuthContext) {
    const rows = await this.prisma.socialAccount.findMany({ where: { workspaceId: a.workspaceId }, orderBy: { connectedAt: 'asc' }, select: { id: true, platform: true, displayName: true, handle: true, status: true, statusReason: true, clientId: true, simulated: true, expiresAt: true } });
    const clients = new Map((await this.prisma.client.findMany({ where: { workspaceId: a.workspaceId, id: { in: rows.map((r) => r.clientId) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    return { accounts: rows.map((r) => ({ id: r.id, platform: r.platform, name: r.displayName, handle: r.handle, client: clients.get(r.clientId), status: r.status, reason: clip(r.statusReason, 200), simulated: r.simulated || undefined, expiresAt: r.expiresAt?.toISOString() ?? null })), link: '/social' };
  }

  async postProblems(a: AuthContext) {
    const rows = await this.prisma.post.findMany({ where: { workspaceId: a.workspaceId, status: { in: ['failed', 'held', 'needs_decision'] }, updatedAt: { gte: new Date(Date.now() - 14 * DAY) } }, orderBy: { updatedAt: 'desc' }, take: 8, select: { id: true, platform: true, title: true, status: true, error: true, holdReason: true, publishAt: true, projectId: true } });
    return { posts: rows.map((p) => ({ id: p.id, platform: p.platform, title: clip(p.title, 80), status: p.status, error: clip(p.error ?? p.holdReason, 200), publishAt: p.publishAt?.toISOString() ?? null, link: `/projects/${p.projectId}/publish` })), calendarLink: '/calendar' };
  }

  // ───────────────────────── actions ─────────────────────────

  /** Turns a proposed action into a safe button, or null when it is not valid right now for this user. */
  async validateAction(a: AuthContext, input: Record<string, unknown>): Promise<AssistantAction | null> {
    const label = clip(String(input.label ?? '').trim(), 40) || 'Do it';
    switch (input.kind) {
      case 'retry_step': {
        const runId = String(input.run_id ?? '');
        const node = String(input.node ?? '');
        if (!UUID.test(runId) || !nodeDef(node)) return null;
        const run = await this.prisma.workflowRun.findFirst({ where: { id: runId, workspaceId: a.workspaceId }, select: { status: true } });
        if (!run || run.status === 'paused' || run.status === 'cancelled') return null;
        const step = await this.prisma.workflowStep.findFirst({ where: { runId, node }, select: { id: true, status: true, gateReason: true } });
        const providerGate = step?.status === 'waiting_gate' && ['no_provider', 'budget_reached', 'qc_review'].includes(step.gateReason ?? '');
        if (!step || (step.status !== 'failed' && !providerGate)) return null;
        const sceneNo = Number.isInteger(input.scene_no) ? Number(input.scene_no) : undefined;
        if (sceneNo !== undefined && !(await this.prisma.stepTask.count({ where: { stepId: step.id, sceneNo, status: 'failed' } }))) return null;
        return { kind: 'retry_step', label, runId, node, ...(sceneNo !== undefined ? { sceneNo } : {}), minRole: 'editor' };
      }
      case 'resume_run': {
        const runId = String(input.run_id ?? '');
        if (!UUID.test(runId)) return null;
        const run = await this.prisma.workflowRun.findFirst({ where: { id: runId, workspaceId: a.workspaceId }, select: { status: true } });
        return run?.status === 'paused' ? { kind: 'resume_run', label, runId, minRole: 'editor' } : null;
      }
      case 'pay_invoice': {
        if (!isAdmin(a)) return null;
        const unpaid = await this.prisma.invoice.count({ where: { workspaceId: a.workspaceId, status: { in: ['open', 'failed'] } } });
        return unpaid ? { kind: 'pay_invoice', label, minRole: 'admin' } : null;
      }
      case 'open': {
        const href = String(input.href ?? '');
        if (!APP_PAGE.test(href) || href.startsWith('//')) return null;
        const adminPage = ADMIN_PAGE.test(href);
        if (adminPage && !isAdmin(a)) return null;
        return { kind: 'open', label, href, minRole: adminPage ? 'admin' : 'editor' };
      }
      default: return null;
    }
  }

  // ───────────────────────── helpers ─────────────────────────

  private async projectTitles(ws: string, ids: string[]) {
    const rows = ids.length ? await this.prisma.project.findMany({ where: { workspaceId: ws, id: { in: [...new Set(ids)] } }, select: { id: true, title: true } }) : [];
    return new Map(rows.map((p) => [p.id, clip(p.title, 80) ?? 'Untitled']));
  }

  /** The first failed step of a run (and its failed scenes), for summaries. */
  async failedStepSummary(runId: string) {
    const s = await this.prisma.workflowStep.findFirst({ where: { runId, status: 'failed' }, orderBy: { position: 'asc' }, select: { node: true, errorClass: true, errorMessage: true, tasks: { where: { status: 'failed' }, select: { sceneNo: true } } } });
    if (!s) return null;
    return { node: s.node, label: nodeDef(s.node)?.label ?? s.node, errorClass: s.errorClass, error: clip(s.errorMessage, 200), failedScenes: s.tasks.map((t) => t.sceneNo) };
  }
}
