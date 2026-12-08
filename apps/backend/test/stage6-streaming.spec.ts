/**
 * docs/29 §7 V12: media is streamed to files instead of loaded into Buffers in edit, reframe and QC.
 *  - MediaService.putFile / downloadToFile stream (same content addressing and idempotency as put()).
 *  - A real run: the edit and QC steps never load a scene clip or a render into memory (getBuffer is not called for
 *    any clip/render asset); the master and its reframed copy are still made and checked.
 *  - Optional hardware encoding (RENDER_HW_ENCODER=nvenc|qsv) falls back to libx264 when the encoder is missing.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { formatSize } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';
import { encodeWithFallback, encoderState, probeFile } from '../src/modules/render/internal/ffmpeg';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
const ipBase = 10 + Math.floor(Math.random() * 200);
jest.setTimeout(400_000);

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

async function workspace() {
  const w = await prisma.workspace.create({ data: { name: 'Streaming' } });
  const user = await prisma.user.create({ data: { email: `stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'S', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.91.1`).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken as string, workspaceId: w.id };
}

it('putFile / downloadToFile stream and match put() (same object, same hash, idempotent)', async () => {
  const media = app.get(MediaService);
  const w = await prisma.workspace.create({ data: { name: 'Streaming files' } });
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cf-v12-'));
  try {
    const body = Buffer.alloc(3 * 1024 * 1024 + 17, 7); // > one stream chunk
    const file = path.join(dir, 'a.bin');
    await fsp.writeFile(file, body);
    const viaFile = await media.putFile({ workspaceId: w.id, kind: 'render', file, mime: 'video/mp4', idempotencyKey: `v12-file-${w.id}` });
    const viaBuffer = await media.put({ workspaceId: w.id, kind: 'render', body, mime: 'video/mp4', idempotencyKey: `v12-buf-${w.id}` });
    expect(viaFile.sha256).toBe(viaBuffer.sha256);
    expect(viaFile.storageKey).toBe(viaBuffer.storageKey);
    expect(viaFile.bytes).toBe(body.length);
    // Same key again: the same asset, no second row.
    expect((await media.putFile({ workspaceId: w.id, kind: 'render', file, mime: 'video/mp4', idempotencyKey: `v12-file-${w.id}` })).id).toBe(viaFile.id);

    const back = path.join(dir, 'b.bin');
    expect(await media.downloadToFile(viaFile.id, back)).toMatchObject({ bytes: body.length, mime: 'video/mp4' });
    expect((await fsp.readFile(back)).equals(body)).toBe(true);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

it('V12: edit and QC stream clips and renders through files; the master and its copy are still made and checked', async () => {
  const s = await workspace();
  const post = (url: string, body?: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
  const client = await post('/clients', { name: 'Stream Co', defaultPlatforms: ['youtube'] });
  const p = await post('/projects', { clientId: client.body.id, title: 'Streamed', targetSeconds: 15, videoMode: 'cheap', extraFormats: ['9x16', '1x1'] });
  expect(p.status).toBe(201);

  const media = app.get(MediaService);
  const loaded: string[] = [];
  const real = media.getBuffer.bind(media);
  const spy = jest.spyOn(media, 'getBuffer').mockImplementation(async (id: string) => {
    loaded.push(id);
    return real(id);
  });
  try {
    const r = await post(`/projects/${p.body.id}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Why bees matter', targetSeconds: 15 });
    const end = Date.now() + 300_000;
    let run: { status: string; gateReason: string | null; steps: { node: string; errorMessage: string | null }[] } | undefined;
    while (Date.now() < end) {
      run = (await s.agent.get(`${API}/runs/${r.body.runId}`)).body;
      if (['completed', 'failed'].includes(run!.status) || run!.gateReason) break;
      await new Promise((x) => setTimeout(x, 200));
    }
    if (run?.status !== 'completed') throw new Error(`run ${run?.status}: ${run?.steps.filter((x) => x.errorMessage).map((x) => `${x.node}: ${x.errorMessage}`).join('; ')}`);
  } finally {
    spy.mockRestore();
  }

  // Nothing heavy went through memory: no clip or render asset was ever loaded whole during the run.
  const heavy = await prisma.mediaAsset.findMany({ where: { id: { in: loaded }, kind: { in: ['clip', 'render'] } }, select: { id: true, kind: true } });
  expect(heavy).toEqual([]);

  // The master (9:16) and the one requested copy (1:1; the master's own shape is not copied) exist and are real videos.
  const versions = await prisma.mediaVersion.findMany({ where: { projectId: p.body.id }, orderBy: { format: 'asc' } });
  const S = Number(process.env.RENDER_WIDTH), L = Number(process.env.RENDER_HEIGHT);
  expect(versions.map((v) => ({ format: v.format, master: v.master, width: v.width, height: v.height }))).toEqual([
    { format: '1x1', master: false, ...formatSize('1x1', S, L) },
    { format: '9x16', master: true, ...formatSize('9x16', S, L) },
  ]);
  const render = app.get(RenderService);
  for (const v of versions) {
    const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: v.assetId } });
    expect(asset.sha256).toBe(v.sha256);
    expect(asset.bytes).toBe(v.sizeBytes);
    const probe = await render.probe(await media.getBuffer(v.assetId));
    expect({ width: probe.width, height: probe.height }).toEqual({ width: v.width, height: v.height });
  }
  const qc = await prisma.qcReport.findFirstOrThrow({ where: { mediaVersionId: versions.find((v) => v.master)!.id } });
  expect(['pass', 'warn']).toContain(qc.overall);
});

it('a missing hardware encoder falls back to libx264 (once per process)', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cf-v12hw-'));
  try {
    encoderState.reset();
    const out = path.join(dir, 'o.mp4');
    const build = (video: string[]) => ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10:duration=1', ...video, '-f', 'mp4', out];
    const used = await encodeWithFallback(build, 20, { signal: new AbortController().signal }, 'qsv');
    // On a box with Intel Quick Sync the hardware path may genuinely work; anywhere else it falls back.
    expect(['h264_qsv', 'libx264']).toContain(used);
    if (used === 'libx264') expect(encoderState.hardwareBroken()).toBe(true);
    const probe = await probeFile(out, new AbortController().signal);
    expect({ codec: probe.videoCodec, width: probe.width, height: probe.height }).toEqual({ codec: 'h264', width: 64, height: 64 });
    // Software only: never touches hardware.
    encoderState.reset();
    expect(await encodeWithFallback(build, 20, { signal: new AbortController().signal }, 'none')).toBe('libx264');
    expect(encoderState.hardwareBroken()).toBe(false);
  } finally {
    encoderState.reset();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
