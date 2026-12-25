'use client';
// Trend and competitor radar (docs/38 §3.6): rising topics and the competitor watch per client, "Make our take".
import type { AddCompetitorBody, CompetitorView, RadarTakeBody, RadarTakeResult, RadarView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export const rk = { one: (clientId: string) => ['radar', clientId] as const };

export const useRadar = (clientId: string | null) =>
  useQuery({
    queryKey: rk.one(clientId ?? 'none'),
    queryFn: async () => (await api<RadarView>(`/clients/${clientId}/radar`)).data,
    enabled: !!clientId,
  });

export function useRadarActions(clientId: string) {
  const qc = useQueryClient();
  const putCompetitor = (c: CompetitorView) =>
    qc.setQueryData<RadarView>(rk.one(clientId), (v) => {
      if (!v) return v;
      const has = v.competitors.some((x) => x.id === c.id);
      const competitors = has ? v.competitors.map((x) => (x.id === c.id ? c : x)) : [...v.competitors, c];
      return { ...v, competitors, simulated: competitors.some((x) => x.simulated) };
    });
  return {
    add: useMutation({
      mutationFn: async (body: AddCompetitorBody) => (await api<CompetitorView>(`/clients/${clientId}/competitors`, { method: 'POST', body })).data,
      onSuccess: putCompetitor,
    }),
    refresh: useMutation({
      mutationFn: async (id: string) => (await api<CompetitorView>(`/competitors/${id}/refresh`, { method: 'POST' })).data,
      onSuccess: putCompetitor,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => { await api(`/competitors/${id}`, { method: 'DELETE' }); return id; },
      onSuccess: (id) => qc.setQueryData<RadarView>(rk.one(clientId), (v) => (v ? { ...v, competitors: v.competitors.filter((c) => c.id !== id) } : v)),
    }),
    take: useMutation({
      mutationFn: async (body: RadarTakeBody) => (await api<RadarTakeResult>('/radar/take', { method: 'POST', body })).data,
      onSuccess: (r, body) =>
        qc.setQueryData<RadarView>(rk.one(clientId), (v) => {
          if (!v) return v;
          return {
            ...v,
            topics: v.topics.map((t) => (t.id === body.opportunityId ? { ...t, takenIdeaId: r.ideaId } : t)),
            competitors: v.competitors.map((c) => ({
              ...c,
              best: c.best && c.best.id === body.competitorPostId ? { ...c.best, takenIdeaId: r.ideaId } : c.best,
              outliers: c.outliers.map((o) => (o.id === body.competitorPostId ? { ...o, takenIdeaId: r.ideaId } : o)),
            })),
          };
        }),
    }),
  };
}

/** SVG polyline points for a sparkline (oldest first), padded so the stroke never clips. */
export function sparkPoints(values: number[], width = 84, height = 28, pad = 3): string {
  if (!values.length) return '';
  const max = Math.max(...values);
  const min = Math.min(...values);
  const step = values.length > 1 ? (width - pad * 2) / (values.length - 1) : 0;
  return values.map((v, i) => `${(pad + i * step).toFixed(1)},${(height - pad - ((v - min) / (max - min || 1)) * (height - pad * 2)).toFixed(1)}`).join(' ');
}

/** "+240%", "New", or "+0%". */
export const fmtUp = (pct: number | null) => (pct === null ? 'New' : `+${pct}%`);

/** 12,345 → "12.3K". */
export function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}K`;
  return String(n);
}

/** 3.42 → "3.4×". */
export const fmtLift = (r: number | null) => (r === null ? '—' : `${r.toFixed(1)}×`);
