// Phase 9: alerts, notifications, backups, ops (docs/15 §4–5, docs/09 §2.8).
import { z } from 'zod';

export const ALERT_KINDS = [
  'run_failed', 'budget_80', 'budget_100', 'provider_circuit_open', 'queue_backlog', 'account_needs_reconnect',
  'publish_failed', 'disk_low', 'backup_failed', 'approval_due', 'payment_failed', 'refund_failed', 'plan_limit', 'video_late', 'video_skipped', 'schedule_paused',
  'approval_approved', 'approval_changes_requested', 'review_comment', 'publish_needs_decision', 'post_published', 'limit_request', 'test',
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
/** Notices: good news or an FYI. They clear by themselves a few days after they last changed (docs/35 G9). */
export const NOTICE_KINDS: readonly AlertKind[] = ['approval_approved', 'review_comment', 'post_published'];
export const ALERT_SEVERITIES = ['info', 'medium', 'high', 'critical'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

/** Runbook mapping (docs/15 §5): severity and the runbook section shown next to each alert. */
export const ALERT_RULES: Record<AlertKind, { label: string; severity: AlertSeverity; runbook: string }> = {
  run_failed: { label: 'Run failed', severity: 'medium', runbook: '§6.1 A run failed' },
  budget_80: { label: 'Budget 80%', severity: 'medium', runbook: '§6.6 Budget reached' },
  budget_100: { label: 'Budget reached', severity: 'high', runbook: '§6.6 Budget reached' },
  provider_circuit_open: { label: 'Provider circuit open', severity: 'medium', runbook: '§6.2 Provider circuit open' },
  queue_backlog: { label: 'Queue backlog', severity: 'medium', runbook: '§6.4 Queue backlog' },
  account_needs_reconnect: { label: 'Account needs reconnect', severity: 'high', runbook: '§6.5 Publishing problem' },
  publish_failed: { label: 'Publish failed', severity: 'high', runbook: '§6.5 Publishing problem' },
  disk_low: { label: 'Disk space low', severity: 'high', runbook: '§6.7 Disk space low' },
  backup_failed: { label: 'Backup failed', severity: 'high', runbook: '§4 Backups and restore' },
  approval_due: { label: 'Client approval due', severity: 'info', runbook: 'FR-APR-07 reminders' },
  payment_failed: { label: 'Payment failed', severity: 'high', runbook: '§6.10 Billing: payment failed' },
  refund_failed: { label: 'Refund failed', severity: 'high', runbook: '§6.10 Billing: refund failed' },
  plan_limit: { label: 'Plan videos used', severity: 'info', runbook: '§6.10 Billing: plan limit' },
  // docs/35 G7: the posting-schedule planner tells people what it did on its own.
  video_late: { label: 'Video late', severity: 'medium', runbook: 'FR-SCH: answer post late or skip' },
  video_skipped: { label: 'Video skipped', severity: 'medium', runbook: 'FR-SCH: late videos' },
  schedule_paused: { label: 'Schedule paused', severity: 'high', runbook: 'FR-SCH: turn the schedule on again' },
  // docs/35 G9/G10: the team hears about client decisions and publishing outcomes without keeping a page open.
  approval_approved: { label: 'Client approved', severity: 'info', runbook: 'FR-APR-04: approved videos publish on schedule' },
  approval_changes_requested: { label: 'Client asked for changes', severity: 'medium', runbook: 'FR-APR-04: regenerate and send the new version' },
  review_comment: { label: 'Client comments', severity: 'info', runbook: 'FR-APR-03: answer or resolve review comments' },
  publish_needs_decision: { label: 'Post needs a decision', severity: 'high', runbook: '§6.5 Publishing problem: publish now or reschedule' },
  post_published: { label: 'Post is live', severity: 'info', runbook: 'FR-PUB-05: live post' },
  // docs/35 G31: an editor at a plan limit asks the owners and admins to upgrade.
  limit_request: { label: 'Upgrade requested', severity: 'medium', runbook: '§6.10 Billing: plan limit' },
  test: { label: 'Test alert', severity: 'info', runbook: '§8 Go-live: alert channel tested' },
};

/** POST /alerts/limit-request (docs/35 G31): the limit the person hit, from the 402 details. */
export const LimitRequestBody = z.object({
  resource: z.enum(['video', 'client', 'social_account', 'seat', 'past_due']),
  used: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(0).max(1_000_000).optional(),
}).strict();

export const CHANNELS = ['in_app', 'email', 'telegram'] as const;
export type Channel = (typeof CHANNELS)[number];

export const NotificationSettingsBody = z
  .object({
    email: z.object({ enabled: z.boolean(), recipients: z.array(z.string().trim().email()).max(10) }).strict(),
    telegram: z.object({ enabled: z.boolean(), chatId: z.string().trim().max(64).nullable() }).strict(),
    /** Minimum severity sent to email/telegram (in-app always shows everything). */
    minSeverity: z.enum(ALERT_SEVERITIES),
    muted: z.array(z.enum(ALERT_KINDS)).max(ALERT_KINDS.length),
    /** Weekly digest email to owners and admins (lifecycle emails). Missing = on. */
    weeklyDigest: z.boolean().default(true),
  })
  .strict();
export type NotificationSettings = z.infer<typeof NotificationSettingsBody>;
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = { email: { enabled: true, recipients: [] }, telegram: { enabled: false, chatId: null }, minSeverity: 'medium', muted: [], weeklyDigest: true };

export const AlertsQuery = z.object({ status: z.enum(['open', 'resolved', 'all']).default('open'), limit: z.coerce.number().int().min(1).max(200).default(50) }).strict();
export const AuditQuery = z
  .object({
    action: z.string().max(80).optional(), actorKind: z.enum(['user', 'system', 'anonymous', 'client', 'platform']).optional(),
    from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional(),
    cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();

// ───────────────────────── views ─────────────────────────

export interface OpsAlertView {
  id: string; kind: AlertKind; severity: AlertSeverity; title: string; message: string; link: string | null; runbook: string;
  count: number; firstAt: string; lastAt: string; acknowledgedAt: string | null; acknowledgedByName: string | null; resolvedAt: string | null;
  deliveries: { channel: Channel; status: 'sent' | 'simulated' | 'failed' | 'skipped'; at: string; detail: string | null }[];
}

export interface MessageView {
  id: string; channel: Exclude<Channel, 'in_app'>; to: string; subject: string; body: string; status: 'sent' | 'simulated' | 'failed' | 'skipped'; html?: string | null; templateKey?: string | null; templateVersion?: number | null; error: string | null; createdAt: string; kind: string;
}

export interface BackupView {
  id: string; kind: 'postgres'; status: 'running' | 'succeeded' | 'failed'; sizeBytes: number | null; sha256: string | null; storageKey: string | null;
  encrypted: boolean; startedAt: string; finishedAt: string | null; durationMs: number | null; error: string | null; trigger: 'schedule' | 'manual';
}

export interface RestoreDrillView {
  id: string; backupId: string; status: 'running' | 'passed' | 'failed'; startedAt: string; finishedAt: string | null; durationMs: number | null;
  checks: { table: string; live: number; restored: number; ok: boolean }[]; error: string | null;
}

/** docs/35 G4: health, queues, engines, disk and backups describe the whole installation, so only platform staff get them. */
export interface OpsSummary {
  generatedAt: string; version: string; uptimeS: number; role: string;
  health?: { db: 'up' | 'down'; redis: 'up' | 'down'; storage: 'up' | 'down' };
  queues?: { name: string; waiting: number; active: number; delayed: number; failed: number; oldestWaitingS: number | null }[];
  publish: { queued: number; held: number; failed24h: number; published24h: number; oldestQueuedS: number | null };
  runs: { active: number; failed24h: number; completed24h: number; waitingGate: number };
  providers: { id: string; name: string; state: 'closed' | 'open' | 'half_open'; openSinceS: number | null }[];
  engines?: { name: string; status: 'ok' | 'down' | 'off'; detail: string }[];
  disk?: { path: string; freeBytes: number; totalBytes: number; freePct: number; rendersPaused: boolean };
  backups?: { last: BackupView | null; lastSuccessAt: string | null; lastDrill: RestoreDrillView | null; nextAt: string | null; target: string };
  alerts: { open: number; bySeverity: Record<AlertSeverity, number> };
  channels: { email: 'smtp' | 'simulated' | 'off'; telegram: 'bot' | 'simulated' | 'off' };
}
