// MCP tools (docs/29 §6.3; v1 read tools, v2 adds estimate_run / create_project / start_run). Each tool maps to an
// existing REST route, called on this same server with the caller's own credentials, so every guard, scope, role,
// plan limit and tenant rule applies unchanged and no business logic is duplicated here. Arguments are validated
// against the tool's schema before they become a path or body, so a tool can never reach any route except its own.
// There is deliberately no approve or publish-now tool: an agent cannot approve or ship its own work. It can open a
// review (the link goes to the client by e-mail, never to the agent) and schedule only an already-approved version.

import { type Action, ACTIONS, annotationsFor, scopeFor } from '../../auth/public';

export type Args = Record<string, unknown>;

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  /** docs/29 §5.5: the policy action behind the tool. Its scope and readOnly hint come from the policy table, and the route asserts the same action. */
  action: Action;
  /** Derived from the action (tools/list hides tools the key cannot use; the route still checks). */
  scope: 'read' | 'write' | 'spend' | 'publish';
  /** HTTP method of the underlying route (default GET). */
  method?: 'GET' | 'POST' | 'DELETE';
  /** The REST path (relative to /api/v1) for validated arguments. */
  path(args: Args): string;
  /** JSON body for POST tools. */
  body?: (args: Args) => Record<string, unknown>;
  /** docs/29 §6.3 tasks: long-running tools name the workflow run they started (the durable run is the task). */
  task?: (body: unknown) => string | null;
  /** Optional trimming of the REST answer, to keep tool results small and to the point. */
  shape?: (body: unknown) => unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (description: string) => ({ type: 'string', format: 'uuid', description });
const read = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const MODE = { type: 'string', enum: ['cheap', 'motion', 'premium'], description: "Video mode (default: the project's or workspace's)" };
const TEMPLATE = { type: 'string', enum: ['full', 'scriptvoice', 'topic'], description: 'full = research to finished video (default); scriptvoice = script and voice only; topic = your own topic, no research' };
const q = (params: Args) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
  return s ? `?${s}` : '';
};

const DEFS: Omit<ToolDef, 'scope'>[] = [
  {
    name: 'list_clients', title: 'List clients', annotations: read, action: 'client.read',
    description: 'The clients (brands) in this CreatorFlow workspace, with their default platforms.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    path: () => '/clients',
  },
  {
    name: 'list_projects', title: 'List projects', annotations: read, action: 'project.read',
    description: "Projects (content streams) in the workspace, newest first. Optionally only one client's.",
    inputSchema: { type: 'object', properties: { clientId: id('Only projects of this client') }, additionalProperties: false },
    path: (a) => `/projects${q({ clientId: a.clientId })}`,
  },
  {
    name: 'get_project', title: 'Get a project', annotations: read, action: 'project.read',
    description: 'One project: client, settings, video mode and recent activity.',
    inputSchema: { type: 'object', properties: { projectId: id('The project') }, required: ['projectId'], additionalProperties: false },
    path: (a) => `/projects/${a.projectId}`,
  },
  {
    name: 'list_videos', title: 'List videos', annotations: read, action: 'video.read',
    description: 'Videos of one project (with status, schedule slot and latest version), or the planned videos across the workspace when no project is given.',
    inputSchema: { type: 'object', properties: { projectId: id('Only videos of this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/videos` : '/videos'),
  },
  {
    name: 'get_video', title: 'Get a video', annotations: read, action: 'video.read',
    description: 'One video: topic, status, versions, QC and review state.',
    inputSchema: { type: 'object', properties: { videoId: id('The video') }, required: ['videoId'], additionalProperties: false },
    path: (a) => `/videos/${a.videoId}`,
  },
  {
    name: 'list_runs', title: 'List pipeline runs', annotations: read, action: 'run.read',
    description: 'Pipeline runs (newest first), for one project or the whole workspace.',
    inputSchema: { type: 'object', properties: { projectId: id('Only runs of this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/runs` : '/runs'),
  },
  {
    name: 'get_run_status', title: 'Get run status', annotations: read, action: 'run.read',
    description: 'Where a pipeline run is: overall status, why it waits (gate), and each step with its status and error.',
    inputSchema: { type: 'object', properties: { runId: id('The run') }, required: ['runId'], additionalProperties: false },
    path: (a) => `/runs/${a.runId}`,
    shape: (b) => {
      const r = b as { id: string; status: string; gateReason?: string | null; createdAt?: string; steps?: { node: string; status: string; errorMessage?: string | null; attempt?: number }[] };
      return { id: r.id, status: r.status, gateReason: r.gateReason ?? null, createdAt: r.createdAt, steps: (r.steps ?? []).map((s) => ({ node: s.node, status: s.status, attempt: s.attempt, error: s.errorMessage ?? null })) };
    },
  },
  {
    name: 'get_analytics', title: 'Get analytics', annotations: read, action: 'analytics.read',
    description: 'Views, likes, comments, shares and engagement: for one project, or the workspace summary.',
    inputSchema: { type: 'object', properties: { projectId: id('Only this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/analytics` : '/analytics/summary'),
  },
  {
    name: 'get_playbook', title: 'Get a client playbook', annotations: read, action: 'playbook.read',
    description: 'What has worked for one client\'s videos, measured against the client\'s own earlier posts: per-feature effects in standard deviations with sample sizes (e.g. "Question hooks: +0.4σ (n=23)"), the suggested hook type for the next video, and the team\'s notes. Says "not_enough_data" until enough posts have results.',
    inputSchema: { type: 'object', properties: { clientId: id('The client') }, required: ['clientId'], additionalProperties: false },
    path: (a) => `/clients/${a.clientId}/playbook`,
  },
  {
    name: 'list_opportunities', title: 'List content opportunities', annotations: read, action: 'intel.read',
    description: 'Ranked ideas for a client\'s next videos, found in the client\'s own sources (RSS feeds and web pages): a title, angle, suggested hooks, format and length, a 0–100 score with its factors (relevance, velocity, novelty, prior), and citations to the fetched articles. Cite those sources; do not invent others.',
    inputSchema: {
      type: 'object',
      properties: { clientId: id('The client'), status: { type: 'string', enum: ['new', 'used', 'dismissed', 'all'], description: 'Default: new' }, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Default 20' } },
      required: ['clientId'], additionalProperties: false,
    },
    path: (a) => `/clients/${a.clientId}/opportunities${q({ status: a.status, limit: a.limit })}`,
  },
  {
    name: 'estimate_run', title: 'Estimate a run', annotations: read, action: 'run.read',
    description: 'What a pipeline run would cost before starting it: AI spend per step and whether the plan and budget allow it. Give a project or a video.',
    inputSchema: {
      type: 'object',
      properties: { projectId: id('Estimate for this project'), videoId: id('Estimate for this planned video'), templateKey: TEMPLATE, videoMode: MODE },
      additionalProperties: false,
    },
    path: (a) => `/runs/estimate${q({ projectId: a.projectId, videoId: a.videoId, templateKey: a.templateKey, videoMode: a.videoMode })}`,
  },
  {
    name: 'create_project', title: 'Create a project', action: 'project.create', method: 'POST',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Create a project (a content stream) for a client. Nothing is generated or spent until a run is started. Platforms and video mode default to the client's and workspace's settings.",
    inputSchema: {
      type: 'object',
      properties: {
        clientId: id('The client this project is for'),
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'Project name' },
        topic: { type: 'string', minLength: 3, maxLength: 300, description: 'Video topic, used when the run has no research step' },
        brief: { type: 'string', maxLength: 4000, description: 'Brand, product, offer and audience the videos are made for' },
        videoMode: MODE,
        targetSeconds: { type: 'integer', minimum: 15, maximum: 180, description: 'Video length in seconds (default 60)' },
        platforms: { type: 'array', items: { type: 'string', enum: ['youtube', 'instagram', 'facebook', 'threads'] }, maxItems: 4, description: 'Where the videos will be posted' },
        aspectRatio: { type: 'string', enum: ['9x16', '16x9', '1x1'], description: 'Video shape: 9x16 vertical (Reels, Shorts; default), 16x9 horizontal (YouTube), 1x1 square' },
      },
      required: ['clientId', 'title'],
      additionalProperties: false,
    },
    path: () => '/projects',
    body: (a) => a,
  },
  {
    name: 'start_run', title: 'Start a pipeline run', action: 'run.start', method: 'POST',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Start making a video. Runs the AI pipeline for a project (or one planned video) and SPENDS AI budget, so check estimate_run first. Returns the run id at once; poll get_run_status. The finished video still needs human approval before anything is published.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: id('Start a run for this project (give this or videoId)'),
        videoId: id('Start a run for this planned video (give this or projectId)'),
        templateKey: TEMPLATE,
        topic: { type: 'string', minLength: 3, maxLength: 300, description: 'Bring your own topic (skips research)' },
        targetSeconds: { type: 'integer', minimum: 15, maximum: 180, description: "Video length in seconds; defaults to the project's" },
      },
      additionalProperties: false,
    },
    path: (a) => (a.videoId ? `/videos/${a.videoId}/runs` : `/projects/${a.projectId}/runs`),
    body: (a) => ({ templateKey: a.templateKey ?? 'full', topic: a.topic, targetSeconds: a.targetSeconds }),
    shape: (b) => {
      const r = b as { id?: string; runId?: string; status?: string };
      return { runId: r.id ?? r.runId, status: r.status ?? 'running', next: 'Poll get_run_status with this runId (or tasks/get when started as a task). The video needs human approval before it is published.' };
    },
    task: (b) => { const r = b as { id?: string; runId?: string } | null; return r?.runId ?? r?.id ?? null; },
  },
  {
    name: 'choose_niche', title: 'Choose a niche for a run', action: 'niche.choose', method: 'POST',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: 'A run that starts with research waits for someone to pick one of its suggested niches (get_run_status shows gateReason "pick_niche"). Pick one by its index (0 = the first suggestion) and the run continues, spending AI budget.',
    inputSchema: {
      type: 'object',
      properties: { runId: id('The waiting run'), nicheIndex: { type: 'integer', minimum: 0, maximum: 9, description: 'Index of the suggested niche (0-based)' } },
      required: ['runId', 'nicheIndex'],
      additionalProperties: false,
    },
    path: (a) => `/runs/${a.runId}/gates/niche`,
    body: (a) => ({ nicheIndex: a.nicheIndex }),
    shape: (b) => { const r = b as { id?: string; status?: string }; return { runId: r.id, status: r.status }; },
  },
  {
    name: 'get_review_status', title: 'Get review status', annotations: read, action: 'approval.read',
    description: 'Client review of a video: each sent version with its status (pending, changes_requested, approved), due date and comments. There is no tool to approve: people decide.',
    inputSchema: { type: 'object', properties: { videoId: id('The video') }, required: ['videoId'], additionalProperties: false },
    path: (a) => `/approvals${q({ videoId: a.videoId, status: 'all' })}`,
  },
  {
    name: 'send_for_review', title: 'Send a version for client review', action: 'review.request', method: 'POST',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Opens the human approval gate for a finished video version: the client gets a review link by e-mail (it is never returned to you). Use get_video to find the version id.',
    inputSchema: {
      type: 'object',
      properties: {
        versionId: id('The video version to review'),
        clientEmail: { type: 'string', format: 'email', maxLength: 254, description: 'Who reviews it (gets the link by e-mail)' },
        message: { type: 'string', maxLength: 2000, description: 'A note for the client' },
        dueAt: { type: 'string', format: 'date-time', description: 'When a decision is needed (ISO 8601)' },
      },
      required: ['versionId', 'clientEmail'],
      additionalProperties: false,
    },
    path: (a) => `/versions/${a.versionId}/approvals`,
    body: (a) => ({ clientEmail: a.clientEmail, message: a.message, dueAt: a.dueAt }),
  },
  {
    name: 'list_accounts', title: 'List social accounts', annotations: read, action: 'account.read',
    description: 'Connected social accounts (YouTube, Instagram, Facebook, Threads) and their status, optionally for one client. schedule_post needs an account id from here.',
    inputSchema: { type: 'object', properties: { clientId: id('Only this client\'s accounts') }, additionalProperties: false },
    path: (a) => `/social-accounts${q({ clientId: a.clientId })}`,
  },
  {
    name: 'list_posts', title: 'List posts', annotations: read, action: 'post.read',
    description: 'Scheduled, published and failed posts: for one video or project, or the most recent in the workspace.',
    inputSchema: { type: 'object', properties: { projectId: id('Only this project'), videoId: id('Only this video') }, additionalProperties: false },
    path: (a) => `/posts${q({ projectId: a.projectId, videoId: a.videoId })}`,
  },
  {
    name: 'schedule_post', title: 'Schedule an approved video', action: 'post.schedule', method: 'POST',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Schedules an APPROVED video version to one social account at a future time. Refused unless that exact version was approved (and re-checked at upload). Confirm the platform, time and caption with the person before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        versionId: id('The approved video version'),
        accountId: id('The social account (list_accounts)'),
        publishAt: { type: 'string', format: 'date-time', description: 'When to post (ISO 8601, in the future)' },
        title: { type: 'string', maxLength: 255, description: 'Title (YouTube)' },
        caption: { type: 'string', maxLength: 5000, description: 'Caption / description' },
        hashtags: { type: 'array', items: { type: 'string', maxLength: 61 }, maxItems: 30, description: 'Hashtags, with or without #' },
      },
      required: ['versionId', 'accountId', 'publishAt'],
      additionalProperties: false,
    },
    path: (a) => `/versions/${a.versionId}/posts`,
    body: (a) => ({ targets: [{ accountId: a.accountId, publishAt: a.publishAt, ...(a.title ? { title: a.title } : {}), caption: a.caption ?? '', hashtags: a.hashtags ?? [] }] }),
  },
  {
    name: 'cancel_scheduled_post', title: 'Cancel a scheduled post', action: 'post.cancel', method: 'DELETE',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description: 'Cancels a post that has not started uploading. Published posts are not deleted from the platform.',
    inputSchema: { type: 'object', properties: { postId: id('The post (list_posts)') }, required: ['postId'], additionalProperties: false },
    path: (a) => `/posts/${a.postId}`,
  },
  {
    name: 'regenerate_scene', title: 'Regenerate a storyboard scene', action: 'scene.regenerate', method: 'POST',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Rewrites one storyboard scene with optional guidance (uses AI budget). Returns the new storyboard version.',
    inputSchema: {
      type: 'object',
      properties: { sceneId: id('The scene'), guidance: { type: 'string', maxLength: 500, description: 'What to change, e.g. "show the product closer"' } },
      required: ['sceneId'],
      additionalProperties: false,
    },
    path: (a) => `/scenes/${a.sceneId}/regenerate`,
    body: (a) => (a.guidance ? { guidance: a.guidance } : {}),
  },
];

/** Extra rules a schema cannot say on its own. */
const EXTRA: Record<string, (a: Args) => string | null> = {
  start_run: (a) => (!a.projectId === !a.videoId ? 'give exactly one of "projectId" or "videoId"' : null),
  estimate_run: (a) => (a.projectId && a.videoId ? 'give "projectId" or "videoId", not both' : null),
  schedule_post: (a) => (Date.parse(String(a.publishAt)) <= Date.now() + 60_000 ? '"publishAt" must be in the future (at least a minute from now)' : null),
};

type Prop = { type?: string; format?: string; enum?: string[]; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; maxItems?: number; items?: { enum?: string[]; maxLength?: number } };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validates arguments against the tool's schema subset (uuid strings, bounded strings, enums, integers, enum lists). */
export function checkArgs(tool: ToolDef, args: unknown): { ok: true; args: Args } | { ok: false; message: string } {
  if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) return { ok: false, message: 'arguments must be an object' };
  const a = (args ?? {}) as Record<string, unknown>;
  const props = tool.inputSchema.properties as Record<string, Prop>;
  for (const k of Object.keys(a)) if (!(k in props)) return { ok: false, message: `unknown argument "${k}"` };
  for (const k of tool.inputSchema.required ?? []) if (a[k] === undefined || a[k] === null || a[k] === '') return { ok: false, message: `"${k}" is required` };
  const out: Args = {};
  for (const [k, p] of Object.entries(props)) {
    const v = a[k];
    if (v === undefined || v === null || v === '') continue;
    if (p.type === 'string') {
      if (typeof v !== 'string') return { ok: false, message: `"${k}" must be a string` };
      if (p.format === 'uuid') {
        if (!UUID.test(v)) return { ok: false, message: `"${k}" must be a UUID` };
        out[k] = v;
        continue;
      }
      if (p.format === 'date-time' && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) || Number.isNaN(Date.parse(v)))) return { ok: false, message: `"${k}" must be an ISO 8601 date-time, e.g. 2026-12-24T09:30:00Z` };
      if (p.format === 'email' && !EMAIL.test(v.trim())) return { ok: false, message: `"${k}" must be an e-mail address` };
      if (p.enum && !p.enum.includes(v)) return { ok: false, message: `"${k}" must be one of: ${p.enum.join(', ')}` };
      const t = v.trim();
      if ((p.minLength !== undefined && t.length < p.minLength) || (p.maxLength !== undefined && t.length > p.maxLength)) return { ok: false, message: `"${k}" must be ${p.minLength ?? 0} to ${p.maxLength} characters` };
      out[k] = t;
    } else if (p.type === 'integer') {
      if (typeof v !== 'number' || !Number.isInteger(v) || (p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum)) return { ok: false, message: `"${k}" must be a whole number from ${p.minimum} to ${p.maximum}` };
      out[k] = v;
    } else if (p.type === 'array') {
      const allowed = p.items?.enum;
      const okItem = (x: unknown) => typeof x === 'string' && (allowed ? allowed.includes(x) : x.trim().length > 0 && x.length <= (p.items?.maxLength ?? 200));
      if (!Array.isArray(v) || v.length > (p.maxItems ?? 50) || !v.every(okItem)) return { ok: false, message: allowed ? `"${k}" must be a list of: ${allowed.join(', ')}` : `"${k}" must be a list of short texts` };
      out[k] = [...new Set(v)];
    } else {
      return { ok: false, message: `unsupported argument "${k}"` };
    }
  }
  const extra = EXTRA[tool.name]?.(out);
  if (extra) return { ok: false, message: extra };
  return { ok: true, args: out };
}

/**
 * docs/29 §5.5 projection: one definition per tool, its scope and read-only hint taken from the policy action.
 * A tool whose action keys may never use (a human gate) cannot be defined: loading fails.
 */
export const TOOLS: ToolDef[] = DEFS.map((t) => {
  const scope = scopeFor(t.action);
  if (!scope) throw new Error(`MCP tool ${t.name} uses ${t.action}, which apps may never call`);
  const base = annotationsFor(t.action);
  // docs/29 §6.3: every write tool takes an idempotencyKey; a retry with the same key returns the first answer.
  const props = t.inputSchema.properties;
  if (ACTIONS[t.action].effect !== 'read') props.idempotencyKey = { type: 'string', minLength: 8, maxLength: 128, description: 'Any unique string per intended action (e.g. a UUID). Retrying with the same key returns the first result instead of doing the work twice.' };
  return { ...t, scope, annotations: { ...t.annotations, readOnlyHint: base.readOnlyHint, ...(ACTIONS[t.action].effect === 'read' ? { destructiveHint: false } : {}) } };
});
