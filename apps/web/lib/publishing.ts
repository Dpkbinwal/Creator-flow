'use client';
// Data layer for publishing (Phase 7: FR-PUB-01..09, FR-CAL-01/02). Social Accounts, the Publish page, the Content
// Calendar, the run page's publish step, the sidebar badge and the dashboard all read these cached queries, and the
// workspace's `post.updated` / `account.updated` events invalidate them, so a post going live shows up everywhere at once.
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api, ApiError, PLATFORM_RULES,
  type PostStatus, type PostTarget, type PostView, type PublishAttemptView, type PublishSetupView, type SocialAccountView, type SocialPlatform, type UpdatePost,
} from './api';
import { useLive } from './live';

// ───────── query keys ─────────
export const pk = {
  all: ['publishing'] as const,
  accounts: (clientId: string | null) => ['publishing', 'accounts', clientId ?? 'all'] as const,
  setup: (versionId: string) => ['publishing', 'setup', versionId] as const,
  posts: (f: PostFilters) => ['publishing', 'posts', f] as const,
  post: (id: string) => ['publishing', 'post', id] as const,
  attempts: (id: string) => ['publishing', 'attempts', id] as const,
};

export interface PostFilters { from?: string; to?: string; clientId?: string; projectId?: string; videoId?: string; platform?: SocialPlatform; status?: PostStatus }

// ───────── queries ─────────
/** GET /social-accounts?clientId= (every client's accounts when clientId is null). */
export const useAccounts = (clientId: string | null, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: pk.accounts(clientId),
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<{ items: SocialAccountView[] }>(`/social-accounts${clientId ? `?clientId=${clientId}` : ''}`)).data.items,
    placeholderData: (prev) => prev,
  });

/** GET /versions/:id/publish-setup: approval state, client timezone, defaults, accounts and the posts already made. */
export const usePublishSetup = (versionId: string | null | undefined) =>
  useQuery({
    queryKey: pk.setup(versionId ?? ''),
    enabled: !!versionId,
    queryFn: async () => (await api<PublishSetupView>(`/versions/${versionId}/publish-setup`)).data,
    // A post that is uploading or processing moves on its own; poll as a safety net in case an event is missed.
    refetchInterval: (q) => (q.state.data?.existing.some((p) => IN_FLIGHT.includes(p.status)) ? 10_000 : false),
  });

/** GET /posts?from=&to=&clientId=&projectId=&platform=&status= */
export const usePosts = (f: PostFilters, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: pk.posts(f),
    enabled: opts.enabled !== false,
    queryFn: async () => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(f)) if (v) qs.set(k, v);
      const s = qs.toString();
      return (await api<{ items: PostView[] }>(`/posts${s ? `?${s}` : ''}`)).data.items;
    },
    placeholderData: (prev) => prev,
    refetchInterval: (q) => (q.state.data?.some((p) => IN_FLIGHT.includes(p.status)) ? 15_000 : false),
  });

/** GET /posts/:id */
export const usePost = (id: string | null | undefined) =>
  useQuery({
    queryKey: pk.post(id ?? ''),
    enabled: !!id,
    queryFn: async () => (await api<PostView>(`/posts/${id}`)).data,
    refetchInterval: (q) => (q.state.data && IN_FLIGHT.includes(q.state.data.status) ? 10_000 : false),
  });

/** Several posts by id (the run's publish step output). */
export const usePostsById = (ids: string[]) =>
  useQueries({
    queries: ids.map((id) => ({
      queryKey: pk.post(id),
      queryFn: async () => (await api<PostView>(`/posts/${id}`)).data,
      refetchInterval: (q: { state: { data?: PostView } }) => (q.state.data && IN_FLIGHT.includes(q.state.data.status) ? 10_000 : false),
    })),
  });

/** GET /posts/:id/attempts: the publish attempts with their event history. */
export const useAttempts = (id: string | null | undefined) =>
  useQuery({
    queryKey: pk.attempts(id ?? ''),
    enabled: !!id,
    queryFn: async () => (await api<{ items: PublishAttemptView[] }>(`/posts/${id}/attempts`)).data.items,
  });

/** Live: every post or account change in the workspace refreshes every publishing query (and the dashboard tiles). */
export const usePublishingLive = () => useLive('workspace', [[...pk.all], ['dashboard']], ['post.updated', 'account.updated']);

// ───────── mutations ─────────
function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: pk.all });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

/** DELETE /social-accounts/:id: tokens are wiped, status becomes disconnected. */
export function useDisconnect() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (id: string) => (await api<SocialAccountView>(`/social-accounts/${id}`, { method: 'DELETE' })).data,
    onSuccess: () => done(),
  });
}

/** POST /social-accounts/:id/refresh ("Check connection"). Failure → needs_reconnect with a reason. */
export function useCheckConnection() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (id: string) => (await api<SocialAccountView>(`/social-accounts/${id}/refresh`, { method: 'POST' })).data,
    onSuccess: () => done(),
  });
}

/** POST /versions/:id/posts. 409 APPROVAL_REQUIRED unless this exact version is approved. */
export function useCreatePosts(versionId: string) {
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (targets: PostTarget[]) => (await api<{ items: PostView[] }>(`/versions/${versionId}/posts`, { method: 'POST', body: { targets } })).data.items,
    onSuccess: () => done(),
  });
}

/** PATCH /posts/:id, POST /posts/:id/retry, POST /posts/:id/publish-now, DELETE /posts/:id, POST /posts/:id/unpublish. */
export function usePostAction() {
  const qc = useQueryClient();
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (a: { id: string; action: 'update'; body: UpdatePost } | { id: string; action: 'retry' | 'publish-now' | 'cancel' } | { id: string; action: 'unpublish'; mode: 'delete' | 'mark' }) => {
      if (a.action === 'update') return (await api<PostView>(`/posts/${a.id}`, { method: 'PATCH', body: a.body })).data;
      if (a.action === 'unpublish') return (await api<PostView>(`/posts/${a.id}/unpublish`, { method: 'POST', body: { mode: a.mode } })).data;
      if (a.action === 'cancel') return (await api<PostView>(`/posts/${a.id}`, { method: 'DELETE' })).data;
      return (await api<PostView>(`/posts/${a.id}/${a.action}`, { method: 'POST' })).data;
    },
    onSuccess: (p) => {
      qc.setQueryData(pk.post(p.id), p);
      done();
    },
  });
}

// ───────── status ─────────
/** Moving on the platform right now. */
export const IN_FLIGHT: PostStatus[] = ['queued', 'uploading', 'processing'];
/** A person should look at it. */
export const ATTENTION: PostStatus[] = ['held', 'needs_decision', 'failed'];

export const POST_LABEL: Record<PostStatus, string> = {
  scheduled: 'Scheduled', queued: 'Queued', uploading: 'Uploading', processing: 'Processing', published: 'Published',
  failed: 'Failed', held: 'Held', needs_decision: 'Needs a decision', cancelled: 'Cancelled', removed: 'Taken down',
};
export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent';
export const POST_TONE: Record<PostStatus, Tone> = {
  scheduled: 'info', queued: 'accent', uploading: 'accent', processing: 'accent', published: 'ok',
  failed: 'bad', held: 'warn', needs_decision: 'warn', cancelled: 'neutral', removed: 'neutral',
};
/** What each action needs (the server has the last word and answers 409 otherwise). */
export const canRetry = (p: PostView) => ['failed', 'held', 'needs_decision'].includes(p.status);
export const canPublishNow = (p: PostView) => ['scheduled', 'held', 'needs_decision'].includes(p.status);
export const canCancel = (p: PostView) => ['scheduled', 'queued', 'held', 'needs_decision', 'failed'].includes(p.status);
export const canReschedule = (p: PostView) => p.editable && p.status !== 'published' && p.status !== 'cancelled' && p.status !== 'removed';

/** A connected account that can publish now (expiring still works until it expires). */
export const usable = (a: SocialAccountView) => a.status === 'connected' || a.status === 'expiring';
/** A post that blocks another one for the same version and account (409 CONFLICT). */
export const isLive = (p: PostView) => p.status !== 'cancelled' && p.status !== 'failed';

/** Where the OAuth connect flow starts (a navigation, not fetch). The callback comes back to `returnTo`. */
export const connectUrl = (platform: SocialPlatform, clientId: string, returnTo: string) =>
  `/api/v1/social-accounts/connect/${platform}?${new URLSearchParams({ clientId, returnTo })}`;

export const platformName = (p: SocialPlatform | string) => PLATFORM_RULES[p as SocialPlatform]?.name ?? p;

/** The moment that places a post on the calendar: when it went live, else when it is planned, else when it was made. */
export const postWhen = (p: PostView) => p.publishedAt ?? p.publishAt ?? p.createdAt;

/** ApiError 409 APPROVAL_REQUIRED? */
export const isApprovalRequired = (e: unknown) => e instanceof ApiError && e.code === 'APPROVAL_REQUIRED';

// ───────── time zones ─────────
// Every time on these pages is shown in the client's timezone (FR-CAL-01) with the zone named, whatever the browser's is.
const pad = (n: number) => String(n).padStart(2, '0');
const dtf = new Map<string, Intl.DateTimeFormat>();
function partsFmt(tz: string) {
  let f = dtf.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    dtf.set(tz, f);
  }
  return f;
}
export const safeTz = (tz: string | null | undefined) => {
  if (!tz) return 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return 'UTC'; }
};

/** Wall-clock parts of an instant in a zone. */
export function zoned(d: Date | string | number, tz: string) {
  const o: Record<string, number> = {};
  for (const p of partsFmt(safeTz(tz)).formatToParts(new Date(d))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return { y: o.year, m: o.month, d: o.day, h: o.hour === 24 ? 0 : o.hour, mi: o.minute, s: o.second };
}
/** "2026-11-26" for an instant in a zone. */
export const dayKey = (d: Date | string | number, tz: string) => { const z = zoned(d, tz); return `${z.y}-${pad(z.m)}-${pad(z.d)}`; };
/** "18:30" for an instant in a zone. */
export const timeKey = (d: Date | string | number, tz: string) => { const z = zoned(d, tz); return `${pad(z.h)}:${pad(z.mi)}`; };

/** The instant at which the wall clock in `tz` reads `day` ("YYYY-MM-DD") `time` ("HH:mm"). DST-safe for real times. */
export function fromZoned(day: string, time: string, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, m - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const z = zoned(t, tz);
    const seen = Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi);
    if (seen === want) break;
    t += want - seen;
  }
  return new Date(t);
}

/** Short zone name at an instant: "IST", "GMT+5:30", "UTC". */
export function zoneAbbr(tz: string, at: Date | string | number = Date.now()) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: safeTz(tz), timeZoneName: 'short' }).formatToParts(new Date(at)).find((p) => p.type === 'timeZoneName')?.value ?? tz;
  } catch { return tz; }
}
/** "Asia/Kolkata (GMT+5:30)". */
export const zoneLabel = (tz: string, at?: Date | string | number) => {
  const a = zoneAbbr(tz, at);
  return a === tz ? tz : `${tz.replace(/_/g, ' ')} (${a})`;
};

/** "Nov 26, 2026, 6:30 PM IST" in the client's zone. */
export const fmtTz = (iso: string, tz: string, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }) =>
  `${new Date(iso).toLocaleString([], { ...opts, timeZone: safeTz(tz) })} ${zoneAbbr(tz, iso)}`;
/** "6:30 PM" in the client's zone (no zone name). */
export const fmtTimeTz = (iso: string, tz: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: safeTz(tz) });

/** Adds days to a "YYYY-MM-DD" key (calendar arithmetic, no zones involved). */
export function addDays(day: string, n: number) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
/** 0 = Monday … 6 = Sunday for a day key. */
export const weekdayMon = (day: string) => { const [y, m, d] = day.split('-').map(Number); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; };
