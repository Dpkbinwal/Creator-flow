'use client';
// docs/34 Phase 4: the data layer for video styles and credits. The wallet refreshes on `billing.updated` (a pack paid
// in another tab) and whenever a run starts or ends (its hold and spends move the balance).
import type { CheckoutResult, CreditLedgerPage, CreditPackDef, CreditWalletView, QualityTier, StyleEstimateView, StylesCatalogView, VideoStyleId } from '@cf/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useLive } from './live';

export const ck = {
  all: ['credits'] as const,
  wallet: ['credits', 'wallet'] as const,
  ledger: ['credits', 'ledger'] as const,
  styles: ['credits', 'styles'] as const,
  estimate: (q: EstimateQuery) => ['credits', 'estimate', q.style, q.tier, q.durationS, q.heroSeconds ?? null] as const,
};

export interface EstimateQuery { style: VideoStyleId; tier: QualityTier; durationS: number; heroSeconds?: number | null }

export const useWallet = () => useQuery({ queryKey: ck.wallet, queryFn: async () => (await api<CreditWalletView>('/credits/wallet')).data, staleTime: 15_000 });
export const useLedger = () => useQuery({ queryKey: ck.ledger, queryFn: async () => (await api<CreditLedgerPage>('/credits/ledger?limit=25')).data });
export const usePacks = () => useQuery({ queryKey: ['credits', 'packs'] as const, queryFn: async () => (await api<{ packs: CreditPackDef[] }>('/credits/packs')).data.packs, staleTime: 3_600_000 });
export const useStyleCatalog = () => useQuery({ queryKey: ck.styles, queryFn: async () => (await api<StylesCatalogView>('/styles')).data, staleTime: 300_000 });

/** GET /credits/estimate: what a styled video would cost before it starts. Off when no style is chosen. */
export function useStyleEstimate(q: EstimateQuery | null) {
  return useQuery({
    queryKey: q ? ck.estimate(q) : ['credits', 'estimate', 'none'],
    enabled: !!q,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const p = new URLSearchParams({ style: q!.style, tier: q!.tier, durationS: String(Math.min(600, Math.max(5, Math.round(q!.durationS)))) });
      if (q!.heroSeconds !== null && q!.heroSeconds !== undefined) p.set('heroSeconds', String(q!.heroSeconds));
      return (await api<StyleEstimateView>(`/credits/estimate?${p}`)).data;
    },
  });
}

/** Buys a pack: the same checkout as a plan; the browser goes to the payment page and comes back to Billing. */
export function useBuyPack() {
  return useMutation({
    mutationFn: async (packId: string) => (await api<CheckoutResult>(`/credits/packs/${packId}/checkout`, { method: 'POST', body: {} })).data,
    onSuccess: (r) => { window.location.assign(r.url); },
  });
}

export const useCreditsLive = () => useLive('workspace', [[...ck.all]], ['billing.updated', 'run.status']);

export const fmtCredits = (n: number) => n.toLocaleString('en-US');
/** 1 credit = $0.01 retail. */
export const creditsUsd = (n: number) => `$${(n / 100).toFixed(n % 100 === 0 ? 0 : 2)}`;
