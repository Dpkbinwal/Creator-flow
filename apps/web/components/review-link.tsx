'use client';
// "Client review link" (docs/23 P5): one private link per project for the client, listing every video waiting for
// review and every late video. Created here (shown once, optionally e-mailed), listed and revoked.
import type { BatchLinkCreated, BatchLinkView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, ApiError, type Project } from '../lib/api';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { Button, ErrorBanner, Field, Input, Select, Textarea } from './ui';

const key = (projectId: string) => ['review-links', projectId] as const;

export function ClientReviewLinkButton({ project, contactEmail }: { project: Project; contactEmail?: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><Icon name="link" className="h-3.5 w-3.5" />Client review link</Button>
      <ClientReviewLinkDialog project={project} contactEmail={contactEmail ?? null} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function ClientReviewLinkDialog({ project, contactEmail, open, onClose }: { project: Project; contactEmail: string | null; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const links = useQuery({ queryKey: key(project.id), enabled: open, queryFn: async () => (await api<{ items: BatchLinkView[] }>(`/projects/${project.id}/review-links`)).data.items });
  const [email, setEmail] = useState('');
  const [days, setDays] = useState('14');
  const [message, setMessage] = useState('');
  const [made, setMade] = useState<BatchLinkCreated | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (open) { setEmail(contactEmail ?? ''); setMade(null); setCopied(false); } }, [open, contactEmail]);
  const create = useMutation({
    mutationFn: async () => (await api<BatchLinkCreated>(`/projects/${project.id}/review-links`, { method: 'POST', body: { expiresInDays: Number(days), ...(email.trim() ? { clientEmail: email.trim() } : {}), ...(message.trim() ? { message: message.trim() } : {}) } })).data,
    onSuccess: (r) => { setMade(r); qc.invalidateQueries({ queryKey: key(project.id) }); },
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => (await api<BatchLinkView>(`/project-review-links/${id}`, { method: 'DELETE' })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: key(project.id) }),
  });
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const active = (links.data ?? []).filter((l) => l.status === 'active');

  return (
    <Dialog open={open} onClose={onClose} title="Client review link" wide footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <div className="space-y-5">
        <p className="text-sm text-fg-2">One private link for <b className="font-medium text-fg">{project.title}</b>. The client sees every video waiting for review and every late video, and decides on each one without logging in.</p>
        {made ? (
          <div className="space-y-2 rounded-card border border-ok/40 bg-ok/5 p-4">
            <p className="flex items-center gap-2 font-medium"><Icon name="check" className="h-4 w-4 text-ok" />Link created</p>
            <div className="flex gap-2">
              <Input readOnly aria-label="Review link" value={made.url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
              <Button type="button" onClick={async () => { try { await navigator.clipboard.writeText(made.url); setCopied(true); } catch { /* clipboard blocked: the field is selectable */ } }}>{copied ? 'Copied' : 'Copy'}</Button>
            </div>
            <p className="text-sm text-fg-2">{made.emailNote} It is shown only now.</p>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_160px]">
              <Field label="Client e-mail (optional)" error={fe.clientEmail} hint="We e-mail the link. Empty = copy it yourself."><Input type="email" value={email} placeholder="client@example.com" onChange={(e) => setEmail(e.target.value)} /></Field>
              <Field label="Valid for"><Select value={days} onChange={(e) => setDays(e.target.value)}>{['3', '7', '14', '30'].map((d) => <option key={d} value={d}>{d} days</option>)}</Select></Field>
            </div>
            <Field label="Message (optional)" error={fe.message}><Textarea rows={2} maxLength={1000} value={message} placeholder="e.g. This week's four videos. Please approve by Thursday." onChange={(e) => setMessage(e.target.value)} /></Field>
            <ErrorBanner error={Object.keys(fe).length ? null : create.error} />
            <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create link'}</Button>
          </form>
        )}
        <section aria-labelledby="links-h">
          <h3 id="links-h" className="mb-2 text-sm font-medium">Links for this project</h3>
          {links.isLoading ? <p className="text-sm text-fg-3">Loading…</p> : !(links.data ?? []).length ? <p className="text-sm text-fg-3">None yet.</p> : (
            <ul className="divide-y divide-line rounded-ctl border border-line">
              {(links.data ?? []).map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <span className={cx('rounded-full px-2 py-0.5 text-xs', l.status === 'active' ? 'bg-ok/15 text-ok' : 'bg-surface-2 text-fg-3')}>{l.status}</span>
                  <span className="text-fg-2">{l.clientEmail ?? 'Copied by hand'}</span>
                  <span className="text-xs text-fg-3">created {fmtAgo(l.createdAt)}{l.createdByName ? ` by ${l.createdByName}` : ''} · {l.lastUsedAt ? `opened ${fmtAgo(l.lastUsedAt)}` : 'not opened yet'}</span>
                  {l.status === 'active' && <button type="button" className="ml-auto text-xs text-bad underline-offset-2 hover:underline disabled:opacity-50" disabled={revoke.isPending} onClick={() => revoke.mutate(l.id)}>Revoke</button>}
                </li>
              ))}
            </ul>
          )}
          {active.length > 1 && <p className="mt-1 text-xs text-fg-3">{active.length} links work right now. Revoke the ones you no longer need.</p>}
          <ErrorBanner error={revoke.error} />
        </section>
      </div>
    </Dialog>
  );
}
