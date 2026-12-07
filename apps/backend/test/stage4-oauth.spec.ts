/**
 * docs/29 §6.2 OAuth 2.1 for remote MCP clients: discovery documents, 401 challenge, dynamic registration and CIMD,
 * consent bound to the current workspace, PKCE S256, single-use codes, rotating refresh tokens with reuse detection,
 * audience (resource) binding, scopes enforced with a step-up challenge, disconnect, and removal of the member.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { webPublicUrl } from '../src/platform/config';
import { hashPassword } from '../src/modules/auth/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const MCP = `${webPublicUrl}/api/v1/mcp`;
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(120_000);
interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
let ipSeq = 1;
const nextIp = () => `10.${150 + Math.floor(Math.random() * 90)}.84.${ipSeq++}`;

async function member(role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const ws = workspaceId ?? (await prisma.workspace.create({ data: { name: 'OAuth WS', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `oauth-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'O', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws, userId: u.id };
}
const http = () => request(app.getHttpServer());
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const REDIRECT = 'http://127.0.0.1:33418/callback';

async function registerClient(redirect = REDIRECT) {
  const r = await http().post(`${API}/oauth/register`).send({ client_name: 'Claude Code', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] });
  expect(r.status).toBe(201);
  return r.body.client_id as string;
}
async function authorize(s: Session, clientId: string, scope = 'read write offline_access', redirect = REDIRECT, approve = true) {
  const p = pkce();
  const q = { response_type: 'code', client_id: clientId, redirect_uri: redirect, scope, state: 'st-123', code_challenge: p.challenge, code_challenge_method: 'S256', resource: MCP };
  const chk = await s.agent.get(`${API}/oauth/authorize/check`).query(q);
  expect(chk.status).toBe(200);
  const d = await s.agent.post(`${API}/oauth/authorize`).set('X-CSRF-Token', s.csrf).send({ ...q, approve });
  expect(d.status).toBe(200);
  const back = new URL(d.body.redirectTo);
  return { back, code: back.searchParams.get('code'), verifier: p.verifier, check: chk.body };
}
const token = (form: Record<string, string>) => http().post(`${API}/oauth/token`).type('form').send(form);
async function connect(s: Session, scope?: string) {
  const clientId = await registerClient();
  const { code, verifier } = await authorize(s, clientId, scope);
  const t = await token({ grant_type: 'authorization_code', code: code!, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: MCP });
  expect(t.status).toBe(200);
  return { clientId, ...(t.body as { access_token: string; refresh_token: string; scope: string; expires_in: number }) };
}
const rpc = (tok: string, body: unknown) => http().post(`${API}/mcp`).set('Authorization', `Bearer ${tok}`).set('Accept', 'application/json, text/event-stream').send(body as object);

let admin: Session;
beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  admin = await member('admin');
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('discovery', () => {
  it('serves resource and authorization-server metadata; /mcp without credentials points at them', async () => {
    const rm = await http().get(`${API}/oauth/metadata/resource`);
    expect(rm.body).toMatchObject({ resource: MCP, authorization_servers: [webPublicUrl] });
    const sm = await http().get(`${API}/oauth/metadata/server`);
    expect(sm.body).toMatchObject({
      issuer: webPublicUrl, authorization_endpoint: `${webPublicUrl}/oauth/authorize`, token_endpoint: `${webPublicUrl}/api/v1/oauth/token`,
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true,
    });
    const un = await http().post(`${API}/mcp`).send({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(un.status).toBe(401);
    expect(un.headers['www-authenticate']).toContain(`resource_metadata="${webPublicUrl}/.well-known/oauth-protected-resource/api/v1/mcp"`);
    expect((await http().options(`${API}/oauth/token`)).headers['access-control-allow-origin']).toBe('*');
  });
});

describe('registration', () => {
  it('accepts public clients with https or loopback redirects only', async () => {
    expect((await http().post(`${API}/oauth/register`).send({ redirect_uris: ['http://evil.example/cb'] })).body.error).toBe('invalid_redirect_uri');
    expect((await http().post(`${API}/oauth/register`).send({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'client_secret_basic' })).body.error).toBe('invalid_client_metadata');
    const ok = await http().post(`${API}/oauth/register`).send({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
    expect(ok.status).toBe(201);
    expect(ok.body.client_id).toMatch(/^cfc_/);
  });

  it('CIMD: the client_id URL serves the metadata; a document that does not match its URL is refused', async () => {
    let doc: Record<string, unknown> = {};
    const srv: Server = createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(doc)); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/client.json`;
    try {
      doc = { client_id: url, client_name: 'Claude (CIMD)', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' };
      const p = pkce();
      const chk = await admin.agent.get(`${API}/oauth/authorize/check`).query({ response_type: 'code', client_id: url, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', scope: 'read', code_challenge: p.challenge, code_challenge_method: 'S256' });
      expect(chk.status).toBe(200);
      expect(chk.body.client).toMatchObject({ name: 'Claude (CIMD)', kind: 'cimd', host: '127.0.0.1' });
      const other = `${url}?v=2`;
      doc = { client_id: 'https://someone-else.example/client.json', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] };
      const bad = await admin.agent.get(`${API}/oauth/authorize/check`).query({ response_type: 'code', client_id: other, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: p.challenge, code_challenge_method: 'S256' });
      expect(bad.status).toBe(400);
      expect(bad.body.error.message).toMatch(/client_id must equal its URL/);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});

describe('authorization', () => {
  it('validates the request: registered redirect (any loopback port), PKCE S256, known scopes, our resource', async () => {
    const clientId = await registerClient();
    const p = pkce();
    const base = { response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256' };
    expect((await admin.agent.get(`${API}/oauth/authorize/check`).query({ ...base, redirect_uri: 'http://127.0.0.1:50999/callback' })).status).toBe(200); // other port: RFC 8252
    expect((await admin.agent.get(`${API}/oauth/authorize/check`).query({ ...base, redirect_uri: 'http://127.0.0.1:50999/other' })).status).toBe(400);
    expect((await admin.agent.get(`${API}/oauth/authorize/check`).query({ ...base, redirect_uri: 'https://evil.example/cb' })).status).toBe(400);
    expect((await admin.agent.get(`${API}/oauth/authorize/check`).query({ ...base, code_challenge_method: 'plain' })).status).toBe(400);
    expect((await admin.agent.get(`${API}/oauth/authorize/check`).query({ ...base, scope: 'read admin' })).status).toBe(400);
    expect((await admin.agent.get(`${API}/oauth/authorize/check`).query({ ...base, resource: 'https://other.example/mcp' })).status).toBe(400);
    expect((await http().get(`${API}/oauth/authorize/check`).query(base)).status).toBe(401); // must be signed in
  });

  it('deny sends access_denied back with state and issuer', async () => {
    const clientId = await registerClient();
    const { back } = await authorize(admin, clientId, 'read', REDIRECT, false);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('st-123');
    expect(back.searchParams.get('iss')).toBe(webPublicUrl);
    expect(back.searchParams.get('code')).toBeNull();
  });
});

describe('tokens', () => {
  it('code + PKCE → tokens bound to the person\'s workspace; MCP shows only granted tools', async () => {
    const clientId = await registerClient();
    const { code, verifier, back, check } = await authorize(admin, clientId, 'read write offline_access');
    expect(check.workspace.id).toBe(admin.workspaceId);
    expect(back.searchParams.get('state')).toBe('st-123');
    const wrong = await token({ grant_type: 'authorization_code', code: code!, code_verifier: pkce().verifier, redirect_uri: REDIRECT, client_id: clientId });
    expect(wrong.body.error).toBe('invalid_grant');
    const t = await token({ grant_type: 'authorization_code', code: code!, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: MCP });
    expect(t.status).toBe(200);
    expect(t.headers['cache-control']).toBe('no-store');
    expect(t.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, access_token: expect.stringMatching(/^cfo_/), refresh_token: expect.stringMatching(/^cfr_/), scope: 'read write offline_access' });
    const tools = (await rpc(t.body.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools.map((x: { name: string }) => x.name);
    expect(tools).toEqual(expect.arrayContaining(['list_clients', 'create_project']));
    expect(tools).not.toContain('start_run');
    const clients = await http().get(`${API}/clients`).set('Authorization', `Bearer ${t.body.access_token}`);
    expect(clients.status).toBe(200);
    // Code replay: refused, and everything issued from that code is revoked.
    const again = await token({ grant_type: 'authorization_code', code: code!, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId });
    expect(again.body.error).toBe('invalid_grant');
    expect((await http().get(`${API}/clients`).set('Authorization', `Bearer ${t.body.access_token}`)).status).toBe(401);
  });

  it('refresh tokens rotate; presenting a used one revokes the connection', async () => {
    const c = await connect(admin);
    const r1 = await token({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.clientId });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(c.refresh_token);
    expect((await http().get(`${API}/clients`).set('Authorization', `Bearer ${r1.body.access_token}`)).status).toBe(200);
    const stolen = await token({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.clientId });
    expect(stolen.status).toBe(400);
    expect(stolen.body.error).toBe('invalid_grant');
    expect((await http().get(`${API}/clients`).set('Authorization', `Bearer ${r1.body.access_token}`)).status).toBe(401);
    expect((await token({ grant_type: 'refresh_token', refresh_token: r1.body.refresh_token, client_id: c.clientId })).body.error).toBe('invalid_grant');
    expect((await token({ grant_type: 'password' })).body.error).toBe('unsupported_grant_type');
  });

  it('a missing scope is a 403 with a step-up challenge; keys never reach admin routes', async () => {
    const c = await connect(admin, 'read');
    const r = await http().post(`${API}/projects`).set('Authorization', `Bearer ${c.access_token}`).send({ clientId: '00000000-0000-4000-8000-000000000000', title: 'x' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('INSUFFICIENT_SCOPE');
    expect(r.headers['www-authenticate']).toContain('error="insufficient_scope", scope="write"');
    expect((await http().get(`${API}/api-keys`).set('Authorization', `Bearer ${c.access_token}`)).status).toBe(403);
    expect((await http().get(`${API}/oauth/connections`).set('Authorization', `Bearer ${c.access_token}`)).status).toBe(403);
    const bogus = await http().get(`${API}/clients`).set('Authorization', 'Bearer cfo_not-a-real-token');
    expect(bogus.status).toBe(401);
    expect(bogus.headers['www-authenticate']).toContain('error="invalid_token"');
  });

  it('revocation endpoint and disconnect in Settings both end the connection; removal of the member does too', async () => {
    const a = await connect(admin);
    expect((await http().post(`${API}/oauth/revoke`).type('form').send({ token: a.refresh_token })).status).toBe(200);
    expect((await http().get(`${API}/clients`).set('Authorization', `Bearer ${a.access_token}`)).status).toBe(401);

    const b = await connect(admin);
    const list = await admin.agent.get(`${API}/oauth/connections`);
    const item = list.body.items.find((x: { client: string; mine: boolean }) => x.mine);
    expect(item).toMatchObject({ client: 'Claude Code', mine: true });
    expect((await admin.agent.delete(`${API}/oauth/connections/${item.id}`).set('X-CSRF-Token', admin.csrf)).status).toBe(204);
    expect((await http().get(`${API}/clients`).set('Authorization', `Bearer ${b.access_token}`)).status).toBe(401);
    expect(await prisma.auditLog.count({ where: { workspaceId: admin.workspaceId, action: { in: ['oauth.connect', 'oauth.disconnect'] } } })).toBeGreaterThanOrEqual(2);

    const ed = await member('editor', admin.workspaceId);
    const e = await connect(ed);
    expect((await http().get(`${API}/clients`).set('Authorization', `Bearer ${e.access_token}`)).status).toBe(200);
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: admin.workspaceId, userId: ed.userId } }, data: { deactivatedAt: new Date() } });
    expect((await http().get(`${API}/clients`).set('Authorization', `Bearer ${e.access_token}`)).status).toBe(401);
  });
});
