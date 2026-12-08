/**
 * docs/29 §6.3 MCP v3: start_run as an MCP task backed by the workflow run (tasks/get maps run status to task status;
 * tasks/result returns the finished run), choose_niche for a run waiting at pick_niche (input_required), and
 * idempotencyKey on write tools (a retry returns the first answer and never does the work twice). Tasks are read with
 * the caller's own rights: another workspace's run is an unknown task.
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
jest.setTimeout(240_000);

async function keyFor(scopes: string[]) {
  const ws = await prisma.workspace.create({ data: { name: `MCP3 ${randomBytes(3).toString('hex')}`, defaultVideoMode: 'cheap' } });
  const u = await prisma.user.create({ data: { email: `mcp3-${Date.now()}-${randomBytes(3).toString('hex')}@test.local`, name: 'M', passwordHash: 'x', emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role: 'admin' } });
  const key = `cfk_${randomBytes(32).toString('base64url')}`;
  await prisma.apiKey.create({ data: { workspaceId: ws.id, createdBy: u.id, name: 'mcp v3 test', prefix: key.slice(0, 12), tokenHash: createHash('sha256').update(key).digest('hex'), scopes } });
  return { key, workspaceId: ws.id };
}
let seq = 1;
const rpc = async (key: string, method: string, params?: object) => {
  const r = await fetch(`${base}/api/v1/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: '2.0', id: seq++, method, params }) });
  return (await r.json()) as { result?: Record<string, any>; error?: { code: number; message: string } };
};
const call = (key: string, name: string, args: object, extra: object = {}) => rpc(key, 'tools/call', { name, arguments: args, ...extra });
const parse = (r: { result?: Record<string, any> }) => JSON.parse(r.result!.content[0].text);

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

it('initialize advertises tasks; tools/list marks start_run as task-capable and write tools take an idempotencyKey', async () => {
  const k = await keyFor(['read', 'write', 'spend']);
  const init = await rpc(k.key, 'initialize', { protocolVersion: '2025-11-25' });
  expect(init.result!.capabilities.tasks).toEqual({ requests: { tools: { call: {} } } });
  const tools = (await rpc(k.key, 'tools/list')).result!.tools as { name: string; execution?: { taskSupport: string }; inputSchema: { properties: Record<string, unknown> } }[];
  const by = (n: string) => tools.find((t) => t.name === n)!;
  expect(by('start_run').execution).toEqual({ taskSupport: 'optional' });
  expect(by('list_clients').execution).toBeUndefined();
  expect(by('create_project').inputSchema.properties).toHaveProperty('idempotencyKey');
  expect(by('choose_niche').inputSchema.properties).toHaveProperty('idempotencyKey');
  expect(by('list_clients').inputSchema.properties).not.toHaveProperty('idempotencyKey');
});

it('idempotencyKey: a retried create_project returns the first answer and makes one project', async () => {
  const k = await keyFor(['read', 'write']);
  const client = await prisma.client.create({ data: { workspaceId: k.workspaceId, name: 'Idem Co', defaultPlatforms: ['youtube'] } });
  const idempotencyKey = randomUUID();
  const a = await call(k.key, 'create_project', { clientId: client.id, title: 'Only once', idempotencyKey });
  const b = await call(k.key, 'create_project', { clientId: client.id, title: 'Only once', idempotencyKey });
  expect(a.result!.isError).toBeUndefined();
  expect(parse(b).id).toBe(parse(a).id);
  expect(await prisma.project.count({ where: { workspaceId: k.workspaceId, title: 'Only once' } })).toBe(1);
  // A new key is a new action.
  const c = await call(k.key, 'create_project', { clientId: client.id, title: 'Only once', idempotencyKey: randomUUID() });
  expect(parse(c).id).not.toBe(parse(a).id);
  // A refused call is not remembered: fixing it with the same key works.
  const bad = randomUUID();
  expect((await call(k.key, 'create_project', { clientId: randomUUID(), title: 'Fixed later', idempotencyKey: bad })).result!.isError).toBe(true);
  const fixed = await call(k.key, 'create_project', { clientId: client.id, title: 'Fixed later', idempotencyKey: bad });
  expect(fixed.result!.isError).toBeUndefined();
});

it('start_run as a task: working → completed through tasks/get; tasks/result returns the finished run; strangers see no task', async () => {
  const k = await keyFor(['read', 'write', 'spend']);
  const client = await prisma.client.create({ data: { workspaceId: k.workspaceId, name: 'Task Co', defaultPlatforms: ['youtube'], lockedNiche: { title: 'Cold brew coffee', audience: 'home baristas' } } });
  const project = parse(await call(k.key, 'create_project', { clientId: client.id, title: 'Task project', targetSeconds: 15 }));
  const idempotencyKey = randomUUID();
  const started = await call(k.key, 'start_run', { projectId: project.id, templateKey: 'scriptvoice', topic: 'Three cold brew mistakes', idempotencyKey }, { task: { ttl: 60_000 } });
  const task = started.result!.task as { taskId: string; status: string; pollInterval: number; ttl: number };
  expect(task.taskId).toMatch(/^[0-9a-f-]{36}$/);
  expect(['working', 'completed']).toContain(task.status);
  expect(task.pollInterval).toBeGreaterThan(0);
  // A retry of the same start (same key) returns the same task, not a second run.
  const again = await call(k.key, 'start_run', { projectId: project.id, templateKey: 'scriptvoice', topic: 'Three cold brew mistakes', idempotencyKey }, { task: { ttl: 60_000 } });
  expect(again.result!.task.taskId).toBe(task.taskId);
  expect(await prisma.workflowRun.count({ where: { projectId: project.id } })).toBe(1);

  let status = task.status;
  for (const end = Date.now() + 180_000; Date.now() < end && !['completed', 'failed', 'input_required'].includes(status);) {
    await new Promise((r) => setTimeout(r, 200));
    status = (await rpc(k.key, 'tasks/get', { taskId: task.taskId })).result!.status;
  }
  expect(status).toBe('completed');
  const res = await rpc(k.key, 'tasks/result', { taskId: task.taskId });
  expect(res.result!.structuredContent).toMatchObject({ id: task.taskId, status: 'completed' });
  expect(res.result!._meta['io.modelcontextprotocol/related-task']).toEqual({ taskId: task.taskId });

  const stranger = await keyFor(['read']);
  expect((await rpc(stranger.key, 'tasks/get', { taskId: task.taskId })).error!.code).toBe(-32602);
  expect((await rpc(k.key, 'tasks/get', { taskId: 'nope' })).error!.code).toBe(-32602);
});

it('a run waiting for a niche is input_required; choose_niche continues it; tasks/result says it is not finished', async () => {
  const k = await keyFor(['read', 'write', 'spend']);
  const client = await prisma.client.create({ data: { workspaceId: k.workspaceId, name: 'Niche Co', defaultPlatforms: ['youtube'] } });
  const project = parse(await call(k.key, 'create_project', { clientId: client.id, title: 'Niche project', targetSeconds: 15 }));
  const started = await call(k.key, 'start_run', { projectId: project.id, templateKey: 'full' }, { task: {} });
  const taskId = started.result!.task.taskId as string;
  let t: Record<string, any> = {};
  for (const end = Date.now() + 120_000; Date.now() < end;) {
    t = (await rpc(k.key, 'tasks/get', { taskId })).result!;
    if (t.status !== 'working') break;
    await new Promise((r) => setTimeout(r, 200));
  }
  expect(t).toMatchObject({ status: 'input_required', statusMessage: expect.stringMatching(/pick_niche/) });
  expect((await rpc(k.key, 'tasks/result', { taskId })).error!.code).toBe(-32002);
  const chose = await call(k.key, 'choose_niche', { runId: taskId, nicheIndex: 0, idempotencyKey: randomUUID() });
  expect(chose.result!.isError).toBeUndefined();
  const step = await prisma.workflowStep.findFirstOrThrow({ where: { runId: taskId, node: 'niche' } });
  expect(step.status).not.toBe('waiting_gate');
  // A read-only key cannot choose.
  const reader = await keyFor(['read']);
  expect((await call(reader.key, 'choose_niche', { runId: taskId, nicheIndex: 0 })).error!.message).toMatch(/Unknown tool/);
});
