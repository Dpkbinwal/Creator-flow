'use client';
// G5 (docs/22), NFR-PRV-04 client offboarding, on the client page (admins). Two steps, on purpose:
//   1. "Export and remove": the server builds a zip of everything this client owns (records as JSON plus every stored
//      file) and starts the 30-day clock.
//   2. Once the zip is downloaded, "Delete client data" with the client's name typed back removes the client, its
//      projects, videos, runs, posts and files for good. If anything changed after the export, the server makes a
//      fresh export first (409), so the zip always matches what is deleted.
// The request can be cancelled any time before the delete.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError, type ClientOffboardingView } from '../lib/api';
import { fmtBytes } from '../lib/ops';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Button, Card, ErrorBanner, Field, Input } from './ui';

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const fmtDate = (s: string) => new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function ClientOffboardingCard({ clientId, clientName, hasLiveRuns }: { clientId: string; clientName: string; hasLiveRuns: boolean }) {
  const qc = useQueryClient();
  const router = useRouter();
  const key = ['client-offboarding', clientId];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => (await api<{ offboarding: ClientOffboardingView | null }>(`/clients/${clientId}/offboarding`)).data.offboarding,
    // The export runs in the background: poll while it is being made.
    refetchInterval: (query) => (query.state.data?.status === 'exporting' ? 3000 : false),
  });
  const [typed, setTyped] = useState('');
  const set = (v: ClientOffboardingView | null) => qc.setQueryData(key, v);

  const start = useMutation({
    mutationFn: async () => (await api<ClientOffboardingView>(`/clients/${clientId}/offboarding`, { method: 'POST' })).data,
    onSuccess: set,
  });
  const cancel = useMutation({
    mutationFn: async () => { await api(`/clients/${clientId}/offboarding`, { method: 'DELETE' }); },
    onSuccess: () => { setTyped(''); void qc.invalidateQueries({ queryKey: key }); },
  });
  const remove = useMutation({
    mutationFn: async () => (await api<ClientOffboardingView>(`/clients/${clientId}/offboarding/delete`, { method: 'POST', body: { confirmName: typed } })).data,
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['client', clientId] });
      void qc.invalidateQueries({ queryKey: ['clients'] });
      void qc.invalidateQueries({ queryKey: ['projects'] });
      router.push(`/clients?removed=${encodeURIComponent(clientName)}`);
    },
    // 409: something changed after the export; the server is making a fresh one.
    onError: (e) => { if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: key }); },
  });

  const o = q.data;
  const status = o?.status ?? null;
  const open = status === 'exporting' || status === 'ready';
  const begin = async () => {
    if (!(await confirmDialog({
      title: `Export and remove ${clientName}?`,
      body: 'CreatorFlow makes a zip of everything this client owns (records and every video, image and voice file). Nothing is deleted yet: once you have the zip, you delete the data in a second step, within 30 days.',
      confirmLabel: 'Start export', tone: 'warn', icon: 'download',
    }))) return;
    start.mutate();
  };

  return (
    <Card className={cx('p-5', open ? 'border-bad/40' : 'border-bad/20')} data-testid="client-offboarding">
      <h2 className="font-semibold tracking-tight">Remove client and data</h2>
      {q.isLoading ? <p className="mt-1 text-sm text-fg-3">Loading…</p> : !open ? (
        <>
          <p className="mt-1 text-sm text-fg-2">When a client leaves: export everything they own, then delete it for good (GDPR / DPDP). Billing records and the audit log are kept.</p>
          {status === 'failed' && <p className="mt-2 text-sm text-bad">The last export failed{o?.error ? `: ${o.error}` : ''}. Try again.</p>}
          {status === 'cancelled' && <p className="mt-2 text-xs text-fg-3">A previous request was cancelled.</p>}
          {hasLiveRuns && <p className="mt-2 text-xs text-warn">Runs are in progress for this client. You can export now; the delete waits until they finish.</p>}
          <ErrorBanner error={start.error} />
          <Button variant="danger" className="mt-3" onClick={begin} disabled={start.isPending}><Icon name="download" className="h-4 w-4" />{start.isPending ? 'Starting…' : 'Export and remove'}</Button>
        </>
      ) : status === 'exporting' ? (
        <>
          <p role="status" className="mt-2 flex items-center gap-2 text-sm text-fg-2">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-line-2 border-t-accent" aria-hidden />
            Preparing the export… this takes a minute for a client with many videos.
          </p>
          <p className="mt-1 text-xs text-fg-3">Requested {fmtDate(o!.requestedAt)} · delete by {fmtDate(o!.dueAt)}</p>
          <ErrorBanner error={remove.error} />
          <Button variant="ghost" className="mt-3" onClick={() => cancel.mutate()} disabled={cancel.isPending}>Cancel</Button>
        </>
      ) : (
        <form className="mt-2 grid gap-3" onSubmit={(e) => { e.preventDefault(); remove.mutate(); }}>
          <div className="rounded-ctl border border-line bg-surface-2 p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium"><Icon name="check" className="h-4 w-4 text-ok" />Export ready</p>
            <p className="mt-0.5 text-xs text-fg-3">
              {plural(o!.counts ? Object.values(o!.counts).reduce((s, n) => s + n, 0) : 0, 'record')} and files · made {o!.exportedAt ? fmtDate(o!.exportedAt) : ''} · delete by {fmtDate(o!.dueAt)}
            </p>
            {o!.export && (
              <a href={o!.export.url} download={`${clientName.replace(/[^\w.-]+/g, '-')}-export.zip`} className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line-2 bg-surface px-3 text-sm hover:bg-surface-2">
                <Icon name="download" className="h-4 w-4" />Download zip ({fmtBytes(o!.export.bytes)})
              </a>
            )}
          </div>
          <Field label={`Type “${clientName}” to delete everything`} hint="The client, its projects, videos, runs, posts, comments and stored files. This can’t be undone.">
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-label="Client name to confirm" />
          </Field>
          <ErrorBanner error={remove.error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="danger" disabled={remove.isPending || typed.trim() !== clientName.trim()}><Icon name="trash" className="h-4 w-4" />{remove.isPending ? 'Deleting…' : 'Delete client data'}</Button>
            <Button type="button" variant="ghost" onClick={() => cancel.mutate()} disabled={cancel.isPending || remove.isPending}>Cancel</Button>
          </div>
        </form>
      )}
    </Card>
  );
}

/**
 * docs/35 G36: "Export data" for a client you keep. The same zip as "Export and remove" (records plus every file),
 * with no deletion step and no 30-day clock.
 */
export function ClientExportCard({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const key = ['client-export', clientId];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => (await api<{ export: ClientOffboardingView | null }>(`/clients/${clientId}/export`)).data.export,
    refetchInterval: (query) => (query.state.data?.status === 'exporting' ? 3000 : false),
  });
  const start = useMutation({
    mutationFn: async () => (await api<ClientOffboardingView>(`/clients/${clientId}/export`, { method: 'POST' })).data,
    onSuccess: (v) => qc.setQueryData(key, v),
  });
  const o = q.data;
  return (
    <Card className="p-5" data-testid="client-export">
      <h2 className="font-semibold tracking-tight">Export data</h2>
      <p className="mt-1 text-sm text-fg-2">A zip of everything this client owns: records and every video, image and voice file. Nothing is deleted.</p>
      {o?.status === 'exporting' && <p role="status" className="mt-2 text-sm text-fg-2">Making the zip…</p>}
      {o?.status === 'failed' && <p className="mt-2 text-sm text-bad">The last export failed{o.error ? `: ${o.error}` : ''}.</p>}
      {o?.status === 'ready' && o.export && <p className="mt-2 text-sm"><a href={o.export.url} className="text-accent hover:underline" data-testid="client-export-download"><Icon name="download" className="mr-1 inline h-4 w-4" />Download zip</a></p>}
      <ErrorBanner error={start.error} />
      <Button variant="secondary" className="mt-3" onClick={() => start.mutate()} disabled={start.isPending || o?.status === 'exporting'}>{o?.status === 'ready' ? 'Make a new export' : 'Export data'}</Button>
    </Card>
  );
}
