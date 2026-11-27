/**
 * G2 (docs/22), FR-VID-02 through the real pipeline (simulation mode, real FFmpeg + S3): a Cheap project with stock
 * footage on uses a stock clip per scene (conformed to the scene, source and licence kept on the asset); when every
 * stock provider is down the scenes fall back to the Ken Burns still and the run still completes.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const W = Number(process.env.RENDER_WIDTH);
const H = Number(process.env.RENDER_HEIGHT);
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
jest.setTimeout(240_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Run { id: string; status: string; gateReason: string | null; steps: { id: string; node: string; status: string; errorMessage: string | null }[] }
const send = (s: Session, method: 'post' | 'put' | 'patch', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Stock ${key}`, defaultVideoMode: 'cheap' } });
  const user = await prisma.user.create({ data: { email: `stock-${key}-${Date.now()}@test.local`, name: 'Sto', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.66.${ipSeq++}`).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id };
}
async function cheapProjectWithStock(s: Session) {
  const c = await send(s, 'post', '/clients', { name: `Brew ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Stock project', videoMode: 'cheap', targetSeconds: 15, stockFootage: true });
  expect(p.status).toBe(201);
  expect(p.body.stockFootage).toBe(true);
  return p.body.id as string;
}
async function produce(s: Session, projectId: string): Promise<Run> {
  const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'A barista pouring latte art in a cosy café', targetSeconds: 15 });
  expect(r.status).toBe(201);
  const end = Date.now() + 200_000;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${r.body.runId}`)).body;
    if (last && ['completed', 'failed', 'waiting'].includes(last.status)) return last;
    await new Promise((res) => setTimeout(res, 150));
  }
  throw new Error(`timeout: ${last?.status} ${last?.steps.map((x) => `${x.node}:${x.status}${x.errorMessage ? `(${x.errorMessage})` : ''}`).join(' ')}`);
}
const videoTasks = async (run: Run) => prisma.stepTask.findMany({ where: { stepId: run.steps.find((x) => x.node === 'video')!.id }, orderBy: { sceneNo: 'asc' } });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

describe('FR-VID-02: stock footage in Cheap mode', () => {
  it('each scene uses a stock clip from the first stock provider, fitted to the scene, with source + licence on the asset', async () => {
    const s = await workspace('on');
    const projectId = await cheapProjectWithStock(s);
    const run = await produce(s, projectId);
    expect(run.status).toBe('completed');
    const tasks = await videoTasks(run);
    expect(tasks.length).toBe(3);
    const media = app.get(MediaService);
    const render = app.get(RenderService);
    const sb = (await get(s, `/projects/${projectId}/storyboard`)).body;
    for (const t of tasks) {
      const out = t.output as { providerId: string; clipAssetId: string; stock?: { query: string; sourceUrl: string; licence: string } };
      expect(out.providerId).toBe('pexels');
      expect(out.stock?.query).toBeTruthy();
      expect(out.stock?.sourceUrl).toBe('simulated:pexels');
      const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: out.clipAssetId } });
      expect(asset.licence).toMatch(/^Simulated Pexels videos/);
      const clip = await render.probe(await media.getBuffer(out.clipAssetId));
      const want = sb.scenes.find((x: { sceneNo: number }) => x.sceneNo === t.sceneNo).durationMs;
      expect(clip).toMatchObject({ width: W, height: H, audioCodec: null });
      expect(Math.abs(clip.durationMs - want)).toBeLessThanOrEqual(34);
    }
    // Usage is recorded per stock search (free).
    expect(await prisma.aiUsage.count({ where: { runId: run.id, providerId: 'pexels' } })).toBe(3);
  });

  it('every stock provider down: scenes fall back to the Ken Burns still and the run still completes', async () => {
    const s = await workspace('down');
    for (const id of ['pexels', 'pixabay']) expect((await send(s, 'put', `/ai/providers/${id}/simulation`, { fault: 'down' })).status).toBe(200);
    const run = await produce(s, await cheapProjectWithStock(s));
    expect(run.status).toBe('completed');
    for (const t of await videoTasks(run)) {
      const out = t.output as { providerId: string; stock?: unknown };
      expect(out.providerId).toBe('ffmpeg-kenburns');
      expect(out.stock).toBeUndefined();
    }
  });

  it('FR-MED-03: a library picture and a library clip replace scene visuals; only this workspace\'s pictures/clips are accepted', async () => {
    const s = await workspace('lib');
    const c = await send(s, 'post', '/clients', { name: 'Lib', defaultPlatforms: ['youtube'] });
    const projectId = (await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Library scenes', videoMode: 'cheap', targetSeconds: 15 })).body.id as string;
    const first = await produce(s, projectId);
    expect(first.status).toBe('completed');

    // A picture and a 2 s clip in the Media Library.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const pic = await s.agent.post(`${API}/media/uploads?filename=hero.png&projectId=${projectId}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'image/png').send(png);
    const { ffmpeg } = await import('../src/modules/render/internal/ffmpeg');
    const os = await import('os'); const fs = await import('fs'); const path = await import('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-lib-'));
    await ffmpeg(['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x568:rate=25', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', 'clip.mp4'], { signal: new AbortController().signal, cwd: dir });
    const vid = await s.agent.post(`${API}/media/uploads?filename=broll.mp4&projectId=${projectId}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'video/mp4').send(fs.readFileSync(path.join(dir, 'clip.mp4')));
    fs.rmSync(dir, { recursive: true, force: true });
    expect([pic.status, vid.status]).toEqual([201, 201]);

    // Wrong kinds and other workspaces are refused; the right ones make a new storyboard version each.
    const sceneId = async (n: number) => (await get(s, `/projects/${projectId}/storyboard`)).body.scenes.find((x: { sceneNo: number }) => x.sceneNo === n).id as string;
    const voiceAsset = await prisma.mediaAsset.findFirstOrThrow({ where: { projectId, mime: { startsWith: 'audio/' } } });
    expect((await send(s, 'patch', `/scenes/${await sceneId(2)}`, { assetId: voiceAsset.id })).status).toBe(400);
    const other = await workspace('lib-other');
    expect((await send(other, 'patch', `/scenes/${await sceneId(2)}`, { assetId: pic.body.id })).status).toBe(404);
    const v2 = await send(s, 'patch', `/scenes/${await sceneId(2)}`, { assetId: pic.body.id });
    expect(v2.status).toBe(200);
    expect(v2.body.scenes.find((x: { sceneNo: number }) => x.sceneNo === 2).asset).toMatchObject({ id: pic.body.id, kind: 'image' });
    const v3 = await send(s, 'patch', `/scenes/${await sceneId(3)}`, { assetId: vid.body.id });
    // Editing scene 3 keeps scene 2's choice on the new version.
    expect(v3.body.scenes.find((x: { sceneNo: number }) => x.sceneNo === 2).asset?.id).toBe(pic.body.id);
    expect(v3.body.scenes.find((x: { sceneNo: number }) => x.sceneNo === 3).asset).toMatchObject({ id: vid.body.id, kind: 'video' });

    // Re-make the visuals from the latest storyboard: scene 2 uses the picture, scene 3 the clip (fitted), scene 1 generates.
    const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['image', 'video', 'edit', 'qc'] });
    expect(r.status).toBe(201);
    let run: Run | undefined;
    for (const end = Date.now() + 200_000; Date.now() < end;) {
      run = (await get(s, `/runs/${r.body.runId}`)).body;
      if (run && ['completed', 'failed', 'waiting'].includes(run.status)) break;
      await new Promise((res) => setTimeout(res, 150));
    }
    expect(run?.status).toBe('completed');
    const images = await prisma.stepTask.findMany({ where: { stepId: run!.steps.find((x) => x.node === 'image')!.id }, orderBy: { sceneNo: 'asc' } });
    expect(images.map((t) => (t.output as { providerId: string }).providerId)).toEqual([expect.not.stringMatching(/^media-library$/), 'media-library', 'media-library']);
    expect((images[1]!.output as { imageAssetId: string }).imageAssetId).toBe(pic.body.id);
    const clips = await videoTasks(run!);
    expect((clips[2]!.output as { providerId: string; libraryAssetId: string }).providerId).toBe('media-library');
    expect((clips[2]!.output as { libraryAssetId: string }).libraryAssetId).toBe(vid.body.id);
    expect((clips[1]!.output as { providerId: string }).providerId).toBe('ffmpeg-kenburns'); // a picture still moves like Cheap
    const sb = (await get(s, `/projects/${projectId}/storyboard`)).body;
    const render = app.get(RenderService);
    const clip3 = await render.probe(await app.get(MediaService).getBuffer((clips[2]!.output as { clipAssetId: string }).clipAssetId));
    expect(Math.abs(clip3.durationMs - sb.scenes[2].durationMs)).toBeLessThanOrEqual(34);
    expect(clip3).toMatchObject({ width: W, height: H });
  });

  it('FR-SB-03: one character reference per storyboard, made once and attached to every character scene', async () => {
    const s = await workspace('char');
    const c = await send(s, 'post', '/clients', { name: 'Char', defaultPlatforms: ['youtube'] });
    const projectId = (await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Character scenes', videoMode: 'cheap', targetSeconds: 15 })).body.id as string;
    expect((await produce(s, projectId)).status).toBe('completed');
    // Make the storyboard's character deterministic: scenes 1 and 3 show the presenter, scene 2 does not.
    const sb = await prisma.storyboard.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' }, include: { scenes: true } });
    await prisma.storyboard.update({ where: { id: sb.id }, data: { character: { description: 'The same presenter: early 30s, navy sweater, warm smile.' }, characterRefAssetId: null } });
    for (const sc of sb.scenes) await prisma.scene.update({ where: { id: sc.id }, data: { hasCharacter: sc.sceneNo !== 2 } });

    const r = await send(s, 'post', `/projects/${projectId}/runs`, { templateKey: 'custom', nodes: ['image', 'video', 'edit', 'qc'] });
    let run: Run | undefined;
    for (const end = Date.now() + 200_000; Date.now() < end;) {
      run = (await get(s, `/runs/${r.body.runId}`)).body;
      if (run && ['completed', 'failed', 'waiting'].includes(run.status)) break;
      await new Promise((res) => setTimeout(res, 150));
    }
    expect(run?.status).toBe('completed');
    const ref = (await prisma.storyboard.findUniqueOrThrow({ where: { id: sb.id } })).characterRefAssetId;
    expect(ref).toBeTruthy();
    const images = await prisma.stepTask.findMany({ where: { stepId: run!.steps.find((x) => x.node === 'image')!.id }, orderBy: { sceneNo: 'asc' } });
    expect(images.map((t) => (t.output as { characterRefAssetId?: string }).characterRefAssetId ?? null)).toEqual([ref, null, ref]);
    // Exactly one reference image exists for the storyboard, however the parallel scenes raced.
    expect(await prisma.mediaAsset.count({ where: { idempotencyKey: `${sb.id}:character-ref` } })).toBe(1);
    const view = (await get(s, `/projects/${projectId}/storyboard`)).body;
    expect(view.characterRef).toMatchObject({ id: ref });
  });

  it('stock footage off (the default): no stock search at all', async () => {
    const s = await workspace('off');
    const c = await send(s, 'post', '/clients', { name: 'Plain', defaultPlatforms: ['youtube'] });
    const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'No stock', videoMode: 'cheap', targetSeconds: 15 });
    expect(p.body.stockFootage).toBe(false);
    const run = await produce(s, p.body.id);
    expect(run.status).toBe('completed');
    expect(await prisma.aiUsage.count({ where: { runId: run.id, providerId: { in: ['pexels', 'pixabay'] } } })).toBe(0);
  });
});
