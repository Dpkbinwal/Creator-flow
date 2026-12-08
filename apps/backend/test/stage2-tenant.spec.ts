/**
 * docs/29 §4.3 tenant isolation: prisma.tenant(workspaceId) confines every query on a tenant model to that workspace.
 * A row of another workspace is invisible even by id, cannot be updated or deleted, a create is stamped with the
 * workspace, and naming a different workspace (filter, row, or a move) is refused. Non-tenant models are untouched.
 */
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'child_process';
import path from 'path';
import { PrismaService } from '../src/platform/platform.module';
import { TENANT_MODELS, TenantViolation } from '../src/platform/tenant';

let prisma: PrismaService;
let raw: PrismaClient;
jest.setTimeout(60_000);

beforeAll(async () => { prisma = new PrismaService(); raw = new PrismaClient(); });
afterAll(async () => { await prisma.$disconnect(); await raw.$disconnect(); });

async function workspaceWithClient(name: string) {
  const ws = await raw.workspace.create({ data: { name, defaultVideoMode: 'cheap' } });
  const client = await raw.client.create({ data: { workspaceId: ws.id, name: `${name} client` } });
  return { ws: ws.id, client: client.id };
}

it('knows the tenant models from the schema', () => {
  expect(TENANT_MODELS.has('Client')).toBe(true);
  expect(TENANT_MODELS.has('Project')).toBe(true);
  expect(TENANT_MODELS.has('Workspace')).toBe(false);
  expect(TENANT_MODELS.has('User')).toBe(false);
});

it('another workspace’s rows are invisible and untouchable, even by id', async () => {
  const a = await workspaceWithClient('Tenant A');
  const b = await workspaceWithClient('Tenant B');
  const db = prisma.tenant(a.ws);

  expect(await db.client.findUnique({ where: { id: b.client } })).toBeNull();
  expect(await db.client.findFirst({ where: { id: b.client } })).toBeNull();
  expect((await db.client.findMany({ where: { id: { in: [a.client, b.client] } } })).map((c) => c.id)).toEqual([a.client]);
  expect(await db.client.count({ where: { id: { in: [a.client, b.client] } } })).toBe(1);
  expect((await db.client.updateMany({ where: { id: b.client }, data: { name: 'hacked' } })).count).toBe(0);
  await expect(db.client.update({ where: { id: b.client }, data: { name: 'hacked' } })).rejects.toThrow();
  expect((await db.client.deleteMany({ where: { id: b.client } })).count).toBe(0);
  expect((await raw.client.findUniqueOrThrow({ where: { id: b.client } })).name).toBe('Tenant B client');
  // Its own rows work as usual.
  expect((await db.client.update({ where: { id: a.client }, data: { name: 'Renamed' } })).name).toBe('Renamed');
});

it('creates are stamped with the workspace; naming another workspace is refused', async () => {
  const a = await workspaceWithClient('Tenant C');
  const b = await workspaceWithClient('Tenant D');
  const db = prisma.tenant(a.ws);
  const made = await db.client.create({ data: { name: 'No workspace given' } as never });
  expect(made.workspaceId).toBe(a.ws);
  await expect(db.client.create({ data: { workspaceId: b.ws, name: 'Elsewhere' } })).rejects.toBeInstanceOf(TenantViolation);
  await expect(db.client.findMany({ where: { workspaceId: b.ws } })).resolves.toEqual([]); // AND-ed: nothing matches
  await expect(db.client.findUnique({ where: { id: a.client, workspaceId: b.ws } })).rejects.toBeInstanceOf(TenantViolation);
  await expect(db.client.updateMany({ where: { id: a.client }, data: { workspaceId: b.ws } })).rejects.toBeInstanceOf(TenantViolation);
  await expect(db.client.createMany({ data: [{ workspaceId: a.ws, name: 'ok' }, { workspaceId: b.ws, name: 'bad' }] })).rejects.toBeInstanceOf(TenantViolation);
  expect(() => prisma.tenant('')).toThrow(TenantViolation);
});

it('works inside a transaction and leaves non-tenant models alone', async () => {
  const a = await workspaceWithClient('Tenant E');
  const b = await workspaceWithClient('Tenant F');
  const n = await prisma.tenant(a.ws).$transaction(async (tx) => {
    const ws = await tx.workspace.findUnique({ where: { id: b.ws } }); // Workspace is not a tenant model
    expect(ws?.id).toBe(b.ws);
    return tx.client.count({ where: { id: { in: [a.client, b.client] } } });
  });
  expect(n).toBe(1);
});

it('the controller ratchet passes (no new unscoped tenant calls)', () => {
  const out = execFileSync(process.execPath, [path.resolve(__dirname, '../../../scripts/check-boundaries.mjs')], { encoding: 'utf8' });
  expect(out).toMatch(/Module boundaries OK/);
});
