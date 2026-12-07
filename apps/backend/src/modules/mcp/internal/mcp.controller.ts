import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { buildInfo } from '../../../platform/production';
import { ApiKeyAllowed } from '../../auth/public';
import { checkArgs, TOOLS } from './tools';

/** Protocol revisions this server speaks (stateless Streamable HTTP, JSON responses). Newest first. */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_RESULT_CHARS = 60_000;

interface RpcRequest { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
type RpcResponse = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };

const ok = (id: RpcRequest['id'], result: unknown): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, result });
const fail = (id: RpcRequest['id'], code: number, message: string, data?: unknown): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } });

/**
 * The CreatorFlow MCP server, v2 (docs/29 §6.3): read tools, plus estimate / create_project / start_run for keys holding
 * the write / spend scopes; the endpoint itself needs an API key with the `read` scope
 * (`Authorization: Bearer cfk_…`). Stateless Streamable HTTP: every POST is a complete JSON-RPC exchange answered as
 * application/json, so it scales across API replicas with no sticky sessions; there is no server-initiated stream.
 * OAuth and long-running task handles come in v3. Approval and publish decisions are never exposed (an agent cannot approve its own work).
 */
@Controller('mcp')
export class McpController {
  @Get()
  @ApiKeyAllowed('read')
  stream(@Res() res: Response) {
    // No server → client stream in this stateless server.
    res.status(405).set('Allow', 'POST').json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Send JSON-RPC messages with POST.' } });
  }

  @Post()
  @HttpCode(200)
  @ApiKeyAllowed('read')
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
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'creatorflow', title: 'CreatorFlow', version: buildInfo().version },
          instructions: 'CreatorFlow makes short videos for agencies. Use list_clients / list_projects to find work, get_run_status to see where a video pipeline is, get_video for review state and get_analytics for results and get_playbook for what has worked for a client; list_opportunities gives ranked, cited ideas found in each client’s own sources. estimate_run shows the cost of a run; create_project and start_run (keys with the write / spend scopes) start new work. Approving and publishing always stay with people.',
        });
      }
      case 'ping':
        return ok(m.id, {});
      case 'tools/list':
        return ok(m.id, { tools: this.usable(req).map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) });
      case 'tools/call':
        return this.call(req, m);
      default:
        if (String(m.method).startsWith('notifications/')) return null;
        return fail(m.id, -32601, `Method not found: ${m.method}`);
    }
  }

  /** Tools this caller can use: an API key sees only tools within its scopes; a session sees all (routes still check). */
  private usable(req: Request) {
    const scopes = (req as Request & { auth?: { actorKind?: string; scopes?: string[] } }).auth;
    return scopes?.actorKind === 'api_key' || scopes?.actorKind === 'oauth' ? TOOLS.filter((t) => scopes.scopes?.includes(t.scope)) : TOOLS;
  }

  private async call(req: Request, m: RpcRequest): Promise<RpcResponse> {
    const tool = this.usable(req).find((t) => t.name === m.params?.name);
    if (!tool) return fail(m.id, -32602, `Unknown tool: ${String(m.params?.name)}`);
    const v = checkArgs(tool, m.params?.arguments);
    if (!v.ok) return fail(m.id, -32602, `Invalid arguments for ${tool.name}: ${v.message}`);
    // The same server, the caller's own credentials: guards, scopes, roles and tenant filters all apply.
    const base = `http://127.0.0.1:${req.socket.localPort}${req.originalUrl.replace(/\/mcp(\?.*)?$/, '')}`;
    const headers: Record<string, string> = { accept: 'application/json', 'x-forwarded-for': req.ip ?? '' };
    if (req.headers.authorization) headers.authorization = req.headers.authorization;
    if (req.headers.cookie) headers.cookie = req.headers.cookie;
    const csrf = req.header('x-csrf-token');
    if (csrf) headers['x-csrf-token'] = csrf; // a signed-in browser session calling a write tool
    const method = tool.method ?? 'GET';
    if (method !== 'GET') headers['content-type'] = 'application/json';
    let status = 0;
    let payload: unknown;
    try {
      const r = await fetch(`${base}${tool.path(v.args)}`, { method, headers, body: tool.body ? JSON.stringify(tool.body(v.args)) : undefined, signal: AbortSignal.timeout(30_000) });
      status = r.status;
      payload = await r.json().catch(() => null);
    } catch (e) {
      return ok(m.id, { isError: true, content: [{ type: 'text', text: `CreatorFlow did not answer: ${(e as Error).message}` }] });
    }
    if (status >= 400) {
      const err = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
      // Field-level problems go back too, so the model can fix its arguments and retry.
      const issues = Array.isArray(err?.details) ? (err!.details as { path?: unknown[]; message?: string }[]).map((d) => `${(d.path ?? []).join('.') || 'input'}: ${d.message ?? 'invalid'}`).slice(0, 10) : [];
      return ok(m.id, { isError: true, content: [{ type: 'text', text: `${err?.code ?? `HTTP ${status}`}: ${err?.message ?? 'request failed'}${issues.length ? `\n- ${issues.join('\n- ')}` : ''}` }] });
    }
    const data = tool.shape ? tool.shape(payload) : payload;
    let text = JSON.stringify(data);
    if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}… (truncated; ask for one item by id for the rest)`;
    return ok(m.id, { content: [{ type: 'text', text }], structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? data : { items: data } });
  }
}
