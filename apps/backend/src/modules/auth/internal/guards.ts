import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'crypto';
import type { Response } from 'express';
import type { MemberRole, PlatformRole } from '@cf/shared';
import { platformAdminIps, platformTotpRequired, webPublicUrl } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { ApiKeysService, type ResolvedKey } from './api-keys.service';
import { setVia } from '../../../platform/request-context';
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
import { OAuthService } from './oauth.service';
import { ACTION_KEY, type Action, Policy } from './policy';
import { SessionsService } from './sessions.service';

export const SESSION_COOKIE = 'cf_session';

/** RFC 9728 §5.1: tell a client without (valid) credentials where to discover how to get them. */
const resourceMetadataUrl = () => `${webPublicUrl}/.well-known/oauth-protected-resource/api/v1/mcp`;
function challenge(ctx: ExecutionContext, extra?: string) {
  ctx.switchToHttp().getResponse<Response>().setHeader('WWW-Authenticate', `Bearer ${extra ? `${extra}, ` : ''}resource_metadata="${resourceMetadataUrl()}"`);
}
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
    private readonly oauth: OAuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const meta = <T>(key: string) => this.reflector.getAllAndOverride<T>(key, targets);
    if (meta<boolean>(PUBLIC_KEY)) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const cookie = req.cookies?.[SESSION_COOKIE];
    // docs/29 §6.1: automation authenticates with an API key instead of a session (no cookie, so no CSRF to check).
    // docs/29 §6.2: OAuth access tokens (cfo_…) from remote MCP clients take the same path, with their own lookup.
    // docs/35 B1: the mobile app's access tokens (cfm_…) are sessions too, sent as a bearer header: no cookie, no CSRF.
    const bearer = /^Bearer\s+(cf[kom]_[\w-]+)$/.exec(req.header('authorization') ?? '')?.[1];
    if (!cookie && bearer && !bearer.startsWith('cfm_')) return this.viaApiKey(req, bearer, meta, ctx);
    const viaBearer = !cookie && !!bearer;
    const s = await this.sessions.resolve(viaBearer ? bearer : cookie, viaBearer ? 'bearer' : 'cookie');
    if (!s) {
      challenge(ctx, viaBearer ? 'error="invalid_token"' : undefined);
      throw Errors.unauthenticated(viaBearer ? 'The access token is invalid or expired. Refresh it, or sign in again.' : undefined);
    }

    const mutating = !SAFE_METHODS.has(req.method);
    if (mutating && !viaBearer) {
      const header = req.header('x-csrf-token');
      if (!header || !sameToken(header, s.csrfToken)) throw Errors.forbidden('Missing or invalid CSRF token.');
      if (s.readOnly && !meta<boolean>(READONLY_OK_KEY)) throw Errors.readOnly();
    }

    const platformMin = meta<Exclude<PlatformRole, 'none'> | undefined>(PLATFORM_KEY);
    if (platformMin) {
      if (viaBearer) throw Errors.forbidden('The Admin Panel is not available in the mobile app.');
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
    const action = meta<Action | undefined>(ACTION_KEY);
    if (action && req.auth.workspaceId) Policy.assert(req.auth, action);
    return true;
  }

  /**
   * API key path. Deny by default: only routes marked @ApiKeyAllowed(scope) accept keys, and the key must hold that
   * scope. Platform routes, approvals, billing, members, keys and social connections never carry the marker.
   */
  private async viaApiKey(req: AuthedRequest, token: string, meta: <T>(key: string) => T, ctx: ExecutionContext): Promise<boolean> {
    const need = meta<ApiScope | undefined>(API_KEY_SCOPE_KEY);
    const isOAuth = token.startsWith('cfo_');
    const k: ResolvedKey | null = isOAuth ? await this.oauth.resolve(token) : await this.apiKeys.resolve(token);
    if (!k) {
      challenge(ctx, isOAuth ? 'error="invalid_token"' : undefined);
      throw Errors.unauthenticated(isOAuth ? 'This access token is invalid, expired or revoked.' : 'This API key is invalid, revoked or expired.');
    }
    if (!need || meta<unknown>(PLATFORM_KEY)) throw Errors.forbidden(`This endpoint is not available to ${isOAuth ? 'connected apps' : 'API keys'}.`);
    if (!k.scopes.includes(need)) {
      // RFC 6750 §3.1 step-up: the client learns which scope to ask for.
      ctx.switchToHttp().getResponse<Response>().setHeader('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${need}", resource_metadata="${resourceMetadataUrl()}"`);
      throw new AppError(403, 'INSUFFICIENT_SCOPE', `This ${isOAuth ? 'connection' : 'API key'} needs the "${need}" scope for this call.`, { required: [need], granted: k.scopes });
    }
    await this.apiKeys.rateLimit(k.apiKeyId);
    const roles = meta<MemberRole[] | undefined>(ROLES_KEY);
    if (roles?.length && ROLE_RANK[k.role] < Math.min(...roles.map((r) => ROLE_RANK[r]))) throw Errors.forbidden('The person who made this key does not have the role this call needs.');
    if (meta<boolean>(VERIFIED_KEY) && !k.emailVerified) throw Errors.emailUnverified();
    req.auth = {
      userId: k.userId, workspaceId: k.workspaceId, role: k.role, platformRole: 'none', emailVerified: k.emailVerified,
      impersonatorUserId: null, readOnly: false, sessionId: '', csrfToken: '', ip: clientIp(req),
      actorKind: isOAuth ? 'oauth' : 'api_key', apiKeyId: k.apiKeyId, scopes: k.scopes,
    };
    setVia(`${isOAuth ? 'oauth' : 'api_key'}:${k.apiKeyId}`);
    const action = meta<Action | undefined>(ACTION_KEY);
    if (action) Policy.assert(req.auth, action);
    return true;
  }
}
