'use client';
// docs/38 §3.5 Autopilot series: the series list, the two-week view of drafts, the learning-loop best-time tip and
// "approve the week". The schedule itself (days, times, topic source) is saved through the posting-schedule API.
import {
  AUTOPILOT_STATUS_LABEL,
  type ApproveWeekResult, type AutopilotScheduleItem, type AutopilotStatus, type AutopilotTopicFrom, type AutopilotWeeksView, type BestTimeView,
  type PostingScheduleBody, type PostingScheduleView, type ScheduleSlot, type TopicSource,
} from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { sk } from './schedule';

export const ak = {
  all: ['autopilot'] as const,
  list: () => ['autopilot', 'list'] as const,
  weeks: (id: string, from: string | null, weeks: number) => ['autopilot', id, 'weeks', from, weeks] as const,
  bestTime: (id: string) => ['autopilot', id, 'best-time'] as const,
};

export const useAutopilotSchedules = () =>
  useQuery({ queryKey: ak.list(), queryFn: async () => (await api<{ items: AutopilotScheduleItem[] }>('/schedules')).data.items });

export const useAutopilotWeeks = (id: string | null, from: string | null, weeks = 2) =>
  useQuery({
    queryKey: ak.weeks(id ?? '', from, weeks),
    enabled: !!id,
    queryFn: async () => (await api<AutopilotWeeksView>(`/schedules/${id}/weeks?weeks=${weeks}${from ? `&from=${from}` : ''}`)).data,
  });

export const useBestTime = (id: string | null) =>
  useQuery({ queryKey: ak.bestTime(id ?? ''), enabled: !!id, queryFn: async () => (await api<BestTimeView>(`/schedules/${id}/best-time`)).data });

/** After any autopilot change: the list, the weeks, the tip, and the project's own schedule card. */
function useRefresh(projectId: string | null) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ak.all });
    if (projectId) qc.invalidateQueries({ queryKey: sk.one(projectId) });
    qc.invalidateQueries({ queryKey: ['approvals'] });
    qc.invalidateQueries({ queryKey: ['videos'] });
  };
}

export function useApplyBestTime(id: string, projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: async () => (await api<{ view: BestTimeView; slots: ScheduleSlot[]; version: number }>(`/schedules/${id}/best-time/apply`, { method: 'POST' })).data,
    onSuccess: refresh,
  });
}

export function useDismissBestTime(id: string, projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({ mutationFn: async () => (await api<BestTimeView>(`/schedules/${id}/best-time/dismiss`, { method: 'POST' })).data, onSuccess: refresh });
}

export function useApproveWeek(id: string, projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: async (weekStart: string) => (await api<ApproveWeekResult>(`/schedules/${id}/approve-week`, { method: 'POST', body: { weekStart } })).data,
    onSuccess: refresh,
  });
}

/** Saves days, times and the topic source through the schedule API (If-Match keeps two editors from overwriting). */
export function useSaveAutopilot(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: async ({ body, version }: { body: PostingScheduleBody; version: number }) =>
      (await api(`/projects/${projectId}/schedule`, { method: 'PUT', body, ifMatch: `"v${version}"` })).data,
    onSuccess: refresh,
  });
}

// ───────────── pure helpers ─────────────

/** The schedule as a save body, with `patch` applied. */
export function scheduleBody(s: PostingScheduleView, patch: Partial<PostingScheduleBody> = {}): PostingScheduleBody {
  return {
    enabled: s.enabled, timezone: s.timezone, slots: s.slots, accountIds: s.accountIds, startDate: s.startDate, endDate: s.endDate, leadHours: s.leadHours,
    topicQueue: s.topicQueue, topicSource: s.topicSource ?? 'backlog', approvalMode: s.approvalMode, autoApprove: s.autoApprove, lateDefault: s.lateDefault,
    lateMaxHours: s.lateMaxHours, dailyBudgetCap: s.dailyBudgetCap, ...patch,
  };
}

/** Weekdays in calendar order (Monday first), with 0 = Sunday as in the schedule. */
export const WEEK_ORDER: { day: number; short: string; full: string }[] = [
  { day: 1, short: 'Mon', full: 'Monday' }, { day: 2, short: 'Tue', full: 'Tuesday' }, { day: 3, short: 'Wed', full: 'Wednesday' },
  { day: 4, short: 'Thu', full: 'Thursday' }, { day: 5, short: 'Fri', full: 'Friday' }, { day: 6, short: 'Sat', full: 'Saturday' }, { day: 0, short: 'Sun', full: 'Sunday' },
];

/** Days any posting time uses. */
export const slotDays = (slots: ScheduleSlot[]) => [...new Set(slots.flatMap((s) => s.days))].sort();

/**
 * Turn a weekday on or off for every posting time. Turning the last day of a time off removes that time; turning a
 * day on with no time yet adds one at `fallbackTime`.
 */
export function toggleDay(slots: ScheduleSlot[], day: number, fallback: Pick<ScheduleSlot, 'time' | 'platforms'>): ScheduleSlot[] {
  const on = slotDays(slots).includes(day);
  if (on) return slots.map((s) => ({ ...s, days: s.days.filter((d) => d !== day) })).filter((s) => s.days.length > 0);
  if (!slots.length) return [{ time: fallback.time, days: [day], platforms: fallback.platforms }];
  return slots.map((s) => ({ ...s, days: [...s.days, day].sort() }));
}

export const STATUS_TONE: Record<AutopilotStatus, string> = {
  topic_picked: 'bg-surface-2 text-fg-2',
  draft_ready: 'bg-warn-soft text-warn',
  scheduled: 'bg-ok-soft text-ok',
  posted: 'bg-accent-soft text-accent',
  skipped: 'bg-bad-soft text-bad',
};
/** The legend's dot per status. */
export const STATUS_DOT: Record<AutopilotStatus, string> = { topic_picked: 'bg-fg-3', draft_ready: 'bg-warn', scheduled: 'bg-ok', posted: 'bg-accent', skipped: 'bg-bad' };
export const statusLabel = (s: AutopilotStatus) => AUTOPILOT_STATUS_LABEL[s];

export const TOPIC_FROM_LABEL: Record<AutopilotTopicFrom, string> = {
  queue: 'Queued topic', opportunity: 'Intel opportunity', backlog: 'Idea backlog', research: 'Researched on the brief',
};

export const TOPIC_SOURCE_OPTIONS: { id: TopicSource; label: string; hint: string }[] = [
  { id: 'backlog', label: 'Idea backlog', hint: "the project's researched ideas" },
  { id: 'opportunities', label: 'Intel opportunities', hint: "the client's rising topics, never the same twice in 60 days" },
  { id: 'both', label: 'Both', hint: 'taking turns, each filling in when the other runs out' },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parts = (day: string) => day.split('-').map(Number) as [number, number, number];
/** "28 Dec 2026 – 10 Jan 2027" (the year once when both ends share it). */
export function rangeLabel(from: string, to: string) {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return y1 === y2 ? `${d1} ${MONTHS[m1 - 1]} – ${d2} ${MONTHS[m2 - 1]} ${y2}` : `${d1} ${MONTHS[m1 - 1]} ${y1} – ${d2} ${MONTHS[m2 - 1]} ${y2}`;
}
/** "7" or "Jan 1" (the month on the 1st and on the first cell). */
export function cellDate(day: string, first: boolean) {
  const [, m, d] = parts(day);
  return d === 1 || first ? `${MONTHS[m - 1]} ${d}` : String(d);
}
export function addDays(day: string, n: number) {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** Lift as the prototype says it: "1.4×". */
export const fmtLift = (x: number) => `${x.toFixed(1).replace(/\.0$/, '')}×`;
