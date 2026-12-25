'use client';
// Hook lab (docs/38 §3.7): three openings for one video, scored before posting, then tested; the winner rewrites the
// script's first line. The Hook lab tab of a video reads and changes them here; a running test refreshes on its own.
import type { EditHookVariantBody, HookLabel, HookLabView, HookTestView, PickHookWinnerResult } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';

export const hk = { video: (videoId: string) => ['hooks', videoId] as const };

const running = (t: HookTestView | null | undefined) => t?.status === 'running';

export const useHookLab = (videoId: string | null | undefined) =>
  useQuery({
    queryKey: hk.video(videoId ?? ''),
    enabled: !!videoId,
    queryFn: async () => (await api<HookLabView>(`/videos/${videoId}/hooks`)).data,
    // A simulated test runs on a fast clock (a real minute counts as an hour), so its numbers move every few seconds.
    refetchInterval: (q) => (running(q.state.data?.test) ? (q.state.data?.test?.simulated ? 10_000 : 60_000) : false),
  });

/** Every change returns the whole view; put it straight into the cache. */
function useViewMutation<A>(videoId: string, fn: (a: A) => Promise<HookLabView>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: (v) => { qc.setQueryData(hk.video(videoId), v); } });
}

export const useGenerateHooks = (videoId: string) =>
  useViewMutation(videoId, async (guidance: string | undefined) => (await api<HookLabView>(`/videos/${videoId}/hooks`, { method: 'POST', body: guidance ? { guidance } : {} })).data);

export const useEditHook = (videoId: string) =>
  useViewMutation(videoId, async ({ label, body }: { label: HookLabel; body: EditHookVariantBody }) => (await api<HookLabView>(`/videos/${videoId}/hooks/${label}`, { method: 'PATCH', body })).data);

export const useStartHookTest = (videoId: string) =>
  useViewMutation(videoId, async (autoPick: boolean) => (await api<HookLabView>(`/videos/${videoId}/hooks/test`, { method: 'POST', body: { autoPick } })).data);

export const useAutoPick = (videoId: string) =>
  useViewMutation(videoId, async (autoPick: boolean) => (await api<HookLabView>(`/videos/${videoId}/hooks/test`, { method: 'PATCH', body: { autoPick } })).data);

export function usePickWinner(videoId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (b: { label: HookLabel; rerender: boolean }) => (await api<PickHookWinnerResult>(`/videos/${videoId}/hooks/winner`, { method: 'POST', body: b })).data,
    onSuccess: (r) => {
      qc.setQueryData(hk.video(videoId), r.view);
      // The script has a new version (and a run may have restarted): the other tabs refresh.
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'hooks' });
    },
  });
}

export function hookError(e: unknown): string | null {
  if (!e) return null;
  if (e instanceof ApiError) return Object.values(e.fieldErrors())[0] || e.message;
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const num = (n: number) => n.toLocaleString('en-US');
/** "31 hours in", "45 minutes in". */
export function hoursLabel(h: number): string {
  if (h < 1) return `${Math.max(0, Math.round(h * 60))} minutes in`;
  const n = Math.floor(h);
  return `${n} hour${n === 1 ? '' : 's'} in`;
}
