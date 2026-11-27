'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AuthShell, CARD, PasswordField } from '../../components/auth-shell';
import { Icon } from '../../components/icons';
import { Button, ErrorBanner } from '../../components/ui';
import { api } from '../../lib/api';

function Reset() {
  const [token, setToken] = useState<string | null>(null); // read after mount (see verify-email)
  useEffect(() => setToken(new URLSearchParams(window.location.search).get('token') ?? ''), []);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== password;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/password/reset', { method: 'POST', body: { token: token ?? '', password } });
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className={CARD} role="status">
        <span className="grid h-10 w-10 place-items-center rounded-[10px] bg-ok-soft text-ok"><Icon name="check" className="h-5 w-5" /></span>
        <h1 className="text-xl font-semibold tracking-tight">Password changed</h1>
        <p className="text-base text-fg-2">For safety, you were signed out on every device. Sign in with your new password.</p>
        <Link href="/login" className="inline-flex h-10 w-full items-center justify-center rounded-ctl bg-ink text-md font-medium text-ink-fg hover:opacity-90">Sign in</Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className={CARD}>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Choose a new password</h1>
        <p className="mt-1 text-base text-fg-2">At least 12 characters. A short phrase works well.</p>
      </div>
      {token === '' && <ErrorBanner error={new Error('This reset link is incomplete. Request a new one.')} />}
      <ErrorBanner error={error} />
      <PasswordField id="new-password" label="New password" autoComplete="new-password" value={password} onChange={setPassword} />
      <PasswordField id="confirm-password" label="Repeat new password" autoComplete="new-password" value={confirm} onChange={setConfirm} error={mismatch ? 'The passwords do not match.' : undefined} />
      <Button type="submit" className="h-10 w-full text-md" disabled={busy || !token || password.length < 12 || password !== confirm}>{busy ? 'Saving…' : 'Save new password'}</Button>
      <p className="text-center text-sm text-fg-3"><Link href="/forgot-password" className="font-medium text-fg underline-offset-2 hover:underline">Request a new link</Link></p>
    </form>
  );
}

export default function ResetPasswordPage() {
  return <AuthShell><Reset /></AuthShell>;
}
