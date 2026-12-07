import { Injectable } from '@nestjs/common';
import type { MemberRole } from '@cf/shared';
import { randomToken, sha256 } from '../../../platform/crypto';
import { Errors } from '../../../platform/errors';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { API_SCOPES, type ApiScope, type AuthContext } from './context';

const PREFIX = 'cfk_';
const MAX_KEYS = 20;
/** Per key: ~240 calls a minute (docs/29 §6.3). */
const PER_MINUTE = 240;

export interface ResolvedKey {
  apiKeyId: string;
  userId: string;
  workspaceId: string;
  role: MemberRole;
  scopes: ApiScope[];
  emailVerified: boolean;
}

/**
 * API keys (docs/29 §6.1). `cfk_<random>`; only the SHA-256 is stored and the key is shown once. A key acts as the
 * person who made it, with that person's CURRENT role (a demoted or removed member's keys shrink or stop), and only
 * on routes marked @ApiKeyAllowed, within its scopes. Create and revoke are audited; use updates `last_used_at`.
 */
@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  view(k: { id: string; name: string; prefix: string; scopes: string[]; expiresAt: Date | null; lastUsedAt: Date | null; revokedAt: Date | null; createdAt: Date; createdBy: string }) {
    const status = k.revokedAt ? 'revoked' : k.expiresAt && k.expiresAt <= new Date() ? 'expired' : 'active';
    return {
      id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, status, createdBy: k.createdBy,
      expiresAt: k.expiresAt?.toISOString() ?? null, lastUsedAt: k.lastUsedAt?.toISOString() ?? null, createdAt: k.createdAt.toISOString(),
    };
  }

  async list(a: AuthContext) {
    const rows = await this.prisma.apiKey.findMany({ where: { workspaceId: a.workspaceId }, orderBy: { createdAt: 'desc' } });
    return { items: rows.map((r) => this.view(r)) };
  }

  async create(a: AuthContext, body: { name?: unknown; scopes?: unknown; expiresInDays?: unknown }) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes)] : [];
    const days = body.expiresInDays === undefined || body.expiresInDays === null ? null : Number(body.expiresInDays);
    const issues: { path: string[]; message: string }[] = [];
    if (!name) issues.push({ path: ['name'], message: 'Give the key a name (what uses it).' });
    if (!scopes.length || !scopes.every((s) => (API_SCOPES as readonly unknown[]).includes(s))) issues.push({ path: ['scopes'], message: `Pick scopes from: ${API_SCOPES.join(', ')}.` });
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) issues.push({ path: ['expiresInDays'], message: 'Between 1 and 365 days, or leave empty for no expiry.' });
    if (issues.length) throw Errors.validation(issues);
    const live = await this.prisma.apiKey.count({ where: { workspaceId: a.workspaceId, revokedAt: null } });
    if (live >= MAX_KEYS) throw Errors.conflict(`A workspace can have at most ${MAX_KEYS} active keys. Revoke one first.`);
    const token = `${PREFIX}${randomToken(32)}`;
    const row = await this.prisma.apiKey.create({
      data: { workspaceId: a.workspaceId, createdBy: a.userId, name, prefix: token.slice(0, 12), tokenHash: sha256(token), scopes: scopes as string[], expiresAt: days ? new Date(Date.now() + days * 86_400_000) : null },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'api_key.create', targetType: 'api_key', targetId: row.id, after: { name, scopes, expiresAt: row.expiresAt }, ip: a.ip });
    return { ...this.view(row), key: token }; // the only time the key is shown
  }

  async revoke(a: AuthContext, id: string) {
    const r = await this.prisma.apiKey.updateMany({ where: { id, workspaceId: a.workspaceId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw Errors.notFound('API key');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'api_key.revoke', targetType: 'api_key', targetId: id, ip: a.ip });
  }

  /** Bearer token → the acting member, or null when the key is unknown, revoked, expired or its maker lost access. */
  async resolve(token: string): Promise<ResolvedKey | null> {
    if (!token.startsWith(PREFIX) || token.length > 200) return null;
    const k = await this.prisma.apiKey.findUnique({
      where: { tokenHash: sha256(token) },
      include: { workspace: { select: { status: true } }, creator: { select: { deactivatedAt: true, emailVerifiedAt: true, memberships: { where: {}, select: { workspaceId: true, role: true, deactivatedAt: true } } } } },
    });
    if (!k || k.revokedAt || (k.expiresAt && k.expiresAt <= new Date())) return null;
    if (k.workspace.status !== 'active' || k.creator.deactivatedAt) return null;
    const m = k.creator.memberships.find((x) => x.workspaceId === k.workspaceId);
    if (!m || m.deactivatedAt) return null;
    // last_used_at at most once a minute per key.
    if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000) {
      await this.prisma.apiKey.update({ where: { id: k.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    return { apiKeyId: k.id, userId: k.createdBy, workspaceId: k.workspaceId, role: m.role as MemberRole, scopes: k.scopes as ApiScope[], emailVerified: !!k.creator.emailVerifiedAt };
  }

  /** Per-key rate limit (fixed one-minute window in Redis). Redis down: allow (the plan limits still apply). */
  async rateLimit(apiKeyId: string) {
    const key = `cf:apikey:rl:${apiKeyId}:${Math.floor(Date.now() / 60_000)}`;
    const n = await this.redis.incr(key).catch(() => 0);
    if (n === 1) await this.redis.pexpire(key, 61_000).catch(() => {});
    if (n > PER_MINUTE) throw Errors.rateLimited(`This API key made more than ${PER_MINUTE} calls in a minute. Slow down.`);
  }
}
