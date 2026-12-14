import { Injectable } from '@nestjs/common';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import type { Prisma } from '@prisma/client';
import { existsSync } from 'fs';
import { providerDef, type OpsSummary } from '@cf/shared';
import { config, localVoiceMode, s3ForcePathStyle } from '../../../platform/config';
import { diskInfo } from '../../../platform/disk';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { AiCircuits } from '../../ai-gateway/public';
import type { AuthContext } from '../../auth/public';
import { MessagesService } from '../../notifications/public';
import { AlertsService } from './alerts.service';
import { BackupsService } from './backups.service';

const started = Date.now();
const DAY = 86_400_000;

@Injectable()
export class OpsService {
  private readonly s3 = new S3Client({ endpoint: config.S3_ENDPOINT, region: config.S3_REGION, forcePathStyle: s3ForcePathStyle, credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY } });

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly alerts: AlertsService,
    private readonly backups: BackupsService,
    private readonly circuits: AiCircuits,
    private readonly messages: MessagesService,
  ) {}

  async health() {
    const [db, redis, storage] = await Promise.all([
      this.prisma.$queryRaw`select 1`.then(() => 'up' as const).catch(() => 'down' as const),
      this.redis.ping().then(() => 'up' as const).catch(() => 'down' as const),
      this.s3.send(new HeadBucketCommand({ Bucket: config.S3_BUCKET })).then(() => 'up' as const).catch(() => 'down' as const),
    ]);
    return { db, redis, storage };
  }

  private cache = new Map<string, { at: number; value: Promise<OpsSummary> }>();

  /** Cached for 5 s per workspace: the page polls it and several admins may have it open. */
  summary(a: AuthContext): Promise<OpsSummary> {
    const key = `${a.workspaceId}:${a.platformRole !== 'none'}`; // platform admins also see system-wide alerts
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 5_000) return hit.value;
    const value = this.compute(a).catch((e) => { this.cache.delete(key); throw e; });
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private async compute(a: AuthContext): Promise<OpsSummary> {
    const since = new Date(Date.now() - DAY);
    const ws = a.workspaceId;
    // docs/35 G4 (FR-OPS-01): a workspace admin never sees system-wide data. Health, queues (every tenant's jobs),
    // disk, engines and backups describe the installation, so they are computed and sent to platform staff only.
    const staff = a.platformRole !== 'none';
    const [open, counts] = await Promise.all([
      this.prisma.alert.count({ where: { ...(a.platformRole !== 'none' ? { OR: [{ workspaceId: ws }, { workspaceId: null }] } : { workspaceId: ws }), resolvedAt: null } }), this.alerts.counts(a),
    ]);
    const system = staff ? await this.system() : {};
    const [queued, held, failed24h, published24h, oldestQueued, runsActive, runsFailed, runsDone, waitingGate] = await Promise.all([
      this.prisma.post.count({ where: { workspaceId: ws, status: { in: ['queued', 'uploading', 'processing'] } } }),
      this.prisma.post.count({ where: { workspaceId: ws, status: { in: ['held', 'needs_decision'] } } }),
      this.prisma.post.count({ where: { workspaceId: ws, status: 'failed', updatedAt: { gte: since } } }),
      this.prisma.post.count({ where: { workspaceId: ws, status: 'published', publishedAt: { gte: since } } }),
      this.prisma.post.findFirst({ where: { workspaceId: ws, status: 'queued' }, orderBy: { updatedAt: 'asc' }, select: { updatedAt: true } }),
      this.prisma.workflowRun.count({ where: { workspaceId: ws, status: { in: ['running', 'paused'] } } }),
      this.prisma.workflowRun.count({ where: { workspaceId: ws, status: 'failed', updatedAt: { gte: since } } }),
      this.prisma.workflowRun.count({ where: { workspaceId: ws, status: 'completed', finishedAt: { gte: since } } }),
      this.prisma.workflowRun.count({ where: { workspaceId: ws, status: 'waiting' } }),
    ]);
    const circuits = (await this.circuits.listOpen()).filter((c) => c.workspaceId === ws);
    const modes = this.messages.modes();
    return {
      generatedAt: new Date().toISOString(), version: process.env.npm_package_version ?? '0.1.0', uptimeS: Math.round((Date.now() - started) / 1000), role: config.ROLE,
      ...system,
      publish: { queued, held, failed24h, published24h, oldestQueuedS: oldestQueued ? Math.round((Date.now() - oldestQueued.updatedAt.getTime()) / 1000) : null },
      runs: { active: runsActive, failed24h: runsFailed, completed24h: runsDone, waitingGate },
      providers: circuits.map((c) => ({ id: c.providerId, name: providerDef(c.providerId)?.label ?? c.providerId, state: c.state, openSinceS: c.openForMs === null ? null : Math.round(c.openForMs / 1000) })),
      alerts: { open, bySeverity: counts },
      channels: { email: modes.email, telegram: modes.telegram },
    };
  }

  /** Installation-wide parts of the summary (platform staff only). */
  private async system(): Promise<Pick<OpsSummary, 'health' | 'queues' | 'engines' | 'disk' | 'backups'>> {
    const [health, queues, disk, lastBackup, lastOk, lastDrill] = await Promise.all([
      this.health(), this.alerts.queueStats().catch(() => []), diskInfo(),
      this.prisma.backup.findFirst({ orderBy: { startedAt: 'desc' } }), this.prisma.backup.findFirst({ where: { status: 'succeeded' }, orderBy: { startedAt: 'desc' } }),
      this.prisma.restoreDrill.findFirst({ orderBy: { startedAt: 'desc' } }),
    ]);
    const ffmpeg = (() => { try { const p = require('ffmpeg-static') as string; return p && existsSync(p) ? p : null; } catch { return null; } })();
    const chromium = (() => { try { const pw = require('playwright') as { chromium: { executablePath(): string } }; const p = pw.chromium.executablePath(); return existsSync(p) ? p : null; } catch { return null; } })();
    return {
      health, queues,
      engines: [
        { name: 'FFmpeg (render, assembly, QC)', status: ffmpeg ? 'ok' : 'down', detail: ffmpeg ? 'ffmpeg-static' : 'ffmpeg-static binary not found' },
        { name: 'Chromium (Motion HTML)', status: chromium ? 'ok' : 'down', detail: chromium ? 'Playwright Chromium installed' : 'run: npx playwright install chromium' },
        { name: 'Kokoro + Whisper (local voice)', status: localVoiceMode === 'real' ? 'ok' : 'off', detail: localVoiceMode === 'real' ? 'runs in a worker thread' : 'LOCAL_VOICE=sim (instant fake audio)' },
      ],
      disk,
      backups: { last: lastBackup ? this.backups.backupView(lastBackup) : null, lastSuccessAt: lastOk?.finishedAt?.toISOString() ?? null, lastDrill: lastDrill ? this.backups.drillView(lastDrill) : null, nextAt: this.backups.nextAt(), target: this.backups.target() },
    };
  }

  // ───────────────────────── audit log ─────────────────────────

  private auditWhere(a: AuthContext, q: { action?: string; actorKind?: string; from?: string; to?: string }): Prisma.AuditLogWhereInput {
    return {
      workspaceId: a.workspaceId,
      ...(q.action ? { action: { contains: q.action } } : {}),
      ...(q.actorKind ? { actorKind: q.actorKind } : {}),
      ...(q.from || q.to ? { at: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? new Date(q.to) : undefined } } : {}),
    };
  }

  async auditList(a: AuthContext, q: { action?: string; actorKind?: string; from?: string; to?: string; cursor?: string; limit: number }) {
    const rows = await this.prisma.auditLog.findMany({
      where: { ...this.auditWhere(a, q), ...(q.cursor ? { id: { lt: q.cursor } } : {}) }, orderBy: { id: 'desc' }, take: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    const users = await this.prisma.user.findMany({ where: { id: { in: page.map((r) => r.actorId).filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x)) } }, select: { id: true, name: true } });
    const vias = await this.viaNames(page.map((r) => r.via));
    return {
      items: page.map((r) => ({ id: r.id, at: r.at.toISOString(), actorKind: r.actorKind, actorName: this.actorName(r, users), via: r.via ? (vias.get(r.via) ?? null) : null, action: r.action, targetType: r.targetType, targetId: r.targetId, ip: r.ip, before: r.before, after: r.after })),
      nextCursor: rows.length > q.limit ? page.at(-1)!.id : null,
    };
  }

  /** Platform staff are labelled as such in a customer's log (support view, plan changes by CreatorFlow). */
  /** docs/29 §5.1: names for "done through" (an API key's name, or the connected app's name). */
  private async viaNames(vias: (string | null)[]): Promise<Map<string, { kind: 'api_key' | 'oauth'; name: string }>> {
    const ids = (kind: string) => [...new Set(vias.filter((v): v is string => !!v?.startsWith(`${kind}:`)).map((v) => v.slice(kind.length + 1)))].filter((x) => /^[0-9a-f-]{36}$/.test(x));
    const [keys, grants] = await Promise.all([
      this.prisma.apiKey.findMany({ where: { id: { in: ids('api_key') } }, select: { id: true, name: true } }),
      this.prisma.oAuthGrant.findMany({ where: { id: { in: ids('oauth') } }, select: { id: true, client: { select: { name: true } } } }),
    ]);
    const out = new Map<string, { kind: 'api_key' | 'oauth'; name: string }>();
    for (const v of vias) {
      if (!v || out.has(v)) continue;
      const [kind, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
      if (kind === 'api_key') out.set(v, { kind, name: keys.find((k) => k.id === id)?.name ?? 'a deleted API key' });
      else if (kind === 'oauth') out.set(v, { kind, name: grants.find((g) => g.id === id)?.client.name ?? 'a disconnected app' });
    }
    return out;
  }

  private actorName(r: { actorKind: string; actorId: string | null }, users: { id: string; name: string }[]): string | null {
    const name = users.find((u) => u.id === r.actorId)?.name;
    if (r.actorKind === 'platform') return `${name ?? 'Staff'} (CreatorFlow support)`;
    return name ?? (r.actorKind === 'client' ? 'Client (review link)' : r.actorKind === 'system' ? 'System' : null);
  }

  async auditCsv(a: AuthContext, q: { action?: string; actorKind?: string; from?: string; to?: string }) {
    const rows = await this.prisma.auditLog.findMany({ where: this.auditWhere(a, q), orderBy: { at: 'desc' }, take: 10_000 });
    const cell = (v: unknown) => { const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : s; };
    return ['at,actor_kind,actor_id,action,target_type,target_id,ip,before,after,via', ...rows.map((r) => [r.at.toISOString(), r.actorKind, r.actorId, r.action, r.targetType, r.targetId, r.ip, r.before, r.after, r.via].map(cell).join(','))].join('\n') + '\n';
  }
}
