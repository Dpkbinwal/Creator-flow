import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { MemberRole, PlatformRole } from '@cf/shared';

/** Who is calling, resolved from the session cookie by SessionGuard. */
export interface AuthContext {
  userId: string;
  /**
   * The session's current workspace. Always set on tenant routes (the guard rejects with NO_WORKSPACE otherwise).
   * Only routes marked @AllowNoWorkspace() or @PlatformAdmin() can see '' here (a platform admin with no workspace).
   */
  workspaceId: string;
  /** Role in the current workspace; 'owner' during support-mode impersonation (reads only). */
  role: MemberRole;
  platformRole: PlatformRole;
  emailVerified: boolean;
  /** Set when a platform admin is viewing this workspace in support mode. */
  impersonatorUserId: string | null;
  readOnly: boolean;
  sessionId: string;
  csrfToken: string;
  ip: string | null;
  /** docs/29 §5.1: who is acting. Absent = a signed-in person (the web app). */
  actorKind?: 'user' | 'api_key' | 'oauth' | 'agent' | 'system';
  /** API key calls: the key and its scopes. */
  apiKeyId?: string | null;
  scopes?: ApiScope[];
}

/**
 * API key scopes (docs/29 §6.1). read: look; write: create and edit; spend: anything that costs AI budget (starting
 * runs); publish: scheduling posts. Approvals, billing, members, keys and social connections are never open to keys.
 */
export const API_SCOPES = ['read', 'write', 'spend', 'publish'] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export type AuthedRequest = Request & { auth?: AuthContext; id?: string };

export const PUBLIC_KEY = 'cf:public';
export const ROLES_KEY = 'cf:roles';
export const NO_WORKSPACE_KEY = 'cf:no-workspace';
export const PLATFORM_KEY = 'cf:platform';
export const VERIFIED_KEY = 'cf:verified';
export const READONLY_OK_KEY = 'cf:readonly-ok';
export const MFA_EXEMPT_KEY = 'cf:mfa-exempt';
export const API_KEY_SCOPE_KEY = 'cf:api-key-scope';

/** Rank of each workspace role: a route's @Roles(x) admits x and every higher role. */
export const ROLE_RANK: Record<MemberRole, number> = { editor: 1, admin: 2, owner: 3 };
export const PLATFORM_RANK: Record<PlatformRole, number> = { none: 0, support: 1, superadmin: 2 };
export const roleAtLeast = (role: MemberRole | null | undefined, min: MemberRole) => !!role && ROLE_RANK[role] >= ROLE_RANK[min];

/** Route needs no session (login, health). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Route needs at least the lowest of these roles (docs/11 §2). Omitted = any signed-in member (EDT+). */
export const Roles = (...roles: MemberRole[]) => SetMetadata(ROLES_KEY, roles);
/** Signed-in route that also works without a current workspace (/me, logout, switch, create workspace). */
export const AllowNoWorkspace = () => SetMetadata(NO_WORKSPACE_KEY, true);
/** Platform (SaaS operator) route. Reads: support+; pass 'superadmin' for mutations. No workspace needed. */
export const PlatformAdmin = (min: Exclude<PlatformRole, 'none'> = 'support') => SetMetadata(PLATFORM_KEY, min);
/** Route needs a verified email (run start, invites, social connect) so unverified sign-ups can look but not act. */
export const RequireVerifiedEmail = () => SetMetadata(VERIFIED_KEY, true);
/** Mutating route that a read-only support session may still call (ending the session itself). */
export const ReadOnlyAllowed = () => SetMetadata(READONLY_OK_KEY, true);
/** Platform route reachable before the TOTP check (setting up / entering the code). */
export const MfaExempt = () => SetMetadata(MFA_EXEMPT_KEY, true);

/**
 * docs/29 §6.1: this route also accepts an API key (Bearer cfk_…) that has `scope`. Routes without it are closed to
 * keys (deny by default), so a new route is never reachable by automation until someone decides it should be.
 */
export const ApiKeyAllowed = (scope: ApiScope) => SetMetadata(API_KEY_SCOPE_KEY, scope);

export const CurrentAuth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  return req.auth!;
});

export const clientIp = (req: Request): string | null => req.ip ?? null;
