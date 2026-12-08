/**
 * docs/29 §5.2 application services and §5.3 Capability Registry (second half).
 *  - ClientsService, VideosService and AiSettingsService hold the rules and the policy check, so any entry point (HTTP,
 *    MCP, assistant, a job) gets the same answer: an editor adds clients and videos; an editor cannot change AI
 *    settings; an API key is refused for writes not open to keys, whatever its scopes; stale versions are a 412.
 *  - SettingsCache: AI settings are read from Postgres once, then served from memory; a change made through the service
 *    is seen at once by the same process and, through the Redis generation counter, by other processes within FRESH_MS.
 *  - ReadReplica: no DATABASE_READ_URL means the primary; an unreachable replica falls back to the primary; a reachable
 *    one (here the test database itself, which is not in recovery) serves the read.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'crypto';
import { AppModule } from '../src/app.module';
import { AiSettingsService } from '../src/modules/ai-gateway/public';
import { FRESH_MS, SettingsCache } from '../src/modules/ai-gateway/internal/settings-cache';
import { RoutesService } from '../src/modules/ai-gateway/internal/state.services';
import type { AuthContext } from '../src/modules/auth/public';
import { ClientsService, VideosService } from '../src/modules/workspace/public';
import { config } from '../src/platform/config';
import { PrismaService, RedisService } from '../src/platform/platform.module';
import { ReadReplica } from '../src/platform/read-replica';

let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(120_000);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

async function team() {
  const ws = await prisma.workspace.create({ data: { name: `Services ${randomBytes(3).toString('hex')}`, defaultVideoMode: 'cheap' } });
  const ctx = async (role: 'owner' | 'admin' | 'editor', extra: Partial<AuthContext> = {}): Promise<AuthContext> => {
    const u = await prisma.user.create({ data: { email: `svc-${Date.now()}-${randomBytes(3).toString('hex')}@test.local`, name: role, passwordHash: 'x', emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role } });
    return { userId: u.id, workspaceId: ws.id, role, platformRole: 'none', emailVerified: true, impersonatorUserId: null, readOnly: false, sessionId: 's', csrfToken: 'c', ip: null, ...extra } as AuthContext;
  };
  return { ws: ws.id, admin: await ctx('admin'), editor: await ctx('editor'), key: await ctx('owner', { actorKind: 'api_key', apiKeyId: null, scopes: ['read', 'write', 'spend', 'publish'] }) };
}

describe('application services carry the rules for every entry point', () => {
  it('clients: editors add and edit, keys may read but not write, a stale version is a 412', async () => {
    const t = await team();
    const clients = app.get(ClientsService);
    const c = await clients.create(t.editor, { name: 'Svc client', language: 'en', timezone: 'UTC', defaultPlatforms: [] } as never);
    expect(c.workspaceId).toBe(t.ws);
    await expect(clients.create(t.key, { name: 'Key client' } as never)).rejects.toMatchObject({ status: 403 });
    expect((await clients.get(t.key, c.id)).id).toBe(c.id);
    const updated = await clients.update(t.editor, c.id, c.version, { name: 'Renamed' } as never);
    expect(updated.name).toBe('Renamed');
    await expect(clients.update(t.editor, c.id, c.version, { name: 'Again' } as never)).rejects.toMatchObject({ status: 412 });
    await expect(clients.update(t.key, c.id, updated.version, { name: 'By key' } as never)).rejects.toMatchObject({ status: 403 });
    // Another workspace's client is simply not there.
    const other = await team();
    await expect(clients.get(other.editor, c.id)).rejects.toMatchObject({ status: 404 });
  });

  it('videos: a project gets Video #1, editors add more, keys read but do not create', async () => {
    const t = await team();
    const client = await app.get(ClientsService).create(t.editor, { name: 'Video client', language: 'en', timezone: 'UTC', defaultPlatforms: [] } as never);
    const project = await prisma.project.create({ data: { workspaceId: t.ws, clientId: client.id, title: 'Svc project', platforms: ['youtube'] } });
    const videos = app.get(VideosService);
    const first = await videos.list(t.key, project.id);
    expect(first.items.length).toBe(1);
    const v2 = await videos.create(t.editor, project.id, {} as never);
    expect(v2.seq).toBe(2);
    await expect(videos.create(t.key, project.id, {} as never)).rejects.toMatchObject({ status: 403 });
    const got = await videos.get(t.key, v2.id);
    expect(got.id).toBe(v2.id);
    await expect(videos.update(t.editor, v2.id, got.version + 5, {} as never)).rejects.toMatchObject({ status: 412 });
    expect((await videos.list(t.editor, project.id)).items.length).toBe(2);
  });

  it('AI settings: admins change routes and budgets, editors only read, keys never write', async () => {
    const t = await team();
    const ai = app.get(AiSettingsService);
    expect((await ai.getRoutes(t.editor)).preset).toBeDefined();
    await expect(ai.putRoutes(t.editor, { preset: 'all_cloud' })).rejects.toMatchObject({ status: 403 });
    await expect(ai.putRoutes(t.key, { preset: 'all_cloud' })).rejects.toMatchObject({ status: 403 });
    await expect(ai.budgets(t.editor)).rejects.toMatchObject({ status: 403 });
    expect((await ai.putRoutes(t.admin, { preset: 'all_cloud' })).preset).toBe('all_cloud');
    expect((await ai.getRoutes(t.editor)).preset).toBe('all_cloud');
    const b = await ai.putBudgets(t.admin, { workspaceMonthlyCap: 42 });
    expect(b.workspace.cap).toBe(42);
    const audit = await prisma.auditLog.findMany({ where: { workspaceId: t.ws, action: { in: ['ai.routes.update', 'budget.update'] } } });
    expect(audit.map((r) => r.action).sort()).toEqual(['ai.routes.update', 'budget.update']);
  });
});

describe('the AI settings cache', () => {
  let cache: SettingsCache;
  beforeAll(() => { cache = app.get(SettingsCache); cache.enabled = true; cache.clear(); });
  afterAll(() => { cache.enabled = false; cache.clear(); });

  it('reads settings once, sees its own changes at once and other processes’ changes within FRESH_MS', async () => {
    const t = await team();
    const routes = app.get(RoutesService);
    const loads0 = cache.stats.loads;
    expect((await routes.all(t.ws)).preset).toBe('hybrid');
    for (let i = 0; i < 20; i++) await routes.all(t.ws);
    expect(cache.stats.loads - loads0).toBe(1);

    // A change made through the service is seen by this process on the next read.
    await app.get(AiSettingsService).putRoutes(t.admin, { preset: 'all_cloud' });
    expect((await routes.all(t.ws)).preset).toBe('all_cloud');

    // A second process (its own cache, the same Redis) caches the value; this process changes it; the other one sees
    // the change after FRESH_MS, through the generation counter, without anyone telling it directly.
    const other = new SettingsCache(app.get(RedisService));
    other.enabled = true;
    const otherRoutes = new RoutesService(app.get(PrismaService), other);
    expect((await otherRoutes.all(t.ws)).preset).toBe('all_cloud');
    await app.get(AiSettingsService).putRoutes(t.admin, { preset: 'hybrid' });
    expect((await otherRoutes.all(t.ws)).preset).toBe('all_cloud'); // still fresh: no Redis round trip yet
    await new Promise((r) => setTimeout(r, FRESH_MS + 200));
    expect((await otherRoutes.all(t.ws)).preset).toBe('hybrid');
    expect(other.stats.validations).toBeGreaterThanOrEqual(1);
  });

  it('never caches a failed load', async () => {
    let calls = 0;
    const load = async () => { calls++; if (calls === 1) throw new Error('db down'); return 'ok'; };
    await expect(cache.get('00000000-0000-0000-0000-00000000cafe', 'x', load)).rejects.toThrow('db down');
    expect(await cache.get('00000000-0000-0000-0000-00000000cafe', 'x', load)).toBe('ok');
    expect(await cache.get('00000000-0000-0000-0000-00000000cafe', 'x', load)).toBe('ok');
    expect(calls).toBe(2);
  });
});

describe('the analytics read replica', () => {
  const original = config.DATABASE_READ_URL;
  afterEach(() => { (config as { DATABASE_READ_URL?: string }).DATABASE_READ_URL = original; });

  it('without DATABASE_READ_URL every read uses the primary', async () => {
    (config as { DATABASE_READ_URL?: string }).DATABASE_READ_URL = undefined;
    const primary = app.get(PrismaService);
    const r = new ReadReplica(primary);
    expect(r.enabled).toBe(false);
    expect(await r.client()).toBe(primary);
    expect(r.reads.primary).toBe(1);
    await r.onModuleDestroy();
  });

  it('an unreachable replica falls back to the primary; a healthy one serves the read', async () => {
    const primary = app.get(PrismaService);
    (config as { DATABASE_READ_URL?: string }).DATABASE_READ_URL = 'postgresql://nobody:nothing@127.0.0.1:1/none?connect_timeout=2';
    const down = new ReadReplica(primary);
    expect(down.enabled).toBe(true);
    expect(await down.client()).toBe(primary);
    expect(down.reads.primary_fallback).toBe(1);
    const n = await down.read((db) => db.workspace.count());
    expect(n).toBeGreaterThan(0);
    await down.onModuleDestroy();

    (config as { DATABASE_READ_URL?: string }).DATABASE_READ_URL = process.env.DATABASE_URL;
    const up = new ReadReplica(primary);
    const db = await up.client();
    expect(db).not.toBe(primary);
    expect(up.reads.replica).toBe(1);
    expect(await (await up.tenant('00000000-0000-0000-0000-000000000000')).client.count()).toBe(0);
    await up.onModuleDestroy();
  });
});
