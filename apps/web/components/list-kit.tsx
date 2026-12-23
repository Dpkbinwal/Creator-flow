'use client';
// Building blocks for the directory pages (Clients, Projects, Team): avatars, stat tiles, toolbar controls.
import { useEffect, useId, useState } from 'react';
import { Icon, type IconName } from './icons';
import { Card } from './ui';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export const initialsOf = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** A stable hue per name, so the same client always gets the same colour. */
const hueOf = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };

export function Avatar({ name, size = 'md', round }: { name: string; size?: 'sm' | 'md' | 'lg' | 'xl'; round?: boolean }) {
  const h = hueOf(name);
  const s = { sm: 'h-7 w-7 text-[10.5px]', md: 'h-9 w-9 text-xs', lg: 'h-11 w-11 text-sm', xl: 'h-14 w-14 text-base' }[size];
  return (
    <span aria-hidden className={cx('grid shrink-0 place-items-center font-semibold text-white', s, round ? 'rounded-full' : 'rounded-[10px]')}
      style={{ background: `linear-gradient(135deg, hsl(${h} 62% 52%), hsl(${(h + 40) % 360} 58% 38%))` }}>
      {initialsOf(name)}
    </span>
  );
}

export function StatTile({ label, value, hint, icon, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; icon: IconName; tone?: 'ok' | 'warn' | 'bad' | 'accent' }) {
  const ring = { ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad', accent: 'bg-accent-soft text-accent' }[tone ?? 'accent'];
  return (
    <Card className="flex items-center gap-3.5 p-4">
      <span className={cx('grid h-10 w-10 shrink-0 place-items-center rounded-[10px]', ring)}><Icon name={icon} className="h-[18px] w-[18px]" /></span>
      <span className="min-w-0">
        <span className="block text-xs text-fg-3">{label}</span>
        <span className="block font-mono text-[22px] font-semibold leading-7 tracking-tight">{value}</span>
        {hint && <span className="block truncate text-xs text-fg-3">{hint}</span>}
      </span>
    </Card>
  );
}

export function SearchBox({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  return (
    <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-2.5 focus-within:border-accent sm:max-w-[340px]">
      <Icon name="search" className="h-4 w-4 shrink-0 text-fg-3" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label} className="min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-3 focus:outline-none" />
      {value && <button type="button" onClick={() => onChange('')} aria-label="Clear search" className="rounded p-0.5 text-fg-3 hover:text-fg"><Icon name="x" className="h-3.5 w-3.5" /></button>}
    </label>
  );
}

/**
 * docs/35 G24: a type-to-search picker (for long lists such as clients), instead of a select that scrolls forever.
 * Picking a name sets its id; clearing the text goes back to "all".
 */
export function SearchPicker({ value, onChange, options, label, placeholder, icon = 'users' }: { value: string; onChange: (id: string) => void; options: [string, string][]; label: string; placeholder: string; icon?: IconName }) {
  const listId = useId();
  const current = options.find(([id]) => id === value)?.[1] ?? '';
  const [text, setText] = useState(current);
  useEffect(() => setText(current), [current]);
  return (
    <label className="flex h-9 w-full min-w-0 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-2.5 focus-within:border-accent sm:w-[220px]">
      <Icon name={icon} className="h-4 w-4 shrink-0 text-fg-3" />
      <input list={listId} value={text} placeholder={placeholder} aria-label={label} className="min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-3 focus:outline-none"
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          const hit = options.find(([, n]) => n.toLowerCase() === t.trim().toLowerCase());
          if (hit) onChange(hit[0]); else if (!t.trim()) onChange('');
        }} />
      {value && <button type="button" onClick={() => { setText(''); onChange(''); }} aria-label={`Clear ${label.toLowerCase()}`} className="rounded p-0.5 text-fg-3 hover:text-fg"><Icon name="x" className="h-3.5 w-3.5" /></button>}
      <datalist id={listId}>{options.map(([id, n]) => <option key={id} value={n} />)}</datalist>
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { id: T; label: string; count?: number }[]; label: string }) {
  return (
    // On a phone the options can be wider than the screen: the strip scrolls sideways instead of the page (NFR-UX-03).
    <div role="radiogroup" aria-label={label} className="inline-flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-ctl border border-line bg-surface-2 p-0.5 [scrollbar-width:none]">
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}
          className={cx('inline-flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 text-sm transition-colors', value === o.id ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}>
          {o.label}
          {o.count !== undefined && <span className={cx('rounded-full px-1.5 font-mono text-[10.5px] leading-4', value === o.id ? 'bg-surface-3 text-fg-2' : 'text-fg-3')}>{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export type View = 'grid' | 'list';
/** Grid / list toggle, remembered per page in this browser. */
export function useView(key: string, initial: View = 'grid') {
  const [view, setView] = useState<View>(initial);
  useEffect(() => { try { const v = localStorage.getItem(`cf:view:${key}`); if (v === 'grid' || v === 'list') setView(v); } catch { /* private mode */ } }, [key]);
  const set = (v: View) => { setView(v); try { localStorage.setItem(`cf:view:${key}`, v); } catch { /* private mode */ } };
  return [view, set] as const;
}

export function ViewToggle({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  return (
    <div role="radiogroup" aria-label="Layout" className="inline-flex h-9 items-center gap-0.5 rounded-ctl border border-line bg-surface-2 p-0.5">
      {(['grid', 'list'] as const).map((v) => (
        <button key={v} type="button" role="radio" aria-checked={view === v} aria-label={v === 'grid' ? 'Grid view' : 'List view'} title={v === 'grid' ? 'Grid view' : 'List view'} onClick={() => onChange(v)}
          className={cx('grid h-full w-8 place-items-center rounded-[6px] transition-colors', view === v ? 'bg-surface text-fg shadow-sm' : 'text-fg-3 hover:text-fg')}>
          <Icon name={v === 'grid' ? 'dashboard' : 'table'} className="h-4 w-4" />
        </button>
      ))}
    </div>
  );
}

/** "3 h ago", "yesterday", "12 Nov". */
export function fmtAgo(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return '—';
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 172800) return 'yesterday';
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Time until a future moment: "in 3 days", "in 5 h", "in 12 min"; a past moment reads "expired". */
export function fmtIn(iso: string, now = Date.now()) {
  const s = (new Date(iso).getTime() - now) / 1000;
  if (s <= 0) return 'expired';
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 2 * 86400) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / 86400)} days`;
}

export function NoMatches({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <Card className="flex flex-col items-center px-6 py-12 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="search" className="h-5 w-5" /></span>
      <p className="mt-3 font-medium">Nothing matches{query ? ` “${query}”` : ' these filters'}</p>
      <button type="button" onClick={onClear} className="mt-2 text-sm text-fg-2 underline-offset-4 hover:text-fg hover:underline">Clear filters</button>
    </Card>
  );
}

/** Illustrated empty state for a directory page. */
export function EmptyHero({ icon, title, body, action }: { icon: IconName; title: string; body: string; action?: React.ReactNode }) {
  return (
    <Card className="relative overflow-hidden px-6 py-14 text-center">
      <div aria-hidden className="absolute left-1/2 top-0 h-40 w-[480px] -translate-x-1/2 rounded-full bg-accent/10 blur-3xl" />
      <span className="relative mx-auto grid h-14 w-14 place-items-center rounded-[14px] border border-line bg-surface-2 text-accent"><Icon name={icon} className="h-6 w-6" /></span>
      <p className="relative mt-4 text-md font-semibold">{title}</p>
      <p className="relative mx-auto mt-1 max-w-md text-base text-fg-2">{body}</p>
      {action && <div className="relative mt-5 flex justify-center gap-2">{action}</div>}
    </Card>
  );
}

/** Floating bar at the bottom of the content area while a form has unsaved edits, so Save is always reachable. */
export function UnsavedBar({ show, saving, onSave, onReset, label = 'You have unsaved changes' }: { show: boolean; saving?: boolean; onSave: () => void; onReset: () => void; label?: string }) {
  if (!show) return null;
  return (
    <div role="region" aria-label="Unsaved changes"
      className="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-full border border-line-2 bg-surface/95 py-1.5 pl-4 pr-1.5 shadow-2xl backdrop-blur animate-pop-in md:left-[calc((100vw_+_var(--sb-w,0px))/2)]">
      <span className="flex items-center gap-2 whitespace-nowrap text-sm"><span className="h-2 w-2 animate-pulse rounded-full bg-warn" />{label}</span>
      <button type="button" onClick={onReset} className="h-8 rounded-full px-3 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">Reset</button>
      <button type="button" onClick={onSave} disabled={saving} className="h-8 rounded-full bg-ink px-4 text-sm font-medium text-ink-fg hover:opacity-90 disabled:opacity-50">{saving ? 'Saving…' : 'Save changes'}</button>
    </div>
  );
}
