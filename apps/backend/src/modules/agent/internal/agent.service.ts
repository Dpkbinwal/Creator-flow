import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type AgentConversation, type AgentMessage } from '@prisma/client';
import { createHash } from 'crypto';
import type { z } from 'zod';
import {
  AGENT_OP_LABELS, defaultVoice, SCRIPT_LANGUAGES, StepError, toCredits, VOICES, voicesFor,
  type AgentCard, type AgentConversationSummary, type AgentConversationView, type AgentEditDraft, type AgentMessageView, type AgentOp,
  type AgentOperation, type AgentPhase, type AgentPlan, type AgentPlanDraft, type AgentRunView, type AgentVersionView, type CreateAgentConversationBody,
  type NodeId, type ScriptLanguage, type StartRunBody,
} from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { resolveVideo } from '../../../platform/videos';
import { AiBudget, AiGateway, GateRequired, type CallScope, type UsageCall } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import { type Action, type AuthContext, Policy, roleAtLeast } from '../../auth/public';
import { ContentService } from '../../content/public';
import { MediaService } from '../../media/public';
import { RunsService } from '../../orchestration/public';
import { ClientsService, ProjectsService, VideosService } from '../../workspace/public';
import { editPrompt, planPrompt, translatePrompt, type AgentPrompt, type PlanInput } from './prompts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** The steps a Create chat video runs: the outline is saved as the script, so research and script writing are off. */
export const AGENT_NODES: NodeId[] = ['story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'];
const COST_NODES: NodeId[] = ['story', 'voice', 'image', 'video', 'edit', 'qc'];
/** Background work older than this is treated as lost (a restarted worker), so the chat never stays stuck. */
const STALE_MS = 5 * 60_000;
const ACTIVE_RUN = ['running', 'paused'];

/** The policy actions each operation's target route asserts: the agent acts with the person's own role. */
const OP_ACTIONS: Record<AgentOp, Action[]> = {
  regenerate_scene: ['scene.regenerate', 'run.control'],
  restyle_scene: ['scene.regenerate', 'run.control'],
  revoice: ['video.update', 'run.control'],
  trim_hook: ['run.control'],
  rerender: ['run.control'],
  regenerate: ['run.control'],
  new_video: ['agent.chat'],
};
/** Run steps each operation regenerates (for the regeneration limit and the estimate). */
const OP_NODES: Record<AgentOp, NodeId[]> = {
  regenerate_scene: ['story', 'image', 'video', 'edit', 'qc'],
  restyle_scene: ['story', 'image', 'video', 'edit', 'qc'],
  revoice: ['voice', 'edit', 'qc'],
  trim_hook: ['voice', 'edit', 'qc'],
  rerender: ['edit', 'qc'],
  regenerate: ['story', 'image', 'video', 'edit', 'qc'],
  new_video: [],
};
const ADMIN_LINKS: [RegExp, string, string][] = [
  [/budget|limit|spend/i, '/ai', 'AI Model Settings'], [/account|connect/i, '/social', 'Social Accounts'],
  [/team|invite|member/i, '/team', 'Team Management'], [/billing|plan|invoice/i, '/billing', 'Billing'],
];

type Pending = 'plan' | 'reply' | 'execute';
type Conv = AgentConversation;

function asHttp(e: unknown): never {
  if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
  if (e instanceof StepError) throw new AppError(e.errorClass === 'TransientError' ? 503 : 422, e.errorClass === 'TransientError' ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED', e.message);
  throw e;
}
const message = (e: unknown) => (e instanceof AppError ? e.message : 'Something went wrong. Try again.');

/**
 * docs/38 §3.1 Create chat (docs/36 phases 1–2, slimmed). A conversation turns a prompt into a plan (gateway JSON,
 * queued), then Make it creates the video, saves the outline as its script and starts a run. Later messages go to the
 * edit planner (gateway JSON, queued), which proposes ONE operation as a confirm card with its cost; confirming runs it
 * through the existing services (scene regenerate, step regenerate, voice, script). No AI call happens inside an HTTP
 * request: plan, reply and execute run on a worker's interactive lane and the page polls the conversation.
 */
@Injectable()
export class AgentService implements OnModuleInit {
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly runs: RunsService,
    private readonly content: ContentService,
    private readonly videos: VideosService,
    private readonly projects: ProjectsService,
    private readonly clients: ClientsService,
    private readonly media: MediaService,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; id: string; feedback: string | null }>('agent.plan', (d) => this.planNow(d.a, d.id, d.feedback));
    this.jobs.register<{ a: AuthContext; id: string; text: string }>('agent.reply', (d) => this.replyNow(d.a, d.id, d.text));
    this.jobs.register<{ a: AuthContext; id: string; messageId: string }>('agent.execute', (d) => this.executeNow(d.a, d.id, d.messageId));
  }

  // ───────────────────────── access ─────────────────────────

  private db(a: AuthContext) { return this.prisma.tenant(a.workspaceId); }

  /** Conversations are private to the person who started them; workspace admins may read (not change) them. */
  private async load(a: AuthContext, id: string, write = false): Promise<Conv> {
    const c = await this.db(a).agentConversation.findFirst({ where: { id } });
    const mine = c?.userId === a.userId;
    if (!c || (!mine && !roleAtLeast(a.role, 'admin'))) throw Errors.notFound('Conversation');
    if (write && !mine) throw Errors.forbidden('Only the person who started this conversation can change it.');
    return c;
  }

  private busy(c: Conv) { return !!c.pending && Date.now() - c.updatedAt.getTime() < STALE_MS; }

  /** Queues background work; the handler reports its own failures, this only catches a job that never ran. */
  private background(name: string, data: { a: AuthContext; id: string } & Record<string, unknown>) {
    void this.jobs.run(name, data).catch(async (e) => {
      logger.warn({ err: (e as Error).message, job: name }, 'agent job did not finish');
      await this.say(data.a, data.id, { text: `That did not finish: ${message(e)}` }).catch(() => {});
      await this.prisma.agentConversation.updateMany({ where: { id: data.id, workspaceId: data.a.workspaceId }, data: { pending: null } }).catch(() => {});
    });
  }

  private say(a: AuthContext, id: string, m: { text: string; cards?: AgentCard[]; versionLabel?: string; costCredits?: number; role?: 'user' | 'assistant' }) {
    return this.db(a).agentMessage.create({
      data: { conversationId: id, workspaceId: a.workspaceId, userId: a.userId, role: m.role ?? 'assistant', text: m.text, cards: json(m.cards ?? []), versionLabel: m.versionLabel ?? null, costCredits: m.costCredits ?? null },
    });
  }

  /** Bills an out-of-run call: one ai_usage row and its budget hold settled together (like the playbook summary). */
  private async bill(a: AuthContext, key: string, call: UsageCall, runId: string | null = null) {
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId: a.workspaceId, runId, providerId: call.providerId, model: call.model, units: json(call.units), cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`${key}:${call.holdId ?? Date.now()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
  }

  /** One gateway JSON call with its simulate(), billed, Zod-checked. */
  private async ask<I, O>(a: AuthContext, scope: Omit<CallScope, 'workspaceId' | 'attempt'>, p: AgentPrompt<I, O>, input: I, key: string, runId: string | null = null): Promise<O> {
    let call;
    try {
      call = await this.gateway.call<string>({ ...scope, workspaceId: a.workspaceId, attempt: 1 }, 'text', {
        kind: 'text', promptId: p.id, promptVersion: p.version, system: p.system, user: p.render(input), maxOutTokens: p.maxOutTokens,
        simulate: () => JSON.stringify(p.simulate(input)),
      }, AbortSignal.timeout(120_000));
    } catch (e) { asHttp(e); }
    await this.bill(a, key, call, runId);
    let parsed;
    try { parsed = p.schema.safeParse(JSON.parse(String(call.data).replace(/^```(?:json)?\s*|\s*```$/g, ''))); } catch { parsed = { success: false as const }; }
    if (!parsed.success) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model returned an answer I could not use. Try again.');
    return parsed.data;
  }

  // ───────────────────────── create, list, get ─────────────────────────

  async create(a: AuthContext, input: CreateAgentConversationBody): Promise<AgentConversationView> {
    Policy.assert(a, 'agent.chat');
    const db = this.db(a);
    let projectId: string | null = null;
    let clientId: string | null = null;
    if (input.projectId) {
      const p = await db.project.findFirst({ where: { id: input.projectId } });
      if (!p) throw Errors.notFound('Project');
      if (p.status === 'archived') throw Errors.conflict('This project is archived.');
      projectId = p.id; clientId = p.clientId;
    } else {
      // A client named in the prompt ("…for Brewline") → that client's most recent active project.
      const lower = input.prompt.toLowerCase();
      const named = (await db.client.findMany({ where: { archivedAt: null }, select: { id: true, name: true }, take: 500 }))
        .filter((c) => c.name.trim().length >= 3 && c.name.toLowerCase() !== 'inbox' && new RegExp(`(^|[^\\p{L}])${c.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(lower))
        .sort((x, y) => y.name.length - x.name.length)[0];
      if (named) {
        const p = await db.project.findFirst({ where: { clientId: named.id, status: { not: 'archived' } }, orderBy: { updatedAt: 'desc' } });
        if (p) { projectId = p.id; clientId = named.id; }
      }
    }
    const title = clip(input.prompt.split(/(?<=[.!?])\s+/)[0]!.replace(/[.!?]+$/, ''), 80);
    const c = await db.agentConversation.create({ data: { workspaceId: a.workspaceId, userId: a.userId, title, prompt: input.prompt, status: 'planning', pending: 'plan', projectId, clientId } });
    await this.say(a, c.id, { role: 'user', text: input.prompt });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'agent.conversation.create', targetType: 'agent_conversation', targetId: c.id, after: { projectId }, ip: a.ip });
    this.background('agent.plan', { a, id: c.id, feedback: null });
    return this.view(a, c.id);
  }

  async list(a: AuthContext): Promise<{ items: AgentConversationSummary[] }> {
    Policy.assert(a, 'agent.read');
    const rows = await this.db(a).agentConversation.findMany({ where: { userId: a.userId }, orderBy: { updatedAt: 'desc' }, take: 50 });
    const runIds = rows.map((r) => r.runId).filter((x): x is string => !!x);
    const runs = new Map((await this.db(a).workflowRun.findMany({ where: { id: { in: runIds } }, select: { id: true, status: true, gateReason: true } })).map((r) => [r.id, r]));
    const counts = new Map((await this.db(a).agentMessage.groupBy({ by: ['conversationId'], where: { conversationId: { in: rows.map((r) => r.id) }, versionLabel: { not: null } }, _count: { _all: true } })).map((g) => [g.conversationId, g._count._all]));
    return {
      items: rows.map((r) => ({ id: r.id, title: r.title, phase: this.phase(r, r.runId ? runs.get(r.runId) ?? null : null), versions: counts.get(r.id) ?? 0, updatedAt: r.updatedAt.toISOString() })),
    };
  }

  private phase(c: Conv, run: { status: string; gateReason: string | null } | null): AgentPhase {
    if (c.status === 'planning' || (c.status === 'failed' && !c.plan)) return c.status === 'failed' ? 'failed' : 'planning';
    if (!c.runId || !run) return c.status === 'made' ? 'making' : 'planned';
    if (ACTIVE_RUN.includes(run.status)) return 'making';
    if (run.status === 'completed' || (run.status === 'waiting' && (run.gateReason === 'client_approval' || run.gateReason === 'changes_requested'))) return 'ready';
    if (run.status === 'waiting') return 'needs_attention';
    return 'needs_attention'; // failed or stopped: the run page says what to do
  }

  async get(a: AuthContext, id: string) {
    Policy.assert(a, 'agent.read');
    await this.load(a, id);
    return this.view(a, id);
  }

  async view(a: AuthContext, id: string): Promise<AgentConversationView> {
    const db = this.db(a);
    const c = await db.agentConversation.findFirstOrThrow({ where: { id } });
    const msgs = await db.agentMessage.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 500 });
    const run = c.runId ? await this.runView(a, c.runId) : null;
    const project = c.projectId ? await db.project.findFirst({ where: { id: c.projectId }, select: { id: true, title: true, client: { select: { name: true } } } }) : null;
    const medias = c.videoId ? await db.mediaVersion.findMany({ where: { videoId: c.videoId, master: true }, orderBy: { createdAt: 'asc' }, select: { id: true, version: true, assetId: true, thumbAssetId: true, durationMs: true, qcStatus: true, createdAt: true } }) : [];
    const last = medias[medias.length - 1];
    const final = last ? {
      mediaVersionId: last.id, version: last.version, durationMs: last.durationMs, qcStatus: last.qcStatus,
      url: await this.media.signedUrl(last.assetId),
      downloadUrl: await this.media.signedUrl(last.assetId, undefined, `${clip(c.title, 60).replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'video'}-v${last.version}.mp4`),
      thumbUrl: last.thumbAssetId ? await this.media.signedUrl(last.thumbAssetId) : null,
    } : null;

    // Versions: v1 = Make it, v2… = each confirmed change. A version's cut is the newest render made in its window.
    const labelled = msgs.filter((m) => m.versionLabel);
    const marks = labelled.map((m) => {
      const op = this.opOf(m);
      const at = op?.confirmedAt ? new Date(op.confirmedAt) : m.createdAt;
      return { m, op, at };
    });
    const versions: AgentVersionView[] = marks.map((v, i) => {
      const end = marks[i + 1]?.at ?? null;
      const cut = [...medias].reverse().find((x) => x.createdAt >= v.at && (!end || x.createdAt < end)) ?? null;
      const isLast = i === marks.length - 1;
      const running = isLast && run && ACTIVE_RUN.includes(run.status);
      const failed = v.op?.status === 'failed' || (isLast && run && ['failed', 'cancelled'].includes(run.status));
      return {
        label: v.m.versionLabel!, note: v.op ? clip(v.op.label + (v.op.sceneNo ? ` · scene ${v.op.sceneNo}` : ''), 40) : 'first cut', credits: v.m.costCredits ?? 0,
        media: cut ? { id: cut.id, version: cut.version, durationMs: cut.durationMs, qcStatus: cut.qcStatus } : null,
        status: failed ? 'failed' : cut && !running ? 'ready' : 'making',
      };
    });
    const spent = c.runId ? Number((await db.aiUsage.aggregate({ where: { runId: c.runId }, _sum: { cost: true } }))._sum.cost ?? 0) : 0;
    return {
      id: c.id, title: c.title, prompt: c.prompt, status: c.status, phase: this.phase(c, run), pending: this.busy(c) ? (c.pending as Pending) : null, error: c.error,
      mine: c.userId === a.userId, plan: (c.plan as AgentPlan | null) ?? null,
      project: project ? { id: project.id, title: project.title, clientName: project.client.name, inbox: c.inbox } : null,
      videoId: c.videoId, run, final, versions, spentCredits: toCredits(spent),
      messages: msgs.map((m) => this.messageView(m)),
      createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(),
    };
  }

  private messageView(m: AgentMessage): AgentMessageView {
    return { id: m.id, role: m.role as 'user' | 'assistant', text: m.text, cards: m.cards as unknown as AgentCard[], versionLabel: m.versionLabel, costCredits: m.costCredits, createdAt: m.createdAt.toISOString() };
  }

  private opOf(m: AgentMessage): (AgentOperation & { confirmedAt?: string }) | null {
    const card = (m.cards as unknown as AgentCard[]).find((x) => x.type === 'confirm');
    return card && card.type === 'confirm' ? (card.operation as AgentOperation & { confirmedAt?: string }) : null;
  }

  private async runView(a: AuthContext, runId: string): Promise<AgentRunView | null> {
    const db = this.db(a);
    const run = await db.workflowRun.findFirst({ where: { id: runId }, select: { id: true, status: true, gateReason: true, createdAt: true, finishedAt: true } });
    if (!run) return null;
    const steps = await db.workflowStep.findMany({ where: { runId }, orderBy: { position: 'asc' }, select: { id: true, node: true, status: true, errorMessage: true } });
    const on = steps.filter((s) => s.status !== 'disabled' && s.node !== 'start');
    const fan = steps.find((s) => s.node === 'video' && s.status !== 'disabled') ?? steps.find((s) => s.node === 'image' && s.status !== 'disabled');
    const tasks = fan ? await db.stepTask.groupBy({ by: ['status'], where: { stepId: fan.id }, _count: { _all: true } }) : [];
    const total = tasks.reduce((n, t) => n + t._count._all, 0);
    const done = tasks.find((t) => t.status === 'succeeded')?._count._all ?? 0;
    const LABEL: Record<string, string> = { story: 'Storyboard', voice: 'Voice', image: 'Pictures', video: 'Scenes', edit: 'Render', qc: 'Quality check', approval: 'Ready for review' };
    return {
      id: run.id, status: run.status, gateReason: run.gateReason,
      steps: on.map((s) => ({ node: s.node, label: LABEL[s.node] ?? s.node, status: s.status })),
      scenes: { done, total }, error: steps.find((s) => s.status === 'failed')?.errorMessage ?? null,
      startedAt: run.createdAt.toISOString(), finishedAt: run.finishedAt?.toISOString() ?? null,
    };
  }

  // ───────────────────────── plan (queued) ─────────────────────────

  async planNow(a: AuthContext, id: string, feedback: string | null): Promise<{ ok: boolean }> {
    try {
      const c = await this.load(a, id, true);
      const db = this.db(a);
      const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { defaultVideoMode: true } });
      const project = c.projectId ? await db.project.findFirst({ where: { id: c.projectId }, include: { client: { select: { name: true } } } }) : null;
      const kit = project ? await db.brandKit.findFirst({ where: { clientId: project.clientId } }) : null;
      const language = project?.language ?? 'en';
      const prev = (c.plan as AgentPlan | null) ?? null;
      const input: PlanInput = {
        prompt: c.prompt, feedback, previous: prev ? this.draftOf(prev) : null, clientName: project?.client.name ?? null, tone: kit?.tone ?? null,
        language, defaultVoice: kit?.defaultVoice ?? project?.voice ?? defaultVoice(language), defaultSeconds: project?.targetSeconds && project.targetSeconds <= 90 ? project.targetSeconds : 30, seed: `${c.id}:${prev?.version ?? 0}`,
      };
      const draft = await this.ask(a, { projectId: project?.id, runId: null, node: 'script', label: 'Create chat: plan' }, planPrompt, input, `agent-plan:${c.id}:${prev?.version ?? 0}`);
      const voice = voicesFor(draft.language).some((v) => v.id === draft.voice) ? draft.voice : defaultVoice(draft.language);
      const videoMode = (project?.videoMode ?? ws.defaultVideoMode) as AgentPlan['videoMode'];
      const est = await this.runs.estimate(a, COST_NODES, project?.id, videoMode, undefined, draft.lengthSeconds);
      const plan: AgentPlan = {
        ...draft, voice, voiceLabel: this.voiceLabel(voice), videoMode, aspect: '9x16',
        target: project ? { kind: 'project', projectId: project.id, projectTitle: project.title, clientName: project.client.name } : { kind: 'inbox', projectId: null, projectTitle: 'Inbox', clientName: null },
        estimate: { costUsd: est.costUsd, credits: toCredits(est.costUsd), minutes: Math.max(1, Math.ceil((40 + est.scenes * 25 + draft.lengthSeconds * 2) / 60)), simulated: est.simulated },
        version: (prev?.version ?? 0) + 1,
      };
      const intro = feedback
        ? (draft.note ?? 'Here is the updated plan.')
        : project ? `Here is the plan. It goes in ${project.client.name} · ${project.title}.` : "Here is the plan. I put it in your Inbox project, since you didn't name a client.";
      await this.say(a, id, { text: intro, cards: [{ type: 'plan', plan }] });
      await db.agentConversation.update({ where: { id }, data: { plan: json(plan), status: c.status === 'made' ? 'made' : 'planned', pending: null, error: null, ...(prev ? {} : { title: clip(plan.title, 80) }) } });
      return { ok: true };
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'agent plan failed');
      const c = await this.prisma.agentConversation.findFirst({ where: { id, workspaceId: a.workspaceId } });
      await this.say(a, id, { text: `I could not write the plan: ${message(e)}`, cards: [{ type: 'notice', tone: 'warn', text: 'Send your message again to retry.' }] }).catch(() => {});
      if (c) await this.prisma.agentConversation.update({ where: { id }, data: { pending: null, error: message(e), status: c.plan ? c.status : 'failed' } });
      return { ok: false };
    }
  }

  private draftOf(p: AgentPlan): AgentPlanDraft {
    return { title: p.title, topic: p.topic, lengthSeconds: p.lengthSeconds, look: p.look, voice: p.voice, language: p.language, platforms: p.platforms, lines: p.lines };
  }

  private voiceLabel(id: string) {
    const v = VOICES.find((x) => x.id === id);
    if (!v) return id;
    const lang = SCRIPT_LANGUAGES.find((l) => l.id === v.language)?.label;
    return v.language === 'multi' ? v.label : `${v.label} · ${lang ?? v.language}, ${v.accent === lang ? v.gender : v.accent}`;
  }

  // ───────────────────────── make (no AI: creates the video, saves the script, starts the run) ─────────────────────────

  async make(a: AuthContext, id: string): Promise<AgentConversationView> {
    for (const act of ['agent.make', 'video.create', 'run.start'] as Action[]) Policy.assert(a, act);
    const c = await this.load(a, id, true);
    const plan = c.plan as AgentPlan | null;
    if (c.runId) throw Errors.conflict('This plan was already made. Ask for a change instead.');
    if (!plan || (c.status !== 'planned' && c.status !== 'made')) throw Errors.conflict('There is no plan to make yet.');
    if (this.busy(c)) throw Errors.conflict('I am still working on your last message.');
    // One Make it at a time (a double click must not make two videos).
    const claimed = await this.db(a).agentConversation.updateMany({ where: { id, runId: null, pending: null }, data: { pending: 'execute' } });
    if (!claimed.count) throw Errors.conflict('This plan is already being made.');
    try {
      let { videoId, projectId, clientId } = c;
      let inbox = c.inbox;
      if (!videoId) {
        let firstVideo: string | null = null;
        if (plan.target.kind === 'project' && projectId) {
          const p = await this.db(a).project.findFirst({ where: { id: projectId } });
          if (!p || p.status === 'archived') throw Errors.conflict('The project this plan was for is gone or archived. Start a new conversation.');
        } else {
          Policy.assert(a, 'project.create');
          const box = await this.ensureInbox(a);
          projectId = box.projectId; clientId = box.clientId; inbox = true; firstVideo = box.firstVideoId;
        }
        const overrides = {
          title: clip(plan.title, 200), topic: plan.topic.length >= 3 ? clip(plan.topic, 300) : null, targetSeconds: plan.lengthSeconds, language: plan.language, voice: plan.voice,
          ...(plan.platforms.length ? { platforms: plan.platforms } : {}),
        };
        if (firstVideo) {
          // The Inbox was just created with its Video #1: this conversation uses it instead of leaving it empty.
          const v = await this.videos.get(a, firstVideo);
          await this.videos.update(a, firstVideo, v.version, overrides);
          videoId = firstVideo;
        } else {
          videoId = (await this.videos.create(a, projectId!, overrides)).id;
        }
        const lines = plan.lines;
        const middle = lines.slice(1, -1).map((l) => l.text).join(' ');
        await this.content.saveScript(a, { videoId }, {
          language: plan.language, basedOnVersion: 0, title: clip(plan.title, 120), hook: clip(lines[0]!.text, 200),
          body: clip(middle.length >= 10 ? middle : lines.map((l) => l.text).join(' '), 4000), cta: clip(lines[lines.length - 1]!.text, 200),
          scenes: lines.map((l, k) => ({ sceneNo: k + 1, text: l.text, caption: l.caption })),
        });
        // Saved at once, so a retry after a refused start (plan limit, budget) reuses this video and script.
        await this.db(a).agentConversation.update({ where: { id }, data: { videoId, projectId, clientId, inbox } });
      }
      const body: z.output<typeof StartRunBody> = { templateKey: 'custom', nodes: AGENT_NODES, targetSeconds: plan.lengthSeconds };
      const { runId } = await this.runs.start(a, { videoId }, body, { stepGuidance: { story: `Look: ${plan.look}. Keep every scene in this visual style.` } });
      await this.db(a).agentConversation.update({ where: { id }, data: { runId, status: 'made', madeAt: new Date(), pending: null, error: null } });
      await this.say(a, id, { text: `Making v1 now: storyboard, voice, ${plan.lines.length} scenes, render and a quality check. Nothing else is spent until you confirm a change.`, versionLabel: 'v1', costCredits: plan.estimate.credits });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'agent.make', targetType: 'agent_conversation', targetId: id, after: { videoId, runId, projectId, inbox }, ip: a.ip });
      return this.view(a, id);
    } catch (e) {
      await this.prisma.agentConversation.update({ where: { id }, data: { pending: null } });
      throw e;
    }
  }

  /** The workspace's Inbox client + project, created once (serialised per workspace). */
  private async ensureInbox(a: AuthContext): Promise<{ clientId: string; projectId: string; firstVideoId: string | null }> {
    const ok = async (row: { clientId: string; projectId: string } | null) => {
      if (!row) return false;
      const p = await this.db(a).project.findFirst({ where: { id: row.projectId }, select: { status: true } });
      return !!p && p.status !== 'archived';
    };
    const found = await this.db(a).agentInbox.findFirst({});
    if (found && (await ok(found))) return { clientId: found.clientId, projectId: found.projectId, firstVideoId: null };
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cf:agent-inbox:${a.workspaceId}`}))`;
      const again = await tx.agentInbox.findUnique({ where: { workspaceId: a.workspaceId } });
      if (again && (await ok(again))) return { clientId: again.clientId, projectId: again.projectId, firstVideoId: null };
      const client = await this.clients.create(a, { name: 'Inbox', language: 'en', timezone: 'UTC', defaultPlatforms: [] });
      const project = await this.projects.create(a, { clientId: client.id, title: 'Inbox', noFreeTiers: false, targetSeconds: 30, brief: 'Videos made in Create chat from prompts that named no client. Move a video to a client project when it is for one.' });
      await tx.agentInbox.upsert({ where: { workspaceId: a.workspaceId }, create: { workspaceId: a.workspaceId, clientId: client.id, projectId: project.id }, update: { clientId: client.id, projectId: project.id } });
      const first = await tx.video.findFirst({ where: { projectId: project.id, workspaceId: a.workspaceId }, orderBy: { seq: 'asc' }, select: { id: true } });
      return { clientId: client.id, projectId: project.id, firstVideoId: first?.id ?? null };
    }, { timeout: 30_000 });
  }

  // ───────────────────────── messages → edit planner (queued) ─────────────────────────

  async send(a: AuthContext, id: string, text: string): Promise<AgentConversationView> {
    Policy.assert(a, 'agent.chat');
    const c = await this.load(a, id, true);
    if (this.busy(c)) throw Errors.conflict('I am still working on your last message.');
    await this.say(a, id, { role: 'user', text });
    if (!c.runId) {
      // Before Make it, a message changes the plan (or retries a plan that failed).
      await this.db(a).agentConversation.update({ where: { id }, data: { pending: 'plan', ...(c.plan ? {} : { status: 'planning' }) } });
      this.background('agent.plan', { a, id, feedback: c.plan ? text : null });
      return this.view(a, id);
    }
    const run = await this.db(a).workflowRun.findFirst({ where: { id: c.runId }, select: { status: true } });
    if (run && ACTIVE_RUN.includes(run.status)) {
      await this.say(a, id, { text: 'I am still making the current version. Ask again when it is ready, so the change applies to the finished cut.' });
      await this.touch(a, id);
      return this.view(a, id);
    }
    await this.db(a).agentConversation.update({ where: { id }, data: { pending: 'reply' } });
    this.background('agent.reply', { a, id, text });
    return this.view(a, id);
  }

  private touch(a: AuthContext, id: string) { return this.db(a).agentConversation.update({ where: { id }, data: { updatedAt: new Date() } }); }

  async replyNow(a: AuthContext, id: string, text: string): Promise<{ ok: boolean }> {
    try {
      const c = await this.load(a, id, true);
      const { video, settings } = await resolveVideo(this.prisma, a.workspaceId, { videoId: c.videoId! });
      const sb = await this.db(a).storyboard.findFirst({ where: { videoId: video.id }, orderBy: { version: 'desc' }, select: { scenes: { select: { sceneNo: true, caption: true }, orderBy: { sceneNo: 'asc' } } } });
      const captions = sb?.scenes.map((s) => s.caption) ?? ((c.plan as AgentPlan | null)?.lines.map((l) => l.caption) ?? []);
      const voice = settings.voice ?? defaultVoice(settings.language);
      const draft = await this.ask(a, { projectId: video.projectId, runId: null, node: 'script', label: 'Create chat: edit planner' }, editPrompt,
        { text, sceneCount: captions.length, captions, voice, language: settings.language, seed: `${id}:${Date.now()}` }, `agent-edit:${id}:${sha(text)}:${Date.now()}`);
      await this.propose(a, c, draft, { sceneCount: captions.length, voice, language: settings.language, text });
      return { ok: true };
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'agent reply failed');
      await this.say(a, id, { text: `I could not work that out: ${message(e)}` }).catch(() => {});
      return { ok: false };
    } finally {
      await this.prisma.agentConversation.updateMany({ where: { id, workspaceId: a.workspaceId }, data: { pending: null } });
    }
  }

  /** Server-side checks on what the planner proposed; a valid operation becomes a confirm card with its cost. */
  private async propose(a: AuthContext, c: Conv, d: AgentEditDraft, ctx: { sceneCount: number; voice: string; language: string; text: string }) {
    if (d.op === 'none') return this.say(a, c.id, { text: d.reply });
    if (d.op === 'admin_only') {
      const link = ADMIN_LINKS.find(([re]) => re.test(ctx.text));
      if (!roleAtLeast(a.role, 'admin')) {
        return this.say(a, c.id, { text: 'Your role (editor) cannot change that, and I act with your role. Ask a workspace admin.', cards: [{ type: 'notice', tone: 'warn', text: 'Budgets, limits, social accounts, billing and the team are admin settings.' }] });
      }
      return this.say(a, c.id, { text: `${d.reply} I never change those from a chat.`, cards: link ? [{ type: 'notice', tone: 'info', text: 'You can change it here:', href: link[1], linkLabel: link[2] }] : [] });
    }
    const op = d.op as AgentOp;
    const missing = OP_ACTIONS[op].find((act) => !Policy.allows(a, act));
    if (missing) return this.say(a, c.id, { text: 'Your role cannot do that change, and I act with your role.' });
    const operation: AgentOperation = { op, label: AGENT_OP_LABELS[op], touches: '', credits: 0, costUsd: 0, status: 'proposed' };
    if (op === 'regenerate_scene' || op === 'restyle_scene') {
      if (!d.sceneNo || d.sceneNo > ctx.sceneCount) return this.say(a, c.id, { text: `This video has ${ctx.sceneCount} scenes. Which one should I change? For example "make scene 2 brighter".` });
      Object.assign(operation, { sceneNo: d.sceneNo, guidance: d.guidance ?? ctx.text.slice(0, 500), touches: `Scene ${d.sceneNo}: new picture and clip. Then the render and quality check. The other scenes stay as they are.` });
    } else if (op === 'revoice') {
      const language = d.language && d.language !== ctx.language ? d.language : undefined;
      const lang = language ?? ctx.language;
      const voice = d.voice && voicesFor(lang).some((v) => v.id === d.voice) ? d.voice : language ? defaultVoice(lang) : d.voice && VOICES.some((v) => v.id === d.voice) ? d.voice : null;
      if (!voice || (!language && voice === ctx.voice)) return this.say(a, c.id, { text: `The video already uses ${this.voiceLabel(ctx.voice)}. Name another voice, for example "a British male voice".` });
      const langLabel = language ? SCRIPT_LANGUAGES.find((l) => l.id === language)?.label ?? language : null;
      Object.assign(operation, { voice, voiceLabel: this.voiceLabel(voice), ...(language ? { language } : {}), touches: `${langLabel ? `Script translated to ${langLabel}, then ` : ''}all lines re-voiced (${this.voiceLabel(voice)}), re-timed captions, render and quality check. Pictures unchanged.` });
    } else if (op === 'trim_hook') {
      operation.touches = 'Line 1 shortened in the script, then the voice, render and quality check. Pictures unchanged.';
    } else if (op === 'rerender') {
      const kit = c.clientId ? await this.db(a).brandKit.findFirst({ where: { clientId: c.clientId }, select: { logoAssetId: true, introOutro: true } }) : null;
      Object.assign(operation, { guidance: d.guidance ?? 'Brand logo on the end card', touches: 'Render and quality check only. Nothing is regenerated.' });
      if (!kit?.logoAssetId || !kit.introOutro) {
        await this.say(a, c.id, { text: d.reply, cards: [{ type: 'notice', tone: 'warn', text: kit?.logoAssetId ? 'The logo end card is off in this client\'s brand kit. Turn on "Logo intro and outro" there, then confirm the re-render.' : 'This client has no logo in its brand kit yet. Add it there, then confirm the re-render.', href: c.clientId ? `/clients/${c.clientId}` : undefined, linkLabel: 'Open the brand kit' }, { type: 'confirm', operation: await this.priced(a, c, operation) }] });
        return;
      }
    } else if (op === 'regenerate') {
      Object.assign(operation, { guidance: d.guidance ?? ctx.text.slice(0, 500), touches: 'New storyboard with your note, then every scene, the render and quality check.' });
    } else if (op === 'new_video') {
      Object.assign(operation, { prompt: d.prompt ?? ctx.text, touches: 'A new conversation with its own plan. Nothing is made until you press Make it there.' });
    }
    return this.say(a, c.id, { text: d.reply, cards: [{ type: 'confirm', operation: await this.priced(a, c, operation) }] });
  }

  /** The operation's cost from the gateway estimate for this video; per-scene steps count only the scene it touches. */
  private async priced(a: AuthContext, c: Conv, op: AgentOperation): Promise<AgentOperation> {
    const nodes = OP_NODES[op.op];
    if (!nodes.length || !c.videoId) return { ...op, credits: 0, costUsd: 0 };
    const est = await this.runs.estimate(a, nodes, undefined, undefined, c.videoId);
    const one = op.op === 'regenerate_scene' || op.op === 'restyle_scene';
    const usd = est.lines.reduce((n, l) => n + (one && (l.scenes || l.node === 'story') ? l.costUsd / Math.max(1, l.scenes ?? est.scenes) : l.costUsd), 0);
    const costUsd = Number(usd.toFixed(4));
    return { ...op, costUsd, credits: toCredits(costUsd) };
  }

  // ───────────────────────── confirm / cancel ─────────────────────────

  private async card(a: AuthContext, c: Conv, messageId: string) {
    const m = await this.db(a).agentMessage.findFirst({ where: { id: messageId, conversationId: c.id } });
    const op = m ? this.opOf(m) : null;
    if (!m || !op) throw Errors.notFound('Change');
    return { m, op };
  }

  async confirm(a: AuthContext, id: string, messageId: string): Promise<AgentConversationView> {
    Policy.assert(a, 'agent.confirm');
    const c = await this.load(a, id, true);
    const { m, op } = await this.card(a, c, messageId);
    for (const act of OP_ACTIONS[op.op]) Policy.assert(a, act);
    if (op.status !== 'proposed') throw Errors.conflict(`This change was already ${op.status === 'cancelled' ? 'cancelled' : 'confirmed'}.`);
    if (this.busy(c)) throw Errors.conflict('I am still working on your last message.');
    if (op.op !== 'new_video') {
      if (!c.runId) throw Errors.conflict('Make the video first.');
      const run = await this.db(a).workflowRun.findFirst({ where: { id: c.runId }, select: { status: true } });
      if (run && ACTIVE_RUN.includes(run.status)) throw Errors.conflict('Wait for the current version to finish, then confirm.');
      if (run?.status === 'cancelled') throw Errors.conflict('This video\'s run was stopped. Restart it from the run page first.');
      // docs/35 G23: the regeneration limit applies to the agent too, checked before anything is spent.
      const scene = op.op === 'regenerate_scene' || op.op === 'restyle_scene';
      const check: NodeId[] = scene ? ['story', await this.sceneNode(a, c.runId, op.sceneNo!)] : op.op === 'rerender' ? ['edit'] : op.op === 'regenerate' ? ['story'] : ['voice'];
      const LABEL: Record<string, string> = { story: 'The storyboard', voice: 'The voice', edit: 'The render', image: 'Image generation', video: 'AI video generation' };
      for (const node of check) await this.runs.assertRegenLimit(a.workspaceId, c.runId, node, LABEL[node]!);
    }
    const claimed = await this.db(a).agentConversation.updateMany({ where: { id, OR: [{ pending: null }, { updatedAt: { lt: new Date(Date.now() - STALE_MS) } }] }, data: { pending: 'execute' } });
    if (!claimed.count) throw Errors.conflict('I am still working on your last message.');
    const label = op.op === 'new_video' ? null : `v${(await this.db(a).agentMessage.count({ where: { conversationId: id, versionLabel: { not: null } } })) + 1}`;
    await this.setOp(a, m, { status: 'running', confirmedAt: new Date().toISOString() }, label ? { versionLabel: label, costCredits: op.credits } : {});
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'agent.confirm', targetType: 'agent_conversation', targetId: id, after: { op: op.op, sceneNo: op.sceneNo ?? null, voice: op.voice ?? null, language: op.language ?? null, credits: op.credits, version: label }, ip: a.ip });
    this.background('agent.execute', { a, id, messageId });
    return this.view(a, id);
  }

  /** A picture scene remakes its image (and clip); a Motion or clip-only scene remakes its clip. */
  private async sceneNode(a: AuthContext, runId: string, sceneNo: number): Promise<'image' | 'video'> {
    const t = await this.db(a).stepTask.findFirst({ where: { runId, sceneNo, step: { node: 'image' } }, select: { output: true } });
    return (t?.output as { imageAssetId?: string } | null)?.imageAssetId ? 'image' : 'video';
  }

  async cancel(a: AuthContext, id: string, messageId: string): Promise<AgentConversationView> {
    Policy.assert(a, 'agent.chat');
    const c = await this.load(a, id, true);
    const { m, op } = await this.card(a, c, messageId);
    if (op.status !== 'proposed') throw Errors.conflict('Only a change that was not confirmed can be cancelled.');
    await this.setOp(a, m, { status: 'cancelled' });
    return this.view(a, id);
  }

  private async setOp(a: AuthContext, m: AgentMessage, patch: Partial<AgentOperation> & { confirmedAt?: string }, extra: { versionLabel?: string | null; costCredits?: number | null } = {}) {
    const fresh = await this.db(a).agentMessage.findFirstOrThrow({ where: { id: m.id } });
    const cards = (fresh.cards as unknown as AgentCard[]).map((x) => (x.type === 'confirm' ? { ...x, operation: { ...x.operation, ...patch } } : x));
    await this.db(a).agentMessage.update({ where: { id: m.id }, data: { cards: json(cards), ...extra } });
  }

  // ───────────────────────── execute (queued; runs through the existing services) ─────────────────────────

  async executeNow(a: AuthContext, id: string, messageId: string): Promise<{ ok: boolean }> {
    const c = await this.load(a, id, true);
    const { m, op } = await this.card(a, c, messageId);
    try {
      let conversationId: string | undefined;
      if (op.op === 'new_video') {
        conversationId = (await this.create(a, { prompt: clip(op.prompt ?? c.prompt, 2000) })).id;
      } else {
        const runId = c.runId!;
        const videoId = c.videoId!;
        if (op.op === 'regenerate_scene' || op.op === 'restyle_scene') {
          const sb = await this.db(a).storyboard.findFirst({ where: { videoId }, orderBy: { version: 'desc' }, select: { scenes: { select: { id: true, sceneNo: true } } } });
          const scene = sb?.scenes.find((s) => s.sceneNo === op.sceneNo);
          if (!scene) throw Errors.notFound('Scene');
          // New prompt for that one scene (the storyboard writer, with the guidance), then its picture and clip.
          await this.content.regenerateSceneNow(a, scene.id, op.guidance);
          const node = await this.sceneNode(a, runId, op.sceneNo!);
          await this.runs.stepCommand(a, runId, node, 'regenerate', [op.sceneNo!], op.guidance, node === 'image');
        } else if (op.op === 'revoice') {
          const { video, settings } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
          if (op.language && op.language !== settings.language) {
            const src = await this.db(a).script.findFirst({ where: { videoId, language: settings.language }, orderBy: { version: 'desc' } });
            if (!src) throw Errors.conflict('This video has no script to translate yet.');
            const scenes = (src.scenes as { text: string; caption: string }[]).map((s) => ({ text: s.text, caption: s.caption }));
            const t = await this.ask(a, { projectId: video.projectId, runId: null, node: 'script', label: 'Create chat: translate for a new voice' }, translatePrompt,
              { to: op.language, title: src.title, hook: src.hook, body: src.body, cta: src.cta, scenes }, `agent-translate:${src.id}:${op.language}`, runId);
            const existing = await this.db(a).script.findFirst({ where: { videoId, language: op.language }, orderBy: { version: 'desc' }, select: { version: true } });
            await this.content.saveScript(a, { videoId }, {
              language: op.language as ScriptLanguage, basedOnVersion: existing?.version ?? 0, title: t.title, hook: t.hook, body: t.body, cta: t.cta,
              scenes: t.scenes.slice(0, scenes.length).map((s, k) => ({ sceneNo: k + 1, text: s.text, caption: s.caption })),
            });
            await this.videos.update(a, videoId, video.version, { language: op.language as ScriptLanguage, voice: op.voice });
          } else {
            await this.content.setVoice(a, { videoId }, op.voice!, settings.voiceSpeed || 1);
          }
          await this.runs.stepCommand(a, runId, 'voice', 'regenerate');
        } else if (op.op === 'trim_hook') {
          const { settings } = await resolveVideo(this.prisma, a.workspaceId, { videoId });
          const s = await this.db(a).script.findFirst({ where: { videoId, language: settings.language }, orderBy: { version: 'desc' } });
          if (!s) throw Errors.conflict('This video has no script yet.');
          const scenes = (s.scenes as { sceneNo: number; text: string; caption: string; assetId?: string | null }[]).map((x, k) => ({ ...x, sceneNo: k + 1 }));
          const short = shorten(scenes[0]!.text);
          scenes[0] = { ...scenes[0]!, text: short };
          await this.content.saveScript(a, { videoId }, { language: settings.language, basedOnVersion: s.version, title: s.title, hook: shorten(s.hook), body: s.body, cta: s.cta, scenes });
          await this.runs.stepCommand(a, runId, 'voice', 'regenerate');
        } else if (op.op === 'rerender') {
          await this.runs.stepCommand(a, runId, 'edit', 'regenerate', undefined, op.guidance);
        } else if (op.op === 'regenerate') {
          await this.runs.stepCommand(a, runId, 'story', 'regenerate', undefined, op.guidance);
        }
      }
      await this.setOp(a, m, { status: 'done', ...(conversationId ? { conversationId } : {}) });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'agent.operation', targetType: 'agent_conversation', targetId: id, after: { op: op.op, sceneNo: op.sceneNo ?? null, result: 'started', conversationId: conversationId ?? null }, ip: a.ip });
      return { ok: true };
    } catch (e) {
      logger.warn({ err: (e as Error).message, op: op.op }, 'agent operation failed');
      await this.setOp(a, m, { status: 'failed', error: message(e) }, { versionLabel: null });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'agent.operation', targetType: 'agent_conversation', targetId: id, after: { op: op.op, result: 'failed', error: message(e) }, ip: a.ip }).catch(() => {});
      return { ok: false };
    } finally {
      await this.prisma.agentConversation.updateMany({ where: { id, workspaceId: a.workspaceId }, data: { pending: null } });
    }
  }
}

/** A shorter opening line: its first clause, at most 8 words (never below 3 characters). */
export function shorten(text: string): string {
  const clause = text.split(/(?<=[.!?:;—–])\s+|,\s+/)[0]!.trim();
  const words = clause.split(/\s+/);
  const cut = words.length > 8 ? words.slice(0, 8) : words;
  // Never end on a dangling little word ("…a week to.").
  while (cut.length > 3 && /^(to|a|an|the|of|and|or|for|with|in|on|at|these|this|that|your|our|my|is|are)$/i.test(cut[cut.length - 1]!.replace(/[^\p{L}]/gu, ''))) cut.pop();
  const out = cut.join(' ').replace(/[,;:—–]+$/, '');
  const final = out.length < text.length ? out : words.slice(0, Math.max(3, Math.ceil(words.length * 0.6))).join(' ');
  return /[.!?]$/.test(final) ? final : `${final}.`;
}
