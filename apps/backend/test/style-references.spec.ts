/**
 * docs/27 phase A, style references: measuring helpers, the ffmpeg measurement of a real video (cuts, pace, palette,
 * loudness, contact sheets) and an image, and the API end to end (upload → add with rights confirmation → the worker
 * analyses it → view; limits, duplicates, wrong types, too-long videos, retry, delete).
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import type { StyleReferenceView } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { RenderService } from '../src/modules/render/public';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';
import { aspectOf, detectCuts, energyOf, keyframeTimes, paletteOf } from '../src/modules/render/internal/reference';

jest.setTimeout(300_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-style-'));
const sig = () => new AbortController().signal;

/** A 9:16 video of four flat colour shots (three hard cuts at 1.5 / 3 / 4.5 s) with a tone, and a PNG. */
function fixtures() {
  const video = path.join(TMP, 'ref.mp4');
  const colours = ['0xE6194B', '0x3CB44B', '0x4363D8', '0xF58231'];
  execFileSync(FFMPEG_PATH, [
    '-y', '-loglevel', 'error',
    ...colours.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=270x480:d=1.5:r=30`]),
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-filter_complex', `${colours.map((_, i) => `[${i}:v]`).join('')}concat=n=4:v=1:a=0[v]`,
    '-map', '[v]', '-map', '4:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video,
  ]);
  const long = path.join(TMP, 'long.mp4');
  execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=95:r=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', long]);
  const image = path.join(TMP, 'ref.png');
  execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x101522:s=300x300', '-vf', 'drawbox=x=0:y=0:w=150:h=300:color=0xFF3D6E:t=fill', '-frames:v', '1', image]);
  return { video: fs.readFileSync(video), long: fs.readFileSync(long), image: fs.readFileSync(image) };
}
const F = fixtures();
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

describe('docs/27: measuring helpers', () => {
  it('names common aspect ratios', () => {
    expect(aspectOf(1080, 1920)).toBe('9:16');
    expect(aspectOf(1920, 1080)).toBe('16:9');
    expect(aspectOf(1080, 1350)).toBe('4:5');
    expect(aspectOf(1000, 700)).toBe('10:7');
  });
  it('energy follows cut rate and motion', () => {
    expect(energyOf(40, 0.01)).toBe('punchy');
    expect(energyOf(15, 0.01)).toBe('medium');
    expect(energyOf(4, 0.01)).toBe('calm');
    expect(energyOf(null, null)).toBeNull();
  });
  it('keyframes follow the cuts, one a second, thinned to the cap', () => {
    // Post-cut frames win; a per-second frame within 0.4 s of one is dropped (2 next to 1.65, 3 next to 3.15, 5 next to 4.65).
    expect(keyframeTimes(6, [1.5, 3, 4.5], 27)).toEqual([0.1, 1, 1.65, 3.15, 4, 4.65]);
    expect(keyframeTimes(90, [], 27)).toHaveLength(27);
  });
  it('cuts: big scores and lone spikes count; animation inside a shot does not', () => {
    const at = (spikes: Record<number, number>) => Array.from({ length: 180 }, (_, f) => ({ t: f / 30, s: spikes[f] ?? 0.004 }));
    // From a real graphics reel: a cut on the same dark background scores 0.09–0.23 as a single frame; an entrance
    // animation scores 0.08, 0.05, 0.05 on consecutive frames.
    expect(detectCuts(at({ 17: 0.085, 18: 0.052, 19: 0.051, 60: 0.15, 120: 0.088, 150: 0.9 }))).toEqual([2, 4, 5]);
  });

  it('palette finds the two flat colours, most common first', () => {
    const px = Buffer.alloc(100 * 3);
    for (let i = 0; i < 100; i++) px.set(i < 70 ? [16, 21, 34] : [255, 61, 110], i * 3);
    expect(paletteOf(px)).toEqual(['#101522', '#FF3D6E']);
  });
});

describe('docs/27: RenderService.measureReference', () => {
  const WORK = path.join(TMP, 'work');
  let svc: RenderService;
  beforeAll(async () => { svc = new RenderService({ workDir: WORK, concurrency: 1, motionPages: 1 }); await svc.onModuleInit(); });
  afterAll(async () => { await svc.onModuleDestroy(); });

  it('a video: cuts, pace, palette, loudness and 3×3 contact sheets', async () => {
    const r = await svc.measureReference(F.video, 'video', { maxVideoSeconds: 90, maxKeyframes: 27 }, sig());
    const m = r.measurements;
    expect(m).toMatchObject({ width: 270, height: 480, aspect: '9:16', cuts: 3, hasAudio: true });
    expect(m.durationS).toBeCloseTo(6, 0);
    expect(m.shotSecondsMedian).toBeCloseTo(1.5, 1);
    expect(m.cutsPerMinute).toBeCloseTo(30, 0);
    expect(m.firstCutS).toBeCloseTo(1.5, 1);
    expect(m.energy).toBe('punchy');
    expect(m.palette.length).toBeGreaterThanOrEqual(4);
    expect(m.loudnessLufs).not.toBeNull();
    expect(r.sheets.length).toBe(1); // 6 s → 9 keyframes → one sheet
    expect(r.sheets[0]!.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(r.sheets[0]!.fromS).toBe(0.1);
  });

  it('an image: colours and one sheet, no video numbers', async () => {
    const r = await svc.measureReference(F.image, 'image', { maxVideoSeconds: 90, maxKeyframes: 27 }, sig());
    expect(r.measurements).toMatchObject({ aspect: '1:1', base: 'dark', cuts: null, energy: null, durationS: null });
    // Scaling shifts values by a step or two: compare by distance.
    const near = (a: string, b: string) => Math.hypot(...[1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16))) < 12;
    for (const want of ['#101522', '#FF3D6E']) expect(r.measurements.palette.some((p) => near(p, want))).toBe(true);
    expect(r.sheets).toHaveLength(1);
  });

  it('a video over the limit fails for good with a readable message', async () => {
    await expect(svc.measureReference(F.long, 'video', { maxVideoSeconds: 90, maxKeyframes: 27 }, sig())).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/up to 90 seconds/) });
  });
});

describe('docs/27: style references API', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let agent: ReturnType<typeof request.agent>;
  let csrf: string;
  let projectId: string;
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  const upload = async (buf: Buffer, mime: string, name: string) => {
    const r = await agent.post(`${API}/media/uploads?filename=${name}&projectId=${projectId}`).set('X-CSRF-Token', csrf).set('Content-Type', mime).send(buf);
    expect(r.status).toBe(201);
    return r.body.id as string;
  };
  const add = (assetId: string, rightsConfirmed: unknown = true) => agent.post(`${API}/projects/${projectId}/style-references`).set('X-CSRF-Token', csrf).send({ assetId, rightsConfirmed });
  const settle = async (id: string): Promise<StyleReferenceView> => {
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      const items = (await agent.get(`${API}/projects/${projectId}/style-references`)).body.items as StyleReferenceView[];
      const r = items.find((x) => x.id === id)!;
      if (r.status === 'ready' || r.status === 'failed') return r;
      await new Promise((res) => setTimeout(res, 300));
    }
    throw new Error('analysis did not finish');
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    const ws = (await prisma.workspace.create({ data: { name: 'Style refs' } })).id;
    const u = await prisma.user.create({ data: { email: `style-${Date.now()}@test.local`, name: 'Style', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    agent = request.agent(app.getHttpServer());
    csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.70.2.1').send({ email: u.email, password: PW })).body.csrfToken as string;
    const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Style Co', defaultPlatforms: ['youtube'] })).body.id;
    projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Looks like these' })).body.id;
  });

  it('adds a video and an image, analyses them, and shows numbers and sheets', async () => {
    const v = await add(await upload(F.video, 'video/mp4', 'ref.mp4'));
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ kind: 'video', status: 'queued', name: 'ref.mp4' });
    const i = await add(await upload(F.image, 'image/png', 'ref.png'));
    expect(i.status).toBe(201);

    const rv = await settle(v.body.id);
    expect(rv.status).toBe('ready');
    expect(rv.measurements).toMatchObject({ cuts: 3, aspect: '9:16', energy: 'punchy' });
    expect(rv.sheets).toHaveLength(1);
    expect(rv.sheets[0]).toMatchObject({ fromS: 0.1 });
    expect((await agent.get(rv.sheets[0]!.url.replace(/^.*\/api\/v1/, API))).status).toBe(302);
    const ri = await settle(i.body.id);
    expect(ri).toMatchObject({ status: 'ready', kind: 'image', measurements: { base: 'dark' } });

    const audit = await prisma.auditLog.findMany({ where: { action: 'style_reference.add', targetId: projectId } });
    expect(audit).toHaveLength(2);
    expect(audit[0]!.after).toMatchObject({ rightsConfirmed: true });
  });

  it('refuses a missing rights confirmation, a duplicate, a wrong type and a fourth reference', async () => {
    const png = await upload(F.image, 'image/png', 'again.png');
    expect((await add(png, false)).status).toBe(400);
    const existing = (await prisma.styleReference.findFirstOrThrow({ where: { projectId } })).assetId;
    expect((await add(existing)).status).toBe(409);
    const wav = await upload(Buffer.from('RIFF....WAVEfmt '), 'audio/wav', 'a.wav');
    expect((await add(wav)).status).toBe(400);
    const long = await add(await upload(F.long, 'video/mp4', 'long.mp4'));
    expect(long.status).toBe(201); // the third one is allowed…
    expect((await add(png)).status).toBe(409); // …a fourth is not

    // The 95 s video fails for good, with the reason; retry queues it again (and it fails again).
    const failed = await settle(long.body.id);
    expect(failed).toMatchObject({ status: 'failed', error: expect.stringMatching(/up to 90 seconds/) });
    const retried = await agent.post(`${API}/projects/${projectId}/style-references/${long.body.id}/retry`).set('X-CSRF-Token', csrf);
    expect(retried.status).toBe(201);
    expect(retried.body.status).toBe('queued');
    expect((await settle(long.body.id)).status).toBe('failed');

    // Remove it; then there is room again.
    expect((await agent.delete(`${API}/projects/${projectId}/style-references/${long.body.id}`).set('X-CSRF-Token', csrf)).status).toBe(204);
    expect((await add(png)).status).toBe(201);
  });

  it('another workspace cannot see or change them', async () => {
    const ws2 = (await prisma.workspace.create({ data: { name: 'Other' } })).id;
    const u2 = await prisma.user.create({ data: { email: `style2-${Date.now()}@test.local`, name: 'Other', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws2, userId: u2.id, role: 'owner' } });
    const other = request.agent(app.getHttpServer());
    const c2 = (await other.post(`${API}/auth/login`).set('X-Forwarded-For', '10.70.2.2').send({ email: u2.email, password: PW })).body.csrfToken as string;
    expect((await other.get(`${API}/projects/${projectId}/style-references`)).status).toBe(404);
    const ref = await prisma.styleReference.findFirstOrThrow({ where: { projectId } });
    expect((await other.delete(`${API}/projects/${projectId}/style-references/${ref.id}`).set('X-CSRF-Token', c2)).status).toBe(404);
  });
});
