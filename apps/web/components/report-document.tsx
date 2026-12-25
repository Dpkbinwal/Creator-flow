'use client';
// docs/38 §3.9: the client results report as a document: agency header, the month in one line + numbers, best videos,
// by platform, what worked, next month's plan, "Prepared by". Used by the client's page (/report/<token>) and by the
// team's live preview in the report builder, so both show exactly the same thing. The PDF is the same content built on
// the server (apps/backend analytics/internal/report-html.ts).
import { REPORT_SECTIONS, type ApiErrorBody, type ClientReportView, type ReportSections } from '@cf/shared';
import { ApiError } from '../lib/api';
import { fmtCompact, fmtInt, fmtRate } from '../lib/analytics';
import { Badge } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const PLATFORM: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };
const PLATFORM_TINT: Record<string, string> = { youtube: '#c4302b', instagram: '#c13584', facebook: '#1877f2', threads: '#3a3a3f' };
const KPI_LABEL: Record<string, string> = { views: 'Views', posts: 'Videos posted', engagementRate: 'Engagement', watchTimeH: 'Watch time (h)', likes: 'Likes', comments: 'Comments', shares: 'Shares' };
const KPI_ORDER = ['views', 'posts', 'engagementRate', 'watchTimeH'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const HEX = /^#[0-9a-f]{6}$/i;
const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const nextMonthName = (month: string) => MONTHS[Number(month.split('-')[1] ?? 1) % 12];
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '·';

/** Change vs the period before, as the report writes it ("+38%", "+3", "+0.6 pts"); null without a previous period. */
export function kpiDelta(k: ClientReportView['kpis'][number]): { text: string; up: boolean } | null {
  if (k.previous === null) return null;
  if (k.key === 'engagementRate') {
    const pts = Math.round((k.value - k.previous) * 1000) / 10;
    return { text: `${pts >= 0 ? '+' : '−'}${Math.abs(pts)} pts`, up: pts >= 0 };
  }
  if (k.key === 'posts') { const d = k.value - k.previous; return { text: `${d >= 0 ? '+' : '−'}${Math.abs(d)}`, up: d >= 0 }; }
  if (k.previous <= 0) return null;
  const pct = Math.round(((k.value - k.previous) / k.previous) * 100);
  return { text: `${pct >= 0 ? '+' : '−'}${Math.abs(pct)}%`, up: pct >= 0 };
}

export function ReportDocument({ r, sections, whiteLabel, footerNote, className }: {
  r: ClientReportView;
  /** The builder's local toggles (instant preview); the client's page uses the report's own. */
  sections?: ReportSections;
  whiteLabel?: boolean;
  footerNote?: React.ReactNode;
  className?: string;
}) {
  const s = sections ?? r.sections;
  const wl = whiteLabel ?? r.branding.whiteLabel;
  const n = r.narrative;
  const accent = r.brandColor && HEX.test(r.brandColor) ? r.brandColor : undefined;
  const kpis = KPI_ORDER.map((k) => r.kpis.find((x) => x.key === k)).filter((k): k is NonNullable<typeof k> => !!k);
  const days = r.series[0]?.points.map((p) => p.day) ?? [];
  const total = (d: string) => r.series.reduce((sum, x) => sum + (x.points.find((p) => p.day === d)?.views ?? 0), 0);
  const max = Math.max(1, ...days.map(total));
  const platTotal = r.platforms.reduce((a, b) => a + b.views, 0);
  const nothingOn = !REPORT_SECTIONS.some((k) => s[k]);

  return (
    <article aria-label={`Results report for ${r.clientName}`} data-testid="report-document"
      className={cx('flex min-w-0 flex-col gap-7 rounded-card border border-line bg-surface p-5 text-fg shadow-sm sm:p-8 lg:p-10 print:gap-5 print:border-0 print:bg-white print:p-0 print:text-black print:shadow-none', className)}>
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-5">
        <div className="flex min-w-0 items-center gap-3">
          {r.branding.logoUrl
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={r.branding.logoUrl} alt={`${r.branding.agencyName} logo`} className="h-11 w-11 shrink-0 rounded-[10px] object-contain" referrerPolicy="no-referrer" />
            : <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-accent text-sm font-bold text-white" style={accent ? { background: accent } : undefined}>{initials(r.branding.agencyName)}</span>}
          <div className="min-w-0">
            <strong className="block truncate text-md font-semibold">{r.branding.agencyName}</strong>
            <span className="block text-sm text-fg-2">Monthly results for {r.clientName}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm text-fg-2">{n.monthLabel}</span>
          {r.sample && <Badge tone="warn">Sample data</Badge>}
        </div>
      </header>
      {accent && <div aria-hidden className="-mt-7 h-1 rounded-full print:-mt-5" style={{ background: accent }} />}

      {nothingOn && <p className="text-sm text-fg-3">Every section is switched off. Switch one on to show it to the client.</p>}

      {s.summary && (
        <section aria-labelledby="rd-summary" className="flex flex-col gap-3.5 print:break-inside-avoid">
          <h2 id="rd-summary" className="text-lg font-semibold tracking-tight">The month in one line</h2>
          {n.summary && <p className="max-w-[70ch] text-md leading-relaxed text-fg [text-wrap:pretty]" data-testid="report-summary">{n.summary}</p>}
          {kpis.length > 0 && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {kpis.map((k) => {
                const d = kpiDelta(k);
                return (
                  <div key={k.key} className="flex flex-col gap-1 rounded-[12px] bg-surface-2 px-4 py-3.5 print:bg-neutral-100">
                    <span className="text-xs text-fg-2">{KPI_LABEL[k.key] ?? k.label}</span>
                    <strong className="font-mono text-xl font-semibold tracking-tight" title={k.key === 'engagementRate' ? undefined : fmtInt(k.value)}>{k.key === 'engagementRate' ? fmtRate(k.value) : fmtCompact(k.value)}</strong>
                    {d ? <span className={cx('text-xs font-semibold', d.up ? 'text-ok' : 'text-bad')}>{d.text} <span className="font-normal text-fg-3">vs the {r.range} days before</span></span> : <span className="text-xs text-fg-3">First period</span>}
                  </div>
                );
              })}
            </div>
          )}
          {days.length > 0 && max > 1 && (
            <div className="mt-1">
              <p className="mb-1.5 text-xs text-fg-3">New views per day, {day(r.from)} – {day(r.to)}</p>
              <div className="flex h-20 items-end gap-px" role="img" aria-label={`Daily views from ${day(r.from)} to ${day(r.to)}, highest ${fmtCompact(max)}`}>
                {days.map((d) => <div key={d} title={`${day(d)}: ${fmtInt(total(d))} views`} className="flex-1 rounded-t-sm bg-accent/70" style={{ height: `${Math.max(2, (total(d) / max) * 100)}%`, ...(accent ? { background: accent, opacity: 0.75 } : {}) }} />)}
              </div>
            </div>
          )}
        </section>
      )}

      {s.top && (
        <section aria-labelledby="rd-top" className="flex flex-col gap-1">
          <h2 id="rd-top" className="mb-2 text-md font-semibold">Best videos</h2>
          {r.top.length ? (
            <ol className="flex flex-col">
              {r.top.slice(0, 5).map((t, i) => (
                <li key={i} className="flex items-center gap-3.5 border-t border-line py-3 print:break-inside-avoid">
                  <span className="w-5 shrink-0 font-mono text-sm text-fg-3">{i + 1}</span>
                  <span aria-hidden className="h-12 w-7 shrink-0 rounded-[6px]" style={{ background: PLATFORM_TINT[t.platform] ?? '#555', opacity: 0.85 }} />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {t.permalink
                      ? <a href={t.permalink} target="_blank" rel="noreferrer noopener" className="truncate text-base font-medium hover:underline">{t.title || t.projectTitle}</a>
                      : <strong className="truncate text-base font-medium">{t.title || t.projectTitle}</strong>}
                    <span className="text-xs text-fg-3">{PLATFORM[t.platform] ?? t.platform} · {day(t.publishedAt)} · {fmtRate(t.engagementRate)} engagement</span>
                  </div>
                  <strong className="shrink-0 font-mono text-base">{fmtCompact(t.totals.views)}</strong>
                </li>
              ))}
            </ol>
          ) : <p className="text-sm text-fg-3">Nothing was published in this period.</p>}
        </section>
      )}

      {s.platforms && r.platforms.length > 0 && (
        <section aria-labelledby="rd-plat" className="flex flex-col gap-2.5 print:break-inside-avoid">
          <h2 id="rd-plat" className="text-md font-semibold">By platform</h2>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            {r.platforms.map((p) => (
              <div key={p.platform} className="flex flex-col gap-2 rounded-[10px] border border-line px-3.5 py-3">
                <div className="flex items-baseline justify-between gap-2 text-sm"><span>{PLATFORM[p.platform] ?? p.platform}</span><strong className="font-mono">{fmtCompact(p.views)}</strong></div>
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden><div className="h-full rounded-full" style={{ width: `${platTotal ? Math.round((p.views / platTotal) * 100) : 0}%`, background: PLATFORM_TINT[p.platform] ?? '#555' }} /></div>
                <span className="text-xs text-fg-3">{platTotal ? Math.round((p.views / platTotal) * 100) : 0}% of views</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {s.learned && n.worked.length > 0 && (
        <section aria-labelledby="rd-worked" className="flex flex-col gap-2 print:break-inside-avoid">
          <h2 id="rd-worked" className="text-md font-semibold">What worked</h2>
          <ul className="list-disc space-y-1 pl-5 text-base leading-relaxed text-fg">{n.worked.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </section>
      )}

      {s.next && n.next.length > 0 && (
        <section aria-labelledby="rd-next" className="flex flex-col gap-2 print:break-inside-avoid">
          <h2 id="rd-next" className="text-md font-semibold">Plan for {nextMonthName(n.month)}</h2>
          <ul className="list-disc space-y-1 pl-5 text-base leading-relaxed text-fg">{n.next.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </section>
      )}

      <footer className="space-y-1 border-t border-line pt-4 text-xs text-fg-3">
        <p data-testid="report-footer">Prepared by {r.branding.agencyName}{wl ? '' : ' with CreatorFlow'} · {day(r.from)} – {day(r.to)} ({r.range} days)</p>
        {r.note && <p>{r.note}</p>}
        {footerNote}
      </footer>
    </article>
  );
}

/** Downloads a PDF route as a file (fetch + blob, so a report token can travel in a header instead of the URL). */
export async function downloadPdf(path: string, headers: Record<string, string> = {}, credentials: RequestCredentials = 'same-origin') {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { headers: { Accept: 'application/pdf, application/json', ...headers }, credentials, cache: 'no-store', referrerPolicy: 'no-referrer' });
  } catch {
    throw new ApiError(0, 'DEPENDENCY_UNAVAILABLE', 'Could not reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    const e = ((await res.json().catch(() => null)) as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, e?.code ?? 'INTERNAL', e?.message ?? `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'results-report.pdf';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
