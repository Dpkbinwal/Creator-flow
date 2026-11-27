'use client';
// Minimal component kit following docs/18 §5.4: ink primary buttons, no gradients or shadows,
// 10px cards, 8px controls, calm neutral surfaces.
import Link from 'next/link';
import { cloneElement, forwardRef, isValidElement, useId } from 'react';
import { Icon } from './icons';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'ok' };
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'primary', className, ...p }, ref) {
  return (
    <button
      ref={ref}
      {...p}
      className={cx(
        'inline-flex h-9 items-center justify-center gap-2 rounded-ctl px-3.5 text-base font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        variant === 'primary' && 'bg-ink text-ink-fg hover:opacity-90',
        variant === 'secondary' && 'border border-line-2 bg-surface text-fg hover:bg-surface-2',
        variant === 'ghost' && 'text-fg-2 hover:bg-surface-2 hover:text-fg',
        variant === 'danger' && 'border border-line-2 bg-surface text-bad hover:bg-bad-soft',
        variant === 'ok' && 'bg-ok text-bg hover:opacity-90', // "Approve": green with the page colour as text keeps AA contrast in both themes
        className,
      )}
    />
  );
});

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} {...p} className={cx('h-9 w-full rounded-ctl border border-line-2 bg-surface px-3 text-base text-fg placeholder:text-fg-3 focus:border-accent focus:outline-none', className)} />;
});

export function Select({ className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...p} className={cx('h-9 w-full rounded-ctl border border-line-2 bg-surface px-2.5 text-base text-fg focus:border-accent focus:outline-none', className)} />;
}

export const Textarea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} {...p} className={cx('w-full rounded-ctl border border-line-2 bg-surface px-3 py-2 text-base text-fg placeholder:text-fg-3 focus:border-accent focus:outline-none', className)} />;
});

/** A labelled form control. Use `group` for sets of buttons (a <label> must wrap exactly one control). */
type FieldControl = React.ReactElement<{ id?: string; 'aria-describedby'?: string }>;
const FIELD_CONTROLS: unknown[] = ['input', 'select', 'textarea'];

export function Field({ label, error, hint, group, children }: { label: string; error?: string; hint?: string; group?: boolean; children: React.ReactNode }) {
  const autoId = useId();
  // A single form control is labelled with htmlFor, so its accessible name is just the label: a wrapping <label> would
  // also fold in the selected option, the typed value and the hint ("Project All projects"), which screen readers read out.
  if (!group && isValidElement(children) && (FIELD_CONTROLS.includes(children.type) || [Input, Select, Textarea].includes(children.type as never))) {
    const control = children as FieldControl;
    const id = control.props.id ?? autoId;
    const note = error || hint;
    const noteId = `${id}-note`;
    return (
      <div className="block">
        <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-fg-2">{label}</label>
        {cloneElement(control, { id, 'aria-describedby': note ? [control.props['aria-describedby'], noteId].filter(Boolean).join(' ') : control.props['aria-describedby'] })}
        {error ? <span id={noteId} className="mt-1 block text-sm text-bad">{error}</span> : hint ? <span id={noteId} className="mt-1 block text-sm text-fg-3">{hint}</span> : null}
      </div>
    );
  }
  const body = (
    <>
      <span className="mb-1.5 block text-sm font-medium text-fg-2">{label}</span>
      {children}
      {error ? <span className="mt-1 block text-sm text-bad">{error}</span> : hint ? <span className="mt-1 block text-sm text-fg-3">{hint}</span> : null}
    </>
  );
  return group ? <div role="group" aria-label={label} className="block">{body}</div> : <label className="block">{body}</label>;
}

export function Card({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...p} className={cx('rounded-card border border-line bg-surface', className)} />;
}

export type Crumb = { label: string; href?: string };

/** Trail back up the hierarchy (Projects › Project › Run). The last crumb is the current page and is not a link. */
export function Breadcrumbs({ items, className }: { items: Crumb[]; className?: string }) {
  if (!items.length) return null;
  return (
    <nav aria-label="Breadcrumb" className={cx('min-w-0 text-sm text-fg-3', className)}>
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${i}-${c.label}`} className="flex min-w-0 items-center gap-1.5">
              {c.href && !last ? (
                <Link href={c.href} className="max-w-[240px] truncate rounded-[5px] px-0.5 transition-colors hover:text-fg">
                  {i === 0 && <Icon name="chevron" className="mr-1 inline h-3 w-3 rotate-180 align-[-1px]" />}{c.label}
                </Link>
              ) : (
                <span aria-current={last ? 'page' : undefined} className={cx('max-w-[280px] truncate', last && 'text-fg-2')}>{c.label}</span>
              )}
              {!last && <span aria-hidden className="text-fg-3/60">/</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function PageHeader({ title, subtitle, actions, crumbs }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode; crumbs?: Crumb[] }) {
  return (
    <div className="mb-6">
      {crumbs && <Breadcrumbs items={crumbs} className="mb-3" />}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">{title}</h1>
          {subtitle && <p className="mt-1 text-base text-fg-2">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent'; children: React.ReactNode }) {
  const tones = {
    neutral: 'bg-surface-2 text-fg-2', ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn',
    bad: 'bg-bad-soft text-bad', info: 'bg-info-soft text-info', accent: 'bg-accent-soft text-accent',
  };
  return <span className={cx('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>;
}

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : 'Something went wrong.';
  return <div role="alert" className="rounded-ctl border border-line bg-bad-soft px-3 py-2 text-base text-bad">{msg}</div>;
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }) {
  return (
    <Card className="flex flex-col items-center px-6 py-12 text-center">
      <p className="text-md font-medium">{title}</p>
      {body && <p className="mt-1 max-w-sm text-base text-fg-2">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </Card>
  );
}

/** Inline loader: a two-tone ring with a soft accent glow, plus a quiet label. */
export function Spinner({ label = 'Loading', className }: { label?: string; className?: string }) {
  return (
    <div role="status" aria-live="polite" className={cx('flex flex-col items-center justify-center gap-3 py-12', className)}>
      <Ring />
      <span className="text-sm text-fg-3">{label}<span className="inline-block w-4 text-left after:animate-pulse after:content-['…']" /></span>
    </div>
  );
}

export function Ring({ size = 28 }: { size?: number }) {
  return (
    <span className="relative inline-block" style={{ width: size, height: size }} aria-hidden>
      <span className="absolute inset-0 rounded-full border-[2.5px] border-line-2" />
      <span className="absolute inset-0 animate-orbit rounded-full border-[2.5px] border-transparent border-r-accent/40 border-t-accent" />
      <span className="absolute inset-[-6px] animate-pulse rounded-full bg-accent/10 blur-md" />
    </span>
  );
}

/** Full-screen boot loader: the brand mark breathing inside an orbiting ring. */
export function AppLoader({ label = 'Loading your workspace' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="grid min-h-screen place-items-center bg-bg">
      <div className="flex flex-col items-center gap-5 animate-fade-in">
        <span className="relative grid h-16 w-16 place-items-center">
          <span className="absolute inset-0 animate-orbit-slow rounded-full border-2 border-transparent border-l-accent/30 border-t-accent" />
          <span className="absolute inset-2 rounded-full bg-accent/15 blur-lg" />
          <span className="relative grid h-9 w-9 animate-logo-pulse place-items-center rounded-[10px] bg-ink text-ink-fg shadow-lg"><Icon name="zap" className="h-5 w-5" /></span>
        </span>
        <div className="text-center">
          <p className="text-base font-semibold tracking-tight">CreatorFlow AI</p>
          <p className="mt-0.5 text-sm text-fg-3">{label}…</p>
        </div>
      </div>
    </div>
  );
}

/** Shimmering placeholder block for content that is still loading. */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cx('block animate-shimmer rounded-ctl bg-[length:200%_100%] bg-gradient-to-r from-surface-2 via-surface-3 to-surface-2', className)} />;
}

export const PLATFORM_LABEL: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };
export const MODE_LABEL: Record<string, string> = { cheap: 'Cheap', motion: 'Motion', premium: 'Premium' };

export function PlatformPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {Object.entries(PLATFORM_LABEL).map(([k, label]) => {
        const on = value.includes(k);
        return (
          <button
            type="button"
            key={k}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== k) : [...value, k])}
            className={cx('h-8 rounded-ctl border px-3 text-sm', on ? 'border-accent bg-accent-soft text-fg' : 'border-line-2 bg-surface text-fg-2 hover:bg-surface-2')}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
