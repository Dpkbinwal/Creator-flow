// The ONLY importable surface of the auth module (docs/06 §4 boundary rules).
export { AuthModule } from '../auth.module';
export {
  Public,
  Roles,
  CurrentAuth,
  AllowNoWorkspace,
  PlatformAdmin,
  RequireVerifiedEmail,
  ReadOnlyAllowed,
  MfaExempt,
  roleAtLeast,
  ApiKeyAllowed,
  API_SCOPES,
} from '../internal/context';
export type { ApiScope } from '../internal/context';
export type { AuthContext } from '../internal/context';
export { Act, ACTIONS, ACTION_NAMES, annotationsFor, Policy, scopeFor } from '../internal/policy';
export type { Action, ActionDef, ActorContext, ActorKind, Effect } from '../internal/policy';
export { hashPassword } from '../internal/password';
export { SessionsService } from '../internal/sessions.service';
export type { ResolvedSession } from '../internal/sessions.service';
export { AuthService } from '../internal/auth.service';
export { InvitesService } from '../internal/invites.service';
export { SESSION_COOKIE } from '../internal/guards';
export { cookieOpts } from '../internal/auth.controller';
