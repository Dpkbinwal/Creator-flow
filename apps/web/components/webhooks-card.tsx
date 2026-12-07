'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Field, Input, Skeleton } from './ui';

interface Endpoint { id: string; url: string; events: string[]; enabled: boolean; disabledReason: string | null; failures: number; createdAt: string }
interface Delivery { id: string; event: string; status: 'pending' | 'sent' | 'failed'; attempts: number; lastStatus: number | null; lastError: string | null; createdAt: string; sentAt: string | null; nextTryAt: string | null }

const EVENTS: { id: string; label: string }[] = [
  { id: 'run.completed', label: 'Video finished' },
  { id: 'run.failed', label: 'Run failed' },
  { id: 'run.gate_waiting', label: 'Waiting for a decision' },
  { id: 'review.decided', label: 'Client approved / asked for changes' },
  { id: 'post.published', label: 'Post went live' },
  { id: 'post.failed', label: 'Post failed' },
  { id: 'analytics.updated', label: 'New analytics' },
];
const when = (s: string) => new Date(s).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const TONE = { sent: 'ok', pending: 'info', failed: 'bad' } as const;

function Deliveries({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['webhooks', id, 'deliveries'], queryFn: () => api<{ items: Delivery[] }>(`/webhooks/${id}/deliveries`).then((r) => r.data.items), refetchInterval: 5000 });
  if (q.isLoading) return <Skeleton className="h-8 w-full" />;
  if (!q.data?.length) return <p className="text-xs text-fg-2">Nothing sent yet. Use “Send test” to check your receiver.</p>;
  return (
    <ul className="space-y-1 text-xs">
      {q.data.slice(0, 10).map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-2">
          <Badge tone={TONE[d.status]}>{d.status}</Badge>
          <code className="font-mono">{d.event}</code>
          <span className="text-fg-2">{when(d.createdAt)} · {d.attempts} {d.attempts === 1 ? 'try' : 'tries'}{d.lastStatus ? ` · HTTP ${d.lastStatus}` : ''}</span>
          {d.status !== 'sent' && d.lastError && <span className="text-bad">{d.lastError}</span>}
          {d.nextTryAt && d.attempts > 0 && <span className="text-fg-2">next try {when(d.nextTryAt)}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Settings → Developers → Webhooks (docs/29 §6.4). Signed POSTs to the team's own systems when something happens.
 * The signing secret is shown once; deliveries retry for about 7 hours; 20 failures in a row turn the endpoint off.
 */
export function WebhooksCard() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['webhooks'], queryFn: () => api<{ items: Endpoint[] }>('/webhooks').then((r) => r.data.items) });
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['run.completed', 'post.published', 'post.failed']);
  const [shown, setShown] = useState<{ secret: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['webhooks'] });

  const create = useMutation({
    mutationFn: () => api<Endpoint & { secret: string }>('/webhooks', { method: 'POST', body: { url: url.trim(), events } }),
    onSuccess: (r) => { setShown({ secret: r.data.secret, url: r.data.url }); setCopied(false); setUrl(''); setOpen(r.data.id); refresh(); },
  });
  const toggle = useMutation({ mutationFn: (e: Endpoint) => api<Endpoint>(`/webhooks/${e.id}`, { method: 'PATCH', body: { enabled: !e.enabled } }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => api<void>(`/webhooks/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const test = useMutation({ mutationFn: (id: string) => api<{ deliveryId: string }>(`/webhooks/${id}/test`, { method: 'POST' }), onSuccess: (_r, id) => { setOpen(id); qc.invalidateQueries({ queryKey: ['webhooks', id, 'deliveries'] }); } });
  const pick = (id: string) => setEvents((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <Card className="space-y-5 p-5">
      <div>
        <h3 className="text-sm font-semibold">Webhooks</h3>
        <p className="text-xs text-fg-2">CreatorFlow POSTs JSON to your URL when something happens. Check the <code className="font-mono">X-CreatorFlow-Signature</code> header: HMAC-SHA256 of <code className="font-mono">timestamp.body</code> with your secret.</p>
      </div>

      {shown && (
        <div role="status" className="space-y-2 rounded-ctl border border-ok/40 bg-ok-soft p-4">
          <p className="text-sm font-medium text-fg">Copy the signing secret for {shown.url} now. It will not be shown again.</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-ctl bg-surface px-2.5 py-1.5 font-mono text-xs">{shown.secret}</code>
            <Button type="button" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(shown.secret); setCopied(true); }}>
              <Icon name={copied ? 'check' : 'copy'} className="mr-1.5 h-4 w-4" />{copied ? 'Copied' : 'Copy'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShown(null)}>Done</Button>
          </div>
        </div>
      )}

      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <Field label="Endpoint URL" hint="Must be https:// and reachable on the public internet"><Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/creatorflow" /></Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Send these events</legend>
          <div className="flex flex-wrap gap-2">
            {EVENTS.map((ev) => (
              <label key={ev.id} className="flex cursor-pointer items-center gap-2 rounded-ctl border border-line-2 px-3 py-1.5 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
                <input type="checkbox" checked={events.includes(ev.id)} onChange={() => pick(ev.id)} />
                <span>{ev.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="submit" disabled={!url.trim() || !events.length || create.isPending}><Icon name="link" className="mr-1.5 h-4 w-4" />{create.isPending ? 'Adding…' : 'Add endpoint'}</Button>
        <div className="empty:hidden"><ErrorBanner error={create.error ?? toggle.error ?? remove.error ?? test.error} /></div>
      </form>

      <div className="border-t border-line pt-4">
        {list.isLoading ? <Skeleton className="h-10 w-full" /> : !list.data?.length ? (
          <p className="text-sm text-fg-2">No webhook endpoints yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.data.map((e) => (
              <li key={e.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1">
                    <span className="break-all font-mono text-xs">{e.url}</span>
                    <span className="block text-xs text-fg-2">{e.events.map((x) => EVENTS.find((v) => v.id === x)?.label ?? x).join(' · ')}</span>
                    {!e.enabled && e.disabledReason && <span className="block text-xs text-warn">{e.disabledReason}</span>}
                  </span>
                  <Badge tone={e.enabled ? 'ok' : 'warn'}>{e.enabled ? 'on' : 'off'}</Badge>
                  <Button type="button" variant="ghost" onClick={() => setOpen(open === e.id ? null : e.id)}>{open === e.id ? 'Hide log' : 'Log'}</Button>
                  <Button type="button" variant="secondary" disabled={!e.enabled || test.isPending} onClick={() => test.mutate(e.id)}>Send test</Button>
                  <Button type="button" variant="secondary" disabled={toggle.isPending} onClick={() => toggle.mutate(e)}>{e.enabled ? 'Turn off' : 'Turn on'}</Button>
                  <Button type="button" variant="danger" disabled={remove.isPending} onClick={() => { if (confirm(`Delete the webhook to ${e.url}?`)) remove.mutate(e.id); }}><Icon name="trash" className="h-4 w-4" /><span className="sr-only">Delete</span></Button>
                </div>
                {open === e.id && <div className="rounded-ctl bg-surface-2 p-3"><Deliveries id={e.id} /></div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
