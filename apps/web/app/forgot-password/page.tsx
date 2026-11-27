'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AuthShell, CARD } from '../../components/auth-shell';
import { Icon } from '../../components/icons';
import { Button, ErrorBanner, Field, Input } from '../../components/ui';
import { api } from '../../lib/api';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<{ devLink?: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDone((await api<{ ok: boolean; devLink?: string }>('/auth/password/forgot', { method: 'POST', body: { email } })).data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      {done ? (
        <div className={CARD} role="status">
          <span className="grid h-10 w-10 place-items-center rounded-[10px] bg-accent-soft text-accent"><Icon name="mail" className="h-5 w-5" /></span>
          <h1 className="text-xl font-semibold tracking-tight">Check your inbox</h1>
          <p className="text-base text-fg-2">If <b className="text-fg">{email}</b> has a CreatorFlow account, a reset link is on its way. It works for 1 hour.</p>
          {done.devLink && <a href={done.devLink} className="block break-all rounded-ctl bg-info-soft px-3 py-2 text-sm text-info underline">Dev only (email not configured): open reset link</a>}
          <Link href="/login" className="inline-flex h-10 w-full items-center justify-center rounded-ctl border border-line-2 text-md font-medium hover:bg-surface-2">Back to sign in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className={CARD}>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Reset your password</h1>
            <p className="mt-1 text-base text-fg-2">We'll email you a link to choose a new one.</p>
          </div>
          <ErrorBanner error={error} />
          <Field label="Email">
            <Input type="email" className="h-10" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@agency.com" autoFocus />
          </Field>
          <Button type="submit" className="h-10 w-full text-md" disabled={busy || !email}>{busy ? 'Sending…' : 'Send reset link'}</Button>
          <p className="text-center text-sm text-fg-3"><Link href="/login" className="font-medium text-fg underline-offset-2 hover:underline">Back to sign in</Link></p>
        </form>
      )}
    </AuthShell>
  );
}
