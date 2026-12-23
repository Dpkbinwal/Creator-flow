'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, type Me, type SessionView } from '../lib/api';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Field, Input, Skeleton } from './ui';

const when = (s: string) => new Date(s).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** "Chrome on Windows" from a user-agent string; good enough to recognise your own devices. */
export function deviceLabel(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|python|axios/i.test(ua) ? 'Script' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad|iOS/.test(ua) ? 'iOS' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

/**
 * Settings → Security (docs/35 G27): change sign-in email (confirmed from the new inbox), change password (signs out
 * other devices), see and end sessions, and leave this workspace. Hidden in support mode (the server refuses there too).
 */
export function SecurityCard({ me }: { me: Me }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <EmailForm me={me} />
        <PasswordForm />
      </div>
      <Sessions />
      <LeaveWorkspace me={me} />
    </div>
  );
}

function EmailForm({ me }: { me: Me }) {
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const send = useMutation({
    mutationFn: () => api<{ sent: boolean; newEmail: string; devLink?: string }>('/me/email', { method: 'POST', body: { newEmail: newEmail.trim(), password } }),
    onSuccess: () => setPassword(''),
  });
  const sent = send.data?.data;
  return (
    <Card className="space-y-3 p-5" data-testid="security-email">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-accent/10 text-accent"><Icon name="mail" className="h-4 w-4" /></span>
        <div>
          <h3 className="text-sm font-semibold">Sign-in email</h3>
          <p className="text-xs text-fg-2">Now <span className="font-medium text-fg">{me.email}</span>. We send a link to the new address; it changes once you click it.</p>
        </div>
      </div>
      {sent ? (
        <div role="status" className="rounded-ctl border border-ok/30 bg-ok-soft px-3 py-2.5 text-sm">
          Check <span className="font-medium">{sent.newEmail}</span> for the confirmation link (valid 24 hours). Your current email works until then.
          {sent.devLink && <a className="mt-1 block break-all text-xs underline" href={sent.devLink} data-testid="security-email-devlink">Dev link: open it</a>}
          <button type="button" className="mt-1 block text-xs text-fg-2 underline" onClick={() => { send.reset(); setNewEmail(''); }}>Use a different address</button>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <Field label="New email"><Input type="email" autoComplete="email" value={newEmail} onChange={(e) => { setNewEmail(e.target.value); send.reset(); }} required maxLength={320} /></Field>
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); send.reset(); }} required /></Field>
          <ErrorBanner error={send.error} />
          <Button type="submit" disabled={!newEmail.trim() || !password || send.isPending}>{send.isPending ? 'Sending…' : 'Send confirmation link'}</Button>
        </form>
      )}
    </Card>
  );
}

function PasswordForm() {
  const qc = useQueryClient();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const save = useMutation({
    mutationFn: () => api<{ ok: boolean; signedOut: number }>('/me/password', { method: 'POST', body: { currentPassword: cur, newPassword: next } }),
    onSuccess: () => { setCur(''); setNext(''); setAgain(''); void qc.invalidateQueries({ queryKey: ['me-sessions'] }); },
  });
  const short = next.length > 0 && next.length < 12;
  const mismatch = again.length > 0 && again !== next;
  return (
    <Card className="space-y-3 p-5" data-testid="security-password">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-accent/10 text-accent"><Icon name="key" className="h-4 w-4" /></span>
        <div>
          <h3 className="text-sm font-semibold">Password</h3>
          <p className="text-xs text-fg-2">At least 12 characters. Every other device is signed out, and we email you a notice.</p>
        </div>
      </div>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Current password"><Input type="password" autoComplete="current-password" value={cur} onChange={(e) => { setCur(e.target.value); save.reset(); }} required /></Field>
        <Field label="New password" error={short ? 'Use at least 12 characters.' : undefined}><Input type="password" autoComplete="new-password" value={next} onChange={(e) => { setNext(e.target.value); save.reset(); }} required /></Field>
        <Field label="Repeat new password" error={mismatch ? 'The passwords do not match.' : undefined}><Input type="password" autoComplete="new-password" value={again} onChange={(e) => { setAgain(e.target.value); save.reset(); }} required /></Field>
        <ErrorBanner error={save.error} />
        {save.isSuccess && (
          <p role="status" className="inline-flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />
            Password changed{save.data.data.signedOut ? `; ${save.data.data.signedOut} other ${save.data.data.signedOut === 1 ? 'device' : 'devices'} signed out` : ''}.
          </p>
        )}
        <Button type="submit" disabled={!cur || next.length < 12 || next !== again || save.isPending}>{save.isPending ? 'Saving…' : 'Change password'}</Button>
      </form>
    </Card>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['me-sessions'], queryFn: async () => (await api<SessionView[]>('/me/sessions')).data });
  const done = () => qc.invalidateQueries({ queryKey: ['me-sessions'] });
  const one = useMutation({ mutationFn: (id: string) => api(`/me/sessions/${id}`, { method: 'DELETE' }), onSuccess: done });
  const others = useMutation({ mutationFn: () => api<{ revoked: number }>('/me/sessions/revoke-others', { method: 'POST' }), onSuccess: done });
  const rows = list.data ?? [];
  const otherCount = rows.filter((s) => !s.current).length;
  return (
    <Card className="space-y-3 p-5" data-testid="security-sessions">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-accent/10 text-accent"><Icon name="monitor" className="h-4 w-4" /></span>
          <div>
            <h3 className="text-sm font-semibold">Where you're signed in</h3>
            <p className="text-xs text-fg-2">Sign a device out if you don't recognise it, then change your password.</p>
          </div>
        </div>
        <Button variant="secondary" disabled={!otherCount || others.isPending} onClick={() => others.mutate()} data-testid="sessions-revoke-others">
          {others.isPending ? 'Signing out…' : `Sign out other devices${otherCount ? ` (${otherCount})` : ''}`}
        </Button>
      </div>
      {list.isLoading ? <Skeleton className="h-14 w-full" /> : (
        <ul className="divide-y divide-line">
          {rows.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm" data-testid="session-row">
              <Icon name="monitor" className="h-4 w-4 text-fg-2" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">{deviceLabel(s.userAgent)}</span>{' '}
                {s.current && <Badge tone="ok">this device</Badge>} {s.support && <Badge tone="warn">support</Badge>}
                <span className="block text-xs text-fg-2">
                  Signed in {when(s.createdAt)}{s.ip ? ` · ${s.ip}` : ''}{s.workspaceName ? ` · ${s.workspaceName}` : ''}
                </span>
              </span>
              {!s.current && (
                <Button variant="ghost" disabled={one.isPending && one.variables === s.id} onClick={() => one.mutate(s.id)}>Sign out</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ErrorBanner error={list.error ?? one.error ?? others.error} />
    </Card>
  );
}

function LeaveWorkspace({ me }: { me: Me }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const leave = useMutation({
    mutationFn: () => api<Me>('/me/leave-workspace', { method: 'POST' }),
    onSuccess: (r) => { qc.clear(); qc.setQueryData(['me'], r.data); router.push('/'); },
  });
  if (!me.workspace) return null;
  const onlyOne = me.workspaces.length <= 1;
  return (
    <Card className="space-y-3 border-bad/30 p-5" data-testid="security-leave">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Leave {me.workspace.name}</h3>
          <p className="text-xs text-fg-2">
            {onlyOne
              ? 'This is your only workspace, so you cannot leave it. Create or join another one first.'
              : me.role === 'owner'
                ? 'If you are the only owner, transfer ownership first (Team). You lose access at once; an admin can invite you back.'
                : 'You lose access at once. An admin can invite you back.'}
          </p>
        </div>
        {!confirming ? (
          <Button variant="secondary" disabled={onlyOne} onClick={() => setConfirming(true)}>Leave workspace</Button>
        ) : (
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => { setConfirming(false); leave.reset(); }}>Cancel</Button>
            <Button variant="danger" disabled={leave.isPending} onClick={() => leave.mutate()} data-testid="leave-confirm">{leave.isPending ? 'Leaving…' : `Yes, leave ${me.workspace.name}`}</Button>
          </div>
        )}
      </div>
      <ErrorBanner error={leave.error} />
    </Card>
  );
}
