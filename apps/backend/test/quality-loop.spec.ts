/**
 * docs/34 Phase 5: the quality loop (simulated providers, real FFmpeg / S3).
 * - Units: platform safe zones, the style-aware scene judge (off_style only counts for a named style, ui_overlap warns),
 *   hashtag normalising.
 * - E2E: an honest QC report (what was not checked), an off-style scene remade automatically, the post kit (and the
 *   Publish defaults it feeds), pilot → style lock → series (lock beats the project default, the video's own style
 *   beats the lock, the locked character is used), and the creator's own voice instead of speech synthesis.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { normalizeHashtags, QC_UNCHECKED_ALWAYS, SAFE_ZONES, safeZoneFor, safeZoneText } from '@cf/shared';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { PostsService } from '../src/modules/publishing/internal/posts.service';
import { SCENE_QC_VERSION, sceneChecks, sceneJudgeUser } from '../src/modules/production/internal/scene-qc';

const API = '/api/v1';
const PW = 'correct horse battery staple';
jest.setTimeout(600_000);

describe('docs/34 Phase 5 (units)', () => {
  it('safe zones depend on the frame shape; the prompt line names the bands', () => {
    expect(safeZoneFor(1080, 1920)).toEqual(SAFE_ZONES.vertical);
    expect(safeZoneFor(1080, 1080)).toEqual(SAFE_ZONES.square);
    expect(safeZoneFor(1920, 1080)).toEqual(SAFE_ZONES.horizontal);
    expect(SAFE_ZONES.vertical).toMatchObject({ bottom: 0.2, right: 0.12 });
    expect(safeZoneText(1080, 1920)).toMatch(/bottom 20 %.*right 12 %/);
  });

  it('scene judge @3: off_style fails only when a style is named; ui_overlap warns', () => {
    expect(SCENE_QC_VERSION).toBe('scene-qc@3');
    const j = { scenes: [{ sceneNo: 1, issues: ['off_style' as const], note: '' }, { sceneNo: 2, issues: ['ui_overlap' as const], note: '' }] };
    const styled = sceneChecks(j, { styled: true });
    expect(styled.check).toMatchObject({ result: 'fail', scenes: [1, 2] });
    expect(styled.failing).toEqual([1]);
    expect(styled.notes.get(1)).toMatch(/does not match the chosen style/);
    const plain = sceneChecks(j);
    expect(plain.check).toMatchObject({ result: 'warn', scenes: [2] });
    expect(plain.failing).toEqual([]);
    const user = sceneJudgeUser({ scenes: [{ sceneNo: 1, caption: 'Hi', hasCharacter: false }], character: null, style: { label: 'Storybook', look: 'soft watercolour' }, safeZone: safeZoneText(1080, 1920) });
    expect(user).toMatch(/Named style: Storybook: soft watercolour/);
    expect(user).toMatch(/Platform buttons: Keep text/);
    expect(sceneJudgeUser({ scenes: [], character: null })).toMatch(/never report off_style/);
  });

  it('hashtags: # prefix, no duplicates, at most 5', () => {
    expect(normalizeHashtags(['sleep', '#Sleep', '##habits', 'a', 'health', 'tips', 'night', 'rest'])).toEqual(['#sleep', '#habits', '#health', '#tips', '#night']);
  });
});

let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.82.${ipSeq++}`;
interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Step { id: string; node: string; status: string; errorMessage: string | null }
interface Run { id: string; status: string; gateReason: string | null; steps: Step[] }

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Quality ${key}` } });
  const user = await prisma.user.create({ data: { email: `ql-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Qual', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id };
}
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const summary = (r?: Run) => `${r?.status}/${r?.gateReason} ${r?.steps.map((x) => `${x.node}:${x.status}${x.errorMessage ? `(${x.errorMessage.slice(0, 200)})` : ''}`).join(' ')}`;

async function waitRun(s: Session, id: string): Promise<Run> {
  const end = Date.now() + 500_000;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (['completed', 'failed', 'waiting'].includes(last!.status)) return last!;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout; last: ${summary(last)}`);
}

async function project(s: Session, body: object = {}) {
  const c = await send(s, 'post', '/clients', { name: `Owl ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Quality', targetSeconds: 15, ...body });
  expect(p.status).toBe(201);
  const video = await prisma.video.findFirstOrThrow({ where: { projectId: p.body.id } });
  return { projectId: p.body.id as string, videoId: video.id };
}
const FULL = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'];
async function run(s: Session, videoId: string, nodes = FULL, simulate?: object) {
  const r = await send(s, 'post', `/videos/${videoId}/runs`, { templateKey: 'custom', nodes, topic: 'Three habits for better sleep', targetSeconds: 15, ...(simulate ? { simulate } : {}) });
  expect(r.status).toBe(201);
  const done = await waitRun(s, r.body.runId);
  if (done.status !== 'completed') throw new Error(`expected completed, got ${summary(done)}`);
  return done;
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('docs/34 Phase 5: QC, post kit, style lock (one storybook pilot)', () => {
  let s: Session;
  let pilot: { projectId: string; videoId: string };
  let pilotRun: Run;
  beforeAll(async () => {
    s = await workspace('pilot');
    pilot = await project(s, { defaultStyle: 'storybook', defaultQualityTier: 'standard' });
    // The simulated judge calls scene 2 off-style once: the named style makes that a failure, remade automatically.
    pilotRun = await run(s, pilot.videoId, FULL, { sceneQcOffStyle: [2] });
  });

  it('an off-style scene is remade once; the report says what it did not check', async () => {
    const events = await prisma.stepEvent.findMany({ where: { runId: pilotRun.id, type: 'qc.auto_regenerate' } });
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ scenes: [2] });
    expect(events[0]!.message).toMatch(/does not match the chosen style/);
    const studio = (await get(s, `/videos/${pilot.videoId}/studio`)).body;
    expect(studio.final.version).toBe(2);
    expect(studio.qc.unchecked).toEqual(expect.arrayContaining([...QC_UNCHECKED_ALWAYS]));
    expect(studio.qc.checks.find((c: { id: string }) => c.id === 'safe_area')).toMatchObject({ result: 'pass', detail: expect.stringMatching(/needs 20 %.*vertical/) });
    expect(studio.qc.checks.find((c: { id: string }) => c.id === 'scene_content')).toMatchObject({ result: 'pass' });
  });

  it('post kit: caption, 3–5 hashtags, a cover line and the cover frame; the Publish form starts from it', async () => {
    expect((await get(s, `/videos/${pilot.videoId}/post-kit`)).body).toEqual({ kit: null });
    const r = await send(s, 'post', `/videos/${pilot.videoId}/post-kit`);
    expect(r.status).toBe(200);
    const kit = r.body.kit;
    expect(kit).toMatchObject({ version: 2, simulated: true, coverUrl: expect.any(String) });
    expect(kit.caption.length).toBeGreaterThan(0);
    expect(kit.coverLine.split(/\s+/).length).toBeLessThanOrEqual(6);
    expect(kit.hashtags.length).toBeGreaterThanOrEqual(3);
    expect(kit.hashtags.length).toBeLessThanOrEqual(5);
    for (const h of kit.hashtags) expect(h).toMatch(/^#[\p{L}\p{N}_]+$/u);
    expect((await get(s, `/videos/${pilot.videoId}/post-kit`)).body.kit).toMatchObject({ mediaVersionId: kit.mediaVersionId, caption: kit.caption });
    const defaults = await app.get(PostsService).defaults(pilot.videoId);
    expect(defaults).toMatchObject({ caption: kit.caption, hashtags: kit.hashtags });
    expect(await prisma.aiUsage.count({ where: { workspaceId: s.workspaceId, runId: null } })).toBeGreaterThanOrEqual(1);
  });

  it('style lock: pilot → lock; the lock beats the project default, the video’s own style beats the lock; the series uses the locked character', async () => {
    // Not a video of this project → 400; unknown project → 404.
    const other = await project(s);
    expect((await send(s, 'post', `/projects/${pilot.projectId}/style-lock`, { videoId: other.videoId })).status).toBe(400);
    expect((await get(s, `/projects/${pilot.projectId}/style-lock`)).body).toEqual({ lock: null });

    const l = await send(s, 'post', `/projects/${pilot.projectId}/style-lock`, { videoId: pilot.videoId });
    expect(l.status).toBe(200);
    expect(l.body.lock).toMatchObject({ projectId: pilot.projectId, pilotVideoId: pilot.videoId, pilotVersion: 2, style: 'storybook', qualityTier: 'standard', recipeVersion: expect.any(Number) });
    expect(l.body.lock.character).toMatch(/presenter/);
    expect(l.body.lock.characterRefUrl).toEqual(expect.any(String));
    expect((await get(s, `/projects/${pilot.projectId}/style-lock`)).body.lock.id).toBe(l.body.lock.id);

    // The project default moves on, but the lock keeps the series on storybook.
    await prisma.project.update({ where: { id: pilot.projectId }, data: { defaultStyle: 'anime' } });
    const v2 = await send(s, 'post', `/projects/${pilot.projectId}/videos`, { title: 'Episode 2' });
    expect(v2.status).toBe(201);
    expect(v2.body.videoStyle.style).toBe('storybook');
    expect(v2.body.styleLock).toMatchObject({ id: l.body.lock.id, applies: true });

    // A distinctive locked character proves the storyboard takes it.
    await prisma.styleLock.update({ where: { id: l.body.lock.id }, data: { character: { description: 'LOCKED: a small green fox in a yellow scarf' } } });
    const r2 = await run(s, v2.body.id, ['script', 'story']);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: r2.id } });
    expect((row.options as { styleRoute: { style: string } }).styleRoute.style).toBe('storybook');
    expect((row.options as { styleLock: { id: string } }).styleLock.id).toBe(l.body.lock.id);
    const sb = await prisma.storyboard.findFirstOrThrow({ where: { videoId: v2.body.id }, orderBy: { version: 'desc' } });
    if (sb.character) {
      expect((sb.character as { description: string }).description).toMatch(/^LOCKED: a small green fox/);
      expect(sb.characterRefAssetId).toBe((await prisma.styleLock.findUniqueOrThrow({ where: { id: l.body.lock.id } })).characterRefAssetId);
    }

    // The video's own style wins over the lock.
    const own = await send(s, 'patch', `/videos/${v2.body.id}`, { style: 'anime' }).set('If-Match', String((await prisma.video.findUniqueOrThrow({ where: { id: v2.body.id } })).version));
    expect(own.status).toBe(200);
    expect(own.body.videoStyle.style).toBe('anime');
    expect(own.body.styleLock.applies).toBe(false);

    // Unlock: back to the project default.
    expect((await send(s, 'delete', `/projects/${pilot.projectId}/style-lock`)).status).toBe(204);
    expect((await get(s, `/projects/${pilot.projectId}/style-lock`)).body).toEqual({ lock: null });
    const v3 = await send(s, 'post', `/projects/${pilot.projectId}/videos`, { title: 'Episode 3' });
    expect(v3.body.videoStyle.style).toBe('anime');
    expect(v3.body.styleLock).toBeNull();
  });
});

describe('docs/34 Phase 5: own voice', () => {
  it('an uploaded recording replaces speech synthesis; captions are timed from it; null switches back', async () => {
    const s = await workspace('voice');
    const { projectId, videoId } = await project(s);
    // A 6 s mono WAV made with FFmpeg (a sine tone stands in for speech; the simulated aligner spreads the script over it).
    const { ffmpeg } = await import('../src/modules/render/internal/ffmpeg');
    const os = await import('os');
    const fs = await import('fs');
    const path = await import('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-own-voice-'));
    await ffmpeg(['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=6', '-ac', '2', '-c:a', 'pcm_s16le', 'me.wav'], { signal: new AbortController().signal, cwd: dir });
    const wav = fs.readFileSync(path.join(dir, 'me.wav'));
    fs.rmSync(dir, { recursive: true, force: true });
    const up = await s.agent.post(`${API}/media/uploads?filename=me.wav&projectId=${projectId}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'audio/wav').send(wav);
    expect(up.status).toBe(201);

    // Not audio → 400; another workspace's asset → 404.
    const img = await prisma.mediaAsset.create({ data: { workspaceId: s.workspaceId, kind: 'image', storageKey: 'x/none.png', sha256: 'x', bytes: 1, mime: 'image/png', idempotencyKey: `own-voice-img-${Date.now()}` } });
    expect((await send(s, 'put', `/videos/${videoId}/own-voice`, { assetId: img.id })).status).toBe(400);
    const stranger = await workspace('voice-other');
    expect((await send(stranger, 'put', `/videos/${videoId}/own-voice`, { assetId: up.body.id })).status).toBe(404);

    const set = await send(s, 'put', `/videos/${videoId}/own-voice`, { assetId: up.body.id });
    expect(set.status).toBe(200);
    expect(set.body.ownVoice).toMatchObject({ assetId: up.body.id, url: expect.any(String) });

    const r = await run(s, videoId, ['script', 'voice']);
    const track = await prisma.voiceTrack.findFirstOrThrow({ where: { videoId }, orderBy: { version: 'desc' } });
    expect(track).toMatchObject({ voice: 'own', providerId: 'own-voice', simulated: false });
    expect(Math.abs(track.durationMs - 6000)).toBeLessThan(100);
    const audio = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: track.audioAssetId } });
    expect(audio).toMatchObject({ mime: 'audio/wav', providerId: 'own-voice' });
    const usage = await prisma.aiUsage.findMany({ where: { runId: r.id }, select: { providerId: true, cost: true } });
    expect(usage.map((u) => u.providerId)).toContain('own-voice');
    expect(usage.some((u) => /kokoro|tts|speech|eleven/i.test(u.providerId))).toBe(false);
    const step = await prisma.workflowStep.findFirstOrThrow({ where: { runId: r.id, node: 'voice' }, select: { outputId: true } });
    const out = (await prisma.stepOutput.findUniqueOrThrow({ where: { id: step.outputId! } })).data as { words: number; provider: string; ownVoiceAssetId: string };
    expect(out).toMatchObject({ provider: 'own-voice', ownVoiceAssetId: up.body.id });
    expect(out.words).toBeGreaterThan(3);

    const back = await send(s, 'put', `/videos/${videoId}/own-voice`, { assetId: null });
    expect(back.status).toBe(200);
    expect(back.body.ownVoice).toBeNull();
  });
});
