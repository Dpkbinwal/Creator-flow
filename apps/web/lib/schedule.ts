'use client';
// A project's posting schedule (docs/23 §4.1, ADR-013): slots × weekdays × platforms; the planner creates and runs a
// video ahead of each slot. Also the late-video decision and team approval used on the video page.
import type { ApprovalView, LateDecision, PostingScheduleBody, SchedulePreview, ScheduleView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { vk } from './videos';

export const sk = {
  one: (projectId: string) => ['schedule', projectId] as const,
  preview: (projectId: string, days: number) => ['schedule', projectId, 'preview', days] as const,
};

export const useSchedule = (projectId: string) =>
  useQuery({ queryKey: sk.one(projectId), queryFn: async () => (await api<ScheduleView>(`/projects/${projectId}/schedule`)).data });

export const useSchedulePreview = (projectId: string, days = 7, enabled = true) =>
  useQuery({
    queryKey: sk.preview(projectId, days),
    enabled,
    queryFn: async () => (await api<SchedulePreview>(`/projects/${projectId}/schedule/preview?days=${days}`)).data,
  });

function useRefresh(projectId: string) {
  const qc = useQueryClient();
  return (v?: ScheduleView) => {
    if (v) qc.setQueryData(sk.one(projectId), v);
    qc.invalidateQueries({ queryKey: ['schedule', projectId] });
    qc.invalidateQueries({ queryKey: vk.list(projectId) });
  };
}

export function useSaveSchedule(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: async ({ body, version }: { body: PostingScheduleBody; version: number | null }) =>
      (await api<ScheduleView>(`/projects/${projectId}/schedule`, { method: 'PUT', body, ifMatch: version !== null ? `"v${version}"` : null })).data,
    onSuccess: (v) => refresh(v),
  });
}

export function useScheduleSwitch(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: async (on: boolean) => (await api<ScheduleView>(`/projects/${projectId}/schedule/${on ? 'resume' : 'pause'}`, { method: 'POST' })).data,
    onSuccess: (v) => refresh(v),
  });
}

export function useLateDecision(videoId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (decision: LateDecision) => (await api<{ status: string }>(`/videos/${videoId}/late-decision`, { method: 'POST', body: { decision } })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: vk.one(videoId) });
      qc.invalidateQueries({ queryKey: vk.list(projectId) });
    },
  });
}

/** ADR-013: a team member approves (or asks for changes) without the client portal. */
export function useTeamDecision(projectId: string, videoId?: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ approvalId, decision, comment }: { approvalId: string; decision: 'approve' | 'request_changes'; comment?: string }) =>
      (await api<ApprovalView>(`/approvals/${approvalId}/decision`, { method: 'POST', body: { decision, ...(comment ? { comment } : {}) } })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['approvals'] });
      qc.invalidateQueries({ queryKey: ['runs'] });
      qc.invalidateQueries({ queryKey: vk.list(projectId) });
      if (videoId) qc.invalidateQueries({ queryKey: vk.one(videoId) });
    },
  });
}
