'use client';
// Dub studio (docs/38 §3.4): one approved video → a derived video per language. The Dub tab of a video and the /dub
// overview read and start dubs here; a dub that is still being prepared refreshes on its own.
import type { CreateDubsBody, CreateDubsResult, DubListItem, DubStatus, DubsView, DubView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';

export const dk = {
  video: (videoId: string) => ['dubs', 'video', videoId] as const,
  all: ['dubs', 'all'] as const,
};

/** Still on its way to a run: queued, translating or starting. */
export const preparing = (d: { status: DubStatus }) => d.status === 'queued' || d.status === 'translating' || d.status === 'starting';
/** Its run (voice → render → review) is still going. */
const rendering = (d: DubView) => d.status === 'producing' && !!d.run && ['running', 'waiting', 'paused'].includes(d.run.status) && d.target?.status !== 'in_review';

export const useVideoDubs = (videoId: string | null | undefined) =>
  useQuery({
    queryKey: dk.video(videoId ?? ''),
    enabled: !!videoId,
    queryFn: async () => (await api<DubsView>(`/videos/${videoId}/dubs`)).data,
    refetchInterval: (q) => {
      const items = q.state.data?.items ?? [];
      return items.some(preparing) ? 1500 : items.some(rendering) ? 10_000 : false;
    },
  });

export const useAllDubs = () =>
  useQuery({
    queryKey: dk.all,
    queryFn: async () => (await api<{ items: DubListItem[] }>('/dubs')).data.items,
    refetchInterval: (q) => ((q.state.data ?? []).some(preparing) ? 2000 : (q.state.data ?? []).some(rendering) ? 15_000 : false),
  });

export function useCreateDubs(videoId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateDubsBody) => (await api<CreateDubsResult>(`/videos/${videoId}/dubs`, { method: 'POST', body })).data,
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['dubs'] }); },
  });
}

export function useRetryDub() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await api<DubView>(`/dubs/${id}/retry`, { method: 'POST' })).data,
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['dubs'] }); },
  });
}

export function dubError(e: unknown): string | null {
  if (!e) return null;
  if (e instanceof ApiError) return Object.values(e.fieldErrors())[0] || e.message;
  return e instanceof Error ? e.message : 'Something went wrong.';
}

/** What the person sees for a dub's progress: the job until its run starts, then the derived video's own status. */
export function dubStage(d: DubView): { label: string; tone: 'neutral' | 'info' | 'ok' | 'warn' | 'bad' | 'accent' } {
  if (d.status === 'queued') return { label: 'Queued', tone: 'neutral' };
  if (d.status === 'translating') return { label: 'Translating', tone: 'info' };
  if (d.status === 'starting') return { label: 'Making the video', tone: 'info' };
  if (d.status === 'failed') return { label: 'Failed', tone: 'bad' };
  const v = d.target?.status;
  if (v === 'approved' || v === 'scheduled') return { label: v === 'approved' ? 'Approved' : 'Scheduled', tone: 'ok' };
  if (v === 'published') return { label: 'Published', tone: 'ok' };
  if (v === 'in_review') return { label: 'In client review', tone: 'accent' };
  if (d.run?.status === 'failed') return { label: 'Render failed', tone: 'bad' };
  if (d.run?.status === 'waiting') return { label: 'Needs you', tone: 'warn' };
  return { label: 'Voicing and rendering', tone: 'info' };
}
