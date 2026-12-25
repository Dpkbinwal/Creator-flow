'use client';
// Analytics building blocks (Phase 8: FR-ANL-01..03; prototype VIEWS.analytics + lineChart): KPI cards with the change
// against the previous period, the "Daily views by platform" line chart (legend toggles, crosshair tooltip with exact
// values, arrow-key reading, Chart / Table view), the campaign comparison bars, the top content table and the project
// page's Cost vs performance card. Real data only: an empty period says so instead of drawing invented numbers.
import Link from 'next/link';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ANALYTICS_TRACK_DAYS, type AnalyticsKpi, type AnalyticsSummary, type SocialPlatform } from '../lib/api';
import {
  fmtCompact, fmtDay, fmtInt, fmtPerUsd, fmtRate, fmtUsd, kpiTrend, kpiValue, niceTicks, PLATFORM_COLOR, useProjectAnalytics,
} from '../lib/analytics';
import { platformName } from '../lib/publishing';
import { Icon, type IconName } from './icons';
import { cx, PlatformMark } from './publishing';
import { Card, ErrorBanner } from './ui';

// ───────────────────────── skeletons ─────────────────────────

export function Bone({ className }: { className?: string }) {
  return <span aria-hidden className={cx('block animate-pulse rounded-[6px] bg-surface-3 motion-reduce:animate-none', className)} />;
}

export function ChartSkeleton({ height = 280 }: { height?: number }) {
  return (
    <div aria-hidden className="relative" style={{ height }}>
      <div className="absolute inset-0 flex flex-col justify-between py-3 pl-10">
        {[0, 1, 2, 3, 4].map((i) => <span key={i} className="block h-px bg-line" />)}
      </div>
      <svg className="absolute inset-0 h-full w-full animate-pulse text-surface-3 motion-reduce:animate-none" viewBox="0 0 600 280" preserveAspectRatio="none">
        <path d="M40 220 C120 200 160 120 240 150 S360 90 420 110 S540 60 600 70" fill="none" stroke="currentColor" strokeWidth="6" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

// ───────────────────────── KPI cards ─────────────────────────

const KPI_ICON: Record<AnalyticsKpi['key'], IconName> = {
  views: 'eye', likes: 'heart', comments: 'message', shares: 'share', watchTimeH: 'clock', engagementRate: 'pulse', posts: 'video', viewsPerUsd: 'wallet',
};
const KPI_LABEL: Record<AnalyticsKpi['key'], string> = {
  views: 'Views', likes: 'Likes', comments: 'Comments', shares: 'Shares', watchTimeH: 'Watch time', engagementRate: 'Engagement rate', posts: 'Posts tracked', viewsPerUsd: 'Views per $',
};
export const KPI_ORDER: AnalyticsKpi['key'][] = ['views', 'likes', 'comments', 'shares', 'watchTimeH', 'engagementRate', 'posts', 'viewsPerUsd'];

/** One KPI with its change against the previous period of the same length (▲/▼, sign and colour, spoken text). */
export function KpiCard({ kpi, range, hasCost }: { kpi: AnalyticsKpi; range: number; hasCost: boolean }) {
  const v = kpiValue(kpi, hasCost);
  const t = kpi.key === 'viewsPerUsd' && !hasCost ? null : kpiTrend(kpi, range);
  const label = kpi.label || KPI_LABEL[kpi.key];
  return (
    <Card className="min-w-0 p-4" data-kpi={kpi.key}>
      <p className="flex items-center gap-1.5 text-sm text-fg-2"><Icon name={KPI_ICON[kpi.key]} className="h-3.5 w-3.5 shrink-0 text-fg-3" /><span className="truncate">{label}</span></p>
      <p className="mt-2 truncate text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums" title={v.exact}>
        <span aria-hidden>{v.text}</span><span className="sr-only">{v.exact}</span>
      </p>
      <p className="mt-2.5 min-h-[18px] text-xs text-fg-3" data-trend={t?.dir ?? 'none'}>
        {kpi.key === 'viewsPerUsd' && !hasCost ? 'No AI cost recorded in this period' : t ? (
          <>
            <span aria-hidden className={cx('font-medium tabular-nums', t.dir === 'up' ? 'text-ok' : t.dir === 'down' ? 'text-bad' : 'text-fg-2')}>
              {t.dir === 'up' ? '▲ ' : t.dir === 'down' ? '▼ ' : ''}{t.text}
            </span>
            <span aria-hidden> vs previous {range} days</span>
            <span className="sr-only">{t.spoken}</span>
          </>
        ) : (
          <><span aria-hidden className="font-medium text-fg-2">—</span><span aria-hidden> no data for the previous {range} days</span><span className="sr-only">No data to compare with in the previous {range} days</span></>
        )}
      </p>
    </Card>
  );
}

export function KpiSkeleton() {
  return (
    <Card className="p-4" aria-hidden>
      <Bone className="h-4 w-24" /><Bone className="mt-3 h-7 w-20" /><Bone className="mt-3 h-3 w-32" />
    </Card>
  );
}

// ───────────────────────── line chart ─────────────────────────

export interface ChartSeries { key: string; name: string; color: string; values: number[] }

/**
 * A responsive multi-line chart drawn at the container's real pixel width (labels never scale). Hover or touch shows a
 * crosshair and a tooltip with the exact values of that day; focus it and use ← → (Home / End, PgUp / PgDn = a week) to
 * read day by day, announced to screen readers. X labels thin out on narrow widths; the y axis uses nice round ticks.
 */
export function LineChart({ days, series, label, fmtLabel = (d: string) => fmtDay(d) }: { days: string[]; series: ChartSeries[]; label: string; fmtLabel?: (d: string) => string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const gradId = useId().replace(/:/g, '');
  const n = days.length;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(Math.floor(el.clientWidth));
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => setActive((a) => (a === null ? null : Math.min(a, n - 1))), [n]);

  const H = width && width < 480 ? 220 : 280;
  const W = Math.max(width, 260);
  const max = Math.max(0, ...series.flatMap((s) => s.values));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const tickText = ticks.map(fmtCompact);
  const pl = Math.round(Math.max(...tickText.map((t) => t.length)) * 6.8 + 14);
  const pr = 14, pt = 12, pb = 28;
  const pw = Math.max(1, W - pl - pr), ph = H - pt - pb;
  const X = (i: number) => pl + (n <= 1 ? pw / 2 : (pw * i) / (n - 1));
  const Y = (v: number) => pt + ph * (1 - v / top);

  // X labels: as many as fit (about one per 64 px), always including the last day.
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 64))));
  const xLabels: number[] = [];
  for (let i = n - 1; i >= 0; i -= every) xLabels.push(i);

  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || n === 0) return;
    const i = n <= 1 ? 0 : Math.round(((clientX - r.left - pl) / pw) * (n - 1));
    setActive(Math.max(0, Math.min(n - 1, i)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    const at = active ?? n - 1;
    const go = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: n - 1, PageUp: at - 7, PageDown: at + 7 }[e.key];
    if (go !== undefined) { e.preventDefault(); setActive(Math.max(0, Math.min(n - 1, go))); }
    else if (e.key === 'Escape') setActive(null);
  };

  const total = (i: number) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0);
  const spoken = active === null ? '' : `${fmtDay(days[active], { weekday: 'long', month: 'long', day: 'numeric' })} (UTC): ${series.map((s) => `${s.name} ${fmtInt(s.values[active] ?? 0)}`).join(', ')}${series.length > 1 ? `. Total ${fmtInt(total(active))}` : ''}.`;
  const summary = useMemo(() => {
    if (!n || !series.length) return '';
    let best = 0;
    for (let i = 1; i < n; i++) if (total(i) > total(best)) best = i;
    const sum = days.reduce((a, _, i) => a + total(i), 0);
    if (!sum) return `No new views in these ${n} days.`;
    return `${fmtInt(sum)} views over ${n} days. Busiest day ${fmtDay(days[best], { month: 'long', day: 'numeric' })} with ${fmtInt(total(best))}.`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, series]);

  return (
    <div
      ref={box}
      tabIndex={0}
      role="group"
      aria-roledescription="chart"
      aria-label={`${label}. ${summary} Use the left and right arrow keys to read each day.`}
      data-testid="views-chart"
      onFocus={() => { setFocused(true); setActive((a) => a ?? n - 1); }}
      onBlur={() => { setFocused(false); setActive(null); }}
      onKeyDown={onKey}
      onPointerMove={(e) => pick(e.clientX)}
      onPointerDown={(e) => pick(e.clientX)}
      onPointerLeave={() => { if (!focused) setActive(null); }}
      className="relative select-none rounded-ctl [touch-action:pan-y] focus-visible:outline-offset-4"
      style={{ height: H }}
    >
      {width > 0 && (
        <svg width={W} height={H} aria-hidden className="block overflow-visible">
          {/* grid + y axis */}
          {ticks.map((v, k) => (
            <g key={v}>
              <line x1={pl} x2={W - pr} y1={Y(v)} y2={Y(v)} stroke={k === 0 ? 'var(--line-2)' : 'var(--line)'} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={pl - 8} y={Y(v) + 4} textAnchor="end" fontSize={11} fill="var(--fg-2)" className="tabular-nums">{tickText[k]}</text>
            </g>
          ))}
          {/* x axis labels */}
          {xLabels.map((i) => {
            const x = X(i);
            const anchor = n > 1 && x - pl < 22 ? 'start' : W - pr - x < 22 ? 'end' : 'middle';
            return <text key={i} x={x} y={H - 8} textAnchor={anchor} fontSize={11} fill="var(--fg-2)">{fmtLabel(days[i])}</text>;
          })}
          {/* one series: a faint area under the line */}
          {series.length === 1 && n > 1 && (
            <>
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={series[0].color} stopOpacity={0.22} />
                  <stop offset="1" stopColor={series[0].color} stopOpacity={0} />
                </linearGradient>
              </defs>
              <path d={`${series[0].values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join(' ')} L${X(n - 1)} ${Y(0)} L${X(0)} ${Y(0)} Z`} fill={`url(#${gradId})`} />
            </>
          )}
          {/* lines, each with a surface halo so crossings stay readable */}
          {series.map((s) => {
            const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join(' ');
            return (
              <g key={s.key} data-series={s.key}>
                <path d={d} fill="none" stroke="var(--surface)" strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" />
                <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {(n <= 14 ? s.values.map((_, i) => i) : [n - 1]).map((i) => (
                  <circle key={i} cx={X(i)} cy={Y(s.values[i] ?? 0)} r={3.5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
                ))}
              </g>
            );
          })}
          {/* crosshair */}
          {active !== null && (
            <g>
              <line x1={X(active)} x2={X(active)} y1={pt} y2={H - pb} stroke="var(--fg-3)" strokeWidth={1} strokeDasharray="3 3" />
              {series.map((s) => <circle key={s.key} cx={X(active)} cy={Y(s.values[active] ?? 0)} r={5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />)}
            </g>
          )}
        </svg>
      )}
      {active !== null && width > 0 && (
        <div
          aria-hidden
          data-testid="chart-tooltip"
          className="pointer-events-none absolute top-2 z-10 rounded-ctl border border-line bg-surface-solid px-3 py-2 text-sm shadow-lg"
          style={tipStyle(X(active), W)}
        >
          <p className="font-medium">{fmtDay(days[active], { weekday: 'short', month: 'short', day: 'numeric' })} <span className="text-xs font-normal text-fg-3">UTC</span></p>
          <ul className="mt-1 space-y-0.5">
            {series.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-4">
                <span className="flex min-w-0 items-center gap-1.5 text-fg-2"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} /><span className="truncate">{s.name}</span></span>
                <span className="font-medium tabular-nums">{fmtInt(s.values[active] ?? 0)}</span>
              </li>
            ))}
          </ul>
          {series.length > 1 && (
            <p className="mt-1 flex justify-between gap-4 border-t border-line pt-1"><span className="text-fg-2">Total</span><span className="font-semibold tabular-nums">{fmtInt(total(active))}</span></p>
          )}
        </div>
      )}
      <p className="sr-only" aria-live="polite">{focused ? spoken : ''}</p>
    </div>
  );
}

/** Beside the crosshair, on the side with more room, never wider than that room (no page overflow at 390 px). */
function tipStyle(x: number, w: number): React.CSSProperties {
  const right = x > w / 2;
  const room = Math.max(130, (right ? x : w - x) - 12);
  const size = { maxWidth: Math.min(240, room), minWidth: Math.min(160, room) };
  return right ? { ...size, right: w - x + 12 } : { ...size, left: x + 12 };
}

// ───────────────────────── daily views card ─────────────────────────

type ChartView = 'chart' | 'table';

/** FR-ANL-02: views over time by platform, with legend toggles and a table view of the same numbers. */
export function DailyViewsCard({ summary, loading, emptyNote }: { summary: AnalyticsSummary | undefined; loading: boolean; emptyNote?: React.ReactNode }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [view, setView] = useState<ChartView>('chart');
  const all = useMemo(() => (summary?.series ?? []).map((s) => ({
    key: s.platform, name: platformName(s.platform), color: PLATFORM_COLOR[s.platform as SocialPlatform] ?? 'var(--accent)', values: s.points.map((p) => p.views),
  })), [summary]);
  const days = useMemo(() => {
    if (summary?.series[0]) return summary.series[0].points.map((p) => p.day);
    return [];
  }, [summary]);
  const shown = all.filter((s) => !hidden.has(s.key));
  const totals = (s: ChartSeries) => s.values.reduce((a, v) => a + v, 0);
  const toggle = (k: string) => setHidden((h) => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const hasData = !!summary && summary.coverage.trackedPosts > 0 && all.length > 0;

  return (
    <Card className="min-w-0" data-testid="daily-views">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 sm:px-5">
        <div className="min-w-0">
          <h2 id="daily-views-h" className="font-medium">Daily views by platform</h2>
          <p className="mt-0.5 text-sm text-fg-3">New views per day (UTC dates){hasData && all.length > 1 ? ' · select a platform to hide or show it' : ''}</p>
        </div>
        {hasData && (
          <div role="radiogroup" aria-label="Show as" className="flex rounded-ctl border border-line-2 p-0.5">
            {(['chart', 'table'] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)} className={cx('inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-sm capitalize', view === v ? 'bg-ink font-medium text-ink-fg' : 'text-fg-2 hover:text-fg')}>
                <Icon name={v === 'chart' ? 'chart' : 'table'} className="h-3.5 w-3.5" />{v}
              </button>
            ))}
          </div>
        )}
      </div>

      {hasData && (
        <div role="group" aria-label="Platforms in the chart" className="flex flex-wrap gap-1.5 px-4 pt-3 sm:px-5">
          {all.map((s) => {
            const on = !hidden.has(s.key);
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={on}
                data-platform={s.key}
                onClick={() => toggle(s.key)}
                className={cx('inline-flex h-8 items-center gap-2 rounded-ctl border px-2.5 text-sm transition-colors', on ? 'border-line-2 bg-surface text-fg hover:bg-surface-2' : 'border-dashed border-line-2 bg-transparent text-fg-3 hover:text-fg-2')}
              >
                <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={on ? { background: s.color } : { boxShadow: `inset 0 0 0 1.5px ${s.color}` }} />
                <span className={cx(!on && 'line-through')}>{s.name}</span>
                <span className="font-mono text-xs tabular-nums text-fg-3">{fmtCompact(totals(s))}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="px-4 pb-4 pt-3 sm:px-5">
        {loading && !summary ? <ChartSkeleton /> : !hasData ? (
          emptyNote
        ) : !shown.length ? (
          <p className="grid h-[220px] place-items-center rounded-ctl border border-dashed border-line-2 text-center text-sm text-fg-2">All platforms are hidden. Select one above to show it.</p>
        ) : view === 'chart' ? (
          <LineChart days={days} series={shown} label="Daily views by platform" />
        ) : (
          <div tabIndex={0} role="region" aria-label="Daily views table" className="max-h-[380px] overflow-auto rounded-ctl border border-line" data-testid="views-table">
            <table className="w-full min-w-[360px] text-sm">
              <caption className="sr-only">Daily new views by platform, UTC dates</caption>
              <thead className="sticky top-0 bg-surface-2 text-left text-xs text-fg-2">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Day (UTC)</th>
                  {shown.map((s) => <th key={s.key} scope="col" className="px-3 py-2 text-right font-medium">{s.name}</th>)}
                  {shown.length > 1 && <th scope="col" className="px-3 py-2 text-right font-medium">Total</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {days.map((d, i) => (
                  <tr key={d} data-day={d}>
                    <th scope="row" className="whitespace-nowrap px-3 py-1.5 text-left font-normal text-fg-2"><time dateTime={d}>{fmtDay(d, { weekday: 'short', month: 'short', day: 'numeric' })}</time></th>
                    {shown.map((s) => <td key={s.key} className="px-3 py-1.5 text-right tabular-nums">{fmtInt(s.values[i] ?? 0)}</td>)}
                    {shown.length > 1 && <td className="px-3 py-1.5 text-right font-medium tabular-nums">{fmtInt(shown.reduce((a, s) => a + (s.values[i] ?? 0), 0))}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-line-2 font-medium">
                <tr>
                  <th scope="row" className="px-3 py-2 text-left">Total</th>
                  {shown.map((s) => <td key={s.key} className="px-3 py-2 text-right tabular-nums">{fmtInt(totals(s))}</td>)}
                  {shown.length > 1 && <td className="px-3 py-2 text-right tabular-nums">{fmtInt(shown.reduce((a, s) => a + totals(s), 0))}</td>}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

// ───────────────────────── campaign comparison ─────────────────────────

/** Per project: views (bar), engagement rate, AI cost and views per $. */
export function CampaignCard({ summary, loading }: { summary: AnalyticsSummary | undefined; loading: boolean }) {
  const items = [...(summary?.campaigns ?? [])].sort((a, b) => b.views - a.views);
  const max = Math.max(1, ...items.map((c) => c.views));
  return (
    <Card className="min-w-0" data-testid="campaigns">
      <div className="px-4 pt-4 sm:px-5">
        <h2 className="font-medium">Campaign comparison</h2>
        <p className="mt-0.5 text-sm text-fg-3">Views per project in this period, with engagement and what its videos cost to make</p>
      </div>
      {loading && !summary ? (
        <div className="space-y-4 p-4 sm:p-5">{[0, 1, 2].map((i) => <div key={i}><Bone className="h-4 w-40" /><Bone className="mt-2 h-2 w-full" /></div>)}</div>
      ) : !items.length ? (
        <p className="px-4 pb-5 pt-3 text-sm text-fg-3 sm:px-5">No project has tracked posts in this period.</p>
      ) : (
        <ul className="space-y-4 p-4 sm:p-5">
          {items.map((c) => (
            <li key={c.projectId} data-project={c.projectId} className="min-w-0">
              <div className="flex items-baseline justify-between gap-3">
                <Link href={`/projects/${c.projectId}`} className="min-w-0 truncate font-medium underline-offset-2 hover:underline" title={c.projectTitle}>{c.projectTitle}</Link>
                <span className="shrink-0 text-sm tabular-nums" title={`${fmtInt(c.views)} views`}><b className="font-semibold">{fmtCompact(c.views)}</b><span className="text-fg-2"> views · {fmtRate(c.engagementRate)}</span></span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-3" role="presentation">
                <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(c.views ? 1.5 : 0, (c.views / max) * 100)}%` }} />
              </div>
              <p className="mt-1 truncate text-xs text-fg-3">
                {c.clientName} · {c.posts} post{c.posts === 1 ? '' : 's'} · {c.costUsd > 0 ? `${fmtUsd(c.costUsd)} AI cost · ${fmtPerUsd(c.viewsPerUsd)} views per $` : 'no AI cost recorded'}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───────────────────────── top content ─────────────────────────

export function TopContentCard({ summary, loading }: { summary: AnalyticsSummary | undefined; loading: boolean }) {
  const items = summary?.top ?? [];
  return (
    <Card className="min-w-0" data-testid="top-content">
      <div className="px-4 pt-4 sm:px-5">
        <h2 className="font-medium">Top content</h2>
        <p className="mt-0.5 text-sm text-fg-3">Posts with the most views in this period</p>
      </div>
      {loading && !summary ? (
        <div className="space-y-3 p-4 sm:p-5">{[0, 1, 2, 3].map((i) => <Bone key={i} className="h-5 w-full" />)}</div>
      ) : !items.length ? (
        <p className="px-4 pb-5 pt-3 text-sm text-fg-3 sm:px-5">No tracked posts in this period yet.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <caption className="sr-only">Top content by views</caption>
            <thead className="border-b border-line text-left text-xs text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium sm:pl-5">Video</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Views</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Likes</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Shares</th>
                <th scope="col" className="px-4 py-2 text-right font-medium sm:pr-5"><abbr title="Engagement rate" className="no-underline">Eng.</abbr></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.map((t) => (
                <tr key={t.postId} data-post={t.postId} data-platform={t.platform}>
                  <td className="max-w-[320px] px-4 py-2.5 sm:pl-5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PlatformMark platform={t.platform} size="sm" />
                      <div className="min-w-0">
                        {t.permalink ? (
                          <a href={t.permalink} target="_blank" rel="noopener noreferrer" className="block truncate font-medium underline-offset-2 hover:underline" title={t.title}>
                            {t.title || 'Untitled'}<span className="sr-only"> on {platformName(t.platform)} (opens in a new tab)</span>
                          </a>
                        ) : <span className="block truncate font-medium" title={t.title}>{t.title || 'Untitled'}<span className="sr-only"> on {platformName(t.platform)}</span></span>}
                        <span className="block truncate text-xs text-fg-3">{t.projectTitle} · {t.clientName}</span>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-medium tabular-nums" title={fmtInt(t.totals.views)}>{fmtCompact(t.totals.views)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums" title={fmtInt(t.totals.likes)}>{fmtCompact(t.totals.likes)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums" title={fmtInt(t.totals.shares)}>{fmtCompact(t.totals.shares)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums sm:pr-5">{fmtRate(t.engagementRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ───────────────────────── project page: cost vs performance ─────────────────────────

/** FR-ANL-03: what this project's videos cost to make, next to how they perform. */
export function CostPerformanceCard({ projectId }: { projectId: string }) {
  const q = useProjectAnalytics(projectId);
  const a = q.data;
  if (q.isLoading) {
    return <Card className="p-5" aria-busy="true"><Bone className="h-5 w-44" /><div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Bone key={i} className="h-12" />)}</div></Card>;
  }
  if (q.error) return <Card className="p-5"><h2 className="mb-2 font-medium">Cost vs performance</h2><ErrorBanner error={q.error} /></Card>;
  if (!a) return null;
  const sum = (k: 'views' | 'likes' | 'comments' | 'shares') => a.posts.reduce((t, p) => t + (p.totals?.[k] ?? 0), 0);
  const stats: { label: string; value: string; hint?: string }[] = [
    { label: 'AI cost', value: fmtUsd(a.costUsd), hint: 'Every run of this project' },
    { label: 'Views', value: fmtCompact(a.views), hint: fmtInt(a.views) },
    { label: 'Views per $', value: fmtPerUsd(a.viewsPerUsd), hint: a.viewsPerUsd === null ? 'No AI cost recorded' : undefined },
    { label: 'Cost per 1k views', value: a.costPer1kViews === null ? '—' : fmtUsd(a.costPer1kViews), hint: a.costPer1kViews === null ? (a.views ? 'No AI cost recorded' : 'No views yet') : undefined },
  ];
  return (
    <Card className="min-w-0" data-testid="cost-performance">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 sm:px-5">
        <div className="min-w-0">
          <h2 id="cost-perf-h" className="font-medium">Cost vs performance</h2>
          <p className="mt-0.5 text-sm text-fg-3">What this project&apos;s videos cost to make, next to how their posts perform</p>
        </div>
        <Link href={`/analytics?projectId=${projectId}`} className="inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line-2 px-2.5 text-sm font-medium hover:bg-surface-2">
          <Icon name="chart" className="h-3.5 w-3.5" />Open in Analytics
        </Link>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 px-4 py-4 sm:grid-cols-4 sm:px-5">
        {stats.map((s) => (
          <div key={s.label} className="min-w-0">
            <dt className="text-xs text-fg-3">{s.label}</dt>
            <dd className="mt-1 truncate text-[20px] font-semibold leading-tight tabular-nums" title={s.hint}>{s.value}</dd>
            {s.hint && <dd className="truncate text-xs text-fg-3">{s.hint}</dd>}
          </div>
        ))}
      </dl>
      {!a.posts.length ? (
        <p className="border-t border-line px-4 py-4 text-sm text-fg-2 sm:px-5">No published posts yet. Views appear the day after a video is published.</p>
      ) : (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[560px] text-sm">
            <caption className="sr-only">Performance of each post of this project</caption>
            <thead className="text-left text-xs text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium sm:pl-5">Post</th>
                <th scope="col" className="px-3 py-2 font-medium">Published</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Views</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Likes</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Comments</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Shares</th>
                <th scope="col" className="px-4 py-2 text-right font-medium sm:pr-5"><abbr title="Engagement rate" className="no-underline">Eng.</abbr></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line border-t border-line">
              {a.posts.map((p) => (
                <tr key={p.postId} data-post={p.postId} data-platform={p.platform}>
                  <td className="max-w-[260px] px-4 py-2.5 sm:pl-5">
                    <div className="flex min-w-0 items-center gap-2">
                      <PlatformMark platform={p.platform} size="sm" />
                      <span className="min-w-0 truncate">
                        {p.permalink ? (
                          <a href={p.permalink} target="_blank" rel="noopener noreferrer" className="font-medium underline-offset-2 hover:underline">{platformName(p.platform)}<span className="sr-only"> post (opens in a new tab)</span></a>
                        ) : <span className="font-medium">{platformName(p.platform)}</span>}
                        <span className="text-fg-3"> · {p.accountName}</span>
                      </span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-fg-2">{p.publishedAt ? new Date(p.publishedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—'}</td>
                  {p.totals ? (
                    <>
                      <td className="px-3 py-2.5 text-right font-medium tabular-nums">{fmtInt(p.totals.views)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(p.totals.likes)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(p.totals.comments)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(p.totals.shares)}</td>
                    </>
                  ) : <td colSpan={4} className="px-3 py-2.5 text-right text-xs text-fg-3">Data appears the day after publishing</td>}
                  <td className="px-4 py-2.5 text-right tabular-nums sm:pr-5">{fmtRate(p.engagementRate)}</td>
                </tr>
              ))}
            </tbody>
            {a.posts.length > 1 && (
              <tfoot className="border-t border-line-2 font-medium">
                <tr>
                  <th scope="row" colSpan={2} className="px-4 py-2 text-left sm:pl-5">Total</th>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtInt(sum('views'))}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtInt(sum('likes'))}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtInt(sum('comments'))}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtInt(sum('shares'))}</td>
                  <td className="px-4 py-2 sm:pr-5" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      <p className="border-t border-line px-4 py-2.5 text-xs text-fg-3 sm:px-5">
        {a.lastPulledDay ? `Metrics last pulled for ${fmtDay(a.lastPulledDay, { month: 'short', day: 'numeric', year: 'numeric' })} (UTC).` : 'No metrics pulled yet.'} Metrics are pulled daily for {ANALYTICS_TRACK_DAYS} days after a post goes live.
      </p>
    </Card>
  );
}
