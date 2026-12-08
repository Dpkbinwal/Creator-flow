/**
 * docs/29 §5.1: the audit trail says how an action was done. A project made with an API key is audited as the key's
 * person *via* that key (audit_logs.via = api_key:<id>), and the audit page names the key; the same action in the web
 * app has no `via`. Every audit call site gets this from the request context, none passes it by hand.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
jest.setTimeout(120_000);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

it('an API-key action is audited via the key; the same action in the web app is not', async () => {
  const ws = (await prisma.workspace.create({ data: { name: 'Via', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `via-${Date.now()}-${randomBytes(3).toString('hex')}@test.local`, name: 'Vera', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'admin' } });
  const client = await prisma.client.create({ data: { workspaceId: ws, name: 'Via Co', defaultPlatforms: ['youtube'] } });
  const key = `cfk_${randomBytes(32).toString('base64url')}`;
  const k = await prisma.apiKey.create({ data: { workspaceId: ws, createdBy: u.id, name: 'Zapier bridge', prefix: key.slice(0, 12), tokenHash: createHash('sha256').update(key).digest('hex'), scopes: ['read', 'write'] } });

  const byKey = await request(app.getHttpServer()).post(`${API}/projects`).set('Authorization', `Bearer ${key}`).send({ clientId: client.id, title: 'Made by a key' });
  expect(byKey.status).toBe(201);

  const agent = request.agent(app.getHttpServer());
  const login = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.95.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`).send({ email: u.email, password: PW });
  const byPerson = await agent.post(`${API}/projects`).set('X-CSRF-Token', login.body.csrfToken).send({ clientId: client.id, title: 'Made in the app' });
  expect(byPerson.status).toBe(201);

  const rows = await prisma.auditLog.findMany({ where: { workspaceId: ws, action: 'project.create' } });
  const keyRow = rows.find((r) => r.targetId === byKey.body.id)!;
  const appRow = rows.find((r) => r.targetId === byPerson.body.id)!;
  expect(keyRow).toMatchObject({ actorKind: 'user', actorId: u.id, via: `api_key:${k.id}` });
  expect(appRow.via).toBeNull();

  // The audit page names the key.
  const list = await agent.get(`${API}/audit?action=project.create`);
  expect(list.status).toBe(200);
  const item = list.body.items.find((i: { targetId: string }) => i.targetId === byKey.body.id);
  expect(item).toMatchObject({ actorName: 'Vera', via: { kind: 'api_key', name: 'Zapier bridge' } });
  expect(list.body.items.find((i: { targetId: string }) => i.targetId === byPerson.body.id).via).toBeNull();
  const csv = await agent.get(`${API}/audit/export.csv?action=project.create`);
  expect(csv.text.split('\n')[0]).toMatch(/,via$/);
  expect(csv.text).toContain(`api_key:${k.id}`);
});

it('docs/29 §5.2: ProjectsService asserts the policy itself, for callers outside HTTP', async () => {
  const { ProjectsService } = await import('../src/modules/workspace/public');
  const svc = app.get(ProjectsService);
  const ws = (await prisma.workspace.create({ data: { name: 'Svc', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `svc-${Date.now()}-${randomBytes(3).toString('hex')}@test.local`, name: 'S', passwordHash: 'x', emailVerifiedAt: new Date() } });
  const client = await prisma.client.create({ data: { workspaceId: ws, name: 'Svc Co', defaultPlatforms: ['youtube'] } });
  const base = { userId: u.id, workspaceId: ws, role: 'editor' as const, platformRole: 'none' as const, emailVerified: true, impersonatorUserId: null, readOnly: false, sessionId: '', csrfToken: '', ip: null };
  const input = { clientId: client.id, title: 'From a service', noFreeTiers: false };
  await expect(svc.create({ ...base, actorKind: 'api_key', scopes: ['read'] }, input as never)).rejects.toMatchObject({ code: 'INSUFFICIENT_SCOPE' });
  const p = await svc.create({ ...base, actorKind: 'agent' }, input as never);
  expect(p).toMatchObject({ title: 'From a service', clientId: client.id });
  expect(await prisma.video.count({ where: { projectId: p.id } })).toBe(1);
  await expect(svc.update({ ...base, actorKind: 'api_key', scopes: ['read', 'write'] }, p.id, p.version, { title: 'Renamed' } as never)).rejects.toMatchObject({ status: 403 });
  expect((await svc.update(base, p.id, p.version, { title: 'Renamed' } as never)).title).toBe('Renamed');
});
