'use client';
// "Client connect link": a private link the team sends a client so the client signs in to their own YouTube,
// Instagram, Facebook and Threads. No CreatorFlow login needed. One live link per client, valid 7 days; making a new
// one replaces the old, and Revoke stops it at once.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { fmtAgo } from './list-kit';
import { Button, ErrorBanner, Input } from './ui';

export interface ConnectLinkView { url: string; createdAt: string; expiresAt: string }
const key = (clientId: string) => ['connect-link', clientId] as const;

export function ClientConnectLinkButton({ clientId, clientName }: { clientId: string; clientName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} data-testid="connect-link-open"><Icon name="share" className="h-3.5 w-3.5" />Send connect link</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Client connect link" footer={<Button variant="ghost" onClick={() => setOpen(false)}>Close</Button>}>
        {open && <Body clientId={clientId} clientName={clientName} />}
      </Dialog>
    </>
  );
}

function Body({ clientId, clientName }: { clientId: string; clientName: string }) {
  const qc = useQueryClient();
  const cur = useQuery({ queryKey: key(clientId), queryFn: async () => (await api<{ link: ConnectLinkView | null }>(`/social-accounts/connect-links?clientId=${clientId}`)).data.link });
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [cur.data?.url]);
  const create = useMutation({
    mutationFn: async () => (await api<ConnectLinkView>('/social-accounts/connect-links', { method: 'POST', body: { clientId } })).data,
    onSuccess: (l) => qc.setQueryData(key(clientId), l),
  });
  const revoke = useMutation({
    mutationFn: async () => { await api(`/social-accounts/connect-links?clientId=${clientId}`, { method: 'DELETE' }); },
    onSuccess: () => qc.setQueryData(key(clientId), null),
  });
  // docs/35 G17: email it (the client's contact email unless another address is typed).
  const [sendTo, setSendTo] = useState('');
  const email = useMutation({
    mutationFn: async () => (await api<ConnectLinkView & { sentTo: string }>('/social-accounts/connect-links/send', { method: 'POST', body: { clientId, ...(sendTo.trim() ? { sendTo: sendTo.trim() } : {}) } })).data,
    onSuccess: (l) => qc.setQueryData(key(clientId), { url: l.url, createdAt: l.createdAt, expiresAt: l.expiresAt }),
  });
  const link = cur.data;
  const copy = async () => { if (!link) return; try { await navigator.clipboard.writeText(link.url); setCopied(true); } catch { /* clipboard blocked: the field is selectable */ } };

  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-2">
        Send this to <b className="font-medium text-fg">{clientName}</b>. They open it, sign in to each platform with their own account and approve access.
        They don&apos;t need a CreatorFlow login, and they never see a password or key from you. Connected accounts show up here right away.
      </p>
      {cur.isLoading ? <p className="text-sm text-fg-3">Loading…</p> : link ? (
        <div className="space-y-2 rounded-card border border-ok/40 bg-ok/5 p-4">
          <div className="flex gap-2">
            <Input readOnly aria-label="Connect link" value={link.url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
            <Button type="button" onClick={copy}><Icon name={copied ? 'check' : 'copy'} className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}</Button>
          </div>
          <p className="text-xs text-fg-3">Made {fmtAgo(link.createdAt)} · works until {new Date(link.expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. Anyone with this link can connect accounts for {clientName}, so send it only to them.</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="secondary" disabled={create.isPending} onClick={() => create.mutate()}><Icon name="retry" className="h-3.5 w-3.5" />{create.isPending ? 'Making…' : 'New link (old one stops working)'}</Button>
            <Button variant="danger" disabled={revoke.isPending} onClick={() => revoke.mutate()}>{revoke.isPending ? 'Revoking…' : 'Revoke'}</Button>
          </div>
        </div>
      ) : (
        <div className="rounded-card border border-dashed border-line-2 p-4">
          <p className="text-sm text-fg-2">No link right now. A new link works for 7 days.</p>
          <Button className="mt-3" disabled={create.isPending} onClick={() => create.mutate()}><Icon name="link" className="h-3.5 w-3.5" />{create.isPending ? 'Making…' : 'Create link'}</Button>
        </div>
      )}
      <form className="space-y-2 rounded-card border border-line p-4" onSubmit={(e) => { e.preventDefault(); email.mutate(); }} data-testid="connect-link-email">
        <p className="text-sm font-medium">Email it to {clientName}</p>
        <div className="flex flex-wrap gap-2">
          <Input type="email" value={sendTo} onChange={(e) => { setSendTo(e.target.value); email.reset(); }} placeholder="Their contact email (leave empty to use the one on file)" aria-label="Send to" className="min-w-0 flex-1" />
          <Button type="submit" disabled={email.isPending}><Icon name="mail" className="h-3.5 w-3.5" />{email.isPending ? 'Sending…' : link ? 'Email this link' : 'Create and email'}</Button>
        </div>
        {email.isSuccess && <p role="status" className="text-sm text-ok">Sent to {email.data.sentTo}.</p>}
      </form>
      <ErrorBanner error={cur.error ?? create.error ?? revoke.error ?? email.error} />
    </div>
  );
}
