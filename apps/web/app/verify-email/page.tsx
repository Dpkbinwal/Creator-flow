'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { AuthShell, CARD } from '../../components/auth-shell';
import { Icon } from '../../components/icons';
import { Spinner } from '../../components/ui';
import { api } from '../../lib/api';

/** The ?token is read after mount: the server render has no query string, so reading it during render would not hydrate. */
function useToken() {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => setToken(new URLSearchParams(window.location.search).get('token') ?? ''), []);
  return token;
}

function Verify() {
  const token = useToken();
  const qc = useQueryClient();
  const [state, setState] = useState<'working' | 'ok' | 'bad'>('working');
  const [message, setMessage] = useState('');
  const [changedTo, setChangedTo] = useState<string | null>(null);
  const once = useRef(false);
  useEffect(() => {
    if (token === null || once.current) return;
    if (!token) { setState('bad'); return; }
    once.current = true; // StrictMode runs effects twice; the token is single-use
    api<{ verified: boolean; emailChanged?: boolean; email?: string }>('/auth/verify-email', { method: 'POST', body: { token } })
      .then((r) => { setState('ok'); if (r.data.emailChanged && r.data.email) setChangedTo(r.data.email); void qc.invalidateQueries({ queryKey: ['me'] }); })
      .catch((e: Error) => { setState('bad'); setMessage(e.message); });
  }, [token, qc]);

  return (
    <div className={CARD} role="status">
      {state === 'working' && <Spinner label="Confirming your email…" />}
      {state === 'ok' && (
        <>
          <span className="grid h-10 w-10 place-items-center rounded-[10px] bg-ok-soft text-ok"><Icon name="check" className="h-5 w-5" /></span>
          <h1 className="text-xl font-semibold tracking-tight">{changedTo ? 'Sign-in email changed' : 'Email confirmed'}</h1>
          <p className="text-base text-fg-2">{changedTo ? <>You now sign in with <span className="font-medium text-fg">{changedTo}</span>. We let your old address know.</> : 'You can now start runs, invite your team and connect social accounts.'}</p>
          <Link href="/" className="inline-flex h-10 w-full items-center justify-center rounded-ctl bg-ink text-md font-medium text-ink-fg hover:opacity-90">Open CreatorFlow</Link>
        </>
      )}
      {state === 'bad' && (
        <>
          <span className="grid h-10 w-10 place-items-center rounded-[10px] bg-bad-soft text-bad"><Icon name="alert" className="h-5 w-5" /></span>
          <h1 className="text-xl font-semibold tracking-tight">This link doesn't work</h1>
          <p className="text-base text-fg-2">{message || 'The link is missing or incomplete.'} Sign in and use “Resend email” in the banner to get a new one.</p>
          <Link href="/" className="inline-flex h-10 w-full items-center justify-center rounded-ctl border border-line-2 text-md font-medium hover:bg-surface-2">Go to CreatorFlow</Link>
        </>
      )}
    </div>
  );
}

export default function VerifyEmailPage() {
  return <AuthShell><Verify /></AuthShell>;
}
