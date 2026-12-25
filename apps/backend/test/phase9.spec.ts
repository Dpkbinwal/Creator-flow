/**
 * Phase 9 — hardening: health probes, alerts (rules, dedupe, auto-resolve, delivery by channel and settings, test
 * alert), review e-mails + reminders (FR-APR-01/07), encrypted backups + a real restore drill, CH-13 (disk 95% full),
 * CH-14 (a job from a newer deploy is left for a compatible worker), the audit log, admin-only Ops, and secrets never
 * appearing in Ops responses (TC-SEC-02).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { ApprovalService } from '../src/modules/approval/public';
import { hashPassword } from '../src/modules/auth/public';
import { AlertsService } from '../src/modules/ops/public';
import { RenderService } from '../src/modules/render/public';
import { QueueService } from '../src/platform/queues';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let alerts: AlertsService;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.99.${ipSeq++}`;
jest.setTimeout(240_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string; email: string }
async function login(key: string, role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const wsId = workspaceId ?? (await prisma.workspace.create({ data: { name: `Ops ${key}` } })).id;
  const email = `o-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const user = await prisma.user.create({ data: { email, name: `Olu ${key}`, passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: wsId, userId: user.id, email };
}
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
const send = (s: Session, method: 'post' | 'put', url: string, body: object = {}) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);

let admin: Session;
let editor: Session;
let other: Session;

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  alerts = app.get(AlertsService);
  admin = await login('admin', 'admin');
  // Backups, restore drills and system-wide alerts belong to the platform operator (ADR-010): this admin is also one.
  await prisma.user.update({ where: { id: admin.userId }, data: { platformRole: 'superadmin' } });
  editor = await login('editor', 'editor', admin.workspaceId);
  other = await login('other', 'admin');
});
afterAll(async () => {
  delete process.env.DISK_FREE_OVERRIDE_PCT;
  await app.close();
  await prisma.$disconnect();
});

describe('health', () => {
  it('/health/live and /health/ready answer without a session', async () => {
    expect((await request(app.getHttpServer()).get('/health/live')).body).toEqual({ status: 'ok' });
    const r = await request(app.getHttpServer()).get('/health/ready');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ok', db: 'up', redis: 'up' });
  });
});

describe('alerts and notifications (docs/15 §5)', () => {
  it('Ops endpoints are admin-only (403 for editors); editors still see and acknowledge alerts', async () => {
    for (const url of ['/ops/summary', '/ops/messages', '/ops/backups', '/ops/restore-drills', '/notification-settings', '/audit']) {
      expect((await get(editor, url)).status).toBe(403);
    }
    expect((await send(editor, 'post', '/alerts/test')).status).toBe(403);
    expect((await get(editor, '/alerts')).status).toBe(200);
  });

  it('a test alert is shown in-app and e-mailed to the admins (simulated without a mail key)', async () => {
    const r = await send(admin, 'post', '/alerts/test');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ kind: 'test', severity: 'high', title: 'Test alert', runbook: expect.stringMatching(/Go-live/) });
    const channels = (r.body.deliveries as { channel: string; status: string }[]).map((d) => `${d.channel}:${d.status}`);
    expect(channels).toEqual(expect.arrayContaining(['in_app:sent', 'email:simulated']));
    const msg = await prisma.outboundMessage.findFirst({ where: { workspaceId: admin.workspaceId, kind: 'alert.test' } });
    expect(msg).toMatchObject({ channel: 'email', to: admin.email, status: 'simulated' });
    expect(msg!.subject).toMatch(/\[CreatorFlow · high\] Test alert/);
    const list = (await get(editor, '/alerts')).body;
    expect(list.items[0]).toMatchObject({ id: r.body.id, acknowledgedAt: null });
    expect(list.unacknowledged).toBeGreaterThanOrEqual(1);
    const ack = await send(editor, 'post', `/alerts/${r.body.id}/ack`);
    expect(ack.body).toMatchObject({ acknowledgedByName: 'Olu editor' });
    expect((await send(editor, 'post', `/alerts/${r.body.id}/resolve`)).status).toBe(403);
    expect((await send(admin, 'post', `/alerts/${r.body.id}/resolve`)).body.resolvedAt).toBeTruthy();
    expect((await get(other, `/alerts?status=all`)).body.items.some((x: { id: string }) => x.id === r.body.id)).toBe(false);
    expect(await prisma.auditLog.count({ where: { workspaceId: admin.workspaceId, action: 'alert.test' } })).toBe(1);
  });

  it('settings: custom recipients, Telegram, minimum severity and muted kinds are honoured', async () => {
    const bad = await send(admin, 'put', '/notification-settings', { email: { enabled: true, recipients: ['not-an-email'] }, telegram: { enabled: false, chatId: null }, minSeverity: 'medium', muted: [] });
    expect(bad.status).toBe(400);
    const s = { email: { enabled: true, recipients: ['ops@agency.test'] }, telegram: { enabled: true, chatId: '-100123' }, minSeverity: 'high', muted: ['run_failed'] };
    const r = await send(admin, 'put', '/notification-settings', s);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ settings: { ...s, weeklyDigest: true }, channels: { email: 'simulated', telegram: 'simulated' } }); // weeklyDigest defaults to on
    // A failed run (medium, and muted) is shown in-app but not sent out.
    const client = await prisma.client.create({ data: { workspaceId: admin.workspaceId, name: 'Acme', defaultPlatforms: ['youtube'] } });
    const project = await prisma.project.create({ data: { workspaceId: admin.workspaceId, clientId: client.id, title: 'Broken run', platforms: ['youtube'], videoMode: 'cheap' } });
    const run = await prisma.workflowRun.create({ data: { workspaceId: admin.workspaceId, projectId: project.id, videoId: await videoOf(prisma, project.id), templateKey: 'full', runMode: 'hybrid', videoMode: 'cheap', status: 'failed', createdBy: admin.userId } });
    await alerts.scan();
    await alerts.scan(); // dedupe: still one alert
    const runAlerts = await prisma.alert.findMany({ where: { workspaceId: admin.workspaceId, kind: 'run_failed' } });
    expect(runAlerts).toHaveLength(1);
    expect(runAlerts[0]).toMatchObject({ link: `/runs/${run.id}`, severity: 'medium' });
    await alerts.deliver();
    const d = (await prisma.alert.findUniqueOrThrow({ where: { id: runAlerts[0]!.id } })).deliveries as { channel: string; status: string; detail: string }[];
    expect(d.find((x) => x.channel === 'email')).toMatchObject({ status: 'skipped', detail: 'muted in settings' });
    // Auto-resolve: the run is no longer failed.
    await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'running' } });
    await alerts.scan();
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: runAlerts[0]!.id } })).resolvedAt).toBeTruthy();
    // A high alert goes to the custom recipient and Telegram.
    await send(admin, 'post', '/alerts/test');
    const msgs = await prisma.outboundMessage.findMany({ where: { workspaceId: admin.workspaceId, kind: 'alert.test' }, orderBy: { createdAt: 'desc' }, take: 2 });
    expect(msgs.map((m) => `${m.channel}:${m.to}`).sort()).toEqual(['email:ops@agency.test', 'telegram:-100123']);
  });

  it('rules: an account needing reconnect and a failed post raise alerts; they resolve when fixed', async () => {
    const client = await prisma.client.create({ data: { workspaceId: admin.workspaceId, name: 'Brew', defaultPlatforms: ['instagram'] } });
    const acc = await prisma.socialAccount.create({ data: { workspaceId: admin.workspaceId, clientId: client.id, platform: 'instagram', externalId: `sim-ig-${randomUUID().slice(0, 8)}`, displayName: 'Brew IG', scopes: [], status: 'needs_reconnect', statusReason: 'Token refresh failed' } });
    const project = await prisma.project.create({ data: { workspaceId: admin.workspaceId, clientId: client.id, title: 'P', platforms: ['instagram'], videoMode: 'cheap' } });
    const post = await prisma.post.create({ data: { workspaceId: admin.workspaceId, projectId: project.id, videoId: await videoOf(prisma, project.id), clientId: client.id, mediaVersionId: randomUUID(), accountId: acc.id, platform: 'instagram', status: 'failed', error: 'The platform rejected the file' } });
    await alerts.scan();
    const open = await prisma.alert.findMany({ where: { workspaceId: admin.workspaceId, kind: { in: ['account_needs_reconnect', 'publish_failed'] }, resolvedAt: null } });
    expect(open.map((a) => `${a.kind}:${a.severity}`).sort()).toEqual(['account_needs_reconnect:high', 'publish_failed:high']);
    await prisma.socialAccount.update({ where: { id: acc.id }, data: { status: 'connected' } });
    await prisma.post.update({ where: { id: post.id }, data: { status: 'cancelled' } });
    await alerts.scan();
    expect(await prisma.alert.count({ where: { id: { in: open.map((a) => a.id) }, resolvedAt: null } })).toBe(0);
  });
});

describe('FR-APR-01 / FR-APR-07: review e-mails and reminders', () => {
  it('send for review e-mails the link (simulated); a due approval gets one reminder a day with a fresh link', async () => {
    const client = await prisma.client.create({ data: { workspaceId: admin.workspaceId, name: 'Lumen', defaultPlatforms: ['youtube'] } });
    const project = await prisma.project.create({ data: { workspaceId: admin.workspaceId, clientId: client.id, title: 'Review me', platforms: ['youtube'], videoMode: 'cheap' } });
    const v = await prisma.mediaVersion.create({ data: { workspaceId: admin.workspaceId, projectId: project.id, videoId: await videoOf(prisma, project.id), version: 1, assetId: randomUUID(), sha256: 'a'.repeat(64), durationMs: 15000, width: 108, height: 192, fps: 30, sizeBytes: 1000 } });
    const due = new Date(Date.now() + 6 * 3600_000).toISOString();
    const r = await send(admin, 'post', `/versions/${v.id}/approvals`, { clientEmail: 'maya@lumen.test', dueAt: due, message: 'First cut' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ emailed: false, emailNote: expect.stringMatching(/not set up yet \(simulated/) });
    const mail = await prisma.outboundMessage.findFirstOrThrow({ where: { to: 'maya@lumen.test', kind: 'approval.review_link' } });
    expect(mail.body).toContain(r.body.link.url);
    expect(mail.subject).toMatch(/"Review me" \(v1\) for your review/);
    const links = () => prisma.reviewLink.count({ where: { approvalId: r.body.approval.id } });
    const before = await links();
    const svc = app.get(ApprovalService);
    expect((await svc.remind()).sent).toBeGreaterThanOrEqual(1);
    expect(await links()).toBe(before + 1);
    const rem = await prisma.outboundMessage.findFirstOrThrow({ where: { to: 'maya@lumen.test', kind: 'approval.reminder' } });
    expect(rem.subject).toMatch(/^Reminder: /);
    expect(rem.body).toMatch(/\/review\/[A-Za-z0-9_-]{43}/);
    await svc.remind();
    expect(await prisma.outboundMessage.count({ where: { to: 'maya@lumen.test', kind: 'approval.reminder' } })).toBe(1); // at most once a day
  });
});

describe('backups and the restore drill (docs/15 §4)', () => {
  it('a manual backup is encrypted, hashed and stored; a restore drill restores it into a scratch database and passes', async () => {
    const b = await send(admin, 'post', '/ops/backups');
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ status: 'succeeded', kind: 'postgres', encrypted: true, trigger: 'manual', error: null });
    expect(b.body.sizeBytes).toBeGreaterThan(10_000);
    expect(b.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(b.body.storageKey).toMatch(/^pg\/\d{4}-\d{2}-\d{2}\//);
    const row = await prisma.backup.findUniqueOrThrow({ where: { id: b.body.id } });
    expect((row.counts as Record<string, number>).users).toBeGreaterThan(0);
    const d = await send(admin, 'post', '/ops/restore-drills');
    expect(d.status).toBe(200);
    expect(d.body.status).toBe('passed');
    expect(d.body.checks.map((c: { table: string }) => c.table)).toEqual(expect.arrayContaining(['users', 'workspaces', 'audit_logs']));
    expect(d.body.checks.every((c: { ok: boolean; restored: number }) => c.ok)).toBe(true);
    const dbs = await prisma.$queryRaw<{ datname: string }[]>`select datname from pg_database where datname like 'cf_restore_drill_%'`;
    expect(dbs).toHaveLength(0); // the scratch database is dropped
    const summary = (await get(admin, '/ops/summary')).body;
    expect(summary.backups.last.id).toBe(b.body.id);
    expect(summary.backups.lastDrill.status).toBe('passed');
    expect(await prisma.auditLog.count({ where: { workspaceId: admin.workspaceId, action: { in: ['backup.run', 'backup.restore_drill'] } } })).toBe(2);
  });

  it('a failed backup raises "Backup failed"; the next success resolves it', async () => {
    const f = await prisma.backup.create({ data: { status: 'failed', trigger: 'schedule', error: 'pg_dump exited 1', finishedAt: new Date(), startedAt: new Date(Date.now() + 1000) } });
    await alerts.scan();
    const a = await prisma.alert.findFirstOrThrow({ where: { kind: 'backup_failed', dedupeKey: `backup_failed:${f.id}` } });
    expect(a).toMatchObject({ workspaceId: null, severity: 'high' });
    await prisma.backup.create({ data: { status: 'succeeded', trigger: 'schedule', finishedAt: new Date(), startedAt: new Date(Date.now() + 2000) } });
    await alerts.scan();
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: a.id } })).resolvedAt).toBeTruthy();
  });
});

describe('chaos', () => {
  it('CH-13: disk 95% full → new renders refused (retryable), alert raised; space back → resolved', async () => {
    const render = app.get(RenderService);
    process.env.DISK_FREE_OVERRIDE_PCT = '3';
    try {
      await expect(render.stillImage({ prompt: 'p', caption: 'c', palette: { bg: '#000000', fg: '#ffffff', accent: '#ff0066' }, sceneNo: 1, seed: 's', width: 108, height: 192 }, new AbortController().signal))
        .rejects.toMatchObject({ errorClass: 'TransientError', message: expect.stringMatching(/Disk almost full \(3% free/) });
      await alerts.scan();
      const a = await prisma.alert.findFirstOrThrow({ where: { kind: 'disk_low', resolvedAt: null } });
      expect(a).toMatchObject({ severity: 'critical', workspaceId: null });
      await new Promise((r) => setTimeout(r, 5_100)); // the Ops summary is cached for 5 s
      expect((await get(admin, '/ops/summary')).body.disk).toMatchObject({ freePct: 3, rendersPaused: true });
    } finally {
      delete process.env.DISK_FREE_OVERRIDE_PCT;
    }
    // "Space back" is simulated too, so the result does not depend on how full the test machine's real disk is.
    process.env.DISK_FREE_OVERRIDE_PCT = '50';
    try {
      await alerts.scan();
      expect(await prisma.alert.count({ where: { kind: 'disk_low', resolvedAt: null } })).toBe(0);
    } finally {
      delete process.env.DISK_FREE_OVERRIDE_PCT;
    }
  });

  it('CH-14: a job written by a newer deploy (schemaVersion 2) is left for a compatible worker, untouched', async () => {
    const q = app.get(QueueService).queue('orchestration');
    const job = await q.add('step.execute', { schemaVersion: 2, jobKind: 'step.execute', workspaceId: admin.workspaceId, runId: randomUUID(), stepId: randomUUID(), taskId: null, idempotencyKey: 'x', data: {} }, { jobId: `ch14-${randomUUID()}` });
    let state = '';
    for (let i = 0; i < 50 && state !== 'delayed'; i++) { await new Promise((r) => setTimeout(r, 100)); state = await job.getState(); }
    expect(state).toBe('delayed');
    await job.remove().catch(() => {});
  });
});

describe('audit log and secrets', () => {
  it('lists, filters, pages and exports the audit log', async () => {
    const r = await get(admin, '/audit?limit=2');
    expect(r.body.items).toHaveLength(2);
    expect(r.body.nextCursor).toBeTruthy();
    const page2 = await get(admin, `/audit?limit=2&cursor=${r.body.nextCursor}`);
    expect(page2.body.items[0].id).not.toBe(r.body.items[0].id);
    const f = (await get(admin, '/audit?action=backup')).body.items as { action: string }[];
    expect(f.length).toBe(2);
    expect(f.every((x) => x.action.startsWith('backup'))).toBe(true);
    const csv = await get(admin, '/audit/export.csv?action=alert');
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\n')[0]).toBe('at,actor_kind,actor_id,action,target_type,target_id,ip,before,after,via');
    expect((await get(other, '/audit?action=backup')).body.items).toHaveLength(0);
  });

  it('TC-SEC-02: Ops responses never contain secrets', async () => {
    const bodies = [await get(admin, '/ops/summary'), await get(admin, '/ops/messages'), await get(admin, '/notification-settings'), await get(admin, '/ops/backups')].map((r) => JSON.stringify(r.body));
    const secrets = [process.env.ENCRYPTION_KEY, process.env.S3_SECRET_KEY, new URL(process.env.DATABASE_URL!).password, process.env.SESSION_SECRET].filter((x): x is string => !!x && x.length >= 12); // real secrets; a dev password like a plain word would false-positive
    for (const b of bodies) for (const s of secrets) expect(b).not.toContain(s);
  });
});

describe('security hardening (Phase 9 security check)', () => {
  it('an IP sending invalid review tokens gets 429 with Retry-After after REVIEW_BAD_TOKENS_PER_MIN (20)', async () => {
    const ip = nextIp();
    const probe = () => request(app.getHttpServer()).get(`${API}/review`).set('X-Forwarded-For', ip).set('Authorization', `Review ${randomUUID().replace(/-/g, '')}`);
    for (let i = 0; i < 20; i++) expect((await probe()).status).toBe(401);
    const r = await probe();
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('RATE_LIMITED');
    expect(r.headers['retry-after']).toBe('60');
    // another IP is not affected
    const ok = await request(app.getHttpServer()).get(`${API}/review`).set('X-Forwarded-For', nextIp()).set('Authorization', 'Review ' + 'x'.repeat(40));
    expect(ok.status).toBe(401);
  });

  it('API responses are never cached and do not announce the framework (Bull Board included)', async () => {
    const r = await get(admin, '/me');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-powered-by']).toBeUndefined();
    // Bull Board shows every tenant's queues, so it is for platform super admins only (ADR-010).
    expect((await other.agent.get(`${API}/admin/queues`)).status).toBe(403); // a workspace admin without a platform role
    const board = await admin.agent.get(`${API}/admin/queues`);
    expect(board.status).toBe(200);
    expect(board.headers['x-powered-by']).toBeUndefined();
  });
});
