'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Field, Input, Select, Skeleton } from './ui';

interface ApiKeyView { id: string; name: string; prefix: string; scopes: string[]; status: 'active' | 'revoked' | 'expired'; expiresAt: string | null; lastUsedAt: string | null; createdAt: string }

const SCOPES: { id: string; label: string; hint: string }[] = [
  { id: 'read', label: 'Read', hint: 'Clients, projects, videos, runs and analytics' },
  { id: 'write', label: 'Write', hint: 'Create projects' },
  { id: 'spend', label: 'Spend', hint: 'Start runs (uses AI budget)' },
  { id: 'publish', label: 'Schedule', hint: 'Schedule or cancel posts of approved videos' },
];
const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/**
 * Settings → Developers (docs/29 §6.1). API keys for automation (n8n, Zapier, scripts, a local MCP server). The key is
 * shown once; a key acts as the admin who made it, only within its scopes, and never for approvals, billing or team.
 */
export function ApiKeysCard() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api<{ items: ApiKeyView[] }>('/api-keys').then((r) => r.data.items) });
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['read']);
  const [days, setDays] = useState('90');
  const [shown, setShown] = useState<{ key: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: () => api<ApiKeyView & { key: string }>('/api-keys', { method: 'POST', body: { name: name.trim(), scopes, expiresInDays: days ? Number(days) : null } }),
    onSuccess: (r) => { setShown({ key: r.data.key, name: r.data.name }); setCopied(false); setName(''); qc.invalidateQueries({ queryKey: ['api-keys'] }); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api<void>(`/api-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-keys'] }),
  });
  const toggle = (id: string) => setScopes((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <Card className="space-y-5 p-5">
      {shown && (
        <div role="status" className="space-y-2 rounded-ctl border border-ok/40 bg-ok-soft p-4">
          <p className="text-sm font-medium text-fg">Copy the key for “{shown.name}” now. It will not be shown again.</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-ctl bg-surface px-2.5 py-1.5 font-mono text-xs">{shown.key}</code>
            <Button type="button" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(shown.key); setCopied(true); }}>
              <Icon name={copied ? 'check' : 'copy'} className="mr-1.5 h-4 w-4" />{copied ? 'Copied' : 'Copy'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShown(null)}>Done</Button>
          </div>
          <p className="text-xs text-fg-2">Send it as <code className="font-mono">Authorization: Bearer {shown.key.slice(0, 12)}…</code></p>
        </div>
      )}

      <form className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_160px]" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <Field label="Key name" hint="What will use it, e.g. “n8n weekly report”"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
        <Field label="Expires">
          <Select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In a year</option><option value="">Never</option>
          </Select>
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-2 text-sm font-medium">What the key may do</legend>
          <div className="flex flex-wrap gap-2">
            {SCOPES.map((s) => (
              <label key={s.id} className="flex cursor-pointer items-start gap-2 rounded-ctl border border-line-2 px-3 py-2 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
                <input type="checkbox" className="mt-0.5" checked={scopes.includes(s.id)} onChange={() => toggle(s.id)} />
                <span><span className="font-medium">{s.label}</span><span className="block text-xs text-fg-2">{s.hint}</span></span>
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-fg-2">Keys can never approve videos, publish without approval, change billing or manage the team.</p>
        </fieldset>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button type="submit" disabled={!name.trim() || !scopes.length || create.isPending}><Icon name="key" className="mr-1.5 h-4 w-4" />{create.isPending ? 'Creating…' : 'Create key'}</Button>
        </div>
        <div className="sm:col-span-2 empty:hidden"><ErrorBanner error={create.error ?? revoke.error} /></div>
      </form>

      <div className="border-t border-line pt-4">
        {keys.isLoading ? <Skeleton className="h-10 w-full" /> : !keys.data?.length ? (
          <p className="text-sm text-fg-2">No API keys yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {keys.data.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{k.name}</span> <code className="ml-1 font-mono text-xs text-fg-2">{k.prefix}…</code>
                  <span className="block text-xs text-fg-2">{k.scopes.join(', ')} · created {date(k.createdAt)} · last used {date(k.lastUsedAt)} · expires {date(k.expiresAt)}</span>
                </span>
                <Badge tone={k.status === 'active' ? 'ok' : 'neutral'}>{k.status}</Badge>
                {k.status === 'active' && (
                  <Button type="button" variant="danger" disabled={revoke.isPending} onClick={() => { if (confirm(`Revoke “${k.name}”? Anything using it stops working at once.`)) revoke.mutate(k.id); }}>Revoke</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
