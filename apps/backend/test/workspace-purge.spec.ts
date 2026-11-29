/**
 * Retention purge (ADR-010, FR-PLAT-06): a workspace deleted more than WORKSPACE_RETENTION_DAYS (30) ago loses all its
 * tenant rows and stored files; the row stays as an anonymised tombstone with its subscription, invoices and audit log;
 * other workspaces and the people themselves are untouched; a purged workspace cannot be restored.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { PurgeService } from '../src/modules/platform-admin/internal/purge.service';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let purge: PurgeService;
let media: MediaService;
const uniq = () => Math.random().toString(36).slice(2, 8);

/** A workspace with members, clients, projects, invites, messages, alerts, a stored file, a subscription and an invoice. */
async function tenant(deletedDaysAgo: number | null) {
  const ws = await prisma.workspace.create({ data: { name: `Purge me ${uniq()}` } });
  const user = await prisma.user.create({ data: { email: `pu-${uniq()}@test.local`, name: 'Purge User', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
  const client = await prisma.client.create({ data: { workspaceId: ws.id, name: 'Client' } });
  await prisma.project.create({ data: { workspaceId: ws.id, clientId: client.id, title: 'P' } });
  await prisma.invite.create({ data: { workspaceId: ws.id, email: `x-${uniq()}@test.local`, role: 'editor', tokenHash: `h-${uniq()}`, expiresAt: new Date(Date.now() + DAY) } });
  await prisma.outboundMessage.create({ data: { workspaceId: ws.id, channel: 'email', to: 'a@b.c', subject: 's', body: 'b', kind: 'test', status: 'simulated' } });
  await prisma.alert.create({ data: { workspaceId: ws.id, kind: 'test', message: 'm', dedupeKey: `purge-${uniq()}` } });
  await prisma.subscription.create({ data: { workspaceId: ws.id, planId: 'starter', status: 'canceled', periodStart: new Date(), periodEnd: new Date(Date.now() + DAY) } });
  await prisma.invoice.create({ data: { workspaceId: ws.id, number: `T-${uniq()}`, kind: 'subscription', status: 'paid', planId: 'starter', periodStart: new Date(), periodEnd: new Date(), subtotal: 29, total: 29, idempotencyKey: `inv-${uniq()}` } });
  await prisma.auditLog.create({ data: { workspaceId: ws.id, actorKind: 'system', action: 'test.before_purge' } });
  const file = await media.put({ workspaceId: ws.id, kind: 'image', body: Buffer.from(`png-${uniq()}`), mime: 'image/png', idempotencyKey: `purge-file-${uniq()}` } as Parameters<MediaService['put']>[0]);
  if (deletedDaysAgo !== null) {
    await prisma.workspace.update({ where: { id: ws.id }, data: { status: 'deleted', suspendedAt: new Date(Date.now() - deletedDaysAgo * DAY), suspendReason: 'test' } });
  }
  return { ws, user, client, file };
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  purge = app.get(PurgeService);
  media = app.get(MediaService);
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('workspace purge', () => {
  it('erases a workspace deleted 31 days ago: rows and files gone, tombstone + billing + audit kept', async () => {
    const old = await tenant(31);
    const recent = await tenant(10); // still restorable
    const live = await tenant(null);

    const results = await purge.purgeDue();
    const mine = results.find((r) => r.workspaceId === old.ws.id);
    expect(mine).toBeTruthy();
    expect(mine!.files).toBeGreaterThanOrEqual(1);
    // Background workers (alert delivery, lifecycle emails) may add messages for the tenant before the purge runs,
    // so messages are "at least one"; that nothing is LEFT is asserted below.
    expect(mine!.rows).toMatchObject({ clients: 1, projects: 1, workspace_members: 1, invites: 1, alerts: 1, media_assets: 1 });
    expect(mine!.rows.outbound_messages).toBeGreaterThanOrEqual(1);
    expect(results.some((r) => r.workspaceId === recent.ws.id || r.workspaceId === live.ws.id)).toBe(false);

    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: old.ws.id } });
    expect(ws.purgedAt).toBeTruthy();
    expect(ws.name).toMatch(/^Deleted workspace /);
    for (const n of [
      await prisma.client.count({ where: { workspaceId: old.ws.id } }),
      await prisma.project.count({ where: { workspaceId: old.ws.id } }),
      await prisma.workspaceMember.count({ where: { workspaceId: old.ws.id } }),
      await prisma.mediaAsset.count({ where: { workspaceId: old.ws.id } }),
      await prisma.outboundMessage.count({ where: { workspaceId: old.ws.id } }),
    ]) expect(n).toBe(0);
    await expect(media.getBuffer(old.file.id)).rejects.toBeTruthy(); // the stored object is gone too
    expect(await prisma.subscription.count({ where: { workspaceId: old.ws.id } })).toBe(1);
    expect(await prisma.invoice.count({ where: { workspaceId: old.ws.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { workspaceId: old.ws.id, action: { in: ['test.before_purge', 'platform.workspace_purged'] } } })).toBe(2);
    expect(await prisma.user.count({ where: { id: old.user.id } })).toBe(1); // the person keeps their account

    // Untouched: the one inside the window and the live one.
    expect(await prisma.client.count({ where: { workspaceId: { in: [recent.ws.id, live.ws.id] } } })).toBe(2);
    expect((await media.getBuffer(live.file.id)).length).toBeGreaterThan(0);

    // Idempotent: a second pass does nothing.
    expect((await purge.purgeDue()).some((r) => r.workspaceId === old.ws.id)).toBe(false);
  });

  it('a purged workspace cannot be restored; inside the window it can', async () => {
    const old = await tenant(40);
    const recent = await tenant(5);
    await purge.purge(old.ws.id);
    const root = await prisma.user.create({ data: { email: `root-${uniq()}@test.local`, name: 'Root', passwordHash: await hashPassword(PW), platformRole: 'superadmin' } });
    const agent = request.agent(app.getHttpServer());
    const login = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.77.${Math.floor(Math.random() * 250)}.9`).send({ email: root.email, password: PW });
    const csrf = login.body.csrfToken as string;
    const refused = await agent.post(`${API}/platform/workspaces/${old.ws.id}/reactivate`).set('X-CSRF-Token', csrf).send({});
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/purged/);
    const detail = await agent.get(`${API}/platform/workspaces/${recent.ws.id}`);
    expect(new Date(detail.body.workspace.purgeAt).getTime()).toBeGreaterThan(Date.now() + 24 * DAY);
    expect((await agent.post(`${API}/platform/workspaces/${recent.ws.id}/reactivate`).set('X-CSRF-Token', csrf).send({})).status).toBe(200);
  });
});
