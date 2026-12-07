'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Skeleton } from './ui';

interface Connection { id: string; client: string; clientId: string; scopes: string[]; person: string; mine: boolean; createdAt: string; lastUsedAt: string | null }
const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'never');

/**
 * Settings → Developers → Connected apps (docs/29 §6.2): apps a person connected over OAuth (Claude, Claude Code…).
 * Each acts as that person in this workspace within its scopes; disconnecting revokes every token at once.
 */
export function ConnectedAppsCard() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['oauth-connections'], queryFn: () => api<{ items: Connection[] }>('/oauth/connections').then((r) => r.data.items) });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/oauth/connections/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['oauth-connections'] }),
  });
  const mcpUrl = typeof window !== 'undefined' ? `${window.location.origin}/api/v1/mcp` : '/api/v1/mcp';

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h3 className="text-sm font-semibold">Connected apps</h3>
        <p className="text-xs text-fg-2">
          Add CreatorFlow to Claude as a custom connector with <code className="break-all font-mono">{mcpUrl}</code>. Claude opens a sign-in page here and asks what it may do.
        </p>
      </div>
      {list.isLoading ? <Skeleton className="h-10 w-full" /> : !list.data?.length ? (
        <p className="text-sm text-fg-2">No apps connected.</p>
      ) : (
        <ul className="divide-y divide-line">
          {list.data.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
              <Icon name="link" className="h-4 w-4 text-fg-2" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">{c.client}</span> {c.mine && <Badge tone="info">you</Badge>}
                <span className="block text-xs text-fg-2">{c.scopes.join(', ')} · by {c.person} · connected {date(c.createdAt)} · last used {date(c.lastUsedAt)}</span>
              </span>
              <Button type="button" variant="danger" disabled={remove.isPending} onClick={() => { if (confirm(`Disconnect ${c.client}? It stops working at once.`)) remove.mutate(c.id); }}>Disconnect</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="empty:hidden"><ErrorBanner error={remove.error} /></div>
    </Card>
  );
}
