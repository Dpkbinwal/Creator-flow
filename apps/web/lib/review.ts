// Public review portal client (FR-APR-02..04). The portal has no session: every request carries the link's token in
// `Authorization: Review <token>` and never sends cookies or a CSRF token. The token is kept out of query strings,
// logs and error messages; it only lives in the page URL the team shared.
import type { ApiErrorBody } from '@cf/shared';
import type { BatchPortalView } from '@cf/shared';
import { ApiError, type ReviewCommentView, type ReviewPortalView } from './api';

export async function reviewApi<T>(token: string, path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Review ${token}` };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers,
      credentials: 'omit', // the portal must work (and stay scoped to this one version) without any workspace session
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError(0, 'DEPENDENCY_UNAVAILABLE', 'Could not reach the review server. Check your connection and try again.');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (json as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, e?.code ?? (res.status === 401 ? 'REVIEW_LINK_INVALID' : 'INTERNAL'), e?.message ?? `Request failed (${res.status})`, e?.details, e?.requestId);
  }
  return json as T;
}

export const getPortal = (token: string) => reviewApi<ReviewPortalView>(token, '/review');
/** docs/35 G12: an earlier reviewed version of the same video, read-only, to compare. */
export const getPortalVersion = (token: string, version: number) => reviewApi<ReviewPortalView>(token, `/review/versions/${version}`);
export const postReviewComment = (token: string, body: { atMs: number; body: string; parentId?: string; authorName: string }) =>
  reviewApi<ReviewCommentView>(token, '/review/comments', { method: 'POST', body });
export const postDecision = (token: string, body: { decision: 'approve' | 'request_changes'; comment?: string; atMs?: number; authorName: string }) =>
  reviewApi<ReviewPortalView>(token, '/review/decision', { method: 'POST', body });

/** The reviewer's name, remembered on this device only (the portal has no accounts). */
const NAME_KEY = 'cf:reviewer-name';
export function readReviewerName(): string {
  try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; }
}
export function saveReviewerName(name: string) {
  try { localStorage.setItem(NAME_KEY, name); } catch { /* private mode or blocked storage: keep it for this visit only */ }
}

// ───────── project review link (docs/23 P5): every video of a project waiting for the client ─────────
export const getBatch = (token: string) => reviewApi<BatchPortalView>(token, '/review/batch');
export const postBatchDecision = (token: string, approvalId: string, body: { decision: 'approve' | 'request_changes'; comment?: string; authorName: string }) =>
  reviewApi<BatchPortalView>(token, `/review/batch/approvals/${approvalId}/decision`, { method: 'POST', body });
/** docs/35 G13: a time-pinned comment on one video of the project. */
export const postBatchComment = (token: string, approvalId: string, body: { atMs: number; body: string; parentId?: string; authorName: string }) =>
  reviewApi<BatchPortalView>(token, `/review/batch/approvals/${approvalId}/comments`, { method: 'POST', body });
export const postBatchLate = (token: string, videoId: string, body: { decision: 'post_late' | 'skip'; authorName: string }) =>
  reviewApi<BatchPortalView>(token, `/review/batch/videos/${videoId}/late-decision`, { method: 'POST', body });
