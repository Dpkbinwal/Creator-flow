/**
 * G3 (docs/22), FR-REN-01 logo intro/outro and FR-WS-02 brand logo: with "intro & outro" on, the video opens on the
 * logo (1.2 s) and closes on it (1.6 s); the voice and captions start after the intro; the scenes still span the voice;
 * QC expects the longer length. The brand kit only accepts an image of the same workspace as the logo.
 */
import { deflateSync } from 'node:zlib';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';
import { crc32 } from '../src/platform/zip';

jest.setTimeout(300_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

/** A solid-colour RGBA PNG (w×h), built by hand: no image library needed. */
function png(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgba).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('FR-REN-01: logo intro and outro', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let agent: request.Agent; let csrf = ''; let ws = ''; let clientId = '';
  let media: MediaService;
  const kit = (body: object) => agent.put(`${API}/clients/${clientId}/brand-kit`).set('X-CSRF-Token', csrf);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    media = app.get(MediaService);
    ws = (await prisma.workspace.create({ data: { name: 'Intro outro' } })).id;
    const u = await prisma.user.create({ data: { email: `intro-${Date.now()}@test.local`, name: 'Intro', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    agent = request.agent(app.getHttpServer());
    csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.71.1.1').send({ email: u.email, password: PW })).body.csrfToken;
    clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Logo Co', defaultPlatforms: ['youtube'] })).body.id;
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('a logo card is exactly its length, at the video size, without audio', async () => {
    const card = await app.get(RenderService).logoCard(png(120, 60, [255, 200, 0, 255]), { durationMs: 1200, width: 108, height: 192, fps: 30, background: '#0B3D91', fadeOut: true }, new AbortController().signal);
    const p = await app.get(RenderService).probe(card);
    expect(p).toMatchObject({ width: 108, height: 192, videoCodec: 'h264', audioCodec: null });
    expect(Math.abs(p.durationMs - 1200)).toBeLessThanOrEqual(40);
  });

  it('a logo that is not a readable image fails at once, clearly', async () => {
    const t0 = Date.now();
    await expect(app.get(RenderService).logoCard(Buffer.from('PNG broken'), { durationMs: 1200, width: 108, height: 192, fps: 30, background: '#000000' }, new AbortController().signal)).rejects.toThrow(/not a readable image/);
    expect(Date.now() - t0).toBeLessThan(15_000);
  });

  it('the logo must be an image of this workspace', async () => {
    const text = await media.put({ workspaceId: ws, kind: 'upload', body: Buffer.from('not an image'), mime: 'text/plain', idempotencyKey: `intro-txt-${ws}` });
    const r1 = await kit({}).send({ logoAssetId: text.id });
    expect(r1.status).toBe(400);
    expect(JSON.stringify(r1.body)).toMatch(/PNG, JPEG or WebP/);
    const otherWs = (await prisma.workspace.create({ data: { name: 'Other' } })).id;
    const foreign = await media.put({ workspaceId: otherWs, kind: 'upload', body: png(4, 4, [0, 0, 0, 255]), mime: 'image/png', idempotencyKey: `intro-foreign-${otherWs}` });
    expect((await kit({}).send({ logoAssetId: foreign.id })).status).toBe(400);
  });

  it('a run with intro & outro on opens and closes on the logo; voice, captions and QC follow', async () => {
    const logo = await media.put({ workspaceId: ws, kind: 'upload', body: png(160, 80, [255, 200, 0, 255]), mime: 'image/png', idempotencyKey: `intro-logo-${ws}` });
    const r = await kit({}).send({ colors: { primary: '#FFC800', background: '#0B3D91' }, logoAssetId: logo.id, introOutro: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ logoAssetId: logo.id, introOutro: true });

    const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Logo bookends', targetSeconds: 15 })).body.id;
    const run = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Why cafés should open ten minutes earlier', targetSeconds: 15 });
    expect(run.status).toBe(201);
    let s: { status: string } = { status: '' };
    for (const end = Date.now() + 240_000; Date.now() < end;) {
      s = (await agent.get(`${API}/runs/${run.body.runId}`)).body;
      if (['completed', 'failed', 'waiting'].includes(s.status)) break;
      await new Promise((res) => setTimeout(res, 250));
    }
    expect(['completed', 'waiting']).toContain(s.status);

    const edit = await prisma.workflowStep.findFirstOrThrow({ where: { runId: run.body.runId, node: 'edit' } });
    const out = (await prisma.stepOutput.findUniqueOrThrow({ where: { id: edit.outputId! } })).data as { introMs: number; outroMs: number; durationMs: number; captionsAssetId: string; mediaVersionId: string };
    expect(out).toMatchObject({ introMs: 1200, outroMs: 1600 });
    const voice = await prisma.voiceTrack.findFirstOrThrow({ where: { runId: run.body.runId } });
    expect(Math.abs(out.durationMs - (voice.durationMs + 2800))).toBeLessThanOrEqual(100);

    // Captions start after the intro.
    const ass = (await media.getBuffer(out.captionsAssetId)).toString('utf8');
    const first = ass.split('\n').find((l) => l.startsWith('Dialogue:'))!.split(',')[1]!;
    const [h, m, sec] = first.split(':').map(Number);
    expect(h! * 3600 + m! * 60 + sec!).toBeGreaterThanOrEqual(1.2);

    // QC compares with voice + intro + outro: the duration check passes.
    const qc = await prisma.qcReport.findUniqueOrThrow({ where: { mediaVersionId: out.mediaVersionId } });
    const duration = (qc.checks as { id: string; result: string }[]).find((c) => c.id === 'duration')!;
    expect(duration.result).toBe('pass');
    expect((qc.checks as { id: string; result: string }[]).find((c) => c.id === 'black')!.result).toBe('pass');

    // Off again: no bookends on the next render.
    expect((await kit({}).set('If-Match', '"v1"').send({ colors: { primary: '#FFC800' }, introOutro: false })).status).toBe(200);
    expect((await prisma.brandKit.findUniqueOrThrow({ where: { clientId } })).introOutro).toBe(false);
  });
});
