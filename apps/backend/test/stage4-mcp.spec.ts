/**
 * docs/29 §6.3 MCP server v1: stateless JSON-RPC over POST /api/v1/mcp with an API key (read scope). initialize,
 * tools/list, tools/call (tenant-scoped through the same REST guards), argument validation, errors as tool results,
 * notifications answered with 202, batches, and no approve tool.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import type { AddressInfo } from 'net';
import { createHash, randomBytes, randomUUID } from 'crypto';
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

describe('v2 write tools', () => {
  it('tools/list shows only the tools the key\'s scopes allow', async () => {
    const names = async (scopes: string[]) => ((await rpc((await keyFor(scopes)).key, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools as { name: string }[]).map((t) => t.name);
    const r = await names(['read']);
    expect(r).toContain('estimate_run');
    expect(r).not.toContain('create_project');
    expect(r).not.toContain('start_run');
    const all = await names(['read', 'write', 'spend']);
    expect(all).toEqual(expect.arrayContaining(['create_project', 'start_run', 'estimate_run']));
    expect(all.some((t) => /approve|publish|delete/.test(t))).toBe(false);
    // A read key cannot call a write tool it was not shown.
    const k = await keyFor(['read']);
    expect((await call(k.key, 'create_project', { clientId: '00000000-0000-4000-8000-000000000000', title: 'x' })).body.error.message).toMatch(/Unknown tool/);
  });

  it('create_project creates in the key\'s own workspace, through the normal validation', async () => {
    const k = await keyFor(['read', 'write']);
    const client = await prisma.client.create({ data: { workspaceId: k.workspaceId, name: 'MCP Brand', defaultPlatforms: ['youtube'] } });
    const r = await call(k.key, 'create_project', { clientId: client.id, title: '  Morning coffee tips  ', topic: 'Three ways to brew better coffee', videoMode: 'cheap', targetSeconds: 45, platforms: ['youtube', 'instagram'] });
    expect(r.body.result.isError).toBeFalsy();
    const p = await prisma.project.findFirstOrThrow({ where: { clientId: client.id } });
    expect(p).toMatchObject({ workspaceId: k.workspaceId, title: 'Morning coffee tips' });

    // Schema checks before any call.
    expect((await call(k.key, 'create_project', { clientId: client.id, title: 'x', videoMode: 'ultra' })).body.error.message).toMatch(/one of: cheap, motion, premium/);
    expect((await call(k.key, 'create_project', { clientId: client.id, title: 'x', targetSeconds: 999 })).body.error.message).toMatch(/whole number from 15 to 180/);
    expect((await call(k.key, 'create_project', { clientId: client.id, title: 'x', platforms: ['myspace'] })).body.error.message).toMatch(/list of/);
    // Another workspace's client: the route refuses it (tool error, not a protocol error).
    const other = await keyFor(['read']);
    const foreignClient = await prisma.client.create({ data: { workspaceId: other.workspaceId, name: 'Not yours', defaultPlatforms: ['youtube'] } });
    const foreign = await call(k.key, 'create_project', { clientId: foreignClient.id, title: 'Steal' });
    expect(foreign.body.result.isError).toBe(true);
    expect(await prisma.project.count({ where: { clientId: foreignClient.id } })).toBe(0);
  });

  it('start_run needs the spend scope and exactly one target; estimate_run is read-only', async () => {
    const k = await keyFor(['read', 'write']);
    const client = await prisma.client.create({ data: { workspaceId: k.workspaceId, name: 'Run Brand', defaultPlatforms: ['youtube'] } });
    await call(k.key, 'create_project', { clientId: client.id, title: 'Runs', topic: 'How to fold a paper crane' });
    const p = await prisma.project.findFirstOrThrow({ where: { clientId: client.id } });
    const est = await call(k.key, 'estimate_run', { projectId: p.id, templateKey: 'scriptvoice' });
    expect(est.body.result.isError).toBeFalsy();
    expect((await call(k.key, 'start_run', { projectId: p.id })).body.error.message).toMatch(/Unknown tool/); // no spend scope

    const s = await keyFor(['read', 'spend']);
    expect((await call(s.key, 'start_run', {})).body.error.message).toMatch(/exactly one/);
    expect((await call(s.key, 'start_run', { projectId: p.id, videoId: p.id })).body.error.message).toMatch(/exactly one/);
    // The spend key belongs to another workspace: the project is not found there.
    const foreign = await call(s.key, 'start_run', { projectId: p.id, templateKey: 'scriptvoice' });
    expect(foreign.body.result.isError).toBe(true);
    expect(foreign.body.result.content[0].text).toMatch(/NOT_FOUND/);
    expect(await prisma.workflowRun.count({ where: { projectId: p.id } })).toBe(0);
  });
});

it('start_run with a spend key starts a run in its own workspace and returns the run id', async () => {
  const k = await keyFor(['read', 'write', 'spend']);
  const client = await prisma.client.create({ data: { workspaceId: k.workspaceId, name: 'Go Brand', defaultPlatforms: ['youtube'] } });
  await call(k.key, 'create_project', { clientId: client.id, title: 'Go', topic: 'Why cats sleep so much' });
  const p = await prisma.project.findFirstOrThrow({ where: { clientId: client.id } });
  const r = await call(k.key, 'start_run', { projectId: p.id, templateKey: 'topic', topic: 'Why cats sleep so much' });
  expect([r.body.result.isError ?? false, r.body.result.content?.[0]?.text?.slice(0, 200)]).toEqual([false, expect.anything()]);
  const runId = r.body.result.structuredContent.runId as string;
  expect(runId).toMatch(/^[0-9a-f-]{36}$/);
  expect(await prisma.workflowRun.findFirst({ where: { id: runId, workspaceId: k.workspaceId } })).toBeTruthy();
  const st = await call(k.key, 'get_run_status', { runId });
  expect(st.body.result.structuredContent.id).toBe(runId);
  await prisma.workflowRun.updateMany({ where: { id: runId }, data: { status: 'cancelled' } }).catch(() => {});
});

describe('v3: review and scheduling through an agent', () => {
  it('send_for_review e-mails the client and never returns the link; schedule_post needs an approved version', async () => {
    const k = await keyFor(['read', 'write', 'publish']);
    const client = await prisma.client.create({ data: { workspaceId: k.workspaceId, name: 'Agent Brand', defaultPlatforms: ['youtube'] } });
    const project = await prisma.project.create({ data: { workspaceId: k.workspaceId, clientId: client.id, title: 'Agent', platforms: ['youtube'] } });
    const video = await prisma.video.create({ data: { workspaceId: k.workspaceId, projectId: project.id, clientId: client.id, seq: 1 } });
    const mv = await prisma.mediaVersion.create({ data: { workspaceId: k.workspaceId, projectId: project.id, videoId: video.id, version: 1, assetId: randomUUID(), sha256: 'e'.repeat(64), durationMs: 30_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1000 } });
    const acc = await prisma.socialAccount.create({ data: { workspaceId: k.workspaceId, clientId: client.id, platform: 'youtube', externalId: `mcp-${randomBytes(4).toString('hex')}`, displayName: 'Agent YT', scopes: [], simulated: true, status: 'connected' } });

    // The review link is a credential (whoever holds it can approve): an app must e-mail it and never sees it.
    expect((await call(k.key, 'send_for_review', { versionId: mv.id })).body.error.message).toMatch(/clientEmail.*required/);
    const viaRest = await fetch(`${base}/api/v1/versions/${mv.id}/approvals`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k.key}` }, body: '{}' });
    expect(viaRest.status).toBe(400);
    const sent = await call(k.key, 'send_for_review', { versionId: mv.id, clientEmail: 'client@example.com', message: 'Please review' });
    expect(sent.body.result.isError).toBeFalsy();
    expect(sent.body.result.content[0].text).not.toMatch(/\/review\//);
    expect(sent.body.result.structuredContent.link.url).toBeUndefined();
    const status = await call(k.key, 'get_review_status', { videoId: video.id });
    expect(status.body.result.content[0].text).toMatch(/"status":"pending"/);

    const future = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const early = await call(k.key, 'schedule_post', { versionId: mv.id, accountId: acc.id, publishAt: future, caption: 'Hello', hashtags: ['#agents'] });
    expect(early.body.result.isError).toBe(true);
    expect(early.body.result.content[0].text).toMatch(/APPROVAL_REQUIRED|approv/i);
    expect((await call(k.key, 'schedule_post', { versionId: mv.id, accountId: acc.id, publishAt: new Date(Date.now() - 1000).toISOString() })).body.error.message).toMatch(/future/);
    expect((await call(k.key, 'schedule_post', { versionId: mv.id, accountId: acc.id, publishAt: 'tomorrow' })).body.error.message).toMatch(/ISO 8601/);

    // A person approves (here: directly in the database; no tool can).
    await prisma.approval.updateMany({ where: { mediaVersionId: mv.id }, data: { status: 'approved', decidedAt: new Date(), decidedByName: 'Client' } });
    const noTitle = await call(k.key, 'schedule_post', { versionId: mv.id, accountId: acc.id, publishAt: future, caption: 'Hello' });
    expect(noTitle.body.result.content[0].text).toContain('targets.0.title: YouTube needs a title.'); // field details reach the model
    const ok = await call(k.key, 'schedule_post', { versionId: mv.id, accountId: acc.id, publishAt: future, title: 'Agents at work', caption: 'Hello', hashtags: ['#agents'] });
    expect(ok.body.result.isError ? ok.body.result.content[0].text : "ok").toBe("ok");
    const post = await prisma.post.findFirstOrThrow({ where: { mediaVersionId: mv.id } });
    expect(post.status).toBe('scheduled');
    expect((await call(k.key, 'list_posts', { videoId: video.id })).body.result.content[0].text).toContain(post.id);
    const cancel = await call(k.key, 'cancel_scheduled_post', { postId: post.id });
    expect(cancel.body.result.isError).toBeFalsy();
    expect((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe('cancelled');

    const tools = ((await rpc(k.key, { jsonrpc: '2.0', id: 9, method: 'tools/list' })).body.result.tools as { name: string }[]).map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['send_for_review', 'schedule_post', 'cancel_scheduled_post', 'list_accounts', 'get_review_status']));
    expect(tools.some((t) => /approve|publish_now/.test(t))).toBe(false);
    expect(tools).not.toContain('regenerate_scene'); // no spend scope
  });
});
