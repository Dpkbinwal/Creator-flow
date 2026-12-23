'use client';
// docs/35 G14: the client's results report. No login: the request carries `Authorization: Report <token>`. Printable
// (Print or save as PDF). Results only: views, engagement, the best videos. Never what the videos cost.
import type { ApiErrorBody, ClientReportView } from '@cf/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';
import { Icon } from '../../../components/icons';
import { Button } from '../../../components/ui';
import { ApiError } from '../../../lib/api';
import { fmtCompact, fmtRate } from '../../../lib/analytics';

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

const PLATFORM: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };
const KPI_LABEL: Record<string, string> = { views: 'Views', likes: 'Likes', comments: 'Comments', shares: 'Shares', watchTimeH: 'Watch time (h)', engagementRate: 'Engagement', posts: 'Posts' };
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export default function ClientReportPage() {
  const { token } = useParams<{ token: string }>();
  const q = useQuery({ queryKey: ['client-report', token], queryFn: () => getReport(token), retry: (n, e) => n < 2 && !(e instanceof ApiError && [401, 404, 429].includes(e.status)) });
  const r = q.data;
  useEffect(() => { if (r) document.title = `${r.clientName} · results`; }, [r]);

  if (q.isLoading) return <main className="mx-auto max-w-3xl p-6"><p className="text-fg-3">Loading the report…</p></main>;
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
  const max = Math.max(1, ...r.series.flatMap((s) => s.points.map((p) => p.views)));
  const days = r.series[0]?.points.map((p) => p.day) ?? [];
  const total = (d: string) => r.series.reduce((n, s) => n + (s.points.find((p) => p.day === d)?.views ?? 0), 0);
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6 print:max-w-none print:p-0" data-testid="client-report">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b-4 pb-4" style={{ borderColor: r.brandColor ?? 'var(--accent, #6d5efc)' }}>
        <div>
          <p className="text-sm text-fg-3">{r.workspaceName} · results report</p>
          <h1 className="text-2xl font-semibold tracking-tight">{r.clientName}</h1>
          <p className="text-sm text-fg-2">{day(r.from)} – {day(r.to)} ({r.range} days)</p>
        </div>
        <Button variant="secondary" className="print:hidden" onClick={() => window.print()}><Icon name="download" className="h-4 w-4" />Print or save as PDF</Button>
      </header>

      <section aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {r.kpis.filter((k) => KPI_LABEL[k.key]).map((k) => {
          const diff = k.previous !== null && k.previous > 0 ? (k.value - k.previous) / k.previous : null;
          return (
            <div key={k.key} className="rounded-card border border-line p-3 print:break-inside-avoid">
              <p className="text-xs text-fg-3">{KPI_LABEL[k.key]}</p>
              <p className="font-mono text-xl font-semibold">{k.key === 'engagementRate' ? fmtRate(k.value) : fmtCompact(k.value)}</p>
              {diff !== null && <p className={diff >= 0 ? 'text-xs text-ok' : 'text-xs text-bad'}>{diff >= 0 ? '▲' : '▼'} {Math.abs(Math.round(diff * 100))}% vs the {r.range} days before</p>}
            </div>
          );
        })}
      </section>

      {days.length > 0 && (
        <section aria-labelledby="rp-daily" className="print:break-inside-avoid">
          <h2 id="rp-daily" className="mb-2 font-medium">New views per day</h2>
          <div className="flex h-32 items-end gap-px" role="img" aria-label={`Daily views from ${day(r.from)} to ${day(r.to)}, highest ${fmtCompact(max)}`}>
            {days.map((d) => <div key={d} title={`${day(d)}: ${total(d).toLocaleString()} views`} className="flex-1 rounded-t-sm bg-accent/70" style={{ height: `${Math.max(1, (total(d) / max) * 100)}%` }} />)}
          </div>
        </section>
      )}

      <section aria-labelledby="rp-top">
        <h2 id="rp-top" className="mb-2 font-medium">Best posts</h2>
        {r.top.length ? (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-xs text-fg-3"><th className="py-1.5 font-normal">Post</th><th className="font-normal">Platform</th><th className="text-right font-normal">Views</th><th className="text-right font-normal">Engagement</th></tr></thead>
            <tbody>
              {r.top.slice(0, 10).map((t, i) => (
                <tr key={i} className="border-b border-line/60 print:break-inside-avoid">
                  <td className="py-1.5 pr-2">{t.permalink ? <a href={t.permalink} target="_blank" rel="noreferrer noopener" className="hover:underline">{t.title || t.projectTitle}</a> : t.title || t.projectTitle}</td>
                  <td>{PLATFORM[t.platform] ?? t.platform}</td>
                  <td className="text-right font-mono">{fmtCompact(t.totals.views)}</td>
                  <td className="text-right font-mono">{fmtRate(t.engagementRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="text-sm text-fg-3">Nothing was published in this period.</p>}
      </section>

      {r.videos.length > 0 && (
        <section aria-labelledby="rp-videos" className="print:break-inside-avoid">
          <h2 id="rp-videos" className="mb-2 font-medium">By video</h2>
          <ul className="divide-y divide-line text-sm">
            {r.videos.map((v, i) => <li key={i} className="flex justify-between gap-3 py-1.5"><span>{v.projectTitle}</span><span className="font-mono text-fg-2">{v.posts} posts · {fmtCompact(v.views)} views · {fmtRate(v.engagementRate)}</span></li>)}
          </ul>
        </section>
      )}

      <footer className="border-t border-line pt-3 text-xs text-fg-3">
        {r.note && <p>{r.note}</p>}
        <p>Made {new Date(r.generatedAt).toLocaleString()} from the numbers each platform reports. This private link works until {new Date(r.expiresAt).toLocaleDateString()}.</p>
      </footer>
    </main>
  );
}
