/**
 * docs/27 phase E, style-match scores: the scoring helpers (palette, ratios, weights, notes, judge prompt and schema),
 * then a simulated run in a project with an approved pack and an analysed reference — the render is queued and scored
 * (measured only in simulation, advisory), can be checked again, and "Closer to the references" regenerates the picture
 * scenes with guidance and their clips, giving a new render and a new score.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StyleJudgement, StyleRead, type StyleMeasurements, type StylePack } from '@cf/shared';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';
import { toPack } from '../src/modules/style/internal/pack';
import { judgedParts, judgeSystem, judgeUser, measuredNotes, measuredParts, overall, paletteScore, ratioScore, simulateJudgement } from '../src/modules/style/internal/score';

jest.setTimeout(500_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

const PACK: StylePack = toPack(StyleRead.parse({
  summary: 'Bright flat vector explainers with bold captions.', medium: 'flat vector illustration',
  visual: { rendering: 'flat shapes', lighting: 'even', colourGrade: 'bright primaries', camera: 'medium shots', environments: 'simple rooms', texture: 'clean' },
  characters: { present: false, designLanguage: '', count: 'none' },
  graphics: { textPlacement: 'centre', typography: { weight: 'black', case: 'upper', fontClass: 'geometric' }, captionStyle: 'word_pop', overlays: [], transitions: ['cut'], motionEasing: 'snappy' },
  mix: { visualShare: 1, liveAction: false, faceCam: false }, hook: { kind: 'visual' }, presets: { kinetic: 1 }, music: { mood: 'upbeat', energy: 0.7 },
  stylePrompt: 'flat vector illustration, bold outlines, bright primary colours', negativePrompt: 'photo, gritty', characterBrief: null,
  keyScreens: [], gaps: [], conflicts: [],
}), [], 'ai');

const M = (over: Partial<StyleMeasurements> = {}): StyleMeasurements => ({
  width: 1080, height: 1920, aspect: '9:16', durationS: 20, fps: 30, cuts: 10, cutsPerMinute: 30, shotSecondsMedian: 2, firstCutS: 1,
  motionEnergy: 0.1, energy: 'medium', palette: ['#E6194B', '#3CB44B', '#4363D8'], brightness: 0.4, contrast: 0.4, base: 'dark', hasAudio: true, loudnessLufs: -14, ...over,
});

describe('docs/27 phase E: scoring helpers', () => {
  it('palette: the same colours score 100, near ones high, far ones low; ratios', () => {
    expect(paletteScore(['#E6194B', '#3CB44B'], ['#3CB44B', '#E6194B'])).toBe(100);
    expect(paletteScore(['#E01A48'], ['#E6194B'])).toBeGreaterThan(90);
    expect(paletteScore(['#000000'], ['#FFFFFF'])).toBe(0);
    expect(paletteScore([], ['#FFFFFF'])).toBeNull();
    expect(ratioScore(1, 2)).toBe(50);
    expect(ratioScore(2, 2)).toBe(100);
    expect(ratioScore(null, 2)).toBeNull();
  });

  it('measured parts, notes and the weighted overall (missing parts are left out)', () => {
    const parts = measuredParts(M({ shotSecondsMedian: 6, palette: ['#FFFFFF', '#EEEEEE'], brightness: 0.9, base: 'light' }), [M(), M({ durationS: null, shotSecondsMedian: null, motionEnergy: null })]);
    const by = Object.fromEntries(parts.map((p) => [p.key, p.score]));
    expect(by).toMatchObject({ pace: 33, motion: 100 });
    expect(by.colour!).toBeLessThan(40);
    expect(by.brightness!).toBe(0);
    const notes = measuredNotes(parts, M({ shotSecondsMedian: 6, base: 'light' }), [M()]);
    expect(notes.join(' ')).toMatch(/Cuts are slower than in the references/);
    expect(notes.join(' ')).toMatch(/lighter than the references/);
    expect(overall([{ key: 'look', label: '', score: 80, detail: '' }, { key: 'pace', label: '', score: null, detail: '' }])).toBe(80);
    expect(overall([{ key: 'look', label: '', score: 100, detail: '' }, { key: 'colour', label: '', score: 0, detail: '' }])).toBe(79); // 0.45 / 0.57
    expect(overall([])).toBeNull();
  });

  it('the judge: schema, prompt (render first, then references; no names), simulated answer', () => {
    expect(StyleJudgement.safeParse({ look: 80, character: null, graphics: 70, notes: ['x'], guidance: 'warmer light' }).success).toBe(true);
    expect(StyleJudgement.safeParse({ look: 180, character: null, graphics: 70, notes: [], guidance: '' }).success).toBe(false);
    expect(judgeSystem).toMatch(/Never name artists/);
    expect(judgeUser(PACK, 2, [{ index: 1, kind: 'video', sheets: 1 }, { index: 2, kind: 'image', sheets: 1 }]))
      .toMatch(/Image 1: NEW video, sheet 1\nImage 2: NEW video, sheet 2\nImage 3: reference 1 \(video\), sheet 1\nImage 4: reference 2 \(image\), sheet 1/);
    const sim = simulateJudgement(70, PACK);
    expect(StyleJudgement.parse(sim)).toMatchObject({ look: 70, character: null, guidance: expect.stringMatching(/flat vector/) });
    expect(judgedParts(sim).map((p) => p.key)).toEqual(['look', 'character', 'graphics']);
  });
});

describe('docs/27 phase E: a render is scored; closer to the references (simulation)', () => {
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

  it('scores the render, checks again, and remakes the pictures with guidance', async () => {
    const { Test } = await import('@nestjs/testing');
    const { AppModule } = await import('../src/app.module');
    const { configureHttp } = await import('../src/bootstrap');
    const { hashPassword } = await import('../src/modules/auth/public');
    const { AiGateway } = await import('../src/modules/ai-gateway/public');
    const { PrismaClient } = await import('@prisma/client');
    const request = (await import('supertest')).default;
    prisma = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    const gw = app.get(AiGateway);
    const real = gw.call.bind(gw);
    const prompts: string[] = [];
    jest.spyOn(gw, 'call').mockImplementation(((scope: never, cap: string, req: { kind: string; prompt?: string }, sig: AbortSignal) => {
      if (req.kind === 'image') prompts.push(req.prompt!);
      return real(scope, cap as never, req as never, sig);
    }) as never);

    const ws = (await prisma.workspace.create({ data: { name: 'Score run' } })).id;
    const u = await prisma.user.create({ data: { email: `score-${Date.now()}@test.local`, name: 'Score', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.74.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
    const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Score Co', defaultPlatforms: ['youtube'] })).body.id;
    const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Score run', targetSeconds: 15 })).body.id as string;
    const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 300_000): Promise<T> => {
      for (const end = Date.now() + ms; Date.now() < end;) {
        const v = await fn();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error('timed out');
    };

    // An analysed reference and an approved pack.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-score-'));
    const ref = path.join(tmp, 'ref.mp4');
    execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', ...['0xE6194B', '0x3CB44B', '0x4363D8'].flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=270x480:d=1.2:r=30`]),
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ref]);
    const assetId = (await agent.post(`${API}/media/uploads?filename=ref.mp4&projectId=${projectId}`).set('X-CSRF-Token', csrf).set('Content-Type', 'video/mp4').send(fs.readFileSync(ref))).body.id as string;
    fs.rmSync(tmp, { recursive: true, force: true });
    expect((await agent.post(`${API}/projects/${projectId}/style-references`).set('X-CSRF-Token', csrf).send({ assetId, rightsConfirmed: true })).status).toBe(201);
    await until(async () => ((await agent.get(`${API}/projects/${projectId}/style-references`)).body.items as { status: string }[]).every((x) => x.status === 'ready'));
    const pack = await prisma.stylePack.create({ data: { workspaceId: ws, projectId, version: 1, status: 'active', pack: JSON.parse(JSON.stringify(PACK)), sourceKey: 'x', createdBy: u.id, approvedAt: new Date(), approvedBy: u.id } });

    // A run: the render is queued for scoring and scored.
    const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf)
      .send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Three ways to keep a desk tidy', targetSeconds: 15 });
    const runId = r.body.runId as string;
    const videoId = (await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } })).videoId!;
    const scored = async (notVersion?: string) => until(async () => {
      const s = (await agent.get(`${API}/videos/${videoId}/style-score`)).body;
      return s.score && s.score.status === 'ready' && s.score.mediaVersionId !== notVersion ? s : null;
    });
    const first = await scored();
    expect(first.lookActive).toBe(true);
    expect(first.score).toMatchObject({ source: 'measured', stylePackVersion: 1, score: expect.any(Number), guidance: expect.stringMatching(/flat vector/) });
    expect(first.score.parts.map((p: { key: string }) => p.key)).toEqual(['colour', 'pace', 'motion', 'brightness']);
    expect(first.score.notes.join(' ')).toMatch(/Simulated comparison/);
    const row = await prisma.styleScore.findFirstOrThrow({ where: { videoId } });
    expect(row.stylePackId).toBe(pack.id);
    expect(await prisma.aiUsage.count({ where: { workspaceId: ws, idempotencyKey: { not: '' } } })).toBeGreaterThan(0);

    // Check again: the same render is queued and scored again.
    const again = await agent.post(`${API}/videos/${videoId}/style-score`).set('X-CSRF-Token', csrf);
    expect(again.status).toBe(202);
    expect(again.body.status).toBe('queued');
    await scored();

    // withClips is only for regenerating images.
    expect((await agent.post(`${API}/runs/${runId}/steps/edit/commands`).set('X-CSRF-Token', csrf).send({ command: 'regenerate', withClips: true })).status).toBe(400);

    // Closer to the references: images with the guidance, then their clips, a new render and a new score.
    await until(async () => (await agent.get(`${API}/runs/${runId}`)).body.status === 'completed');
    const videoStep = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'video' }, include: { tasks: true } });
    const before = Object.fromEntries(videoStep.tasks.map((t) => [t.sceneNo, t.regen]));
    prompts.length = 0;
    const closer = await agent.post(`${API}/runs/${runId}/steps/image/commands`).set('X-CSRF-Token', csrf)
      .send({ command: 'regenerate', guidance: 'bolder outlines and brighter primary colours', withClips: true });
    expect(closer.status).toBe(201);
    const second = await scored(first.score.mediaVersionId);
    expect(second.score.mediaVersionId).not.toBe(first.score.mediaVersionId);
    expect(prompts.length).toBeGreaterThan(0);
    for (const p of prompts) expect(p).toContain('Changes requested: bolder outlines and brighter primary colours');
    const after = await prisma.stepTask.findMany({ where: { stepId: videoStep.id } });
    const imageTasks = await prisma.stepTask.findMany({ where: { step: { runId, node: 'image' } } });
    const pictureScenes = imageTasks.filter((t) => (t.output as { imageAssetId?: string } | null)?.imageAssetId).map((t) => t.sceneNo);
    for (const t of after) expect(t.regen).toBe(before[t.sceneNo]! + (pictureScenes.includes(t.sceneNo) ? 1 : 0));
    expect(await prisma.styleScore.count({ where: { videoId } })).toBe(2);
  });
});

describe('docs/27 phase E: the live judge (AI_SIMULATE=false, fake Anthropic)', () => {
  type Fake = Awaited<ReturnType<typeof import('./fake-anthropic').startFakeAnthropic>>;
  let fake: Fake;
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  beforeAll(async () => {
    process.env.AI_SIMULATE = 'false';
    jest.resetModules();
    fake = await (await import('./fake-anthropic')).startFakeAnthropic();
    (await import('../src/modules/ai-gateway/internal/claude')).setClaudeFetchForTests(fake.fetch);
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await fake?.close();
    process.env.AI_SIMULATE = 'true';
  });

  it('sends the render and reference sheets as images, keeps the AI parts and guidance, bills the call', async () => {
    const { Test } = await import('@nestjs/testing');
    const { AppModule } = await import('../src/app.module');
    const { configureHttp } = await import('../src/bootstrap');
    const { hashPassword } = await import('../src/modules/auth/public');
    const { StyleScoreService } = await import('../src/modules/style/public');
    const { PrismaClient } = await import('@prisma/client');
    const request = (await import('supertest')).default;
    prisma = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    const ws = (await prisma.workspace.create({ data: { name: 'Judge' } })).id;
    const u = await prisma.user.create({ data: { email: `judge-${Date.now()}@test.local`, name: 'Judge', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.74.2.1').send({ email: u.email, password: PW })).body.csrfToken as string;
    expect((await agent.put(`${API}/ai/providers/claude-haiku-5-5/key`).set('X-CSRF-Token', csrf).send({ key: 'sk-ant-live-judge-01' })).status).toBe(200);
    await agent.put(`${API}/ai/routes`).set('X-CSRF-Token', csrf).send({ routes: [{ capability: 'text', mode: 'cloud_paid', order: ['claude-haiku-5-5'] }] });
    const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Judge Co', defaultPlatforms: ['youtube'] })).body.id;
    const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Judge' })).body.id as string;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-judge-'));
    const mk = (name: string, colours: string[]) => {
      const f = path.join(tmp, name);
      execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', ...colours.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=270x480:d=1.2:r=30`]),
        '-filter_complex', `${colours.map((_, i) => `[${i}:v]`).join('')}concat=n=${colours.length}:v=1:a=0[v]`, '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
      return fs.readFileSync(f);
    };
    const upload = async (buf: Buffer, name: string) => (await agent.post(`${API}/media/uploads?filename=${name}&projectId=${projectId}`).set('X-CSRF-Token', csrf).set('Content-Type', 'video/mp4').send(buf)).body.id as string;
    const refAsset = await upload(mk('ref.mp4', ['0xE6194B', '0x3CB44B', '0x4363D8']), 'ref.mp4');
    const renderAsset = await upload(mk('render.mp4', ['0xE01A48', '0x40B050']), 'render.mp4');
    fs.rmSync(tmp, { recursive: true, force: true });
    await agent.post(`${API}/projects/${projectId}/style-references`).set('X-CSRF-Token', csrf).send({ assetId: refAsset, rightsConfirmed: true });
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      if (((await agent.get(`${API}/projects/${projectId}/style-references`)).body.items as { status: string }[]).every((x) => x.status === 'ready')) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    const pack = await prisma.stylePack.create({ data: { workspaceId: ws, projectId, version: 1, status: 'active', pack: JSON.parse(JSON.stringify(PACK)), sourceKey: 'x', createdBy: u.id } });
    const { randomUUID } = await import('crypto');
    const row = await prisma.styleScore.create({ data: { workspaceId: ws, projectId, videoId: randomUUID(), mediaVersionId: randomUUID(), renderAssetId: renderAsset, stylePackId: pack.id, stylePackVersion: 1, status: 'running', attempts: 1 } });

    fake.reply((r) => (String(r.path).startsWith('/v1/messages')
      ? { text: JSON.stringify({ look: 72, character: null, graphics: 64, notes: ['Outlines are thinner than in the references.'], guidance: 'Use thicker dark outlines and flatter fills.' }), usage: { input_tokens: 4000, output_tokens: 120 } }
      : {}));
    await app.get(StyleScoreService).run(row.id);

    const s = await prisma.styleScore.findUniqueOrThrow({ where: { id: row.id } });
    expect(s).toMatchObject({ status: 'ready', source: 'ai', providerId: 'claude-haiku-5-5', guidance: 'Use thicker dark outlines and flatter fills.' });
    expect((s.parts as { key: string }[]).map((p) => p.key)).toEqual(['look', 'character', 'graphics', 'colour', 'pace', 'motion', 'brightness']);
    expect(s.notes[0]).toBe('Outlines are thinner than in the references.');
    const msg = fake.requests.find((r) => String(r.path).startsWith('/v1/messages'))!;
    const content = (msg.body!.messages as { content: { type: string; text?: string }[] }[])[0]!.content;
    expect(content.filter((c) => c.type === 'image')).toHaveLength(2); // one render sheet + one reference sheet
    expect(content.at(-1)!.text).toMatch(/Image 1: NEW video, sheet 1\nImage 2: reference 1 \(video\), sheet 1/);
    const usage = await prisma.aiUsage.findMany({ where: { workspaceId: ws, providerId: 'claude-haiku-5-5' } });
    expect(usage).toHaveLength(1);
    expect(Number(usage[0]!.cost)).toBeGreaterThan(0);
  });
});
