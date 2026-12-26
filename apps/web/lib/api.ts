// Typed API client for /api/v1 (docs/09). Same-origin; the session cookie is HttpOnly.
import type { ApiErrorBody, AppearancePrefs, CaptionStyle, ErrorCode, ProjectKind, QualityTier, VideoStyleId } from '@cf/shared';

let csrfToken: string | null = null;
export const setCsrf = (t: string | null) => { csrfToken = t; };
/** For requests that cannot go through api() (XHR uploads with progress events). */
export const getCsrf = () => csrfToken;

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: ErrorCode, message: string, readonly details?: unknown, readonly requestId?: string) {
    super(message);
  }
  /** Field → message map from VALIDATION_FAILED details. */
  fieldErrors(): Record<string, string> {
    if (!Array.isArray(this.details)) return {};
    return Object.fromEntries((this.details as { path: string; message: string }[]).map((d) => [d.path, d.message]));
  }
}

export interface ApiResult<T> { data: T; etag: string | null }

export async function api<T>(path: string, opts: { method?: string; body?: unknown; ifMatch?: string | null } = {}): Promise<ApiResult<T>> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (opts.ifMatch) headers['If-Match'] = opts.ifMatch;

  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  if (res.status === 204) return { data: undefined as T, etag: null };
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (json as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, e?.code ?? 'INTERNAL', e?.message ?? `Request failed (${res.status})`, e?.details, e?.requestId);
  }
  return { data: json as T, etag: res.headers.get('etag') };
}

// ---------- response types ----------
export type Role = 'owner' | 'admin' | 'editor';
export type PlatformRole = 'none' | 'support' | 'superadmin';
export type WorkspaceStatus = 'active' | 'suspended' | 'deleted';
export type ThemePref = 'system' | 'light' | 'dark';
export type Platform = 'youtube' | 'instagram' | 'facebook' | 'threads';
export type VideoMode = 'cheap' | 'motion' | 'premium';

const RANK: Record<Role, number> = { editor: 1, admin: 2, owner: 3 };
/** Same rule as the backend guard: owner ⊇ admin ⊇ editor. */
export const atLeast = (role: Role | null | undefined, min: Role) => !!role && RANK[role] >= RANK[min];

export interface WorkspaceChoice { id: string; name: string; role: Role; status: WorkspaceStatus; plan: string | null }
export interface Me {
  id: string; email: string; name: string; locale: string; themePref: ThemePref;
  /** Settings → Appearance; the API fills defaults for missing keys. */
  appearance: AppearancePrefs;
  /** Role in the current workspace; null when signed in without one (platform admin). */
  role: Role | null;
  workspace: { id: string; name: string; status: WorkspaceStatus; suspendReason: string | null; /** docs/35 G36 */ deletionDueAt?: string | null } | null;
  workspaces: WorkspaceChoice[];
  platformRole: PlatformRole;
  emailVerified: boolean;
  impersonation: { by: string; readOnly: boolean; expiresAt: string; reason: string | null } | null;
  csrfToken: string;
  /** Non-production with simulated email only: the link the email would carry. */
  devLink?: string;
}
export interface Workspace { id: string; name: string; timezone: string; defaultVideoMode: VideoMode; defaultRunMode: 'all_local' | 'hybrid' | 'all_cloud'; publishGraceMin: number; maxRegenerations: number; version: number }
export interface Client { id: string; name: string; contactEmail: string | null; language: string; timezone: string; defaultPlatforms: Platform[]; archivedAt: string | null; /** FR-NIC-02: runs skip Niche Discovery while set. */ lockedNiche?: { title: string; audience: string } | null; version: number; createdAt: string; _count?: { projects: number } }
export interface BrandKit { id: string; clientId: string; colors: Record<string, string>; fonts: Record<string, string>; tone: string | null; bannedWords: string[]; defaultVoice: string | null; musicStyle: string | null; /** docs/26 */ captionStyle: CaptionStyle | null; /** FR-WS-02 */ logoAssetId: string | null; /** FR-REN-01 */ introOutro: boolean; version: number }
// G5, NFR-PRV-04: client offboarding (export, then delete). The view lives in @cf/shared (api.ts).
export type { ClientOffboardingView, OffboardingStatus } from '@cf/shared';
export type { SessionView } from '@cf/shared';
export interface Project { aspectRatio?: '9x16' | '16x9' | '1x1'; id: string; clientId: string; client?: { name: string }; title: string; videoMode: VideoMode; platforms: Platform[]; language: string; publishAt: string | null; status: 'draft' | 'active' | 'archived'; noFreeTiers: boolean; budgetCap: number | null; motionWriter?: string | null; /** docs/29 V10 */ motionTemplateKey?: string | null; stockFootage?: boolean; /** FR-REN-04 */ extraFormats?: ('1x1' | '16x9')[]; version: number; createdAt: string; updatedAt: string;
  // Phase 4 (content steps). Optional so a response without them still type-checks.
  topic?: string | null; targetSeconds?: number; voice?: string | null; voiceSpeed?: number;
  /** docs/23: the brief every video and idea in the project is generated for. */
  brief?: string | null;
  /** docs/34: the named style and quality tier new videos use (null = none / Standard). */
  defaultStyle?: VideoStyleId | null;
  defaultQualityTier?: QualityTier | null;
  /** List view only: videos in the project (not cancelled), how many have a final render, how many are live. */
  videos?: { total: number; rendered: number; published: number };
  /** Migration 0094: shorts | story | audio (the home mode switch). Optional so an older backend still type-checks. */
  kind?: ProjectKind;
}
export interface Member { userId: string; email: string; name: string; role: Role; deactivated: boolean; lastLoginAt: string | null; lastActiveAt?: string | null; joinedAt?: string }
export interface InviteView { id: string; email: string; name: string | null; role: Role; status: 'pending' | 'expired' | 'accepted' | 'revoked'; expiresAt: string; createdAt: string }
export interface InviteCreated extends InviteView { link: string; delivery: 'sent' | 'simulated' | 'failed' }
export interface InvitePreview { workspace: { name: string }; email: string; name: string | null; role: Role; invitedBy: string | null; accountExists: boolean; expiresAt: string }
export interface Page<T> { items: T[]; nextCursor: string | null }

// ---------- orchestration (Phase 2) ----------
export type RunStatus = 'running' | 'paused' | 'waiting' | 'completed' | 'failed' | 'cancelled';
export type StepStatus = 'pending' | 'queued' | 'running' | 'waiting_gate' | 'failed_retryable' | 'succeeded' | 'failed' | 'skipped' | 'disabled' | 'cancelled';
export interface RunTask { id: string; sceneNo: number; status: StepStatus; attempt: number; error: string | null; errorClass: string | null; hasOutput: boolean }
export interface RunStep {
  id: string; node: string; label: string; position: number; status: StepStatus; attempt: number; fanOut: boolean;
  gateReason: string | null; errorClass: string | null; errorMessage: string | null; selection: Record<string, unknown> | null;
  output: Record<string, any> | null; outputVersions: number; costUsd: number; /** docs/35 G23: regenerations a person asked for in this run. */ regenerations?: number; startedAt: string | null; finishedAt: string | null; tasks: RunTask[];
  /** docs/35 G25: 0..1 while the final render encodes; the usual duration of this step here (ms). */
  progress?: number | null; expectedMs?: number | null;
}
export interface Run {
  id: string; projectId: string; projectTitle?: string; templateKey: string; status: RunStatus; gateReason: string | null;
  /** docs/23: the video this run makes (#seq, display title). */
  videoId?: string; videoTitle?: string; videoSeq?: number | null;
  costActual: number; startedAt: string; finishedAt: string | null; options: { simulate?: unknown; restartedFrom?: string }; steps: RunStep[];
  /** docs/35 G23: regenerations allowed per step in this workspace (0 = no limit). */
  regenLimit?: number;
}
export interface RunSummary {
  id: string; projectId: string; projectTitle?: string; status: RunStatus; gateReason: string | null; templateKey: string;
  videoId?: string;
  /** Migration 0094: the run's project kind (home mode switch). */
  projectKind?: ProjectKind;
  costActual: number; startedAt: string; finishedAt: string | null; progress: { done: number; total: number }; currentNode: string | null;
}
/** GET /runs/stats (docs/35 G24): over every run, not a page. */
export interface RunStats {
  runs: number; completed: number; failed: number; live: number; spendUsd: number;
  byProject: { projectId: string; runs: number; completed: number; failed: number; live: number; spendUsd: number; lastRunAt: string | null }[];
}
export interface RunEvent { id: string; stepId: string | null; taskId: string | null; type: string; message: string; provider: string | null; costUsd: number | null; latencyMs: number | null; at: string }
export interface Template { key: string; label: string; nodes: string[] | null }

// ---------- AI gateway (Phase 3) ----------
// The views themselves live in @cf/shared (packages/shared/src/ai.ts) so backend and web cannot drift.
export type {
  AiProviderView, AiRoutesView, AiRouteView, AlertView, BudgetsView, Capability, HealthStatus, KeyTestResult,
  Mode, Preset, Price, SimFault, Tier, UsageRow, UsageView,
} from '@cf/shared';
export interface KeySaved { masked: string }
export type UsageGroup = 'provider' | 'capability' | 'client' | 'day';
// ---------- content steps (Phase 4) ----------
// The views live in @cf/shared (packages/shared/src/content.ts).
export type {
  Idea, IdeaView, IdeasView, NicheItem, NichesView, SceneView, ScriptBody, ScriptsView, ScriptVersionSummary, ScriptView,
  StoryboardView, StoryScene, VoiceDef, VoicePreview, VoiceView, WordTiming,
} from '@cf/shared';

// ---------- visuals, render, QC, media (Phase 5) ----------
// The views live in @cf/shared (packages/shared/src/media.ts).
export type {
  MediaItemView, MediaVersionView, MotionInfo, QcCheck, QcReportView, SceneStage, VideoSceneView, VideoView,
} from '@cf/shared';
// ---------- client approval (Phase 6) ----------
// The views live in @cf/shared (packages/shared/src/approval.ts).
export type {
  ApprovalCounts, ApprovalPage, ApprovalStatus, ApprovalView, ReviewCommentView, ReviewLinkView, ReviewPortalView, SceneSpan, SendForReviewBody, SendForReviewResult,
} from '@cf/shared';
// ---------- publishing (Phase 7) ----------
// The views and the per-platform rules live in @cf/shared (packages/shared/src/publishing.ts).
export type {
  AccountStatus, AttemptState, PostStatus, PostTarget, PostView, PublishAttemptView, PublishSetupView, SocialAccountView, SocialPlatform, Visibility,
} from '@cf/shared';
export { PLATFORM_CAN_DELETE, PLATFORM_RULES, POST_STATUSES, SOCIAL_PLATFORMS } from '@cf/shared';
// ---------- analytics (Phase 8) ----------
// The views live in @cf/shared (packages/shared/src/analytics.ts).
export type { AnalyticsKpi, AnalyticsQuery, AnalyticsSummary, MetricTotals, PostAnalytics, ProjectAnalytics, PullResult } from '@cf/shared';
export { ANALYTICS_TRACK_DAYS } from '@cf/shared';
/** PATCH /posts/:id (UpdatePostBody in @cf/shared). `publishAt: null` = now. */
export interface UpdatePost { title?: string; caption?: string; hashtags?: string[]; visibility?: 'public' | 'unlisted' | 'private'; firstComment?: string | null; publishAt?: string | null }
/** GET /runs/estimate */
export interface RunEstimate { costUsd: number; lines: { node: string; providerId: string | null; costUsd: number; reason?: string; scenes?: number }[]; simulated: boolean; note?: string; /** docs/35 G22: what the visual steps were priced on */ scenes?: number; seconds?: number }

/** GET that maps 404 ("not generated yet") to null. */
export async function getOrNull<T>(path: string): Promise<T | null> {
  try {
    return (await api<T>(path)).data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export interface PutBudgets { workspaceMonthlyCap?: number; runCap?: number; clientCaps?: { clientId: string; cap: number | null }[] }
// ---------- operations (Phase 9) ----------
// Alerts, notification settings, backups, restore drills and the Ops summary live in @cf/shared (packages/shared/src/ops.ts).
export type {
  AlertKind, AlertSeverity, BackupView, Channel, MessageView, NotificationSettings, OpsAlertView, OpsSummary, RestoreDrillView,
} from '@cf/shared';
export { ALERT_KINDS, ALERT_RULES, ALERT_SEVERITIES, CHANNELS, DEFAULT_NOTIFICATION_SETTINGS } from '@cf/shared';
/** GET /notification-settings: how each channel would deliver right now. "simulated" = no SMTP / bot token yet. */
export interface ChannelModes { email: 'smtp' | 'simulated' | 'off'; telegram: 'bot' | 'simulated' | 'off' }
/** GET /audit row. */
export interface AuditEntry {
  id: string; at: string; actorKind: 'user' | 'system' | 'anonymous' | 'client' | 'platform'; actorName: string | null; action: string;
  targetType: string | null; targetId: string | null; ip: string | null; before: unknown; after: unknown;
  /** docs/29 §5.1: done through an API key or a connected app (null = in the web app). */
  via?: { kind: 'api_key' | 'oauth'; name: string } | null;
}

// ---------- billing (Phase 9) ----------
// Plans, subscription, invoices and client cost statements live in @cf/shared (packages/shared/src/billing.ts).
export type {
  BillingSummary, CheckoutResult, ClientStatementRow, ClientStatementsView, InvoiceLine, InvoiceStatus, InvoiceView, LimitUsage,
  AdminPlanRow, AdminPlansView, BillingInterval, BillingProfileBody, BillingProfileView, CouponView, Currency, InvoiceParty, PlanDef, PlanId, QuoteView, SubscriptionStatus, TaxLine, SubscriptionView, EffectiveLimits, LimitsView, LimitResource,
} from '@cf/shared';
export { couponSummary, fmtMoney, IN_STATE_NAME, IN_STATES, PLAN_IDS, planPrice, PLANS, SELF_SERVE_PLANS, TRIAL_DAYS } from '@cf/shared';

// ---------- GA: launch readiness, UAT, data deletion ----------
export type {
  AutoStatus, DataDeletionStatus, LaunchGroup, LaunchItemView, LaunchView, ManualStatus, UatFeedbackView, UatSummary,
} from '@cf/shared';
export { LAUNCH_GROUP_LABEL, LAUNCH_GROUPS, UAT_MIN_CLIENTS, UAT_MIN_VIDEOS_PER_CLIENT } from '@cf/shared';

// ---------- onboarding + lifecycle emails ----------
export type { DigestView, OnboardingStep, OnboardingStepView, OnboardingView } from '@cf/shared';
