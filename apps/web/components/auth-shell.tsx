'use client';
// Shared frame for the signed-out pages: sign in, sign up, invite, verify email, password reset.
import { useState } from 'react';
import { setCsrf, type Me } from '../lib/api';
import { applyAppearance } from '../lib/theme';
import { Field, Input } from './ui';

const PIPELINE = ['Niche', 'Script', 'Voice', 'Video', 'Approval', 'Publish'];
const FEATURES = [
  ['One click, whole pipeline', 'Research, script, voice-over, scenes, edit and quality check run as one crash-safe workflow.'],
  ['You stay in control', 'Pick the niche, review every scene and approve before anything is published.'],
  ['Costs you can see', 'Every AI call is priced up front and capped by workspace, client and run budgets.'],
] as const;

export function Mark({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden className={`grid place-items-center rounded-[10px] bg-accent text-white shadow-sm ${className}`}>
      <svg viewBox="0 0 24 24" className="h-[55%] w-[55%]" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 4.5v15l13-7.5z" />
      </svg>
    </span>
  );
}

export const CARD = 'space-y-5 rounded-[14px] border border-line bg-surface p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.12)] sm:p-8';

export function AuthShell({ children, footnote = 'Private workspace' }: { children: React.ReactNode; footnote?: string }) {
  return (
    <main className="grid min-h-screen lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <section
        aria-label="About CreatorFlow"
        className="relative hidden overflow-hidden border-r border-line lg:flex lg:flex-col lg:justify-between lg:p-12 xl:p-16"
        style={{ background: 'radial-gradient(120% 80% at 0% 0%, var(--accent-soft) 0%, transparent 55%), radial-gradient(90% 70% at 100% 100%, var(--accent-soft) 0%, transparent 60%), var(--surface)' }}
      >
        <div aria-hidden className="pointer-events-none absolute -right-24 top-1/3 h-72 w-72 rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <Mark className="h-9 w-9" />
          <div>
            <p className="font-semibold tracking-tight">CreatorFlow</p>
            <p className="text-xs text-fg-3">AI short-video studio</p>
          </div>
        </div>
        <div className="relative max-w-[720px]">
          <h2 className="text-[34px] font-semibold leading-[1.12] tracking-tight xl:text-[40px]">
            Turn one idea into a finished, <span className="text-accent">approved</span> short video.
          </h2>
          <ol className="mt-8 flex flex-wrap items-center gap-1.5" aria-label="Pipeline">
            {PIPELINE.map((p, i) => (
              <li key={p} className="flex items-center gap-2">
                <span className="flex items-center gap-1.5 rounded-full border border-line-2 bg-surface/80 px-2.5 py-1 text-sm text-fg-2 shadow-sm backdrop-blur">
                  <span className="font-mono text-[11px] text-fg-3">{String(i + 1).padStart(2, '0')}</span>
                  {p}
                </span>
                {i < PIPELINE.length - 1 && <svg aria-hidden viewBox="0 0 16 16" className="h-3 w-3 text-fg-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3.5l4.5 4.5L6 12.5" /></svg>}
              </li>
            ))}
          </ol>
          <ul className="mt-10 space-y-5">
            {FEATURES.map(([t, d]) => (
              <li key={t} className="flex gap-3">
                <span aria-hidden className="mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
                  <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
                </span>
                <span>
                  <span className="block font-medium">{t}</span>
                  <span className="block text-sm text-fg-2">{d}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-fg-3">© {new Date().getFullYear()} CreatorFlow · {footnote}</p>
      </section>

      <section className="flex items-center justify-center px-4 py-12 sm:px-8">
        <div className="w-full max-w-[400px]">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <Mark className="h-9 w-9" />
            <div>
              <p className="font-semibold tracking-tight">CreatorFlow</p>
              <p className="text-xs text-fg-3">AI short-video studio</p>
            </div>
          </div>
          {children}
          <p className="mt-8 text-center text-xs text-fg-3">
            <a href="/privacy" className="underline-offset-2 hover:text-fg hover:underline">Privacy</a>
            <span aria-hidden> · </span>
            <a href="/terms" className="underline-offset-2 hover:text-fg hover:underline">Terms</a>
            <span aria-hidden> · </span>
            <a href="/data-deletion" className="underline-offset-2 hover:text-fg hover:underline">Data deletion</a>
          </p>
        </div>
      </section>
    </main>
  );
}

/** Password input with Show/Hide and a Caps Lock hint. */
export function PasswordField({ id, label = 'Password', value, onChange, autoComplete = 'current-password', hint, error }: {
  id: string; label?: string; value: string; onChange: (v: string) => void; autoComplete?: string; hint?: string; error?: string;
}) {
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  return (
    <div>
      <Field label={label}>
        <Input
          id={id}
          type={show ? 'text' : 'password'}
          className="h-10 pr-16"
          autoComplete={autoComplete}
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyUp={(e) => setCaps(e.getModifierState?.('CapsLock') ?? false)}
          onBlur={() => setCaps(false)}
        />
      </Field>
      <div className="relative">
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-pressed={show}
          aria-controls={id}
          className="absolute -top-[33px] right-2 rounded-[6px] px-2 py-1 text-xs font-medium text-fg-2 hover:bg-surface-2 hover:text-fg"
        >
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
      {error ? <p className="mt-1 text-sm text-bad">{error}</p> : hint ? <p className="mt-1 text-sm text-fg-3">{hint}</p> : null}
      {caps && <p role="status" className="mt-1.5 text-sm text-warn">Caps Lock is on.</p>}
    </div>
  );
}

/** Stores a fresh session (from login / sign-up / invite accept) and opens the app with a clean cache. */
export function useEnterApp() {
  return (data: Me) => {
    setCsrf(data.csrfToken);
    applyAppearance(data.themePref, data.appearance);
    // ?next=/path brings a person back where sign-in interrupted them (e.g. an app asking to connect, docs/29 §6.2).
    // Same-origin paths only: never "//host" or a full URL (open-redirect).
    const next = new URLSearchParams(window.location.search).get('next');
    if (next && /^\/(?![/\\])/.test(next) && data.workspace) return window.location.assign(next);
    window.location.assign(!data.workspace && data.platformRole !== 'none' ? '/admin' : '/');
  };
}
