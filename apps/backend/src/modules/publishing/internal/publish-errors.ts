// Typed publish outcomes (docs/29 §10.1 #1, docs/33 Phase 1 step 1). Today's two classes (transient / permanent)
// can't tell "wait for tomorrow's quota" from "the file is bad", or "the token was revoked" from "the network blipped",
// so a quota error failed the post and a revoked token used up every retry. Each class has one handling in the
// publisher:
//   retry                 network, 5xx, short rate limit → back off (at least Retry-After), counts toward max attempts
//   unconfirmed           the publish call itself failed in a way the platform may still have posted → look the post
//                         up by its tag BEFORE publishing again; if attempts run out, ask a person (never re-post blind)
//   reconnect             token expired / revoked / scope missing → the account needs_reconnect, its posts are held
//   quota_hold            daily quota or a long rate limit → held until the quota resets; does not count as a failure
//   bad_content           the platform refused this post (format, parameters, policy) → fails now with the reason
//   published_with_error  the post is live but a follow-up (first comment, cover) failed → published, with a warning
//
// The StepError class underneath is kept meaningful for other callers: token refresh (accounts.service) reads
// AuthError / PermanentError as "refused" and QuotaError / TransientError as "try later", and analytics pulls only log.
import { StepError } from '@cf/shared';
import type { ErrorClass } from '@cf/shared';

export const PUBLISH_CLASSES = ['retry', 'unconfirmed', 'reconnect', 'quota_hold', 'bad_content', 'published_with_error'] as const;
export type PublishClass = (typeof PUBLISH_CLASSES)[number];

const STEP_CLASS: Record<PublishClass, ErrorClass> = {
  retry: 'TransientError', unconfirmed: 'TransientError', reconnect: 'AuthError', quota_hold: 'QuotaError', bad_content: 'PermanentError', published_with_error: 'PermanentError',
};

export class PublishError extends StepError {
  constructor(readonly publishClass: PublishClass, message: string, retryAfterMs?: number) {
    super(STEP_CLASS[publishClass], message, retryAfterMs);
  }
}
export const publishError = (c: PublishClass, message: string, retryAfterMs?: number) => new PublishError(c, message, retryAfterMs);

/** Any error → its publish class. Untyped errors keep their old meaning (transient → retry, the rest → bad_content). */
export function publishClassOf(e: unknown): PublishClass {
  if (e instanceof PublishError) return e.publishClass;
  const c = (e as { errorClass?: string } | null)?.errorClass;
  if (c === 'TransientError' || c === 'ResourceError' || c === 'transient') return 'retry';
  if (c === 'QuotaError') return 'quota_hold';
  if (c === 'AuthError') return 'reconnect';
  return 'bad_content';
}

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date. null when absent or unparseable. */
export function retryAfterMs(headers: Headers | null | undefined, now = Date.now()): number | null {
  const v = headers?.get('retry-after')?.trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}

/**
 * Meta's usage headers: `X-Business-Use-Case-Usage` = { "<id>": [{ estimated_time_to_regain_access: <minutes> }] }
 * (also on Instagram and Threads). The longest wait wins; null when the header is absent or says 0.
 */
export function metaRegainMs(headers: Headers | null | undefined): number | null {
  const raw = headers?.get('x-business-use-case-usage');
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Record<string, { estimated_time_to_regain_access?: number }[]>;
    const mins = Math.max(0, ...Object.values(j).flat().map((x) => Number(x?.estimated_time_to_regain_access) || 0));
    return mins > 0 ? mins * 60_000 : null;
  } catch {
    return null;
  }
}

/**
 * YouTube's daily quota resets at midnight Pacific time. Milliseconds from `now` to a minute after the next one
 * (the minute of slack covers the reset not being instant; a DST change day is at most an hour off, which only
 * delays the retry).
 */
export function untilPacificMidnightMs(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(now);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const since = (n('hour') * 3600 + n('minute') * 60 + n('second')) * 1000 + now.getMilliseconds();
  return 86_400_000 - since + 60_000;
}
