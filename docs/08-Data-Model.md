# 08 · Data Model

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Data model and table catalogue |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline |
| Owner | Tech Lead |
| Related | [07-Technical-Design](07-Technical-Design.md) · [09-API-Spec](09-API-Spec.md) · [11-Security-Privacy](11-Security-Privacy.md) |

---

## 1. Conventions

- **Database:** PostgreSQL 16, accessed through Prisma. Primary keys are `uuid` (v7, time-ordered).
- **Standard columns:** every business table has `workspace_id`, `created_at` and `updated_at`. Mutable state tables also have `version int` for optimistic concurrency.
- **Money:** stored as `numeric(12,6)` in USD. Durations are in milliseconds.
- **Soft delete:** used only where history matters (`archived_at`). Audit and usage tables are append-only.
- **Secrets:** columns ending `_enc` hold AES-256-GCM ciphertext. They are never selected by the API layer.

## 2. Entity-relationship overview

```mermaid
erDiagram
  WORKSPACES ||--o{ WORKSPACE_MEMBERS : has
  USERS ||--o{ WORKSPACE_MEMBERS : joins
  WORKSPACES ||--o{ CLIENTS : has
  CLIENTS ||--o| BRAND_KITS : has
  CLIENTS ||--o{ PROJECTS : has
  PROJECTS ||--o{ WORKFLOW_RUNS : runs
  WORKFLOW_TEMPLATES ||--o{ WORKFLOW_RUNS : uses
  WORKFLOW_RUNS ||--o{ WORKFLOW_STEPS : has
  WORKFLOW_STEPS ||--o{ STEP_TASKS : fans_out
  WORKFLOW_STEPS ||--o{ STEP_EVENTS : logs
  WORKFLOW_RUNS ||--o{ RUN_COMMANDS : receives
  PROJECTS ||--o{ SCRIPTS : has
  SCRIPTS ||--o{ SCENES : splits
  SCRIPTS ||--o| STORYBOARDS : has
  SCENES ||--o{ MEDIA_ASSETS : produces
  PROJECTS ||--o{ MEDIA_VERSIONS : renders
  MEDIA_VERSIONS ||--o{ QC_REPORTS : checked_by
  MEDIA_VERSIONS ||--o{ APPROVALS : approved_by
  APPROVALS ||--o{ REVIEW_COMMENTS : has
  MEDIA_VERSIONS ||--o{ POSTS : published_as
  SOCIAL_ACCOUNTS ||--o{ POSTS : posts_to
  POSTS ||--o{ PUBLISH_ATTEMPTS : tries
  POSTS ||--o{ ANALYTICS_SNAPSHOTS : measured_by
  WORKFLOW_STEPS ||--o{ AI_USAGE : costs
  BUDGETS ||--o{ BUDGET_RESERVATIONS : holds
  WORKSPACES ||--o{ INVITES : sends
  USERS ||--o{ AUTH_TOKENS : verifies
  USERS ||--o{ SESSIONS : signs_in
  WORKSPACES ||--o| SUBSCRIPTIONS : pays_with
  WORKSPACES ||--o{ INVOICES : billed_by
  WORKSPACES ||--o{ LAUNCH_ITEMS : signs_off
  PROJECTS ||--o{ UAT_FEEDBACK : rated_by
```

## 3. Table catalogue

### 3.1 Identity and workspace

| Table | Key columns | Constraints / indexes | Notes |
|---|---|---|---|
| `users` | id, email, password_hash (Argon2id), name, locale, theme_pref, last_login_at, locked_until, **email_verified_at**, **last_workspace_id**, **platform_role** (`none`/`support`/`superadmin`), **deactivated_at** (platform ban), **totp_secret_enc**, **totp_enabled_at** | unique(email) | `theme_pref`: system / light / dark. The TOTP secret is AES-GCM encrypted |
| `sessions` | id, token_hash, csrf_token, user_id, **workspace_id (nullable)**, created_at, expires_at, ip, user_agent, **impersonator_user_id**, **read_only**, **impersonation_reason**, **platform_verified_at**; mobile (0083): **client** (`web` \| `mobile`), **refresh_token_hash**, **prev_refresh_hash**, **refresh_expires_at**, **device_name** | idx(user_id), idx(workspace_id); unique(refresh_token_hash), unique(prev_refresh_hash) | Web: sliding 7 days. A support-view session is read-only, lasts 30 min and does not slide. `platform_verified_at` is the last TOTP check (valid 12 h). **Mobile** (docs/35 B1): `token_hash` is the bearer access token (60 min, no sliding), the refresh token lasts 60 days and rotates on every use; `prev_refresh_hash` catches a re-used old refresh token, which revokes the session. A cookie never opens a mobile row and a bearer token never opens a web row |
| `workspaces` | id, name, timezone, default_video_mode, default_run_mode, publish_grace_min, ai_monthly_cap, ai_run_cap, notification_settings, **status** (`active`/`suspended`/`deleted`), **suspended_at**, **suspend_reason**, **created_via** (`seed`/`signup`/`member`/`platform`), **limit_overrides** jsonb, **onboarding_dismissed_at**, **purged_at** | — | Tenant. `limit_overrides` = `LimitOverrides` (missing = plan, number = limit, null = unlimited) |
| `workspace_members` | workspace_id, user_id, role (`owner`/`admin`/`editor`), **deactivated_at**, **invited_by_id**, **last_active_at** | unique(workspace_id, user_id) | Deactivation applies to this workspace only |
| `lifecycle_emails` | id, workspace_id, user_id, kind (`welcome`/`first_run_nudge`/`trial_ending`/`payment_reminder`/`weekly_digest`), key, message_id, sent_at | **unique(key)**, idx(workspace_id, sent_at) | Each lifecycle email is claimed before sending, so it is never sent twice |
| `invites` | id, workspace_id, email, name, role, token_hash, invited_by_id, expires_at (72 h), accepted_at, revoked_at, created_at | unique(token_hash), idx(workspace_id), idx(email) | Single use; one live invite per email per workspace |
| `auth_tokens` | id, user_id, purpose (`verify_email` 48 h / `reset_password` 1 h), token_hash, expires_at, used_at, created_at | unique(token_hash), idx(user_id, purpose) | Single use; a new token replaces older unused ones |
| `clients` | id, workspace_id, name, contact_email, language, timezone, default_platforms[] | idx(workspace_id) | — |
| `brand_kits` | id, client_id, logo_asset_id, colors jsonb, fonts jsonb, tone, banned_words[], default_voice, music_style | unique(client_id) | Used by script, Motion and captions |
| `projects` | id, workspace_id, client_id, title, video_mode (`cheap`/`motion`/`premium`), platforms[], language, publish_at, status, no_free_tiers bool, budget_cap | idx(client_id, status) | — |
| `review_links` | id, approval_id, token_hash, expires_at, revoked_at | unique(token_hash) | Signed token; only the hash is stored |

### 3.2 Orchestration

| Table | Key columns | Constraints / indexes | Notes |
|---|---|---|---|
| `workflow_templates` | id, name, steps jsonb (enabled flags, order), version | — | Full / Script+Voice / Topic / Custom |
| `workflow_runs` | id, project_id, template_id, status, run_mode, cost_estimate, cost_actual, started_at, finished_at, version | **partial unique(project_id) where status in (running, paused, waiting)** | One active run per project |
| `workflow_steps` | id, run_id, node (`start`…`analytics`), status, attempt, version, input_hash, output_ref, gate_reason, error_class, error_message, started_at, finished_at | unique(run_id, node); idx(status, updated_at) | Conditional updates on (status, version) |
| `step_tasks` | id, step_id, scene_no, status, attempt, input_hash, output_ref, provider_id, error | unique(step_id, scene_no) | Per-scene fan-out |
| `step_events` | id, step_id, task_id null, type, provider_id, latency_ms, cost, payload jsonb, at | idx(step_id, at) | Append-only run log |
| `run_commands` | id, run_id, command (`pause`/`resume`/`stop`/`skip`/`retry`/`regenerate`), target_step, actor_id, at, handled_at | idx(run_id, handled_at) | — |
| `outbox_events` | id, topic, payload jsonb, created_at, sent_at | idx(sent_at) where sent_at is null | Purged 7 days after sending |

### 3.3 Content

| Table | Key columns | Notes |
|---|---|---|
| `niches` | id, project_id, run_id, items jsonb (10 scored), selected_index, version | Gate 1 selection |
| `research_reports` | id, project_id, sources jsonb, trends jsonb | Sources stored as data |
| `content_ideas` | id, project_id, hook, angle, format, score, chosen bool | — |
| `scripts` | id, project_id, version, language, hook, body, cta, captions jsonb, model, est_duration_ms | unique(project_id, version, language) |
| `storyboards` | id, script_id, style, version | — |
| `scenes` | id, storyboard_id, scene_no, duration_ms, prompt, camera, movement, transition, has_character, video_mode_override | unique(storyboard_id, scene_no) |
| `characters` | id, project_id, description, reference_asset_id | — |

### 3.4 Media

| Table | Key columns | Constraints | Notes |
|---|---|---|---|
| `media_assets` | id, workspace_id, project_id, scene_id null, kind (`image`/`clip`/`audio`/`motion_html`/`upload`), storage_key, sha256, bytes, mime, width, height, duration_ms, provider_id, idempotency_key, licence | unique(idempotency_key); idx(project_id, kind) | Content-addressed key `sha256/…` |
| `voice_tracks` | id, project_id, asset_id, provider_id, voice, speed, timings_asset_id | — | Word timings JSON as an asset |
| `media_versions` | id, project_id, version, format (`9x16`/`1x1`/`16x9`), asset_id, sha256, duration_ms, created_by_run | unique(project_id, format, version) | **Immutable** |
| `qc_reports` | id, media_version_id, results jsonb, overall (`pass`/`warn`/`fail`), override_by, override_reason | — | — |

### 3.5 Review

| Table | Key columns | Constraints | Notes |
|---|---|---|---|
| `approvals` | id, media_version_id, sha256, status (`pending`/`changes_requested`/`approved`/`void`), due_at, decided_at, decided_by_name | idx(media_version_id) | Voided when a new version is created |
| `review_comments` | id, approval_id, at_ms, author_kind (`client`/`team`), author_name, body, parent_id, resolved_at | idx(approval_id, at_ms) | — |
| `revisions` | id, project_id, from_version, to_version, summary, actor_id | — | — |

### 3.6 Publishing and analytics

| Table | Key columns | Constraints | Notes |
|---|---|---|---|
| `social_accounts` | id, workspace_id, client_id, platform (`youtube`/`instagram`/`facebook`/`threads`), external_id, display_name, access_token_enc, refresh_token_enc, expires_at, scopes[], status (`connected`/`expiring`/`needs_reconnect`) | unique(platform, external_id) | Tokens encrypted |
| `posts` | id, project_id, media_version_id, account_id, platform, title, caption, hashtags[], cover_asset_id, visibility, publish_at, status, external_post_id, permalink, published_at, **ai_disclosure** (default true) | idx(publish_at, status) | `ai_disclosure` = the platform's AI-content label (NFR-CMP-04) |
| `publish_attempts` | id, post_id, idempotency_key, state (`initiated`/`uploading`/`processing`/`published`/`failed`), upload_uri, container_id, external_post_id, error_class, error, attempts, updated_at | **unique(idempotency_key)**; **partial unique(post.media_version_id, platform, account_id) where state='published'** (via generated columns) | `idempotency_key = mediaVersion:platform:account` |
| `analytics_snapshots` | id, post_id, day, views, likes, comments, shares, watch_time_s, retention jsonb | **unique(post_id, day)** | Idempotent upsert |

### 3.7 AI gateway and cost

| Table | Key columns | Constraints | Notes |
|---|---|---|---|
| `provider_configs` | id (`gemini-flash`…), capability, tier, enabled, priority, price jsonb, limits jsonb, timeout_ms, licence, secret_enc | — | Editable by ADM |
| `provider_routes` | workspace_id, capability, mode (`local`/`cloud_free`/`cloud_paid`), ordered_provider_ids[] | unique(workspace_id, capability, mode) | The toggle |
| `provider_health` | provider_id, status, latency_ms, checked_at, breaker_state | — | Mirror of the Redis state |
| `provider_quotas` | provider_id, day, used_units, limit_units, reset_at | unique(provider_id, day) | Survives Redis loss |
| `budgets` | id, workspace_id, scope (`workspace`/`client`/`run`), scope_id, month, cap, spent, held, alert_80_sent, alert_100_sent | unique(scope, scope_id, month) | Row-locked on reserve |
| `budget_reservations` | id, budget_id, step_id, task_id, estimate, actual, status (`held`/`settled`/`released`), created_at | idx(status, created_at) | — |
| `ai_usage` | id, workspace_id, run_id, step_id, task_id, provider_id, model, units jsonb (tokens/seconds/images), cost, latency_ms, idempotency_key, at | **unique(idempotency_key)** | Never double-charged |

### 3.8 Platform

| Table | Key columns | Notes |
|---|---|---|
| `notifications` | id, user_id, type, payload, read_at | In-app |
| `alert_rules` | id, workspace_id, type, channel (`email`/`telegram`), enabled, target | — |
| `feature_flags` | key, enabled, scope | — |
| `audit_logs` | id, workspace_id, actor_kind, actor_id, action, target_type, target_id, before jsonb, after jsonb, ip, at | **Append-only**: DB role has INSERT/SELECT only |

### 3.9 Billing, go-live and compliance

| Table | Key columns | Constraints | Notes |
|---|---|---|---|
| `subscriptions` | workspace_id (PK), plan_id, status (`trialing`/`active`/`past_due`/`canceled`), period_start, period_end, trial_ends_at, cancel_at_period_end, scheduled_plan_id, pm_brand, pm_last4, provider (`simulated`/`razorpay`), provider_customer, plan_alerted_at, version | idx(period_end) | One per workspace, created on the first Billing read. Row-locked for every billing change |
| `invoices` | id, workspace_id, number (`CF-YYYY-NNNNN`), kind (`subscription`/`renewal`/`upgrade`), status (`paid`/`open`/`failed`/`void`), plan_id, period_start, period_end, total, lines jsonb, pm_brand, pm_last4, payment_ref, failure_reason, attempts, idempotency_key, simulated, issued_at, paid_at | **unique(number)**, **unique(idempotency_key)**, idx(workspace_id, issued_at) | The renewal key is the period's end, so a period is never billed twice. A pay-by-link checkout uses `checkout:<token>`, so the Razorpay return and webhook create one invoice. Razorpay invoices have pm_brand `Razorpay`, no last4, and payment_ref = the Razorpay payment id. Numbers come from `invoice_number_seq` |
| `launch_items` | workspace_id + key (PK), status (`done`/`waived`; `decided` for `go_live`), note, by_user_id, by_name, at | — | Manual go-live sign-offs and the go-live decision. Automatic items are computed, not stored |
| `uat_feedback` | id, workspace_id, project_id, client_id, media_version_id, user_id, usable, minutes, approval_clear, had_errors, errors, notes | unique(project_id, user_id) | One answer per person per video |
| `data_deletion_requests` | id, platform, platform_user_id, confirmation_code, status (`completed`/`no_data`), accounts, requested_at, completed_at | unique(confirmation_code) | Meta's data deletion callback |
| `sim_platform_posts` | … + **synthetic** | — | Simulation only: whether the AI-content label was sent |

### 3.10 Multi-video projects (docs/23, migrations 0025–0028)

| Table | Key columns | Constraints | Notes |
|---|---|---|---|
| `videos` | id, workspace_id, project_id, client_id, seq, title, topic, idea_id, target_seconds, video_mode, language, voice, voice_speed, platforms, slot_at, status (`planned`/`producing`/`in_review`/`late`/`approved`/`scheduled`/`published`/`failed`/`skipped`/`cancelled`), status_reason, origin (`manual`/`schedule`), late_decision, late_decided_by, late_decided_at, budget_cap, cost_actual, created_by, version | **unique(project_id, seq)**, **unique(project_id, slot_at)**, idx(workspace_id, status), idx(workspace_id, slot_at), idx(client_id, slot_at), idx(status, slot_at) | Settings are overrides: NULL (or `[]` for platforms) = the project's. Status is derived from runs, approvals and posts (`refreshVideoStatus`); late / skipped / cancelled are set explicitly |
| `posting_schedules` | id, workspace_id, project_id, enabled, timezone, slots jsonb, account_ids, start_date, end_date, lead_hours, topic_queue jsonb, approval_mode (`team`/`client`), auto_approve, late_default (`post_late`/`skip`), late_max_hours, daily_budget_cap, paused_reason, created_by, last_planned_at, failures_in_row, digest_sent_at, version | **unique(project_id)**, idx(workspace_id, enabled) | `created_by` is the teammate whose access the planner's runs use |
| `project_review_links` | id, workspace_id, project_id, token_hash, expires_at, revoked_at, last_used_at, client_email, message, created_by | **unique(token_hash)**, idx(project_id) | One link per project for the client; only the SHA-256 of the token is stored |
| (per-video tables) | `video_id` on workflow_runs, scripts, storyboards, voice_tracks, motion_versions, media_versions, approvals, posts (required); media_assets, media_uploads (optional); content_ideas (= the video that used the idea) | Version keys per video: scripts (video_id, language, version), storyboards and voice_tracks (video_id, version), motion_versions (video_id, scene_no, version), media_versions (video_id, format, version); `one_active_run_per_video` (partial unique) | Trigger `cf_fill_video_id` attaches a row written with project_id only to the project's newest video (creating Video #1 if needed): a safety net for older writers, kept on purpose |

### 3.11 Video styles, credits and the quality loop (docs/34, migrations 0080–0082)

| Table | Key columns | Constraints | Notes |
|---|---|---|---|
| `projects` / `videos` (columns) | projects: default_style, default_quality_tier · videos: style, quality_tier, hero_seconds | CHECK tier in (`standard`,`pro`,`ultra`); hero_seconds 0–180 | NULL = no named style; a video's value wins over its project's. The run keeps the resolved route in `workflow_runs.options.styleRoute` |
| `credit_wallets` | workspace_id (PK), plan_balance, pack_balance, held, plan_period_end | plan_balance ≥ 0, held ≥ 0 | Row-locked for every change. Plan credits are replaced each period (the rest expires); pack_balance may go below 0 when a run spends past its estimate |
| `credit_ledger` | id, workspace_id, kind (`grant`/`expire`/`purchase`/`hold`/`release`/`spend`/`refund`/`adjust`), credits, plan_after, pack_after, held_after, run_id, pack_id, cost_usd, reason, idempotency_key | **unique(idempotency_key)**, idx(workspace_id, created_at), idx(run_id) | Append-only. A spend's key is its ai_usage key, so the ledger reconciles with ai_usage |
| `credit_holds` | run_id (PK), workspace_id, credits, remaining, status (`open`/`closed`), closed_at | 0 ≤ remaining ≤ credits | One per paid-tier run; released when the run completes, fails or is stopped |
| `credit_purchases` | id, workspace_id, pack_id, credits, invoice_id, amount, currency, payment_ref, expires_at | **unique(invoice_id)** | One per paid pack checkout (invoice kind `credits`); valid 12 months |
| `qc_reports` (column, 0082) | unchecked (jsonb, default `[]`) | — | What that QC run did not check: always-unchecked items (facts, how the voice sounds, the hook, rights) plus checks that could not run |
| `videos` (column, 0082) | own_voice_asset_id | — | The creator's own recording; the Voice step aligns it instead of synthesising speech |
| `style_locks` (0082) | id, workspace_id, project_id, pilot_video_id, pilot_version_id, style, quality_tier, recipe_version, character (jsonb), character_ref_asset_id, caption_style, created_by | **unique(project_id)**; CHECK tier | One per project. Precedence for a video's style: its own → the lock → the project default. Runs copy the lock into `workflow_runs.options.styleLock`; the storyboard takes its character and reference image |
| `post_kits` (0082) | media_version_id (PK), workspace_id, video_id, caption, hashtags text[], cover_line, cover_asset_id, provider_id, simulated | idx(video_id) | One per rendered version (rewritten on demand). The Publish form's defaults use the newest version's kit |

## 4. Data retention

| Data | Retention |
|---|---|
| Temp frames / scratch | 24 h |
| Intermediate assets of failed or cancelled runs | 30 days |
| Final renders, approved versions | Until client offboarding (then export + delete ≤ 30 days) |
| `step_events`, application logs | 30 days (summaries kept on runs) |
| `outbox_events` (sent) | 7 days |
| `ai_usage`, `budgets` | 3 years (financial record) |
| `audit_logs` | 2 years |
| `analytics_snapshots` | 2 years |
| `invoices`, `subscriptions` | Kept (financial record). No deletion job; the legal retention period is to be confirmed by the owner |
| Deleted workspaces | Restorable for 30 days, then purged by the purge job (every 6 h). It removes the stored files and every row with that `workspace_id`; a renamed tombstone row, subscriptions, invoices and audit logs are kept |
| `invites`, `auth_tokens` | Kept after use or expiry, for audit. They hold only token hashes |

## 5. Backups

| Store | Backup |
|---|---|
| Postgres | Nightly `pg_dump` to R2 (laptop); PITR with a ≥ 7-day window (hosted) |
| Object storage | Nightly sync to R2 (laptop). When the store is R2, object versioning is on |
| Redis | Not backed up. AOF only, because the queues can be rebuilt from Postgres |

Restore procedures are in [15-Operations-Runbook](15-Operations-Runbook.md).

