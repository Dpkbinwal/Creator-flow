'use client';
// Videos inside a project (docs/23): list, detail, create, edit, cancel. A project holds many videos; each one
// has its own script, storyboard, voice, renders, approval and posts (see lib/video-scope for the content pages).
import type { CreateVideoBody, UpdateVideoBody, VideoDetail, VideoStatus, VideosView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export const vk = {
  list: (projectId: string) => ['videos', projectId] as const,
  one: (videoId: string) => ['video', videoId] as const,
};

export const useVideos = (projectId: string, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: vk.list(projectId),
    enabled: opts.enabled !== false && !!projectId,
    queryFn: async () => (await api<VideosView>(`/projects/${projectId}/videos`)).data,
    // A video that is being produced changes status on its own; keep the list fresh while one is.
    refetchInterval: (q) => (q.state.data?.items.some((v) => v.status === 'producing') ? 15_000 : false),
  });

export const useVideoDetail = (videoId: string | null | undefined) =>
  useQuery({
    queryKey: vk.one(videoId ?? ''),
    enabled: !!videoId,
    queryFn: () => api<VideoDetail>(`/videos/${videoId}`),
    refetchInterval: (q) => (q.state.data?.data.status === 'producing' ? 15_000 : false),
  });

export function useCreateVideo(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateVideoBody) => (await api<VideoDetail>(`/projects/${projectId}/videos`, { method: 'POST', body })).data,
    onSuccess: (v) => {
      qc.setQueryData(vk.one(v.id), { data: v, etag: `"v${v.version}"` });
      qc.invalidateQueries({ queryKey: vk.list(projectId) });
    },
  });
}

export function useUpdateVideo(videoId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ body, version }: { body: UpdateVideoBody; version: number }) =>
      (await api<VideoDetail>(`/videos/${videoId}`, { method: 'PATCH', body, ifMatch: `"v${version}"` })).data,
    onSuccess: (v) => {
      qc.setQueryData(vk.one(videoId), { data: v, etag: `"v${v.version}"` });
      qc.invalidateQueries({ queryKey: vk.list(projectId) });
      qc.invalidateQueries({ queryKey: ['content', `v:${videoId}`] });
    },
  });
}

export function useCancelVideo(videoId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api<VideoDetail>(`/videos/${videoId}/cancel`, { method: 'POST' })).data,
    onSuccess: (v) => {
      qc.setQueryData(vk.one(videoId), { data: v, etag: `"v${v.version}"` });
      qc.invalidateQueries({ queryKey: vk.list(projectId) });
    },
  });
}

/**
 * Withdraw a video from client review and cancel it in one step: the server stops its run, closes its open
 * approvals (review links stop working) and cancels its unpublished posts. Everything it made stays.
 */
export function useWithdrawVideo(videoId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api<{ id: string; status: VideoStatus; statusReason: string | null }>(`/videos/${videoId}/withdraw`, { method: 'POST' })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: vk.one(videoId) });
      qc.invalidateQueries({ queryKey: vk.list(projectId) });
      qc.invalidateQueries({ queryKey: ['approvals'] });
      qc.invalidateQueries({ queryKey: ['runs'] });
      qc.invalidateQueries({ queryKey: ['run'] });
    },
  });
}

/** Words and colours for a video's status (the badge, the board columns and the filters agree). */
export const VIDEO_STATUS: Record<VideoStatus, { label: string; tone: 'neutral' | 'accent' | 'ok' | 'warn' | 'bad'; note: string }> = {
  planned: { label: 'Planned', tone: 'neutral', note: 'Not started yet' },
  producing: { label: 'Producing', tone: 'accent', note: 'A run is making it' },
  in_review: { label: 'In review', tone: 'warn', note: 'Waiting for approval' },
  late: { label: 'Late', tone: 'bad', note: 'Missed its slot: post late or skip' },
  approved: { label: 'Approved', tone: 'ok', note: 'Ready to schedule' },
  scheduled: { label: 'Scheduled', tone: 'accent', note: 'Booked to post' },
  published: { label: 'Published', tone: 'ok', note: 'Live on its platforms' },
  failed: { label: 'Failed', tone: 'bad', note: 'The run or a post failed' },
  skipped: { label: 'Skipped', tone: 'neutral', note: 'Kept for later use' },
  cancelled: { label: 'Cancelled', tone: 'neutral', note: 'Will not be made' },
};
