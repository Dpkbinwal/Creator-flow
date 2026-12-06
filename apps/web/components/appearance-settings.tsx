'use client';
import { DEFAULT_APPEARANCE, PALETTES, UI_FONTS, UI_SCALES, type AppearancePrefs } from '@cf/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { api, type Me, type ThemePref } from '../lib/api';
import { applyAppearance, resolveTheme } from '../lib/theme';
import { Icon, type IconName } from './icons';
import { Card, ErrorBanner } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
type Palette = (typeof PALETTES)[number];

const PALETTE_LABEL: Record<Palette, string> = {
  creatorflow: 'CreatorFlow', studio: 'Studio', canopy: 'Canopy', current: 'Current', hearth: 'Hearth', orchid: 'Orchid',
};
/** Swatch colours (bg, accent) for each palette. Fixed on purpose: they preview palettes not on screen. Keep in step with globals.css. */
const SWATCH: Record<'light' | 'dark', Record<Palette, [string, string]>> = {
  light: { creatorflow: ['#fafafa', '#5a46d4'], studio: ['#f7f8fa', '#2558d9'], canopy: ['#f9f8f4', '#7a6512'], current: ['#f6f9f9', '#0f766e'], hearth: ['#f8f9f6', '#3f7a1f'], orchid: ['#fbf7fa', '#b42a7a'] },
  dark: { creatorflow: ['#0c0c0e', '#9e91f7'], studio: ['#0b0d12', '#6f9bff'], canopy: ['#0f0e0a', '#d9b648'], current: ['#0a0f10', '#3cc9bb'], hearth: ['#0c0f0a', '#7fc955'], orchid: ['#100b0f', '#f07ac0'] },
};
const MODES: { id: ThemePref; label: string; icon: IconName }[] = [
  { id: 'light', label: 'Light', icon: 'sun' },
  { id: 'dark', label: 'Dark', icon: 'moon' },
  { id: 'system', label: 'System', icon: 'monitor' },
];
const FONT_LABEL: Record<(typeof UI_FONTS)[number], string> = { geist: 'Geist', inter: 'Inter', system: 'System' };

type Change = { themePref?: ThemePref; appearance?: Partial<AppearancePrefs> };

/** Settings → Appearance: mode, palette per mode, glass, pinned sidebar, font and UI scale. Applies instantly, saves in the background. */
export function AppearanceSettings({ me }: { me: Me }) {
  const qc = useQueryClient();
  const before = useRef<Me | null>(null);
  const pending = useRef(0);
  const save = useMutation({
    mutationFn: (c: Change) => api<Me>('/me', { method: 'PATCH', body: c }),
    onMutate: (c) => {
      const prev = qc.getQueryData<Me>(['me']) ?? me;
      pending.current += 1;
      before.current ??= prev; // first in a burst of changes: the state to go back to if a save fails
      const next: Me = { ...prev, themePref: c.themePref ?? prev.themePref, appearance: { ...prev.appearance, ...c.appearance } };
      applyAppearance(next.themePref, next.appearance);
      qc.setQueryData(['me'], next);
    },
    onError: () => {
      const b = before.current;
      if (b) { applyAppearance(b.themePref, b.appearance); qc.setQueryData(['me'], b); }
    },
    // Only the last save of a burst writes the server copy back, so an earlier reply never undoes a later click.
    onSuccess: (r) => { if (pending.current === 1) qc.setQueryData(['me'], r.data); },
    onSettled: () => { pending.current -= 1; if (pending.current === 0) before.current = null; },
  });

  const a = me.appearance;
  const set = (appearance: Partial<AppearancePrefs>) => save.mutate({ appearance });
  const isDefault = me.themePref === 'system' && (Object.keys(DEFAULT_APPEARANCE) as (keyof AppearancePrefs)[]).every((k) => a[k] === DEFAULT_APPEARANCE[k]);
  const shown = resolveTheme(me.themePref);

  return (
    <Card className="divide-y divide-line p-0">
      <Row label="Theme" hint={me.themePref === 'system' ? `Following your device (${shown} now)` : undefined}>
        <Segmented label="Theme" value={me.themePref} options={MODES} onChange={(themePref) => save.mutate({ themePref })} />
      </Row>
      <Row label="Glass mode" hint="Translucent panels over a soft tinted backdrop.">
        <Switch label="Glass mode" on={a.glass} onChange={(glass) => set({ glass })} />
      </Row>
      <Row label="Don't collapse the sidebar" hint="Keeps labels visible and turns off Ctrl+B and drag-to-collapse.">
        <Switch label="Don't collapse the sidebar" on={a.sidebarPinned} onChange={(sidebarPinned) => set({ sidebarPinned })} />
      </Row>
      {(['light', 'dark'] as const).map((mode) => {
        const key = mode === 'light' ? 'lightPalette' : 'darkPalette';
        return (
          <div key={mode} className="px-4 py-3.5">
            <p className="mb-2.5 flex items-center gap-2 text-sm font-medium capitalize">
              {mode}
              {shown === mode && <span className="rounded-full bg-accent-soft px-1.5 text-[11px] font-normal leading-[18px] text-accent">On screen</span>}
            </p>
            <div role="radiogroup" aria-label={`${mode} palette`} className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-1.5">
              {PALETTES.map((p) => {
                const on = a[key] === p;
                const [bg, accent] = SWATCH[mode][p];
                return (
                  <button key={p} type="button" role="radio" aria-checked={on} onClick={() => set({ [key]: p })}
                    className={cx('flex items-center gap-2.5 rounded-ctl border px-2.5 py-2 text-left text-sm transition-colors', on ? 'border-accent bg-accent-soft font-medium text-fg' : 'border-transparent text-fg-2 hover:bg-surface-2 hover:text-fg')}>
                    <span aria-hidden className="relative h-6 w-6 shrink-0 overflow-hidden rounded-full border border-line-2" style={{ background: bg }}>
                      <span className="absolute inset-0" style={{ background: `conic-gradient(from 90deg, ${accent} 0 25%, transparent 25% 100%)` }} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{PALETTE_LABEL[p]}</span>
                    {on && <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent" />}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      <Row label="Font">
        <Segmented label="Font" value={a.font} options={UI_FONTS.map((f) => ({ id: f, label: FONT_LABEL[f] }))} onChange={(font) => set({ font })} />
      </Row>
      <Row label="UI scale" hint="Text and spacing across the app.">
        <Segmented label="UI scale" value={a.scale} options={UI_SCALES.map((s) => ({ id: s, label: `${s}%` }))} onChange={(scale) => set({ scale })} />
      </Row>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1 empty:hidden"><ErrorBanner error={save.error} /></div>
        <button type="button" disabled={isDefault} onClick={() => save.mutate({ themePref: 'system', appearance: DEFAULT_APPEARANCE })}
          className="ml-auto inline-flex items-center gap-1.5 rounded-ctl px-2.5 py-1.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-40">
          <Icon name="retry" className="h-3.5 w-3.5" />Reset to default
        </button>
      </div>
    </Card>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-fg-3">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function Segmented<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string; icon?: IconName }[]; onChange: (v: T) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const idx = options.findIndex((o) => o.id === value);
  // Radio-group keyboard pattern: arrows move and select.
  const onKey = (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (idx + d + options.length) % options.length;
    onChange(options[n]!.id);
    refs.current[n]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKey} className="inline-flex rounded-ctl bg-surface-2 p-0.5">
      {options.map((o, i) => {
        const on = o.id === value;
        return (
          <button key={String(o.id)} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => onChange(o.id)}
            className={cx('inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-sm transition-colors', on ? 'bg-surface font-medium text-accent shadow-sm' : 'text-fg-2 hover:text-fg')}>
            {o.icon && <Icon name={o.icon} className="h-3.5 w-3.5" />}{o.label}
          </button>
        );
      })}
    </div>
  );
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={cx('flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', on ? 'bg-accent' : 'bg-line-2')}>
      <span className={cx('h-4 w-4 rounded-full shadow-sm transition-transform', on && 'translate-x-4')} style={{ background: 'var(--surface-base)' }} />
    </button>
  );
}
