// MCP tools (docs/29 §6.3, v1 = read tools). Each tool maps to an existing REST route, called on this same server
// with the caller's own credentials, so every guard, scope, role and tenant rule applies unchanged and no business
// logic is duplicated here. Arguments are validated before they become a path (UUIDs only), so a tool can never
// reach any route except its own.

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  /** The REST path (relative to /api/v1) for validated arguments. */
  path(args: Record<string, string | undefined>): string;
  /** Optional trimming of the REST answer, to keep tool results small and to the point. */
  shape?: (body: unknown) => unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (description: string) => ({ type: 'string', format: 'uuid', description });
const read = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const q = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString();
  return s ? `?${s}` : '';
};

export const TOOLS: ToolDef[] = [
  {
    name: 'list_clients', title: 'List clients', annotations: read,
    description: 'The clients (brands) in this CreatorFlow workspace, with their default platforms.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    path: () => '/clients',
  },
  {
    name: 'list_projects', title: 'List projects', annotations: read,
    description: 'Projects (content streams) in the workspace, newest first. Optionally only one client\'s.',
    inputSchema: { type: 'object', properties: { clientId: id('Only projects of this client') }, additionalProperties: false },
    path: (a) => `/projects${q({ clientId: a.clientId })}`,
  },
  {
    name: 'get_project', title: 'Get a project', annotations: read,
    description: 'One project: client, settings, video mode and recent activity.',
    inputSchema: { type: 'object', properties: { projectId: id('The project') }, required: ['projectId'], additionalProperties: false },
    path: (a) => `/projects/${a.projectId}`,
  },
  {
    name: 'list_videos', title: 'List videos', annotations: read,
    description: 'Videos of one project (with status, schedule slot and latest version), or the planned videos across the workspace when no project is given.',
    inputSchema: { type: 'object', properties: { projectId: id('Only videos of this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/videos` : '/videos'),
  },
  {
    name: 'get_video', title: 'Get a video', annotations: read,
    description: 'One video: topic, status, versions, QC and review state.',
    inputSchema: { type: 'object', properties: { videoId: id('The video') }, required: ['videoId'], additionalProperties: false },
    path: (a) => `/videos/${a.videoId}`,
  },
  {
    name: 'list_runs', title: 'List pipeline runs', annotations: read,
    description: 'Pipeline runs (newest first), for one project or the whole workspace.',
    inputSchema: { type: 'object', properties: { projectId: id('Only runs of this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/runs` : '/runs'),
  },
  {
    name: 'get_run_status', title: 'Get run status', annotations: read,
    description: 'Where a pipeline run is: overall status, why it waits (gate), and each step with its status and error.',
    inputSchema: { type: 'object', properties: { runId: id('The run') }, required: ['runId'], additionalProperties: false },
    path: (a) => `/runs/${a.runId}`,
    shape: (b) => {
      const r = b as { id: string; status: string; gateReason?: string | null; createdAt?: string; steps?: { node: string; status: string; errorMessage?: string | null; attempt?: number }[] };
      return { id: r.id, status: r.status, gateReason: r.gateReason ?? null, createdAt: r.createdAt, steps: (r.steps ?? []).map((s) => ({ node: s.node, status: s.status, attempt: s.attempt, error: s.errorMessage ?? null })) };
    },
  },
  {
    name: 'get_analytics', title: 'Get analytics', annotations: read,
    description: 'Views, likes, comments, shares and engagement: for one project, or the workspace summary.',
    inputSchema: { type: 'object', properties: { projectId: id('Only this project') }, additionalProperties: false },
    path: (a) => (a.projectId ? `/projects/${a.projectId}/analytics` : '/analytics/summary'),
  },
];

/** Validates arguments against the tool's schema (only optional/required UUID strings exist in v1). */
export function checkArgs(tool: ToolDef, args: unknown): { ok: true; args: Record<string, string | undefined> } | { ok: false; message: string } {
  const a = (args ?? {}) as Record<string, unknown>;
  if (typeof a !== 'object' || Array.isArray(a)) return { ok: false, message: 'arguments must be an object' };
  const props = tool.inputSchema.properties;
  for (const k of Object.keys(a)) if (!(k in props)) return { ok: false, message: `unknown argument "${k}"` };
  for (const k of tool.inputSchema.required ?? []) if (a[k] === undefined) return { ok: false, message: `"${k}" is required` };
  const out: Record<string, string | undefined> = {};
  for (const k of Object.keys(props)) {
    const v = a[k];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' || !UUID.test(v)) return { ok: false, message: `"${k}" must be a UUID` };
    out[k] = v;
  }
  return { ok: true, args: out };
}
