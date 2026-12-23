'use client';
// docs/35 G14: what a client's videos achieved, on the client page, and the private report link the client opens
// (expiry, revoke, optional monthly email). The report shows results only: never AI spend.
import type { ClientReportLinkView, CreateReportLinkResult } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../lib/api';
import { fmtCompact, fmtRate, useAnalyticsSummary } from '../lib/analytics';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Field, Select } from './ui';

const KEYS = ['views', 'engagementRate', 'posts'] as const;

export function ClientResultsCard({ clientId, clientName, isAdmin, hasEmail }: { clientId: string; clientName: string; isAdmin: boolean; hasEmail: boolean }) {
  const s = useAnalyticsSummary({ range: 30, clientId }).data;
  const kpis = KEYS.map((k) => s?.kpis.find((x) => x.key === k)).filter(Boolean);
  return (
    <Card className="overflow-hidden" data-testid="client-results">
      <div className="flex items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
        <div><h2 className="font-semibold tracking-tight">Results</h2><p className="text-sm text-fg-3">Last 30 days, all platforms.</p></div>
        <Link href={`/analytics?clientId=${clientId}`} className="text-sm text-accent hover:underline">Analytics</Link>
      </div>
      <div className="grid grid-cols-3 divide-x divide-line">
        {kpis.length ? kpis.map((k) => (
          <div key={k!.key} className="px-4 py-3">
            <p className="text-xs text-fg-3">{k!.key === 'views' ? 'Views' : k!.key === 'posts' ? 'Posts' : 'Engagement'}</p>
            <p className="font-mono text-lg font-semibold">{k!.key === 'engagementRate' ? fmtRate(k!.value) : fmtCompact(k!.value)}</p>
          </div>
        )) : <p className="col-span-3 px-5 py-3 text-sm text-fg-3">{s ? 'Nothing published in the last 30 days.' : 'Loading…'}</p>}
      </div>
      {s?.top[0] && (
        <p className="border-t border-line px-5 py-2.5 text-sm text-fg-2">Best: <b className="font-medium text-fg">{s.top[0].title || s.top[0].projectTitle}</b> · {fmtCompact(s.top[0].totals.views)} views</p>
      )}
      {isAdmin && <ReportLinks clientId={clientId} clientName={clientName} hasEmail={hasEmail} />}
    </Card>
  );
}

function ReportLinks({ clientId, clientName, hasEmail }: { clientId: string; clientName: string; hasEmail: boolean }) {
  const qc = useQueryClient();
  const key = ['report-links', clientId];
  const links = useQuery({ queryKey: key, queryFn: async () => (await api<{ items: ClientReportLinkView[] }>(`/clients/${clientId}/report-links`)).data.items });
  const [open, setOpen] = useState(false);
  const [rangeDays, setRange] = useState(30);
  const [expiresInDays, setExpiry] = useState(90);
  const [monthlyEmail, setMonthly] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: async () => (await api<CreateReportLinkResult>(`/clients/${clientId}/report-links`, { method: 'POST', body: { rangeDays, expiresInDays, monthlyEmail } })).data,
    onSuccess: (r) => { setMade(r.url); setCopied(false); setOpen(false); void qc.invalidateQueries({ queryKey: key }); },
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => (await api<ClientReportLinkView>(`/report-links/${id}`, { method: 'DELETE' })).data,
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const active = (links.data ?? []).filter((l) => l.active);
  return (
    <div className="space-y-3 border-t border-line px-5 py-4" data-testid="report-links">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Report for {clientName}</h3>
        {!open && <Button variant="secondary" className="h-8 px-2.5 text-sm" data-testid="report-link-new" onClick={() => setOpen(true)}><Icon name="share" className="h-3.5 w-3.5" />Share report</Button>}
      </div>
      {open && (
        <form className="grid gap-3 rounded-ctl border border-line bg-surface-2 p-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Covers"><Select value={rangeDays} onChange={(e) => setRange(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></Select></Field>
            <Field label="Link works for"><Select value={expiresInDays} onChange={(e) => setExpiry(Number(e.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option></Select></Field>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={monthlyEmail} disabled={!hasEmail} onChange={(e) => setMonthly(e.target.checked)} data-testid="report-link-monthly" />
            <span>Email it to the client at the start of each month{!hasEmail && <span className="block text-xs text-fg-3">Add a contact email in Details first.</span>}</span>
          </label>
          <p className="text-xs text-fg-3">The page shows views, engagement and the best videos. It never shows what the videos cost.</p>
          <ErrorBanner error={create.error} />
          <div className="flex gap-2"><Button type="submit" disabled={create.isPending}>{create.isPending ? 'Making…' : 'Make link'}</Button><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button></div>
        </form>
      )}
      {made && (
        <div role="status" className="space-y-2 rounded-ctl border border-ok/30 bg-ok-soft p-3 text-sm" data-testid="report-link-made">
          <p>Link ready. Copy it now: it is shown only once.</p>
          <div className="flex gap-2">
            <input readOnly value={made} aria-label="Report link" className="min-w-0 flex-1 rounded-ctl border border-line bg-surface px-2 py-1 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <Button variant="secondary" className="h-8 px-2.5 text-sm" onClick={async () => { await navigator.clipboard.writeText(made).catch(() => {}); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</Button>
          </div>
        </div>
      )}
      <ErrorBanner error={links.error ?? revoke.error} />
      {active.length > 0 && (
        <ul className="space-y-1.5 text-sm">
          {active.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2">
              <span className="text-fg-2">Last {l.rangeDays} days · until {new Date(l.expiresAt).toLocaleDateString()}</span>
              {l.monthlyEmail && <Badge tone="info">Monthly email</Badge>}
              <span className="flex-1" />
              <Button variant="ghost" className="h-7 px-2 text-xs text-bad" disabled={revoke.isPending}
                onClick={async () => { if (await confirmDialog({ title: 'Revoke this report link?', body: 'The client can no longer open it, and monthly emails stop.', confirmLabel: 'Revoke', tone: 'danger' })) revoke.mutate(l.id); }}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
