/**
 * G5 (docs/22), NFR-PRV-03 retention: temp frames 24 h, failed intermediate assets 30 days, client export zips
 * 30 days, audit log 2 years. Only what is both expired AND unreferenced goes; everything still in use stays.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { renderWorkDir } from '../src/platform/config';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RetentionService } from '../src/modules/ops/internal/retention.service';

jest.setTimeout(180_000);
const DAY = 86_400_000;
const PW = 'correct horse battery staple';

describe('NFR-PRV-03: retention', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let media: MediaService;
  let retention: RetentionService;
  let ws = ''; let projectId = ''; let userId = '';
  let oldRun = ''; let newRun = '';

  async function run(agent: request.Agent, csrf: string, topic: string) {
    const r = await agent.post(`/api/v1/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice'], topic, targetSeconds: 15 });
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      const s = (await agent.get(`/api/v1/runs/${r.body.runId}`)).body;
      if (['completed', 'failed', 'waiting'].includes(s.status)) return r.body.runId as string;
      await new Promise((res) => setTimeout(res, 150));
    }
    throw new Error('run timeout');
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    media = app.get(MediaService);
    retention = app.get(RetentionService);
    ws = (await prisma.workspace.create({ data: { name: 'Retention' } })).id;
    const u = await prisma.user.create({ data: { email: `ret-${Date.now()}@test.local`, name: 'Ret', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    userId = u.id;
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId, role: 'owner' } });
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.post('/api/v1/auth/login').set('X-Forwarded-For', '10.67.1.1').send({ email: u.email, password: PW })).body.csrfToken;
    const c = await agent.post('/api/v1/clients').set('X-CSRF-Token', csrf).send({ name: 'Ret client', defaultPlatforms: ['youtube'] });
    projectId = (await agent.post('/api/v1/projects').set('X-CSRF-Token', csrf).send({ clientId: c.body.id, title: 'Ret project', targetSeconds: 15 })).body.id;
    // Two runs, then pretend they failed: one 40 days ago (expired), one yesterday (kept).
    oldRun = await run(agent, csrf, 'An old run');
    newRun = await run(agent, csrf, 'A recent run');
    await prisma.workflowRun.update({ where: { id: oldRun }, data: { status: 'failed', finishedAt: new Date(Date.now() - 40 * DAY) } });
    await prisma.workflowRun.update({ where: { id: newRun }, data: { status: 'failed', finishedAt: new Date(Date.now() - DAY) } });
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('removes only expired, unreferenced leftovers, old exports, old audit rows and stale temp files', async () => {
    // Failed-run leftovers: two images of the old run (one used by a scene), one of the recent run.
    const put = (runId: string, body: string) => media.put({ workspaceId: ws, projectId, runId, kind: 'image', body: Buffer.from(body), mime: 'image/png', idempotencyKey: `ret:${runId}:${body}` });
    const oldUnused = await put(oldRun, 'old-unused');
    const oldUsed = await put(oldRun, 'old-used-by-a-scene');
    const recent = await put(newRun, 'recent-unused');
    const scene = await prisma.scene.findFirstOrThrow({ where: { storyboard: { projectId } } });
    await prisma.scene.update({ where: { id: scene.id }, data: { assetId: oldUsed.id } });
    // The old run's voice track (audio + timings) is referenced by voice_tracks: it stays.
    const track = await prisma.voiceTrack.findFirstOrThrow({ where: { runId: oldRun } });

    // A 40-day-old client export (its offboarding row keeps existing, without the download) and a fresh one.
    const oldZip = await media.put({ workspaceId: ws, kind: 'export', body: Buffer.from('old zip'), mime: 'application/zip', idempotencyKey: `ret:zip:old:${ws}` });
    const newZip = await media.put({ workspaceId: ws, kind: 'export', body: Buffer.from('new zip'), mime: 'application/zip', idempotencyKey: `ret:zip:new:${ws}` });
    await prisma.mediaAsset.update({ where: { id: oldZip.id }, data: { createdAt: new Date(Date.now() - 40 * DAY) } });
    const off = await prisma.clientOffboarding.create({ data: { workspaceId: ws, clientId: projectId, clientName: 'Gone Co', status: 'deleted', requestedBy: userId, dueAt: new Date(), exportAssetId: oldZip.id } });

    // Audit rows: 3 years old (goes) and 1 year old (stays). Inserting is always allowed.
    const a3 = await prisma.auditLog.create({ data: { workspaceId: ws, actorKind: 'system', action: 'test.three_years', at: new Date(Date.now() - 3 * 365 * DAY) } });
    const a1 = await prisma.auditLog.create({ data: { workspaceId: ws, actorKind: 'system', action: 'test.one_year', at: new Date(Date.now() - 365 * DAY) } });

    // Temp render files: one 2 days old, one fresh.
    fs.mkdirSync(renderWorkDir, { recursive: true });
    const stale = path.join(renderWorkDir, `ret-stale-${Date.now()}`);
    const fresh = path.join(renderWorkDir, `ret-fresh-${Date.now()}`);
    fs.writeFileSync(stale, 'x'); fs.writeFileSync(fresh, 'y');
    const twoDaysAgo = new Date(Date.now() - 2 * DAY);
    fs.utimesSync(stale, twoDaysAgo, twoDaysAgo);

    const r = await retention.runOnce();
    expect(r.failedAssets).toBeGreaterThanOrEqual(1);
    expect(r.exports).toBeGreaterThanOrEqual(1);
    expect(r.auditRows).toBeGreaterThanOrEqual(1);
    expect(r.objects).toBeGreaterThanOrEqual(2);

    const exists = async (id: string) => (await prisma.mediaAsset.count({ where: { id } })) === 1;
    expect(await exists(oldUnused.id)).toBe(false); // expired + unreferenced: gone
    expect(await exists(oldUsed.id)).toBe(true); // used by a scene: kept
    expect(await exists(recent.id)).toBe(true); // failed only yesterday: kept
    expect(await exists(track.audioAssetId)).toBe(true); // a voice track's audio: kept
    expect(await exists(oldZip.id)).toBe(false);
    expect(await exists(newZip.id)).toBe(true);
    expect((await prisma.clientOffboarding.findUniqueOrThrow({ where: { id: off.id } })).exportAssetId).toBeNull();
    expect(await prisma.auditLog.count({ where: { id: a3.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { id: a1.id } })).toBe(1);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    fs.rmSync(fresh, { force: true });
    // Stored files of what remains still open.
    expect((await media.getBuffer(oldUsed.id)).toString()).toBe('old-used-by-a-scene');
  });

  it('the audit log stays append-only: no UPDATE ever, no DELETE of a recent row even with retention switched on', async () => {
    const row = await prisma.auditLog.create({ data: { workspaceId: ws, actorKind: 'system', action: 'test.recent' } });
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { action: 'changed' } })).rejects.toThrow(/append-only/);
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL cf.audit_retention = 'on'`);
      await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE id = $1::uuid`, row.id);
    })).rejects.toThrow(/append-only/);
    expect(await prisma.auditLog.count({ where: { id: row.id } })).toBe(1);
  });
});
