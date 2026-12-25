import type { ErrorCode } from '@cf/shared';

/** Domain error rendered in the standard error format (docs/09 §1). */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const Errors = {
  validation: (details: unknown) => new AppError(400, 'VALIDATION_FAILED', 'Request validation failed.', details),
  unauthenticated: (message = 'Sign in required.') => new AppError(401, 'UNAUTHENTICATED', message),
  forbidden: (message = 'You do not have permission to do this.') => new AppError(403, 'FORBIDDEN', message),
  // Also used for cross-workspace access, so existence is never leaked (docs/09 §1).
  notFound: (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found.`),
  conflict: (message: string, details?: unknown) => new AppError(409, 'CONFLICT', message, details),
  precondition: (message: string, details?: unknown) => new AppError(412, 'PRECONDITION_FAILED', message, details),
  rateLimited: (message = 'Too many requests. Try again shortly.') => new AppError(429, 'RATE_LIMITED', message),
  // multi-tenant SaaS (ADR-010)
  noWorkspace: () => new AppError(403, 'NO_WORKSPACE', 'Choose or create a workspace first.'),
  workspaceSuspended: (reason?: string | null) =>
    new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended. Contact support or switch workspace.', reason ? { reason } : undefined),
  emailUnverified: () => new AppError(403, 'EMAIL_UNVERIFIED', 'Verify your email address to do this. Check your inbox for the link.'),
  readOnly: () => new AppError(403, 'READ_ONLY', 'Support view is read-only.'),
  planLimit: (details: unknown, message = 'Your plan limit is reached. Upgrade to continue.') => new AppError(402, 'PLAN_LIMIT', message, details),
  /** docs/34 §4: a paid style tier needs more credits than the wallet has (details: CreditsNeededDetails). */
  creditsNeeded: (details: unknown, message = 'Not enough credits for this video. Top up or choose the Standard tier.') => new AppError(402, 'CREDITS_NEEDED', message, details),
  mfaRequired: (setup: boolean) =>
    new AppError(403, 'MFA_REQUIRED', setup ? 'Set up two-factor authentication to open the Admin Panel.' : 'Enter your authenticator code to open the Admin Panel.', { setup }),
  inviteInvalid: (message = 'This invite link is invalid, expired or already used.') => new AppError(410, 'INVITE_INVALID', message),
};
