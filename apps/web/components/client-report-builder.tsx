'use client';
// docs/38 §3.9: the client report builder on the client page (admins). Left: the report link, sections, white label,
// the monthly email, Send now, Download PDF, Refresh narrative. Right: a live preview of exactly what the client sees
// (toggles apply at once; each change to a link is saved straight away). Links are made, copied once and revoked here
// (docs/35 G14). The agency name and logo are set once for the workspace in Settings → Client reports.
import {
  DEFAULT_REPORT_SECTIONS, REPORT_SECTION_LABELS, REPORT_SECTIONS,
  type ClientReportLinkView, type ClientReportNarrativeView, type ClientReportView, type CreateReportLinkResult, type ReportSection, type ReportSections, type SendReportResult,
} from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { downloadPdf, ReportDocument } from './report-document';
import { Badge, Button, Card, ErrorBanner, Field, Select, Skeleton } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function ClientReportBuilder({ clientId, clientName, hasEmail }: { clientId: string; clientName: string; hasEmail: boolean }) {
  const qc = useQueryClient();
  const linksKey = ['report-links', clientId];
  const links = useQuery({ queryKey: linksKey, queryFn: async () => (await api<{ items: ClientReportLinkView[] }>(`/clients/${clientId}/report-links`)).data.items });
  const active = (links.data ?? []).filter((l) => l.active);
  const [linkId, setLinkId] = useState<string | null>(null);
  const link = active.find((l) => l.id === linkId) ?? null;
  useEffect(() => { if (!link && active[0]) setLinkId(active[0].id); }, [link, active]);

  // Local settings: the selected link's, or the ones a new link will get.
  const [sections, setSections] = useState<ReportSections>(DEFAULT_REPORT_SECTIONS);
  const [whiteLabel, setWhiteLabel] = useState(false);
  const [monthlyEmail, setMonthlyEmail] = useState(false);
  useEffect(() => {
    if (link) { setSections(link.sections); setWhiteLabel(link.whiteLabel); setMonthlyEmail(link.monthlyEmail); }
  }, [link?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const previewKey = ['report-preview', clientId, link?.id ?? null];
  const preview = useQuery({
    queryKey: previewKey,
    queryFn: async () => (await api<ClientReportView>(`/clients/${clientId}/report/preview${link ? `?linkId=${link.id}` : ''}`)).data,
    enabled: !links.isLoading,
  });

  const patch = useMutation({
    mutationFn: async (body: { sections?: Partial<ReportSections>; whiteLabel?: boolean; monthlyEmail?: boolean }) => (await api<ClientReportLinkView>(`/report-links/${link!.id}`, { method: 'PATCH', body })).data,
    onSuccess: (l) => qc.setQueryData<ClientReportLinkView[]>(linksKey, (xs) => xs?.map((x) => (x.id === l.id ? l : x))),
    onError: () => { if (link) { setSections(link.sections); setWhiteLabel(link.whiteLabel); setMonthlyEmail(link.monthlyEmail); } },
  });
  const toggleSection = (k: ReportSection) => {
    const next = { ...sections, [k]: !sections[k] };
    setSections(next);
    if (link) patch.mutate({ sections: { [k]: next[k] } });
  };
  const toggleWhite = () => { setWhiteLabel(!whiteLabel); if (link) patch.mutate({ whiteLabel: !whiteLabel }); };
  const toggleMonthly = () => { setMonthlyEmail(!monthlyEmail); if (link) patch.mutate({ monthlyEmail: !monthlyEmail }); };

  const [notice, setNotice] = useState<string | null>(null);
  const sendNow = useMutation({
    mutationFn: async () => (await api<SendReportResult>(`/report-links/${link!.id}/send`, { method: 'POST' })).data,
    onSuccess: (r) => { setNotice(`Report emailed to ${r.to}.`); qc.setQueryData<ClientReportLinkView[]>(linksKey, (xs) => xs?.map((x) => (x.id === r.link.id ? r.link : x))); },
  });
  const pdf = useMutation({ mutationFn: () => downloadPdf(`/report-links/${link!.id}/pdf`) });
  const refresh = useMutation({
    mutationFn: async () => (await api<ClientReportNarrativeView>(`/clients/${clientId}/report/narrative/refresh`, { method: 'POST' })).data,
    onSuccess: (n) => { qc.setQueryData<ClientReportView>(previewKey, (r) => (r ? { ...r, narrative: n, sample: r.sample || n.simulated } : r)); setNotice('The narrative was rewritten from this month\u2019s numbers.'); },
  });

  const r = preview.data;
  const n = r?.narrative;
  return (
    <Card className="overflow-hidden" id="client-report" data-testid="client-report-builder">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div>
          <h2 className="font-semibold tracking-tight">Client report</h2>
          <p className="text-sm text-fg-3">Written from the month&apos;s numbers, under your agency&apos;s name. Emailed to {clientName} if you like.</p>
        </div>
        <Link href="/settings#reports" className="text-sm text-accent hover:underline">Agency name &amp; logo</Link>
      </div>
      <div className="flex flex-wrap items-start gap-6 p-5">
        <aside className="flex min-w-0 flex-[1_1_280px] flex-col gap-5" aria-label="Report settings">
          <LinkPicker clientId={clientId} hasEmail={hasEmail} active={active} loading={links.isLoading} linkId={link?.id ?? null} onPick={setLinkId}
            draft={{ sections, whiteLabel, monthlyEmail }} onMade={(l) => setLinkId(l.id)} error={links.error} />

          <fieldset className="flex flex-col gap-0.5">
            <legend className="mb-1.5 text-sm font-medium">Sections</legend>
            {REPORT_SECTIONS.map((k) => (
              <label key={k} className="flex min-h-9 cursor-pointer items-center gap-2.5 text-base">
                <input type="checkbox" className="h-[18px] w-[18px] accent-[var(--accent)]" checked={sections[k]} onChange={() => toggleSection(k)} data-testid={`report-section-${k}`} />
                {REPORT_SECTION_LABELS[k]}
              </label>
            ))}
          </fieldset>

          <fieldset className="flex flex-col gap-0.5">
            <legend className="mb-1.5 text-sm font-medium">Branding and email</legend>
            <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-base">
              <input type="checkbox" className="h-[18px] w-[18px] accent-[var(--accent)]" checked={whiteLabel} onChange={toggleWhite} data-testid="report-white-label" />
              White label (hide CreatorFlow)
            </label>
            <label className={cx('flex min-h-9 items-start gap-2.5 py-1.5 text-base', hasEmail ? 'cursor-pointer' : 'cursor-not-allowed opacity-70')}>
              <input type="checkbox" className="mt-0.5 h-[18px] w-[18px] accent-[var(--accent)]" checked={monthlyEmail} disabled={!hasEmail} onChange={toggleMonthly} data-testid="report-monthly" />
              <span>Email it on the 1st of each month{!hasEmail && <span className="block text-xs text-fg-3">Add a contact email in Details first.</span>}</span>
            </label>
          </fieldset>
          <ErrorBanner error={patch.error} />

          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={!link?.canSend || sendNow.isPending} onClick={async () => { setNotice(null); if (await confirmDialog({ title: `Email the report to ${clientName}?`, body: 'They get the same private link, with this month\u2019s summary.', confirmLabel: 'Send now' })) sendNow.mutate(); }}
              title={!link ? 'Make a link first' : !link.canSend ? (hasEmail ? 'Make a new link to send from here' : 'Add a contact email first') : undefined} data-testid="report-send">
              <Icon name="mail" className="h-4 w-4" />{sendNow.isPending ? 'Sending…' : 'Send now'}
            </Button>
            <Button type="button" variant="secondary" disabled={!link || pdf.isPending} onClick={() => { setNotice(null); pdf.mutate(); }} title={!link ? 'Make a link first' : undefined} data-testid="report-pdf">
              <Icon name="download" className="h-4 w-4" />{pdf.isPending ? 'Making PDF…' : 'Download PDF'}
            </Button>
            <Button type="button" variant="ghost" disabled={refresh.isPending} onClick={() => { setNotice(null); refresh.mutate(); }} data-testid="report-refresh">
              <Icon name="retry" className={cx('h-4 w-4', refresh.isPending && 'animate-spin')} />{refresh.isPending ? 'Writing…' : 'Refresh narrative'}
            </Button>
          </div>
          {notice && <p role="status" className="rounded-ctl bg-ok-soft px-3 py-2 text-sm text-ok">{notice}</p>}
          <ErrorBanner error={sendNow.error ?? pdf.error ?? refresh.error} />
          <p className="text-xs leading-relaxed text-fg-3">
            {n ? <>Narrative: {n.source === 'ai' ? 'written by AI' : 'written from the numbers'}{n.generatedAt ? ` on ${new Date(n.generatedAt).toLocaleDateString()}` : ' (no AI version yet)'}. Every number in it comes from the month&apos;s analytics. </> : null}
            The report shows results only, never what the videos cost.
            {link?.lastEmailedAt && <> Last emailed {new Date(link.lastEmailedAt).toLocaleDateString()}.</>}
          </p>
        </aside>

        <div className="min-w-0 flex-[999_1_560px]">
          {r ? <ReportDocument r={r} sections={sections} whiteLabel={whiteLabel} />
            : preview.error ? <ErrorBanner error={preview.error} />
            : <Skeleton className="h-[520px] rounded-card" />}
        </div>
      </div>
    </Card>
  );
}

function LinkPicker({ clientId, hasEmail, active, loading, linkId, onPick, draft, onMade, error }: {
  clientId: string; hasEmail: boolean; active: ClientReportLinkView[]; loading: boolean; linkId: string | null; onPick: (id: string) => void;
  draft: { sections: ReportSections; whiteLabel: boolean; monthlyEmail: boolean }; onMade: (l: ClientReportLinkView) => void; error: unknown;
}) {
  const qc = useQueryClient();
  const key = ['report-links', clientId];
  const [open, setOpen] = useState(false);
  const [rangeDays, setRange] = useState(30);
  const [expiresInDays, setExpiry] = useState(90);
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: async () => (await api<CreateReportLinkResult>(`/clients/${clientId}/report-links`, { method: 'POST', body: { rangeDays, expiresInDays, monthlyEmail: draft.monthlyEmail && hasEmail, sections: draft.sections, whiteLabel: draft.whiteLabel } })).data,
    onSuccess: (r) => { setMade(r.url); setCopied(false); setOpen(false); void qc.invalidateQueries({ queryKey: key }); onMade(r.link); },
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => (await api<ClientReportLinkView>(`/report-links/${id}`, { method: 'DELETE' })).data,
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const current = active.find((l) => l.id === linkId);
  return (
    <div className="flex flex-col gap-2.5" data-testid="report-links">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Report link</span>
        {!open && <Button variant="secondary" className="h-8 px-2.5 text-sm" data-testid="report-link-new" onClick={() => setOpen(true)}><Icon name="share" className="h-3.5 w-3.5" />New link</Button>}
      </div>
      {loading ? <Skeleton className="h-9" /> : active.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Report link to edit" value={linkId ?? ''} onChange={(e) => onPick(e.target.value)} className="min-w-0 flex-1">
            {active.map((l) => <option key={l.id} value={l.id}>Last {l.rangeDays} days · until {new Date(l.expiresAt).toLocaleDateString()}</option>)}
          </Select>
          {current && (
            <Button variant="ghost" className="h-9 px-2 text-sm text-bad" disabled={revoke.isPending} aria-label="Revoke this link"
              onClick={async () => { if (await confirmDialog({ title: 'Revoke this report link?', body: 'The client can no longer open it, and monthly emails stop.', confirmLabel: 'Revoke', tone: 'danger' })) revoke.mutate(current.id); }}>
              <Icon name="trash" className="h-4 w-4" />
            </Button>
          )}
          {current?.monthlyEmail && <Badge tone="info">Monthly email</Badge>}
          {current?.whiteLabel && <Badge>White label</Badge>}
        </div>
      ) : !open && <p className="text-sm text-fg-3">No live link yet. The preview shows what a new one will look like.</p>}
      {open && (
        <form className="grid gap-3 rounded-ctl border border-line bg-surface-2 p-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Covers"><Select value={rangeDays} onChange={(e) => setRange(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></Select></Field>
            <Field label="Link works for"><Select value={expiresInDays} onChange={(e) => setExpiry(Number(e.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option></Select></Field>
          </div>
          <p className="text-xs text-fg-3">The new link uses the sections and branding chosen below.</p>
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
      <ErrorBanner error={error ?? revoke.error} />
    </div>
  );
}
