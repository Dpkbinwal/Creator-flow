'use client';
// Data layer for analytics (Phase 8: FR-ANL-01..03). The Analytics page, the project page's Cost vs performance card,
// the calendar's post dialog and the dashboard tile read these cached queries; the workspace's `analytics.updated`
// event (sent after every metrics pull) invalidates them, so a sync shows up everywhere at once.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, getOrNull, type AnalyticsKpi, type AnalyticsSummary, type PostAnalytics, type ProjectAnalytics, type PullResult, type SocialPlatform } from './api';
import { useLive } from './live';

export type Range = 7 | 30 | 90;
export const RANGES: Range[] = [7, 30, 90];

export interface AnalyticsFilters { range: Range; clientId?: string; projectId?: string; platform?: SocialPlatform }

// ───────── query keys ─────────
export const ak = {
  all: ['analytics'] as const,
  summary: (f: AnalyticsFilters) => ['analytics', 'summary', f] as const,
  post: (id: string) => ['analytics', 'post', id] as const,
  project: (id: string) => ['analytics', 'project', id] as const,
};

const qs = (f: AnalyticsFilters) => {
  const q = new URLSearchParams({ range: String(f.range) });
  if (f.clientId) q.set('clientId', f.clientId);
  if (f.projectId) q.set('projectId', f.projectId);
  if (f.platform) q.set('platform', f.platform);
  return q.toString();
};

// ───────── queries ─────────
/** GET /analytics/summary?range=&clientId=&projectId=&platform= */
export const useAnalyticsSummary = (f: AnalyticsFilters) =>
  useQuery({
    queryKey: ak.summary(f),
    queryFn: async () => (await api<AnalyticsSummary>(`/analytics/summary?${qs(f)}`)).data,
    placeholderData: (prev) => prev, // keep the last chart on screen while another range loads
  });

/** GET /posts/:id/analytics (lifetime totals per day). 404 → null. */
export const usePostAnalytics = (postId: string | null | undefined) =>
  useQuery({
    queryKey: ak.post(postId ?? ''),
    enabled: !!postId,
    queryFn: () => getOrNull<PostAnalytics>(`/posts/${postId}/analytics`),
  });

/** GET /projects/:id/analytics (FR-ANL-03: cost per video next to its performance). 404 → null. */
export const useProjectAnalytics = (projectId: string | null | undefined) =>
  useQuery({
    queryKey: ak.project(projectId ?? ''),
    enabled: !!projectId,
    queryFn: () => getOrNull<ProjectAnalytics>(`/projects/${projectId}/analytics`),
  });

/** Live: a metrics pull refreshes every analytics query and the dashboard tiles. */
export const useAnalyticsLive = () => useLive('workspace', [[...ak.all], ['dashboard']], ['analytics.updated']);

/** POST /analytics/pull (admins): run the daily pull now. */
export function usePull() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (day?: string) => (await api<PullResult>('/analytics/pull', { method: 'POST', body: day ? { day } : {} })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ak.all });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

/** Where the CSV export downloads from (a navigation, not fetch: the browser saves the file). */
export const exportUrl = (f: AnalyticsFilters) => `/api/v1/analytics/export.csv?${qs(f)}`;

// ───────── colours ─────────
/**
 * One colour per platform, the same as the platform marks (--s1..--s4 in globals.css, a light and a dark step each).
 * Colour follows the platform, never its rank: hiding one never repaints the others. Validated as a categorical set
 * (adjacent CVD ΔE ≥ 8.4, normal-vision ΔE ≥ 19.8 in both themes); two light steps sit under 3:1 on white, so every
 * chart also has a legend with names and a table view.
 */
export const PLATFORM_COLOR: Record<SocialPlatform, string> = { youtube: 'var(--s1)', instagram: 'var(--s2)', facebook: 'var(--s3)', threads: 'var(--s4)' };

// ───────── series ─────────
/**
 * Daily NEW views from lifetime totals as of each day. The first tracked day counts everything up to it. A platform
 * can revise a total down (spam views removed); that day counts as 0 new views rather than a negative number.
 */
export function dailyNew(days: { day: string; views: number }[]) {
  return days.map((d, i) => ({ day: d.day, views: Math.max(0, d.views - (i ? days[i - 1].views : 0)) }));
}

// ───────── formatting ─────────
const compactFmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
/** 12,345 → "12.3K" (exact values go in a tooltip or the table). */
export const fmtCompact = (n: number) => (Math.abs(n) < 10_000 ? intFmt.format(n) : compactFmt.format(n));
/** 12345 → "12,345" */
export const fmtInt = (n: number) => intFmt.format(n);
/** 0.0734 → "7.3%" */
export const fmtRate = (r: number | null | undefined, digits = 1) => (r === null || r === undefined ? '—' : `${(r * 100).toFixed(digits)}%`);
/** 1.5 → "$1.50", 1234 → "$1,234" */
export const fmtUsd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
/** Watch time in hours. */
export const fmtHours = (h: number) => `${h.toLocaleString('en-US', { maximumFractionDigits: h < 10 ? 1 : 0 })} h`;
/** Views per $ (null = no cost recorded). */
export const fmtPerUsd = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n < 10 ? n.toFixed(1) : fmtCompact(Math.round(n)));

/** "2026-11-26" → "Nov 26" (UTC: analytics days are UTC dates). */
export const fmtDay = (day: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
};
/** "Nov 1 – Nov 30, 2026" */
export const fmtSpan = (from: string, to: string) =>
  from.slice(0, 4) === to.slice(0, 4)
    ? `${fmtDay(from)} – ${fmtDay(to, { month: 'short', day: 'numeric', year: 'numeric' })}`
    : `${fmtDay(from, { month: 'short', day: 'numeric', year: 'numeric' })} – ${fmtDay(to, { month: 'short', day: 'numeric', year: 'numeric' })}`;

/** The KPI's value as shown on its card. */
export function kpiValue(k: AnalyticsKpi, hasCost: boolean): { text: string; exact: string } {
  switch (k.key) {
    case 'engagementRate': return { text: fmtRate(k.value), exact: `${(k.value * 100).toFixed(2)}%` };
    case 'watchTimeH': return { text: fmtHours(k.value), exact: `${k.value.toLocaleString('en-US', { maximumFractionDigits: 2 })} hours` };
    case 'viewsPerUsd': return hasCost ? { text: fmtPerUsd(k.value), exact: `${k.value.toLocaleString('en-US', { maximumFractionDigits: 2 })} views per dollar` } : { text: '—', exact: 'No AI cost recorded' };
    default: return { text: fmtCompact(k.value), exact: fmtInt(k.value) };
  }
}

export type Trend = { dir: 'up' | 'down' | 'flat'; text: string; spoken: string } | null;

/**
 * The change against the previous period of the same length. Rates change in percentage points; everything else in %.
 * null = nothing to compare with (no data then, or a zero baseline).
 */
export function kpiTrend(k: AnalyticsKpi, range: number): Trend {
  if (k.previous === null) return null;
  const period = `the previous ${range} days`;
  if (k.key === 'engagementRate') {
    const pts = (k.value - k.previous) * 100;
    const dir = Math.abs(pts) < 0.05 ? 'flat' : pts > 0 ? 'up' : 'down';
    const text = `${dir === 'flat' ? '' : pts > 0 ? '+' : '−'}${Math.abs(pts).toFixed(1)} pts`;
    return { dir, text, spoken: dir === 'flat' ? `No change from ${period}` : `${dir === 'up' ? 'Up' : 'Down'} ${Math.abs(pts).toFixed(1)} percentage points from ${period}` };
  }
  if (k.previous === 0) {
    if (k.value === 0) return { dir: 'flat', text: '0%', spoken: `No change from ${period}` };
    return null; // growth from zero has no meaningful percentage
  }
  const pct = ((k.value - k.previous) / Math.abs(k.previous)) * 100;
  const dir = Math.abs(pct) < 0.05 ? 'flat' : pct > 0 ? 'up' : 'down';
  const mag = Math.abs(pct) >= 1000 ? fmtInt(Math.abs(pct)) : Math.abs(pct).toFixed(1);
  return { dir, text: `${dir === 'flat' ? '' : pct > 0 ? '+' : '−'}${mag}%`, spoken: dir === 'flat' ? `No change from ${period}` : `${dir === 'up' ? 'Up' : 'Down'} ${mag}% from ${period}` };
}

// ───────── chart scale ─────────
/** "Nice" y-axis ticks from 0 that cover `max` in about `count` steps (1, 2, 2.5, 5 × 10ⁿ; whole numbers only). */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  let step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  step = Math.max(1, step);
  if (!Number.isInteger(step)) step = Math.ceil(step);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
  return ticks;
}
