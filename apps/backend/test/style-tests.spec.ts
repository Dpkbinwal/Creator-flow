/**
 * docs/27 phase C, test shots and approval: the shot prompts built from a pack; a test round through the API in
 * simulation (original character sheet drawn once per brief, 3 stills, a short clip, billing, "outdated" after an
 * edit); a missing video provider only skips the clip while a missing image provider fails the round; and approval
 * (draft → active, the previous active archived), copy-to-draft and turning the active pack off.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StyleRead, type StylePack } from '@cf/shared';
import { toPack } from '../src/modules/style/internal/pack';
import { characterSheetPrompt, clipPrompt, defaultSample, packHash, shotPlans, styleSuffix } from '../src/modules/style/internal/tests';

jest.setTimeout(300_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-styletest-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

const READ = StyleRead.parse({
  summary: 'Glossy 3D cartoon explainers with big bold captions and fast cuts.',
  medium: '3D rendered cartoon',
  visual: { rendering: 'smooth 3D, rounded forms', lighting: 'soft key with warm rim light', colourGrade: 'saturated, teal-orange', camera: 'close-ups and quick push-ins', environments: 'simplified miniature sets', texture: 'clean clay' },
  characters: { present: true, designLanguage: 'big heads, large glossy eyes, stubby limbs', count: 'one' },
  graphics: { textPlacement: 'centre', typography: { weight: 'black', case: 'upper', fontClass: 'condensed' }, captionStyle: 'word_pop', overlays: ['emoji'], transitions: ['cut'], motionEasing: 'snappy' },
  mix: { visualShare: 0.8, liveAction: false, faceCam: false },
  hook: { kind: 'question' },
  presets: { hook: 1 },
  music: { mood: 'upbeat', energy: 0.8 },
  stylePrompt: '3D cartoon render, rounded soft shapes, glossy materials, saturated colours',
  negativePrompt: 'photorealistic, gritty, watermark',
  characterBrief: 'An original small round robot gardener with a teal body and a leaf antenna.',
  keyScreens: [], gaps: [], conflicts: [],
});
const PACK: StylePack = { ...toPack(READ, [], 'ai'), pace: { shotSecondsMedian: 1.4, energy: 'punchy', firstCutS: 0.8 } };

describe('docs/27 phase C: test-shot prompts', () => {
  it('three framings carry the pack look, the avoid list and the no-copy rule; the character shot uses the sheet', () => {
    const shots = shotPlans(PACK, 'Why bees dance', true);
    expect(shots.map((s) => [s.label, s.useCharacter])).toEqual([['Opening shot', false], ['Character', true], ['Text space', false]]);
    for (const s of shots) {
      expect(s.prompt).toMatch(/^Why bees dance\. /);
      expect(s.prompt).toContain('Style: 3D cartoon render, rounded soft shapes, glossy materials, saturated colours.');
      expect(s.prompt).toContain('Avoid: photorealistic, gritty, watermark.');
      expect(s.prompt).toMatch(/no real or existing characters/);
      expect(s.prompt.length).toBeLessThanOrEqual(1500);
    }
    expect(shots[0]!.prompt).toMatch(/Wide establishing shot that sets the scene in simplified miniature sets; camera: close-ups and quick push-ins\./);
    expect(shots[1]!.prompt).toMatch(/our character, An original small round robot gardener/);
    // No character: a detail shot instead, and nothing uses a reference.
    const plain = shotPlans({ ...PACK, characterBrief: null }, 'Why bees dance', false);
    expect(plain.map((s) => s.label)).toEqual(['Opening shot', 'Detail', 'Text space']);
    expect(plain.every((s) => !s.useCharacter)).toBe(true);
  });

  it('character sheet, clip prompt, default sample and the pack hash', () => {
    expect(characterSheetPrompt(PACK)).toMatch(/^Character turnaround sheet of an original character: An original small round robot.*Front, three-quarter and side views/);
    expect(clipPrompt(PACK, 'Why bees dance')).toMatch(/Camera: quick, energetic push-in/);
    expect(clipPrompt({ ...PACK, pace: { ...PACK.pace, energy: 'calm' } }, 'x')).toMatch(/slow, gentle push-in/);
    expect(styleSuffix({ ...PACK, negativePrompt: '' })).not.toMatch(/Avoid/);
    expect(defaultSample({ title: 'Acme', topic: 'home composting for beginners', brief: null })).toBe('A scene about home composting for beginners');
    expect(defaultSample({ title: 'Acme', topic: null, brief: 'Short tips on saving water. Weekly.' })).toBe('A scene about Short tips on saving water');
    expect(defaultSample({ title: 'X', topic: null, brief: null })).toMatch(/simple trick/);
    expect(packHash(PACK)).toBe(packHash({ ...PACK, summary: 'changed summary only' })); // not a visual change
    expect(packHash(PACK)).not.toBe(packHash({ ...PACK, stylePrompt: 'flat vector' }));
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
  const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 180_000): Promise<T> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const v = await fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('timed out');
  };
  const base = `${API}/projects/${projectId}/style-pack`;
  const post = (p: string, body?: object) => agent.post(`${base}${p}`).set('X-CSRF-Token', csrf).send(body ?? {});
  const state = async () => (await agent.get(base)).body;
  /** A draft pack (as if built by the AI), so the tests need no reference analysis. */
  const draft = async (version: number, pack: StylePack = PACK) => prisma.stylePack.create({
    data: { workspaceId: ws, projectId, version, status: 'draft', pack: JSON.parse(JSON.stringify(pack)), sourceKey: 'none', createdBy: u.id },
  });
  const testsSettled = (packId: string) => until(async () => {
    const s = await state();
    const p = [s.latest, s.active].find((x) => x?.id === packId);
    return p && ['ready', 'failed'].includes(p.tests.status) ? p : null;
  });
  return { app, prisma, agent, csrf, ws, projectId, post, state, draft, testsSettled };
}

describe('docs/27 phase C: test shots and approval (simulation)', () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { t = await setup('Style tests', '10.72.1.1'); });
  afterAll(async () => { await t.app.close(); await t.prisma.$disconnect(); });

  it('a round makes the character sheet, 3 stills and a clip; bills them; is outdated after an edit; the sheet is kept per brief', async () => {
    const v1 = await t.draft(1);
    expect((await t.post(`/${v1.id}/test-shots`, { sample: 'short' })).status).toBe(400);
    const q = await t.post(`/${v1.id}/test-shots`, { sample: 'Why bees dance to share where flowers are' });
    expect(q.status).toBe(202);
    expect(q.body.tests).toMatchObject({ status: 'queued', sample: 'Why bees dance to share where flowers are', last: null });
    expect((await t.post(`/${v1.id}/test-shots`)).status).toBe(409); // one round at a time

    const p = await t.testsSettled(v1.id);
    expect(p.tests).toMatchObject({ status: 'ready', error: null, outdated: false, last: { round: 1, sample: 'Why bees dance to share where flowers are' } });
    expect(p.tests.last.shots.map((s: { label: string }) => s.label)).toEqual(['Opening shot', 'Character', 'Text space']);
    expect(p.tests.last.shots[1].prompt).toMatch(/robot gardener/);
    expect(p.tests.last.clip).toMatchObject({ simulated: true });
    expect(p.tests.last.notes.join(' ')).toMatch(/Simulated images/);
    expect(p.characterSheet).toEqual(expect.any(String));
    expect((await t.agent.get(p.tests.last.shots[0].url.replace(/^.*\/api\/v1/, API))).status).toBe(302);

    const row = await t.prisma.stylePack.findUniqueOrThrow({ where: { id: v1.id } });
    expect(row.characterSheetBrief).toBe(PACK.characterBrief);
    const assets = await t.prisma.mediaAsset.findMany({ where: { workspaceId: t.ws, projectId: t.projectId } });
    expect(assets.filter((a) => a.kind === 'image')).toHaveLength(4); // sheet + 3 shots
    expect(assets.filter((a) => a.kind === 'clip')).toHaveLength(1);
    expect(await t.prisma.aiUsage.count({ where: { workspaceId: t.ws } })).toBe(5);

    // An edit to the look makes the shots outdated; a summary edit does not.
    await t.agent.patch(`${API}/projects/${t.projectId}/style-pack/${v1.id}`).set('X-CSRF-Token', t.csrf).send({ summary: 'Just words' });
    expect((await t.state()).latest.tests.outdated).toBe(false);
    await t.agent.patch(`${API}/projects/${t.projectId}/style-pack/${v1.id}`).set('X-CSRF-Token', t.csrf).send({ stylePrompt: 'flat vector shapes, bold outlines' });
    expect((await t.state()).latest.tests.outdated).toBe(true);

    // Round 2 (sample kept): same brief → the same sheet; then a new character on request.
    await t.post(`/${v1.id}/test-shots`);
    const r2 = await t.testsSettled(v1.id);
    expect(r2.tests).toMatchObject({ outdated: false, last: { round: 2, sample: 'Why bees dance to share where flowers are' } });
    expect(r2.characterSheet).toBe(p.characterSheet);
    await t.post(`/${v1.id}/test-shots`, { newCharacter: true });
    const r3 = await t.testsSettled(v1.id);
    expect(r3.characterSheet).not.toBe(p.characterSheet);
  });

  it('approve → active (previous archived); copy to a draft; approve that; turn it off', async () => {
    const before = await t.state();
    const v1 = before.latest;
    expect(v1).toMatchObject({ version: 1, status: 'draft' });

    const a = await t.post(`/${v1.id}/approve`);
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ status: 'active', approvedAt: expect.any(String) });
    expect((await t.state()).active.id).toBe(v1.id);
    expect((await t.post(`/${v1.id}/approve`)).status).toBe(409);
    expect((await t.post(`/${v1.id}/test-shots`)).status).toBe(409); // only drafts are tested
    expect((await t.agent.patch(`${API}/projects/${t.projectId}/style-pack/${v1.id}`).set('X-CSRF-Token', t.csrf).send({ summary: 'x' })).status).toBe(409);

    const c = await t.post(`/${v1.id}/copy`);
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ version: 2, status: 'draft', characterSheet: v1.characterSheet, tests: { status: 'ready', last: { round: 3 } } });
    expect(c.body.pack.stylePrompt).toBe('flat vector shapes, bold outlines');
    const c2 = await t.post(`/${v1.id}/copy`);
    expect(c2.status).toBe(409);
    expect(c2.body.error.message).toMatch(/Version 2 is already a draft/);

    await t.post(`/${c.body.id}/approve`);
    const s = await t.state();
    expect(s.active).toMatchObject({ id: c.body.id, version: 2 });
    expect((await t.prisma.stylePack.findUniqueOrThrow({ where: { id: v1.id } })).status).toBe('archived');

    const off = await t.post(`/${c.body.id}/retire`);
    expect(off.body.status).toBe('archived');
    const after = await t.state();
    expect(after.active).toBeNull();
    expect(after.latest).toMatchObject({ id: c.body.id, status: 'archived' }); // still shown, so it can be copied back
    expect((await t.post(`/${c.body.id}/retire`)).status).toBe(409);
    expect((await t.post(`/${c.body.id}/copy`)).body).toMatchObject({ version: 3, status: 'draft' });

    const audit = await t.prisma.auditLog.findMany({ where: { workspaceId: t.ws, action: { startsWith: 'style_pack.' } }, select: { action: true } });
    expect(new Set(audit.map((x) => x.action))).toEqual(new Set(['style_pack.edit', 'style_pack.test_shots', 'style_pack.approve', 'style_pack.copy', 'style_pack.retire']));
  });

  it('no video provider only skips the clip; no image provider fails the round with a reason', async () => {
    const { AiGateway, GateRequired } = await import('../src/modules/ai-gateway/public');
    const gw = t.app.get(AiGateway);
    const real = gw.call.bind(gw);
    const spy = jest.spyOn(gw, 'call');
    const p2 = await t.prisma.project.create({ data: { workspaceId: t.ws, clientId: (await t.prisma.project.findUniqueOrThrow({ where: { id: t.projectId } })).clientId, title: 'No providers' } });
    const user = await t.prisma.user.findFirstOrThrow({ where: { memberships: { some: { workspaceId: t.ws } } } });
    const mk = () => t.prisma.stylePack.create({ data: { workspaceId: t.ws, projectId: p2.id, version: 1, status: 'draft', pack: JSON.parse(JSON.stringify({ ...PACK, characterBrief: null })), sourceKey: 'none', createdBy: user.id } });
    const settle = (id: string) => (async () => {
      for (const end = Date.now() + 180_000; Date.now() < end;) {
        const r = await t.prisma.stylePack.findUniqueOrThrow({ where: { id } });
        if (['ready', 'failed'].includes(r.testStatus)) return r;
        await new Promise((res) => setTimeout(res, 300));
      }
      throw new Error('timed out');
    })();
    const run = (id: string) => t.agent.post(`${API}/projects/${p2.id}/style-pack/${id}/test-shots`).set('X-CSRF-Token', t.csrf).send({ sample: 'A kettle that whistles a tune' });

    try {
      spy.mockImplementation(((scope: never, cap: string, req: never, sig: never) => (cap === 'video' ? Promise.reject(new GateRequired('no_provider', 'No AI video provider is set up')) : real(scope, cap as never, req, sig))) as never);
      const a = await mk();
      expect((await run(a.id)).status).toBe(202);
      const ra = await settle(a.id);
      expect(ra.testStatus).toBe('ready');
      expect(ra.tests).toMatchObject({ clip: null, notes: expect.arrayContaining([expect.stringMatching(/^No test clip: no AI video provider is available \(No AI video provider is set up\)/)]) });
      expect((ra.tests as { shots: { label: string }[] }).shots.map((s) => s.label)).toEqual(['Opening shot', 'Detail', 'Text space']);

      spy.mockImplementation((() => Promise.reject(new GateRequired('budget_reached', 'The monthly AI budget is spent'))) as never);
      await t.prisma.stylePack.update({ where: { id: a.id }, data: { status: 'archived' } });
      const b = await t.prisma.stylePack.create({ data: { workspaceId: t.ws, projectId: p2.id, version: 2, status: 'draft', pack: JSON.parse(JSON.stringify(PACK)), sourceKey: 'none', createdBy: user.id } });
      await run(b.id);
      const rb = await settle(b.id);
      expect(rb).toMatchObject({ testStatus: 'failed', testError: 'No image provider can make the test shots: The monthly AI budget is spent', tests: null, characterSheetAssetId: null });
    } finally {
      spy.mockRestore();
    }
  });
});
