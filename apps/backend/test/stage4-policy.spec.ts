/**
 * docs/29 §5.1 policy layer and §5.5 tool projection: one closed action table decides who may do what for every entry
 * point. Human gates (approve, QC override, fact override) are refused for API keys, OAuth apps, agents and jobs, even
 * an owner's key with every scope; every route open to keys names its action and the scope matches the table; MCP tools
 * take their scope and read-only hint from their action; the assistant's tools are checked as an agent.
 */
import { INestApplication, RequestMethod } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { ACTION_NAMES, ACTIONS, type Action, Policy, scopeFor } from '../src/modules/auth/public';
import { TOOLS } from '../src/modules/mcp/internal/tools';
import { AssistantTools, TOOL_ACTION } from '../src/modules/assistant/internal/tools';

let app: INestApplication;
let prisma: PrismaClient;
let base = '';
jest.setTimeout(120_000);

const ALL_SCOPES = ['read', 'write', 'spend', 'publish'] as const;
const HUMAN_ONLY = ACTION_NAMES.filter((a) => (ACTIONS[a] as { humanOnly?: boolean }).humanOnly);

async function keyFor(scopes: string[], role: 'owner' | 'admin' | 'editor' = 'owner') {
  const ws = await prisma.workspace.create({ data: { name: `Policy ${randomBytes(3).toString('hex')}`, defaultVideoMode: 'cheap' } });
  const u = await prisma.user.create({ data: { email: `pol-${Date.now()}-${randomBytes(3).toString('hex')}@test.local`, name: 'P', passwordHash: 'x', emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role } });
  const key = `cfk_${randomBytes(32).toString('base64url')}`;
  await prisma.apiKey.create({ data: { workspaceId: ws.id, createdBy: u.id, name: 'policy test', prefix: key.slice(0, 12), tokenHash: createHash('sha256').update(key).digest('hex'), scopes } });
  return { key, workspaceId: ws.id, userId: u.id };
}
const post = (key: string, path: string, body: object) => fetch(`${base}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body) });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule, DiscoveryModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('the action table', () => {
  it('human gates are refused for every non-human actor, whatever its role and scopes', () => {
    expect(HUMAN_ONLY).toEqual(expect.arrayContaining(['approval.decide', 'qc.override', 'facts.override']));
    for (const action of HUMAN_ONLY) {
      expect(scopeFor(action)).toBeNull();
      for (const actorKind of ['api_key', 'oauth', 'agent', 'system'] as const) {
        expect(Policy.allows({ role: 'owner', actorKind, scopes: [...ALL_SCOPES] }, action)).toBe(false);
      }
      expect(Policy.allows({ role: 'owner', actorKind: 'user' }, action)).toBe(true);
    }
    expect(() => Policy.assert({ role: 'owner', actorKind: 'agent' }, 'approval.decide')).toThrow(/Only a person/);
  });

  it('keys need the scope that matches the effect; roles still apply; read actions never need more than read', () => {
    for (const action of ACTION_NAMES) {
      const d = ACTIONS[action] as { effect: string; keys: boolean; humanOnly?: boolean };
      const s = scopeFor(action);
      if (!d.keys) { expect(s).toBeNull(); continue; }
      expect(s).toBe(d.effect);
      expect(Policy.allows({ role: 'owner', actorKind: 'api_key', scopes: [s!] }, action)).toBe(true);
      const others = ALL_SCOPES.filter((x) => x !== s);
      expect(Policy.allows({ role: 'owner', actorKind: 'oauth', scopes: others }, action)).toBe(false);
    }
    // approve needs admin even for a person
    expect(Policy.allows({ role: 'editor' }, 'approval.decide')).toBe(false);
    expect(Policy.allows({ role: 'admin' }, 'approval.decide')).toBe(true);
    // an agent may read what its user may read
    expect(Policy.allows({ role: 'editor', actorKind: 'agent' }, 'run.read')).toBe(true);
  });
});

describe('routes', () => {
  it('every route open to keys names its action, with the same scope as the table; no human gate is open to keys', () => {
    const discovery = app.get(DiscoveryService);
    const scanner = app.get(MetadataScanner);
    const open: { route: string; action: Action }[] = [];
    const human: string[] = [];
    for (const w of discovery.getControllers()) {
      const proto = w.metatype?.prototype;
      if (!proto) continue;
      const prefix = Reflect.getMetadata('path', w.metatype) as string;
      for (const name of scanner.getAllMethodNames(proto)) {
        const fn = proto[name];
        const path = Reflect.getMetadata('path', fn) as string | undefined;
        if (path === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata('method', fn) as number];
        const route = `${method} ${[prefix, path].filter((x) => x && x !== '/').join('/')}`;
        const scope = Reflect.getMetadata('cf:api-key-scope', fn) as string | undefined;
        const action = Reflect.getMetadata('cf:action', fn) as Action | undefined;
        if (action && (ACTIONS[action] as { humanOnly?: boolean }).humanOnly) human.push(route);
        if (!scope) continue;
        expect({ route, action }).toEqual({ route, action: expect.any(String) });
        expect({ route, scope }).toEqual({ route, scope: scopeFor(action!) });
        open.push({ route, action: action! });
      }
    }
    expect(open.length).toBeGreaterThanOrEqual(34);
    expect(open.map((o) => o.route)).toEqual(expect.arrayContaining(['POST projects/:id/runs', 'POST versions/:id/posts', 'POST mcp']));
    expect(human).toEqual(expect.arrayContaining(['POST runs/:id/gates/facts', 'POST versions/:id/qc/override', 'POST runs/:id/gates/approval']));
  });

  it("an owner's key with every scope cannot approve or override; it can still do what its scopes allow", async () => {
    const k = await keyFor([...ALL_SCOPES]);
    const id = '00000000-0000-7000-8000-000000000001';
    for (const [path, body] of [[`/runs/${id}/gates/approval`, { decision: 'approved' }], [`/versions/${id}/qc/override`, { reason: 'Looks fine to me.' }], [`/runs/${id}/gates/facts`, { reason: 'Looks fine to me.' }]] as const) {
      const r = await post(k.key, path, body);
      expect({ path, status: r.status }).toEqual({ path, status: 403 });
    }
    expect((await fetch(`${base}/api/v1/clients`, { headers: { authorization: `Bearer ${k.key}` } })).status).toBe(200);
    const readOnly = await keyFor(['read']);
    const r = await post(readOnly.key, '/projects', { clientId: id, title: 'Nope' });
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe('INSUFFICIENT_SCOPE');
  });
});

describe('MCP tools and the assistant', () => {
  it('each MCP tool takes its scope and read-only hint from its action, and none is a human gate', () => {
    for (const t of TOOLS) {
      expect({ tool: t.name, scope: t.scope }).toEqual({ tool: t.name, scope: scopeFor(t.action) });
      expect({ tool: t.name, readOnly: t.annotations.readOnlyHint }).toEqual({ tool: t.name, readOnly: ACTIONS[t.action].effect === 'read' });
      expect(HUMAN_ONLY).not.toContain(t.action);
    }
  });

  it('tools/list shows only what the key may do under the policy', async () => {
    const list = async (key: string) => ((await (await post(key, '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()).result.tools as { name: string }[]).map((t) => t.name);
    const readKey = await keyFor(['read']);
    const r = await list(readKey.key);
    expect(r).toContain('list_clients');
    expect(r).not.toContain('start_run');
    expect(r).not.toContain('schedule_post');
    const spend = await keyFor(['read', 'spend']);
    const s = await list(spend.key);
    expect(s).toEqual(expect.arrayContaining(['start_run', 'regenerate_scene']));
    expect(s).not.toContain('create_project');
  });

  it('every assistant tool is a policy action checked as an agent', async () => {
    const tools = app.get(AssistantTools);
    expect(Object.values(TOOL_ACTION).every((a) => !HUMAN_ONLY.includes(a))).toBe(true);
    const k = await keyFor(['read'], 'editor');
    const a = { userId: k.userId, workspaceId: k.workspaceId, role: 'editor' as const, platformRole: 'none' as const, emailVerified: true, impersonatorUserId: null, readOnly: false, sessionId: '', csrfToken: '', ip: null };
    const out = await tools.run(a, 'list_runs', {});
    expect(out.result).not.toHaveProperty('error');
  });
});
