'use client';
// FR-NIC-02 niche lock: a client can lock its niche. Runs for that client then skip Niche Discovery and write their
// research and script for the locked niche. Stored on the client (PATCH with If-Match), shared by the client page and
// Niche Discovery through the same ['client', id] query.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Client } from './api';

export type NicheLock = { title: string; audience: string };

export const useClient = (clientId: string | null | undefined) =>
  useQuery({ queryKey: ['client', clientId], enabled: !!clientId, queryFn: () => api<Client>(`/clients/${clientId}`) });

/** Lock (a niche) or unlock (null). */
export function useNicheLock(clientId: string | null | undefined) {
  const qc = useQueryClient();
  const client = useClient(clientId);
  const set = useMutation({
    mutationFn: (lockedNiche: NicheLock | null) =>
      api<Client>(`/clients/${clientId}`, { method: 'PATCH', ifMatch: client.data?.etag, body: { lockedNiche } }),
    onSuccess: (r) => {
      qc.setQueryData(['client', clientId], r);
      void qc.invalidateQueries({ queryKey: ['clients'] });
    },
  });
  return { client, lock: client.data?.data.lockedNiche ?? null, set };
}
