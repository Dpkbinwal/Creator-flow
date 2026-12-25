// docs/38 §3.1 Create chat: prompt → plan card → Make it → live progress → edit by chat → versions.
import { z } from 'zod';
import { SCRIPT_LANGUAGE_IDS } from './content';

/**
 * Costs in the chat are shown in credits, a display unit over the real AI spend the gateway estimates and records:
 * 1 credit = US$0.05. Anything that spends at all shows at least 1 credit.
 */
export const AGENT_CREDIT_USD = 0.05;
export const toCredits = (usd: number) => (usd > 0 ? Math.max(1, Math.ceil(usd / AGENT_CREDIT_USD - 1e-9)) : 0);

export const AGENT_PLATFORMS = ['instagram', 'youtube', 'facebook', 'threads'] as const;

/** One line of the outline: what is said in that scene and its short on-screen caption. */
export const AgentPlanLine = z.object({
  text: z.string().trim().min(3).max(600),
  caption: z.string().trim().min(1).max(60),
});

/** What the plan writer returns (gateway JSON). The server adds the target and estimate. */
export const AgentPlanDraft = z.object({
  title: z.string().trim().min(3).max(120),
  topic: z.string().trim().min(3).max(300),
  lengthSeconds: z.number().int().min(15).max(180),
  look: z.string().trim().min(2).max(120),
  voice: z.string().trim().min(2).max(40),
  language: z.enum(SCRIPT_LANGUAGE_IDS),
  platforms: z.array(z.enum(AGENT_PLATFORMS)).max(4),
  lines: z.array(AgentPlanLine).min(3).max(12),
  /** Short note from the planner, shown above the plan card. */
  note: z.string().trim().max(400).optional(),
});
export type AgentPlanDraft = z.infer<typeof AgentPlanDraft>;

export interface AgentPlan extends AgentPlanDraft {
  voiceLabel: string;
  videoMode: 'cheap' | 'motion' | 'premium';
  aspect: '9x16';
  /** Where Make it puts the video. inbox = the workspace's Inbox project (created on first use). */
  target: { kind: 'inbox' | 'project'; projectId: string | null; projectTitle: string | null; clientName: string | null };
  estimate: { costUsd: number; credits: number; minutes: number; simulated: boolean };
  version: number;
}

/** Operations the edit planner may choose. Each runs through an existing service after the person confirms. */
export const AGENT_OPS = ['regenerate_scene', 'restyle_scene', 'revoice', 'trim_hook', 'rerender', 'regenerate', 'new_video'] as const;
export type AgentOp = (typeof AGENT_OPS)[number];
export const AGENT_OP_LABELS: Record<AgentOp, string> = {
  regenerate_scene: 'Remake one scene',
  restyle_scene: 'Restyle one scene',
  revoice: 'New voice',
  trim_hook: 'Shorter intro',
  rerender: 'Re-render',
  regenerate: 'Rework the storyboard',
  new_video: 'New video',
};

/** What the edit planner returns (gateway JSON). `none` = no operation (a question, or something only an admin can do). */
export const AgentEditDraft = z.object({
  op: z.enum([...AGENT_OPS, 'admin_only', 'none']),
  sceneNo: z.number().int().min(1).max(20).optional(),
  guidance: z.string().trim().max(500).optional(),
  voice: z.string().trim().max(40).optional(),
  language: z.enum(SCRIPT_LANGUAGE_IDS).optional(),
  prompt: z.string().trim().max(2000).optional(),
  reply: z.string().trim().min(1).max(600),
});
export type AgentEditDraft = z.infer<typeof AgentEditDraft>;

export type AgentOpStatus = 'proposed' | 'running' | 'done' | 'failed' | 'cancelled';

export interface AgentOperation {
  op: AgentOp;
  label: string;
  sceneNo?: number;
  guidance?: string;
  voice?: string;
  voiceLabel?: string;
  language?: string;
  prompt?: string;
  /** What will run, in plain words ("Scene 3 picture and clip, then the render and quality check"). */
  touches: string;
  credits: number;
  costUsd: number;
  status: AgentOpStatus;
  error?: string;
  /** new_video: the conversation it started. */
  conversationId?: string;
}

export type AgentCard =
  | { type: 'plan'; plan: AgentPlan }
  | { type: 'confirm'; operation: AgentOperation }
  | { type: 'notice'; tone: 'info' | 'warn'; text: string; href?: string; linkLabel?: string };

export interface AgentMessageView {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  cards: AgentCard[];
  versionLabel: string | null;
  costCredits: number | null;
  createdAt: string;
}

export interface AgentStepView { node: string; label: string; status: string }

export interface AgentRunView {
  id: string;
  status: string;
  gateReason: string | null;
  steps: AgentStepView[];
  scenes: { done: number; total: number };
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AgentVersionView {
  label: string;
  note: string;
  credits: number;
  /** The rendered cut this version produced, once it exists. */
  media: { id: string; version: number; durationMs: number; qcStatus: string } | null;
  status: 'making' | 'ready' | 'failed';
}

export type AgentPhase = 'planning' | 'planned' | 'making' | 'ready' | 'needs_attention' | 'failed';

export interface AgentConversationView {
  id: string;
  title: string;
  prompt: string;
  status: string;
  phase: AgentPhase;
  pending: 'plan' | 'reply' | 'execute' | null;
  error: string | null;
  mine: boolean;
  plan: AgentPlan | null;
  project: { id: string; title: string; clientName: string; inbox: boolean } | null;
  videoId: string | null;
  run: AgentRunView | null;
  /** The newest rendered cut: play, download and send for review. */
  final: { mediaVersionId: string; version: number; url: string; downloadUrl: string; thumbUrl: string | null; durationMs: number; qcStatus: string } | null;
  versions: AgentVersionView[];
  spentCredits: number;
  messages: AgentMessageView[];
  createdAt: string;
  updatedAt: string;
}

export interface AgentConversationSummary {
  id: string;
  title: string;
  phase: AgentPhase;
  versions: number;
  updatedAt: string;
}

export const CreateAgentConversationBody = z
  .object({
    prompt: z.string().trim().min(3, 'Say what the video is about.').max(2000),
    /** Put the video in this project instead of the Inbox (optional). */
    projectId: z.string().uuid().optional(),
  })
  .strict();
export type CreateAgentConversationBody = z.infer<typeof CreateAgentConversationBody>;

export const AgentMessageBody = z.object({ text: z.string().trim().min(1, 'Type a message.').max(1000) }).strict();
export type AgentMessageBody = z.infer<typeof AgentMessageBody>;
