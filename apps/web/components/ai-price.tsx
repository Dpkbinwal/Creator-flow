'use client';
// FR-AI-07: an admin's own price and daily limit per provider, on top of the built-in catalog. Cost estimates and
// budget holds use the new values from the next call. "Reset" goes back to the catalog.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api, type AiProviderView, type Price } from '../lib/api';
import { priceText } from './ai';
import { confirmDialog } from './confirm';
import { Badge, Button, Input } from './ui';

const PROVIDERS_KEY = ['ai-providers'];
const UNIT: Record<Exclude<Price['kind'], 'free' | 'tokens'>, string> = {
  per_image: 'per image', per_1k_chars: 'per 1,000 characters', per_second: 'per second of video', per_minute: 'per minute of audio',
};
const num = (s: string) => (s.trim() === '' ? NaN : Number(s));
const usdOk = (n: number) => Number.isFinite(n) && n >= 0 && n <= 10_000;

/** The price line: effective price, a "Custom" badge, and (for admins) an inline editor. */
export function PriceLine({ p, isAdmin }: { p: AiProviderView; isAdmin: boolean }) {
  const [editing, setEditing] = useState(false);
  const custom = p.override !== null;
  return (
    <div className="space-y-1">
      <p className="flex flex-wrap items-center gap-1.5 text-sm text-fg-2">
        <span>{priceText(p.price, p.tier, p.limits.rpd)}</span>
        {custom && <Badge tone="info">Custom</Badge>}
        {isAdmin && p.tier !== 'local' && !editing && (
          <button type="button" className="text-xs text-accent underline-offset-2 hover:underline" onClick={() => setEditing(true)}>
            Edit price
          </button>
        )}
      </p>
      {custom && !editing && <p className="text-xs text-fg-3">Catalog: {priceText(p.catalog.price, p.tier, p.catalog.limits.rpd)}</p>}
      {editing && <PriceEditor p={p} onDone={() => setEditing(false)} />}
    </div>
  );
}

function PriceEditor({ p, onDone }: { p: AiProviderView; onDone: () => void }) {
  const qc = useQueryClient();
  const id = useId();
  const kind = p.catalog.price.kind;
  const cur = p.price;
  const [free, setFree] = useState(cur.kind === 'free');
  const [inPerM, setIn] = useState(cur.kind === 'tokens' ? String(cur.inPerM) : p.catalog.price.kind === 'tokens' ? String(p.catalog.price.inPerM) : '');
  const [outPerM, setOut] = useState(cur.kind === 'tokens' ? String(cur.outPerM) : p.catalog.price.kind === 'tokens' ? String(p.catalog.price.outPerM) : '');
  const [usd, setUsd] = useState('usd' in cur ? String(cur.usd) : 'usd' in p.catalog.price ? String(p.catalog.price.usd) : '');
  const [noCap, setNoCap] = useState(p.limits.rpd === undefined);
  const [rpd, setRpd] = useState(p.limits.rpd !== undefined ? String(p.limits.rpd) : '');
  const [error, setError] = useState<string | null>(null);
  const done = () => { qc.invalidateQueries({ queryKey: PROVIDERS_KEY }); qc.invalidateQueries({ queryKey: ['ai-routes'] }); onDone(); };

  const save = useMutation({
    mutationFn: async (body: { price?: Price; rpd?: number | null }) => api(`/ai/providers/${p.id}/override`, { method: 'PUT', body }),
    onSuccess: done,
  });
  const reset = useMutation({ mutationFn: async () => api(`/ai/providers/${p.id}/override`, { method: 'DELETE' }), onSuccess: done });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    let price: Price | undefined;
    if (free || kind === 'free') price = { kind: 'free' };
    else if (kind === 'tokens') {
      const a = num(inPerM), b = num(outPerM);
      if (!usdOk(a) || !usdOk(b)) return setError('Enter both token prices in USD per million (0 to 10,000).');
      price = { kind: 'tokens', inPerM: a, outPerM: b };
    } else {
      const u = num(usd);
      if (!usdOk(u)) return setError('Enter a price in USD (0 to 10,000).');
      price = { kind, usd: u };
    }
    let limit: number | null = null;
    if (!noCap) {
      const r = num(rpd);
      if (!Number.isInteger(r) || r < 0) return setError('The daily limit is a whole number of requests (0 or more), or tick “No daily cap”.');
      limit = r;
    }
    setError(null);
    save.mutate({ price, rpd: limit });
  }

  const err = error ?? (save.error instanceof Error ? save.error.message : reset.error instanceof Error ? reset.error.message : null);
  return (
    <form onSubmit={submit} className="space-y-2 rounded-ctl border border-line bg-surface-2 p-3" aria-label={`Price for ${p.label}`}>
      {kind !== 'free' && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={free} onChange={(e) => setFree(e.target.checked)} /> Free for this workspace
        </label>
      )}
      {!free && kind === 'tokens' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-xs text-fg-3" htmlFor={`${id}-in`}>Input, $ per 1M tokens
            <Input id={`${id}-in`} inputMode="decimal" value={inPerM} onChange={(e) => setIn(e.target.value)} className="h-8 font-mono text-sm" />
          </label>
          <label className="space-y-1 text-xs text-fg-3" htmlFor={`${id}-out`}>Output, $ per 1M tokens
            <Input id={`${id}-out`} inputMode="decimal" value={outPerM} onChange={(e) => setOut(e.target.value)} className="h-8 font-mono text-sm" />
          </label>
        </div>
      )}
      {!free && kind !== 'tokens' && kind !== 'free' && (
        <label className="block space-y-1 text-xs text-fg-3" htmlFor={`${id}-usd`}>$ {UNIT[kind]}
          <Input id={`${id}-usd`} inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} className="h-8 font-mono text-sm" />
        </label>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-xs text-fg-3" htmlFor={`${id}-rpd`}>Requests per day
          <Input id={`${id}-rpd`} inputMode="numeric" disabled={noCap} value={noCap ? '' : rpd} onChange={(e) => setRpd(e.target.value)} className="h-8 w-32 font-mono text-sm" />
        </label>
        <label className="flex items-center gap-2 pb-1.5 text-sm">
          <input type="checkbox" checked={noCap} onChange={(e) => setNoCap(e.target.checked)} /> No daily cap
        </label>
      </div>
      <p className="text-xs text-fg-3">Applies to the next cost estimate and call. Catalog: {priceText(p.catalog.price, p.tier, p.catalog.limits.rpd)}</p>
      {err && <p className="text-sm text-bad" role="alert">{err}</p>}
      <div className="flex flex-wrap gap-1.5">
        <Button type="submit" className="h-8 text-sm" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save price'}</Button>
        <Button type="button" variant="ghost" className="h-8 text-sm" onClick={onDone}>Cancel</Button>
        {p.override && (
          <Button type="button" variant="ghost" className="h-8 text-sm text-fg-3" disabled={reset.isPending}
            onClick={async () => (await confirmDialog({ title: `Reset ${p.label} to the catalog price?`, body: 'Estimates and budget holds go back to the built-in price and daily limit.', confirmLabel: 'Reset' })) && reset.mutate()}>
            Reset to catalog
          </Button>
        )}
      </div>
    </form>
  );
}
