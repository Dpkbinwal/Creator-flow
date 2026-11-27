/**
 * G1 (docs/22): FR-AI-07 editable prices and daily limits per workspace, and FR-MOT-02 a per-project Motion HTML
 * writer. Runs in simulation mode: overrides and the writer preference apply to simulated calls exactly as to live ones.
 */
import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { AiGateway } from '../src/modules/ai-gateway/public';

jest.setTimeout(120_000);

describe('G1: provider overrides (FR-AI-07) and Motion writer (FR-MOT-02)', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let admin: request.Agent;
  let editor: request.Agent;
  let csrf = '';
  let editorCsrf = '';
  let ws = '';
  let projectId = '';
  let projectEtag = '';
  type CallResult = { providerId: string; costUsd: number; notes: string[] };
  let gateway: { call: (...a: unknown[]) => Promise<CallResult> };
  const put = (path: string, body: unknown, who: 'admin' | 'editor' = 'admin') =>
    (who === 'admin' ? admin : editor).put(`/api/v1${path}`).set('X-CSRF-Token', who === 'admin' ? csrf : editorCsrf).send(body as object);
  const providers = async () => (await admin.get('/api/v1/ai/providers')).body.items as { id: string; price: unknown; limits: { rpd?: number }; catalog: { price: unknown; limits: { rpd?: number } }; override: unknown }[];
  const textCall = (node = 'script') => gateway.call(
    { workspaceId: ws, projectId, node, attempt: 1, label: 'Script generation' },
    'text',
    { kind: 'text', promptId: 'script', promptVersion: 'script@1', system: 'x'.repeat(4000), user: 'Topic', maxOutTokens: 1000, simulate: () => '{"title":"ok"}' },
    new AbortController().signal,
  );

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    gateway = app.get(AiGateway) as unknown as typeof gateway;
    ws = (await prisma.workspace.create({ data: { name: 'G1 overrides' } })).id;
    const pw = await hashPassword('correct horse battery staple');
    const stamp = Date.now();
    const a = await prisma.user.create({ data: { email: `g1o-admin-${stamp}@test.local`, name: 'Ada', passwordHash: pw, emailVerifiedAt: new Date() } });
    const e = await prisma.user.create({ data: { email: `g1o-editor-${stamp}@test.local`, name: 'Eli', passwordHash: pw, emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.createMany({ data: [{ workspaceId: ws, userId: a.id, role: 'owner' }, { workspaceId: ws, userId: e.id, role: 'editor' }] });
    const c = await prisma.client.create({ data: { workspaceId: ws, name: 'Brewline' } });
    projectId = (await prisma.project.create({ data: { workspaceId: ws, clientId: c.id, title: 'Overrides', videoMode: 'motion' } })).id;
    admin = request.agent(app.getHttpServer());
    editor = request.agent(app.getHttpServer());
    csrf = (await admin.post('/api/v1/auth/login').set('X-Forwarded-For', '10.77.3.1').send({ email: a.email, password: 'correct horse battery staple' })).body.csrfToken;
    editorCsrf = (await editor.post('/api/v1/auth/login').set('X-Forwarded-For', '10.77.3.2').send({ email: e.email, password: 'correct horse battery staple' })).body.csrfToken;
    // Text: Claude Haiku only, so prices are easy to read.
    expect((await put('/ai/routes', { routes: [{ capability: 'text', mode: 'cloud_paid', order: ['claude-haiku-5-5'] }] })).status).toBe(200);
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('an admin sets a token price: the view shows effective + catalog values, calls are billed at the new price, and it is audited', async () => {
    const before = await textCall();
    // Catalog Haiku: $0.10 / $0.50 per 1M tokens.
    const r = await put('/ai/providers/claude-haiku-5-5/override', { price: { kind: 'tokens', inPerM: 1, outPerM: 5 } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ price: { kind: 'tokens', inPerM: 1, outPerM: 5 } });
    const haiku = (await providers()).find((p) => p.id === 'claude-haiku-5-5')!;
    expect(haiku).toMatchObject({ price: { kind: 'tokens', inPerM: 1, outPerM: 5 }, catalog: { price: { kind: 'tokens', inPerM: 0.1, outPerM: 0.5 } }, override: { price: { kind: 'tokens', inPerM: 1, outPerM: 5 }, hasRpd: false } });
    const after = await textCall();
    expect(after.providerId).toBe('claude-haiku-5-5');
    // Both prices ×10, same simulated usage (costs are stored to 6 decimals, so compare at 5).
    expect(before.costUsd).toBeGreaterThan(0);
    expect(after.costUsd).toBeCloseTo(before.costUsd * 10, 5);
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: ws, action: 'ai.provider.override', targetId: 'claude-haiku-5-5' } });
    expect(audit?.after).toMatchObject({ price: { inPerM: 1, outPerM: 5 } });
  });

  it('refuses a different price kind, a price on a local engine, and editors', async () => {
    expect((await put('/ai/providers/claude-haiku-5-5/override', { price: { kind: 'per_image', usd: 1 } })).status).toBe(400);
    expect((await put('/ai/providers/kokoro/override', { price: { kind: 'per_1k_chars', usd: 1 } })).status).toBe(400);
    expect((await put('/ai/providers/claude-haiku-5-5/override', {})).status).toBe(400);
    expect((await put('/ai/providers/claude-haiku-5-5/override', { price: { kind: 'free' } }, 'editor')).status).toBe(403);
    // Any provider can be made free (e.g. covered by a separate agreement).
    expect((await put('/ai/providers/claude-haiku-5-5/override', { price: { kind: 'free' } })).status).toBe(200);
    expect((await textCall()).costUsd).toBe(0);
  });

  it('a daily limit override: rpd 1 lets one call through, then the provider is skipped; null removes the cap', async () => {
    expect((await put('/ai/routes', { routes: [{ capability: 'text', mode: 'cloud_paid', order: ['gemini-flash', 'claude-haiku-5-5'] }] })).status).toBe(200);
    expect((await put('/ai/providers/gemini-flash/override', { rpd: 1 })).status).toBe(200);
    expect((await textCall()).providerId).toBe('gemini-flash');
    const second = await textCall();
    expect(second.providerId).toBe('claude-haiku-5-5');
    expect(second.notes.join(' ')).toMatch(/daily free quota used/);
    expect((await put('/ai/providers/gemini-flash/override', { rpd: null })).status).toBe(200);
    const gem = (await providers()).find((p) => p.id === 'gemini-flash')!;
    expect(gem.limits.rpd).toBeUndefined();
    expect(gem.catalog.limits.rpd).toBe(1500);
    expect((await textCall()).providerId).toBe('gemini-flash');
  });

  it('reset goes back to the catalog; a second reset is 404', async () => {
    expect((await admin.delete('/api/v1/ai/providers/gemini-flash/override').set('X-CSRF-Token', csrf)).status).toBe(204);
    const gem = (await providers()).find((p) => p.id === 'gemini-flash')!;
    expect(gem).toMatchObject({ override: null, limits: { rpd: 1500 } });
    expect((await admin.delete('/api/v1/ai/providers/gemini-flash/override').set('X-CSRF-Token', csrf)).status).toBe(404);
  });

  it('FR-MOT-02: a project picks its Motion HTML writer; only motion_html providers are accepted', async () => {
    const g = await admin.get(`/api/v1/projects/${projectId}`);
    projectEtag = g.headers.etag;
    const bad = await admin.patch(`/api/v1/projects/${projectId}`).set('X-CSRF-Token', csrf).set('If-Match', projectEtag).send({ motionWriter: 'groq-llama' });
    expect(bad.status).toBe(400);
    const ok = await admin.patch(`/api/v1/projects/${projectId}`).set('X-CSRF-Token', csrf).set('If-Match', projectEtag).send({ motionWriter: 'claude-opus-5-5' });
    expect(ok.status).toBe(200);
    expect(ok.body.motionWriter).toBe('claude-opus-5-5');

    // The estimate's Video line (Motion mode) uses the project's writer instead of the route's Sonnet.
    const est = await admin.get('/api/v1/runs/estimate').query({ templateKey: 'full', projectId, videoMode: 'motion' });
    expect(est.status).toBe(200);
    expect(est.body.lines.find((l: { node: string }) => l.node === 'video')).toMatchObject({ providerId: 'claude-opus-5-5' });

    // A routed call with the preference goes to it first; without one, the route decides.
    const scope = { workspaceId: ws, projectId, node: 'video', attempt: 1, label: 'Motion HTML' };
    const req = { kind: 'text', promptId: 'motion', promptVersion: 'motion@1', system: 'Answer with JSON only.', user: 'scene', maxOutTokens: 1000, simulate: () => '{"html":"<html></html>","duration":5}' };
    expect((await gateway.call({ ...scope, prefer: 'claude-opus-5-5' }, 'motion_html', req, new AbortController().signal)).providerId).toBe('claude-opus-5-5');
    expect((await gateway.call(scope, 'motion_html', req, new AbortController().signal)).providerId).toBe('claude-sonnet-5-5');
    // A preference that cannot do the capability is ignored.
    expect((await gateway.call({ ...scope, prefer: 'kokoro' }, 'motion_html', req, new AbortController().signal)).providerId).toBe('claude-sonnet-5-5');
  });
});
