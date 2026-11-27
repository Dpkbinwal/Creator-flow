'use client';
// Multi-tenant states of the app shell (ADR-010): no workspace yet, a suspended workspace, the support-mode banner and
// the "verify your email" banner.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api, setCsrf, type Me } from '../lib/api';
import { useSwitchWorkspace } from '../lib/workspaces';
import { Icon } from './icons';
import { CreateWorkspaceDialog, initials } from './shell';
import { Badge, Button } from './ui';

function CenteredCard({ icon, tone, title, children }: { icon: 'building' | 'lock'; tone: 'accent' | 'bad'; title: string; children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center px-4 py-12">
      <div className="w-full max-w-[460px] rounded-[14px] border border-line bg-surface p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.12)] sm:p-8">
        <span className={`grid h-10 w-10 place-items-center rounded-[10px] ${tone === 'bad' ? 'bg-bad-soft text-bad' : 'bg-accent-soft text-accent'}`}>
          <Icon name={icon} className="h-5 w-5" />
        </span>
        <h1 className="mt-4 text-xl font-semibold tracking-tight">{title}</h1>
        {children}
      </div>
    </main>
  );
}

function OtherWorkspaces({ me }: { me: Me }) {
  const switcher = useSwitchWorkspace();
  const list = me.workspaces.filter((w) => w.id !== me.workspace?.id && w.status === 'active');
  if (!list.length) return null;
  return (
    <div className="mt-5">
      <p className="text-xs font-medium uppercase tracking-[0.06em] text-fg-3">Your other workspaces</p>
      <ul className="mt-2 divide-y divide-line rounded-[10px] border border-line">
        {list.map((w) => (
          <li key={w.id}>
            <button type="button" disabled={switcher.isPending} onClick={() => switcher.mutate(w.id)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2 disabled:opacity-60">
              <span className="grid h-7 w-7 place-items-center rounded-[7px] bg-surface-3 text-[11px] font-semibold">{initials(w.name)}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{w.name}</span>
              <span className="text-xs capitalize text-fg-3">{w.role}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Signed in, but not in any workspace (removed everywhere, or a platform admin). */
export function NoWorkspaceScreen({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [creating, setCreating] = useState(false);
  return (
    <CenteredCard icon="building" tone="accent" title="You're not in a workspace yet">
      <p className="mt-2 text-base text-fg-2">Create your own workspace to start making videos, or ask a workspace admin to send you an invite.</p>
      <OtherWorkspaces me={me} />
      <div className="mt-6 flex flex-wrap gap-2">
        <Button onClick={() => setCreating(true)}><Icon name="plus" className="h-4 w-4" />Create workspace</Button>
        {me.platformRole !== 'none' && <Link href="/admin" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 px-3.5 text-base font-medium hover:bg-surface-2"><Icon name="shield" className="h-4 w-4" />Admin Panel</Link>}
        <Button variant="ghost" onClick={onLogout}>Sign out</Button>
      </div>
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </CenteredCard>
  );
}

/** The current workspace was suspended by the platform (unpaid, abuse, owner request). Data is kept. */
export function SuspendedScreen({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const ws = me.workspace!;
  return (
    <CenteredCard icon="lock" tone="bad" title={`${ws.name} is suspended`}>
      <p className="mt-2 text-base text-fg-2">Nothing has been deleted, but nobody can work in this workspace until it is reactivated. Contact CreatorFlow support{me.role === 'owner' ? ' or settle any open invoice' : ' or your workspace owner'}.</p>
      {ws.suspendReason && <p className="mt-3 rounded-ctl bg-surface-2 px-3 py-2 text-sm text-fg-2"><span className="font-medium text-fg">Reason:</span> {ws.suspendReason}</p>}
      <OtherWorkspaces me={me} />
      <div className="mt-6 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onLogout}>Sign out</Button>
      </div>
    </CenteredCard>
  );
}

/** Amber bar while a platform admin views this workspace in read-only support mode. */
export function ImpersonationBanner({ me }: { me: Me }) {
  const qc = useQueryClient();
  const end = useMutation({
    mutationFn: async () => (await api<Me>('/platform/impersonation/end', { method: 'POST' })).data,
    onSuccess: (data) => { setCsrf(data.csrfToken); qc.clear(); qc.setQueryData(['me'], data); window.location.assign('/admin'); },
  });
  if (!me.impersonation) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warn/40 bg-warn-soft px-4 py-2 text-sm text-warn md:px-8">
      <Icon name="eye" className="h-4 w-4 shrink-0" />
      <span className="font-medium">Support view{me.impersonation.readOnly ? ' (read-only)' : ''}</span>
      <span className="text-fg-2">You are viewing <b className="text-fg">{me.workspace?.name}</b> as {me.impersonation.by}. Nothing can be changed, and the start and end of this view are recorded in the workspace's audit log.</span>
      <button type="button" onClick={() => end.mutate()} disabled={end.isPending} className="ml-auto rounded-ctl border border-warn/50 px-2.5 py-1 text-sm font-medium hover:bg-warn/10">
        {end.isPending ? 'Ending…' : 'End support view'}
      </button>
    </div>
  );
}

/** Self sign-ups can explore, but must confirm their email before runs, invites and social connections. */
export function VerifyEmailBanner({ me }: { me: Me }) {
  const [devLink, setDevLink] = useState<string | undefined>(me.devLink);
  const resend = useMutation({
    mutationFn: async () => (await api<{ sent: boolean; alreadyVerified: boolean; devLink?: string }>('/auth/verify-email/resend', { method: 'POST' })).data,
    onSuccess: (d) => setDevLink(d.devLink),
  });
  if (me.emailVerified || me.impersonation) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-info-soft px-4 py-2 text-sm md:px-8">
      <Icon name="mail" className="h-4 w-4 shrink-0 text-info" />
      <span className="text-fg-2">Confirm <b className="text-fg">{me.email}</b> to start runs, invite your team and connect social accounts.</span>
      {devLink && <a href={devLink} className="font-medium text-info underline underline-offset-2">Open verification link <Badge tone="info">dev</Badge></a>}
      <button type="button" onClick={() => resend.mutate()} disabled={resend.isPending || resend.isSuccess} className="ml-auto rounded-ctl border border-line-2 bg-surface px-2.5 py-1 text-sm font-medium hover:bg-surface-2 disabled:opacity-60">
        {resend.isSuccess ? 'Sent, check your inbox' : resend.isPending ? 'Sending…' : 'Resend email'}
      </button>
    </div>
  );
}
