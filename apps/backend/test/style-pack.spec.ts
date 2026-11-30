/**
 * docs/27 phase B, Style Packs: the read schema, prompt and helpers; building a pack through the API in simulation
 * (from measurements); and the live path against a local fake of the Anthropic API — the contact sheets go to Claude as
 * image blocks, a provider that cannot see images is skipped, a bad answer gets one repair, the call is billed, and the
 * chosen key screens become full-size style reference frames.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MOTION_PRESET_IDS, StyleRead, type StyleMeasurements } from '@cf/shared';
import { PRESET_IDS } from '../src/modules/production/internal/presets';
import { normalisePresets, readFromMeasurements, styleSystem, styleUser, tileTime, toPack, type RefInput } from '../src/modules/style/internal/pack';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';
import { startFakeAnthropic } from './fake-anthropic';

jest.setTimeout(300_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-pack-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

function fixtures() {
  const video = path.join(TMP, 'ref.mp4');
  const colours = ['0xE6194B', '0x3CB44B', '0x4363D8'];
  execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', ...colours.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=270x480:d=1.2:r=30`]),
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
  const image = path.join(TMP, 'ref.png');
  execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x101522:s=320x320', '-vf', 'drawbox=x=40:y=40:w=120:h=240:color=0xFF3D6E:t=fill', '-frames:v', '1', image]);
  return { video: fs.readFileSync(video), image: fs.readFileSync(image) };
}
const F = fixtures();

const M = (over: Partial<StyleMeasurements> = {}): StyleMeasurements => ({
  width: 1080, height: 1920, aspect: '9:16', durationS: 20, fps: 30, cuts: 14, cutsPerMinute: 42, shotSecondsMedian: 1.4, firstCutS: 0.8,
  motionEnergy: 0.09, energy: 'punchy', palette: ['#101522', '#FF3D6E', '#F4F6FB'], brightness: 0.2, contrast: 0.5, base: 'dark', hasAudio: true, loudnessLufs: -14,
  keyframes: [0.1, 0.95, 1.6, 2.4, 3, 4, 5, 6, 7, 8, 9], ...over,
});
const REFS: RefInput[] = [
  { index: 1, kind: 'video', name: 'fast.mp4', measurements: M(), sheets: 2 },
  { index: 2, kind: 'image', name: 'still.png', measurements: M({ cuts: null, durationS: null, energy: null, shotSecondsMedian: null, firstCutS: null, keyframes: undefined }), sheets: 1 },
];

/** What a vision model would answer for a 3D cartoon reference (valid StyleRead). */
const AI_READ = {
  summary: 'Glossy 3D cartoon explainers with big bold captions and fast cuts.',
  medium: '3D rendered cartoon',
  visual: { rendering: 'smooth subsurface-shaded 3D, rounded forms', lighting: 'soft key with warm rim light', colourGrade: 'saturated, teal-orange', camera: 'close-ups and quick push-ins, low angles', environments: 'simplified miniature sets', texture: 'clean plastic and clay' },
  characters: { present: true, designLanguage: 'big heads (1:2), large glossy eyes, stubby limbs, soft outlines-free shapes', count: 'one' },
  graphics: { textPlacement: 'centre, lower third', typography: { weight: 'black', case: 'upper', fontClass: 'condensed' }, captionStyle: 'word_pop', overlays: ['emoji', 'arrows'], transitions: ['cut', 'zoom_punch'], motionEasing: 'snappy' },
  mix: { visualShare: 0.8, liveAction: false, faceCam: false },
  hook: { kind: 'question' },
  presets: { hook: 2, kinetic: 1, stat: 1 },
  music: { mood: 'upbeat', energy: 0.8 },
  stylePrompt: '3D cartoon render, rounded soft shapes, glossy materials, warm rim light, saturated colours, shallow depth of field, vertical framing',
  negativePrompt: 'photorealistic, gritty, flat 2D, text, watermark',
  characterBrief: 'An original small round robot gardener with a teal body, oversized glossy eyes and a leaf antenna.',
  keyScreens: [{ ref: 1, sheet: 1, tile: 2, role: 'character' }, { ref: 1, sheet: 2, tile: 1, role: 'scene' }, { ref: 2, sheet: 1, tile: 1, role: 'graphic' }],
  gaps: [], conflicts: ['The still image is calmer than the video.'],
};

describe('docs/27 phase B: pack helpers', () => {
  it('the shared preset ids match the backend presets', () => {
    expect([...MOTION_PRESET_IDS].sort()).toEqual([...PRESET_IDS].sort());
  });

  it('a realistic AI answer is a valid read; toPack adds the measured pace and normalises preset weights', () => {
    const read = StyleRead.parse(AI_READ);
    const pack = toPack(read, REFS, 'ai');
    expect(pack.presets).toEqual({ hook: 0.5, kinetic: 0.25, stat: 0.25 });
    expect(pack.pace).toEqual({ shotSecondsMedian: 1.4, energy: 'punchy', firstCutS: 0.8 });
    expect(normalisePresets({})).toEqual({ kinetic: 1 });
  });

  it('the read refuses unknown catalogue values and extra fields', () => {
    expect(StyleRead.safeParse({ ...AI_READ, graphics: { ...AI_READ.graphics, captionStyle: 'sparkle' } }).success).toBe(false);
    expect(StyleRead.safeParse({ ...AI_READ, artist: 'someone' }).success).toBe(false);
  });

  it('without a vision model the read comes from the measurements and says so', () => {
    const r = StyleRead.parse(readFromMeasurements(REFS));
    expect(r).toMatchObject({ graphics: { captionStyle: 'word_pop', motionEasing: 'snappy' }, music: { mood: 'upbeat' }, characters: { present: false }, characterBrief: null });
    expect(r.summary).toMatch(/measurements only/);
    expect(r.gaps[0]).toMatch(/no vision-capable/);
  });

  it('the prompt forbids names and asks for an original character; the user message maps images to sheets', () => {
    expect(styleSystem).toMatch(/Never name artists, studios, brands/);
    expect(styleSystem).toMatch(/ORIGINAL character/);
    const u = styleUser(REFS);
    expect(u).toMatch(/Image 1: reference 1, sheet 1\nImage 2: reference 1, sheet 2\nImage 3: reference 2, sheet 1/);
    expect(u).toMatch(/Reference 1 \(video, "fast.mp4"\): 9:16, 20 s; 14 cuts \(median shot 1.4 s/);
  });

  it('a tile maps to its key-screen time; an image tile is the whole image', () => {
    expect(tileTime({ ref: 1, sheet: 1, tile: 2 }, 'video', REFS[0]!.measurements)).toBe(0.95);
    expect(tileTime({ ref: 1, sheet: 2, tile: 1 }, 'video', REFS[0]!.measurements)).toBe(8);
    expect(tileTime({ ref: 1, sheet: 3, tile: 9 }, 'video', REFS[0]!.measurements)).toBeUndefined();
    expect(tileTime({ ref: 2, sheet: 1, tile: 1 }, 'image', REFS[1]!.measurements)).toBeNull();
  });
});

type Agent = import('supertest').Agent;
async function setup(label: string, ip: string) {
  const { Test } = await import('@nestjs/testing');
  const { AppModule } = await import('../src/app.module');
  const { configureHttp } = await import('../src/bootstrap');
  const { hashPassword } = await import('../src/modules/auth/public');
  const { PrismaClient } = await import('@prisma/client');
  const request = (await import('supertest')).default;
  const prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  const ws = (await prisma.workspace.create({ data: { name: label } })).id;
  const email = `${label.toLowerCase().replace(/\W+/g, '-')}-${Date.now()}@test.local`;
  const u = await prisma.user.create({ data: { email, name: label, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
  const agent = request.agent(app.getHttpServer()) as unknown as Agent;
  const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', ip).send({ email, password: PW })).body.csrfToken as string;
  const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: `${label} Co`, defaultPlatforms: ['youtube'] })).body.id;
  const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: `${label} project` })).body.id as string;
  const upload = async (buf: Buffer, mime: string, name: string) =>
    (await agent.post(`${API}/media/uploads?filename=${name}&projectId=${projectId}`).set('X-CSRF-Token', csrf).set('Content-Type', mime).send(buf)).body.id as string;
  const addRef = async (buf: Buffer, mime: string, name: string) =>
    (await agent.post(`${API}/projects/${projectId}/style-references`).set('X-CSRF-Token', csrf).send({ assetId: await upload(buf, mime, name), rightsConfirmed: true })).body.id as string;
  const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 120_000): Promise<T> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const v = await fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('timed out');
  };
  const refsReady = () => until(async () => {
    const items = (await agent.get(`${API}/projects/${projectId}/style-references`)).body.items as { status: string }[];
    return items.length > 0 && items.every((x) => x.status === 'ready');
  });
  const packSettled = () => until(async () => {
    const s = (await agent.get(`${API}/projects/${projectId}/style-pack`)).body;
    return s.latest && ['draft', 'failed'].includes(s.latest.status) ? s.latest : null;
  });
  return { app, prisma, agent, csrf, ws, projectId, addRef, refsReady, packSettled };
}

describe('docs/27 phase B: Style Pack API (simulation)', () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { t = await setup('Pack sim', '10.71.1.1'); });
  afterAll(async () => { await t.app.close(); await t.prisma.$disconnect(); });

  it('needs an analysed reference first', async () => {
    const r = await t.agent.post(`${API}/projects/${t.projectId}/style-pack`).set('X-CSRF-Token', t.csrf);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/Add a style reference/);
  });

  it('builds a draft from the references, with frames; edits; goes stale when the references change', async () => {
    await t.addRef(F.video, 'video/mp4', 'ref.mp4');
    await t.refsReady();
    const q = await t.agent.post(`${API}/projects/${t.projectId}/style-pack`).set('X-CSRF-Token', t.csrf);
    expect(q.status).toBe(202);
    expect(q.body).toMatchObject({ version: 1, status: 'queued' });
    expect((await t.agent.post(`${API}/projects/${t.projectId}/style-pack`).set('X-CSRF-Token', t.csrf)).status).toBe(409); // one build at a time

    const pack = await t.packSettled();
    expect(pack).toMatchObject({ status: 'draft', stale: false, pack: { source: 'measurements', pace: { energy: expect.any(String) } } });
    expect(pack.styleRefs.length).toBeGreaterThanOrEqual(1);
    expect((await t.agent.get(pack.styleRefs[0].url.replace(/^.*\/api\/v1/, API))).status).toBe(302);

    const e = await t.agent.patch(`${API}/projects/${t.projectId}/style-pack/${pack.id}`).set('X-CSRF-Token', t.csrf)
      .send({ stylePrompt: 'flat vector shapes, bold outlines', captionStyle: 'bounce', presets: { quote: 3, sketch: 1 } });
    expect(e.status).toBe(200);
    expect(e.body.pack).toMatchObject({ stylePrompt: 'flat vector shapes, bold outlines', graphics: { captionStyle: 'bounce' }, presets: { quote: 0.75, sketch: 0.25 } });
    expect(e.body.editedAt).not.toBeNull();
    expect((await t.agent.patch(`${API}/projects/${t.projectId}/style-pack/${pack.id}`).set('X-CSRF-Token', t.csrf).send({ colour: 'red' })).status).toBe(400);

    await t.addRef(F.image, 'image/png', 'ref.png');
    await t.refsReady();
    expect((await t.agent.get(`${API}/projects/${t.projectId}/style-pack`)).body.latest.stale).toBe(true);

    // A rebuild replaces the draft (v2); v1 is archived.
    await t.agent.post(`${API}/projects/${t.projectId}/style-pack`).set('X-CSRF-Token', t.csrf);
    const v2 = await t.packSettled();
    expect(v2).toMatchObject({ version: 2, status: 'draft', stale: false });
    expect((await t.prisma.stylePack.findFirstOrThrow({ where: { projectId: t.projectId, version: 1 } })).status).toBe('archived');
  });
});

describe('docs/27 phase B: the live read (AI_SIMULATE=false, fake Anthropic)', () => {
  type Fake = Awaited<ReturnType<typeof startFakeAnthropic>>;
  let fake: Fake;
  let t: Awaited<ReturnType<typeof setup>>;

  beforeAll(async () => {
    process.env.AI_SIMULATE = 'false';
    jest.resetModules();
    fake = await startFakeAnthropic();
    const claude = await import('../src/modules/ai-gateway/internal/claude');
    claude.setClaudeFetchForTests(fake.fetch);
    t = await setup('Pack live', '10.71.2.1');
  });
  afterAll(async () => {
    await t?.app.close();
    await t?.prisma.$disconnect();
    await fake?.close();
    process.env.AI_SIMULATE = 'true';
  });

  it('sends the sheets to Claude as images, repairs a bad answer, bills it and keeps the frames', async () => {
    expect((await t.agent.put(`${API}/ai/providers/claude-haiku-5-5/key`).set('X-CSRF-Token', t.csrf).send({ key: 'sk-ant-live-style-01' })).status).toBe(200);
    const routes = await t.agent.put(`${API}/ai/routes`).set('X-CSRF-Token', t.csrf).send({ routes: [{ capability: 'text', mode: 'cloud_paid', order: ['claude-haiku-5-5'] }] });
    expect(routes.status).toBe(200);

    await t.addRef(F.video, 'video/mp4', 'fast.mp4');
    await t.addRef(F.image, 'image/png', 'still.png');
    await t.refsReady();

    let n = 0;
    fake.reply((r) => {
      if (!String(r.path).startsWith('/v1/messages')) return {};
      n++;
      return n === 1
        ? { text: '{"summary": "half an answer"}', usage: { input_tokens: 5000, output_tokens: 50 } }
        : { text: JSON.stringify(AI_READ), usage: { input_tokens: 5200, output_tokens: 900 } };
    });
    await t.agent.post(`${API}/projects/${t.projectId}/style-pack`).set('X-CSRF-Token', t.csrf);
    const pack = await t.packSettled();

    expect(pack.status).toBe('draft');
    expect(pack.providerId).toBe('claude-haiku-5-5');
    expect(pack.pack).toMatchObject({ source: 'ai', medium: '3D rendered cartoon', characters: { present: true }, presets: { hook: 0.5 } });
    expect(pack.pack.characterBrief).toMatch(/original small round robot/);

    const msgs = fake.requests.filter((r) => String(r.path).startsWith('/v1/messages'));
    expect(msgs).toHaveLength(2); // the answer and one repair
    const content = (msgs[0]!.body!.messages as { content: { type: string; source?: { media_type: string } }[] }[])[0]!.content;
    const images = content.filter((c) => c.type === 'image');
    expect(images.length).toBe(2); // one sheet for the 3.6 s video, one for the image
    expect(images[0]!.source!.media_type).toBe('image/jpeg');
    expect(content.at(-1)!.type).toBe('text');
    expect(String((msgs[1]!.body!.messages as { content: { type: string; text?: string }[] }[])[0]!.content.at(-1)!.text)).toMatch(/did not match the required shape/);

    // Two key screens resolve (ref 1 sheet 2 does not exist for a 3.6 s video): character + the image.
    expect(pack.styleRefs.map((x: { role: string }) => x.role)).toEqual(['character', 'graphic']);
    const usage = await t.prisma.aiUsage.findMany({ where: { workspaceId: t.ws, providerId: 'claude-haiku-5-5' } });
    expect(usage).toHaveLength(2);
    expect(usage.reduce((a, u) => a + Number(u.cost), 0)).toBeGreaterThan(0);
  });

  it('a call with images skips a provider that cannot see them (no request is made to it)', async () => {
    const { AiGateway } = await import('../src/modules/ai-gateway/public');
    const gw = t.app.get(AiGateway);
    expect((await t.agent.put(`${API}/ai/providers/groq-llama/key`).set('X-CSRF-Token', t.csrf).send({ key: 'gsk_live_style_test_0001' })).status).toBe(200);
    await t.agent.put(`${API}/ai/routes`).set('X-CSRF-Token', t.csrf).send({ routes: [{ capability: 'text', mode: 'cloud_paid', order: ['groq-llama'] }] });
    await expect(gw.call(
      { workspaceId: t.ws, projectId: t.projectId, node: 'story', attempt: 1, label: 'Style analysis' }, 'text',
      { kind: 'text', promptId: 'style-read', promptVersion: 'x', system: 'Answer with JSON only.', user: 'Look.', maxOutTokens: 100, images: [{ mime: 'image/jpeg', data: F.image }], simulate: () => '{}' },
      new AbortController().signal,
    )).rejects.toMatchObject({ message: expect.stringMatching(/cannot read images/) });
  });
});
