'use client';
// In-app confirmation dialog. Replaces window.confirm() everywhere: `await confirmDialog({...})` resolves true/false.
// One <ConfirmHost /> is mounted in the root providers; the store is module-level so non-React code can call it.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Icon, type IconName } from './icons';

export type ConfirmOptions = {
  title: string;
  body?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warn' | 'default';
  icon?: IconName;
};
type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };

let pending: Pending | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  pending?.resolve(false); // a newer question replaces an unanswered one
  return new Promise((resolve) => { pending = { ...opts, resolve }; emit(); });
}

function answer(ok: boolean) {
  const p = pending;
  pending = null;
  emit();
  p?.resolve(ok);
}

const TONE: Record<NonNullable<ConfirmOptions['tone']>, { ring: string; icon: IconName; btn: string }> = {
  danger: { ring: 'bg-bad-soft text-bad', icon: 'alert', btn: 'bg-bad text-bg hover:opacity-90' },
  warn: { ring: 'bg-warn-soft text-warn', icon: 'alert', btn: 'bg-ink text-ink-fg hover:opacity-90' },
  default: { ring: 'bg-accent-soft text-accent', icon: 'info', btn: 'bg-ink text-ink-fg hover:opacity-90' },
};

export function ConfirmHost() {
  const p = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => pending, () => null);
  const ok = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!p) return;
    const prev = document.activeElement as HTMLElement | null;
    // Destructive questions focus Cancel so Enter never destroys by accident.
    (p.tone === 'danger' ? cancel : ok).current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); answer(false); }
      if (e.key === 'Tab') {
        const els = [cancel.current, ok.current].filter(Boolean) as HTMLElement[];
        const i = els.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        els[(i + (e.shiftKey ? -1 : 1) + els.length) % els.length]?.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey, true); document.body.style.overflow = overflow; prev?.focus?.(); };
  }, [p]);

  if (!p) return null;
  const t = TONE[p.tone ?? 'default'];
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 backdrop-blur-[2px] animate-fade-in sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && answer(false)}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="cf-confirm-title" aria-describedby={p.body ? 'cf-confirm-body' : undefined}
        className="w-full rounded-t-card border border-line bg-surface-solid p-5 shadow-2xl animate-pop-in sm:max-w-md sm:rounded-card">
        <div className="flex gap-4">
          <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${t.ring}`}><Icon name={p.icon ?? t.icon} className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 id="cf-confirm-title" className="text-md font-semibold tracking-tight">{p.title}</h2>
            {p.body && <div id="cf-confirm-body" className="mt-1.5 text-base text-fg-2">{p.body}</div>}
          </div>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button ref={cancel} type="button" onClick={() => answer(false)} className="inline-flex h-9 items-center justify-center rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2">
            {p.cancelLabel ?? 'Cancel'}
          </button>
          <button ref={ok} type="button" onClick={() => answer(true)} className={`inline-flex h-9 items-center justify-center rounded-ctl px-3.5 text-base font-medium ${t.btn}`}>
            {p.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}
