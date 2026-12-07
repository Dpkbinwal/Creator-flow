import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'crypto';
import type { MemberRole, PlatformRole } from '@cf/shared';
import { platformAdminIps, platformTotpRequired } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { ApiKeysService } from './api-keys.service';
import {
  API_KEY_SCOPE_KEY,
  type ApiScope,
  AuthedRequest,
  clientIp,
  MFA_EXEMPT_KEY,
  NO_WORKSPACE_KEY,
  PLATFORM_KEY,
  PLATFORM_RANK,
  PUBLIC_KEY,
  READONLY_OK_KEY,
  ROLE_RANK,
  ROLES_KEY,
  VERIFIED_KEY,
} from './context';
import { SessionsService } from './sessions.service';

export const SESSION_COOKIE = 'cf_session';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MFA_WINDOW_MS = 12 * 3600 * 1000;

function sameToken(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Global guard, deny by default (docs/11 §2 "guards check every route"):
 * 1. session cookie → req.auth (401 if missing/expired);
 * 2. CSRF: mutating requests must echo the session's token in X-CSRF-Token (403);
 * 3. support-mode sessions are read-only (403 READ_ONLY);
 * 4. platform routes need a platform role; tenant routes need an active current workspace;
 * 5. workspace role from @Roles as a minimum rank (owner > admin > editor), and @RequireVerifiedEmail.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
    private readonly apiKeys: ApiKeysService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const meta = <T>(key: string) => this.reflector.getAllAndOverride<T>(key, targets);
    if (meta<boolean>(PUBLIC_KEY)) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const cookie = req.cookies?.[SESSION_COOKIE];
    // docs/29 §6.1: automation authenticates with an API key instead of a session (no cookie, so no CSRF to check).
    const bearer = /^Bearer\s+(cfk_[\w-]+)$/.exec(req.header('authorization') ?? '')?.[1];
    if (!cookie && bearer) return this.viaApiKey(req, bearer, meta);
    const s = await this.sessions.resolve(cookie);
    if (!s) throw Errors.unauthenticated();

    const mutating = !SAFE_METHODS.has(req.method);
    if (mutating) {
      const header = req.header('x-csrf-token');
      if (!header || !sameToken(header, s.csrfToken)) throw Errors.forbidden('Missing or invalid CSRF token.');
      if (s.readOnly && !meta<boolean>(READONLY_OK_KEY)) throw Errors.readOnly();
    }

    const platformMin = meta<Exclude<PlatformRole, 'none'> | undefined>(PLATFORM_KEY);
    if (platformMin) {
      // Platform routes never act inside a support session: end support mode first.
      if (s.impersonatorUserId || PLATFORM_RANK[s.platformRole] < PLATFORM_RANK[platformMin]) throw Errors.forbidden();
      if (platformAdminIps.length && !platformAdminIps.includes(clientIp(req) ?? '')) throw Errors.forbidden('The Admin Panel is not available from this network.');
      const fresh = !!s.platformVerifiedAt && Date.now() - s.platformVerifiedAt.getTime() < MFA_WINDOW_MS;
      if ((platformTotpRequired || s.totpEnabled) && !fresh && !meta<boolean>(MFA_EXEMPT_KEY)) throw Errors.mfaRequired(!s.totpEnabled);
    } else if (!meta<boolean>(NO_WORKSPACE_KEY)) {
      if (!s.workspaceId || !s.role) throw Errors.noWorkspace();
      if (s.workspaceStatus !== 'active' && !s.impersonatorUserId) throw Errors.workspaceSuspended(s.suspendReason);
      const roles = meta<MemberRole[] | undefined>(ROLES_KEY);
      if (roles?.length && ROLE_RANK[s.role] < Math.min(...roles.map((r) => ROLE_RANK[r]))) throw Errors.forbidden();
      if (meta<boolean>(VERIFIED_KEY) && !s.emailVerified) throw Errors.emailUnverified();
    }

    req.auth = {
      userId: s.userId,
      workspaceId: s.workspaceId ?? '',
      role: s.role ?? 'editor',
      platformRole: s.platformRole,
      emailVerified: s.emailVerified,
      impersonatorUserId: s.impersonatorUserId,
      readOnly: s.readOnly,
      sessionId: s.sessionId,
      csrfToken: s.csrfToken,
      ip: clientIp(req),
      actorKind: 'user',
    };
    return true;
  }

  /**
   * API key path. Deny by default: only routes marked @ApiKeyAllowed(scope) accept keys, and the key must hold that
   * scope. Platform routes, approvals, billing, members, keys and social connections never carry the marker.
   */
  private async viaApiKey(req: AuthedRequest, token: string, meta: <T>(key: string) => T): Promise<boolean> {
    const need = meta<ApiScope | undefined>(API_KEY_SCOPE_KEY);
    const k = await this.apiKeys.resolve(token);
    if (!k) throw Errors.unauthenticated('This API key is invalid, revoked or expired.');
    if (!need || meta<unknown>(PLATFORM_KEY)) throw Errors.forbidden('This endpoint is not available to API keys.');
    if (!k.scopes.includes(need)) throw new AppError(403, 'INSUFFICIENT_SCOPE', `This API key needs the "${need}" scope for this call.`, { required: [need], granted: k.scopes });
    await this.apiKeys.rateLimit(k.apiKeyId);
    const roles = meta<MemberRole[] | undefined>(ROLES_KEY);
    if (roles?.length && ROLE_RANK[k.role] < Math.min(...roles.map((r) => ROLE_RANK[r]))) throw Errors.forbidden('The person who made this key does not have the role this call needs.');
    if (meta<boolean>(VERIFIED_KEY) && !k.emailVerified) throw Errors.emailUnverified();
    req.auth = {
      userId: k.userId, workspaceId: k.workspaceId, role: k.role, platformRole: 'none', emailVerified: k.emailVerified,
      impersonatorUserId: null, readOnly: false, sessionId: '', csrfToken: '', ip: clientIp(req),
      actorKind: 'api_key', apiKeyId: k.apiKeyId, scopes: k.scopes,
    };
    return true;
  }
}
