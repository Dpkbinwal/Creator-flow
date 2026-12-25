'use client';
// docs/38 §3.2 Clip finder: one long video → ranked moments → 9:16 shorts (each a video in a project).
// Sources are processed by background jobs, so a source (and the shorts being made from it) is polled while busy.
import { CLIP_SOURCE_BUSY, type CaptionStyle, type ClipSourceDetail, type ClipSourceSummary, type ReframeMode } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, getCsrf } from './api';

export const ck = {
  list: ['clips', 'sources'] as const,
  one: (id: string) => ['clips', 'source', id] as const,
};

/** Something on the source is still running (transcript, ranking, or shorts being made). */
export const clipBusy = (s: Pick<ClipSourceDetail, 'status' | 'candidates'> | undefined) =>
  !!s && (CLIP_SOURCE_BUSY.includes(s.status) || s.candidates.some((c) => c.makeStatus === 'queued' || c.makeStatus === 'making'));

export const useClipSources = () =>
  useQuery({
    queryKey: ck.list,
    queryFn: async () => (await api<{ items: ClipSourceSummary[] }>('/clips/sources?limit=20')).data,
    refetchInterval: (q) => (q.state.data?.items.some((s) => CLIP_SOURCE_BUSY.includes(s.status)) ? 4000 : false),
  });

export const useClipSource = (id: string | null | undefined) =>
  useQuery({
    queryKey: ck.one(id ?? ''),
    enabled: !!id,
    queryFn: async () => (await api<ClipSourceDetail>(`/clips/sources/${id}`)).data,
    refetchInterval: (q) => (clipBusy(q.state.data) ? 2000 : false),
  });

function useSourceMutation<V>(fn: (v: V) => Promise<ClipSourceDetail>, scope?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    // Saves of the same thing run one after another, so the last click wins.
    ...(scope ? { scope: { id: scope } } : {}),
    onSuccess: (s) => {
      qc.setQueryData(ck.one(s.id), s);
      qc.invalidateQueries({ queryKey: ck.list });
    },
  });
}

export const useCreateClipSource = () =>
  useSourceMutation(async (body: { assetId?: string; url?: string; title?: string; projectId?: string }) => (await api<ClipSourceDetail>('/clips/sources', { method: 'POST', body })).data);

export const useClipSelection = (id: string) =>
  useSourceMutation(async (candidateIds: string[]) => (await api<ClipSourceDetail>(`/clips/sources/${id}/selection`, { method: 'PUT', body: { candidateIds } })).data, `clip-selection-${id}`);

export const useMakeClips = (id: string) =>
  useSourceMutation(async (body: { candidateIds: string[]; projectId: string; reframe: ReframeMode; captionStyle: CaptionStyle | 'none' }) =>
    (await api<ClipSourceDetail>(`/clips/sources/${id}/make`, { method: 'POST', body })).data);

export const useRetryClipSource = (id: string) =>
  useSourceMutation(async () => (await api<ClipSourceDetail>(`/clips/sources/${id}/retry`, { method: 'POST' })).data);

export function useDeleteClipSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => { await api(`/clips/sources/${id}`, { method: 'DELETE' }); return id; },
    onSuccess: (id) => {
      qc.removeQueries({ queryKey: ck.one(id) });
      qc.invalidateQueries({ queryKey: ck.list });
    },
  });
}

/**
 * Streams a video file to POST /media/uploads with progress (XMLHttpRequest: fetch has no upload progress).
 * Resolves with the new media asset's id. `signal` cancels it.
 */
export function uploadVideo(file: File, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const mime = file.type === 'video/quicktime' || /\.mov$/i.test(file.name) ? 'video/quicktime' : 'video/mp4';
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/v1/media/uploads?${new URLSearchParams({ filename: file.name.slice(0, 200) })}`);
    xhr.setRequestHeader('Content-Type', mime);
    xhr.setRequestHeader('Accept', 'application/json');
    const csrf = getCsrf();
    if (csrf) xhr.setRequestHeader('X-CSRF-Token', csrf);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body: { id?: string; error?: { code?: string; message?: string } } | null = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body?.id) resolve(body.id);
      else reject(new ApiError(xhr.status, (body?.error?.code ?? 'INTERNAL') as never, xhr.status === 401 ? 'Your session expired. Sign in again, then retry.' : body?.error?.message ?? `Upload failed (${xhr.status || 'no response'}).`));
    };
    xhr.onerror = () => reject(new Error('Network error: the upload did not reach the server.'));
    xhr.onabort = () => reject(new Error('Upload cancelled.'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

/** 754 000 ms → "12:34"; over an hour → "1:02:03". */
export function fmtTime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** 3 492 000 ms → "58 min 12 s". */
export function fmtLength(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min ${s % 60} s`;
}
