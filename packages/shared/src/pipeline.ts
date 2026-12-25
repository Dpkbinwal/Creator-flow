// The pipeline definition (docs/02 PR-02, docs/07 §2). Shared by the orchestrator and the Automation Studio.
import { z } from 'zod';

export const NODES = [
  { id: 'start', label: 'Start project' },
  { id: 'niche', label: 'Niche discovery', gate: 'pick_niche' },
  { id: 'research', label: 'Content research' },
  { id: 'script', label: 'Script generation' },
  { id: 'story', label: 'Storyboard' },
  { id: 'voice', label: 'Voice generation' },
  { id: 'image', label: 'Image generation', fanOut: true },
  { id: 'video', label: 'AI video generation', fanOut: true },
  { id: 'edit', label: 'Auto edit & render', lane: 'render' },
  { id: 'qc', label: 'Quality control', lane: 'render' },
  { id: 'approval', label: 'Client approval', gate: 'client_approval' },
  { id: 'publish', label: 'Publish everywhere' },
  { id: 'analytics', label: 'Track performance' },
] as const satisfies readonly { id: string; label: string; gate?: string; fanOut?: boolean; lane?: StepLane }[];

export type NodeId = (typeof NODES)[number]['id'];

/**
 * Execution lanes for steps (docs/29 §4.1): one BullMQ queue per kind of work, so a 15-minute render never blocks a
 * 3-second script step, and each lane scales on its own (WORKER_QUEUES). Scene tasks run on `ai-cloud`.
 */
export const STEP_LANES = ['orchestration', 'render'] as const;
export type StepLane = (typeof STEP_LANES)[number];
export const laneOf = (id: string): StepLane => (NODES.find((n) => n.id === id) as { lane?: StepLane } | undefined)?.lane ?? 'orchestration';

/** Why a run is waiting. no_provider / budget_reached come from the AI gateway (docs/07 §7.2, FR-BUD-02). */
export const GATE_REASONS = ['pick_niche', 'client_approval', 'changes_requested', 'no_provider', 'budget_reached', 'qc_review', 'fact_review'] as const;
export type GateReason = (typeof GATE_REASONS)[number];
export const NODE_IDS = NODES.map((n) => n.id) as [NodeId, ...NodeId[]];
export const nodeDef = (id: string) => NODES.find((n) => n.id === id) as { id: NodeId; label: string; gate?: string; fanOut?: boolean; lane?: StepLane } | undefined;

export const TEMPLATES = {
  full: { label: 'Full pipeline (13 steps)', off: [] as NodeId[] },
  scriptvoice: { label: 'Script + voiceover only', off: ['story', 'image', 'video', 'edit', 'qc', 'approval', 'publish', 'analytics'] as NodeId[] },
  topic: { label: 'Bring your own topic', off: ['niche', 'research'] as NodeId[] },
  custom: { label: 'Custom', off: null },
} as const;
export type TemplateKey = keyof typeof TEMPLATES;

/**
 * Enabled nodes for a template (FR-ORC-02). `start` is always on, and
 * turning Publish on always turns Approval on (TC-ORC-08).
 */
export function resolveEnabledNodes(template: TemplateKey, customNodes?: readonly NodeId[]): NodeId[] {
  const t = TEMPLATES[template];
  const on = new Set<NodeId>(t.off === null ? customNodes ?? NODE_IDS : NODE_IDS.filter((n) => !t.off.includes(n)));
  on.add('start');
  if (on.has('publish')) on.add('approval');
  return NODE_IDS.filter((n) => on.has(n));
}

/**
 * docs/35 G1: what regenerating a step makes stale. Everything built on it reruns after it, so the client never reviews a
 * video made from the old script. Voice reads the script, not the storyboard; images and clips read the storyboard.
 * Publish never reruns on its own: a run whose publish step finished refuses these regenerations.
 */
export const REGEN_DOWNSTREAM: Partial<Record<NodeId, NodeId[]>> = {
  niche: ['research', 'script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'],
  research: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'],
  script: ['story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'],
  story: ['image', 'video', 'edit', 'qc', 'approval'],
  voice: ['edit', 'qc', 'approval'],
};

export const STEP_STATUSES = ['pending', 'queued', 'running', 'waiting_gate', 'failed_retryable', 'succeeded', 'failed', 'skipped', 'disabled', 'cancelled'] as const;
export const TASK_STATUSES = ['pending', 'queued', 'running', 'failed_retryable', 'succeeded', 'failed', 'cancelled'] as const;
export const RUN_STATUSES = ['running', 'paused', 'waiting', 'completed', 'failed', 'cancelled'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];
export const ACTIVE_RUN_STATUSES: RunStatus[] = ['running', 'paused', 'waiting'];

/** Error classes and their retry policy (docs/07 §6). */
export const ERROR_CLASSES = ['TransientError', 'ResourceError', 'QuotaError', 'BadOutputError', 'AuthError', 'PermanentError'] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];

// ---------- API contracts (docs/09 §2.3) ----------
const NodeIdSchema = z.enum(NODE_IDS);

export const StartRunBody = z
  .object({
    templateKey: z.enum(['full', 'scriptvoice', 'topic', 'custom']),
    nodes: z.array(NodeIdSchema).min(1).optional(), // custom template only
    topic: z.string().trim().min(3).max(300).optional(), // 'Bring your own topic' (and any run without research)
    targetSeconds: z.number().int().min(15).max(180).optional(), // video length; defaults to the project's
    // Fake providers only (Phase 2): inject a scene failure to exercise retry paths.
    simulate: z
      .object({
        failScene: z
          .object({
            node: z.enum(['image', 'video']),
            sceneNo: z.number().int().min(1).max(20),
            kind: z.enum(['permanent', 'transient']).default('permanent'),
            times: z.number().int().min(1).max(10).default(1),
          })
          .strict()
          .optional(),
        hangNode: NodeIdSchema.optional(), // a step that never finishes (watchdog test)
        badOutput: NodeIdSchema.optional(), // the simulated model returns invalid JSON once on this step (repair test)
        motionFault: z.enum(['network', 'no_cf', 'loop', 'blank']).optional(), // the simulated Motion writer's first HTML breaks the contract (repair test)
        motionFaultTwice: z.boolean().optional(), // …and the repair is broken too (fails for good)
        qcFault: z.enum(['black', 'silence']).optional(), // inject a QC failure into the final render
        sceneQcFail: z.array(z.number().int().min(1).max(50)).max(20).optional(), // the simulated scene judge fails these scenes (docs/29 V7/V8)
        sceneQcFailTimes: z.number().int().min(1).max(10).optional(), // …until each was regenerated this many times (default 1)
        sceneQcOffStyle: z.array(z.number().int().min(1).max(50)).max(20).optional(), // the simulated judge calls these scenes off-style (docs/34 Phase 5)
        fakeMedia: z.boolean().optional(), // image/video/edit/qc use the instant gateway fakes, not real renders (orchestration tests)
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((v) => v.templateKey !== 'custom' || !!v.nodes?.length, { message: 'Custom template needs a list of nodes', path: ['nodes'] });

export const RunCommandBody = z.object({ command: z.enum(['pause', 'resume', 'stop']) }).strict();
export const StepCommandBody = z
  .object({
    command: z.enum(['retry', 'skip', 'regenerate']),
    sceneNo: z.number().int().min(1).max(99).optional(),
    guidance: z.string().max(1000).optional(),
    /** docs/27 phase E: regenerating images also remakes those scenes' clips (so the new look reaches the video). */
    withClips: z.boolean().optional(),
    /** docs/35 G2: regenerate several scenes at once (Regenerate N changed scenes). Not with sceneNo. */
    sceneNos: z.array(z.number().int().min(1).max(99)).min(1).max(99).optional(),
  })
  .strict()
  .refine((b) => !(b.sceneNo && b.sceneNos), { message: 'Give sceneNo or sceneNos, not both.', path: ['sceneNos'] });
export const NicheGateBody = z.object({ nicheIndex: z.number().int().min(0).max(9) }).strict();
export const ApprovalGateBody = z.object({ decision: z.literal('approved') }).strict();

export type StartRunInput = z.input<typeof StartRunBody>;
