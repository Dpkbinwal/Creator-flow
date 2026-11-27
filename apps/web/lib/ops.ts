'use client';
// Data layer for operations (Phase 9: docs/15 §4–5, §8). The top-bar bell, the Alerts page, the Ops page, Settings →
// Notifications and the Audit log read these cached queries. The workspace's `alert.raised` event invalidates the alert
// queries (and the Ops summary), so a new alert shows up in the bell and on every open page at once.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api, ApiError,
  type AlertSeverity, type AuditEntry, type BackupView, type ChannelModes, type MessageView, type NotificationSettings, type OpsAlertView, type OpsSummary,
  type RestoreDrillView,
} from './api';
import { useLive } from './live';

// ───────── query keys ─────────
export const opk = {
  alerts: ['alerts'] as const,
  alertList: (status: AlertStatus, limit: number) => ['alerts', status, limit] as const,
  ops: ['ops'] as const,
  summary: ['ops', 'summary'] as const,
  messages: ['ops', 'messages'] as const,
  backups: ['ops', 'backups'] as const,
  drills: ['ops', 'drills'] as const,
  settings: ['notification-settings'] as const,
  audit: (f: AuditFilters) => ['audit', f] as const,
};

export type AlertStatus = 'open' | 'resolved' | 'all';
export interface AlertsPage { items: OpsAlertView[]; unacknowledged: number }

// ───────── alerts ─────────
/** GET /alerts?status=&limit= (editors see their workspace's alerts; admins also the system-wide ones). */
export const useAlerts = (status: AlertStatus, limit = 50, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: opk.alertList(status, limit),
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<AlertsPage>(`/alerts?status=${status}&limit=${limit}`)).data,
    placeholderData: (prev) => prev,
    refetchInterval: 60_000, // a safety net: `alert.raised` normally refreshes it at once
  });

/** Live: a new or repeated alert refreshes the bell, the Alerts page and the Ops page. */
export const useAlertsLive = (enabled = true) => useLive(enabled ? 'workspace' : null, [[...opk.alerts], [...opk.ops]], ['alert.raised']);

function useInvalidateAlerts() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: opk.alerts });
    qc.invalidateQueries({ queryKey: opk.ops });
  };
}

/** Replaces one alert in every cached list (so the row updates before the refetch lands). */
function usePatchAlert() {
  const qc = useQueryClient();
  return (a: OpsAlertView) => {
    qc.setQueriesData<AlertsPage>({ queryKey: opk.alerts }, (page) => {
      if (!page) return page;
      const was = page.items.find((x) => x.id === a.id);
      if (!was) return page;
      const unacknowledged = page.unacknowledged - (!was.acknowledgedAt && a.acknowledgedAt ? 1 : 0);
      return { items: page.items.map((x) => (x.id === a.id ? a : x)), unacknowledged: Math.max(0, unacknowledged) };
    });
  };
}

/** POST /alerts/:id/ack (any member). */
export function useAckAlert() {
  const patch = usePatchAlert();
  const invalidate = useInvalidateAlerts();
  return useMutation({
    mutationFn: async (id: string) => (await api<OpsAlertView>(`/alerts/${id}/ack`, { method: 'POST' })).data,
    onSuccess: (a) => { patch(a); invalidate(); },
  });
}

/** POST /alerts/:id/resolve (admins). */
export function useResolveAlert() {
  const patch = usePatchAlert();
  const invalidate = useInvalidateAlerts();
  return useMutation({
    mutationFn: async (id: string) => (await api<OpsAlertView>(`/alerts/${id}/resolve`, { method: 'POST' })).data,
    onSuccess: (a) => { patch(a); invalidate(); },
  });
}

/** POST /alerts/test (admins): a test alert through every enabled channel (go-live: "Alert channel tested"). */
export function useTestAlert() {
  const qc = useQueryClient();
  const invalidate = useInvalidateAlerts();
  return useMutation({
    mutationFn: async () => (await api<OpsAlertView>('/alerts/test', { method: 'POST' })).data,
    onSuccess: () => { invalidate(); qc.invalidateQueries({ queryKey: ['audit'] }); },
  });
}

// ───────── notification settings ─────────
export interface NotificationSettingsView { settings: NotificationSettings; channels: ChannelModes }

/** GET /notification-settings (admins). */
export const useNotificationSettings = (opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: opk.settings,
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<NotificationSettingsView>('/notification-settings')).data,
  });

/** PUT /notification-settings (admins). */
export function useSaveNotificationSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: NotificationSettings) => (await api<NotificationSettingsView>('/notification-settings', { method: 'PUT', body })).data,
    onSuccess: (v) => { qc.setQueryData(opk.settings, v); qc.invalidateQueries({ queryKey: opk.summary }); },
  });
}

// ───────── ops ─────────
/** GET /ops/summary (admins). Polled while the page is open: queues and health move on their own. */
export const useOpsSummary = (opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: opk.summary,
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<OpsSummary>('/ops/summary')).data,
    refetchInterval: 30_000,
    placeholderData: (prev) => prev,
  });

/** GET /ops/messages (admins): the email / Telegram outbox, simulated messages included. */
export const useMessages = (limit = 50, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: [...opk.messages, limit],
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<{ items: MessageView[] }>(`/ops/messages?limit=${limit}`)).data.items,
    placeholderData: (prev) => prev,
  });

/** GET /ops/backups. Polled every 3 s while one is running. */
export const useBackups = (opts: { enabled?: boolean; watch?: boolean } = {}) =>
  useQuery({
    queryKey: opk.backups,
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<{ items: BackupView[] }>('/ops/backups')).data.items,
    refetchInterval: (q) => (opts.watch || q.state.data?.some((b) => b.status === 'running') ? 3_000 : false),
  });

/** GET /ops/restore-drills. Polled every 3 s while one is running. */
export const useDrills = (opts: { enabled?: boolean; watch?: boolean } = {}) =>
  useQuery({
    queryKey: opk.drills,
    enabled: opts.enabled !== false,
    queryFn: async () => (await api<{ items: RestoreDrillView[] }>('/ops/restore-drills')).data.items,
    refetchInterval: (q) => (opts.watch || q.state.data?.some((d) => d.status === 'running') ? 3_000 : false),
  });

/**
 * A long POST (backup or restore drill, 10–60 s). If the connection drops before the answer (a proxy timeout), the job
 * keeps running on the server: the error is reported as `detached` and the lists keep polling until the row finishes.
 */
// A network error, a gateway error, or a 5xx without the API error body (the proxy, not the backend, answered).
export const isDetached = (e: unknown) => !(e instanceof ApiError) || e.status === 502 || e.status === 503 || e.status === 504 || (e.status >= 500 && !e.requestId);

/** POST /ops/backups (admins): run the encrypted backup now. */
export function useRunBackup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api<BackupView>('/ops/backups', { method: 'POST' })).data,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: opk.ops });
      qc.invalidateQueries({ queryKey: opk.alerts });
      qc.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

/** POST /ops/restore-drills (admins): restore the latest backup into a scratch database and compare row counts. */
export function useRunDrill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api<RestoreDrillView>('/ops/restore-drills', { method: 'POST' })).data,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: opk.ops });
      qc.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

// ───────── audit ─────────
export const ACTOR_KINDS = ['user', 'system', 'anonymous', 'client', 'platform'] as const;
export interface AuditFilters { action?: string; actorKind?: (typeof ACTOR_KINDS)[number]; from?: string; to?: string }

/** "2026-11-26" (a local date input) → the start / end of that local day as an ISO instant. */
export const dayStart = (d: string) => new Date(`${d}T00:00:00`).toISOString();
export const dayEnd = (d: string) => new Date(`${d}T23:59:59.999`).toISOString();

const auditQs = (f: AuditFilters) => {
  const q = new URLSearchParams();
  if (f.action) q.set('action', f.action);
  if (f.actorKind) q.set('actorKind', f.actorKind);
  if (f.from) q.set('from', f.from);
  if (f.to) q.set('to', f.to);
  return q;
};

/** GET /audit?action=&actorKind=&from=&to=&cursor=&limit= (admins), page by page. */
export const useAudit = (f: AuditFilters, opts: { enabled?: boolean } = {}) =>
  useInfiniteQuery({
    queryKey: opk.audit(f),
    enabled: opts.enabled !== false,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = auditQs(f);
      q.set('limit', '50');
      if (pageParam) q.set('cursor', pageParam);
      return (await api<{ items: AuditEntry[]; nextCursor: string | null }>(`/audit?${q}`)).data;
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: (prev) => prev,
  });

/** Where the audit CSV downloads from (a navigation, not fetch: the browser saves the file). */
export const auditExportUrl = (f: AuditFilters) => {
  const q = auditQs(f).toString();
  return `/api/v1/audit/export.csv${q ? `?${q}` : ''}`;
};

// ───────── presentation ─────────
export const SEVERITY_LABEL: Record<AlertSeverity, string> = { info: 'Info', medium: 'Medium', high: 'High', critical: 'Critical' };
export const SEVERITY_TONE: Record<AlertSeverity, 'info' | 'warn' | 'bad'> = { info: 'info', medium: 'warn', high: 'bad', critical: 'bad' };
export const SEVERITY_RANK: Record<AlertSeverity, number> = { info: 0, medium: 1, high: 2, critical: 3 };
export const CHANNEL_LABEL: Record<string, string> = { in_app: 'In-app', email: 'Email', telegram: 'Telegram' };

// ───────── formatting ─────────
/** "just now", "5 min ago", "3 h ago", "2 d ago", else the date. Future instants: "in 5 h". */
export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const s = Math.round((now - t) / 1000);
  const future = s < 0;
  const a = Math.abs(s);
  const span = a < 45 ? null : a < 3600 ? `${Math.max(1, Math.round(a / 60))} min` : a < 86_400 ? `${Math.round(a / 3600)} h` : a < 30 * 86_400 ? `${Math.round(a / 86_400)} d` : null;
  if (span === null && a < 45) return future ? 'in a moment' : 'just now';
  if (span === null) return fmtDateTime(iso);
  return future ? `in ${span}` : `${span} ago`;
}

/** "Nov 26, 14:05" in the viewer's timezone (with the year when it is not this year). */
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Full timestamp for tooltips. */
export const fmtExact = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'medium' }) : '');

/** 850 → "850 ms", 12300 → "12.3 s", 125000 → "2 min 5 s". */
export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const m = Math.floor(ms / 60_000), s = Math.round((ms % 60_000) / 1000);
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** Seconds → "45 s", "12 min", "5 h 12 min", "3 d 4 h". */
export function fmtSeconds(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return m ? `${h} h ${m} min` : `${h} h`; }
  const d = Math.floor(s / 86_400), h = Math.floor((s % 86_400) / 3600);
  return h ? `${d} d ${h} h` : `${d} d`;
}

/** 1536 → "1.5 KB" (binary steps, labelled KB/MB/GB as people expect). */
export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${units[i]}`;
}

export const fmtCount = (n: number) => n.toLocaleString('en-US');
