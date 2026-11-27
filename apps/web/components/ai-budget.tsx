'use client';
// Budget & spend (FR-BUD-01..03): workspace cap with held amount, per-run and per-client caps, alerts, and the
// month's spend from the ai_usage ledger. Values are always printed; bars only reinforce them.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type BudgetsView, type PutBudgets, type UsageGroup, type UsageView } from '../lib/api';
import { cx, money, Segmented, shortDateTime } from './ai';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Field, Input, Spinner } from './ui';

export const BUDGETS_KEY = ['budgets'];

/** 0–1 share of the cap used, and how to describe it in words. */
export function budgetState(spent: number, cap: number) {
  const share = cap > 0 ? spent / cap : spent > 0 ? 1 : 0;
  const tone = share >= 1 ? 'bad' : share >= 0.8 ? 'warn' : 'ok';
  const words = share >= 1 ? 'Cap reached: paid calls wait until it is raised' : share >= 0.8 ? 'Over 80% of the cap' : 'Within budget';
  return { share, tone: tone as 'ok' | 'warn' | 'bad', words };
}

/** Spent (solid) + held for running steps (hatched), against the cap. */
export function SpendBar({ spent, held, cap, label }: { spent: number; held: number; cap: number; label: string }) {
  const { tone } = budgetState(spent, cap);
  const pct = (n: number) => (cap > 0 ? Math.min(100, (n / cap) * 100) : n > 0 ? 100 : 0);
  const sp = pct(spent);
  const hp = Math.min(100 - sp, pct(held));
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={cap} aria-valuenow={spent} aria-valuetext={`${money(spent)} spent, ${money(held)} held, cap ${money(cap)}`}
      className="relative flex h-2.5 overflow-hidden rounded-full bg-surface-3">
      <div className={cx('h-full transition-[width] duration-500', { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad' }[tone])} style={{ width: `${sp}%` }} />
      {hp > 0 && <div className="h-full opacity-60" style={{ width: `${hp}%`, backgroundImage: 'repeating-linear-gradient(135deg, var(--fg-3) 0 2px, transparent 2px 5px)' }} />}
      {/* 80% alert line */}
      <span aria-hidden className="absolute inset-y-0 w-px bg-fg-3/60" style={{ left: '80%' }} />
    </div>
  );
}

const parseMoney = (s: string): number | null | 'invalid' => {
  const t = s.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : 'invalid';
};

export function BudgetPanel({ budgets }: { budgets: BudgetsView }) {
  const qc = useQueryClient();
  const [wsCap, setWsCap] = useState<string | null>(null);
  const [runCap, setRunCap] = useState<string | null>(null);
  const [clientDraft, setClientDraft] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  const putBudgets = async (body: PutBudgets) => {
    const d = (await api<BudgetsView>('/budgets', { method: 'PUT', body })).data;
    qc.setQueryData(BUDGETS_KEY, d);
    return d;
  };
  const saveCaps = useMutation({ mutationFn: putBudgets, onSuccess: () => { setWsCap(null); setRunCap(null); } });
  const saveClients = useMutation({ mutationFn: putBudgets, onSuccess: () => setClientDraft({}) });

  const w = budgets.workspace;
  const st = budgetState(w.spent, w.cap);
  const wsVal = wsCap ?? String(w.cap);
  const runVal = runCap ?? String(budgets.runCap);
  const capsDirty = (wsCap !== null && wsCap !== String(w.cap)) || (runCap !== null && runCap !== String(budgets.runCap));

  function submitCaps(e: React.FormEvent) {
    e.preventDefault();
    const body: PutBudgets = {};
    if (wsCap !== null) {
      const v = parseMoney(wsCap);
      if (v === null || v === 'invalid') return setFormError('Enter the monthly cap in dollars, 0 or more.');
      body.workspaceMonthlyCap = v;
    }
    if (runCap !== null) {
      const v = parseMoney(runCap);
      if (v === null || v === 'invalid') return setFormError('Enter the per-run cap in dollars, 0 or more.');
      body.runCap = v;
    }
    setFormError(null);
    saveClients.reset();
    saveCaps.mutate(body);
  }

  const changedClients = budgets.clients.filter((c) => clientDraft[c.clientId] !== undefined && parseMoney(clientDraft[c.clientId]) !== c.cap);
  function submitClients() {
    const caps: { clientId: string; cap: number | null }[] = [];
    for (const c of changedClients) {
      const v = parseMoney(clientDraft[c.clientId]);
      if (v === 'invalid') return setClientError(`Enter a cap for ${c.name} in dollars, or leave it blank for no cap.`);
      caps.push({ clientId: c.clientId, cap: v });
    }
    setClientError(null);
    saveCaps.reset();
    saveClients.mutate({ clientCaps: caps });
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        {/* This month */}
        <Card className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-medium">Workspace spend · {monthLabel(budgets.month)}</h3>
            <Badge tone={st.tone}>{Math.round(st.share * 100)}% of cap</Badge>
          </div>
          <p className="mt-3 flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-xl">{money(w.spent)}</span>
            <span className="text-base text-fg-2">spent of a {money(w.cap)} monthly cap</span>
          </p>
          <div className="mt-3"><SpendBar spent={w.spent} held={w.held} cap={w.cap} label="Workspace spend this month" /></div>
          <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <div className="flex items-center gap-1.5"><span aria-hidden className={cx('h-2 w-2 rounded-full', { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad' }[st.tone])} /><dt className="text-fg-3">Spent</dt><dd className="font-mono">{money(w.spent)}</dd></div>
            <div className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundImage: 'repeating-linear-gradient(135deg, var(--fg-3) 0 1px, transparent 1px 3px)' }} /><dt className="text-fg-3">Held for running steps</dt><dd className="font-mono">{money(w.held)}</dd></div>
            <div className="flex items-center gap-1.5"><dt className="text-fg-3">Left</dt><dd className="font-mono">{money(Math.max(0, w.cap - w.spent - w.held))}</dd></div>
          </dl>
          <p className={cx('mt-3 text-sm', { ok: 'text-fg-2', warn: 'text-warn', bad: 'text-bad' }[st.tone])}>
            {st.words}. Alerts go out at 80% and 100%; a paid call that would pass the cap does not start.
          </p>
        </Card>

        {/* Caps */}
        <Card className="p-5">
          <h3 className="font-medium">Caps</h3>
          <p className="mt-0.5 text-sm text-fg-2">Hard limits. A step that would cross one waits with “Budget reached”.</p>
          <form className="mt-4 grid gap-4 sm:grid-cols-2" onSubmit={submitCaps}>
            <Field label="Monthly workspace cap (USD)">
              <Input type="number" inputMode="decimal" min={0} step="0.01" value={wsVal} onChange={(e) => { setWsCap(e.target.value); saveCaps.reset(); }} />
            </Field>
            <Field label="Per-run cap (USD)" hint="Most a single run may spend.">
              <Input type="number" inputMode="decimal" min={0} step="0.01" value={runVal} onChange={(e) => { setRunCap(e.target.value); saveCaps.reset(); }} />
            </Field>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
              <Button type="submit" disabled={!capsDirty || saveCaps.isPending}>{saveCaps.isPending ? 'Saving…' : 'Save caps'}</Button>
              {capsDirty && <Button type="button" variant="ghost" onClick={() => { setWsCap(null); setRunCap(null); setFormError(null); }}>Discard</Button>}
              {saveCaps.isSuccess && !capsDirty && <p className="text-sm text-ok" role="status">Saved.</p>}
            </div>
            {formError && <p className="text-sm text-bad sm:col-span-2" role="alert">{formError}</p>}
            {saveCaps.error && <div className="sm:col-span-2"><ErrorBanner error={saveCaps.error} /></div>}
          </form>
        </Card>
      </div>

      {/* Per-client caps */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h3 className="font-medium">Per-client caps</h3>
            <p className="text-sm text-fg-3">Leave blank for no cap. Spend is this month’s.</p>
          </div>
          {changedClients.length > 0 && (
            <div className="flex gap-2">
              <Button variant="ghost" className="h-8 text-sm" onClick={() => { setClientDraft({}); setClientError(null); }}>Discard</Button>
              <Button className="h-8 text-sm" disabled={saveClients.isPending} onClick={submitClients}>{saveClients.isPending ? 'Saving…' : `Save ${changedClients.length} client cap${changedClients.length > 1 ? 's' : ''}`}</Button>
            </div>
          )}
          {saveClients.isSuccess && changedClients.length === 0 && <p className="text-sm text-ok" role="status">Client caps saved.</p>}
        </div>
        {clientError && <p className="px-5 pt-3 text-sm text-bad" role="alert">{clientError}</p>}
        {saveClients.error && <div className="px-5 pt-3"><ErrorBanner error={saveClients.error} /></div>}
        {budgets.clients.length === 0 ? (
          <p className="px-5 py-8 text-center text-base text-fg-3">No clients yet. Client caps appear here once you add clients.</p>
        ) : (
          <ul className="divide-y divide-line">
            {budgets.clients.map((c) => {
              const draft = clientDraft[c.clientId];
              const val = draft ?? (c.cap === null ? '' : String(c.cap));
              const cs = c.cap !== null ? budgetState(c.spent, c.cap) : null;
              return (
                <li key={c.clientId} className="grid items-center gap-x-4 gap-y-2 px-5 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_8.5rem]">
                  <span className="truncate font-medium">{c.name}</span>
                  <div className="min-w-0">
                    <p className="text-sm">
                      <span className="font-mono">{money(c.spent)}</span>
                      <span className="text-fg-3">{c.cap !== null ? ` of ${money(c.cap)}` : ' · no cap'}</span>
                      {cs && cs.tone !== 'ok' && <span className={cx('ml-2 text-xs', cs.tone === 'bad' ? 'text-bad' : 'text-warn')}>{cs.tone === 'bad' ? 'Cap reached' : 'Over 80%'}</span>}
                    </p>
                    {c.cap !== null && <div className="mt-1"><SpendBar spent={c.spent} held={0} cap={c.cap} label={`${c.name} spend this month`} /></div>}
                  </div>
                  <label className="flex items-center gap-1.5">
                    <span className="sr-only">Cap for {c.name} (USD)</span>
                    <span className="text-fg-3" aria-hidden>$</span>
                    <Input type="number" inputMode="decimal" min={0} step="0.01" placeholder="No cap" value={val}
                      onChange={(e) => { setClientDraft({ ...clientDraft, [c.clientId]: e.target.value }); saveClients.reset(); }}
                      className={cx('h-8 text-sm', draft !== undefined && parseMoney(draft) !== c.cap && 'border-accent')} />
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <UsagePanel defaultMonth={budgets.month} />
        <Card className="self-start">
          <div className="border-b border-line px-5 py-3.5">
            <h3 className="font-medium">Budget alerts</h3>
            <p className="text-sm text-fg-3">Most recent first</p>
          </div>
          {budgets.alerts.length === 0 ? (
            <p className="px-5 py-8 text-center text-base text-fg-3">No budget alerts this month.</p>
          ) : (
            <ul tabIndex={0} aria-label="Budget alerts" className="max-h-80 divide-y divide-line overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              {budgets.alerts.map((a) => (
                <li key={a.id} className="flex gap-3 px-5 py-3 text-sm">
                  <Icon name="alert" className={cx('mt-0.5 h-4 w-4 shrink-0', /100|reached|cap/i.test(a.kind) ? 'text-bad' : 'text-warn')} />
                  <div className="min-w-0">
                    <p className="text-fg">{a.message}</p>
                    <p className="text-xs text-fg-3">{shortDateTime(a.at)} · <span className="font-mono">{a.kind}</span></p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function monthLabel(m: string) {
  const [y, mo] = m.split('-').map(Number);
  if (!y || !mo) return m;
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString([], { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

const GROUPS: { value: UsageGroup; label: string }[] = [
  { value: 'provider', label: 'Provider' }, { value: 'capability', label: 'Job' }, { value: 'client', label: 'Client' }, { value: 'day', label: 'Day' },
];

function UsagePanel({ defaultMonth }: { defaultMonth: string }) {
  const [groupBy, setGroupBy] = useState<UsageGroup>('provider');
  const [month, setMonth] = useState(defaultMonth);
  const usage = useQuery({
    queryKey: ['usage', groupBy, month],
    queryFn: async () => (await api<UsageView>(`/usage?groupBy=${groupBy}&month=${encodeURIComponent(month)}`)).data,
    placeholderData: (prev) => prev,
    refetchOnWindowFocus: true,
  });
  const d = usage.data;
  const rows = d ? (groupBy === 'day' ? [...d.rows].sort((a, b) => a.key.localeCompare(b.key)) : [...d.rows].sort((a, b) => b.cost - a.cost)) : [];
  const max = Math.max(0, ...rows.map((r) => r.cost));

  return (
    <Card className="self-start">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div>
          <h3 className="font-medium">Spend</h3>
          <p className="text-sm text-fg-3">{d ? `${money(d.total.cost)} across ${d.total.calls.toLocaleString('en-US')} AI calls` : 'From the usage ledger'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented<UsageGroup> label="Group spend by" size="sm" value={groupBy} onChange={setGroupBy} options={GROUPS} />
          <label className="flex items-center gap-1.5 text-sm">
            <span className="sr-only">Month</span>
            <Input type="month" value={month} max={defaultMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-8 w-[9.5rem] text-sm" />
          </label>
        </div>
      </div>
      <div className={cx('px-5 py-4', usage.isFetching && 'opacity-70')}>
        {usage.isLoading ? <Spinner /> : usage.error ? <ErrorBanner error={usage.error} /> : rows.length === 0 ? (
          <p className="py-6 text-center text-base text-fg-3">No AI spend recorded for {monthLabel(month)}.</p>
        ) : (
          <table className="w-full text-sm">
            <caption className="sr-only">Spend by {GROUPS.find((g) => g.value === groupBy)?.label.toLowerCase()} for {monthLabel(month)}</caption>
            <thead className="sr-only"><tr><th scope="col">{GROUPS.find((g) => g.value === groupBy)?.label}</th><th scope="col">Share</th><th scope="col">Cost</th><th scope="col">Calls</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row" className="w-[34%] max-w-0 truncate py-1.5 pr-3 text-left font-normal text-fg-2" title={r.label}>{groupBy === 'day' ? dayLabel(r.key, r.label) : r.label}</th>
                  <td className="py-1.5 pr-3" aria-hidden>
                    <div className="h-2 rounded-full bg-surface-2"><div className="h-full rounded-full bg-accent" style={{ width: `${max > 0 ? Math.max(1.5, (r.cost / max) * 100) : 0}%` }} /></div>
                  </td>
                  <td className="whitespace-nowrap py-1.5 text-right font-mono">{money(r.cost)}</td>
                  <td className="whitespace-nowrap py-1.5 pl-3 text-right text-xs text-fg-3">{r.calls.toLocaleString('en-US')} calls</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

function dayLabel(key: string, label: string) {
  const t = Date.parse(`${key}T00:00:00Z`);
  return Number.isNaN(t) ? label : new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' });
}
