'use client';
// Providers & keys (FR-AI-05 health panel, FR-AI-06 keys) and the simulation lab.
// Keys go to the server once and are never shown again: inputs are type=password, cleared after saving,
// and only the server's mask is displayed.
import { confirmDialog } from './confirm';
import { CAPABILITIES, SIM_FAULTS } from '@cf/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api, ApiError, type AiProviderView, type Capability, type KeySaved, type KeyTestResult, type SimFault } from '../lib/api';
import { useIsStaff } from '../lib/session';
import {
  BREAKER_LABEL, CAP_SHORT, clockTime, cx, ERROR_WORDS, FAULT_LABEL, HEALTH, HealthDot, HealthLabel, Meter, quotaLeft, Segmented, shortDate, TierBadge,
} from './ai';
import { PriceLine } from './ai-price';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Input, Select } from './ui';

export const PROVIDERS_KEY = ['ai-providers'];
const monogram = (p: AiProviderView) => p.vendor.replace(/\(.*\)/, '').trim().split(/[\s.·]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const needsAttention = (p: AiProviderView) => ['down', 'circuit_open', 'degraded'].includes(p.health.status) || p.breaker !== 'closed' || p.simFault !== 'none' || quotaLeft(p) <= 0 || (p.key !== null && !p.key.configured);

type Filter = 'all' | 'attention' | Capability;

export function ProviderList({ providers, isAdmin }: { providers: AiProviderView[]; isAdmin: boolean }) {
  const [filter, setFilter] = useState<Filter>('all');
  const shown = providers.filter((p) => (filter === 'all' ? true : filter === 'attention' ? needsAttention(p) : p.capabilities.includes(filter)));
  const count = (f: Filter) => providers.filter((p) => (f === 'all' ? true : f === 'attention' ? needsAttention(p) : p.capabilities.includes(f))).length;
  return (
    <>
      <div className="mb-3 overflow-x-auto">
        <Segmented<Filter>
          label="Filter providers"
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All ${count('all')}` },
            { value: 'attention', label: `Needs attention ${count('attention')}` },
            ...CAPABILITIES.map((c) => ({ value: c as Filter, label: `${CAP_SHORT[c]} ${count(c)}` })),
          ]}
        />
      </div>
      <Card className="divide-y divide-line">
        {shown.map((p) => <ProviderRow key={p.id} p={p} isAdmin={isAdmin} />)}
        {shown.length === 0 && <p className="px-4 py-10 text-center text-base text-fg-3">{filter === 'attention' ? 'Every provider is healthy. Nothing needs attention.' : 'No providers match this filter.'}</p>}
      </Card>
    </>
  );
}

function ProviderRow({ p, isAdmin }: { p: AiProviderView; isAdmin: boolean }) {
  const qc = useQueryClient();
  const staff = useIsStaff();
  const inputId = useId();
  const [editing, setEditing] = useState(false);
  const [keyValue, setKeyValue] = useState('');
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [test, setTest] = useState<KeyTestResult | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: PROVIDERS_KEY });

  const save = useMutation({
    mutationFn: async (key: string) => (await api<KeySaved>(`/ai/providers/${p.id}/key`, { method: 'PUT', body: { key } })).data,
    onSuccess: (d) => {
      setKeyValue('');
      setEditing(false);
      setTest(null);
      setNote({ tone: 'ok', text: `Key saved on the server. Only ${d.masked} is ever shown again.` });
      refresh();
    },
    onError: () => setKeyValue(''), // never keep a rejected key around in the page either
  });
  const remove = useMutation({
    mutationFn: async () => api(`/ai/providers/${p.id}/key`, { method: 'DELETE' }),
    onSuccess: () => { setTest(null); setNote({ tone: 'ok', text: 'Key removed. Calls skip this provider until a new key is added.' }); refresh(); },
  });
  const runTest = useMutation({
    mutationFn: async () => (await api<KeyTestResult>(`/ai/providers/${p.id}/test`, { method: 'POST' })).data,
    onMutate: () => { setTest(null); setNote(null); },
    onSuccess: (d) => { setTest(d); refresh(); },
  });

  function submitKey(e: React.FormEvent) {
    e.preventDefault();
    const v = keyValue.trim();
    if (v.length < 8) { setInputError('That key looks too short. Paste the full key.'); return; }
    setInputError(null);
    save.mutate(v);
  }

  const local = p.key === null;
  const h = p.health;
  const quotaPct = p.quota.limit ? p.quota.used / p.quota.limit : 0;
  const busy = save.isPending || remove.isPending || runTest.isPending;
  const err = save.error ?? remove.error ?? runTest.error;

  return (
    <div role="group" aria-label={p.label} className="grid gap-x-6 gap-y-4 px-4 py-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,0.85fr)_minmax(0,1.25fr)]">
      {/* Identity, price and licence */}
      <div className="flex min-w-0 gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-ctl bg-surface-2 font-mono text-xs font-semibold text-fg-2" aria-hidden>{monogram(p) || '·'}</span>
        <div className="min-w-0 space-y-1">
          <p className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{p.label}</span>
            <TierBadge tier={p.tier} />
            {!p.licence.commercial && <Badge tone="bad">Non-commercial licence</Badge>}
            {p.simFault !== 'none' && <Badge tone="warn">Test fault: {FAULT_LABEL[p.simFault].replace(/ \(.*\)$/, '')}</Badge>}
          </p>
          <p className="truncate text-sm text-fg-3"><span>{p.vendor}</span> · <span className="font-mono text-xs">{p.model}</span></p>
          <PriceLine p={p} isAdmin={isAdmin} />
          <p className="text-xs text-fg-3">
            {p.capabilities.map((c) => CAP_SHORT[c]).join(' · ')} · Licence: {p.licence.name}{p.licence.commercial ? '' : ' (not for client work)'}
          </p>
        </div>
      </div>

      {/* Health and circuit breaker */}
      <div className="min-w-0 space-y-1 text-sm">
        <p className="text-xs text-fg-3">Health</p>
        <p className="flex flex-wrap items-center gap-x-2"><HealthLabel status={h.status} />{h.latencyMs !== null && <span className="font-mono text-xs text-fg-2">{h.latencyMs} ms</span>}</p>
        {h.reason && <p className={cx('text-sm', HEALTH[h.status].tone === 'bad' ? 'text-bad' : 'text-fg-2')}>{h.reason}</p>}
        {/* docs/35 G29: breaker states are for platform staff; customers only hear about a pause, in plain words. */}
        {staff ? (
          <p className="text-xs text-fg-3">
            Circuit breaker: <span className={cx(p.breaker === 'open' ? 'text-bad' : p.breaker === 'half_open' ? 'text-warn' : 'text-fg-2')}>{BREAKER_LABEL[p.breaker]}</span>
          </p>
        ) : p.breaker !== 'closed' ? (
          <p className="text-xs text-warn">Paused after repeated errors: we try it again shortly and use a backup meanwhile.</p>
        ) : null}
        <p className="text-xs text-fg-3">Checked {clockTime(h.checkedAt)}</p>
      </div>

      {/* Today's quota */}
      <div className="min-w-0 space-y-1.5 text-sm">
        <p className="text-xs text-fg-3">Today</p>
        {p.quota.limit !== null ? (
          <>
            <p><span className="font-mono">{p.quota.used.toLocaleString('en-US')}</span><span className="text-fg-3"> / {p.quota.limit.toLocaleString('en-US')} requests</span></p>
            <Meter value={p.quota.used} max={p.quota.limit} tone={quotaPct >= 1 ? 'bad' : quotaPct >= 0.8 ? 'warn' : 'accent'} label={`${p.label} requests today`} />
            <p className="text-xs text-fg-3">{quotaPct >= 1 ? 'Used up · ' : ''}Resets {clockTime(p.quota.resetAt).slice(0, 5)}</p>
          </>
        ) : (
          <p><span className="font-mono">{p.quota.used.toLocaleString('en-US')}</span><span className="text-fg-3"> calls · no daily cap</span></p>
        )}
      </div>

      {/* Key */}
      <div className="min-w-0 space-y-2 text-sm md:col-span-2 xl:col-span-1">
        <p className="text-xs text-fg-3">API key</p>
        {local ? (
          <div className="space-y-0.5">
            <p className="flex items-center gap-2 text-fg-2"><Icon name="cpu" className="h-4 w-4 shrink-0 text-fg-3" />Local, no key</p>
            <p className="text-xs text-fg-3">
              Engine: {h.status === 'up' || h.status === 'degraded' ? `running${p.needsGpu ? ' on the GPU' : ' on the CPU'}` : `${HEALTH[h.status].label}${h.reason ? `: ${h.reason.replace(/^unavailable:\s*/i, '')}` : p.needsGpu ? ': needs an NVIDIA GPU' : ''}`}
            </p>
          </div>
        ) : editing ? (
          <form onSubmit={submitKey} className="space-y-1.5">
            <label htmlFor={inputId} className="sr-only">New key for {p.label}</label>
            <div className="flex gap-2">
              <Input
                id={inputId}
                type="password"
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                placeholder={p.keyHint ? `Paste a new key (${p.keyHint})` : 'Paste a new key'}
                value={keyValue}
                onChange={(e) => setKeyValue(e.target.value)}
                className="h-8 min-w-0 font-mono text-sm"
                autoFocus
              />
              <Button type="submit" className="h-8 shrink-0 text-sm" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save key'}</Button>
              <Button type="button" variant="ghost" className="h-8 shrink-0 px-2 text-sm" onClick={() => { setEditing(false); setKeyValue(''); setInputError(null); save.reset(); }}>Cancel</Button>
            </div>
            {inputError && <p className="text-sm text-bad">{inputError}</p>}
            <p className="text-xs text-fg-3">Sent once to the server vault. It is never shown again.</p>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="key" className="h-4 w-4 shrink-0 text-fg-3" />
            {p.key?.configured ? (
              <>
                <code className="font-mono text-sm" aria-label={`Stored key ${p.key.masked ?? ''}`}>{p.key.masked ?? 'Stored'}</code>
                {p.key.simulated && <Badge tone="warn">Dummy key</Badge>}
                {p.key.updatedAt && <span className="text-xs text-fg-3">saved {shortDate(p.key.updatedAt)}</span>}
              </>
            ) : <span className="text-fg-3">No key</span>}
          </div>
        )}

        {!local && isAdmin && !editing && (
          <div className="flex flex-wrap gap-1.5">
            <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={busy} onClick={() => { setEditing(true); setNote(null); setTest(null); }}>
              {p.key?.configured ? 'Replace key' : 'Add key'}
            </Button>
            <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={busy || !p.key?.configured} title={p.key?.configured ? undefined : 'Add a key first'} onClick={() => runTest.mutate()}>
              <Icon name="pulse" className="h-3.5 w-3.5" />{runTest.isPending ? 'Testing…' : 'Test'}
            </Button>
            {p.key?.configured && p.key.updatedAt !== null /* the automatic dummy key isn't stored, so nothing to remove */ && (
              <Button variant="ghost" className="h-8 px-2.5 text-sm text-fg-3 hover:text-bad" disabled={busy}
                onClick={async () => (await confirmDialog({ title: `Remove the key for ${p.label}?`, body: 'Steps that rely on it fall back to the next provider, or wait if none is left.', confirmLabel: 'Remove key', tone: 'danger', icon: 'key' })) && remove.mutate()}>
                Remove key
              </Button>
            )}
          </div>
        )}

        <div aria-live="polite">
          {test && (
            test.ok ? (
              <p className="text-sm text-ok" role="status">Connection OK · {test.latencyMs} ms{test.simulated ? ' · simulated' : ''}</p>
            ) : (
              <p className="text-sm text-bad" role="status">
                Test failed: {test.message ?? (test.errorClass && ERROR_WORDS[test.errorClass]) ?? 'The provider did not accept the call.'}
                {test.errorClass && <span className="ml-1 font-mono text-xs text-fg-3">{test.errorClass}</span>}
                {test.simulated && <span className="text-fg-3"> · simulated</span>}
              </p>
            )
          )}
          {note && <p className={cx('text-sm', note.tone === 'ok' ? 'text-ok' : 'text-bad')} role="status">{note.text}</p>}
          {err && <p className="text-sm text-bad" role="alert">{err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong.'}</p>}
        </div>
      </div>
    </div>
  );
}

/** Admin testing tool: inject faults into simulated providers to watch fallback and circuit breakers work. */
export function SimulationLab({ providers }: { providers: AiProviderView[] }) {
  const qc = useQueryClient();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const setFault = useMutation({
    mutationFn: async (a: { id: string; fault: SimFault }) => (await api<AiProviderView>(`/ai/providers/${a.id}/simulation`, { method: 'PUT', body: { fault: a.fault } })).data,
    onMutate: (a) => setPendingId(a.id),
    onSettled: () => setPendingId(null),
    onSuccess: (d) => {
      qc.setQueryData<AiProviderView[]>(PROVIDERS_KEY, (old) => old?.map((p) => (p.id === d.id ? d : p)));
      qc.invalidateQueries({ queryKey: PROVIDERS_KEY });
      qc.invalidateQueries({ queryKey: ['ai-routes'] });
    },
  });
  const active = providers.filter((p) => p.simFault !== 'none');
  const clearAll = async () => {
    for (const p of active) await setFault.mutateAsync({ id: p.id, fault: 'none' }).catch(() => {});
  };

  return (
    <Card className="border-warn/40">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3.5">
        <div className="flex items-start gap-3">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-warn-soft text-warn"><Icon name="flask" /></span>
          <div>
            <h3 className="flex flex-wrap items-center gap-2 font-medium">Simulation lab <Badge tone="warn">Testing tool</Badge></h3>
            <p className="mt-0.5 max-w-2xl text-sm text-fg-2">
              Break a simulated provider on purpose and watch the next run fall back to the next one in its list, or wait with
              “No AI provider available” when none is left. After repeated failures the circuit breaker opens. Faults stay until you set them back to None.
            </p>
          </div>
        </div>
        {active.length > 0 && <Button variant="secondary" className="h-8 text-sm" disabled={setFault.isPending} onClick={clearAll}>Clear {active.length} fault{active.length > 1 ? 's' : ''}</Button>}
      </div>
      <ErrorBanner error={setFault.error} />
      <ul className="grid divide-y divide-line sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-3">
        {providers.map((p) => (
          <li key={p.id} className="flex items-center gap-3 px-4 py-2.5 sm:border-b sm:border-line">
            <HealthDot status={p.health.status} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{p.label}</p>
              <p className="truncate text-xs text-fg-3">{HEALTH[p.health.status].label}{p.breaker !== 'closed' ? ` · breaker ${p.breaker.replace('_', '-')}` : ''}</p>
            </div>
            <Select
              aria-label={`Fault for ${p.label}`}
              value={p.simFault}
              disabled={pendingId === p.id}
              onChange={(e) => setFault.mutate({ id: p.id, fault: e.target.value as SimFault })}
              className={cx('h-8 w-36 shrink-0 text-sm', p.simFault !== 'none' && 'border-warn/60 text-warn')}
            >
              {SIM_FAULTS.map((f) => <option key={f} value={f}>{FAULT_LABEL[f]}</option>)}
            </Select>
          </li>
        ))}
      </ul>
    </Card>
  );
}
