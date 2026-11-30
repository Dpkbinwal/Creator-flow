/**
 * docs/27 phase D, generation follows the approved Style Pack: the pure helpers (mix, precedence, storyboard lines,
 * weighted preset order, preset style tokens, Motion writer lines) and a full simulated run in a project with an active
 * pack — the storyboard takes the look, the original character and the mix; image prompts carry the style; the pack's
 * character sheet is the character reference; Motion scenes get the tokens; captions and music follow the pack; the
 * video page reports the look.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StyleRead, type StylePack } from '@cf/shared';
import { buildPreset, choosePreset, weightedOrder } from '../src/modules/production/internal/presets';
import { motionUser, type MotionInput } from '../src/modules/production/internal/motion';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';
import { captionStyleFor, graphicScenes, motionLook, musicFor, storyboardLookLines, storyboardStyle, styleSuffix, type ActiveLook } from '../src/modules/style/public';
import { toPack } from '../src/modules/style/internal/pack';

jest.setTimeout(400_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

const READ = StyleRead.parse({
  summary: 'Glossy 3D cartoon explainers with big bold captions and fast cuts.',
  medium: '3D rendered cartoon',
  visual: { rendering: 'smooth 3D, rounded forms', lighting: 'soft key with warm rim light', colourGrade: 'saturated, teal-orange', camera: 'close-ups and quick push-ins', environments: 'simplified miniature sets', texture: 'clean clay' },
  characters: { present: true, designLanguage: 'big heads, large glossy eyes, stubby limbs', count: 'one' },
  graphics: { textPlacement: 'centre', typography: { weight: 'black', case: 'upper', fontClass: 'serif' }, captionStyle: 'word_pop', overlays: ['emoji'], transitions: ['cut'], motionEasing: 'snappy' },
  mix: { visualShare: 0.5, liveAction: false, faceCam: false },
  hook: { kind: 'text_slam' },
  presets: { sketch: 3, stat: 1 },
  music: { mood: 'upbeat', energy: 0.8 },
  stylePrompt: '3D cartoon render, rounded soft shapes, glossy materials, saturated colours',
  negativePrompt: 'photorealistic, gritty, watermark',
  characterBrief: 'An original small round robot gardener with a teal body and a leaf antenna.',
  keyScreens: [], gaps: [], conflicts: [],
});
const PACK: StylePack = { ...toPack(READ, [], 'ai'), pace: { shotSecondsMedian: 1.4, energy: 'punchy', firstCutS: 0.8 } };
const LOOK: ActiveLook = { id: 'x', version: 2, pack: PACK, characterSheetAssetId: null, characterSheetBrief: null };

const MI = (over: Partial<MotionInput> = {}): MotionInput => ({
  sceneNo: 2, caption: 'Plants need light', narration: 'Plants need light to grow. They turn it into food.', durationS: 3, width: 270, height: 480,
  palette: { bg: '#101522', fg: '#F4F6FB', accent: '#FF3D6E' }, style: 'x', brandName: 'Acme', words: [], instructions: null, seed: 's', ...over,
});

describe('docs/27 phase D: helpers', () => {
  it('the mix: about (1 − visualShare) graphic scenes, the most graphic-suited, hook first; none for a measurements-only pack', () => {
    const scenes = [
      { sceneNo: 1, text: 'Stop wasting water.', caption: 'Stop wasting water' },
      { sceneNo: 2, text: 'A garden at dawn.', caption: 'Morning garden' },
      { sceneNo: 3, text: 'Tip 2: water at night saves 40% more.', caption: 'Water at night' },
      { sceneNo: 4, text: 'The roots drink slowly.', caption: 'Slow roots' },
    ];
    expect(graphicScenes(PACK, scenes)).toEqual([1, 3]);
    expect(graphicScenes({ ...PACK, hook: { kind: 'visual' } }, scenes)).toContain(3);
    expect(graphicScenes({ ...PACK, mix: { ...PACK.mix, visualShare: 1 } }, scenes)).toEqual([]);
    expect(graphicScenes({ ...PACK, source: 'measurements' }, scenes)).toEqual([]);
  });

  it('precedence: the video choice, then the pack, then the brand kit', () => {
    expect(captionStyleFor('clean', LOOK, 'karaoke')).toBe('clean');
    expect(captionStyleFor(null, LOOK, 'karaoke')).toBe('word_pop');
    expect(captionStyleFor(null, null, 'karaoke')).toBe('karaoke');
    expect(musicFor(null, LOOK, 'calm')).toBe('upbeat');
    expect(musicFor('none', LOOK, 'calm')).toBe('none');
    expect(musicFor(null, null, 'cinematic')).toBe('cinematic');
  });

  it('storyboard lines carry the look, the original character and the no-names rule', () => {
    const lines = storyboardLookLines(PACK).join('\n');
    expect(lines).toMatch(/never naming artists, studios or existing characters/);
    expect(lines).toMatch(/Medium: 3D rendered cartoon/);
    expect(lines).toMatch(/Character: use this original character.*robot gardener/);
    expect(lines).toMatch(/Pace: punchy, a cut about every 1.4 s/);
    expect(storyboardStyle(PACK)).toBe('3D rendered cartoon. smooth 3D, rounded forms');
    expect(styleSuffix(PACK)).toMatch(/^Style: 3D cartoon render.*Avoid: photorealistic, gritty, watermark\.$/);
  });

  it('presets: a seeded weighted order follows the mix; unused content presets are skipped', () => {
    const w = { sketch: 0.75, stat: 0.25 };
    const firsts = Array.from({ length: 2000 }, (_, k) => weightedOrder(w, k * 2654435761)[0]);
    const share = firsts.filter((x) => x === 'sketch').length / firsts.length;
    expect(share).toBeGreaterThan(0.68);
    expect(share).toBeLessThan(0.82);
    expect(weightedOrder({}, 1)).toEqual([]);
    const look = motionLook(PACK); // sketch 0.75, stat 0.25: no chat
    expect(choosePreset(MI({ caption: 'Why do leaves fall?', narration: 'Why do leaves fall? Trees save water in winter.', look }), 3).preset).not.toBe('chat');
    expect(choosePreset(MI({ caption: 'Why do leaves fall?', narration: 'Why do leaves fall? Trees save water in winter.' }), 3).preset).toBe('chat');
    expect(choosePreset(MI({ sceneNo: 1, look }), 0).preset).not.toBe('hook'); // hook has no weight in this look
  });

  it('preset HTML carries the tokens; without a look it keeps the defaults; the brand font wins', () => {
    const look = motionLook(PACK);
    const a = buildPreset('kinetic', { lines: ['Plants need', 'light'] }, MI({ look }));
    const b = buildPreset('kinetic', { lines: ['Plants need', 'light'] }, MI());
    if (!a.ok || !b.ok) throw new Error('build failed');
    expect(a.html).toContain('#stage{text-transform:uppercase}');
    expect(a.html).toContain('function EO(x){return 1-Math.pow(1-x,5)}');
    expect(a.html).toContain('lr(1, 1.06, u)');
    expect(a.html).toContain('font-family:Georgia,"Times New Roman",serif');
    expect(b.html).toContain('function EO(x){return 1-Math.pow(1-x,3)}');
    expect(b.html).toContain('lr(1, 1.035, u)');
    expect(b.html).not.toContain('text-transform:uppercase}');
    const c = buildPreset('kinetic', { lines: ['Plants need', 'light'] }, MI({ look, font: 'Brand Sans' }));
    expect(c.ok && c.html).toContain('font-family:"Brand Sans","Segoe UI"');
    expect(motionUser(MI({ look }))).toMatch(/Project look: Glossy 3D.*\nText: black weight, upper case, serif type\. Motion: snappy, punchy energy\.\nPreferred presets for this project \(share of graphic scenes\): sketch 75%, stat 25%/);
  });
});

describe('docs/27 phase D: a run follows the approved pack (simulation)', () => {
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

  it('storyboard, images, character reference, Motion, captions and music follow the pack', async () => {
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

    // Every image prompt the run sends.
    const gw = app.get(AiGateway);
    const real = gw.call.bind(gw);
    const prompts: { label?: string; prompt: string }[] = [];
    jest.spyOn(gw, 'call').mockImplementation(((scope: { label?: string }, cap: string, req: { kind: string; prompt?: string }, sig: AbortSignal) => {
      if (req.kind === 'image') prompts.push({ label: scope.label, prompt: req.prompt! });
      return real(scope as never, cap as never, req as never, sig);
    }) as never);

    const ws = (await prisma.workspace.create({ data: { name: 'Look run' } })).id;
    const u = await prisma.user.create({ data: { email: `look-${Date.now()}@test.local`, name: 'Look', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.73.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
    const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Look Co', defaultPlatforms: ['youtube'] })).body.id;
    await agent.put(`${API}/clients/${clientId}/brand-kit`).set('X-CSRF-Token', csrf).send({ musicStyle: 'Cinematic and moody', captionStyle: 'clean' });
    const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Look run', targetSeconds: 15 })).body.id as string;

    // The approved pack, with its character sheet (an uploaded picture standing in for the phase C drawing).
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-look-'));
    const png = path.join(tmp, 'sheet.png');
    execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x2BB3A3:s=270x480', '-frames:v', '1', png]);
    const sheetId = (await agent.post(`${API}/media/uploads?filename=sheet.png&projectId=${projectId}`).set('X-CSRF-Token', csrf).set('Content-Type', 'image/png').send(fs.readFileSync(png))).body.id as string;
    fs.rmSync(tmp, { recursive: true, force: true });
    const pack = await prisma.stylePack.create({
      data: { workspaceId: ws, projectId, version: 1, status: 'active', pack: JSON.parse(JSON.stringify(PACK)), sourceKey: 'none', createdBy: u.id, approvedBy: u.id, approvedAt: new Date(), characterSheetAssetId: sheetId, characterSheetBrief: PACK.characterBrief },
    });

    const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf)
      .send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Tip 1: water your plants at night, it saves 40% of the water', targetSeconds: 15 });
    expect(r.status).toBe(201);
    const runId = r.body.runId as string;
    const out = async (node: string) => {
      const s = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node } });
      return s.outputId ? (await prisma.stepOutput.findUniqueOrThrow({ where: { id: s.outputId } })).data as Record<string, unknown> : null;
    };
    for (const end = Date.now() + 300_000; ;) {
      const status = (await agent.get(`${API}/runs/${runId}`)).body.status;
      if (status === 'failed') throw new Error('run failed');
      if (status === 'completed' && (await out('edit'))) break;
      if (Date.now() > end) throw new Error('timeout');
      await new Promise((res) => setTimeout(res, 300));
    }

    // Storyboard: the look's style, the original character, the mix (graphic scenes → Motion), the pack recorded.
    const story = (await out('story'))!;
    expect(story.stylePack).toEqual({ id: pack.id, version: 1 });
    const sb = await prisma.storyboard.findFirstOrThrow({ where: { runId }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } });
    expect(sb.style).toBe(storyboardStyle(PACK));
    expect(sb.character).toEqual({ description: PACK.characterBrief });
    const graphic = story.graphicScenes as number[];
    expect(graphic.length).toBe(Math.round(sb.scenes.length * 0.5));
    expect(graphic).toContain(1); // a text-slam hook
    expect(sb.scenes.filter((s) => s.videoModeOverride === 'motion').map((s) => s.sceneNo)).toEqual(graphic);

    // Images: every scene prompt carries the style; the pack's sheet is the character reference (no new drawing).
    const picture = sb.scenes.filter((s) => s.videoModeOverride !== 'motion');
    const scenePrompts = prompts.filter((p) => /^Image generation, scene/.test(p.label ?? ''));
    expect(scenePrompts).toHaveLength(picture.length);
    for (const p of scenePrompts) expect(p.prompt).toContain(styleSuffix(PACK));
    expect(prompts.some((p) => p.label === 'Character reference image')).toBe(false);
    if (picture.some((s) => s.hasCharacter)) expect(sb.characterRefAssetId).toBe(sheetId);
    const imageStep = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'image' }, include: { tasks: true } });
    const imageOut = imageStep.tasks.map((t) => t.output as { stylePack?: unknown; skipped?: string }).find((o) => !o.skipped);
    expect(imageOut?.stylePack).toEqual({ id: pack.id, version: 1 });

    // Motion scenes: the preset HTML has the tokens.
    const mv = await prisma.motionVersion.findMany({ where: { runId } });
    expect(mv.length).toBe(graphic.length);
    const { MediaService } = await import('../src/modules/media/public');
    const html = (await app.get(MediaService).getBuffer(mv[0]!.htmlAssetId)).toString('utf8');
    expect(html).toContain('#stage{text-transform:uppercase}');
    expect(html).toContain('Math.pow(1-x,5)');

    // Captions and music: the pack beats the brand kit (clean / cinematic) when the video has no choice.
    const edit = (await out('edit'))!;
    expect(edit).toMatchObject({ captionStyle: 'word_pop', music: 'upbeat', stylePack: { id: pack.id, version: 1 } });
    const videoId = (await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } })).videoId!;
    expect((await agent.get(`${API}/videos/${videoId}`)).body.projectLook).toEqual({ version: 1, captionStyle: 'word_pop', music: 'upbeat' });
  });
});
