'use client';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmHost } from '../components/confirm';
import { UpgradeDialogHost } from '../components/upgrade';
import { CreditsNeededHost } from '../components/credits';
import { ApiError } from '../lib/api';

/**
 * Tenancy errors change what the whole shell shows (ADR-010): a workspace suspended or left mid-session re-reads /me so
 * the shell swaps to the right screen; a plan limit opens the upgrade dialog wherever it was hit.
 */
const SHELL_CODES = new Set(['WORKSPACE_SUSPENDED', 'NO_WORKSPACE']);

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => {
    const onError = (e: unknown) => {
      if (!(e instanceof ApiError)) return;
      if (SHELL_CODES.has(e.code)) void client.invalidateQueries({ queryKey: ['me'] });
      if (e.code === 'PLAN_LIMIT') window.dispatchEvent(new CustomEvent('cf:plan-limit', { detail: { message: e.message, details: e.details } }));
      // docs/34: a paid style tier with too few credits opens the top-up dialog.
      if (e.code === 'CREDITS_NEEDED') window.dispatchEvent(new CustomEvent('cf:credits-needed', { detail: { message: e.message, details: e.details } }));
    };
    const client: QueryClient = new QueryClient({
      defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
      queryCache: new QueryCache({ onError }),
      mutationCache: new MutationCache({ onError }),
    });
    return client;
  });
  return (
    <QueryClientProvider client={client}>
      {children}
      <ConfirmHost />
      <UpgradeDialogHost />
      <CreditsNeededHost />
    </QueryClientProvider>
  );
}
