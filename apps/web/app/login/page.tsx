'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AuthShell, CARD, PasswordField, useEnterApp } from '../../components/auth-shell';
import { Button, ErrorBanner, Field, Input } from '../../components/ui';
import { api, type Me } from '../../lib/api';

export default function LoginPage() {
  const enter = useEnterApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { data } = await api<Me>('/auth/login', { method: 'POST', body: { email, password } });
      enter(data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <form onSubmit={submit} className={CARD}>
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Welcome back</h1>
          <p className="mt-1 text-base text-fg-2">Sign in to your workspace to continue.</p>
        </div>
        <ErrorBanner error={error} />
        <Field label="Email">
          <Input type="email" className="h-10" placeholder="you@agency.com" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </Field>
        <PasswordField id="login-password" value={password} onChange={setPassword} />
        <div className="-mt-2 text-right">
          <Link href="/forgot-password" className="text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline">Forgot password?</Link>
        </div>
        <Button type="submit" className="h-10 w-full text-md" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <p className="text-center text-sm text-fg-3">
          New to CreatorFlow? <Link href="/signup" className="font-medium text-fg underline-offset-2 hover:underline">Create an account</Link>
        </p>
      </form>
    </AuthShell>
  );
}
