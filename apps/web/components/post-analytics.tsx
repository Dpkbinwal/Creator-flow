'use client';
// A published post's performance (Phase 8, FR-ANL-01) for the post dialog: lifetime totals and a sparkline of the daily
// new views from GET /posts/:id/analytics. Kept apart from components/publishing.tsx (which renders it) so the two
// files do not import each other.
import { useState } from 'react';
import type { SocialPlatform } from '../lib/api';
import { dailyNew, fmtDay, fmtHours, fmtInt, fmtRate, PLATFORM_COLOR, usePostAnalytics } from '../lib/analytics';

/** A tiny line of daily values. Each day has a hover title; the numbers are also in the list under it. */
export function Sparkline({ points, color, label }: { points: { day: string; views: number }[]; color: string; label: string }) {
  const n = points.length;
  const W = 300, H = 44, P = 3;
  const max = Math.max(1, ...points.map((p) => p.views));
  const X = (i: number) => (n <= 1 ? W / 2 : (W * i) / (n - 1));
  const Y = (v: number) => P + (H - 2 * P) * (1 - v / max);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(p.views).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} className="block h-11 w-full overflow-visible">
      <path d={`${d} L${X(n - 1)} ${H} L${X(0)} ${H} Z`} fill={color} fillOpacity={0.1} />
      <path d={d} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      {points.map((p, i) => (
        <rect key={p.day} x={X(i) - W / Math.max(2, n) / 2} y={0} width={W / Math.max(2, n)} height={H} fill="transparent">
          <title>{`${fmtDay(p.day)} (UTC): ${fmtInt(p.views)} new views`}</title>
        </rect>
      ))}
    </svg>
  );
}

export function PostAnalyticsBlock({ postId, platform }: { postId: string; platform: SocialPlatform }) {
  const q = usePostAnalytics(postId);
  const [table, setTable] = useState(false);
  const a = q.data;
  const daily = a ? dailyNew(a.days) : [];
  const t = a?.totals;
  const tracking = a?.trackingUntil
    ? new Date(a.trackingUntil).getTime() > Date.now()
      ? `Tracked daily until ${fmtDay(a.trackingUntil.slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric' })} (UTC).`
      : `Tracking finished ${fmtDay(a.trackingUntil.slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric' })} (UTC).`
    : null;
  return (
    <section aria-labelledby={`pa-${postId}`} data-testid="post-analytics" className="rounded-card border border-line p-3.5">
      <h3 id={`pa-${postId}`} className="text-sm font-medium">Performance</h3>
      {q.isLoading ? (
        <div aria-hidden className="mt-3 space-y-2"><span className="block h-11 animate-pulse rounded-[6px] bg-surface-3" /><span className="block h-4 w-2/3 animate-pulse rounded-[6px] bg-surface-3" /></div>
      ) : q.error ? (
        <p className="mt-1 text-sm text-bad">Could not load the metrics: {(q.error as Error).message}</p>
      ) : !a || !t || !a.days.length ? (
        <p className="mt-1 text-sm text-fg-2">Data appears the day after publishing.{tracking ? ` ${tracking}` : ''}</p>
      ) : (
        <>
          <dl className="mt-2 grid grid-cols-3 gap-x-4 gap-y-2 text-sm sm:grid-cols-6">
            {([
              ['Views', fmtInt(t.views)], ['Likes', fmtInt(t.likes)], ['Comments', fmtInt(t.comments)], ['Shares', fmtInt(t.shares)],
              ['Watch time', fmtHours(t.watchTimeS / 3600)], ['Engagement', fmtRate(a.engagementRate)],
            ] as const).map(([k, v]) => (
              <div key={k} className="min-w-0"><dt className="truncate text-xs text-fg-3">{k}</dt><dd className="truncate font-medium tabular-nums">{v}</dd></div>
            ))}
          </dl>
          <div className="mt-3">
            <p className="mb-1 flex items-center justify-between gap-2 text-xs text-fg-3">
              <span>New views per day (UTC)</span>
              <button type="button" aria-expanded={table} onClick={() => setTable((x) => !x)} className="underline-offset-2 hover:text-fg hover:underline">{table ? 'Hide numbers' : 'Show numbers'}</button>
            </p>
            <Sparkline
              points={daily}
              color={PLATFORM_COLOR[platform] ?? 'var(--accent)'}
              label={`New views per day from ${fmtDay(daily[0].day)} to ${fmtDay(daily[daily.length - 1].day)}: ${daily.map((p) => fmtInt(p.views)).join(', ')}`}
            />
            {table && (
              <ul tabIndex={0} aria-label="Daily numbers" className="mt-2 grid max-h-40 grid-cols-2 gap-x-4 overflow-auto text-xs sm:grid-cols-3">
                {daily.map((p) => <li key={p.day} className="flex justify-between gap-2 py-0.5"><span className="text-fg-3">{fmtDay(p.day)}</span><span className="tabular-nums">{fmtInt(p.views)}</span></li>)}
              </ul>
            )}
          </div>
          {tracking && <p className="mt-2 text-xs text-fg-3">{tracking}</p>}
        </>
      )}
    </section>
  );
}
