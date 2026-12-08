/**
 * docs/29 §7 V6: the scene asset library.
 *  - A client's characters, settings and props: create (name, aliases, description, reference picture, licence, one
 *    main character), list with scene counts, edit, archive; names are unique per kind; only a character can be main;
 *    a reference must be one of the workspace's pictures; other workspaces get 404s; API keys cannot change it.
 *  - Matching: an entity joins a scene when its name or an alias is said in the scene (whole words); the main
 *    character joins every character scene.
 *  - Pipeline: the storyboard tags scenes from the library and uses the main character instead of inventing one; the
 *    image step adds each entity's description to the scene prompt, passes the scene's library reference picture when
 *    the scene has no storyboard character, and keeps a generated character sheet in the library for later videos.
 *  - The storyboard editor can retag a scene (only with this client's live entities).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { matchSceneEntities } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { AiGateway } from '../src/modules/ai-gateway/public';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
jest.setTimeout(300_000);
// A real 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

async function login(workspaceId: string, role: 'admin' | 'editor'): Promise<Session> {
  const user = await prisma.user.create({ data: { email: `lib-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: role, passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.66.${ipSeq++}`).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId: user.id };
}
async function workspace(name: string) {
  const w = await prisma.workspace.create({ data: { name } });
  return { id: w.id, admin: await login(w.id, 'admin') };
}
async function writeKey(s: Session): Promise<string> {
  const r = await s.agent.post(`${API}/api-keys`).set('X-CSRF-Token', s.csrf).send({ name: 'n8n', scopes: ['read', 'write'] });
  expect(r.status).toBe(201);
  return r.body.key;
}
const send = (s: Session, method: 'post' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
async function waitRun(s: Session, id: string) {
  const end = Date.now() + 240_000;
  for (;;) {
    const r = (await get(s, `/runs/${id}`)).body;
    if (['completed', 'failed'].includes(r.status) || r.gateReason) return r;
    if (Date.now() > end) throw new Error('run timeout');
    await new Promise((x) => setTimeout(x, 200));
  }
}
const picture = (workspaceId: string, key: string) => app.get(MediaService).put({ workspaceId, kind: 'upload', body: PNG, mime: 'image/png', idempotencyKey: `lib-${key}-${workspaceId}` });

it('matches by whole words in narration, caption or prompt; the main character joins character scenes', () => {
  const lib = [
    { id: 'maya', kind: 'character', name: 'Maya', aliases: [], isDefault: true },
    { id: 'shop', kind: 'setting', name: 'The bakery', aliases: ['shop'], isDefault: false },
    { id: 'bottle', kind: 'prop', name: 'Cold brew bottle', aliases: ['bottle'], isDefault: false },
  ];
  expect(matchSceneEntities({ narration: 'We open the bakery at six.', prompt: 'Warm light.', hasCharacter: false }, lib)).toEqual(['shop']);
  expect(matchSceneEntities({ narration: 'Pour it into the bottle!', prompt: 'Close-up.', hasCharacter: true }, lib)).toEqual(['maya', 'bottle']);
  expect(matchSceneEntities({ narration: 'Shopping tips', caption: 'bottles', prompt: 'x', hasCharacter: false }, lib)).toEqual([]); // whole words only
  expect(matchSceneEntities({ caption: 'THE BAKERY', prompt: 'x', hasCharacter: false }, lib)).toEqual(['shop']);
});

it('manages a client library: create, unique names, one main character, references, edit, archive, isolation, roles', async () => {
  const ws = await workspace('Library A');
  const s = ws.admin;
  const client = (await send(s, 'post', '/clients', { name: 'Bean & Co', defaultPlatforms: ['youtube'] })).body;
  const ref = await picture(ws.id, 'ref');

  const maya = await send(s, 'post', `/clients/${client.id}/library`, { kind: 'character', name: 'Maya', description: 'Early 30s, short curly black hair, round glasses, mustard cardigan.', isDefault: true, licence: 'Client’s own presenter' });
  expect(maya.status).toBe(201);
  expect(maya.body).toMatchObject({ kind: 'character', name: 'Maya', isDefault: true, sceneCount: 0, referenceAssetId: null });
  expect(Number.isInteger(maya.body.seed)).toBe(true);
  const shop = await send(s, 'post', `/clients/${client.id}/library`, { kind: 'setting', name: 'The bakery', aliases: ['shop', 'Shop'], description: 'Small bakery, white tiles, wooden counter, chalkboard menu.', referenceAssetId: ref.id });
  expect(shop.status).toBe(201);
  expect(shop.body.aliases).toEqual(['Shop']); // de-duplicated, case-insensitive
  expect(shop.body.referenceUrl).toBe(`/api/v1/media/${ref.id}/file`);

  // Same name and kind again (any case): refused. Only a character can be main. A reference must be a picture here.
  expect((await send(s, 'post', `/clients/${client.id}/library`, { kind: 'setting', name: 'the BAKERY', description: 'Another bakery description here.' })).status).toBe(400);
  expect((await send(s, 'post', `/clients/${client.id}/library`, { kind: 'prop', name: 'Mug', description: 'A white logo mug, glossy.', isDefault: true })).status).toBe(400);
  const other = await workspace('Library B');
  const foreign = await picture(other.id, 'foreign');
  expect((await send(s, 'post', `/clients/${client.id}/library`, { kind: 'prop', name: 'Mug', description: 'A white logo mug, glossy.', referenceAssetId: foreign.id })).status).toBe(400);

  // A second main character takes over from the first.
  const leo = await send(s, 'post', `/clients/${client.id}/library`, { kind: 'character', name: 'Leo', description: 'Tall barista, beard, green apron, rolled sleeves.', isDefault: true });
  expect(leo.status).toBe(201);
  let list = (await get(s, `/clients/${client.id}/library`)).body.items as { name: string; isDefault: boolean }[];
  expect(list.map((e) => [e.name, e.isDefault])).toEqual([['Leo', true], ['Maya', false], ['The bakery', false]]);

  // Edit, archive (gone from the list; the name is free again).
  const edited = await send(s, 'patch', `/library/${maya.body.id}`, { isDefault: true, description: 'Early 30s, short curly black hair, round glasses, mustard cardigan, silver earrings.' });
  expect(edited.status).toBe(200);
  expect(edited.body.isDefault).toBe(true);
  expect((await send(s, 'delete', `/library/${leo.body.id}`)).status).toBe(204);
  list = (await get(s, `/clients/${client.id}/library`)).body.items;
  expect(list.map((e) => e.name)).toEqual(['Maya', 'The bakery']);
  expect((await send(s, 'post', `/clients/${client.id}/library`, { kind: 'character', name: 'Leo', description: 'Tall barista, beard, green apron, rolled sleeves.' })).status).toBe(201);

  // Other workspaces see nothing; API keys cannot change it (the library is managed in the app).
  expect((await get(other.admin, `/clients/${client.id}/library`)).status).toBe(404);
  expect((await send(other.admin, 'patch', `/library/${maya.body.id}`, { name: 'Stolen' })).status).toBe(404);
  const key = await writeKey(s);
  expect((await request(app.getHttpServer()).post(`${API}/clients/${client.id}/library`).set('Authorization', `Bearer ${key}`).send({ kind: 'prop', name: 'Cup', description: 'A paper cup with the logo.' })).status).toBe(403);

  // Audited.
  const audit = await prisma.auditLog.findMany({ where: { workspaceId: ws.id, action: { startsWith: 'library.entity.' } }, select: { action: true } });
  expect(audit.map((x) => x.action).sort()).toEqual(['library.entity.archive', 'library.entity.create', 'library.entity.create', 'library.entity.create', 'library.entity.create', 'library.entity.update']);
});

it('the storyboard tags scenes from the library; the image step uses descriptions, references and keeps the character sheet', async () => {
  const ws = await workspace('Library pipeline');
  const s = ws.admin;
  const client = (await send(s, 'post', '/clients', { name: 'Crumb', defaultPlatforms: ['youtube'] })).body;
  const shopRef = await picture(ws.id, 'shop');
  const maya = (await send(s, 'post', `/clients/${client.id}/library`, { kind: 'character', name: 'Maya', description: 'Early 30s, short curly black hair, round glasses, mustard cardigan.', isDefault: true })).body;
  const shop = (await send(s, 'post', `/clients/${client.id}/library`, { kind: 'setting', name: 'The bakery', aliases: ['shop'], description: 'Small bakery, white subway tiles, wooden counter, chalkboard menu.', referenceAssetId: shopRef.id })).body;
  const bottle = (await send(s, 'post', `/clients/${client.id}/library`, { kind: 'prop', name: 'Cold brew bottle', aliases: ['bottle'], description: 'Matte black 500 ml glass bottle with a kraft label.' })).body;

  const p = (await send(s, 'post', '/projects', { clientId: client.id, title: 'Morning routine', targetSeconds: 15, videoMode: 'cheap' })).body;
  const saved = await send(s, 'post', `/projects/${p.id}/scripts`, {
    language: 'en', basedOnVersion: 0, title: 'Morning routine', hook: 'Six a.m. and the ovens are hot.', body: 'A morning at the bakery.', cta: 'Follow for more.',
    scenes: [
      { sceneNo: 1, text: 'Six a.m. and the ovens are hot.', caption: 'Six a.m.' },
      { sceneNo: 2, text: 'We open the bakery doors.', caption: 'Doors open' },
      { sceneNo: 3, text: 'Pour the cold brew into the bottle.', caption: 'Cold brew' },
    ],
  });
  expect(saved.status).toBe(201);

  const gateway = app.get(AiGateway);
  const real = gateway.call.bind(gateway);
  const images: { sceneNo: number; prompt: string; reference: Buffer | null }[] = [];
  const spy = jest.spyOn(gateway, 'call').mockImplementation((async (scope: unknown, cap: string, req: { kind: string; prompt?: string; sceneNo?: number; reference?: Buffer }, signal: AbortSignal) => {
    if (cap === 'image' && req.kind === 'image') images.push({ sceneNo: req.sceneNo!, prompt: req.prompt!, reference: req.reference ?? null });
    return real(scope as never, cap as never, req as never, signal);
  }) as never);
  let run;
  try {
    const r = await send(s, 'post', `/projects/${p.id}/runs`, { templateKey: 'custom', nodes: ['story', 'image'] });
    expect(r.status).toBe(201);
    run = await waitRun(s, r.body.runId);
  } finally {
    spy.mockRestore();
  }
  expect(run.status).toBe('completed');

  // Tags: the bakery in scene 2, the bottle in scene 3, Maya in every character scene.
  const sb = await prisma.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } });
  for (const sc of sb.scenes) {
    const want = [...(sc.hasCharacter ? [maya.id] : []), ...(sc.sceneNo === 2 ? [shop.id] : []), ...(sc.sceneNo === 3 ? [bottle.id] : [])];
    expect(sc.entityIds).toEqual(want);
  }
  const characterScenes = sb.scenes.filter((x) => x.hasCharacter);
  if (characterScenes.length) expect((sb.character as { description: string }).description).toBe(maya.description);

  // Image prompts carry the descriptions; a scene without a storyboard character uses its library reference picture.
  const img = (n: number) => images.find((x) => x.sceneNo === n)!;
  expect(img(2).prompt).toContain(shop.description);
  expect(img(3).prompt).toContain(bottle.description);
  expect(img(1).prompt).not.toContain(shop.description);
  if (!sb.scenes[1]!.hasCharacter) expect(img(2).reference?.equals(PNG)).toBe(true);
  if (!sb.scenes[2]!.hasCharacter) expect(img(3).reference).toBeNull(); // the bottle has no picture
  // The character sheet drawn for Maya is kept in the library (later videos reuse the same face).
  if (characterScenes.length) {
    const after = await prisma.storyboard.findUniqueOrThrow({ where: { id: sb.id } });
    const entity = await prisma.sceneEntity.findUniqueOrThrow({ where: { id: maya.id } });
    expect(entity.referenceAssetId).toBe(after.characterRefAssetId);
    expect(img(characterScenes[0]!.sceneNo).prompt).not.toContain('Character "Maya"'); // described once, as the storyboard character
  }

  // The storyboard view lists each scene's entities; the editor retags a scene (a new version).
  const view = (await get(s, `/projects/${p.id}/storyboard`)).body;
  expect(view.scenes[1].entities.map((e: { name: string }) => e.name)).toContain('The bakery');
  const scene1 = view.scenes[0];
  const retag = await send(s, 'patch', `/scenes/${scene1.id}`, { entityIds: [shop.id, bottle.id] });
  expect(retag.status).toBe(200);
  expect(retag.body.version).toBe(sb.version + 1);
  expect(retag.body.scenes[0].entities.map((e: { name: string }) => e.name)).toEqual(['The bakery', 'Cold brew bottle']);
  // Library counts follow the scenes that use each entity.
  const lib = (await get(s, `/clients/${client.id}/library`)).body.items as { name: string; sceneCount: number }[];
  expect(lib.find((e) => e.name === 'The bakery')!.sceneCount).toBeGreaterThanOrEqual(3); // v1 scene 2, v2 scenes 1 and 2

  // Only this client's live entities can be used.
  const otherClient = (await send(s, 'post', '/clients', { name: 'Other', defaultPlatforms: ['youtube'] })).body;
  const stranger = (await send(s, 'post', `/clients/${otherClient.id}/library`, { kind: 'prop', name: 'Mug', description: 'A white logo mug, glossy.' })).body;
  expect((await send(s, 'patch', `/scenes/${retag.body.scenes[0].id}`, { entityIds: [stranger.id] })).status).toBe(400);
  await send(s, 'delete', `/library/${bottle.id}`);
  expect((await send(s, 'patch', `/scenes/${retag.body.scenes[0].id}`, { entityIds: [bottle.id] })).status).toBe(400);
  // An archived entity still shows on the version that used it.
  const v2 = (await get(s, `/projects/${p.id}/storyboard`)).body;
  expect(v2.scenes[0].entities.find((e: { name: string }) => e.name === 'Cold brew bottle').archived).toBe(true);
});
