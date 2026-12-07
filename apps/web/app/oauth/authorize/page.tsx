'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Suspense, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { Mark } from '../../../components/auth-shell';
import { Icon } from '../../../components/icons';
import { AppLoader, Badge, Button, Card, ErrorBanner } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useMe } from '../../../lib/session';

interface Check {
  client: { id: string; name: string; kind: 'cimd' | 'dcr'; host: string | null };
  redirectUri: string; scopes: string[]; resource: string;
  workspace: { id: string; name: string }; role: string;
}

const SCOPE_TEXT: Record<string, { label: string; detail: string; tone?: 'warn'; badge?: string }> = {
  read: { label: 'See your work', detail: 'Clients, projects, videos, run status and analytics in this workspace.' },
  write: { label: 'Create projects', detail: 'Add new projects for your clients. Nothing is generated until a run starts.' },
  spend: { label: 'Start runs that use AI budget', detail: 'Make videos, which costs AI credits from this workspace\'s budget.', tone: 'warn', badge: 'costs credits' },
  publish: { label: 'Schedule approved videos', detail: 'Schedule or cancel posts of videos a person already approved. It can never approve, or post anything unapproved.', tone: 'warn', badge: 'posts publicly' },
  offline_access: { label: 'Stay connected', detail: 'Keep access without asking again, until you disconnect it in Settings.' },
};
const PARAMS = ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource'] as const;

/**
 * The OAuth authorization endpoint (docs/29 §6.2): an app such as Claude asks to connect to CreatorFlow. The person
 * sees who is asking, what it may do, and which workspace it will act in, then allows or denies. Approving or
 * publishing videos is never part of it.
 */
function Consent() {
  const sp = useSearchParams();
  const me = useMe();
  const req = useMemo(() => Object.fromEntries(PARAMS.map((k) => [k, sp.get(k) ?? undefined]).filter(([, v]) => v !== undefined)) as Record<string, string>, [sp]);
  const qs = new URLSearchParams(req).toString();
  const check = useQuery({
    queryKey: ['oauth-check', qs],
    enabled: !!me.data?.workspace,
    retry: false,
    queryFn: () => api<Check>(`/oauth/authorize/check?${qs}`).then((r) => r.data),
  });
  const decide = useMutation({
    mutationFn: (approve: boolean) => api<{ redirectTo: string }>('/oauth/authorize', { method: 'POST', body: { ...req, approve } }),
    onSuccess: (r) => window.location.assign(r.data.redirectTo),
  });

  if (me.isLoading) return <AppLoader label="Checking your sign-in" />;
  if (me.data === null) {
    if (typeof window !== 'undefined') window.location.replace(`/login?next=${encodeURIComponent(`/oauth/authorize?${qs}`)}`);
    return <AppLoader label="Taking you to sign in" />;
  }
  if (!me.data?.workspace) return <Shell><p className="text-sm text-fg-2">Open a workspace first, then try connecting again.</p></Shell>;
  if (check.isLoading) return <AppLoader label="Checking the request" />;
  if (check.error || !check.data) {
    return (
      <Shell>
        <h1 className="text-lg font-semibold">This connection request cannot be used</h1>
        <div className="mt-3"><ErrorBanner error={check.error} /></div>
        <p className="mt-3 text-sm text-fg-2">Start the connection again from the app that sent you here.</p>
      </Shell>
    );
  }
  const c = check.data;
  const scopes = c.scopes.length ? c.scopes : ['read'];
  return (
    <Shell>
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-[12px] border border-line bg-surface-2 text-accent"><Icon name="link" className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold leading-tight">{c.client.name} wants to connect</h1>
          <p className="truncate text-sm text-fg-2">{c.client.host ? <>Verified address <span className="font-mono">{c.client.host}</span></> : 'Registered app'} · signs in as {me.data.email}</p>
        </div>
      </div>

      <div className="mt-5 rounded-ctl border border-line bg-surface-2 px-4 py-3 text-sm">
        It will act in <span className="font-medium">{c.workspace.name}</span> as you, with your role ({c.role}). Switch workspace first if you meant another one.
      </div>

      <h2 className="mt-5 text-sm font-semibold">It will be able to</h2>
      <ul className="mt-2 space-y-2">
        {scopes.map((s) => {
          const t = SCOPE_TEXT[s] ?? { label: s, detail: '' };
          return (
            <li key={s} className="flex gap-3 rounded-ctl border border-line px-3 py-2.5">
              <Icon name={t.tone === 'warn' ? 'wallet' : 'check'} className={`mt-0.5 h-4 w-4 shrink-0 ${t.tone === 'warn' ? 'text-warn' : 'text-ok'}`} />
              <span className="text-sm"><span className="font-medium">{t.label}</span>{t.badge && <span className="ml-2"><Badge tone="warn">{t.badge}</Badge></span>}<span className="block text-fg-2">{t.detail}</span></span>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 flex gap-2 text-xs text-fg-2"><Icon name="shield" className="h-4 w-4 shrink-0" />It can never approve videos, publish without approval, change billing or manage your team. You can disconnect it any time in Settings → Developers.</p>

      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate(false)}>Deny</Button>
        <Button type="button" disabled={decide.isPending} onClick={() => decide.mutate(true)}>{decide.isPending ? 'Connecting…' : `Allow ${c.client.name}`}</Button>
      </div>
      <div className="mt-3 empty:hidden"><ErrorBanner error={decide.error} /></div>
      <p className="mt-4 break-all text-xs text-fg-3">After you choose, you return to {new URL(c.redirectUri).origin}.</p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-bg px-4 py-10">
      <div className="w-full max-w-lg">
        <div className="mb-5 flex items-center gap-2.5"><Mark className="h-8 w-8" /><span className="font-semibold tracking-tight">CreatorFlow AI</span></div>
        <Card className="p-6">{children}</Card>
      </div>
    </main>
  );
}

export default function AuthorizePage() {
  return <Suspense fallback={<AppLoader label="Loading" />}><Consent /></Suspense>;
}
