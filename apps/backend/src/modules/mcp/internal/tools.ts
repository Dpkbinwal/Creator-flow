// MCP tools (docs/29 §6.3; v1 read tools, v2 adds estimate_run / create_project / start_run). Each tool maps to an
// existing REST route, called on this same server with the caller's own credentials, so every guard, scope, role,
// plan limit and tenant rule applies unchanged and no business logic is duplicated here. Arguments are validated
// against the tool's schema before they become a path or body, so a tool can never reach any route except its own.
// There is deliberately no approve, publish or delete tool: an agent cannot approve or ship its own work.

export type Args = Record<string, unknown>;

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  /** The API-key scope the underlying route needs (tools/list hides tools the key cannot use; the route still checks). */
  scope: 'read' | 'write' | 'spend';
  /** HTTP method of the underlying route (default GET). */
  method?: 'GET' | 'POST';
  /** The REST path (relative to /api/v1) for validated arguments. */
  path(args: Args): string;
  /** JSON body for POST tools. */
  body?: (args: Args) => Record<string, unknown>;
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

export const TOOLS: ToolDef[] = [
  {
    name: 'list_clients', title: 'List clients', annotations: read, scope: 'read',
    description: 'The clients (brands) in this CreatorFlow workspace, with their default platforms.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    path: () => '/clients',
  },
  {
    name: 'list_projects', title: 'List projects', annotations: read, scope: 'read',
    description: "Projects (content streams) in the workspace, newest first. Optionally only one client's.",
    inputSchema: { type: 'object', properties: { clientId: id('Only projects of this client') }, additionalProperties: false },
    path: (a) => `/projects${q({ clientId: a.clientId })}`,
  },
  {
    name: 'get_project', title: 'Get a project', annotations: read, scope: 'read',
    description: 'One project: client, settings, video mode and recent activity.',
    inputSchema: { type: 'object', properties: { projectId: id('The project') }, required: ['projectId'], additionalProperties: false },
    path: (a) => `/projects/${a.projectId}`,
  },
  {
    name: 'list_videos', title: 'List videos', annotations: read, scope: 'read',
    description: 'Videos of one project (with status, schedule slot and latest version), or the planned videos across the workspace when no project is given.',
    inputSchema: { type: 'object', properties: { projectId: id('Only videos of this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/videos` : '/videos'),
  },
  {
    name: 'get_video', title: 'Get a video', annotations: read, scope: 'read',
    description: 'One video: topic, status, versions, QC and review state.',
    inputSchema: { type: 'object', properties: { videoId: id('The video') }, required: ['videoId'], additionalProperties: false },
    path: (a) => `/videos/${a.videoId}`,
  },
  {
    name: 'list_runs', title: 'List pipeline runs', annotations: read, scope: 'read',
    description: 'Pipeline runs (newest first), for one project or the whole workspace.',
    inputSchema: { type: 'object', properties: { projectId: id('Only runs of this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/runs` : '/runs'),
  },
  {
    name: 'get_run_status', title: 'Get run status', annotations: read, scope: 'read',
    description: 'Where a pipeline run is: overall status, why it waits (gate), and each step with its status and error.',
    inputSchema: { type: 'object', properties: { runId: id('The run') }, required: ['runId'], additionalProperties: false },
    path: (a) => `/runs/${a.runId}`,
    shape: (b) => {
      const r = b as { id: string; status: string; gateReason?: string | null; createdAt?: string; steps?: { node: string; status: string; errorMessage?: string | null; attempt?: number }[] };
      return { id: r.id, status: r.status, gateReason: r.gateReason ?? null, createdAt: r.createdAt, steps: (r.steps ?? []).map((s) => ({ node: s.node, status: s.status, attempt: s.attempt, error: s.errorMessage ?? null })) };
    },
  },
  {
    name: 'get_analytics', title: 'Get analytics', annotations: read, scope: 'read',
    description: 'Views, likes, comments, shares and engagement: for one project, or the workspace summary.',
    inputSchema: { type: 'object', properties: { projectId: id('Only this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/analytics` : '/analytics/summary'),
  },
  {
    name: 'estimate_run', title: 'Estimate a run', annotations: read, scope: 'read',
    description: 'What a pipeline run would cost before starting it: AI spend per step and whether the plan and budget allow it. Give a project or a video.',
    inputSchema: {
      type: 'object',
      properties: { projectId: id('Estimate for this project'), videoId: id('Estimate for this planned video'), templateKey: TEMPLATE, videoMode: MODE },
      additionalProperties: false,
    },
    path: (a) => `/runs/estimate${q({ projectId: a.projectId, videoId: a.videoId, templateKey: a.templateKey, videoMode: a.videoMode })}`,
  },
  {
    name: 'create_project', title: 'Create a project', scope: 'write', method: 'POST',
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
      },
      required: ['clientId', 'title'],
      additionalProperties: false,
    },
    path: () => '/projects',
    body: (a) => a,
  },
  {
    name: 'start_run', title: 'Start a pipeline run', scope: 'spend', method: 'POST',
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
      return { runId: r.id ?? r.runId, status: r.status ?? 'running', next: 'Poll get_run_status with this runId. The video needs human approval before it is published.' };
    },
  },
];

/** Extra rules a schema cannot say on its own. */
const EXTRA: Record<string, (a: Args) => string | null> = {
  start_run: (a) => (!a.projectId === !a.videoId ? 'give exactly one of "projectId" or "videoId"' : null),
  estimate_run: (a) => (a.projectId && a.videoId ? 'give "projectId" or "videoId", not both' : null),
};

type Prop = { type?: string; format?: string; enum?: string[]; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; maxItems?: number; items?: { enum?: string[] } };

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
      if (p.enum && !p.enum.includes(v)) return { ok: false, message: `"${k}" must be one of: ${p.enum.join(', ')}` };
      const t = v.trim();
      if ((p.minLength !== undefined && t.length < p.minLength) || (p.maxLength !== undefined && t.length > p.maxLength)) return { ok: false, message: `"${k}" must be ${p.minLength ?? 0} to ${p.maxLength} characters` };
      out[k] = t;
    } else if (p.type === 'integer') {
      if (typeof v !== 'number' || !Number.isInteger(v) || (p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum)) return { ok: false, message: `"${k}" must be a whole number from ${p.minimum} to ${p.maximum}` };
      out[k] = v;
    } else if (p.type === 'array') {
      const allowed = p.items?.enum ?? [];
      if (!Array.isArray(v) || v.length > (p.maxItems ?? 50) || !v.every((x) => typeof x === 'string' && allowed.includes(x))) return { ok: false, message: `"${k}" must be a list of: ${allowed.join(', ')}` };
      out[k] = [...new Set(v)];
    } else {
      return { ok: false, message: `unsupported argument "${k}"` };
    }
  }
  const extra = EXTRA[tool.name]?.(out);
  if (extra) return { ok: false, message: extra };
  return { ok: true, args: out };
}
