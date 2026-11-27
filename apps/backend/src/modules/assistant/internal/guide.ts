// The built-in troubleshooter ("guide" engine): answers without any AI by running the same tools Claude would, chosen by
// simple rules over the question and where the panel was opened. It is the answer in simulation mode, when no
// platform key is set, and the fallback when Claude is unavailable, so the assistant always works.
import { nodeDef, type AssistantAction, type AssistantContext, type ErrorClass, type GateReason } from '@cf/shared';
import { roleAtLeast, type AuthContext } from '../../auth/public';
import { ERROR_HELP, GATE_HELP, searchHelp } from './knowledge';
import type { AssistantTools } from './tools';

export interface EngineAnswer { text: string; actions: AssistantAction[]; tools: string[] }

const has = (s: string, re: RegExp) => re.test(s.toLowerCase());
const SUPPORT = /\b(human|support team|real person|someone|contact|ticket|talk to|speak to)\b/;
const HOW = /^(how|where|can i|what is|what are|what does|is there|explain)\b/;
const RUN = /\b(run|runs|fail|failed|failing|error|stuck|retry|scene|step|render|pipeline|automation)\b/;
const BILLING = /\b(pay|payment|invoice|billing|bill|card|past due|overdue|subscription|trial|charge|charged|refund|razorpay|upi|renew)\b/;
const LIMIT = /\b(limit|limits|upgrade|plan|quota|usage|used|how much|cap|allowance|left)\b/;
const SOCIAL = /\b(youtube|instagram|facebook|meta|tiktok|social|account|accounts|reconnect|publish|published|post|posts|schedule|scheduled)\b/;
const HEALTH = /\b(wrong|problem|problems|issue|issues|health|check|broken|not working|anything)\b/;

/** A greeting, thanks or "ok" on its own: answer like a person instead of running a health check. */
const SMALL_TALK = /^\s*(h+i+|hey+|hello+|helo|yo|hola|namaste|good (morning|afternoon|evening)|thanks?( you)?|thank u|thx|ty|ok(ay)?|cool|great|nice|bye)\b[\s!.,?🙂😊👋]*$/i;
const THANKS = /^\s*(thanks?|thank u|thx|ty|ok(ay)?|cool|great|nice|bye)\b/i;

const link = (label: string, href: string) => `[${label}](${href})`;

export class GuideEngine {
  constructor(private readonly tools: AssistantTools) {}

  async answer(a: AuthContext, question: string, ctx: AssistantContext | undefined): Promise<EngineAnswer> {
    const used: string[] = [];
    const call = async <T>(name: string, fn: () => Promise<T>) => { used.push(name); return fn(); };
    const q = question.trim();
    const kind = ctx?.kind ?? 'general';

    if (SMALL_TALK.test(q)) return this.smallTalk(a, q);
    if (has(q, SUPPORT)) return this.supportOffer(q, used);

    // "How do I…" questions go to the help library first, unless the panel was opened on a specific problem.
    if (kind === 'general' && has(q, HOW)) {
      const hit = await call('search_help', async () => searchHelp(q, 1));
      if (hit.length) return this.article(hit[0]!, a, used);
    }
    if (kind === 'run' || (kind === 'general' && has(q, RUN))) return this.run(a, ctx?.id, call, used);
    if (kind === 'billing' || (kind === 'general' && has(q, BILLING))) return this.billing(a, call, used);
    if (kind === 'limit' || (kind === 'general' && has(q, LIMIT))) return this.limits(a, ctx?.detail, call, used);
    if (kind === 'post' || kind === 'account' || (kind === 'general' && has(q, SOCIAL))) return this.social(a, call, used);

    const hit = await call('search_help', async () => searchHelp(q, 1));
    if (hit.length && !has(q, HEALTH)) return this.article(hit[0]!, a, used);
    return this.overview(a, call, used, has(q, HEALTH));
  }

  // ───────────────────────── answers ─────────────────────────

  private article(h: { title: string; body: string; href: string; minRole?: 'admin' }, a: AuthContext, used: string[]): EngineAnswer {
    const adminNote = h.minRole === 'admin' && !roleAtLeast(a.role, 'admin') ? '\n\nThis needs an admin or the owner of the workspace; ask one of them to do it.' : '';
    const actions: AssistantAction[] = h.minRole === 'admin' && !roleAtLeast(a.role, 'admin') ? [] : [{ kind: 'open', label: 'Take me there', href: h.href, minRole: h.minRole === 'admin' ? 'admin' : 'editor' }];
    return { text: `**${h.title}**\n\n${h.body}${adminNote}`, actions, tools: used };
  }

  private smallTalk(a: AuthContext, q: string): EngineAnswer {
    if (THANKS.test(q)) return { text: "You're welcome. Ask me any time; I'm in the corner of every page.", actions: [], tools: [] };
    return {
      text: [
        'Hi! I can help with things like:',
        '- "Why did my last run fail?"',
        '- "Is anything wrong in my workspace?"',
        '- "How do I connect a YouTube channel?"',
        `- "How much of my plan have I used?"${roleAtLeast(a.role, 'admin') ? '' : ' (admins see billing)'}`,
        'Or describe what you see, and I\'ll check. If I can\'t fix it, I can pass it to the CreatorFlow team.',
      ].join('\n'),
      actions: [],
      tools: [],
    };
  }

  private supportOffer(q: string, used: string[]): EngineAnswer {
    return {
      text: 'I can pass this conversation to the CreatorFlow support team. Add anything that helps them (what you expected, what happened) and press **Send to CreatorFlow support**. You\'ll see the reply under "Your requests" in this panel.',
      actions: [{ kind: 'support_ticket', label: 'Send to CreatorFlow support', subject: q.slice(0, 140), minRole: 'editor' }],
      tools: used,
    };
  }

  private async run(a: AuthContext, ctxRunId: string | undefined, call: <T>(n: string, f: () => Promise<T>) => Promise<T>, used: string[]): Promise<EngineAnswer> {
    let runId = ctxRunId;
    let noneFailed = false;
    if (!runId) {
      const failed = await call('list_runs', () => this.tools.listRuns(a, 'failed', 1));
      const waiting = failed.length ? [] : await this.tools.listRuns(a, 'waiting', 1);
      runId = failed[0]?.runId ?? waiting[0]?.runId;
      noneFailed = !failed.length;
      if (!runId) {
        return { text: 'I looked at your recent runs and none of them failed or is stuck waiting. If something still looks wrong, tell me what you see, or open the run and press **Ask why** on it.', actions: [{ kind: 'open', label: 'Open Automation Studio', href: '/runs', minRole: 'editor' }], tools: used };
      }
    }
    const run = await call('get_run', () => this.tools.getRun(a, runId!));
    if (!run) return { text: "I can't find that run in this workspace. It may have been deleted, or it belongs to another workspace.", actions: [], tools: used };

    const actions: AssistantAction[] = [];
    const lines: string[] = noneFailed ? ['None of your recent runs failed. One is waiting for you, though:'] : [];
    const title = `${link(run.project ?? 'this run', run.link)}`;

    if (run.status === 'failed') {
      const step = run.steps.find((s) => s.status === 'failed');
      if (step) {
        const help = step.errorClass ? ERROR_HELP[step.errorClass as ErrorClass] : undefined;
        const scenes = step.failedScenes?.filter((t) => t.status === 'failed') ?? [];
        lines.push(`The run for ${title} stopped at **${step.label}**${scenes.length ? `, scene${scenes.length > 1 ? 's' : ''} ${scenes.map((t) => t.scene).join(', ')}` : ''}.`);
        if (help) lines.push(`What happened: ${help.meaning}.`, `What to do: ${help.fix}`);
        const detail = scenes[0]?.error ?? step.error;
        if (detail) lines.push(`The exact error was: "${detail}"`);
        if (step.errorClass === 'AuthError') actions.push({ kind: 'open', label: 'Open AI Model Settings', href: '/ai', minRole: 'editor' });
        const retry = await this.tools.validateAction(a, { kind: 'retry_step', label: scenes.length === 1 ? `Retry scene ${scenes[0]!.scene}` : `Retry ${step.label}`, run_id: run.runId, node: step.node, ...(scenes.length === 1 ? { scene_no: scenes[0]!.scene } : {}) });
        if (retry) actions.push(retry);
      } else {
        lines.push(`The run for ${title} failed, but no single step is marked as the cause. Open it to see the event log.`);
      }
    } else if (run.status === 'waiting') {
      const step = run.steps.find((s) => s.status === 'waiting_gate');
      const gate = (step?.waitingFor ?? run.waitingFor) as GateReason | null;
      const g = gate ? GATE_HELP[gate] : undefined;
      lines.push(`The run for ${title} is waiting${step ? ` at **${step.label}**` : ''}: ${g?.meaning ?? 'for input'}.`);
      if (g) lines.push(`Next: ${g.next}${g.adminOnly && !roleAtLeast(a.role, 'admin') ? ' (an admin or the owner has to do this)' : ''}`);
      if (gate === 'no_provider' || gate === 'budget_reached') actions.push({ kind: 'open', label: gate === 'budget_reached' ? 'Open budgets' : 'Open AI Model Settings', href: '/ai', minRole: 'editor' });
      if (step && (gate === 'no_provider' || gate === 'budget_reached' || gate === 'qc_review')) {
        const retry = await this.tools.validateAction(a, { kind: 'retry_step', label: `Retry ${step.label}`, run_id: run.runId, node: step.node });
        if (retry) actions.push(retry);
      }
    } else if (run.status === 'paused') {
      lines.push(`The run for ${title} is paused, so nothing moves until it is resumed.`);
      const resume = await this.tools.validateAction(a, { kind: 'resume_run', label: 'Resume run', run_id: run.runId });
      if (resume) actions.push(resume);
    } else if (run.status === 'running') {
      const now = run.steps.find((s) => s.status === 'running' || s.status === 'queued');
      lines.push(`The run for ${title} is running${now ? `, currently on **${now.label}**` : ''}. Steps that hit a temporary error retry by themselves; you'll get an alert if one needs you.`);
    } else {
      lines.push(`The run for ${title} is ${run.status}.${run.status === 'completed' ? ' Every step finished.' : ''}`);
    }
    actions.push({ kind: 'open', label: 'Open the run', href: run.link, minRole: 'editor' });
    return { text: lines.join('\n\n'), actions, tools: used };
  }

  private async billing(a: AuthContext, call: <T>(n: string, f: () => Promise<T>) => Promise<T>, used: string[]): Promise<EngineAnswer> {
    const b = await call('get_billing', () => this.tools.billing(a));
    if (b.kind === 'restricted') return { text: `${b.message} I can still help with runs, publishing and how-to questions.`, actions: [], tools: used };
    if (b.kind === 'none') return { text: `You're on the ${b.plan}. ${link('Open Billing', '/billing')} to see the plans.`, actions: [{ kind: 'open', label: 'Open Billing', href: '/billing', minRole: 'admin' }], tools: used };
    const lines: string[] = [];
    const actions: AssistantAction[] = [];
    const unpaid = b.unpaidInvoices;
    if (b.status === 'past_due' || unpaid.length) {
      const total = unpaid.reduce((s, i) => s + i.totalUsd, 0);
      lines.push(`Your subscription is **${b.status === 'past_due' ? 'past due' : b.status}**: ${unpaid.length} unpaid invoice${unpaid.length === 1 ? '' : 's'} (US$${total.toFixed(2)}).`);
      const reason = unpaid.find((i) => i.reason)?.reason;
      if (reason) lines.push(`Reason: ${reason}`);
      lines.push('Everything keeps working for 7 days after the due date; after that new runs are blocked until it is paid.');
      const pay = await this.tools.validateAction(a, { kind: 'pay_invoice', label: 'Pay now' });
      if (pay) actions.push(pay);
    } else if (b.status === 'trialing') {
      const days = b.trialEndsAt ? Math.max(0, Math.ceil((Date.parse(b.trialEndsAt) - Date.now()) / 86_400_000)) : null;
      lines.push(`You're on a free **${b.plan}** trial${days !== null ? ` with ${days} day${days === 1 ? '' : 's'} left` : ''}. Pick a plan in Billing before it ends to keep your limits; otherwise the workspace moves to Free.`);
    } else {
      lines.push(`You're on **${b.plan}** and the subscription is ${b.status}. It renews on ${b.periodEnd.slice(0, 10)}.${b.cancelAtPeriodEnd ? ' It is set to cancel at the end of this period.' : ''}${b.switchingTo ? ` It switches to ${b.switchingTo} at renewal.` : ''}`);
      lines.push(`Payment method: ${b.paymentMethod}.`);
    }
    actions.push({ kind: 'open', label: 'Open Billing', href: '/billing', minRole: 'admin' });
    return { text: lines.join('\n\n'), actions, tools: used };
  }

  private async limits(a: AuthContext, detail: string | undefined, call: <T>(n: string, f: () => Promise<T>) => Promise<T>, used: string[]): Promise<EngineAnswer> {
    const v = await call('get_limits', () => this.tools.limits(a));
    const NAME: Record<string, string> = { video: 'Videos this period', client: 'Clients', social_account: 'Social accounts', seat: 'Team seats' };
    const rows = v.items.map((i) => `- ${NAME[i.resource] ?? i.resource}: ${i.used} of ${i.limit ?? 'unlimited'}${i.limit !== null && i.used >= i.limit ? ' (**limit reached**)' : ''}`);
    const lines = [`Your **${v.plan}** plan, this period (until ${v.periodEnd.slice(0, 10)}):`, rows.join('\n'), `Runs at the same time: ${v.runningRuns} of ${v.maxConcurrentRuns}. Extra runs wait in the queue; they don't fail.`];
    const hit = detail ? v.items.find((i) => i.resource === detail) : v.items.find((i) => i.limit !== null && i.used >= i.limit);
    if (hit && hit.limit !== null && hit.used >= hit.limit) lines.push(`You've reached the ${NAME[hit.resource]?.toLowerCase() ?? hit.resource} limit, so new ones are blocked. Work that is already running finishes normally. Upgrading raises the limit straight away.`);
    const admin = roleAtLeast(a.role, 'admin');
    if (!admin) lines.push('Only an admin or the owner can change the plan.');
    return { text: lines.join('\n\n'), actions: admin ? [{ kind: 'open', label: 'See plans', href: '/billing', minRole: 'admin' }] : [], tools: used };
  }

  private async social(a: AuthContext, call: <T>(n: string, f: () => Promise<T>) => Promise<T>, used: string[]): Promise<EngineAnswer> {
    const [acc, posts] = [await call('list_social_accounts', () => this.tools.accounts(a)), await call('list_post_problems', () => this.tools.postProblems(a))];
    const lines: string[] = [];
    const actions: AssistantAction[] = [];
    const bad = acc.accounts.filter((x) => x.status !== 'connected');
    if (!acc.accounts.length) lines.push('No social accounts are connected yet. Connect one in Social Accounts so CreatorFlow can publish for you.');
    for (const x of bad) lines.push(`- **${x.name}** (${x.platform}) is ${x.status.replace('_', ' ')}${x.reason ? `: ${x.reason}` : ''}.`);
    if (bad.length) { lines.push('Reconnect it in Social Accounts; scheduled posts for it are held until then.'); actions.push({ kind: 'open', label: 'Open Social Accounts', href: '/social', minRole: 'editor' }); }
    for (const p of posts.posts.slice(0, 4)) lines.push(`- Post${p.title ? ` "${p.title}"` : ''} on ${p.platform} is **${p.status.replace('_', ' ')}**${p.error ? `: ${p.error}` : ''} (${link('open', p.link)}).`);
    if (posts.posts.length) actions.push({ kind: 'open', label: 'Open Content Calendar', href: '/calendar', minRole: 'editor' });
    if (!bad.length && !posts.posts.length && acc.accounts.length) lines.push(`All ${acc.accounts.length} social account${acc.accounts.length === 1 ? ' is' : 's are'} connected and no post failed in the last 14 days.`);
    if (!acc.accounts.length) actions.push({ kind: 'open', label: 'Open Social Accounts', href: '/social', minRole: 'editor' });
    return { text: lines.join('\n'), actions, tools: used };
  }

  private async overview(a: AuthContext, call: <T>(n: string, f: () => Promise<T>) => Promise<T>, used: string[], askedHealth: boolean): Promise<EngineAnswer> {
    const o = await call('workspace_overview', () => this.tools.overview(a));
    const actions: AssistantAction[] = [];
    if (o.healthy) {
      const intro = askedHealth ? 'I checked your workspace and found nothing wrong: no failed runs this week, no blocked or paused runs, no failed posts, and every social account is connected.' : "I'm not sure I understood. Here's a quick check of your workspace: nothing is wrong right now.";
      return {
        text: `${intro}\n\nYou can ask me things like "why did my last run fail?", "how do I connect YouTube?" or "how much of my plan have I used?". If you need a person, ask for support.`,
        actions: askedHealth ? [] : [{ kind: 'support_ticket', label: 'Send to CreatorFlow support', subject: 'Question from the assistant', minRole: 'editor' }],
        tools: used,
      };
    }
    const lines = [askedHealth ? 'Here is what needs attention in your workspace:' : "I'm not sure I understood, so I checked your workspace. This needs attention:", ...o.problems.map((p) => `- ${p}`)];
    const fr = o.failedRuns?.[0];
    if (fr) { lines.push(`The latest failure is ${link(fr.project ?? 'a run', fr.link)}${fr.failedStep ? ` at ${fr.failedStep.label}` : ''}. Ask "why did my last run fail?" and I'll explain it.`); actions.push({ kind: 'open', label: 'Open the failed run', href: fr.link, minRole: 'editor' }); }
    if (o.socialAccounts) actions.push({ kind: 'open', label: 'Open Social Accounts', href: '/social', minRole: 'editor' });
    if (o.problems.some((p) => p.startsWith('payment')) && roleAtLeast(a.role, 'admin')) actions.push({ kind: 'open', label: 'Open Billing', href: '/billing', minRole: 'admin' });
    return { text: lines.join('\n'), actions: actions.slice(0, 3), tools: used };
  }
}

/** Kept here so the guide and the prompt use one list of node ids. */
export const NODE_LIST = (ids: string[]) => ids.map((id) => nodeDef(id)?.label ?? id);
