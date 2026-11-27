'use client';
// Two-factor gate for the Admin Panel (ADR-010): first visit sets up an authenticator, later sessions enter a code.
// Two layouts: a full-screen card (the gate) and `inline` (inside /admin/security, which already has its own card + title).
import Link from 'next/link';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Icon } from './icons';
import { Badge, Button, ErrorBanner, Field, Input } from './ui';
import { api, ApiError } from '../lib/api';
import type { PlatformMfaSetup, PlatformMfaStatus } from '../lib/platform';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/** First visit: set up the authenticator; later sessions: enter the 6-digit code (12 h per session). */
export function MfaGate({ status, email, onDone, onLogout, inline }: { status: PlatformMfaStatus; email: string; onDone: () => void; onLogout?: () => void; inline?: boolean }) {
  const [setup, setSetup] = useState<PlatformMfaSetup | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  const settingUp = !status.enabled;

  async function start() {
    setBusy(true); setError(null);
    try { setSetup((await api<PlatformMfaSetup>('/platform/mfa/setup', { method: 'POST' })).data); } catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await api('/platform/mfa/verify', { method: 'POST', body: { code } }); onDone(); } catch (err) { setError(err); setCode(''); } finally { setBusy(false); }
  }

  const codeInput = (
    <Field label="6-digit code" error={fe.code}>
      <Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6}
        className="h-12 text-center font-mono text-2xl tracking-[0.5em]" value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
    </Field>
  );
  const submit = <Button type="submit" className="h-10 w-full" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : settingUp ? 'Turn on two-factor' : 'Continue'}</Button>;

  const body = (
    <>
      <div className="flex items-start gap-3.5">
        <span className={cx('grid h-10 w-10 shrink-0 place-items-center rounded-[10px]', settingUp ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent')}>
          <Icon name="lock" className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight">{settingUp ? 'Turn on two-factor' : 'Confirm it is you'}</h2>
            {settingUp && <Badge tone="warn">Off</Badge>}
          </div>
          <p className="mt-1 text-sm text-fg-2">
            {settingUp
              ? 'The Admin Panel can see and change every customer, so signing in also needs a code from an authenticator app (Google Authenticator, 1Password, Authy…).'
              : 'Enter the 6-digit code from your authenticator app. It keeps the Admin Panel open on this device for 12 hours.'}
          </p>
        </div>
      </div>

      {!Object.keys(fe).length && <ErrorBanner error={error} />}

      {settingUp && !setup && (
        <Button type="button" className="h-10 w-full sm:w-auto" disabled={busy} onClick={start}>
          <Icon name="key" className="h-4 w-4" />{busy ? 'Preparing…' : 'Set up authenticator'}
        </Button>
      )}

      {settingUp && setup && (
        <ol className="space-y-6 border-t border-line pt-6">
          <Step n={1} title="Scan the QR code">
            <p className="text-sm text-fg-2">In your authenticator app, tap <b className="font-medium text-fg">+</b> and scan this code.</p>
            <div className={cx('mt-4 flex gap-5', inline ? 'flex-col items-start sm:flex-row' : 'flex-col items-center')}>
              <QrImage value={setup.otpauthUri} />
              <SetupKey secret={setup.secret} email={email} uri={setup.otpauthUri} />
            </div>
          </Step>
          <Step n={2} title="Enter the code it shows" last>
            <div className="space-y-4">{codeInput}{submit}</div>
          </Step>
        </ol>
      )}

      {!settingUp && <div className="space-y-4">{codeInput}{submit}</div>}
    </>
  );

  if (inline) return <form onSubmit={verify} className="space-y-5">{body}</form>;

  return (
    <div className="grid min-h-screen place-items-center bg-bg px-4 py-12">
      <div className="w-full max-w-[480px]">
        <div className="mb-5 flex items-center justify-center gap-2 text-sm font-medium text-fg-2">
          <span className="grid h-6 w-6 place-items-center rounded-[7px] bg-ink text-ink-fg"><Icon name="shield" className="h-3.5 w-3.5" /></span>Admin Panel
        </div>
        <form onSubmit={verify} className="space-y-5 rounded-card border border-line bg-surface p-6 sm:p-8">{body}</form>
        <div className="mt-4 flex justify-between px-1 text-sm">
          <Link href="/" className="text-fg-2 hover:text-fg hover:underline">← Back to the app</Link>
          {onLogout && <button type="button" onClick={onLogout} className="text-fg-2 hover:text-fg hover:underline">Sign out</button>}
        </div>
      </div>
    </div>
  );
}

function Step({ n, title, last, children }: { n: number; title: string; last?: boolean; children: React.ReactNode }) {
  return (
    <li className="relative flex gap-3.5">
      {!last && <span aria-hidden className="absolute bottom-[-18px] left-[13px] top-8 w-px bg-line" />}
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-2 text-sm font-semibold text-fg">{n}</span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="mb-1 font-medium text-fg">{title}</p>
        {children}
      </div>
    </li>
  );
}

/** Rendered locally (no third-party QR service), so the secret never leaves the browser. Always black-on-white so it scans in dark mode. */
function QrImage({ value }: { value: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { width: 360, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } })
      .then((url) => live && setSrc(url))
      .catch(() => live && setSrc(null));
    return () => { live = false; };
  }, [value]);
  return (
    <div className="grid h-[172px] w-[172px] shrink-0 place-items-center rounded-[12px] border border-line bg-white p-2.5">
      {src ? <img src={src} alt="QR code for your authenticator app" width={152} height={152} className="h-[152px] w-[152px] [image-rendering:pixelated]" /> : <span className="h-full w-full animate-pulse rounded-[6px] bg-black/5" />}
    </div>
  );
}

function SetupKey({ secret, email, uri }: { secret: string; email: string; uri: string }) {
  const [copied, setCopied] = useState(false);
  const groups = secret.match(/.{1,4}/g) ?? [secret];
  const grouped = groups.join(' ');
  const rows = Array.from({ length: Math.ceil(groups.length / 4) }, (_, i) => groups.slice(i * 4, i * 4 + 4));
  async function copy() {
    try { await navigator.clipboard.writeText(secret); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked: the key is still selectable */ }
  }
  return (
    <div className="w-full min-w-0 flex-1 space-y-3 text-sm">
      <p className="text-fg-2">Can&rsquo;t scan? Choose <b className="font-medium text-fg">Enter a setup key</b> and type:</p>
      <dl className="space-y-2.5">
        <div>
          <dt className="text-xs text-fg-3">Account</dt>
          <dd className="truncate font-mono text-fg">{email}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-3">Key</dt>
          <dd className="mt-1 flex items-stretch gap-1.5">
            <code aria-label={grouped} className="flex min-w-0 flex-1 select-all flex-col rounded-ctl border border-line-2 bg-surface-2 px-3 py-2 font-mono text-[13px] leading-6 tracking-wider text-fg">
              {rows.map((row, r) => <span key={r} className="flex gap-4">{row.map((g, i) => <span key={i}>{g}</span>)}</span>)}
            </code>
            <Button type="button" variant="secondary" className="h-auto shrink-0 px-2.5" onClick={copy} title="Copy key">
              <Icon name={copied ? 'check' : 'copy'} className="h-4 w-4" /><span className="sr-only">{copied ? 'Copied' : 'Copy key'}</span>
            </Button>
          </dd>
        </div>
      </dl>
      <p className="text-xs text-fg-3">Time-based · 6 digits. On the phone with the app? <a href={uri} className="underline hover:text-fg">Open it directly</a>.</p>
    </div>
  );
}
