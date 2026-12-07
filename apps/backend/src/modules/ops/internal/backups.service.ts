import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Backup, RestoreDrill } from '@prisma/client';
import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import type { BackupView, RestoreDrillView } from '@cf/shared';
import { config, runsWorker, s3ForcePathStyle } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { decryptBuffer, encryptBuffer, sha256Buf } from '../../../platform/crypto';
import { AppError } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';

/** Tables whose row counts prove a restore worked (docs/15 §4.1 "verify"). */
const CHECK_TABLES = ['workspaces', 'users', 'clients', 'projects', 'workflow_runs', 'step_outputs', 'media_versions', 'approvals', 'posts', 'audit_logs'];
const DAY = 86_400_000;

interface Db { host: string; port: string; user: string; password: string; database: string }
const dbOf = (url: string): Db => {
  const u = new URL(url);
  return { host: u.hostname, port: u.port || '5432', user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.replace(/^\//, '').split('?')[0]! };
};

/**
 * Nightly encrypted Postgres backups to S3-compatible storage (RustFS now, R2 later: same API) and restore drills
 * (docs/15 §4). pg_dump / pg_restore run inside the Postgres container (BACKUP_PG_MODE=docker) or from PATH.
 */
@Injectable()
export class BackupsService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private readonly s3 = new S3Client({ endpoint: config.S3_ENDPOINT, region: config.S3_REGION, forcePathStyle: s3ForcePathStyle, credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY } });
  private timer?: NodeJS.Timeout;
  private busy: Promise<unknown> | null = null;

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('backups.scheduled', config.BACKUP_TICK_MS, () => this.scheduled()); // one dump per tick across replicas (B10)
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  target() { return `s3://${config.BACKUP_BUCKET} at ${config.S3_ENDPOINT}`; }

  /** The next nightly slot (local time). */
  nextAt() {
    const d = new Date();
    d.setHours(config.BACKUP_HOUR, 0, 0, 0);
    if (d.getTime() <= Date.now()) d.setTime(d.getTime() + DAY);
    return d.toISOString();
  }

  private async scheduled() {
    const now = new Date();
    if (now.getHours() < config.BACKUP_HOUR) return;
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const done = await this.prisma.backup.count({ where: { trigger: 'schedule', startedAt: { gte: start }, status: { in: ['succeeded', 'running'] } } });
    if (!done) await this.run('schedule').catch(() => {});
  }

  // ───────────────────────── processes ─────────────────────────

  /** Runs pg_dump / pg_restore / psql against `database`, feeding stdin and collecting stdout. */
  private exec(tool: 'pg_dump' | 'pg_restore' | 'psql', args: string[], database: string, stdin?: Buffer, timeoutMs = 10 * 60_000): Promise<Buffer> {
    const db = dbOf(process.env.DATABASE_URL ?? '');
    const conn = config.BACKUP_PG_MODE === 'docker' ? ['-h', 'localhost', '-p', '5432'] : ['-h', db.host, '-p', db.port];
    const full = [...conn, '-U', db.user, ...args, ...(tool === 'psql' ? ['-d', database] : tool === 'pg_restore' ? ['-d', database] : [database])];
    const [cmd, argv] = config.BACKUP_PG_MODE === 'docker'
      ? ['docker', ['exec', '-i', '-e', `PGPASSWORD=${db.password}`, config.BACKUP_DOCKER_CONTAINER, tool, ...full]]
      : [tool, full];
    return new Promise((resolve, reject) => {
      const p = spawn(cmd, argv as string[], { env: { ...process.env, PGPASSWORD: db.password }, windowsHide: true });
      const out: Buffer[] = [];
      let err = '';
      const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${tool} timed out`)); }, timeoutMs);
      p.stdout.on('data', (b: Buffer) => out.push(b));
      p.stderr.on('data', (b: Buffer) => { err += b.toString(); });
      p.on('error', (e) => { clearTimeout(t); reject(new Error(`${tool} could not start: ${e.message}`)); });
      p.on('close', (code) => {
        clearTimeout(t);
        // Never surface the password, even if a tool echoes its environment.
        if (code === 0) resolve(Buffer.concat(out)); else reject(new Error(`${tool} exited ${code}: ${err.replaceAll(db.password, '***').trim().slice(0, 500)}`));
      });
      if (stdin) p.stdin.end(stdin); else p.stdin.end();
    });
  }

  private async ensureBucket() {
    try { await this.s3.send(new HeadBucketCommand({ Bucket: config.BACKUP_BUCKET })); } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: config.BACKUP_BUCKET })).catch(() => {});
    }
  }

  private async counts(database: string) {
    const sql = CHECK_TABLES.map((t) => `select '${t}', count(*) from ${t}`).join(' union all ');
    const out = (await this.exec('psql', ['-At', '-F', ',', '-c', sql], database)).toString('utf8');
    return Object.fromEntries(out.trim().split('\n').filter(Boolean).map((l) => { const [t, n] = l.split(','); return [t!, Number(n)]; })) as Record<string, number>;
  }

  // ───────────────────────── backup ─────────────────────────

  async run(trigger: 'schedule' | 'manual', a?: AuthContext): Promise<BackupView> {
    if (this.busy) throw new AppError(409, 'CONFLICT', 'A backup or restore drill is already running.');
    const row = await this.prisma.backup.create({ data: { trigger } });
    const job = (async () => {
      const database = dbOf(process.env.DATABASE_URL ?? '').database;
      try {
        const counted = await this.counts(database); // counts before the dump: the restore must have at least these rows
        const dump = await this.exec('pg_dump', ['-Fc', '--no-owner', '--no-acl'], database);
        if (dump.length < 1024) throw new Error(`pg_dump returned only ${dump.length} bytes`);
        const enc = encryptBuffer(dump);
        const key = `pg/${new Date().toISOString().slice(0, 10)}/${new Date().toISOString().slice(11, 19).replace(/:/g, '')}-${row.id}.dump.enc`;
        await this.ensureBucket();
        await this.s3.send(new PutObjectCommand({ Bucket: config.BACKUP_BUCKET, Key: key, Body: enc, ContentType: 'application/octet-stream', Metadata: { sha256: sha256Buf(dump), counts: JSON.stringify(counted) } }));
        const done = await this.prisma.backup.update({ where: { id: row.id }, data: { status: 'succeeded', storageKey: key, sizeBytes: BigInt(enc.length), sha256: sha256Buf(dump), finishedAt: new Date(), counts: counted } });
        await this.prune().catch((e) => logger.warn({ err: (e as Error).message }, 'backup prune failed'));
        return done;
      } catch (e) {
        logger.error({ err: (e as Error).message }, 'backup failed');
        return this.prisma.backup.update({ where: { id: row.id }, data: { status: 'failed', error: (e as Error).message.slice(0, 1000), finishedAt: new Date() } });
      }
    })();
    this.busy = job;
    const done = await job.finally(() => { this.busy = null; });
    if (a) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'backup.run', targetType: 'backup', targetId: done.id, after: { status: done.status }, ip: a.ip });
    return this.backupView(done);
  }

  /** Retention (docs/15 §4): 30 daily + 12 monthly. Pruned rows keep their history without the object. */
  private async prune() {
    const ok = await this.prisma.backup.findMany({ where: { status: 'succeeded', storageKey: { not: null } }, orderBy: { startedAt: 'desc' } });
    const keepDays = new Set<string>(), keepMonths = new Set<string>(), keep = new Set<string>();
    for (const b of ok) {
      const day = b.startedAt.toISOString().slice(0, 10), month = day.slice(0, 7);
      if (keepDays.size < 30 && !keepDays.has(day)) { keepDays.add(day); keep.add(b.id); }
      else if (keepMonths.size < 12 && !keepMonths.has(month) && !keepDays.has(day)) { keepMonths.add(month); keep.add(b.id); }
    }
    for (const b of ok.filter((x) => !keep.has(x.id))) {
      await this.s3.send(new DeleteObjectCommand({ Bucket: config.BACKUP_BUCKET, Key: b.storageKey! })).catch(() => {});
      await this.prisma.backup.update({ where: { id: b.id }, data: { storageKey: null } });
    }
  }

  // ───────────────────────── restore drill ─────────────────────────

  async drill(a?: AuthContext): Promise<RestoreDrillView> {
    if (this.busy) throw new AppError(409, 'CONFLICT', 'A backup or restore drill is already running.');
    const b = await this.prisma.backup.findFirst({ where: { status: 'succeeded', storageKey: { not: null } }, orderBy: { startedAt: 'desc' } });
    if (!b) throw new AppError(409, 'CONFLICT', 'There is no backup to restore yet. Run a backup first.');
    const row = await this.prisma.restoreDrill.create({ data: { backupId: b.id } });
    const scratch = `cf_restore_drill_${randomBytes(4).toString('hex')}`;
    const job = (async () => {
      let created = false;
      try {
        const obj = await this.s3.send(new GetObjectCommand({ Bucket: config.BACKUP_BUCKET, Key: b.storageKey! }));
        const enc = Buffer.from(await obj.Body!.transformToByteArray());
        const dump = decryptBuffer(enc); // throws if the file was tampered with
        if (sha256Buf(dump) !== b.sha256) throw new Error('The backup file does not match its recorded SHA-256.');
        await this.prisma.$executeRawUnsafe(`CREATE DATABASE "${scratch}"`);
        created = true;
        await this.exec('pg_restore', ['--no-owner', '--no-acl', '--exit-on-error'], scratch, dump);
        const restored = await this.counts(scratch);
        const expected = (b.counts as Record<string, number> | null) ?? {};
        const live = await this.counts(dbOf(process.env.DATABASE_URL ?? '').database);
        const checks = CHECK_TABLES.map((t) => ({ table: t, live: live[t] ?? 0, restored: restored[t] ?? 0, ok: (restored[t] ?? -1) >= (expected[t] ?? 0) }));
        const passed = checks.every((c) => c.ok);
        return this.prisma.restoreDrill.update({ where: { id: row.id }, data: { status: passed ? 'passed' : 'failed', checks, finishedAt: new Date(), error: passed ? null : 'Some tables have fewer rows than when the backup was taken.' } });
      } catch (e) {
        return this.prisma.restoreDrill.update({ where: { id: row.id }, data: { status: 'failed', error: (e as Error).message.slice(0, 1000), finishedAt: new Date() } });
      } finally {
        if (created) await this.prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`).catch((e) => logger.warn({ err: (e as Error).message, scratch }, 'could not drop the drill database'));
      }
    })();
    this.busy = job;
    const done = await job.finally(() => { this.busy = null; });
    if (a) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'backup.restore_drill', targetType: 'restore_drill', targetId: done.id, after: { status: done.status, backupId: b.id }, ip: a.ip });
    return this.drillView(done);
  }

  // ───────────────────────── views ─────────────────────────

  backupView(b: Backup): BackupView {
    return {
      id: b.id, kind: 'postgres', status: b.status as BackupView['status'], sizeBytes: b.sizeBytes === null ? null : Number(b.sizeBytes), sha256: b.sha256, storageKey: b.storageKey,
      encrypted: b.encrypted, startedAt: b.startedAt.toISOString(), finishedAt: b.finishedAt?.toISOString() ?? null,
      durationMs: b.finishedAt ? b.finishedAt.getTime() - b.startedAt.getTime() : null, error: b.error, trigger: b.trigger as BackupView['trigger'],
    };
  }
  drillView(d: RestoreDrill): RestoreDrillView {
    return {
      id: d.id, backupId: d.backupId, status: d.status as RestoreDrillView['status'], startedAt: d.startedAt.toISOString(), finishedAt: d.finishedAt?.toISOString() ?? null,
      durationMs: d.finishedAt ? d.finishedAt.getTime() - d.startedAt.getTime() : null, checks: (d.checks as RestoreDrillView['checks']) ?? [], error: d.error,
    };
  }
  async list() { return { items: (await this.prisma.backup.findMany({ orderBy: { startedAt: 'desc' }, take: 50 })).map((b) => this.backupView(b)) }; }
  async drills() { return { items: (await this.prisma.restoreDrill.findMany({ orderBy: { startedAt: 'desc' }, take: 20 })).map((d) => this.drillView(d)) }; }
}
