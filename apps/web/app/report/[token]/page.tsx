'use client';
// docs/35 G14 + docs/38 §3.9: the client's results report. No login: the request carries `Authorization: Report <token>`.
// The agency's name and logo at the top, the month in one line, the numbers, best videos, by platform, what worked and
// next month's plan (the sections the team chose), "Prepared by …". Download as PDF (made on the server, the token in
// a header) or print. Results only: never what the videos cost.
import type { ApiErrorBody, ClientReportView } from '@cf/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';
import { Icon } from '../../../components/icons';
import { downloadPdf, ReportDocument } from '../../../components/report-document';
import { Button, ErrorBanner } from '../../../components/ui';
import { ApiError } from '../../../lib/api';

async function getReport(token: string): Promise<ClientReportView> {
  let res: Response;
  try {
    res = await fetch('/api/v1/client-report', { headers: { Accept: 'application/json', Authorization: `Report ${token}` }, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  } catch {
    throw new ApiError(0, 'DEPENDENCY_UNAVAILABLE', 'Could not reach the server. Check your connection and try again.');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (json as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, e?.code ?? 'INTERNAL', e?.message ?? `Request failed (${res.status})`);
  }
  return json as ClientReportView;
}

export default function ClientReportPage() {
  const { token } = useParams<{ token: string }>();
  const q = useQuery({ queryKey: ['client-report', token], queryFn: () => getReport(token), retry: (n, e) => n < 2 && !(e instanceof ApiError && [401, 404, 429].includes(e.status)) });
  const pdf = useMutation({ mutationFn: () => downloadPdf('/client-report/pdf', { Authorization: `Report ${token}` }, 'omit') });
  const r = q.data;
  useEffect(() => { if (r) document.title = `${r.clientName} · ${r.narrative.monthLabel} results`; }, [r]);

  if (q.isLoading) return <main className="mx-auto max-w-4xl p-6"><p className="text-fg-3">Loading the report…</p></main>;
  if (!r) {
    const invalid = q.error instanceof ApiError && q.error.status === 401;
    return (
      <main className="mx-auto grid min-h-[60vh] max-w-md place-items-center p-6 text-center">
        <div>
          <Icon name={invalid ? 'lock' : 'alert'} className="mx-auto h-8 w-8 text-fg-3" />
          <h1 className="mt-3 text-lg font-semibold">{invalid ? 'This link is not valid any more' : 'Could not load the report'}</h1>
          <p className="mt-1 text-sm text-fg-2">{invalid ? 'It expired or was revoked. Ask the team for a new one.' : q.error instanceof Error ? q.error.message : 'Try again in a moment.'}</p>
        </div>
      </main>
    );
  }
  return (
    <main className="mx-auto max-w-4xl space-y-4 px-3 py-6 sm:px-6 print:max-w-none print:p-0" data-testid="client-report">
      <h1 className="sr-only">{r.clientName}: results for {r.narrative.monthLabel}</h1>
      <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
        <Button variant="secondary" onClick={() => window.print()}><Icon name="external" className="h-4 w-4" />Print</Button>
        <Button onClick={() => pdf.mutate()} disabled={pdf.isPending} data-testid="client-report-pdf"><Icon name="download" className="h-4 w-4" />{pdf.isPending ? 'Making PDF…' : 'Download PDF'}</Button>
      </div>
      <div className="print:hidden"><ErrorBanner error={pdf.error} /></div>
      <ReportDocument r={r} footerNote={<p>Made {new Date(r.generatedAt).toLocaleString()} from the numbers each platform reports. This private link works until {new Date(r.expiresAt).toLocaleDateString()}.</p>} />
    </main>
  );
}
