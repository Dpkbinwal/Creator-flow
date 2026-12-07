import { Injectable } from '@nestjs/common';
import type { MemberRole } from '@cf/shared';
import { createHash, timingSafeEqual } from 'crypto';
import { config, webPublicUrl } from '../../../platform/config';
import { randomToken, sha256 } from '../../../platform/crypto';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { resolveTarget } from '../../../platform/ssrf';
import { AuditService } from '../../audit/public';
import type { ResolvedKey } from './api-keys.service';
import { API_SCOPES, type ApiScope, type AuthContext } from './context';

/**
 * OAuth 2.1 authorization server for remote MCP clients (docs/29 §6.2): Claude web/desktop connectors and Claude Code.
 *
 * - Discovery: RFC 9728 protected-resource metadata + RFC 8414 authorization-server metadata.
 * - Clients are public (no secret) and must use PKCE S256. Registration: CIMD (the client_id is an https URL serving
 *   the client's metadata JSON, fetched through the SSRF guard) or RFC 7591 dynamic registration (cfc_…).
 * - Redirect URIs match exactly, except loopback ones (http://127.0.0.1|localhost|[::1]) where any port is allowed
 *   (RFC 8252 §7.3), which is how Claude Code receives the code.
 * - The consent screen binds the connection (a grant) to the person's CURRENT workspace. Tokens act as that person
 *   with their current role, within the granted scopes, exactly like API keys (same guard path).
 * - Access tokens (cfo_…) live 1 h; refresh tokens (cfr_…) 30 days and rotate on every use. Presenting a used refresh
 *   token again revokes the whole grant (token theft) and answers invalid_grant.
 * - Tokens are audience-bound (RFC 8707): `resource` must be this server's MCP or API URL.
 */
export const OAUTH_SCOPES = [...API_SCOPES.filter((s) => s !== 'publish'), 'offline_access'] as const;
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 30 * 86_400_000;
const CODE_TTL_MS = 10 * 60_000;
const CIMD_TTL_MS = 24 * 3600_000;

export class OAuthError extends Error {
  constructor(readonly error: string, message: string, readonly status = 400) { super(message); }
}

export const issuer = () => webPublicUrl;
export const mcpResource = () => `${webPublicUrl}/api/v1/mcp`;
const resources = () => [mcpResource(), `${webPublicUrl}/api/v1`, webPublicUrl];

const isLoopback = (u: URL) => u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
function validRedirect(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.hash || u.username || u.password) return false;
    return u.protocol === 'https:' || isLoopback(u);
  } catch { return false; }
}
/** Exact match, or same loopback host + path with any port (RFC 8252 §7.3). */
function redirectMatches(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  let a: URL;
  try { a = new URL(asked); } catch { return false; }
  if (!isLoopback(a)) return false;
  return registered.some((r) => {
    try { const u = new URL(r); return isLoopback(u) && u.hostname === a.hostname && u.pathname === a.pathname && u.search === a.search; } catch { return false; }
  });
}
const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface AuthorizeRequest {
  response_type?: string; client_id?: string; redirect_uri?: string; scope?: string; state?: string;
  code_challenge?: string; code_challenge_method?: string; resource?: string;
}

@Injectable()
export class OAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────── metadata ─────────────────────────

  resourceMetadata() {
    return {
      resource: mcpResource(),
      authorization_servers: [issuer()],
      scopes_supported: OAUTH_SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'CreatorFlow',
      resource_documentation: `${webPublicUrl}/settings#developers`,
    };
  }

  serverMetadata() {
    const base = issuer();
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/api/v1/oauth/token`,
      registration_endpoint: `${base}/api/v1/oauth/register`,
      revocation_endpoint: `${base}/api/v1/oauth/revoke`,
      scopes_supported: OAUTH_SCOPES,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      service_documentation: `${webPublicUrl}/settings#developers`,
    };
  }

  // ───────────────────────── clients ─────────────────────────

  /** RFC 7591 dynamic registration (public clients only). */
  async register(body: Record<string, unknown>) {
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
    if (!uris.length || uris.length > 10 || !uris.every(validRedirect)) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be https URLs or http loopback URLs (127.0.0.1, localhost, [::1]).');
    const method = body.token_endpoint_auth_method ?? 'none';
    if (method !== 'none') throw new OAuthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none", with PKCE) are supported.');
    const grants = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code'];
    if (!grants.every((g) => g === 'authorization_code' || g === 'refresh_token')) throw new OAuthError('invalid_client_metadata', 'grant_types: authorization_code and refresh_token only.');
    const name = (typeof body.client_name === 'string' && body.client_name.trim().slice(0, 100)) || 'MCP client';
    const id = `cfc_${randomToken(18)}`;
    await this.prisma.oAuthClient.create({ data: { id, kind: 'dcr', name, redirectUris: uris } });
    return {
      client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    };
  }

  /** A DCR client from the table, or a CIMD client fetched from its client_id URL (cached for a day). */
  async client(clientId: string) {
    if (!clientId || clientId.length > 500) throw new OAuthError('invalid_client', 'Unknown client.');
    if (!/^https?:\/\//.test(clientId)) {
      const c = await this.prisma.oAuthClient.findUnique({ where: { id: clientId } });
      if (!c || c.kind !== 'dcr') throw new OAuthError('invalid_client', 'Unknown client. Register it first.');
      return c;
    }
    const cached = await this.prisma.oAuthClient.findUnique({ where: { id: clientId } });
    if (cached?.fetchedAt && Date.now() - cached.fetchedAt.getTime() < CIMD_TTL_MS) return cached;
    const doc = await this.fetchMetadata(clientId);
    const data = { kind: 'cimd', name: doc.name, redirectUris: doc.redirectUris, fetchedAt: new Date() };
    return this.prisma.oAuthClient.upsert({ where: { id: clientId }, create: { id: clientId, ...data }, update: data });
  }

  private async fetchMetadata(url: string): Promise<{ name: string; redirectUris: string[] }> {
    let target;
    try {
      target = await resolveTarget(url, config.WEBHOOK_ALLOW_PRIVATE === 'true');
    } catch (e) {
      throw new OAuthError('invalid_client', `Client metadata URL refused: ${(e as Error).message}`);
    }
    if (target.url.protocol !== 'https:' && config.WEBHOOK_ALLOW_PRIVATE !== 'true') throw new OAuthError('invalid_client', 'The client_id URL must be https.');
    let json: Record<string, unknown>;
    try {
      const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const text = await r.text();
      if (text.length > 64_000) throw new Error('document too large');
      json = JSON.parse(text) as Record<string, unknown>;
    } catch (e) {
      throw new OAuthError('invalid_client', `Could not read the client metadata document: ${(e as Error).message}`);
    }
    if (json.client_id !== url) throw new OAuthError('invalid_client', 'The metadata document\'s client_id must equal its URL.');
    const uris = Array.isArray(json.redirect_uris) ? json.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
    if (!uris.length || !uris.every(validRedirect)) throw new OAuthError('invalid_client', 'The metadata document has no valid redirect_uris.');
    if (json.token_endpoint_auth_method && json.token_endpoint_auth_method !== 'none') throw new OAuthError('invalid_client', 'Only public clients are supported.');
    const name = (typeof json.client_name === 'string' && json.client_name.trim().slice(0, 100)) || new URL(url).hostname;
    return { name, redirectUris: uris };
  }

  // ───────────────────────── authorize (consent) ─────────────────────────

  /** Validates an authorization request; errors before the redirect URI is trusted are shown, never redirected. */
  async check(q: AuthorizeRequest) {
    const client = await this.client(q.client_id ?? '');
    if (!q.redirect_uri || !redirectMatches(client.redirectUris, q.redirect_uri)) throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client.');
    // From here on, errors may go back to the client's redirect URI.
    if (q.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'response_type must be "code".');
    if (q.code_challenge_method !== 'S256' || !q.code_challenge || !/^[\w-]{43,128}$/.test(q.code_challenge)) throw new OAuthError('invalid_request', 'PKCE with code_challenge_method=S256 is required.');
    const asked = (q.scope ?? 'read').split(/\s+/).filter(Boolean);
    const unknown = asked.filter((s) => !(OAUTH_SCOPES as readonly string[]).includes(s));
    if (unknown.length) throw new OAuthError('invalid_scope', `Unknown scope: ${unknown.join(', ')}`);
    const resource = q.resource ?? mcpResource();
    if (!resources().includes(resource.replace(/\/+$/, ''))) throw new OAuthError('invalid_target', 'resource must be this CreatorFlow server.');
    const scopes = [...new Set(asked.length ? asked : ['read'])];
    return { client: { id: client.id, name: client.name, kind: client.kind, host: /^https?:/.test(client.id) ? new URL(client.id).hostname : null }, redirectUri: q.redirect_uri, scopes, resource: resource.replace(/\/+$/, '') };
  }

  /** The signed-in person decided. Returns where to send the browser (code or error). */
  async decide(a: AuthContext, q: AuthorizeRequest, approve: boolean) {
    const c = await this.check(q);
    const back = new URL(c.redirectUri);
    if (q.state) back.searchParams.set('state', q.state);
    back.searchParams.set('iss', issuer());
    if (!approve) {
      back.searchParams.set('error', 'access_denied');
      return { redirectTo: back.toString() };
    }
    // A person can only grant what their role can use; editors never get more than their role allows anyway, but
    // the scopes are recorded as asked so a later promotion does not silently widen an old connection.
    const grant = await this.prisma.oAuthGrant.create({ data: { clientId: c.client.id, userId: a.userId, workspaceId: a.workspaceId, scopes: c.scopes, resource: c.resource } });
    const code = randomToken(32);
    await this.prisma.oAuthCode.create({ data: { codeHash: sha256(code), grantId: grant.id, redirectUri: c.redirectUri, codeChallenge: q.code_challenge!, expiresAt: new Date(Date.now() + CODE_TTL_MS) } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'oauth.connect', targetType: 'oauth_grant', targetId: grant.id, after: { client: c.client.name, clientId: c.client.id, scopes: c.scopes }, ip: a.ip });
    back.searchParams.set('code', code);
    return { redirectTo: back.toString() };
  }

  // ───────────────────────── token endpoint ─────────────────────────

  async token(body: Record<string, unknown>) {
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : undefined);
    const grantType = str('grant_type');
    if (grantType === 'authorization_code') return this.exchangeCode(str('code'), str('code_verifier'), str('redirect_uri'), str('client_id'), str('resource'));
    if (grantType === 'refresh_token') return this.refresh(str('refresh_token'), str('client_id'), str('resource'), str('scope'));
    throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.');
  }

  private async exchangeCode(code?: string, verifier?: string, redirectUri?: string, clientId?: string, resource?: string) {
    if (!code || !verifier || !redirectUri || !clientId) throw new OAuthError('invalid_request', 'code, code_verifier, redirect_uri and client_id are required.');
    const row = await this.prisma.oAuthCode.findUnique({ where: { codeHash: sha256(code) }, include: { grant: true } });
    if (!row || row.expiresAt <= new Date() || row.grant.revokedAt) throw new OAuthError('invalid_grant', 'The authorization code is invalid or expired.');
    if (row.usedAt) {
      // Code replay: kill everything issued from it (RFC 6749 §4.1.2).
      await this.revokeGrant(row.grantId, 'authorization code reused');
      throw new OAuthError('invalid_grant', 'The authorization code was already used.');
    }
    if (row.grant.clientId !== clientId || row.redirectUri !== redirectUri) throw new OAuthError('invalid_grant', 'client_id or redirect_uri does not match the authorization request.');
    if (!/^[\w.~-]{43,128}$/.test(verifier) || !same(s256(verifier), row.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed.');
    if (resource && resource.replace(/\/+$/, '') !== row.grant.resource) throw new OAuthError('invalid_target', 'resource does not match the authorization request.');
    const used = await this.prisma.oAuthCode.updateMany({ where: { codeHash: row.codeHash, usedAt: null }, data: { usedAt: new Date() } });
    if (!used.count) throw new OAuthError('invalid_grant', 'The authorization code was already used.');
    return this.issue(row.grantId, row.grant.scopes);
  }

  private async refresh(token?: string, clientId?: string, resource?: string, scope?: string) {
    if (!token || !clientId) throw new OAuthError('invalid_request', 'refresh_token and client_id are required.');
    const row = await this.prisma.oAuthToken.findUnique({ where: { tokenHash: sha256(token) }, include: { grant: true } });
    if (!row || row.kind !== 'refresh' || row.grant.revokedAt || row.expiresAt <= new Date()) throw new OAuthError('invalid_grant', 'The refresh token is invalid, expired or revoked. Connect again.');
    if (row.grant.clientId !== clientId) throw new OAuthError('invalid_grant', 'This refresh token belongs to another client.');
    if (resource && resource.replace(/\/+$/, '') !== row.grant.resource) throw new OAuthError('invalid_target', 'resource does not match the connection.');
    // Rotation with reuse detection: the first presenter wins; a second presentation means the token leaked.
    const won = await this.prisma.oAuthToken.updateMany({ where: { tokenHash: row.tokenHash, usedAt: null }, data: { usedAt: new Date() } });
    if (!won.count) {
      await this.revokeGrant(row.grantId, 'refresh token reused');
      throw new OAuthError('invalid_grant', 'The refresh token was already used. The connection has been revoked; connect again.');
    }
    let scopes = row.grant.scopes;
    if (scope) {
      const asked = scope.split(/\s+/).filter(Boolean);
      if (!asked.every((s) => scopes.includes(s))) throw new OAuthError('invalid_scope', 'A refresh cannot add scopes.');
      scopes = asked;
    }
    return this.issue(row.grantId, scopes);
  }

  private async issue(grantId: string, scopes: string[]) {
    const access = `cfo_${randomToken(32)}`;
    // Always issued (with or without offline_access): Claude's connectors expect one and refresh silently.
    const refresh: string | null = `cfr_${randomToken(32)}`;
    await this.prisma.oAuthToken.createMany({
      data: [
        { tokenHash: sha256(access), grantId, kind: 'access', expiresAt: new Date(Date.now() + ACCESS_TTL_S * 1000) },
        ...(refresh ? [{ tokenHash: sha256(refresh), grantId, kind: 'refresh', expiresAt: new Date(Date.now() + REFRESH_TTL_MS) }] : []),
      ],
    });
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, scope: scopes.join(' '), ...(refresh ? { refresh_token: refresh } : {}) };
  }

  /** RFC 7009: revoking a refresh token ends the connection; an access token only itself. Unknown tokens are fine. */
  async revoke(token?: string) {
    if (!token) return;
    const row = await this.prisma.oAuthToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row) return;
    if (row.kind === 'refresh') await this.revokeGrant(row.grantId, 'revoked by the client');
    else await this.prisma.oAuthToken.delete({ where: { tokenHash: row.tokenHash } }).catch(() => {});
  }

  private async revokeGrant(grantId: string, reason: string) {
    await this.prisma.$transaction([
      this.prisma.oAuthGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } }),
      this.prisma.oAuthToken.deleteMany({ where: { grantId } }),
    ]);
    logger.warn({ grantId, reason }, 'oauth grant revoked');
  }

  // ───────────────────────── resource side ─────────────────────────

  /** Bearer cfo_… → the acting member (same shape as an API key), or null when invalid, expired, revoked or orphaned. */
  async resolve(token: string): Promise<ResolvedKey | null> {
    if (!token.startsWith('cfo_') || token.length > 200) return null;
    const row = await this.prisma.oAuthToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { grant: { include: { workspace: { select: { status: true } }, user: { select: { deactivatedAt: true, emailVerifiedAt: true } } } } },
    });
    if (!row || row.kind !== 'access' || row.expiresAt <= new Date()) return null;
    const g = row.grant;
    if (g.revokedAt || g.workspace.status !== 'active' || g.user.deactivatedAt) return null;
    const m = await this.prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: g.workspaceId, userId: g.userId } } });
    if (!m || m.deactivatedAt) return null;
    if (!g.lastUsedAt || Date.now() - g.lastUsedAt.getTime() > 60_000) {
      await this.prisma.oAuthGrant.update({ where: { id: g.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    return { apiKeyId: g.id, userId: g.userId, workspaceId: g.workspaceId, role: m.role as MemberRole, scopes: g.scopes.filter((s): s is ApiScope => (API_SCOPES as readonly string[]).includes(s)), emailVerified: !!g.user.emailVerifiedAt };
  }

  // ───────────────────────── connections (Settings → Developers) ─────────────────────────

  async connections(a: AuthContext) {
    const admin = a.role === 'owner' || a.role === 'admin';
    const rows = await this.prisma.oAuthGrant.findMany({
      where: { workspaceId: a.workspaceId, revokedAt: null, ...(admin ? {} : { userId: a.userId }), tokens: { some: { kind: 'refresh', usedAt: null } } },
      include: { client: { select: { name: true, id: true } }, user: { select: { name: true, email: true } } },
      orderBy: { createdAt: 'desc' }, take: 100,
    });
    return {
      items: rows.map((g) => ({
        id: g.id, client: g.client.name, clientId: g.client.id, scopes: g.scopes, person: g.user.name || g.user.email, mine: g.userId === a.userId,
        createdAt: g.createdAt.toISOString(), lastUsedAt: g.lastUsedAt?.toISOString() ?? null,
      })),
    };
  }

  async disconnect(a: AuthContext, id: string) {
    const admin = a.role === 'owner' || a.role === 'admin';
    const g = await this.prisma.oAuthGrant.findFirst({ where: { id, workspaceId: a.workspaceId, revokedAt: null, ...(admin ? {} : { userId: a.userId }) } });
    if (!g) throw new OAuthError('not_found', 'Connection not found.', 404);
    await this.revokeGrant(g.id, 'disconnected in settings');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'oauth.disconnect', targetType: 'oauth_grant', targetId: g.id, ip: a.ip });
  }
}
