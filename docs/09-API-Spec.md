# 09 · API and Events Specification

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | REST API, WebSocket events, job payloads |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline. The OpenAPI file is generated from code in the build. |
| Owner | Tech Lead |
| Related | [03-FRD](03-FRD.md) · [07-Technical-Design](07-Technical-Design.md) · [08-Data-Model](08-Data-Model.md) |

---

## 1. Conventions

- **Base URL:** `/api/v1`. JSON over HTTPS. Request and response bodies are validated with Zod, and the OpenAPI 3.1 spec is generated from those schemas.
- **Auth:**
  - Team users authenticate with a session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`).
  - Every mutating request needs a CSRF token header (`X-CSRF-Token`).
  - **Mobile app** (docs/35 B1): `Authorization: Bearer cfm_…` from `POST /auth/token`. No cookie, so no CSRF header. A 401 carries `WWW-Authenticate: Bearer error="invalid_token"`: refresh, then retry once. The Admin Panel (`/platform/*`) refuses bearer tokens.
- **Review portal:** uses `Authorization: Review <token>`, a signed, scoped token sent from the review link.
- **Idempotency:** mutating POSTs accept an `Idempotency-Key` header. Repeating a request with the same key returns the original response for 24 h.
- **Concurrency:** resources with a `version` return an `ETag`. Updates must send `If-Match`, and a mismatch returns `412 PRECONDITION_FAILED`.
- **Pagination:** cursor-based. The request takes `?cursor=…&limit=50`; the response contains `{ items, nextCursor }`.
- **Time:** ISO 8601 in UTC. The client renders it in the workspace or client timezone.

### Error format

```json
{
  "error": {
    "code": "APPROVAL_REQUIRED",
    "message": "This version has not been approved by the client.",
    "details": { "mediaVersionId": "…", "approvalStatus": "pending" },
    "requestId": "01J…"
  }
}
```

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_FAILED` |
| 401 | `UNAUTHENTICATED`, `REVIEW_LINK_INVALID` |
| 402 | `PLAN_LIMIT`: details `{resource: video\|client\|social_account\|seat\|past_due, used, limit, plan, upgradeTo}` |
| 403 | `FORBIDDEN`, `NO_WORKSPACE`, `WORKSPACE_SUSPENDED` (details `{reason}`), `EMAIL_UNVERIFIED`, `READ_ONLY` (support view), `MFA_REQUIRED` (details `{setup}`) |
| 404 | `NOT_FOUND` (also used for cross-workspace access) |
| 409 | `RUN_ALREADY_ACTIVE`, `INVALID_TRANSITION`, `APPROVAL_REQUIRED`, `BUDGET_REACHED`, `CONFLICT` |
| 410 | `INVITE_INVALID` (also an invalid, expired or used verify or reset link) |
| 412 | `PRECONDITION_FAILED` |
| 422 | `QC_FAILED` |
| 429 | `RATE_LIMITED` |
| 503 | `DEPENDENCY_UNAVAILABLE` |

## 2. Endpoints

### 2.1 Auth and team

| Method | Path | Role | Purpose |
|---|---|---|---|
**Access rules:** every route needs a session unless marked public. "No workspace" routes also work for a session without a current workspace, such as a platform admin with no membership. ADM means admin or owner (roles are ranked). "Verified" routes need a verified email (`403 EMAIL_UNVERIFIED`).

| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/auth/login` | public | Email + password → session in the last-used active workspace |
| POST | `/auth/signup` | public | `{name, email, password(12+), workspaceName}` → user (unverified) + workspace (owner) + trial + session. Sends the verification email |
| POST | `/auth/verify-email` | public | `{token}` (48 h, single use) |
| POST | `/auth/verify-email/resend` | any, no workspace | New verification link (the old one stops working) |
| POST | `/auth/password/forgot` | public | `{email}` → always `{ok:true}`; sends a 1 h reset link if the account exists |
| POST | `/auth/password/reset` | public | `{token, password}` → new password; signs out every device |
| POST | `/auth/logout` | any, no workspace | End the session (also allowed in the support view) |
| POST | `/auth/token` | public | Mobile sign-in: `{email, password, deviceName?}` → `{tokens: {accessToken (cfm_, 60 min), refreshToken (cfr_, 60 days), expiresAt, refreshExpiresAt}, profile}`. 403 when the account has no workspace (the app has no Admin Panel). Same rate limit, lockout and audit as `/auth/login` |
| POST | `/auth/token/refresh` | public | `{refreshToken}` → new `{tokens, profile}`; both tokens rotate. Re-using an old refresh token ends the session; 401 means sign in again |
| DELETE | `/auth/token` | any, no workspace, bearer only | Mobile sign-out (204) |
| GET | `/me` | any, no workspace | Profile, current workspace and role, `workspaces[]`, `platformRole`, `emailVerified`, `impersonation`, CSRF token |
| PATCH | `/me` | any, no workspace | Update name, locale, `themePref` |
| POST | `/auth/switch-workspace` | any, no workspace | `{workspaceId}` → session moves; the CSRF token rotates (403 in the support view) |
| POST | `/workspaces` | any, no workspace | `{name}` → a new workspace with the caller as owner; the session switches to it |
| GET | `/team` | ADM | Members (with last active) + pending invites |
| POST | `/team/invites` | ADM, verified | `{email, name?, role: admin\|editor}` → 72 h link (plan seat check → 402) |
| GET | `/team/invites` | ADM | Pending invites |
| POST | `/team/invites/:id/resend` | ADM, verified | New link and a fresh 72 h; the old link dies |
| DELETE | `/team/invites/:id` | ADM | Revoke |
| POST | `/team/transfer-ownership` | **OWN** | `{userId}` → target becomes owner, caller becomes admin |
| PATCH | `/team/:userId` | ADM | Change role (admin/editor), deactivate or reactivate in **this** workspace. Owners change only by transfer; at least one owner stays |
| GET | `/invites/:token` | public | Preview: workspace, email, role, inviter, whether the account exists |
| POST | `/invites/:token/accept` | public | New account `{name, password}` (created verified) or an existing account (session or password) → session in that workspace. `410 INVITE_INVALID` if expired, used or revoked |

### 2.2 Workspace, clients, projects

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET/PATCH | `/workspace` | ADM (PATCH) | Defaults: video mode, run mode, grace window |
| GET/POST | `/clients` | EDT+ | List / create clients |
| GET/PATCH | `/clients/:id` | EDT+ | Client details |
| GET/PUT | `/clients/:id/brand-kit` | EDT+ | Brand kit |
| GET/POST | `/projects` | EDT+ | List / create projects |
| GET/PATCH | `/projects/:id` | EDT+ | Includes `videoMode`, `noFreeTiers`, `platforms`, `publishAt` |

### 2.3 Runs (orchestration)

| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/projects/:id/runs` | EDT+ | Start a run `{ templateId, runMode?, videoMode? }` → `201 { runId }`; `409 RUN_ALREADY_ACTIVE` |
| GET | `/runs/:id` | EDT+ | Run with steps, tasks, gate reason, costs (authoritative state) |
| GET | `/runs/:id/events?stepId=` | EDT+ | Run log (paginated) |
| POST | `/runs/:id/commands` | EDT+ | `{ command: pause|resume|stop|restart }` |
| POST | `/runs/:id/steps/:node/commands` | EDT+ | `{ command: retry|skip|regenerate, sceneNo?, guidance? }` |
| POST | `/runs/:id/gates/niche` | EDT+ | `{ nicheIndex, lockForClient? }` |
| GET | `/runs/:id/estimate` | EDT+ | Cost and time estimate for the current settings |
| GET | `/templates` | EDT+ | Workflow templates |

### 2.4 Content

| Method | Path | Purpose |
|---|---|---|
| GET | `/projects/:id/niches` | Latest niche set |
| GET | `/projects/:id/ideas` | Research ideas |
| POST | `/projects/:id/ideas/:ideaId/choose` | Pick an idea |
| GET | `/projects/:id/scripts?language=` | Script versions |
| POST | `/projects/:id/scripts` | Save an edited version (`If-Match`) |
| GET | `/projects/:id/storyboard` | Scenes |
| PATCH | `/scenes/:id` | Edit a scene (prompt, duration, `videoModeOverride`) |
| POST | `/projects/:id/voice/preview` | `{ providerId, voice, text }` → short audio URL |

### 2.5 Media and Motion

| Method | Path | Purpose |
|---|---|---|
| GET | `/projects/:id/media?kind=` | Assets |
| POST | `/media/uploads` | Get a presigned upload URL `{ filename, mime, bytes }` |
| POST | `/media/uploads/:id/complete` | Verify and register the upload |
| GET | `/media/:assetId/download` | Short-lived signed URL |
| GET | `/scenes/:id/motion` | Current Motion HTML asset + validation result |
| POST | `/scenes/:id/motion/regenerate` | `{ instructions?, writerProviderId? }` |
| GET | `/scenes/:id/motion/preview-url` | Signed URL on the **sandbox origin** |
| POST | `/scenes/:id/motion/render` | Render the scene to MP4 → job id |
| GET | `/projects/:id/versions` | Media versions (immutable) |
| GET | `/versions/:id/qc` | QC report |
| POST | `/versions/:id/qc/override` | `{ reason }` (ADM/EDT; audited) |

### 2.6 Review and approval

| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/versions/:id/approvals` | EDT+ | Send for review `{ dueAt?, message?, clientEmail? }` → review link |
| DELETE | `/review-links/:id` | EDT+ | Revoke a link |
| GET | `/approvals?status=pending` | EDT+ | Approval queue |
| GET | `/review` | Review token | Portal data: video URL, captions, platforms, history |
| GET/POST | `/review/comments` | Review token | List / add comment `{ atMs, body, parentId? }` |
| POST | `/review/decision` | Review token | `{ decision: approve|request_changes, comment? }` (comment required for changes) |
| POST | `/approvals/:id/comments/:cid/resolve` | EDT+ | Resolve a comment |

### 2.7 Publishing

| Method | Path | Purpose |
|---|---|---|
| GET | `/social-accounts` | Accounts and status |
| GET | `/social-accounts/modes` | Per platform: `live` (real app credentials set, e.g. `YOUTUBE_CLIENT_ID` + `YOUTUBE_CLIENT_SECRET`), `simulated` or `unavailable`. Accounts connected through the simulator keep using it |
| GET | `/social-accounts/connect/:platform` | Start the OAuth flow (redirect) |
| GET | `/social-accounts/callback/:platform` | OAuth callback |
| DELETE | `/social-accounts/:id` | Disconnect |
| POST | `/versions/:id/posts` | Create posts `{ targets:[{accountId, title, caption, hashtags, coverAssetId, visibility, publishAt}] }`; `409 APPROVAL_REQUIRED` if not approved |
| GET | `/posts?from=&to=&clientId=` | Calendar / schedule list |
| PATCH | `/posts/:id` | Reschedule or edit before publishing |
| POST | `/posts/:id/retry` | Retry a failed post (same idempotency key) |
| GET | `/posts/:id/attempts` | Publish attempt history |

### 2.8 AI gateway, budgets, ops

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/ai/providers` | EDT+ (read) | Providers, tier, health, quota, licence (**never** secrets) |
| PUT | `/ai/providers/:id/key` | ADM | Set or replace a key; the response contains only `{ masked: "sk-…abcd" }` |
| POST | `/ai/providers/:id/test` | ADM | Test call → `{ ok, latencyMs, errorClass? }` |
| GET/PUT | `/ai/routes` | ADM | Mode per capability, ordered provider lists, global preset |
| GET/PUT | `/budgets` | ADM | Caps, alerts |
| GET | `/usage?groupBy=day|provider|client` | ADM | Cost reports |
| GET | `/ops/summary` | ADM | Queues, failures, engines, disk, last backup |
| GET | `/health/live`, `/health/ready`, `/health/version` | public (no `/api/v1` prefix) | Liveness / readiness / running version, commit and environment |
| GET | `/audit?…` | ADM | Audit log (CSV export with `Accept: text/csv`) |

### 2.8a Onboarding and lifecycle emails

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/onboarding` | EDT+ | The Get started checklist: `{steps[{key,title,body,href,cta,done,optional}], done, total, complete, dismissed}` |
| PUT | `/onboarding/dismissed` | ADM | `{dismissed}`: hide or restore the checklist (audited) |
| GET | `/lifecycle/digest-preview` | ADM | This week's digest email (numbers, subject and text) |

Lifecycle emails are sent by the worker every `LIFECYCLE_TICK_MS` (default 1 h). There are no endpoints to send them. `notification-settings` now has `weeklyDigest` (default `true`).

### 2.9 Billing and plans

All routes are ADM. Payments are simulated until a real provider is connected.

| Method | Path | Purpose |
|---|---|---|
| GET | `/billing` | Plan, subscription, usage, next invoice, spend this month and projected, cost per video, 6 months of spend, categories. The first read starts the 14-day trial |
| GET | `/billing/limits` | Effective limits (plan + overrides) and use: videos, clients, social accounts, seats, runs at once |
| POST | `/billing/checkout` | `{mode:'plan', planId}` or `{mode:'card'}` → `{url}` of the provider page (simulated: `/billing/sim-checkout/:token`, public, 30 min, single use) |
| GET | `/billing/checkout/return?session&card\|cancel` | The provider sends the browser back here → 302 `/billing?checkout=paid\|card_saved\|declined\|canceled\|expired`. With Razorpay the query also carries `razorpay_payment_id`, `razorpay_payment_link_id`, `razorpay_payment_link_reference_id`, `razorpay_payment_link_status` and `razorpay_signature`, which must verify |
| POST | `/billing/webhooks/razorpay` | Public. Razorpay webhook; `X-Razorpay-Signature` must equal HMAC-SHA256(webhook secret, raw body), else 400. `payment_link.paid` applies the payment (once); other events → `{ok:true, ignored:true}` |
| POST | `/billing/plan` | `{planId}`: downgrade at renewal, or Free right away from a trial or past due |
| POST | `/billing/cancel` · `/billing/resume` | Cancel at period end (a trial moves to Free now) · undo |
| GET | `/billing/invoices` · `/billing/invoices/:id` | Invoices |
| GET | `/billing/statements?month&markupPct` · `/billing/statements.csv` | Client cost statements |

### 2.10 Platform administration

Every route needs a **platform role**: PSU reads, **PSA** changes. Workspace roles are not enough (403), the support view cannot use these routes, and from `PLATFORM_ADMIN_IPS` only, if set. Once TOTP is required (production) or enabled, each session must verify a code every 12 h, otherwise `403 MFA_REQUIRED`.

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/platform/mfa` · POST `/platform/mfa/setup` · POST `/platform/mfa/verify` | PSU | TOTP status · start enrolment (secret shown once) · verify a code (opens the panel for 12 h; rate-limited) |
| GET | `/platform/overview` | PSU | Workspaces by status/plan, users, sign-ups, runs and success rate, AI spend, MRR, past due, queues, system alerts |
| GET | `/platform/workspaces` · `/platform/workspaces/:id` | PSU | List (search, filters; excludes deleted by default) · detail (members, counts, runs, usage, subscription, invoices, alerts, audit, limits) |
| GET | `/platform/users` · `/platform/users/:id` | PSU | Users · memberships, sessions, logins |
| GET | `/platform/runs` · `/platform/usage` · `/platform/billing` | PSU | Failed and stuck runs, AI cost, and MRR/trials/past due/invoices across tenants |
| GET | `/platform/audit` · `/platform/audit/export.csv` | PSU | Every audit row, including rows with no workspace |
| GET | `/platform/alerts` · `/platform/messages` | PSU | System alerts · platform emails (verify, reset) |
| POST | `/platform/workspaces` | PSA | Create a customer: workspace + plan (trial or active) + owner invite |
| PATCH | `/platform/workspaces/:id` | PSA | Name, AI caps, `limitOverrides` (validated), plan/status/trial end |
| POST | `/platform/workspaces/:id/suspend` · `/reactivate` | PSA | `{reason}`: ends its sessions, stops publishing and renewals · restore (a deleted workspace within 30 days) |
| DELETE | `/platform/workspaces/:id` | PSA | Soft delete with a reason |
| POST | `/platform/users/:id/ban` · `/unban` · `/revoke-sessions` · `/send-reset` · `/reset-totp` | PSA | User actions (never yourself; at least one super admin stays) |
| PATCH | `/platform/users/:id` | PSA | `{platformRole}` |
| POST | `/platform/workspaces/:id/impersonate` | PSU | `{reason}` → **support view**: a new read-only session for 30 min (no sliding). The admin's cookie is parked in `cf_session_admin` |
| POST | `/platform/impersonation/end` | support session | Ends the support view and restores the admin's own session |

All changes are audited. Workspace actions and the support view also appear in that workspace's own audit log.

### 2.11 Go-live readiness and compliance

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/launch` | ADM | Checklist (25 items: automatic + manual), summary, decision, UAT summary, build |
| PUT | `/launch/items/:key` | ADM | `{status: done\|waived\|open, note}`: `done` needs a note, `waived` a reason (10+ characters). Automatic items → 409 |
| POST · DELETE | `/launch/decision` | ADM | Record the go-live decision (`{note}`; 409 with `details.blocking` while items block) · withdraw it |
| GET · PUT | `/projects/:id/uat-feedback` | EDT+ | UAT answers per video (one per person; 409 without a finished video) |
| POST | `/platforms/meta/data-deletion` | public | Meta's signed `signed_request` (HMAC-SHA256 with `META_APP_SECRET`) → tokens removed → `{url, confirmation_code}` |
| GET | `/data-deletion/:code` | public | Deletion status |

Posts (§2.7) also carry `aiDisclosure` (default `true`), the platform's AI-content label.

### 2.12 Multi-video projects (docs/23)

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET · POST | `/projects/:id/videos` | EDT+ | List (with counts per status) · create a video (all fields optional; empty = the project's) |
| GET · PATCH | `/videos/:videoId` | EDT+ | Detail with effective settings and which ones it overrides · edit (If-Match; `null` = back to the project's) |
| POST | `/videos/:videoId/cancel` | EDT+ | Cancel a video with no active run and no live posts |
| GET · POST | `/videos/:videoId/…` (ideas, ideas/:ideaId/choose, scripts, scripts/:v, scripts/:v/restore, storyboard, voice, voice/preview, studio, versions, video-mode, runs) | EDT+ | Per-video versions of the content, production and run routes; the `/projects/:id/…` ones act on the newest video. `GET …/studio?lite=1` (docs/35 B5) answers the same shape for phones: no Motion scene previews, only the newest version, no extras |
| GET | `/projects/:id/idea-backlog` | EDT+ | Every idea of the project and the video that used it |
| GET · PUT | `/projects/:id/schedule` | EDT+ | The posting schedule with capacity (blockers / warnings) · save (If-Match honoured; turning it on with blockers → 409 `details.blockers`) |
| POST | `/projects/:id/schedule/pause` · `/projects/:id/schedule/resume` | EDT+ | Pause · turn on again |
| GET | `/projects/:id/schedule/preview?days=` | EDT+ | Slots of the next days with their video, or why they wait |
| POST | `/videos/:videoId/late-decision` | EDT+ | `{decision: post_late or skip}` for a late video |
| POST | `/approvals/:id/decision` | EDT+ | Team approval: `{decision: approve or request_changes, comment}` |
| GET · POST | `/projects/:id/review-links` | EDT+ | Project review links · create one (`{expiresInDays, clientEmail?, message?}`; the URL is returned once) |
| DELETE | `/project-review-links/:id` | EDT+ | Revoke |
| GET | `/review/batch` | public (Review token) | The client's page: videos to review, late videos, done in the last 7 days |
| POST | `/review/batch/approvals/:approvalId/decision` · `/review/batch/videos/:videoId/late-decision` | public (Review token) | The client decides; ids must belong to the link's project |
| GET | `/videos?from&to&clientId` · `/videos/attention` | EDT+ | Planned videos for the calendar (at most 62 days) · Dashboard "Needs you" (late, due within 6 h, paused schedules) |

### 2.13 Video styles and credits (docs/34)

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/styles` | any member | The 12 styles: lane and hero seconds per tier, whether the plan allows the tier, credits for a 60 s video |
| GET | `/credits/estimate?style&tier&durationS&heroSeconds` | any member | Before a run: tier after plan gating (`downgraded`, `upgradeTo`), hero seconds, credits, models, `enough` |
| GET | `/credits/wallet` | any member | Plan credits (this period), purchased credits, held, available; applies a due plan grant first |
| GET | `/credits/ledger?cursor&limit` | any member | Append-only history (grant, expire, purchase, hold, spend, release, refund, adjust), newest first |
| GET | `/credits/packs` | any member | Top-up packs (1k / 5k / 20k) with USD and INR prices |
| POST | `/credits/packs/:id/checkout` | ADM | Same checkout as a plan (`/billing/checkout` with `{mode: "credits", packId}`): simulated page or Razorpay link; credited once on payment, with a `credits` invoice |

**Quality loop (docs/34 Phase 5)**

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/projects/:id/style-lock` | any member | The project's series lock (`{lock: null}` when none) |
| POST | `/projects/:id/style-lock` | EDT+ | `{videoId}`: lock the look of a finished pilot video of this project (style + tier, character + reference image, caption style). 400 for another project's video, 409 with no render or a failed QC |
| DELETE | `/projects/:id/style-lock` | EDT+ | Release the lock (204) |
| GET | `/videos/:videoId/post-kit` | any member | The newest render's post kit (`{kit: null}` when none) |
| POST | `/videos/:videoId/post-kit` | EDT+ | Write (or rewrite) it: caption, 3–5 hashtags, cover line, cover frame. Runs on the interactive worker lane; billed as an editor action. 409 before the first render |
| PUT | `/videos/:videoId/own-voice` | EDT+ | `{assetId}` of an uploaded MP3/WAV/M4A (via `POST /media/uploads`), or `null` for the AI voice. The next Voice step uses it (no speech call) |

`GET /videos/:videoId` gains `ownVoice` and `styleLock {id, pilotVideoId, style, qualityTier, applies}`; QC reports gain `unchecked: string[]`.

Starting a run (`POST /projects/:id/runs`, `/videos/:videoId/runs`) for a Pro or Ultra style sets the estimate aside; a short wallet gives `402 CREDITS_NEEDED` with `details: {needed, available, packs}`. A tier the plan lacks is lowered (run event names the plan needed).

## 3. WebSocket (Socket.IO)

**Connection:** `wss://<host>/ws` with the session cookie, or (mobile) `auth: { token: "cfm_…" }` in the Socket.IO handshake. The client then joins rooms; joining is authorised per workspace.

| Client → server | Payload |
|---|---|
| `join` | `{ room: "run:<id>" \| "workspace" }` |
| `leave` | `{ room }` |

| Server → client event | Payload | Room |
|---|---|---|
| `run.status` | `{ runId, status, at }` | run, workspace |
| `step.status` | `{ runId, stepId, node, status, attempt, progress?, gateReason?, errorClass?, at }` | run |
| `task.status` | `{ runId, stepId, sceneNo, status, at }` | run |
| `step.event` | `{ runId, stepId, type, provider?, costUsd?, message, at }` | run |
| `approval.updated` | `{ approvalId, versionId, status, at }` | workspace |
| `post.status` | `{ postId, platform, state, permalink?, at }` | workspace |
| `budget.threshold` | `{ scope, percent, at }` | workspace |
| `provider.health` | `{ providerId, status, breaker, at }` | workspace |

Events are **hints**. After a reconnect the client refetches `GET /runs/:id`, so missed events never leave the UI wrong.

## 4. Job payloads (BullMQ)

Every job carries this envelope:

```ts
type JobEnvelope<T> = {
  schemaVersion: 1;
  jobKind: string;            // e.g. 'step.execute', 'task.image', 'publish.attempt'
  workspaceId: string;
  runId?: string; stepId?: string; taskId?: string;
  idempotencyKey: string;
  attempt: number;
  traceparent?: string;       // OpenTelemetry context
  data: T;
};
```

| Queue | jobKind | data |
|---|---|---|
| orchestration | `step.execute` | `{ node }` |
| ai-cloud / ai-local | `task.text`, `task.image`, `task.speech`, `task.video`, `task.transcribe`, `task.motion_html` | `{ providerId, request }` |
| render | `render.motion_scene`, `render.assemble` | `{ assetIds, format }` |
| publish | `publish.attempt`, `publish.poll` | `{ postId }` |
| analytics | `analytics.pull` | `{ postId, day }` |
| maintenance | `outbox.relay`, `reconcile`, `cleanup`, `backup` | `{}` |

The `jobId` is always the outbox event ID, so adding the same job twice has no effect.

## 5. Rate limits (API)

| Surface | Limit |
|---|---|
| Logins | Lockout after 5 failed attempts for 15 minutes (per account). Also 20 requests per minute per IP for login, sign-up, verify, reset, invite accept and TOTP (`LOGIN_RATE_LIMIT_PER_MIN`) |
| Review portal | 60 requests per minute per token. An IP that sends 20 invalid tokens in a minute is refused before any lookup |
| General API | 300 requests per minute per user |

Responses exceeding these limits return `429 RATE_LIMITED` with a `Retry-After` header.
