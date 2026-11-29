'use client';
// Admin Panel data (ADR-010): thin TanStack Query wrappers over /api/v1/platform/*. Views live in @cf/shared (platform.ts).
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export type {
  PlatformAuditEntry, PlatformBillingView, PlatformMemberView, PlatformMfaSetup, PlatformMfaStatus, PlatformOverview, PlatformPage,
  PlatformRunView, PlatformUsageRow, PlatformUserDetail, PlatformUserRow, PlatformWorkspaceDetail, PlatformWorkspaceRow, LimitOverrides,
} from '@cf/shared';

/** Query string from an object, dropping empty values. */
export function qs(params: Record<string, string | number | null | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** GET /platform/<path>; cached under ['platform', path] so a mutation can refresh the whole panel at once. */
export function usePlatform<T>(path: string | null, opts: { refetchInterval?: number } = {}) {
  return useQuery({
    queryKey: ['platform', path],
    queryFn: async () => (await api<T>(`/platform${path}`)).data,
    enabled: path !== null,
    placeholderData: keepPreviousData,
    refetchInterval: opts.refetchInterval,
  });
}

/** A platform change; refreshes every Admin Panel query afterwards. */
export function usePlatformAction<B = unknown, R = unknown>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string | ((v: B) => string), body?: (v: B) => unknown) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: B) => (await api<R>(typeof path === 'function' ? path(v) : path, { method, body: body ? body(v) : (v as unknown) ?? undefined })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform'] }),
  });
}

export const fmtUsd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const fmtNum = (n: number) => n.toLocaleString('en-US');
export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const fmtDateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const PLAN_NAME: Record<string, string> = { free: 'Free', starter: 'Starter', creator: 'Creator', agency: 'Agency', enterprise: 'Enterprise' };
