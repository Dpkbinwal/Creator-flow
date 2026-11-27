/**
 * G5 (docs/22), NFR-PRV-04: client offboarding. Export every record and file of one client as a zip, then delete it
 * all on a typed confirmation, within 30 days, while every other client of the workspace stays untouched. The AI
 * usage ledger is kept for billing (unlinked). A file another client also uses (same content, same key) survives.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { OffboardingService } from '../src/modules/workspace/internal/offboarding.service';

jest.setTimeout(180_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

describe('NFR-PRV-04: client offboarding (export, then delete)', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let media: MediaService;
  let offboarding: OffboardingService;
  let ws = '';
  let admin: request.Agent; let adminCsrf = '';
  let editor: request.Agent; let editorCsrf = '';
  let clientA = ''; let clientB = ''; let projectA = ''; let projectB = '';
  let sharedKey = '';
  const post = (who: 'admin' | 'editor', url: string, body: object = {}) => (who === 'admin' ? admin : editor).post(`${API}${url}`).set('X-CSRF-Token', who === 'admin' ? adminCsrf : editorCsrf).send(body);

  async function login(email: string, ip: string) {
    const agent = request.agent(app.getHttpServer());
    const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', ip).send({ email, password: PW });
    expect(r.status).toBe(200);
    return { agent, csrf: r.body.csrfToken as string };
  }
  async function waitRun(runId: string) {
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      const r = (await admin.get(`${API}/runs/${runId}`)).body;
      if (['completed', 'failed', 'waiting'].includes(r.status)) return r;
      await new Promise((res) => setTimeout(res, 150));
    }
    throw new Error('run timeout');
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    media = app.get(MediaService);
    offboarding = app.get(OffboardingService);
    ws = (await prisma.workspace.create({ data: { name: 'Offboarding' } })).id;
    const stamp = Date.now();
    const a = await prisma.user.create({ data: { email: `off-a-${stamp}@test.local`, name: 'Ada', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    const e = await prisma.user.create({ data: { email: `off-e-${stamp}@test.local`, name: 'Eli', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.createMany({ data: [{ workspaceId: ws, userId: a.id, role: 'owner' }, { workspaceId: ws, userId: e.id, role: 'editor' }] });
    ({ agent: admin, csrf: adminCsrf } = await login(a.email, '10.66.1.1'));
    ({ agent: editor, csrf: editorCsrf } = await login(e.email, '10.66.1.2'));

    // Two clients, each with a project, a short content run (script, storyboard, voice: rows, steps, usage, audio
    // files) and one identical picture (content-addressed: the same storage key for both).
    for (const name of ['Leaving Café', 'Staying Bakery']) {
      const c = (await post('admin', '/clients', { name, defaultPlatforms: ['youtube'] })).body.id as string;
      const p = (await post('admin', '/projects', { clientId: c, title: `${name} project`, targetSeconds: 15 })).body.id as string;
      const run = await post('admin', `/projects/${p}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice'], topic: `Three tips from ${name}`, targetSeconds: 15 });
      expect((await waitRun(run.body.runId)).status).toBe('completed');
      const pic = await media.put({ workspaceId: ws, projectId: p, kind: 'image', body: Buffer.from('the-same-picture-bytes'), mime: 'image/png', idempotencyKey: `pic:${p}` });
      sharedKey = pic.storageKey;
      if (name.startsWith('Leaving')) { clientA = c; projectA = p; } else { clientB = c; projectB = p; }
    }
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('only admins can start it; it is due within 30 days and exports asynchronously', async () => {
    expect((await post('editor', `/clients/${clientA}/offboarding`)).status).toBe(403);
    const r = await post('admin', `/clients/${clientA}/offboarding`);
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: 'exporting', clientName: 'Leaving Café', export: null });
    expect(new Date(r.body.dueAt).getTime() - new Date(r.body.requestedAt).getTime()).toBe(30 * 86_400_000);
    // Asking again returns the same open request.
    expect((await post('admin', `/clients/${clientA}/offboarding`)).body.id).toBe(r.body.id);
    // Deleting before the export is ready is refused.
    expect((await post('admin', `/clients/${clientA}/offboarding/delete`, { confirmName: 'Leaving Café' })).status).toBe(409);
  });

  it('the export: a zip with every record and file of THIS client only, no secrets, readable by a standard unzip', async () => {
    expect(await offboarding.processPending()).toBe(1);
    const v = (await admin.get(`${API}/clients/${clientA}/offboarding`)).body.offboarding;
    expect(v).toMatchObject({ status: 'ready' });
    expect(v.export.bytes).toBeGreaterThan(1000);
    expect(v.counts).toMatchObject({ clients: 1, projects: 1, workflow_runs: 1 });
    expect(v.counts.media_assets).toBeGreaterThanOrEqual(3); // audio, timings, picture
    const row = await prisma.clientOffboarding.findUniqueOrThrow({ where: { id: v.id } });
    const zip = await media.getBuffer(row.exportAssetId!);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-export-'));
    const file = path.join(dir, 'export.zip');
    fs.writeFileSync(file, zip);
    // An independent reader: `unzip` on Linux CI, bsdtar (built into Windows) here.
    let listing: string;
    try { listing = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }); } catch { listing = execFileSync('tar', ['-tf', file], { encoding: 'utf8' }); }
    const names = listing.split(/\r?\n/).filter(Boolean);
    expect(names).toEqual(expect.arrayContaining(['README.txt', 'records/clients.json', 'records/projects.json', 'records/scripts.json', 'records/workflow_runs.json']));
    expect(names.filter((n) => n.startsWith('files/')).length).toBe(v.counts.media_assets);
    try { execFileSync('unzip', ['-q', '-o', file, '-d', dir]); } catch { execFileSync('tar', ['-xf', file, '-C', dir]); }
    const projects = JSON.parse(fs.readFileSync(path.join(dir, 'records/projects.json'), 'utf8')) as { id: string; title: string }[];
    expect(projects.map((p) => p.id)).toEqual([projectA]); // never the other client's
    const clients = JSON.parse(fs.readFileSync(path.join(dir, 'records/clients.json'), 'utf8')) as Record<string, unknown>[];
    expect(clients[0]).toMatchObject({ id: clientA, name: 'Leaving Café' });
    for (const n of names.filter((x) => x.startsWith('records/'))) {
      const text = fs.readFileSync(path.join(dir, n), 'utf8');
      expect(text).not.toMatch(/"[a-z_]*(_enc|_hash|secret|password|token)"\s*:/);
    }
    expect(fs.readFileSync(path.join(dir, 'README.txt'), 'utf8')).toMatch(/Leaving Café/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('delete needs the exact name; data added after the export forces a fresh export first', async () => {
    expect((await post('admin', `/clients/${clientA}/offboarding/delete`, { confirmName: 'leaving cafe' })).status).toBe(400);
    expect((await post('editor', `/clients/${clientA}/offboarding/delete`, { confirmName: 'Leaving Café' })).status).toBe(403);
    await post('admin', '/projects', { clientId: clientA, title: 'Made after the export', targetSeconds: 15 });
    const r = await post('admin', `/clients/${clientA}/offboarding/delete`, { confirmName: 'Leaving Café' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/changed since the export \(projects/);
    expect((await admin.get(`${API}/clients/${clientA}/offboarding`)).body.offboarding.status).toBe('exporting');
    expect(await offboarding.processPending()).toBe(1);
    expect((await admin.get(`${API}/clients/${clientA}/offboarding`)).body.offboarding.counts.projects).toBe(2);
  });

  it('delete: every row and file of the client is gone; the other client, its shared file and the usage ledger stay', async () => {
    const usageBefore = await prisma.aiUsage.count({ where: { workspaceId: ws } });
    const bBefore = await Promise.all([
      prisma.project.count({ where: { clientId: clientB } }), prisma.script.count({ where: { projectId: projectB } }),
      prisma.voiceTrack.count({ where: { projectId: projectB } }), prisma.mediaAsset.count({ where: { projectId: projectB } }),
    ]);
    const r = await post('admin', `/clients/${clientA}/offboarding/delete`, { confirmName: 'Leaving Café' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'deleted' });
    expect(r.body.counts).toMatchObject({ clients: 1, projects: 2 });
    expect(r.body.export).not.toBeNull(); // the zip stays downloadable after the delete

    expect(await prisma.client.count({ where: { id: clientA } })).toBe(0);
    expect(await prisma.project.count({ where: { clientId: clientA } })).toBe(0);
    expect(await prisma.workflowRun.count({ where: { projectId: projectA } })).toBe(0);
    expect(await prisma.mediaAsset.count({ where: { projectId: projectA } })).toBe(0);
    // The AI usage ledger is kept (billing), only unlinked.
    expect(await prisma.aiUsage.count({ where: { workspaceId: ws } })).toBe(usageBefore);
    // The other client is untouched, including the picture with the same storage key.
    expect(await Promise.all([
      prisma.project.count({ where: { clientId: clientB } }), prisma.script.count({ where: { projectId: projectB } }),
      prisma.voiceTrack.count({ where: { projectId: projectB } }), prisma.mediaAsset.count({ where: { projectId: projectB } }),
    ])).toEqual(bBefore);
    const bPic = await prisma.mediaAsset.findFirstOrThrow({ where: { projectId: projectB, storageKey: sharedKey } });
    expect((await media.getBuffer(bPic.id)).toString()).toBe('the-same-picture-bytes');
    // Files only client A used are gone from storage, and everything is audited.
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: ws, action: 'client.offboarded', targetId: clientA } });
    expect((audit.after as { files: number }).files).toBeGreaterThanOrEqual(2);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: { in: ['client.offboarding_requested', 'client.exported'] }, targetId: clientA } })).toBeGreaterThanOrEqual(2);
  });

  it('another workspace cannot see or start it (404)', async () => {
    const other = await prisma.workspace.create({ data: { name: 'Other' } });
    const u = await prisma.user.create({ data: { email: `off-o-${Date.now()}@test.local`, name: 'Oz', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: other.id, userId: u.id, role: 'owner' } });
    const { agent, csrf } = await login(u.email, '10.66.1.3');
    expect((await agent.get(`${API}/clients/${clientB}/offboarding`)).status).toBe(404);
    expect((await agent.post(`${API}/clients/${clientB}/offboarding`).set('X-CSRF-Token', csrf).send({})).status).toBe(404);
  });
});
