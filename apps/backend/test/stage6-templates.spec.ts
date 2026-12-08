/**
 * docs/29 §7 V10: the Motion template registry.
 *  - Create (key from the name), list (latest version of each), save a new version, version history, archive (projects
 *    that used it go back to none), re-create an archived key as a new version; every change is audited.
 *  - Validation: a template keeps at least one preset that can draw any scene; tokens are strict hex colours/enums.
 *  - Roles and tenancy: editors manage; API keys cannot change templates; other workspaces see nothing and cannot point a project at it.
 *  - Projects: motionTemplateKey must name a live template of the workspace; the pipeline resolves its latest version.
 *  - Rendering: tokens override the brand kit and look; preset choice and the writer prompt keep to the allowed presets;
 *    the studio preview renders a preset with the tokens.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { motionUser, type MotionInput } from '../src/modules/production/internal/motion';
import { choosePreset } from '../src/modules/production/internal/presets';
import { applyTokens, MotionTemplateService } from '../src/modules/production/internal/templates.service';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
jest.setTimeout(120_000);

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
  const user = await prisma.user.create({ data: { email: `tpl-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: role, passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.67.${ipSeq++}`).send({ email: user.email, password: PW });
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
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);

const BOLD = { name: 'Bold launch', description: 'Big type for launches', tokens: { bg: '#101820', fg: '#FFFFFF', accent: '#FF5A1F', weight: 'black', energy: 'punchy' }, presets: ['hook', 'stat', 'list_item'] };

it('create, list, save versions, history, archive and re-create; audited', async () => {
  const w = await workspace('Tpl CRUD');
  const c = await send(w.admin, 'post', '/motion-templates', BOLD);
  expect(c.status).toBe(201);
  expect(c.body).toMatchObject({ key: 'bold-launch', version: 1, name: 'Bold launch', presets: ['hook', 'stat', 'list_item'], versions: 1, projects: 0 });
  expect(c.body.tokens).toEqual(BOLD.tokens);

  // Same name again: refused (open it and save a version instead).
  expect((await send(w.admin, 'post', '/motion-templates', BOLD)).status).toBe(400);

  const v2 = await send(w.admin, 'put', '/motion-templates/bold-launch', { ...BOLD, tokens: { ...BOLD.tokens, accent: '#00C2A8' }, presets: ['kinetic', 'quote'] });
  expect(v2.status).toBe(200);
  expect(v2.body).toMatchObject({ key: 'bold-launch', version: 2, versions: 2, presets: ['kinetic', 'quote'] });

  const list = await get(w.admin, '/motion-templates');
  expect(list.status).toBe(200);
  expect(list.body.templates).toHaveLength(1);
  expect(list.body.templates[0]).toMatchObject({ key: 'bold-launch', version: 2 });
  expect(list.body.presets.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining(['hook', 'kinetic', 'list_item', 'stat', 'compare', 'chat', 'quote', 'sketch']));
  expect(list.body.presets.find((p: { id: string }) => p.id === 'stat')).toMatchObject({ label: expect.any(String), slots: expect.any(String), sample: expect.any(Object) });

  const hist = await get(w.admin, '/motion-templates/bold-launch/versions');
  expect(hist.body.items.map((v: { version: number }) => v.version)).toEqual([2, 1]);
  expect(hist.body.items[1].tokens.accent).toBe('#FF5A1F');
  expect((await get(w.admin, '/motion-templates/nope/versions')).status).toBe(404);
  expect((await send(w.admin, 'put', '/motion-templates/nope', BOLD)).status).toBe(404);

  // A project points at it; archiving clears the project.
  const client = await prisma.client.create({ data: { workspaceId: w.id, name: 'Acme' } });
  const p = await send(w.admin, 'post', '/projects', { clientId: client.id, title: 'Launch', motionTemplateKey: 'bold-launch' });
  expect(p.status).toBe(201);
  expect(p.body.motionTemplateKey).toBe('bold-launch');
  expect((await get(w.admin, '/motion-templates')).body.templates[0].projects).toBe(1);

  expect((await send(w.admin, 'delete', '/motion-templates/bold-launch')).status).toBe(204);
  expect((await get(w.admin, '/motion-templates')).body.templates).toHaveLength(0);
  expect((await prisma.project.findUniqueOrThrow({ where: { id: p.body.id } })).motionTemplateKey).toBeNull();
  expect((await send(w.admin, 'delete', '/motion-templates/bold-launch')).status).toBe(404);

  // Re-creating an archived key continues its versions.
  const again = await send(w.admin, 'post', '/motion-templates', BOLD);
  expect(again.status).toBe(201);
  expect(again.body).toMatchObject({ key: 'bold-launch', version: 3 });

  const audit = await prisma.auditLog.findMany({ where: { workspaceId: w.id, action: { startsWith: 'motion_template.' } }, orderBy: { at: 'asc' } });
  expect(audit.map((x) => x.action)).toEqual(['motion_template.create', 'motion_template.save', 'motion_template.archive', 'motion_template.create']);
});

it('validation: one always-fits preset, strict tokens, unique presets', async () => {
  const w = await workspace('Tpl validation');
  const bad = async (body: object) => (await send(w.admin, 'post', '/motion-templates', { ...BOLD, ...body })).status;
  expect(await bad({ presets: ['stat', 'compare'] })).toBe(400); // nothing that fits every scene
  expect(await bad({ presets: [] })).toBe(400);
  expect(await bad({ presets: ['hook', 'hook'] })).toBe(400);
  expect(await bad({ presets: ['hook', 'spinning-cube'] })).toBe(400);
  expect(await bad({ tokens: { bg: 'red' } })).toBe(400);
  expect(await bad({ tokens: { bg: '#000000', glow: true } })).toBe(400);
  expect(await bad({ name: 'x' })).toBe(400);
  expect(await bad({ name: '!!' })).toBe(400); // no usable key
  expect(await bad({ name: 'Sketchy', presets: ['sketch'], tokens: {} })).toBe(201);
});

it('roles and tenancy: editors manage, API keys cannot; other workspaces see nothing and cannot use the key', async () => {
  const a = await workspace('Tpl A');
  const b = await workspace('Tpl B');
  const editor = await login(a.id, 'editor');
  expect((await send(editor, 'post', '/motion-templates', BOLD)).status).toBe(201);
  expect((await get(a.admin, '/motion-templates')).body.templates).toHaveLength(1);
  const key = await writeKey(a.admin);
  const api = () => request(app.getHttpServer());
  expect((await api().post(`${API}/motion-templates`).set('Authorization', `Bearer ${key}`).send({ ...BOLD, name: 'Other' })).status).toBe(403);
  expect((await api().put(`${API}/motion-templates/bold-launch`).set('Authorization', `Bearer ${key}`).send(BOLD)).status).toBe(403);
  expect((await api().delete(`${API}/motion-templates/bold-launch`).set('Authorization', `Bearer ${key}`)).status).toBe(403);

  expect((await get(b.admin, '/motion-templates')).body.templates).toHaveLength(0);
  expect((await get(b.admin, '/motion-templates/bold-launch/versions')).status).toBe(404);
  expect((await send(b.admin, 'put', '/motion-templates/bold-launch', BOLD)).status).toBe(404);
  const clientB = await prisma.client.create({ data: { workspaceId: b.id, name: 'Beta' } });
  const pb = await send(b.admin, 'post', '/projects', { clientId: clientB.id, title: 'B', motionTemplateKey: 'bold-launch' });
  expect(pb.status).toBe(400);
  expect(JSON.stringify(pb.body)).toContain('motionTemplateKey');

  // Same workspace: set and clear on an existing project.
  const clientA = await prisma.client.create({ data: { workspaceId: a.id, name: 'Alpha' } });
  const pa = await send(a.admin, 'post', '/projects', { clientId: clientA.id, title: 'A' });
  expect(pa.body.motionTemplateKey).toBeNull();
  const up = await send(a.admin, 'patch', `/projects/${pa.body.id}`, { motionTemplateKey: 'bold-launch' }).set("If-Match", `"v${pa.body.version}"`);
  expect(up.status).toBe(200);
  expect(up.body.motionTemplateKey).toBe('bold-launch');
  expect((await send(a.admin, 'patch', `/projects/${pa.body.id}`, { motionTemplateKey: 'missing-one' }).set("If-Match", `"v${up.body.version}"`)).status).toBe(400);
  const cleared = await send(a.admin, 'patch', `/projects/${pa.body.id}`, { motionTemplateKey: null }).set("If-Match", `"v${up.body.version}"`);
  expect(cleared.status).toBe(200);
  expect(cleared.body.motionTemplateKey).toBeNull();
});

it('the pipeline resolves the latest version; tokens override the brand kit; presets are narrowed', async () => {
  const w = await workspace('Tpl pipeline');
  await send(w.admin, 'post', '/motion-templates', BOLD);
  await send(w.admin, 'put', '/motion-templates/bold-launch', { ...BOLD, tokens: { accent: '#00C2A8', case: 'upper' }, presets: ['stat', 'kinetic'] });
  const svc = app.get(MotionTemplateService);
  const t = await svc.forProject(w.id, 'bold-launch');
  expect(t).toMatchObject({ key: 'bold-launch', version: 2, presets: ['stat', 'kinetic'], tokens: { accent: '#00C2A8', case: 'upper' } });
  expect(await svc.forProject(w.id, null)).toBeNull();
  expect(await svc.forProject(w.id, 'missing')).toBeNull();
  const other = await workspace('Tpl other');
  expect(await svc.forProject(other.id, 'bold-launch')).toBeNull();

  // Unset tokens keep the brand kit; set ones win.
  const themed = applyTokens({ bg: '#111111', fg: '#EEEEEE', accent: '#123456' }, null, t);
  expect(themed.palette).toEqual({ bg: '#111111', fg: '#EEEEEE', accent: '#00C2A8' });
  expect(themed.look).toMatchObject({ case: 'upper', weight: 'black' });
  expect(Object.keys(themed.look!.presets).sort()).toEqual(['kinetic', 'stat']);
  expect(applyTokens({ bg: '#111111', fg: '#EEEEEE', accent: '#123456' }, null, null)).toEqual({ palette: { bg: '#111111', fg: '#EEEEEE', accent: '#123456' }, look: null });

  // The deterministic preset chooser and the writer prompt keep to the allowed presets.
  const input: MotionInput = {
    sceneNo: 1, caption: 'Save 10 hours a week', narration: 'Most teams lose 10 hours a week to manual edits. Here is how to get them back.', durationS: 4, width: 540, height: 960,
    palette: themed.palette, style: 'x', brandName: 'Acme', words: [], instructions: null, seed: 's', look: themed.look, allowedPresets: ['stat', 'kinetic'],
  };
  for (let seed = 0; seed < 20; seed++) expect(['stat', 'kinetic']).toContain(choosePreset(input, seed).preset);
  expect(choosePreset({ ...input, allowedPresets: ['kinetic'] }, 3).preset).toBe('kinetic');
  expect(motionUser(input)).toContain('allows only these presets: stat, kinetic');
  expect(motionUser({ ...input, allowedPresets: null })).not.toContain('allows only these presets');
});

it('studio preview renders a preset with the tokens; a foreign client is 404', async () => {
  const w = await workspace('Tpl preview');
  const viewer = await login(w.id, 'editor');
  const r = await send(viewer, 'post', '/motion-templates/preview', { preset: 'stat', tokens: { bg: '#0A0B0C', accent: '#FF5A1F' } });
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ ok: true, width: 540, height: 960, durationS: 4, problems: [] });
  expect(r.body.html).toMatch(/<html|<!doctype/i);
  expect(r.body.html.toLowerCase()).toContain('#0a0b0c');
  expect(r.body.html.toLowerCase()).toContain('#ff5a1f');
  expect(r.body.html).toContain('73'); // the stat sample

  const wide = await send(viewer, 'post', '/motion-templates/preview', { preset: 'kinetic', aspectRatio: '16x9', slots: { lines: ['Hello', 'there'] } });
  expect(wide.status).toBe(200);
  expect(wide.body.width).toBeGreaterThan(wide.body.height);

  const client = await prisma.client.create({ data: { workspaceId: w.id, name: 'Kit Co' } });
  expect((await send(viewer, 'post', '/motion-templates/preview', { preset: 'hook', clientId: client.id })).status).toBe(200);
  const other = await workspace('Tpl preview other');
  const foreign = await prisma.client.create({ data: { workspaceId: other.id, name: 'Foreign' } });
  expect((await send(viewer, 'post', '/motion-templates/preview', { preset: 'hook', clientId: foreign.id })).status).toBe(404);
  expect((await send(viewer, 'post', '/motion-templates/preview', { preset: 'nope' })).status).toBe(400);
});
