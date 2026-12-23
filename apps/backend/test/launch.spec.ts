/**
 * GA: the go-live checklist (automatic checks + signed-off manual items + the go-live decision, refused while anything
 * required is blocking), UAT feedback per video (test strategy §8), AI-content disclosure on posts (NFR-CMP-04), Meta's
 * data deletion callback (signed request → tokens removed, status by confirmation code), the production config guard
 * and the version endpoint.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { productionChecks } from '../src/platform/production';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.55.${ipSeq++}`;
jest.setTimeout(120_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function login(key: string, role: 'admin' | 'editor', workspaceId?: string, platformRole: 'none' | 'support' | 'superadmin' = 'none'): Promise<Session> {
  const wsId = workspaceId ?? (await prisma.workspace.create({ data: { name: `Launch ${key}` } })).id;
  const email = `l-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `Lee ${key}`, passwordHash: await hashPassword(PW), platformRole } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: wsId, userId: user.id };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body: object = {}) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

/** A project of a new client with `withVideo` final video. */
async function project(ws: string, withVideo = true, clientName = `Pilot ${randomUUID().slice(0, 5)}`) {
  const c = await prisma.client.create({ data: { workspaceId: ws, name: clientName } });
  const p = await prisma.project.create({ data: { workspaceId: ws, clientId: c.id, title: `UAT video ${randomUUID().slice(0, 4)}` } });
  if (withVideo) await prisma.mediaVersion.create({ data: { workspaceId: ws, projectId: p.id, videoId: await videoOf(prisma, p.id), version: 1, assetId: randomUUID(), sha256: 'x'.repeat(64), durationMs: 15_000, width: 1080, height: 1920, fps: 30, sizeBytes: 1 } });
  return { clientId: c.id, projectId: p.id };
}
const signed = (payload: object, secret = 'sim-meta-app-secret') => {
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${createHmac('sha256', secret).update(p).digest('base64url')}.${p}`;
};

let admin: Session;
let editor: Session;
let other: Session;
let staff: Session; // docs/35 G28: platform staff own the go-live checklist
let staff2: Session;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  admin = await login('admin', 'admin');
  editor = await login('editor', 'editor', admin.workspaceId);
  other = await login('other', 'admin');
  staff = await login('staff', 'admin', undefined, 'superadmin');
  staff2 = await login('staff2', 'admin', undefined, 'support');
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('go-live checklist', () => {
  it('lists every item with automatic results; simulated subsystems and missing evidence block; only platform staff see it', async () => {
    const r = await get(staff, '/launch');
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(25);
    const by = Object.fromEntries(r.body.items.map((i: { key: string }) => [i.key, i]));
    expect(by.ai_providers).toMatchObject({ kind: 'auto', status: 'simulated', blocking: true });
    expect(by.platform_credentials).toMatchObject({ status: 'simulated', blocking: true });
    expect(by.payments).toMatchObject({ status: 'simulated', required: false, blocking: false });
    expect(by.production_config.status).toBe('simulated'); // NODE_ENV=test
    expect(by.ai_disclosure.status).toBe('pass');
    expect(by.uat_feedback).toMatchObject({ status: 'fail', detail: 'No UAT feedback yet' });
    expect(by.youtube_audit).toMatchObject({ kind: 'manual', status: 'open', blocking: true, signedBy: null });
    expect(r.body.summary.blocking).toBeGreaterThan(10);
    expect(r.body.decision).toBeNull();
    expect(r.body.build).toMatchObject({ environment: 'test', version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
    expect((await get(editor, '/launch')).status).toBe(403);
    // docs/35 G28: a customer's admin never gets the operator's checklist (BitLocker, encryption key, chaos tests).
    expect((await get(admin, '/launch')).status).toBe(403);
    expect((await send(admin, 'put', '/launch/items/bitlocker', { status: 'done', note: 'Device encryption on' })).status).toBe(403);
    expect((await send(admin, 'post', '/launch/decision', { note: 'Go live on Monday with both pilots' })).status).toBe(403);
  });

  it('manual sign-off needs a note, a waiver a reason; automatic items cannot be signed; every change is audited', async () => {
    expect((await send(staff, 'put', '/launch/items/bitlocker', { status: 'done' })).status).toBe(400);
    expect((await send(staff, 'put', '/launch/items/bitlocker', { status: 'waived', note: 'later' })).status).toBe(400);
    expect((await send(staff, 'put', '/launch/items/ai_providers', { status: 'done', note: 'keys added' })).status).toBe(409);
    expect((await send(staff, 'put', '/launch/items/nope', { status: 'done', note: 'x x x' })).status).toBe(404);
    const r = await send(staff, 'put', '/launch/items/bitlocker', { status: 'done', note: 'Device encryption on, checked 27 Nov' });
    expect(r.status).toBe(200);
    const item = r.body.items.find((i: { key: string }) => i.key === 'bitlocker');
    expect(item).toMatchObject({ status: 'done', blocking: false, signedBy: 'Lee staff', detail: 'Device encryption on, checked 27 Nov' });
    // One checklist for the installation: another staff member, in another workspace, sees the same sign-off.
    expect((await get(staff2, '/launch')).body.items.find((i: { key: string }) => i.key === 'bitlocker')).toMatchObject({ status: 'done', signedBy: 'Lee staff' });
    const w = await send(staff, 'put', '/launch/items/youtube_audit', { status: 'waived', note: 'Private uploads accepted by the Business Owner until the audit passes' });
    expect(w.body.items.find((i: { key: string }) => i.key === 'youtube_audit')).toMatchObject({ status: 'waived', blocking: false });
    const audit = await prisma.auditLog.findMany({ where: { actorId: staff.userId, action: 'launch.sign' } });
    expect(audit).toHaveLength(2);
    expect(audit.every((x) => x.workspaceId === null)).toBe(true); // installation-wide, not a customer's audit log
    // Reopen → open again.
    const o = await send(staff2, 'put', '/launch/items/bitlocker', { status: 'open' });
    expect(o.body.items.find((i: { key: string }) => i.key === 'bitlocker')).toMatchObject({ status: 'open', signedBy: null });
    expect(await prisma.launchItem.count({ where: { workspaceId: { not: '00000000-0000-0000-0000-000000000000' } } })).toBe(0);
  });

  it('the go-live decision is refused while required items block, naming them; nothing to withdraw', async () => {
    expect((await send(staff, 'post', '/launch/decision', { note: 'short' })).status).toBe(400);
    const r = await send(staff, 'post', '/launch/decision', { note: 'Go live on Monday with both pilots' });
    expect(r.status).toBe(409);
    expect(r.body.error.details.blocking).toEqual(expect.arrayContaining(['ai_providers', 'platform_credentials', 'uat_po', 'uat_bo']));
    expect(r.body.error.details.blocking).not.toContain('youtube_audit'); // waived above
    expect(r.body.error.details.blocking).not.toContain('payments'); // optional
    expect((await send(staff, 'delete', '/launch/decision')).status).toBe(409);
  });

  it('with every required item ready the Business Owner records the decision; reopening an item withdraws it', async () => {
    // Every manual item signed for the installation; the automatic ones this test environment cannot satisfy still block.
    const s = staff;
    const view = (await get(s, '/launch')).body;
    for (const i of view.items.filter((x: { kind: string }) => x.kind === 'manual')) {
      expect((await send(s, 'put', `/launch/items/${i.key}`, { status: 'done', note: 'Checked in the GA rehearsal' })).status).toBe(200);
    }
    const left = (await get(s, '/launch')).body.items.filter((i: { blocking: boolean }) => i.blocking).map((i: { key: string }) => i.key);
    // Only automatic items remain, and only those this test environment cannot satisfy (simulation, local storage...).
    expect(left.every((k: string) => ['production_config', 'ai_providers', 'platform_credentials', 'alert_channel', 'backups', 'backups_offsite', 'restore_drill', 'budgets_alerts', 'uat_feedback'].includes(k))).toBe(true);
    expect((await send(s, 'post', '/launch/decision', { note: 'Rehearsal: must still be refused' })).status).toBe(409);
  });
});

describe('UAT feedback per video', () => {
  it('needs a finished video; one answer per person (replaced on re-answer); errors need a description; summary on /launch', async () => {
    const none = await project(admin.workspaceId, false);
    expect((await send(editor, 'put', `/projects/${none.projectId}/uat-feedback`, { usable: true, minutes: 12, hadErrors: false })).status).toBe(409);

    const v = await project(admin.workspaceId, true, 'Brewline Cafés');
    expect((await send(editor, 'put', `/projects/${v.projectId}/uat-feedback`, { usable: false, minutes: 30, hadErrors: true })).status).toBe(400);
    const a1 = await send(editor, 'put', `/projects/${v.projectId}/uat-feedback`, { usable: false, minutes: 30, approvalClear: true, hadErrors: true, errors: 'Captions overlapped the logo in scene 3' });
    expect(a1.status).toBe(200);
    expect(a1.body).toMatchObject({ usable: false, minutes: 30, hadErrors: true, version: 1, userName: 'Lee editor' });
    const a2 = await send(editor, 'put', `/projects/${v.projectId}/uat-feedback`, { usable: true, minutes: 8, approvalClear: true, hadErrors: false, errors: 'ignored when no errors' });
    expect(a2.body).toMatchObject({ id: a1.body.id, usable: true, minutes: 8, errors: null });
    await send(admin, 'put', `/projects/${v.projectId}/uat-feedback`, { usable: true, minutes: 12, approvalClear: false, hadErrors: true, errors: 'Approval link expired before the client opened it' });
    const list = await get(editor, `/projects/${v.projectId}/uat-feedback`);
    expect(list.body.items).toHaveLength(2);

    const uat = (await get(staff, '/launch')).body.uat;
    expect(uat).toMatchObject({ entries: 2, videos: 1, usablePct: 100, avgMinutes: 10, approvalClearPct: 50, errorPct: 50 });
    expect(uat.perClient).toEqual([expect.objectContaining({ name: 'Brewline Cafés', videos: 1, usablePct: 100 })]);
    expect(uat.recentErrors[0]).toMatchObject({ clientName: 'Brewline Cafés', errors: 'Approval link expired before the client opened it', by: 'Lee admin' });
    const item = (await get(staff, '/launch')).body.items.find((i: { key: string }) => i.key === 'uat_feedback');
    expect(item.detail).toContain('Brewline Cafés: 1');
    // isolation
    expect((await get(other, `/projects/${v.projectId}/uat-feedback`)).status).toBe(404);
  });
});

describe('compliance', () => {
  it('NFR-CMP-04: posts carry the AI-content label by default and it can be turned off before publishing', async () => {
    const v = await project(admin.workspaceId);
    const acc = await prisma.socialAccount.create({ data: { workspaceId: admin.workspaceId, clientId: v.clientId, platform: 'youtube', externalId: `sim-yt-${randomUUID()}`, displayName: 'Pilot YT', scopes: [] } });
    const post = await prisma.post.create({ data: { workspaceId: admin.workspaceId, projectId: v.projectId, videoId: await videoOf(prisma, v.projectId), clientId: v.clientId, mediaVersionId: randomUUID(), accountId: acc.id, platform: 'youtube', title: 'Five café tools', publishAt: new Date(Date.now() + 86_400_000) } });
    expect((await get(admin, `/posts/${post.id}`)).body.aiDisclosure).toBe(true);
    const off = await send(admin, 'patch', `/posts/${post.id}`, { aiDisclosure: false });
    expect(off.status).toBe(200);
    expect(off.body.aiDisclosure).toBe(false);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).aiDisclosure).toBe(false);
  });

  it("Meta's data deletion callback: verified request → the person's accounts lose their tokens; status by code", async () => {
    const v = await project(admin.workspaceId);
    const metaUser = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const acc = await prisma.socialAccount.create({ data: { workspaceId: admin.workspaceId, clientId: v.clientId, platform: 'instagram', externalId: metaUser, displayName: 'Pilot IG', scopes: [], accessTokenEnc: 'x', refreshTokenEnc: 'y' } });
    const post = await prisma.post.create({ data: { workspaceId: admin.workspaceId, projectId: v.projectId, videoId: await videoOf(prisma, v.projectId), clientId: v.clientId, mediaVersionId: randomUUID(), accountId: acc.id, platform: 'instagram', status: 'scheduled', publishAt: new Date(Date.now() + 86_400_000) } });

    const bad = await request(app.getHttpServer()).post(`${API}/platforms/meta/data-deletion`).type('form').send({ signed_request: signed({ algorithm: 'HMAC-SHA256', user_id: metaUser }, 'wrong-secret') });
    expect(bad.status).toBe(400);
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.id } })).accessTokenEnc).toBe('x');

    const r = await request(app.getHttpServer()).post(`${API}/platforms/meta/data-deletion`).type('form').send({ signed_request: signed({ algorithm: 'HMAC-SHA256', user_id: metaUser, issued_at: 1 }) });
    expect(r.status).toBe(200);
    expect(r.body.confirmation_code).toMatch(/^[A-F0-9]{12}$/);
    expect(r.body.url).toMatch(new RegExp(`/data-deletion\\?code=${r.body.confirmation_code}$`));
    expect(await prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.id } })).toMatchObject({ status: 'disconnected', accessTokenEnc: null, refreshTokenEnc: null });
    expect((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe('held');
    expect(await prisma.auditLog.findFirst({ where: { targetId: acc.id, action: 'social_account.data_deletion' } })).toBeTruthy();

    const st = await request(app.getHttpServer()).get(`${API}/data-deletion/${r.body.confirmation_code}`);
    expect(st.body).toMatchObject({ status: 'completed', accounts: 1, platform: 'meta' });
    const nobody = await request(app.getHttpServer()).post(`${API}/platforms/meta/data-deletion`).type('form').send({ signed_request: signed({ algorithm: 'HMAC-SHA256', user_id: 'unknown-person' }) });
    expect((await request(app.getHttpServer()).get(`${API}/data-deletion/${nobody.body.confirmation_code}`)).body).toMatchObject({ status: 'no_data', accounts: 0 });
    expect((await request(app.getHttpServer()).get(`${API}/data-deletion/NOTACODE`)).status).toBe(404);
  });
});

describe('production readiness', () => {
  it('the production guard lists what would stop a production start; the version endpoint says what is running', async () => {
    const checks = productionChecks();
    expect(checks.map((c) => c.key)).toEqual(['https', 'db_password', 'redis_password', 's3_secret', 'internal_approval', 'simulation', 'backup_key', 'preview_origin', 'client_ip']);
    expect(checks.find((c) => c.key === 'backup_key')!.ok).toBe(false); // tests have no separate backup key
    expect(checks.find((c) => c.key === 'client_ip')!.ok).toBe(false); // tests trust loopback only, like the laptop
    expect(checks.find((c) => c.key === 'preview_origin')!.ok).toBe(false); // localhost:9000 shares the app's hostname
    expect(checks.find((c) => c.key === 'https')!.ok).toBe(false); // http://localhost in tests
    expect(checks.find((c) => c.key === 'simulation')!.ok).toBe(false);
    const v = await request(app.getHttpServer()).get('/health/version');
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ version: expect.any(String), environment: 'test', commit: null });
  });
});
