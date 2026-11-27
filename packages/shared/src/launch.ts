// GA (build guide: "UAT sign-off; platform approvals; go-live checklist", docs/15 §8, test strategy §6 + §8).
// Automatic items are computed from the running system; manual items are signed off by a person; the go-live
// decision (Business Owner) is only possible when nothing required is still blocking.
import { z } from 'zod';

export const LAUNCH_GROUPS = ['compliance', 'security', 'providers', 'recovery', 'quality', 'beta'] as const;
export type LaunchGroup = (typeof LAUNCH_GROUPS)[number];
export const LAUNCH_GROUP_LABEL: Record<LaunchGroup, string> = {
  compliance: 'Platforms and compliance', security: 'Security', providers: 'Providers and channels',
  recovery: 'Data and recovery', quality: 'Quality (exit criteria)', beta: 'Beta and UAT',
};

export interface LaunchItemDef {
  key: string;
  group: LaunchGroup;
  label: string;
  kind: 'auto' | 'manual';
  /** Blocks the go-live decision until it passes (auto) or is done / waived (manual). */
  required: boolean;
  /** Where the requirement comes from. */
  ref: string;
  /** What to do or where the evidence is. */
  help: string;
}

export const LAUNCH_ITEMS: LaunchItemDef[] = [
  { key: 'youtube_audit', group: 'compliance', label: 'YouTube API audit approved (or the private-upload workaround accepted)', kind: 'manual', required: true, ref: 'NFR-CMP-02', help: 'Google takes weeks: submit early. Until approved, uploads from an unaudited app stay private.' },
  { key: 'meta_review', group: 'compliance', label: 'Meta App Review approved for Instagram, Facebook and Threads publishing', kind: 'manual', required: true, ref: 'NFR-CMP-02', help: 'Needs the privacy policy URL and the data deletion callback below.' },
  { key: 'legal_pages', group: 'compliance', label: 'Privacy policy, terms and data deletion page reviewed by counsel and published', kind: 'manual', required: true, ref: 'NFR-CMP-01', help: 'Drafts are live at /privacy, /terms and /data-deletion. Replace the draft notes once counsel approves.' },
  { key: 'ai_disclosure', group: 'compliance', label: 'AI-generated videos carry the platforms\' AI-content label', kind: 'auto', required: true, ref: 'NFR-CMP-04', help: 'On by default for every post; the Publish page shows it per platform.' },
  { key: 'production_config', group: 'security', label: 'Production configuration: HTTPS, strong passwords, no simulations', kind: 'auto', required: true, ref: 'NFR-SEC-08', help: 'The server refuses to start in production while any of these fail.' },
  { key: 'security_review', group: 'security', label: 'Security review: no open high or critical findings', kind: 'manual', required: true, ref: 'Test strategy §6', help: 'Evidence: apps/backend/load/SECURITY.md and `pnpm audit --prod`.' },
  { key: 'bitlocker', group: 'security', label: 'BitLocker on the production laptop and a strong OS login', kind: 'manual', required: true, ref: 'docs/15 §8', help: 'Settings → Privacy & security → Device encryption.' },
  { key: 'master_key', group: 'security', label: 'ENCRYPTION_KEY stored in the password manager; no secrets in git', kind: 'manual', required: true, ref: 'docs/11 §4', help: 'Without this key, stored provider keys and tokens cannot be decrypted after a restore.' },
  { key: 'ai_providers', group: 'providers', label: 'Real AI providers connected', kind: 'auto', required: true, ref: 'docs/10', help: 'AI Model Settings: add keys, then set AI_SIMULATE=false.' },
  { key: 'platform_credentials', group: 'providers', label: 'Real platform app credentials (YouTube, Meta)', kind: 'auto', required: true, ref: 'docs/06 §7', help: 'Set the app credentials, then PUBLISH_SIMULATE=false.' },
  { key: 'alert_channel', group: 'providers', label: 'Alert channel tested: a test alert was really delivered', kind: 'auto', required: true, ref: 'docs/15 §8', help: 'Set RESEND_API_KEY or TELEGRAM_BOT_TOKEN, then Ops → Send test alert.' },
  { key: 'payments', group: 'providers', label: 'Payment provider connected', kind: 'auto', required: false, ref: 'BRD §6.2 (not in v1)', help: 'Optional for v1: billing runs on simulated payments until a provider is added.' },
  { key: 'backups', group: 'recovery', label: 'Nightly encrypted backup succeeded in the last 26 hours', kind: 'auto', required: true, ref: 'docs/15 §4', help: 'Ops → Backups.' },
  { key: 'backups_offsite', group: 'recovery', label: 'Backups stored off this machine (Cloudflare R2)', kind: 'auto', required: true, ref: 'docs/15 §4', help: 'Point S3_ENDPOINT at R2 for production.' },
  { key: 'restore_drill', group: 'recovery', label: 'A restore drill passed in the last 30 days', kind: 'auto', required: true, ref: 'docs/15 §4.2', help: 'Ops → Run restore drill.' },
  { key: 'budgets_alerts', group: 'recovery', label: 'Budgets set and someone receives alerts', kind: 'auto', required: true, ref: 'FR-BUD-01', help: 'AI Model Settings → budgets; Settings → Notifications → recipients or Telegram.' },
  { key: 'chaos', group: 'quality', label: 'Chaos tests CH-01 to CH-14 pass', kind: 'manual', required: true, ref: 'Test strategy §6', help: 'Evidence: apps/backend/chaos/REPORT.md (CH-04/05/06 need the containers restarted).' },
  { key: 'performance', group: 'quality', label: 'NFR performance targets met', kind: 'manual', required: true, ref: 'NFR-PERF-02/07', help: 'Evidence: apps/backend/load/REPORT.md, measured on the production machine.' },
  { key: 'accessibility', group: 'quality', label: 'No serious accessibility issues on any screen', kind: 'manual', required: true, ref: 'E2E-07', help: 'Evidence: node e2e/a11y.mjs (every screen, light + dark).' },
  { key: 'defects', group: 'quality', label: 'No open S1 or S2 defects; all Must features pass', kind: 'manual', required: true, ref: 'Test strategy §6–7', help: 'S1: data loss, duplicate or unapproved post, budget breach, secret leak.' },
  { key: 'pilot_accounts', group: 'beta', label: 'Pilot clients\' accounts connected and tested with a private post', kind: 'manual', required: true, ref: 'docs/15 §8', help: 'Social Accounts → connect, then publish one private test video per platform.' },
  { key: 'uat_feedback', group: 'beta', label: 'UAT feedback on at least 10 videos from each of 2 pilot clients', kind: 'auto', required: true, ref: 'Test strategy §8', help: 'Editors and pilots answer the 4 questions under each finished video (AI Video Studio → Render).' },
  { key: 'runbooks', group: 'beta', label: 'Runbooks reviewed by the on-duty engineer', kind: 'manual', required: true, ref: 'docs/15', help: 'Walk through §6 with the person who will be on call.' },
  { key: 'uat_po', group: 'beta', label: 'UAT signed off by the Product Owner', kind: 'manual', required: true, ref: 'Test strategy §8', help: 'Against the exit criteria above.' },
  { key: 'uat_bo', group: 'beta', label: 'UAT signed off by the Business Owner', kind: 'manual', required: true, ref: 'Test strategy §8', help: 'Against the exit criteria above.' },
];
export const UAT_MIN_VIDEOS_PER_CLIENT = 10;
export const UAT_MIN_CLIENTS = 2;

export type AutoStatus = 'pass' | 'simulated' | 'fail';
export type ManualStatus = 'open' | 'done' | 'waived';
export interface LaunchItemView extends LaunchItemDef {
  status: AutoStatus | ManualStatus;
  /** Auto: what was measured. Manual: the sign-off note. */
  detail: string;
  /** Required and not pass / done / waived. */
  blocking: boolean;
  signedBy: string | null;
  signedAt: string | null;
}
export interface UatSummary {
  entries: number;
  videos: number;
  usablePct: number | null;
  avgMinutes: number | null;
  approvalClearPct: number | null;
  errorPct: number | null;
  perClient: { clientId: string; name: string; videos: number; usablePct: number | null; avgMinutes: number | null }[];
  recentErrors: { projectId: string; projectTitle: string; clientName: string; by: string; errors: string; at: string }[];
}
export interface LaunchView {
  items: LaunchItemView[];
  summary: { total: number; ready: number; blocking: number; simulated: number };
  decision: { decidedBy: string; decidedAt: string; note: string } | null;
  uat: UatSummary;
  build: { version: string; commit: string | null; environment: string; startedAt: string };
}

export const LaunchItemBody = z
  .object({ status: z.enum(['open', 'done', 'waived']), note: z.string().trim().max(1000).optional() })
  .strict()
  .refine((b) => b.status !== 'waived' || (b.note?.length ?? 0) >= 10, { message: 'A waiver needs a reason (10+ characters).', path: ['note'] })
  .refine((b) => b.status !== 'done' || (b.note?.length ?? 0) >= 3, { message: 'Add a short note: what was checked, or a link to the evidence.', path: ['note'] });
export type LaunchItemBody = z.infer<typeof LaunchItemBody>;
export const GoLiveBody = z.object({ note: z.string().trim().min(10, 'Say what was decided (10+ characters).').max(1000) }).strict();

export const UatFeedbackBody = z
  .object({
    usable: z.boolean(), // usable without edits?
    minutes: z.number().int().min(1).max(600), // how long did it take?
    approvalClear: z.boolean().nullable().default(null), // was the approval experience clear? (null: no client review yet)
    hadErrors: z.boolean(),
    errors: z.string().trim().max(2000).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((b) => !b.hadErrors || (b.errors?.length ?? 0) >= 5, { message: 'Describe the error (what happened, where).', path: ['errors'] });
export type UatFeedbackBody = z.infer<typeof UatFeedbackBody>;
export interface UatFeedbackView {
  id: string; projectId: string; userId: string; userName: string; usable: boolean; minutes: number; approvalClear: boolean | null;
  hadErrors: boolean; errors: string | null; notes: string | null; version: number | null; updatedAt: string;
}

export interface DataDeletionStatus { confirmationCode: string; platform: string; status: 'completed' | 'no_data'; accounts: number; requestedAt: string; completedAt: string | null }
