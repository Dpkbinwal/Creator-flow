'use client';
// Data layer for client approval on the team side (Phase 6: FR-APR-01..06). Every screen that shows an approval
// (the queue, the Video Studio, the run page, the sidebar count) reads these cached queries, and the workspace's
// `approval.updated` events invalidate them, so a client's decision shows up everywhere at once.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApprovalPage, type ApprovalStatus, type ApprovalView, type ReviewCommentView, type ReviewLinkView, type SendForReviewBody, type SendForReviewResult } from './api';
import { useLive } from './live';

export type ApprovalFilter = 'open' | 'pending' | 'changes_requested' | 'approved' | 'void' | 'all';

// ───────── query keys ─────────
export const ak = {
  all: ['approvals'] as const,
  list: (status: ApprovalFilter, projectId?: string | null) => ['approvals', 'list', status, projectId ?? null] as const,
  queue: (status: ApprovalFilter, q: string) => ['approvals', 'queue', status, q] as const,
  counts: ['approvals', 'counts'] as const,
  detail: (id: string) => ['approvals', 'detail', id] as const,
};

// ───────── queries ─────────
/** GET /approvals?status=&projectId= (sorted by due date, soonest first, then newest): one project's approvals. */
export const useApprovals = (status: ApprovalFilter = 'open', projectId?: string | null, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: ak.list(status, projectId),
    enabled: opts.enabled !== false,
    queryFn: async () => {
      const qs = new URLSearchParams({ status, limit: '200' });
      if (projectId) qs.set('projectId', projectId);
      return (await api<ApprovalPage>(`/approvals?${qs}`)).data.items;
    },
    placeholderData: (prev) => prev,
  });

/** FR-APR-06: the workspace review queue, 30 at a time (GET /approvals?status=&q=&cursor=), with the counts. */
export const useApprovalQueue = (status: ApprovalFilter, q: string) =>
  useInfiniteQuery({
    queryKey: ak.queue(status, q),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams({ status, limit: '30' });
      if (q) qs.set('q', q);
      if (pageParam) qs.set('cursor', pageParam);
      return (await api<ApprovalPage>(`/approvals?${qs}`)).data;
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: (prev) => prev,
  });

/** Counts only (the sidebar badge): one tiny page; the counts cover the whole workspace. */
export const useApprovalCounts = (opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: ak.counts,
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<ApprovalPage>('/approvals?status=open&limit=1')).data.counts,
  });

/** GET /approvals/:id, with the threaded comments. */
export const useApproval = (id: string | null | undefined) =>
  useQuery({
    queryKey: ak.detail(id ?? ''),
    enabled: !!id,
    queryFn: async () => (await api<ApprovalView>(`/approvals/${id}`)).data,
  });

/** Live: any approval change in the workspace (a client comments, decides, opens a link) refreshes every approval query. */
export const useApprovalsLive = () => useLive('workspace', [[...ak.all]], ['approval.updated']);

// ───────── mutations ─────────
function useInvalidateApprovals() {
  const qc = useQueryClient();
  return (extra?: () => void) => {
    qc.invalidateQueries({ queryKey: ak.all });
    extra?.();
  };
}

/** POST /versions/:versionId/approvals. The result carries the review URL, shown once. */
export function useSendForReview() {
  const qc = useQueryClient();
  const done = useInvalidateApprovals();
  return useMutation({
    mutationFn: async (a: { versionId: string; body: SendForReviewBody }) =>
      (await api<SendForReviewResult>(`/versions/${a.versionId}/approvals`, { method: 'POST', body: a.body })).data,
    onSuccess: (r) => {
      qc.setQueryData(ak.detail(r.approval.id), (prev: ApprovalView | undefined) => ({ ...r.approval, comments: r.approval.comments ?? prev?.comments }));
      done(() => {
        qc.invalidateQueries({ queryKey: ['runs'] });
        if (r.approval.runId) qc.invalidateQueries({ queryKey: ['run', r.approval.runId] });
      });
    },
  });
}

/** DELETE /review-links/:id: the link stops working at once. */
export function useRevokeLink() {
  const done = useInvalidateApprovals();
  return useMutation({
    mutationFn: async (linkId: string) => (await api<ReviewLinkView>(`/review-links/${linkId}`, { method: 'DELETE' })).data,
    onSuccess: () => done(),
  });
}

/** POST /approvals/:id/comments: a team reply or a note pinned to a time. */
export function useTeamComment(approvalId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { atMs: number; body: string; parentId?: string }) =>
      (await api<ReviewCommentView>(`/approvals/${approvalId}/comments`, { method: 'POST', body })).data,
    onSuccess: (c) => {
      qc.setQueryData(ak.detail(approvalId), (prev: ApprovalView | undefined) => prev && ({ ...prev, comments: [...(prev.comments ?? []).filter((x) => x.id !== c.id), c] }));
      qc.invalidateQueries({ queryKey: ak.all });
    },
  });
}

/** POST /approvals/:id/comments/:commentId/resolve. */
export function useResolveComment(approvalId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (commentId: string) => (await api<ReviewCommentView>(`/approvals/${approvalId}/comments/${commentId}/resolve`, { method: 'POST' })).data,
    onSuccess: (c) => {
      qc.setQueryData(ak.detail(approvalId), (prev: ApprovalView | undefined) => prev && ({ ...prev, comments: (prev.comments ?? []).map((x) => (x.id === c.id ? c : x)) }));
      qc.invalidateQueries({ queryKey: ak.all });
    },
  });
}

// ───────── helpers ─────────
/** The newest moment the client opened any of the approval's links. */
export const lastViewed = (a: Pick<ApprovalView, 'links'>) =>
  a.links.map((l) => l.lastUsedAt).filter((x): x is string => !!x).sort().pop() ?? null;
/** When the newest link was sent. */
export const lastSent = (a: Pick<ApprovalView, 'links'>) => a.links.map((l) => l.createdAt).sort().pop() ?? null;
export const activeLinks = (a: Pick<ApprovalView, 'links'>) => a.links.filter((l) => l.status === 'active');
export const isOpenStatus = (s: ApprovalStatus) => s === 'pending' || s === 'changes_requested';
