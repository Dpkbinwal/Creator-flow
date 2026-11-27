'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AuthShell, CARD, PasswordField, useEnterApp } from '../../../components/auth-shell';
import { Icon } from '../../../components/icons';
import { Badge, Button, ErrorBanner, Field, Input, Skeleton } from '../../../components/ui';
import { api, type InvitePreview, type Me } from '../../../lib/api';
import { useMe } from '../../../lib/session';

/** Accept a workspace invite (FR-AUTH-03). New people set a name + password; existing accounts confirm with theirs. */
export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const enter = useEnterApp();
  const { data: me } = useMe();
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: async () => (await api<InvitePreview>(`/invites/${encodeURIComponent(token)}`)).data,
    retry: false,
  });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const inv = preview.data;
  const signedInAsInvitee = !!me && !!inv && me.email === inv.email;

  async function accept(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = signedInAsInvitee ? {} : inv?.accountExists ? { password } : { name: name.trim(), password };
      enter((await api<Me>(`/invites/${encodeURIComponent(token)}/accept`, { method: 'POST', body })).data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (preview.isLoading) return <AuthShell><div className={CARD}><Skeleton className="h-6 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-10 w-full" /></div></AuthShell>;
  if (!inv) {
    return (
      <AuthShell>
        <div className={CARD} role="alert">
          <span className="grid h-10 w-10 place-items-center rounded-[10px] bg-bad-soft text-bad"><Icon name="alert" className="h-5 w-5" /></span>
          <h1 className="text-xl font-semibold tracking-tight">This invite can't be used</h1>
          <p className="text-base text-fg-2">{(preview.error as Error)?.message ?? 'It may have expired, been revoked or already been accepted.'} Ask the person who invited you to send a new one.</p>
          <Link href="/login" className="inline-flex h-10 w-full items-center justify-center rounded-ctl border border-line-2 text-md font-medium hover:bg-surface-2">Go to sign in</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell footnote="Workspace invite">
      <form onSubmit={accept} className={CARD}>
        <div>
          <p className="text-sm text-fg-3">{inv.invitedBy ? `${inv.invitedBy} invited you to` : 'You are invited to'}</p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight">{inv.workspace.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge tone="accent"><span className="capitalize">{inv.role}</span></Badge>
            <span className="text-sm text-fg-3">{inv.email}</span>
          </div>
        </div>
        <ErrorBanner error={error} />
        {signedInAsInvitee ? (
          <p className="text-base text-fg-2">You're signed in as <b className="text-fg">{me!.email}</b>. Accept to add this workspace to your account; your other workspaces stay as they are.</p>
        ) : inv.accountExists ? (
          <>
            <p className="text-base text-fg-2">This email already has a CreatorFlow account. Enter its password to add the workspace to it.</p>
            <PasswordField id="invite-password" value={password} onChange={setPassword} />
            <div className="-mt-2 text-right"><Link href="/forgot-password" className="text-sm text-fg-2 hover:text-fg hover:underline">Forgot password?</Link></div>
          </>
        ) : (
          <>
            <Field label="Your name"><Input className="h-10" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} placeholder={inv.name ?? 'Your name'} autoFocus /></Field>
            <PasswordField id="invite-new-password" label="Choose a password" autoComplete="new-password" value={password} onChange={setPassword} hint="At least 12 characters." />
          </>
        )}
        <Button
          type="submit"
          className="h-10 w-full text-md"
          disabled={busy || (!signedInAsInvitee && (inv.accountExists ? !password : !name.trim() || password.length < 12))}
        >
          {busy ? 'Joining…' : `Join ${inv.workspace.name}`}
        </Button>
        {me && !signedInAsInvitee && <p className="text-center text-xs text-fg-3">You're signed in as {me.email}. This invite is for {inv.email}, so joining signs you in as that account.</p>}
      </form>
    </AuthShell>
  );
}
