/**
 * G3 (docs/22), FR-REN-02 trim: cut the start / end of a scene's clip in the final assembly only. The voice keeps its
 * timing (the video stays as long as the voice), later scenes move up, and only Edit & render runs again.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { RenderService } from '../src/modules/render/public';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';
import { crc32 } from '../src/platform/zip';
import { deflateSync } from 'node:zlib';

jest.setTimeout(400_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';
const sig = () => new AbortController().signal;

function png(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgba).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
/** Silent 16-bit mono WAV. */
function silence(ms: number): Buffer {
  const sr = 24_000, n = Math.round((ms / 1000) * sr), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'ascii'); b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(n * 2, 40);
  return b;
}
/** The centre pixel's [r, g, b] at time t. */
function pixelAt(mp4: Buffer, t: number): number[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-'));
  try {
    fs.writeFileSync(path.join(dir, 'v.mp4'), mp4);
    const raw = execFileSync(FFMPEG_PATH, ['-loglevel', 'error', '-ss', String(t), '-i', 'v.mp4', '-frames:v', '1', '-vf', 'crop=2:2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { cwd: dir });
    return [raw[0]!, raw[1]!, raw[2]!];
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const isRed = ([r, g, b]: number[]) => r! > 150 && g! < 90 && b! < 90;
const isBlue = ([r, g, b]: number[]) => b! > 150 && r! < 90 && g! < 90;

describe('FR-REN-02: scene trim', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('assembly: a trimmed scene ends early, the next one moves up, the length stays the voice length', async () => {
    const render = app.get(RenderService);
    const dot = png(2, 2, [0, 0, 0, 0]);
    const card = (bg: string) => render.logoCard(dot, { durationMs: 2000, width: 108, height: 192, fps: 30, background: bg }, sig());
    const [red, blue] = [await card('#E01010'), await card('#1010E0')];
    const base = { clips: [red, blue], voiceWav: silence(4000), music: null, width: 108, height: 192, fps: 30 };
    const plain = await render.assemble(base, sig());
    expect(isRed(pixelAt(plain.mp4, 1.5))).toBe(true); // untrimmed: red until 2 s
    const cut = await render.assemble({ ...base, clipTrims: [{ startS: 0, endS: 1 }, null] }, sig());
    expect(isBlue(pixelAt(cut.mp4, 1.5))).toBe(true); // red cut to 1 s: blue from 1 s
    expect(Math.abs(cut.durationMs - 4000)).toBeLessThanOrEqual(50);
    expect(Math.abs(plain.durationMs - 4000)).toBeLessThanOrEqual(50);
  });

  it('trims are saved on the video (validated, versioned) and only Edit & render runs again', async () => {
    const ws = (await prisma.workspace.create({ data: { name: 'Trim' } })).id;
    const u = await prisma.user.create({ data: { email: `trim-${Date.now()}@test.local`, name: 'Trim', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.74.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
    const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Trim Co', defaultPlatforms: ['youtube'] })).body.id;
    const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Trimmed', targetSeconds: 15 })).body.id;
    const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit'], topic: 'Shorter scenes, same story', targetSeconds: 15 });
    const runId = r.body.runId as string;
    const editOut = async () => {
      const s = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'edit' } });
      return s.outputId ? (await prisma.stepOutput.findUniqueOrThrow({ where: { id: s.outputId } })).data as { mediaVersionId: string; durationMs: number; sceneTrims: unknown[] } : null;
    };
    const settle = async (done: () => Promise<boolean>) => {
      for (const end = Date.now() + 240_000; Date.now() < end;) {
        const st = (await agent.get(`${API}/runs/${runId}`)).body.status;
        if (st === 'failed') throw new Error('run failed');
        if (st === 'completed' && (await done())) return;
        await new Promise((res) => setTimeout(res, 250));
      }
      throw new Error('timeout');
    };
    await settle(async () => !!(await editOut()));
    const first = (await editOut())!;
    expect(first.sceneTrims).toEqual([]);
    const videoId = (await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } })).videoId!;
    const tasksBefore = await prisma.stepTask.count({ where: { step: { runId, node: 'video' } } });
    const imageOutputsBefore = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'image' }, select: { outputId: true, regen: true } });

    const v = (await agent.get(`${API}/videos/${videoId}`)).body;
    const patch = (body: object, version: number) => agent.patch(`${API}/videos/${videoId}`).set('X-CSRF-Token', csrf).set('If-Match', `"v${version}"`).send(body);
    expect((await patch({ sceneTrims: [{ sceneNo: 1, startMs: 500, endMs: 0 }, { sceneNo: 1, startMs: 0, endMs: 300 }] }, v.version)).status).toBe(400);
    expect((await patch({ sceneTrims: [{ sceneNo: 1, startMs: -1, endMs: 0 }] }, v.version)).status).toBe(400);
    const ok = await patch({ sceneTrims: [{ sceneNo: 1, startMs: 800, endMs: 400 }, { sceneNo: 2, startMs: 0, endMs: 0 }] }, v.version);
    expect(ok.status).toBe(200);
    expect(ok.body.sceneTrims).toEqual([{ sceneNo: 1, startMs: 800, endMs: 400 }]); // no-op trims are dropped

    expect((await agent.post(`${API}/runs/${runId}/steps/edit/commands`).set('X-CSRF-Token', csrf).send({ command: 'regenerate' })).status).toBe(201);
    await settle(async () => { const o = await editOut(); return !!o && o.mediaVersionId !== first.mediaVersionId; });
    const second = (await editOut())!;
    expect(second.sceneTrims).toEqual([{ sceneNo: 1, startMs: 800, endMs: 400 }]);
    expect(Math.abs(second.durationMs - first.durationMs)).toBeLessThanOrEqual(100); // the voice sets the length
    // Nothing upstream was made again.
    expect(await prisma.stepTask.count({ where: { step: { runId, node: 'video' } } })).toBe(tasksBefore);
    expect(await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'image' }, select: { outputId: true, regen: true } })).toEqual(imageOutputsBefore);
    const versions = await prisma.mediaVersion.findMany({ where: { videoId, format: '9x16' }, orderBy: { version: 'asc' } });
    expect(versions.map((x) => x.version)).toEqual([1, 2]);
    expect(versions[0]!.sha256).not.toBe(versions[1]!.sha256);
  });
});
