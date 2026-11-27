'use client';
// Data layer for GA: the go-live checklist (admins) and UAT feedback per video (everyone in the workspace).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type LaunchView, type UatFeedbackView } from './api';

export const lk = {
  view: ['launch'] as const,
  uat: (projectId: string) => ['uat', projectId] as const,
};

export const useLaunch = (enabled = true) => useQuery({ queryKey: lk.view, queryFn: async () => (await api<LaunchView>('/launch')).data, enabled });

function useLaunchMutation<V>(fn: (v: V) => Promise<LaunchView>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: (d) => qc.setQueryData(lk.view, d) });
}
export const useSignItem = () =>
  useLaunchMutation(async (v: { key: string; status: 'open' | 'done' | 'waived'; note?: string }) =>
    (await api<LaunchView>(`/launch/items/${v.key}`, { method: 'PUT', body: { status: v.status, ...(v.note ? { note: v.note } : {}) } })).data);
export const useDecide = () => useLaunchMutation(async (note: string) => (await api<LaunchView>('/launch/decision', { method: 'POST', body: { note } })).data);
export const useWithdraw = () => useLaunchMutation(async () => (await api<LaunchView>('/launch/decision', { method: 'DELETE' })).data);

export const useUatFeedback = (projectId: string) =>
  useQuery({ queryKey: lk.uat(projectId), queryFn: async () => (await api<{ items: UatFeedbackView[] }>(`/projects/${projectId}/uat-feedback`)).data.items });
export function useSaveUat(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { usable: boolean; minutes: number; approvalClear: boolean | null; hadErrors: boolean; errors?: string; notes?: string }) =>
      (await api<UatFeedbackView>(`/projects/${projectId}/uat-feedback`, { method: 'PUT', body })).data,
    onSuccess: () => { void qc.invalidateQueries({ queryKey: lk.uat(projectId) }); void qc.invalidateQueries({ queryKey: lk.view }); },
  });
}
