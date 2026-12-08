/**
 * G3 (docs/22), FR-REN-04 (Could): a project can also get 1:1 and 16:9 copies of every render. Each is its own media
 * version (same number as the 9:16 master), made by reframing the master (nothing cropped), with the master's audio.
 * Studio and the versions list show them as downloads of the master; review (and so publishing) stays on 9:16.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';

jest.setTimeout(300_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

describe('FR-REN-04: 1:1 and 16:9 versions', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('makes the extra formats on render, lists them with their master, and keeps review on 9:16', async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    const ws = (await prisma.workspace.create({ data: { name: 'Formats' } })).id;
    const u = await prisma.user.create({ data: { email: `formats-${Date.now()}@test.local`, name: 'Formats', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.73.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
    const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Formats Co', defaultPlatforms: ['youtube'] })).body.id;
    const created = await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Three shapes', targetSeconds: 15 });
    expect(created.body.extraFormats).toEqual([]);
    const projectId = created.body.id;

    expect((await agent.patch(`${API}/projects/${projectId}`).set('X-CSRF-Token', csrf).set('If-Match', '"v1"').send({ extraFormats: ['4x3'] })).status).toBe(400);
    expect((await agent.patch(`${API}/projects/${projectId}`).set('X-CSRF-Token', csrf).set('If-Match', '"v1"').send({ extraFormats: ['1x1', '1x1'] })).status).toBe(400);
    const upd = await agent.patch(`${API}/projects/${projectId}`).set('X-CSRF-Token', csrf).set('If-Match', '"v1"').send({ extraFormats: ['1x1', '16x9'] });
    expect(upd.status).toBe(200);
    expect(upd.body.extraFormats).toEqual(['1x1', '16x9']);

    const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit'], topic: 'One idea, three screen shapes', targetSeconds: 15 });
    expect(r.status).toBe(201);
    let status = '';
    for (const end = Date.now() + 240_000; Date.now() < end;) {
      status = (await agent.get(`${API}/runs/${r.body.runId}`)).body.status;
      if (['completed', 'failed', 'waiting'].includes(status)) break;
      await new Promise((res) => setTimeout(res, 250));
    }
    expect(status).toBe('completed');

    const rows = await prisma.mediaVersion.findMany({ where: { runId: r.body.runId }, orderBy: { format: 'asc' } });
    expect(rows.map((x) => [x.format, x.version])).toEqual([['16x9', 1], ['1x1', 1], ['9x16', 1]]);
    const master = rows.find((x) => x.format === '9x16')!;
    const render = app.get(RenderService);
    const media = app.get(MediaService);
    for (const x of rows.filter((y) => y.format !== '9x16')) {
      const p = await render.probe(await media.getBuffer(x.assetId));
      expect(p.width).toBe(x.format === '1x1' ? master.width : Math.round((master.width * 16) / 9 / 2) * 2);
      expect(p.height).toBe(master.width);
      expect(p).toMatchObject({ videoCodec: 'h264', audioCodec: 'aac' });
      expect(Math.abs(p.durationMs - master.durationMs)).toBeLessThanOrEqual(100);
      expect(x.sha256).not.toBe(master.sha256);
    }

    // Studio: the master carries its copies; the versions list shows masters only.
    const studio = (await agent.get(`${API}/projects/${projectId}/video`)).body;
    expect(studio.final.format).toBe('9x16');
    expect(studio.final.extraFormats.map((x: { format: string }) => x.format).sort()).toEqual(['16x9', '1x1']);
    const list = (await agent.get(`${API}/projects/${projectId}/versions`)).body.items;
    expect(list.map((x: { format: string }) => x.format)).toEqual(['9x16']);
    expect((await agent.get(studio.final.extraFormats[0].downloadUrl.replace(API, `${API}`)).redirects(0)).status).toBe(302);

    // Review: a copy is refused, the master goes.
    const square = rows.find((x) => x.format === '1x1')!;
    const refused = await agent.post(`${API}/versions/${square.id}/approvals`).set('X-CSRF-Token', csrf).send({});
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/main version/); // docs/29 V9: the master may be any shape
    expect((await agent.post(`${API}/versions/${master.id}/approvals`).set('X-CSRF-Token', csrf).send({})).status).toBe(201);
  });
});
