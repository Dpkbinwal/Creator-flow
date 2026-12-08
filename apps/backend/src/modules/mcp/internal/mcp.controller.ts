import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { config } from '../../../platform/config';
import { RedisService } from '../../../platform/platform.module';
import { buildInfo } from '../../../platform/production';
import { Act, type AuthContext, Policy } from '../../auth/public';
import { checkArgs, TOOLS, type ToolDef } from './tools';
import { continueTrace, currentTraceparent } from '../../../platform/trace';

/** Protocol revisions this server speaks (stateless Streamable HTTP, JSON responses). Newest first. */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_RESULT_CHARS = 60_000;
/** docs/29 §6.3: a write tool called again with the same idempotencyKey returns the first answer for this long. */
const IDEMPOTENCY_TTL_S = 24 * 3600;
/** How long a task (a run) stays readable through tasks/get, and how often clients should poll. */
const TASK_TTL_MS = 7 * 24 * 3600_000;
const TASK_POLL_MS = 5000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RpcRequest { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
type RpcResponse = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };
type RunView = { id: string; status: string; gateReason?: string | null; createdAt?: string; startedAt?: string; finishedAt?: string | null; steps?: { node: string; status: string; errorMessage?: string | null; attempt?: number; gateReason?: string | null }[] };

const ok = (id: RpcRequest['id'], result: unknown): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, result });
const fail = (id: RpcRequest['id'], code: number, message: string, data?: unknown): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } });

/** MCP task status for a workflow run (the durable run IS the task: no second state machine). */
function taskOf(run: RunView) {
  const status = run.status === 'completed' ? 'completed' : run.status === 'failed' ? 'failed' : run.status === 'cancelled' ? 'cancelled' : run.status === 'waiting' ? 'input_required' : 'working';
  const failed = run.steps?.find((s) => s.status === 'failed');
  const statusMessage = status === 'input_required'
    ? `Waiting for a person: ${run.gateReason ?? 'a decision'}. Open the run in CreatorFlow to continue.`
    : status === 'failed' ? `Failed at ${failed?.node ?? 'a step'}: ${failed?.errorMessage ?? 'see the run'}`
    : status === 'working' ? `Running (${run.steps?.filter((s) => s.status === 'succeeded').length ?? 0}/${run.steps?.filter((s) => s.status !== 'disabled').length ?? 0} steps done)`
    : status === 'completed' ? 'The video is made. It still needs human approval before anything is published.' : 'Stopped.';
  const created = run.startedAt ?? run.createdAt ?? new Date().toISOString();
  return { taskId: run.id, status, statusMessage, createdAt: created, lastUpdatedAt: run.finishedAt ?? new Date().toISOString(), ttl: TASK_TTL_MS, pollInterval: TASK_POLL_MS };
}
const terminal = (s: string) => s === 'completed' || s === 'failed' || s === 'cancelled';
const runShape = (r: RunView) => ({ id: r.id, status: r.status, gateReason: r.gateReason ?? null, createdAt: r.createdAt, steps: (r.steps ?? []).map((s) => ({ node: s.node, status: s.status, attempt: s.attempt, error: s.errorMessage ?? null })) });

/**
 * The CreatorFlow MCP server (docs/29 §6.3), v3: read tools; estimate / create_project / start_run / choose_niche /
 * review / scheduling tools for keys and apps holding the write / spend / publish scopes; long-running work as MCP
 * tasks backed by the workflow run (tasks/get, tasks/result); write tools take an idempotencyKey. Stateless
 * Streamable HTTP: every POST is a complete JSON-RPC exchange answered as application/json, so it scales across API
 * replicas with no sticky sessions. Approval and publish decisions are never exposed (an agent cannot approve its own work).
 */
@Controller('mcp')
export class McpController {
  constructor(private readonly redis: RedisService) {}

  @Get()
  @Act('mcp.connect')
  stream(@Res() res: Response) {
    // No server → client stream in this stateless server.
    res.status(405).set('Allow', 'POST').json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Send JSON-RPC messages with POST.' } });
  }

  @Post()
  @HttpCode(200)
  @Act('mcp.connect')
  async rpc(@Req() req: Request, @Res() res: Response, @Body() body: unknown) {
    const batch = Array.isArray(body);
    const msgs = (batch ? body : [body]) as RpcRequest[];
    if (!msgs.length) return res.status(400).json(fail(null, -32600, 'Empty batch'));
    const out: RpcResponse[] = [];
    for (const m of msgs) {
      if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') { out.push(fail(m?.id, -32600, 'Invalid JSON-RPC request')); continue; }
      const notification = m.id === undefined;
      const r = await this.handle(req, m);
      if (!notification && r) out.push(r);
    }
    if (!out.length) return res.status(202).end(); // only notifications / responses were sent
    return res.json(batch ? out : out[0]);
  }

  private async handle(req: Request, m: RpcRequest): Promise<RpcResponse | null> {
    switch (m.method) {
      case 'initialize': {
        const asked = String(m.params?.protocolVersion ?? '');
        return ok(m.id, {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: { listChanged: false }, tasks: { requests: { tools: { call: {} } } } },
          serverInfo: { name: 'creatorflow', title: 'CreatorFlow', version: buildInfo().version },
          instructions: 'CreatorFlow makes short videos for agencies. Use list_clients / list_projects to find work, get_run_status to see where a video pipeline is, get_video for review state and get_analytics for results and get_playbook for what has worked for a client; list_opportunities gives ranked, cited ideas found in each client’s own sources. estimate_run shows the cost of a run; create_project and start_run (keys with the write / spend scopes) start new work. start_run can run as a task: poll tasks/get with the run id. Pass an idempotencyKey to write tools so a retry never does the work twice. Approving and publishing always stay with people.',
        });
      }
      case 'ping':
        return ok(m.id, {});
      case 'tools/list':
        return ok(m.id, {
          tools: this.usable(req).map(({ name, title, description, inputSchema, annotations, task }) => ({ name, title, description, inputSchema, annotations, ...(task ? { execution: { taskSupport: 'optional' } } : {}) })),
        });
      case 'tools/call':
        return this.call(req, m);
      case 'tasks/get':
      case 'tasks/result':
        return this.task(req, m);
      default:
        if (String(m.method).startsWith('notifications/')) return null;
        return fail(m.id, -32601, `Method not found: ${m.method}`);
    }
  }

  /** Tools this caller may use under the policy (scopes and role); the route behind each tool asserts the same action. */
  private usable(req: Request) {
    const auth = (req as Request & { auth?: AuthContext }).auth;
    return auth ? TOOLS.filter((t) => Policy.allows(auth, t.action)) : [];
  }

  /** The same server, the caller's own credentials: guards, scopes, roles and tenant filters all apply. */
  private async rest(req: Request, method: string, path: string, body?: unknown): Promise<{ status: number; payload: unknown }> {
    const base = `http://127.0.0.1:${req.socket.localPort}${req.originalUrl.replace(/\/mcp(\?.*)?$/, '')}`;
    const headers: Record<string, string> = { accept: 'application/json', 'x-forwarded-for': req.ip ?? '' };
    if (req.headers.authorization) headers.authorization = req.headers.authorization;
    if (req.headers.cookie) headers.cookie = req.headers.cookie;
    const csrf = req.header('x-csrf-token');
    if (csrf) headers['x-csrf-token'] = csrf; // a signed-in browser session calling a write tool
    if (method !== 'GET') headers['content-type'] = 'application/json';
    const tp = currentTraceparent();
    if (tp) headers.traceparent = tp; // docs/29 §4.4: the route's span is a child of this tool call
    const r = await fetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    return { status: r.status, payload: await r.json().catch(() => null) };
  }

  private idemKey(req: Request, tool: ToolDef, key: string) {
    const auth = (req as Request & { auth?: AuthContext }).auth;
    const who = auth?.apiKeyId ?? auth?.userId ?? 'anon';
    return [config.QUEUE_PREFIX, 'mcp', 'idem', auth?.workspaceId ?? '-', who, tool.name, key].join(':');
  }

  private async call(req: Request, m: RpcRequest): Promise<RpcResponse> {
    continueTrace((m.params as { _meta?: { traceparent?: unknown } } | undefined)?._meta?.traceparent);
    const tool = this.usable(req).find((t) => t.name === m.params?.name);
    if (!tool) return fail(m.id, -32602, `Unknown tool: ${String(m.params?.name)}`);
    const v = checkArgs(tool, m.params?.arguments);
    if (!v.ok) return fail(m.id, -32602, `Invalid arguments for ${tool.name}: ${v.message}`);
    const { idempotencyKey, ...args } = v.args as Record<string, unknown> & { idempotencyKey?: string };
    const asTask = !!tool.task && !!m.params?.task && typeof m.params.task === 'object';

    // docs/29 §6.3: a retried write with the same key returns the first answer (and never runs twice at once).
    const idem = idempotencyKey ? this.idemKey(req, tool, idempotencyKey) : null;
    if (idem) {
      const claimed = await this.redis.set(idem, 'pending', 'EX', 120, 'NX').catch(() => 'OK');
      if (claimed !== 'OK') {
        const prev = await this.redis.get(idem).catch(() => null);
        if (!prev || prev === 'pending') return ok(m.id, { isError: true, content: [{ type: 'text', text: 'IN_PROGRESS: a call with this idempotencyKey is still running; retry in a few seconds.' }] });
        const cached = JSON.parse(prev) as { result: unknown; runId?: string };
        return ok(m.id, asTask && cached.runId ? await this.taskResult(req, cached.runId) : cached.result);
      }
    }
    const release = () => (idem ? this.redis.del(idem).catch(() => 0) : 0);

    let status = 0;
    let payload: unknown;
    try {
      ({ status, payload } = await this.rest(req, tool.method ?? 'GET', tool.path(args), tool.body ? tool.body(args) : undefined));
    } catch (e) {
      await release();
      return ok(m.id, { isError: true, content: [{ type: 'text', text: `CreatorFlow did not answer: ${(e as Error).message}` }] });
    }
    if (status >= 400) {
      await release(); // a refused call may be retried with the same key once fixed
      const err = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
      // Field-level problems go back too, so the model can fix its arguments and retry.
      const issues = Array.isArray(err?.details) ? (err!.details as { path?: unknown[]; message?: string }[]).map((d) => `${(d.path ?? []).join('.') || 'input'}: ${d.message ?? 'invalid'}`).slice(0, 10) : [];
      return ok(m.id, { isError: true, content: [{ type: 'text', text: `${err?.code ?? `HTTP ${status}`}: ${err?.message ?? 'request failed'}${issues.length ? `\n- ${issues.join('\n- ')}` : ''}` }] });
    }
    const data = tool.shape ? tool.shape(payload) : payload;
    let text = JSON.stringify(data);
    if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}… (truncated; ask for one item by id for the rest)`;
    const result = { content: [{ type: 'text', text }], structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? data : { items: data } };
    const runId = tool.task?.(payload) ?? undefined;
    if (idem) await this.redis.set(idem, JSON.stringify({ result, runId }), 'EX', IDEMPOTENCY_TTL_S).catch(() => {});
    if (asTask && runId) return ok(m.id, await this.taskResult(req, runId));
    return ok(m.id, result);
  }

  /** CreateTaskResult for a run just started (or found again through its idempotencyKey). */
  private async taskResult(req: Request, runId: string) {
    const r = await this.rest(req, 'GET', `/runs/${runId}`).catch(() => null);
    const run = r && r.status < 400 ? (r.payload as RunView) : { id: runId, status: 'running' };
    return { task: taskOf(run) };
  }

  /** tasks/get: the run's state as a task. tasks/result: the finished run (or "not finished yet"). */
  private async task(req: Request, m: RpcRequest): Promise<RpcResponse> {
    const taskId = String(m.params?.taskId ?? '');
    if (!UUID.test(taskId)) return fail(m.id, -32602, 'taskId must be a run id (UUID)');
    // Reading a task needs the same right as reading a run, checked by the route behind it.
    const r = await this.rest(req, 'GET', `/runs/${taskId}`).catch(() => null);
    if (!r || r.status >= 400) return fail(m.id, -32602, `Unknown task: ${taskId}`);
    const run = r.payload as RunView;
    const task = taskOf(run);
    if (m.method === 'tasks/get') return ok(m.id, task);
    if (!terminal(run.status)) return fail(m.id, -32002, `Task ${taskId} is not finished (${task.status}). Poll tasks/get until it is completed, failed or cancelled.`, { status: task.status });
    const data = runShape(run);
    return ok(m.id, { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: run.status !== 'completed', _meta: { 'io.modelcontextprotocol/related-task': { taskId } } });
  }
}
