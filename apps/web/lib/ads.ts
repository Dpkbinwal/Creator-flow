'use client';
// Product to ad (docs/38 §3.3): product briefs read from a page, ad variants per angle, kept variants made into videos.
import type { AdVariantView, BriefSummary, BriefView, CreateBriefBody, GenerateVariantsBody, MakeAdsResult } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';

export const ak = {
  list: (clientId?: string) => ['ads', 'briefs', clientId ?? 'all'] as const,
  one: (id: string) => ['ads', 'brief', id] as const,
};

const reading = (b?: { status: string } | null) => b?.status === 'queued' || b?.status === 'reading';

export const useBriefs = (clientId?: string) =>
  useQuery({
    queryKey: ak.list(clientId),
    queryFn: async () => (await api<{ items: BriefSummary[] }>(`/ads/briefs${clientId ? `?clientId=${clientId}` : ''}`)).data.items,
    // A brief being read updates on its own.
    refetchInterval: (q) => ((q.state.data ?? []).some(reading) ? 2000 : false),
  });

export const useBrief = (id: string) =>
  useQuery({
    queryKey: ak.one(id),
    queryFn: async () => (await api<BriefView>(`/ads/briefs/${id}`)).data,
    refetchInterval: (q) => (reading(q.state.data) ? 1500 : false),
  });

function useStore() {
  const qc = useQueryClient();
  return (b: BriefView) => {
    qc.setQueryData(ak.one(b.id), b);
    void qc.invalidateQueries({ queryKey: ['ads', 'briefs'] });
  };
}

export function useCreateBrief() {
  const store = useStore();
  return useMutation({
    mutationFn: async (body: CreateBriefBody) => (await api<BriefView>('/ads/briefs', { method: 'POST', body })).data,
    onSuccess: store,
  });
}

export function useBriefActions(id: string) {
  const qc = useQueryClient();
  const store = useStore();
  const patchVariant = (v: AdVariantView) => qc.setQueryData<BriefView>(ak.one(id), (b) => (b ? { ...b, variants: b.variants.map((x) => (x.id === v.id ? v : x)) } : b));
  return {
    saveClaims: useMutation({ mutationFn: async (claims: string[]) => (await api<BriefView>(`/ads/briefs/${id}`, { method: 'PATCH', body: { claims } })).data, onSuccess: store }),
    reread: useMutation({ mutationFn: async () => (await api<BriefView>(`/ads/briefs/${id}/read`, { method: 'POST' })).data, onSuccess: store }),
    write: useMutation({ mutationFn: async (body: GenerateVariantsBody) => (await api<BriefView>(`/ads/briefs/${id}/variants`, { method: 'POST', body })).data, onSuccess: store }),
    keep: useMutation({
      mutationFn: async ({ variantId, kept }: { variantId: string; kept: boolean }) => (await api<AdVariantView>(`/ads/variants/${variantId}`, { method: 'PATCH', body: { kept } })).data,
      // Optimistic: the card flips at once and flips back if the save fails.
      onMutate: ({ variantId, kept }) => {
        const before = qc.getQueryData<BriefView>(ak.one(id));
        qc.setQueryData<BriefView>(ak.one(id), (b) => (b ? { ...b, variants: b.variants.map((x) => (x.id === variantId ? { ...x, kept } : x)) } : b));
        return { before };
      },
      onError: (_e, _v, ctx) => { if (ctx?.before) qc.setQueryData(ak.one(id), ctx.before); },
      onSuccess: patchVariant,
    }),
    remake: useMutation({ mutationFn: async (variantId: string) => (await api<AdVariantView>(`/ads/variants/${variantId}/remake`, { method: 'POST' })).data, onSuccess: patchVariant }),
    makeKept: useMutation({
      mutationFn: async (projectId: string) => (await api<MakeAdsResult>(`/ads/briefs/${id}/make`, { method: 'POST', body: { projectId } })).data,
      onSuccess: (r) => store(r.brief),
    }),
    remove: useMutation({
      mutationFn: async () => { await api(`/ads/briefs/${id}`, { method: 'DELETE' }); },
      onSuccess: () => { qc.removeQueries({ queryKey: ak.one(id) }); void qc.invalidateQueries({ queryKey: ['ads', 'briefs'] }); },
    }),
  };
}

/** The message to show for a failed call: a field's own message when the server named one. */
export function errorText(e: unknown, field?: string): string | null {
  if (!e) return null;
  if (e instanceof ApiError) return (field && e.fieldErrors()[field]) || Object.values(e.fieldErrors())[0] || e.message;
  return e instanceof Error ? e.message : 'Something went wrong.';
}
