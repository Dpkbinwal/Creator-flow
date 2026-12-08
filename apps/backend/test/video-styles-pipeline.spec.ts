/**
 * docs/34 Phase 2: named video styles in the real pipeline (simulated providers, real FFmpeg / Chromium / S3).
 * - Units: hero scene choice, lane → scene mode, the two style kits (comic panels, low-poly 3D), kits never chosen for
 *   un-styled videos, finishing passes keep each clip's size and exact frame count.
 * - E2E: a Pro claymation video (AI motion on the hero scenes via the style's fal models, stepped-frame finish, keyframes
 *   from the style's LoRA model), a Standard sketch video (every scene drawn in the sketch kit) and a Standard retro
 *   low-poly video (the canvas kit through the real Motion validator and renderer).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { laneSceneMode, pickHeroScenes } from '@cf/shared';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { buildPreset, choosePreset, KIT_PRESET_IDS } from '../src/modules/production/internal/presets';
import { RenderService } from '../src/modules/render/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const W = Number(process.env.RENDER_WIDTH);
const H = Number(process.env.RENDER_HEIGHT);
jest.setTimeout(300_000);

describe('docs/34: hero scenes and lanes (units)', () => {
  const sc = (ms: number[]) => ms.map((durationMs, i) => ({ sceneNo: i + 1, durationMs }));
  it('hook first, then the last scene, then the longest, within the budget; always the hook', () => {
    expect(pickHeroScenes(sc([4000, 6000, 9000, 5000]), 9)).toEqual([1, 4]);
    expect(pickHeroScenes(sc([4000, 6000, 9000, 5000]), 20)).toEqual([1, 3, 4]);
    expect(pickHeroScenes(sc([4000, 6000, 9000, 5000]), 3)).toEqual([1]);
    expect(pickHeroScenes(sc([4000, 6000]), 0)).toEqual([]);
    expect(pickHeroScenes(sc([4000, 3000, 3000, 2000]), 9)).toEqual([1, 2, 4]); // the 2nd longest fits after hook + CTA
  });
  it('lanes: code → motion, hybrid → cheap, AI video → premium only on heroes', () => {
    expect(laneSceneMode('code', true)).toBe('motion');
    expect(laneSceneMode('hybrid', true)).toBe('cheap');
    expect(laneSceneMode('ai_video', true)).toBe('premium');
    expect(laneSceneMode('ai_video', false)).toBe('cheap');
  });
});

describe('docs/34: style kits (units)', () => {
  const input = (extra: object = {}) => ({
    sceneNo: 2, caption: 'Sleep beats coffee', narration: 'Your brain cleans itself at night. Coffee only hides the debt. Sleep pays it back.',
    durationS: 4, width: 1080, height: 1920, palette: { bg: '#101018', fg: '#f5f3ee', accent: '#e8504a' }, style: 'x', brandName: 'Lumen',
    words: [], instructions: null, seed: 's1', ...extra,
  });
  it('comic_panel and lowpoly_3d build self-contained pages on the Motion contract, in any frame shape', () => {
    for (const [w, h] of [[1080, 1920], [1920, 1080], [1080, 1080]]) {
      const comic = buildPreset('comic_panel', { title: 'Sleep wins', panels: ['Your brain cleans itself at night.', 'Coffee only hides the debt.'] }, input({ width: w, height: h }));
      const poly = buildPreset('lowpoly_3d', { title: 'Sleep beats coffee', subtitle: 'Your brain cleans itself at night.', shape: 'mountain' }, input({ width: w, height: h }));
      for (const b of [comic, poly]) {
        expect(b.ok).toBe(true);
        const html = (b as { html: string }).html;
        expect(html).toContain('window.__cf');
        expect(html).not.toMatch(/https?:\/\//);
      }
    }
    expect(buildPreset('comic_panel', { panels: [] }, input()).ok).toBe(false);
  });
  it('kits are chosen only when the style allows them; never for an un-styled video', () => {
    for (let seed = 0; seed < 60; seed++) expect(KIT_PRESET_IDS).not.toContain(choosePreset(input({ sceneNo: 1 + (seed % 4) }) as never, seed).preset);
    expect(choosePreset(input({ allowedPresets: ['lowpoly_3d'] }) as never, 3).preset).toBe('lowpoly_3d');
    expect(choosePreset(input({ allowedPresets: ['comic_panel'] }) as never, 3).preset).toBe('comic_panel');
  });
});

let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.66.${ipSeq++}`;
interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Step { id: string; node: string; status: string; errorMessage: string | null }
interface Run { id: string; status: string; gateReason: string | null; costActual: number; steps: Step[] }

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Styles ${key}` } });
  const user = await prisma.user.create({ data: { email: `st-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'Sty', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id };
}
const send = (s: Session, method: 'post' | 'put' | 'patch', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const summary = (r?: Run) => `${r?.status}/${r?.gateReason} ${r?.steps.map((x) => `${x.node}:${x.status}${x.errorMessage ? `(${x.errorMessage.slice(0, 200)})` : ''}`).join(' ')}`;

async function waitRun(s: Session, id: string): Promise<Run> {
  const end = Date.now() + 240_000;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (['completed', 'failed', 'waiting'].includes(last!.status)) return last!;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout; last: ${summary(last)}`);
}

/** A project with a named style; returns the finished run (script → … → QC, 15 s, 3 scenes). */
async function styledRun(key: string, project: object, video: object = {}) {
  const s = await workspace(key);
  const c = await send(s, 'post', '/clients', { name: `Fox ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
  const p = await send(s, 'post', '/projects', { clientId: c.body.id, title: 'Styled', targetSeconds: 15, ...project });
  expect(p.status).toBe(201);
  if (Object.keys(video).length) {
    const v = await prisma.video.findFirstOrThrow({ where: { projectId: p.body.id } });
    const u = await send(s, 'patch', `/videos/${v.id}`, video).set('If-Match', String(v.version));
    expect([200, 204]).toContain(u.status);
  }
  const r = await send(s, 'post', `/projects/${p.body.id}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Three habits for better sleep', targetSeconds: 15 });
  expect(r.status).toBe(201);
  const run = await waitRun(s, r.body.runId);
  if (run.status !== 'completed') throw new Error(`expected completed, got ${summary(run)}`);
  const tasks = async (node: string) => prisma.stepTask.findMany({ where: { stepId: run.steps.find((x) => x.node === node)!.id }, orderBy: { sceneNo: 'asc' } });
  return { s, run, projectId: p.body.id as string, tasks };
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

describe('docs/34: finishing passes (real FFmpeg)', () => {
  it('every pass keeps the clip size and its exact frame count', async () => {
    const render = app.get(RenderService);
    const sig = new AbortController().signal;
    // A plain test clip: 2 s at the test render size.
    const { ffmpeg } = await import('../src/modules/render/internal/ffmpeg');
    const os = await import('os');
    const fs = await import('fs');
    const path = await import('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-fx-'));
    await ffmpeg(['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=30`, '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', 'src.mp4'], { signal: sig, cwd: dir });
    const clip = fs.readFileSync(path.join(dir, 'src.mp4'));
    for (const fx of [['frame_step_12'], ['paper_grain'], ['halftone'], ['film_grade'], ['scanlines'], ['frame_step_12', 'paper_grain']]) {
      const out = await render.postFx(clip, fx, { durationMs: 2000, width: W, height: H, fps: 30 }, sig);
      const p = await render.probe(out);
      expect([fx.join('+'), p.width, p.height, Math.round(p.fps)]).toEqual([fx.join('+'), W, H, 30]);
      const f = path.join(dir, `${fx.join('-')}.mp4`);
      fs.writeFileSync(f, out);
      const { countFrames } = await import('../src/modules/render/internal/ffmpeg');
      expect([fx.join('+'), await countFrames(f, sig)]).toEqual([fx.join('+'), 60]);
    }
    expect(await render.postFx(clip, [], { durationMs: 2000, width: W, height: H, fps: 30 }, sig)).toBe(clip);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('docs/34 E2E: Pro claymation', () => {
  let r: Awaited<ReturnType<typeof styledRun>>;
  beforeAll(async () => { r = await styledRun('clay', { defaultStyle: 'claymation', defaultQualityTier: 'pro' }); });

  it('the run records the resolved route; hero scenes are AI video on the style models, the rest are stills', async () => {
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: r.run.id } });
    const route = (row.options as { styleRoute: { style: string; tier: string; lane: string; heroSeconds: number } }).styleRoute;
    expect(route).toMatchObject({ style: 'claymation', tier: 'pro', lane: 'ai_video', heroSeconds: 5 });
    expect(row.videoMode).toBe('cheap');
    const clips = await r.tasks('video');
    const modes = clips.map((t) => (t.output as { mode: string }).mode);
    expect(modes[0]).toBe('premium'); // the hook is always a hero
    expect(modes.filter((m) => m === 'premium').length).toBeGreaterThanOrEqual(1);
    expect(modes).toContain('cheap');
    for (const t of clips) {
      const o = t.output as { mode: string; providerId: string };
      if (o.mode === 'premium') expect(o.providerId).toBe('fal-kling-std'); // mid band first, allowed though the route is free-only
      else expect(o.providerId).toBe('ffmpeg-kenburns');
    }
  });

  it('keyframes come from the style LoRA model with the style written into the prompt', async () => {
    const images = await r.tasks('image');
    for (const t of images) expect(t.output).toMatchObject({ providerId: 'fal-flux-kontext-lora', videoStyle: { style: 'claymation', tier: 'pro', version: 1 } });
    const sb = await prisma.storyboard.findFirstOrThrow({ where: { projectId: r.projectId }, include: { scenes: true } });
    expect(sb.style).toMatch(/^Claymation: claymation stop-motion style/);
    for (const sc of sb.scenes) expect(sc.prompt).toMatch(/plasticine/);
  });

  it('the final video uses the style’s caption style and music, and every clip still matches its scene', async () => {
    const edit = (await prisma.stepOutput.findFirstOrThrow({ where: { runId: r.run.id, node: 'edit' }, orderBy: { createdAt: 'desc' } })).data as { captionStyle: string; music: string; width: number; height: number };
    expect(edit).toMatchObject({ captionStyle: 'bounce', music: 'upbeat', width: W, height: H });
    const render = app.get(RenderService);
    const media = app.get(MediaService);
    const sb = await prisma.storyboard.findFirstOrThrow({ where: { projectId: r.projectId }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } });
    for (const t of await r.tasks('video')) {
      const p = await render.probe(await media.getBuffer((t.output as { clipAssetId: string }).clipAssetId));
      const want = sb.scenes.find((x) => x.sceneNo === t.sceneNo)!.durationMs;
      expect(Math.abs(p.durationMs - want)).toBeLessThanOrEqual(40);
    }
  });
});

describe('docs/34 E2E: code-lane styles', () => {
  it('Standard sketch / whiteboard: every scene is a Motion scene in the sketch kit, at $0 AI video', async () => {
    const r = await styledRun('sketch', { defaultStyle: 'sketch_whiteboard' });
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: r.run.id } });
    expect(row.videoMode).toBe('motion');
    for (const t of await r.tasks('video')) expect(t.output).toMatchObject({ mode: 'motion', motionPreset: 'sketch' });
    for (const t of await r.tasks('image')) expect((t.output as { skipped?: string }).skipped).toMatch(/Motion scene/);
  });

  it('Standard retro low-poly (set on the video): the canvas kit passes the real Motion validator and renders', async () => {
    const r = await styledRun('retro', {}, { style: 'retro_low_poly', qualityTier: 'standard' });
    for (const t of await r.tasks('video')) expect(t.output).toMatchObject({ mode: 'motion', motionPreset: 'lowpoly_3d', motionStatus: 'valid' });
  });
});
