'use client';
// Engagement inbox (docs/38 §3.8): every comment on every published post, sorted by what it needs, with a reply draft
// in the brand's voice that a person edits and sends; hide; send to the client as a lead.
import type { CommentIntent, CommentStatus, CommentView, InboxRefreshResult, InboxSettingsView, InboxView } from '@cf/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { api } from './api';

export interface InboxFilter { clientId: string | null; intent: CommentIntent | null; status: CommentStatus | null }

export const ik = {
  all: ['inbox'] as const,
  list: (f: InboxFilter) => ['inbox', 'list', f.clientId ?? 'all', f.intent ?? 'all', f.status ?? 'visible'] as const,
  count: ['inbox', 'count'] as const,
  settings: ['inbox', 'settings'] as const,
};

const qs = (f: InboxFilter, limit = 100) => {
  const p = new URLSearchParams({ limit: String(limit) });
  if (f.clientId) p.set('clientId', f.clientId);
  if (f.intent) p.set('intent', f.intent);
  if (f.status) p.set('status', f.status);
  return p.toString();
};

/** The list for one filter, 50 at a time; new comments arrive every 15 minutes, so a quiet poll keeps it fresh. */
export const useInbox = (f: InboxFilter) =>
  useInfiniteQuery({
    queryKey: ik.list(f),
    queryFn: async ({ pageParam }) => (await api<InboxView>(`/inbox?${qs(f, 50)}${pageParam ? `&cursor=${pageParam}` : ''}`)).data,
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });

type Pages = InfiniteData<InboxView, string | null>;
const patchPages = (c: CommentView) => (d: Pages | undefined): Pages | undefined =>
  d ? { ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.map((x) => (x.id === c.id ? c : x)) })) } : d;

/** Sidebar count: comments still waiting for a person (0 while the inbox is off). */
export const useInboxCount = (opts: { enabled: boolean }) =>
  useQuery({
    queryKey: ik.count,
    queryFn: async () => (await api<InboxView>('/inbox?limit=1')).data.needReply,
    refetchInterval: 120_000,
    enabled: opts.enabled,
    retry: false,
  });

export const useInboxSettings = (enabled = true) =>
  useQuery({ queryKey: ik.settings, queryFn: async () => (await api<InboxSettingsView>('/inbox/settings')).data, enabled });

export function useInboxActions() {
  const qc = useQueryClient();
  /** Puts the changed comment into every cached list at once, then refetches the counts in the background. */
  const put = (c: CommentView) => {
    qc.setQueriesData<Pages>({ queryKey: ['inbox', 'list'] }, patchPages(c));
    void qc.invalidateQueries({ queryKey: ik.all });
  };
  const refreshAll = () => qc.invalidateQueries({ queryKey: ik.all });
  return {
    saveDraft: useMutation({
      mutationFn: async (v: { id: string; replyDraft: string }) => (await api<CommentView>(`/comments/${v.id}`, { method: 'PATCH', body: { replyDraft: v.replyDraft } })).data,
      onSuccess: (c) => qc.setQueriesData<Pages>({ queryKey: ['inbox', 'list'] }, patchPages(c)),
    }),
    reply: useMutation({ mutationFn: async (v: { id: string; text: string }) => (await api<CommentView>(`/comments/${v.id}/reply`, { method: 'POST', body: { text: v.text } })).data, onSuccess: put }),
    hide: useMutation({ mutationFn: async (id: string) => (await api<CommentView>(`/comments/${id}/hide`, { method: 'POST' })).data, onSuccess: put }),
    dismiss: useMutation({ mutationFn: async (id: string) => (await api<CommentView>(`/comments/${id}/dismiss`, { method: 'POST' })).data, onSuccess: put }),
    lead: useMutation({ mutationFn: async (id: string) => (await api<CommentView>(`/comments/${id}/lead`, { method: 'POST' })).data, onSuccess: put }),
    refresh: useMutation({
      mutationFn: async (clientId: string | null) => (await api<InboxRefreshResult>('/inbox/refresh', { method: 'POST', body: clientId ? { clientId } : {} })).data,
      onSuccess: refreshAll,
    }),
    setEnabled: useMutation({
      mutationFn: async (enabled: boolean) => (await api<InboxSettingsView>('/inbox/settings', { method: 'PUT', body: { enabled } })).data,
      onSuccess: (s) => { qc.setQueryData(ik.settings, s); void refreshAll(); },
    }),
    setClient: useMutation({
      mutationFn: async (v: { clientId: string; enabled: boolean }) => (await api<InboxSettingsView>(`/inbox/settings/clients/${v.clientId}`, { method: 'PUT', body: { enabled: v.enabled } })).data,
      onSuccess: (s) => { qc.setQueryData(ik.settings, s); void refreshAll(); },
    }),
  };
}

/** Theme-aware chip classes per intent (the prototype's tints, from the design tokens so dark mode works). */
export const INTENT_TONE: Record<CommentIntent, string> = {
  lead: 'bg-accent-soft text-accent',
  question: 'bg-info-soft text-info',
  praise: 'bg-ok-soft text-ok',
  needs_care: 'bg-warn-soft text-warn',
  spam: 'bg-surface-3 text-fg-3',
};

/** "R. K." style initials from an author name or handle. */
export function initials(name: string): string {
  const words = name.replace(/^@/, '').split(/[\s._-]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const s = words.slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('');
  return s || '?';
}

/** "12 min", "3 h", "2 d", then a date. */
export function shortAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Words from the brand kit's banned list that appear in a reply (the server refuses them too). */
export const bannedInText = (text: string, banned: string[]) => banned.filter((b) => b.trim() && text.toLowerCase().includes(b.trim().toLowerCase()));
