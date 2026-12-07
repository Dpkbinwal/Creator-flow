/**
 * docs/29 §6.3 MCP server v1: stateless JSON-RPC over POST /api/v1/mcp with an API key (read scope). initialize,
 * tools/list, tools/call (tenant-scoped through the same REST guards), argument validation, errors as tool results,
 * notifications answered with 202, batches, and no approve tool.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import type { AddressInfo } from 'net';
import { createHash, randomBytes } from 'crypto';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';

let app: INestApplication;
let prisma: PrismaClient;
let base = '';
jest.setTimeout(120_000);

async function keyFor(scopes: string[]) {
  const ws = await prisma.workspace.create({ data: { name: `MCP ${randomBytes(3).toString('hex')}`, defaultVideoMode: 'cheap' } });
  const u = await prisma.user.create({ data: { email: `mcp-${Date.now()}-${randomBytes(3).toString('hex')}@test.local`, name: 'M', passwordHash: 'x', emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role: 'admin' } });
  const key = `cfk_${randomBytes(32).toString('base64url')}`;
  await prisma.apiKey.create({ data: { workspaceId: ws.id, createdBy: u.id, name: 'mcp test', prefix: key.slice(0, 12), tokenHash: createHash('sha256').update(key).digest('hex'), scopes } });
  return { key, workspaceId: ws.id };
}
const rpc = async (key: string, body: unknown) => {
  const r = await fetch(`${base}/api/v1/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  return { status: r.status, body: r.status === 202 ? null : await r.json() };
};
const call = (key: string, name: string, args: object = {}, id = 1) => rpc(key, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

it('initialize negotiates the protocol version; notifications get 202; ping answers', async () => {
  const { key } = await keyFor(['read']);
  const init = await rpc(key, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  expect(init.status).toBe(200);
  expect(init.body.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'creatorflow' } });
  const newer = await rpc(key, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
  expect(newer.body.result.protocolVersion).toBe('2025-11-25');
  expect((await rpc(key, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  expect((await rpc(key, { jsonrpc: '2.0', id: 3, method: 'ping' })).body).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
  expect((await rpc(key, { jsonrpc: '2.0', id: 4, method: 'resources/list' })).body.error.code).toBe(-32601);
});

it('tools/list: read-only tools with schemas, and no approve or publish tool', async () => {
  const { key } = await keyFor(['read']);
  const tools = (await rpc(key, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools as { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean } }[];
  expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['list_clients', 'list_projects', 'get_project', 'list_videos', 'get_video', 'list_runs', 'get_run_status', 'get_analytics']));
  expect(tools.every((t) => t.inputSchema.type === 'object' && t.annotations.readOnlyHint)).toBe(true);
  expect(tools.some((t) => /approve|publish|delete/.test(t.name))).toBe(false);
});

it('tools/call reads only the key\'s own workspace, through the normal guards', async () => {
  const a = await keyFor(['read']);
  const b = await keyFor(['read']);
  const clientA = await prisma.client.create({ data: { workspaceId: a.workspaceId, name: 'Brewline (A)', defaultPlatforms: ['youtube'] } });
  const clientB = await prisma.client.create({ data: { workspaceId: b.workspaceId, name: 'Other (B)', defaultPlatforms: ['youtube'] } });
  const r = await call(a.key, 'list_clients');
  expect(r.body.result.isError).toBeUndefined();
  const text = r.body.result.content[0].text as string;
  expect(text).toContain('Brewline (A)');
  expect(text).not.toContain('Other (B)');
  expect(r.body.result.structuredContent.items.map((c: { id: string }) => c.id)).toContain(clientA.id);
  const foreign = await call(a.key, 'list_projects', { clientId: clientB.id });
  expect(JSON.stringify(foreign.body.result)).not.toContain('Other (B)');
  const missing = await call(a.key, 'get_run_status', { runId: '00000000-0000-4000-8000-000000000000' });
  expect(missing.body.result).toMatchObject({ isError: true });
  expect(missing.body.result.content[0].text).toMatch(/NOT_FOUND/);
});

it('validates arguments before anything is called; unknown tools are protocol errors', async () => {
  const { key } = await keyFor(['read']);
  expect((await call(key, 'get_project', {})).body.error).toMatchObject({ code: -32602, message: expect.stringMatching(/projectId.*required/) });
  expect((await call(key, 'get_project', { projectId: '../../platform/workspaces' })).body.error.message).toMatch(/must be a UUID/);
  expect((await call(key, 'list_clients', { extra: 1 })).body.error.message).toMatch(/unknown argument/);
  expect((await call(key, 'approve_video', {})).body.error).toMatchObject({ code: -32602, message: expect.stringMatching(/Unknown tool/) });
});

it('batches; GET is 405; a key without read scope or no key at all is refused', async () => {
  const { key } = await keyFor(['read']);
  const batch = await rpc(key, [{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b', method: 'tools/list' }]);
  expect(batch.body.map((x: { id: string }) => x.id)).toEqual(['a', 'b']);
  expect((await fetch(`${base}/api/v1/mcp`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(405);
  const spendOnly = await keyFor(['spend']);
  expect((await rpc(spendOnly.key, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(403);
  expect((await fetch(`${base}/api/v1/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
});
