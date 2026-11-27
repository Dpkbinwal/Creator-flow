'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AuthShell, CARD, PasswordField, useEnterApp } from '../../components/auth-shell';
import { Button, ErrorBanner, Field, Input } from '../../components/ui';
import { api, ApiError, TRIAL_DAYS, type Me } from '../../lib/api';

/** Self-service sign-up (ADR-010): creates the account and its first workspace, with a free trial. */
export default function SignupPage() {
  const enter = useEnterApp();
  const [form, setForm] = useState({ name: '', email: '', workspaceName: '', password: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const short = form.password.length > 0 && form.password.length < 12;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { data } = await api<Me>('/auth/signup', { method: 'POST', body: form });
      enter(data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell footnote={`${TRIAL_DAYS}-day free trial`}>
      <form onSubmit={submit} className={CARD}>
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Create your workspace</h1>
          <p className="mt-1 text-base text-fg-2">Free for {TRIAL_DAYS} days. No card needed.</p>
        </div>
        {!Object.keys(fe).length && <ErrorBanner error={error} />}
        <Field label="Your name" error={fe.name}>
          <Input className="h-10" autoComplete="name" required value={form.name} onChange={(e) => set('name')(e.target.value)} placeholder="Priya Sharma" autoFocus />
        </Field>
        <Field label="Work email" error={fe.email}>
          <Input type="email" className="h-10" autoComplete="email" required value={form.email} onChange={(e) => set('email')(e.target.value)} placeholder="you@agency.com" />
        </Field>
        <Field label="Workspace name" error={fe.workspaceName} hint="Your agency, brand or channel. You can rename it later.">
          <Input className="h-10" required value={form.workspaceName} onChange={(e) => set('workspaceName')(e.target.value)} placeholder="Northwind Media" />
        </Field>
        <PasswordField id="signup-password" autoComplete="new-password" value={form.password} onChange={set('password')}
          error={fe.password} hint={short ? `${12 - form.password.length} more character${12 - form.password.length === 1 ? '' : 's'}` : 'At least 12 characters. A short phrase works well.'} />
        <Button type="submit" className="h-10 w-full text-md" disabled={busy || form.password.length < 12}>
          {busy ? 'Creating…' : 'Create account'}
        </Button>
        <p className="text-center text-xs text-fg-3">
          By creating an account you agree to the <a href="/terms" className="underline underline-offset-2">Terms</a> and <a href="/privacy" className="underline underline-offset-2">Privacy policy</a>.
        </p>
        <p className="text-center text-sm text-fg-3">
          Already have an account? <Link href="/login" className="font-medium text-fg underline-offset-2 hover:underline">Sign in</Link>
        </p>
      </form>
    </AuthShell>
  );
}
