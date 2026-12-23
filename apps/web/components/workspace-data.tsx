'use client';
// docs/35 G36: export the whole workspace (records; files come with each client's export) and the owner's
// "Delete workspace" (type the name, 30 days to change your mind). Plus the banner every page shows meanwhile.
import type { WorkspaceDeletionView, WorkspaceExportView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api, type Me } from '../lib/api';
import { fmtBytes } from '../lib/content';
import { Icon } from './icons';
import { Button, Card, ErrorBanner, Field, Input } from './ui';

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function WorkspaceDataCard({ me }: { me: Me }) {
  const qc = useQueryClient();
  const isOwner = me.role === 'owner';
  const exp = useQuery({
    queryKey: ['workspace-export'],
    queryFn: async () => (await api<{ export: WorkspaceExportView | null }>('/workspace/export')).data.export,
    refetchInterval: (q) => (q.state.data?.status === 'exporting' ? 4000 : false),
  });
  const del = useQuery({ queryKey: ['workspace-deletion'], queryFn: async () => (await api<{ deletion: WorkspaceDeletionView | null }>('/workspace/deletion')).data.deletion });
  const start = useMutation({ mutationFn: async () => (await api<WorkspaceExportView>('/workspace/export', { method: 'POST' })).data, onSuccess: (x) => qc.setQueryData(['workspace-export'], x) });
  const [name, setName] = useState('');
  const [asking, setAsking] = useState(false);
  const done = () => { void qc.invalidateQueries({ queryKey: ['workspace-deletion'] }); void qc.invalidateQueries({ queryKey: ['me'] }); };
  const request = useMutation({ mutationFn: async () => (await api<WorkspaceDeletionView>('/workspace/deletion', { method: 'POST', body: { confirmName: name } })).data, onSuccess: () => { setAsking(false); setName(''); done(); } });
  const cancel = useMutation({ mutationFn: async () => api('/workspace/deletion', { method: 'DELETE' }), onSuccess: done });
  const e = exp.data;
  const d = del.data;
  const wsName = me.workspace?.name ?? '';
  return (
    <Card className="divide-y divide-line" data-testid="workspace-data">
      <div className="space-y-2 p-5">
        <h3 className="font-medium">Export the workspace</h3>
        <p className="text-sm text-fg-2">One zip with every record of this workspace as JSON (clients, projects, scripts, posts, results…). Nothing is deleted. To get a client's files too, use <b className="font-medium">Export data</b> on that client.</p>
        {e?.status === 'exporting' && <p role="status" className="text-sm text-fg-2">Making the export… this page updates when it is ready.</p>}
        {e?.status === 'failed' && <p className="text-sm text-bad">The last export failed: {e.error}</p>}
        {e?.status === 'ready' && e.export && (
          <p className="text-sm"><a href={e.export.url} className="text-accent hover:underline" data-testid="workspace-export-download"><Icon name="download" className="mr-1 inline h-4 w-4" />Download ({fmtBytes(e.export.bytes)})</a> <span className="text-fg-3">· made {fmtDay(e.finishedAt ?? e.requestedAt)}</span></p>
        )}
        <ErrorBanner error={start.error} />
        <Button variant="secondary" data-testid="workspace-export" disabled={start.isPending || e?.status === 'exporting'} onClick={() => start.mutate()}>{e?.status === 'ready' ? 'Make a new export' : 'Export workspace'}</Button>
      </div>
      <div className="space-y-2 p-5">
        <h3 className="font-medium text-bad">Delete workspace</h3>
        {d ? (
          <>
            <p className="text-sm text-fg-2" data-testid="workspace-deletion-pending">This workspace closes on <b className="font-medium text-fg">{fmtDay(d.dueAt)}</b>{d.requestedByName ? ` (asked by ${d.requestedByName})` : ''}. Until then everything works as usual{isOwner ? ', and you can cancel.' : '; an owner can cancel.'}</p>
            <ErrorBanner error={cancel.error} />
            {isOwner && <Button variant="secondary" data-testid="workspace-deletion-cancel" disabled={cancel.isPending} onClick={() => cancel.mutate()}>Keep the workspace</Button>}
          </>
        ) : !isOwner ? (
          <p className="text-sm text-fg-2">Only the owner can delete the workspace.</p>
        ) : !asking ? (
          <>
            <p className="text-sm text-fg-2">Everyone loses access after 30 days. Export first if you want to keep anything. Published posts stay on the platforms.</p>
            <Button variant="danger" data-testid="workspace-delete" onClick={() => setAsking(true)}>Delete workspace…</Button>
          </>
        ) : (
          <form className="space-y-3" onSubmit={(ev) => { ev.preventDefault(); request.mutate(); }}>
            <Field label={`Type ${wsName} to confirm`}><Input value={name} onChange={(ev) => setName(ev.target.value)} autoComplete="off" data-testid="workspace-delete-name" /></Field>
            <ErrorBanner error={request.error} />
            <div className="flex gap-2">
              <Button type="submit" variant="danger" disabled={name.trim() !== wsName.trim() || request.isPending}>Delete in 30 days</Button>
              <Button type="button" variant="ghost" onClick={() => { setAsking(false); setName(''); }}>Cancel</Button>
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}

/** Shown on every page while a deletion is scheduled. */
export function DeletionBanner({ me }: { me: Me }) {
  const due = me.workspace?.deletionDueAt;
  if (!due) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b border-bad/30 bg-bad-soft px-4 py-2 text-sm md:px-8" data-testid="deletion-banner">
      <Icon name="alert" className="h-4 w-4 text-bad" />
      <span>This workspace will be deleted on <b className="font-medium">{fmtDay(due)}</b>.</span>
      {me.role === 'owner' || me.role === 'admin' ? <Link href="/settings#data" className="font-medium text-accent hover:underline">{me.role === 'owner' ? 'Keep it' : 'Details'}</Link> : <span className="text-fg-2">Ask the owner if this is a mistake.</span>}
    </div>
  );
}
