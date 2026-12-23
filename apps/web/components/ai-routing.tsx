'use client';
// Run-mode presets (FR-AI-02) and the per-capability route: mode + ordered fallback list (FR-AI-01, FR-AI-03, FR-AI-04).
import { confirmDialog } from './confirm';
import { CAPABILITY_LABEL, PRESET_ROUTES, PRESETS, tierAllowed } from '@cf/shared';
import { useState } from 'react';
import type { AiProviderView, AiRoutesView, AiRouteView, Capability, Mode, Preset } from '../lib/api';
import { CAP_ICON, CAP_SHORT, cx, HealthDot, HEALTH, IconButton, MODE_HELP, PRESET_INFO, priceText, Segmented, skipReason, TIER_LABEL, TierBadge } from './ai';
import { Icon } from './icons';
import { Badge, Button, Card, Select } from './ui';

export function PresetSwitch({ routes, isAdmin, busy, onApply }: { routes: AiRoutesView; isAdmin: boolean; busy: boolean; onApply: (p: Preset) => void }) {
  const customized = routes.routes.filter((r) => r.customized);
  // docs/35 G29: All Local only where local engines can run (a GPU), or while it is the active preset.
  const presets = PRESETS.filter((p) => p !== 'all_local' || routes.machine.gpu || routes.preset === 'all_local');
  const choose = async (p: Preset) => {
    if (p === routes.preset && !customized.length) return;
    if (customized.length) {
      const names = customized.map((r) => CAP_SHORT[r.capability]).join(', ');
      if (!(await confirmDialog({ title: `Apply ${PRESET_INFO[p].label}?`, body: `This resets the route for every job, including ${customized.length} you customized (${names}).`, confirmLabel: 'Apply preset', tone: 'warn', icon: 'route' }))) return;
    }
    onApply(p);
  };
  return (
    <div>
      <div role="radiogroup" aria-label="Run mode preset" className={cx('grid gap-2', presets.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
        {presets.map((p) => {
          const on = routes.preset === p;
          const noGpu = p === 'all_local' && !routes.machine.gpu;
          const disabled = !isAdmin || busy || noGpu;
          return (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={disabled}
              onClick={() => choose(p)}
              aria-describedby={`preset-${p}-desc`}
              className={cx(
                'flex flex-col items-start rounded-ctl border px-3.5 py-3 text-left transition-colors',
                on ? 'border-accent bg-accent-soft' : 'border-line-2 bg-surface',
                !disabled && !on && 'hover:bg-surface-2',
                disabled && !on && 'cursor-not-allowed opacity-60',
                disabled && on && 'cursor-default',
              )}
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-medium">
                  <span className={cx('grid h-4 w-4 place-items-center rounded-full border', on ? 'border-accent' : 'border-line-2')} aria-hidden>
                    {on && <span className="h-2 w-2 rounded-full bg-accent" />}
                  </span>
                  {PRESET_INFO[p].label}
                </span>
                {on && <span className="text-xs text-accent">{customized.length ? `Active · ${customized.length} customized` : 'Active'}</span>}
              </span>
              <span id={`preset-${p}-desc`} className="mt-1 text-sm text-fg-2">
                {noGpu ? <><span className="text-warn">Unavailable: no local engines are running.</span> {PRESET_INFO[p].body}</> : PRESET_INFO[p].body}
              </span>
            </button>
          );
        })}
      </div>
      {isAdmin && customized.length > 0 && (
        <p className="mt-2 text-sm text-fg-3">
          {customized.length} of {routes.routes.length} jobs differ from {PRESET_INFO[routes.preset].label}.{' '}
          <button type="button" className="text-fg-2 underline underline-offset-2 hover:text-fg disabled:opacity-50" disabled={busy} onClick={() => choose(routes.preset)}>
            Reapply {PRESET_INFO[routes.preset].label}
          </button>
        </p>
      )}
    </div>
  );
}

const same = (a: { mode: Mode; order: string[] }, b: { mode: Mode; order: string[] }) => a.mode === b.mode && a.order.join() === b.order.join();

export function RouteCard({ route, preset, providers, isAdmin, saving, onSave }: {
  route: AiRouteView; preset: Preset; providers: AiProviderView[]; isAdmin: boolean; saving: boolean;
  onSave: (r: { capability: Capability; mode: Mode; order: string[] }) => Promise<unknown>;
}) {
  // Edits are staged locally and saved together, so a reorder is one change, not three.
  const [draft, setDraft] = useState<{ mode: Mode; order: string[] } | null>(null);
  const [addId, setAddId] = useState('');
  const cur = draft ?? { mode: route.mode, order: route.order };
  const dirty = !!draft && !same(draft, route);
  const byId = new Map(providers.map((p) => [p.id, p]));
  const candidates = providers.filter((p) => p.capabilities.includes(route.capability) && !cur.order.includes(p.id));
  const presetRoute = PRESET_ROUTES[preset][route.capability];
  const differsFromPreset = route.customized || (dirty && !same(cur, presetRoute));
  const chosen = cur.order.find((id) => !skipReason(byId.get(id), cur.mode));
  const set = (next: Partial<{ mode: Mode; order: string[] }>) => setDraft({ ...cur, ...next });
  const move = (i: number, d: -1 | 1) => {
    const o = [...cur.order];
    [o[i], o[i + d]] = [o[i + d], o[i]];
    set({ order: o });
  };
  /** "Use this": move the provider to position 1 and, if the mode blocks its tier, switch to the mode it needs.
   *  Staged like any other edit, so it still needs Save. */
  const useThis = (id: string) => {
    const p = byId.get(id);
    const mode = p && !tierAllowed(p.tier, cur.mode) ? (p.tier as Mode) : cur.mode;
    set({ mode, order: [id, ...cur.order.filter((x) => x !== id)] });
  };
  const label = CAP_SHORT[route.capability];

  return (
    <Card className={cx('flex flex-col', dirty && 'border-accent/60')} role="group" aria-label={`${label} route`}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-surface-2 text-fg-2"><Icon name={CAP_ICON[route.capability]} /></span>
          <div className="min-w-0">
            <h3 className="flex flex-wrap items-center gap-2 font-medium">
              {label}
              {differsFromPreset && <Badge tone="accent">Customized</Badge>}
              {dirty && <Badge tone="warn">Unsaved</Badge>}
            </h3>
            <p className="truncate text-sm text-fg-3">{CAPABILITY_LABEL[route.capability]}</p>
          </div>
        </div>
        {isAdmin && (route.customized || dirty) && (
          <Button
            variant="ghost"
            className="h-8 px-2.5 text-sm"
            disabled={saving}
            onClick={() => { setDraft(null); if (route.customized) onSave({ capability: route.capability, ...presetRoute }).catch(() => { /* shown by the page */ }); }}
          >
            Reset to {PRESET_INFO[preset].label}
          </Button>
        )}
      </div>

      <div className="flex-1 space-y-3 px-4 py-3.5">
        <div>
          <Segmented
            label={`Mode for ${label}`}
            value={cur.mode}
            disabled={!isAdmin || saving}
            onChange={(m) => set({ mode: m })}
            options={(['local', 'cloud_free', 'cloud_paid'] as Mode[]).map((m) => ({ value: m, label: TIER_LABEL[m] }))}
          />
          <p className="mt-1.5 text-sm text-fg-2">{MODE_HELP[cur.mode]}</p>
        </div>

        <ol className="space-y-1.5" aria-label={`${label} fallback order`}>
          {cur.order.map((id, i) => {
            const p = byId.get(id);
            const why = skipReason(p, cur.mode);
            const tierBlocked = !!p && !tierAllowed(p.tier, cur.mode);
            return (
              <li key={id} className={cx('flex items-center gap-2.5 rounded-ctl border px-2.5 py-2', id === chosen ? 'border-accent/50 bg-accent-soft' : 'border-line', tierBlocked && 'bg-surface-2')}>
                <span className="w-4 shrink-0 text-center font-mono text-xs text-fg-3">{i + 1}</span>
                {p ? <HealthDot status={p.health.status} /> : <span className="h-2 w-2" />}
                <div className={cx('min-w-0 flex-1', tierBlocked && 'opacity-60')}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-medium">{p?.label ?? id}</span>
                    {p && <TierBadge tier={p.tier} />}
                    {id === chosen && <span className="text-xs font-medium text-accent">Used next</span>}
                  </div>
                  <p className="truncate text-xs text-fg-3">
                    {why ?? (p ? `${HEALTH[p.health.status].label}${p.health.latencyMs !== null ? ` · ${p.health.latencyMs} ms` : ''} · ${priceText(p.price, p.tier, p.limits.rpd)}` : '')}
                  </p>
                </div>
                {isAdmin && (
                  <span className="flex shrink-0 items-center">
                    {id !== chosen && p && (
                      <Button
                        variant="ghost"
                        className="mr-1 h-7 px-2 text-xs"
                        disabled={saving}
                        title={tierBlocked ? `Move to 1st and switch this job to ${TIER_LABEL[p.tier as Mode]}` : 'Move to 1st'}
                        aria-label={`Use ${p.label} for ${label}`}
                        onClick={() => useThis(id)}
                      >
                        Use this
                      </Button>
                    )}
                    <IconButton label={`Move ${p?.label ?? id} up`} icon={<Icon name="up" className="h-3.5 w-3.5" />} disabled={i === 0 || saving} onClick={() => move(i, -1)} />
                    <IconButton label={`Move ${p?.label ?? id} down`} icon={<Icon name="down" className="h-3.5 w-3.5" />} disabled={i === cur.order.length - 1 || saving} onClick={() => move(i, 1)} />
                    <IconButton label={`Remove ${p?.label ?? id} from ${label}`} icon={<Icon name="x" className="h-3.5 w-3.5" />} disabled={saving} onClick={() => set({ order: cur.order.filter((x) => x !== id) })} className="hover:text-bad" />
                  </span>
                )}
              </li>
            );
          })}
          {cur.order.length === 0 && <li className="rounded-ctl border border-dashed border-line-2 px-3 py-3 text-sm text-fg-3">No providers in this list.</li>}
        </ol>

        {!chosen && (
          <p className="flex gap-2 rounded-ctl border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-fg-2" role="status">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
            <span>No provider can take this job right now. Steps that need {label.toLowerCase()} wait with “No AI provider available” until one is healthy, allowed by the mode, or added here.</span>
          </p>
        )}

        {isAdmin && candidates.length > 0 && (
          <div className="flex gap-2">
            <Select aria-label={`Add a provider to ${label}`} value={addId} onChange={(e) => setAddId(e.target.value)} className="h-8 text-sm" disabled={saving}>
              <option value="">Add a provider…</option>
              {candidates.map((p) => <option key={p.id} value={p.id}>{p.label} · {TIER_LABEL[p.tier]}</option>)}
            </Select>
            <Button variant="secondary" className="h-8 shrink-0 px-2.5 text-sm" disabled={!addId || saving} onClick={() => { set({ order: [...cur.order, addId] }); setAddId(''); }}>
              <Icon name="plus" className="h-3.5 w-3.5" />Add
            </Button>
          </div>
        )}
      </div>

      {isAdmin && dirty && (
        <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          <Button variant="ghost" className="h-8 text-sm" disabled={saving} onClick={() => setDraft(null)}>Discard</Button>
          <Button className="h-8 text-sm" disabled={saving} onClick={async () => { try { await onSave({ capability: route.capability, ...cur }); setDraft(null); } catch { /* shown by the page */ } }}>
            {saving ? 'Saving…' : `Save ${label.toLowerCase()} route`}
          </Button>
        </div>
      )}
    </Card>
  );
}
