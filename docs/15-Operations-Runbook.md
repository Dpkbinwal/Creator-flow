# 15 · Operations Runbook, Deployment and Disaster Recovery

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Operations, deployment, backup/restore, incident runbooks |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline; updated after every incident |
| Owner | Tech Lead (operations owner) |
| Related | [06-Solution-Architecture](06-Solution-Architecture.md) §8 · [04-NFRD](04-NFRD.md) · [11-Security-Privacy](11-Security-Privacy.md) |

---

## 1. Environments

| Env | Where | Purpose | Data |
|---|---|---|---|
| Local dev | Developer machine | Build and debug | Seed + fakes |
| Staging | Laptop profile or a small VPS | E2E, chaos, UAT | Seed + pilot; private/test social accounts |
| Production v1 | Agency Windows laptop (Docker Compose) | Live | Real |
| Production hosted | VPS + managed Postgres/Redis + R2; laptop as an `ai-local` worker | Live, once clients depend on it | Real |

## 2. Start, stop and status (laptop)

| Action | Command |
|---|---|
| Start everything | `docker compose up -d` |
| Status | `docker compose ps` (all `healthy`) |
| Logs | `docker compose logs -f backend` |
| Stop (graceful) | `docker compose stop`. The backend drains: it stops claiming jobs and waits ≤ 60 s for running jobs |
| Local engines | Start Ollama and ComfyUI (Windows startup apps). Check them at Ops page → Local engines |

**Auto-start:**
- Every container uses `restart: always`.
- Docker Desktop starts at login.
- Ollama and ComfyUI are in Windows startup.

## 3. Deployment

### 3.1 Release process

1. Push or open a PR → CI (`.github/workflows/ci.yml`) runs the secret scan, the frozen-lockfile install, the module boundaries check, typecheck, the build and the full backend suite on Postgres/Redis/RustFS service containers. Merge only when it is green. Lint and contract tests are not in CI yet.
2. Tag `vX.Y.Z` → build the `web` and `backend` images (`docker compose -f docker-compose.prod.yml build`). Publishing images from CI is planned, not built.
3. Staging deploy → E2E + chaos smoke (CH-01, CH-05, CH-09).
4. Production deploy:
   - **Laptop:** set `RELEASE` (and `GIT_SHA`) in `.env.production`, then `docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build`.
   - **Hosted:** rolling restart of `api`, then `worker`. The old and new versions both accept `schema_version` N and N-1.
5. Post-deploy checks:
   - `/health/ready` is green;
   - `/health/version` shows the new `RELEASE` / `GIT_SHA`;
   - Admin › Launch has no new failing automatic item;
   - the Ops page shows no error spike for 15 minutes.

### 3.0 The production stack (laptop, v1)

`docker-compose.prod.yml` runs Postgres, Redis (with a password), the S3 store, the backend (migrations run first, then `ROLE=all`), the web app and a **Cloudflare Tunnel** for HTTPS. Nothing listens on the network: the databases are internal and the admin consoles bind to `127.0.0.1`. Clients and the team reach `https://<your hostname>` through the tunnel, which only makes outbound connections.

**First start**
1. Copy `.env.production.example` to `.env.production` and fill in every value (it explains how to generate each secret). Put `ENCRYPTION_KEY` in the password manager.
2. Cloudflare Zero Trust → Tunnels → create a tunnel and add two public hostname rules on your hostname, in this order:
   - path `^/ws` → `http://backend:4000` (live updates over WebSocket);
   - everything else → `http://web:3000`.
   Copy the token into `TUNNEL_TOKEN`. `WEB_PUBLIC_URL` must be the same https hostname, because the web image is built with it as the WebSocket address.
   Add a **second hostname** for Motion previews (`MOTION_PREVIEW_ORIGIN`, e.g. `preview.<domain>`) with exactly two rules (docs/29 B11):
   - path `^/media/ws/` → `http://storage:9000` (signed preview URLs only; use your `S3_BUCKET` name if it isn't `media`);
   - catch-all → `http_status:404`. Never route the whole preview hostname to storage: that puts the full S3 API, including the `backups` bucket, on the internet.
   Keep `TRUST_PROXY` and `CLIENT_IP_HEADER` as in `.env.production.example`, or every user shares one IP for rate limits (docs/29 B1).
3. Set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` for the first start only.
4. Run `docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build`.
5. Sign in, change the password, then remove the two seed lines.

**Start-up guard:** the backend **refuses to start** in production while any of these hold:
- the URL is not HTTPS;
- a database, Redis or storage password is a default or shorter than 16 characters;
- internal approval is allowed;
- AI or publishing is simulated;
- `TRUST_PROXY` trusts only loopback (every user would share the web container's IP).

It prints the list of problems (`docker compose logs backend`). For a staging stack only, `ALLOW_SIMULATION_IN_PRODUCTION=true` lets simulated providers run. The same checks appear on Admin › Launch.

### 3.2 Database migrations

- Follow **expand → migrate → contract**, so a release never drops or renames something the previous version still uses.
- Migrations run as a one-off job (`prisma migrate deploy`) **before** the new app containers start.

### 3.3 Rollback

Re-deploy the previous image tag: set `RELEASE=<previous>` in `.env.production`, then run `docker compose -f docker-compose.prod.yml --env-file .env.production up -d` without `--build`. The images are tagged by release, so the previous one is still on the machine. This works because of expand/contract migrations: the old code still works with the new schema. In-flight jobs carry `schema_version`, and a worker older than a job leaves it for a compatible worker (CH-14). Check `/health/version` afterwards. **Target: ≤ 10 minutes.**

## 4. Backups and restore

| What | How | Frequency | Retention |
|---|---|---|---|
| Postgres (laptop) | `pg_dump -Fc` → encrypted → R2 (`maintenance` queue job `backup`) | Nightly 02:00 local | 30 daily, 12 monthly |
| Postgres (hosted) | Managed PITR | Continuous | ≥ 7 days PITR + nightly logical dump |
| Media (laptop) | `rclone sync` MinIO → R2 | Nightly | Versions kept per R2 lifecycle |
| Config / `.env` | Encrypted copy in the password manager | On change | — |
| Redis | Not backed up (rebuildable); AOF for fast restarts | — | — |

**Backup alerts:** a failed backup job fires the alert **"Backup failed"**, and the Ops page shows the last success time.

### 4.0 How backups run in the app (built in Phase 9)

- **Who:** the worker process (ROLE=worker or all). It checks every `BACKUP_TICK_MS` (10 min) and runs the nightly backup once per day after `BACKUP_HOUR` (02:00 local).
- **What:**
  1. Counts the rows of 10 key tables.
  2. Runs `pg_dump -Fc --no-owner --no-acl`.
  3. Encrypts the dump with AES-256-GCM using `BACKUP_ENCRYPTION_KEY` (its own key, required in production; older dumps made with `ENCRYPTION_KEY` still restore), and records its SHA-256.
  4. Uploads it to `s3://$BACKUP_BUCKET/pg/<date>/<time>-<id>.dump.enc`.
- **Where pg_dump runs:**
  - `BACKUP_PG_MODE=docker` (default) runs `pg_dump`/`pg_restore` inside `BACKUP_DOCKER_CONTAINER` (the Postgres container), so the host needs no Postgres tools.
  - `local` uses the tools on PATH (hosted setups).
- **Where it's stored:** the target is the app's S3 endpoint: RustFS locally, R2 in production (same API; set `S3_*`).
- **Retention:** 30 daily + 12 monthly. Older objects are deleted; their history rows stay.
- **Manual:** Ops → **Back up now** (`POST /api/v1/ops/backups`, admin).
- **Restore drill:** Ops → **Run restore drill** (`POST /api/v1/ops/restore-drills`). It:
  1. downloads the latest backup;
  2. decrypts it (tampering fails the drill) and checks the SHA-256;
  3. restores it into a scratch database `cf_restore_drill_*`;
  4. compares the 10 tables' row counts with those taken at backup time, and passes only if each one is at least that;
  5. drops the scratch database.
  The result and the per-table checks are kept and shown on the Ops page. Run it **monthly** and record it in the ops log.
- **Media:** final renders and assets already live in the S3 bucket (`S3_BUCKET`). In production, R2 holds them directly; on a laptop, sync RustFS → R2 with `rclone sync` as in the table above.

### 4.1 Restore procedure (Postgres + media)

1. Provision a machine with Docker and start `postgres`, `redis` and `minio` only.
2. Download the latest dump from R2: `rclone copy r2:cf-backups/pg/<date>.dump .`
3. Restore the database: `pg_restore -d creatorflow --clean --if-exists <file>`
4. Restore media: `rclone sync r2:cf-media minio:cf-media`
5. Start `backend` and `web`. The reconciler re-enqueues unfinished steps from Postgres, so Redis can start empty.
6. Verify:
   - log in;
   - open the latest runs;
   - play a recent render;
   - check the Ops page.

**Targets:** RTO ≤ 1 h. A **monthly restore drill** is recorded in the ops log.

## 5. Monitoring and alerts

| Alert | Condition | Severity | First response |
|---|---|---|---|
| Run failed (final) | A step reaches `failed_final` | Medium | §6.1 |
| Budget 80% / 100% | Threshold crossed | Medium / High | §6.6 |
| Provider circuit open | Breaker open > 5 min | Medium | §6.2 |
| Local engine down | No health for 3 min while `ai-local` jobs wait | Medium | §6.3 |
| Queue backlog | Oldest waiting job > 15 min | Medium | §6.4 |
| Account needs reconnect | OAuth refresh failed | High | §6.5 |
| Publish failed | Attempt `failed` | High | §6.5 |
| Disk < 10% | Free space low | High | §6.7 |
| Backup failed | Nightly job failed | High | §4 |
| API down | `/health/ready` fails 3× | Critical | §6.8 |

### 5.1 How alerts work in the app (built in Phase 9)

- **Rules:** the worker evaluates the rules above every `ALERT_SCAN_MS` (60 s) from the database, so nothing is lost across restarts.
  - **Dedupe:** an open alert with the same key is bumped (count and last seen) rather than repeated.
  - **Auto-resolve:** an alert resolves itself when its condition clears (run retried, account reconnected, disk freed, backup succeeded, circuit closed).
- **In-app:** every alert shows in the top-bar bell and on `/alerts`. Anyone can acknowledge; admins resolve.
- **Email and Telegram:** delivered every `ALERT_DELIVER_MS` (15 s) according to Settings → Notifications:
  - recipients (empty = all workspace admins) and the Telegram chat id;
  - a minimum severity (default medium) and muted kinds.
- **Transports:**
  - Email uses `RESEND_API_KEY` (Resend HTTP API) and Telegram uses `TELEGRAM_BOT_TOKEN`.
  - Without them, messages are recorded as **Simulated** in Ops → Messages and never pretended sent.
  - **Send test alert** (Ops or Settings) is the go-live check "alert channel tested".
- **Health endpoints (no login):**
  - `/health/live`: the process answers.
  - `/health/ready`: Postgres + Redis reachable, otherwise 503. Point an external uptime monitor at it for the **API down** alert (the app cannot alert on its own outage).
- **Disk:**
  - Below `DISK_ALERT_PCT` (10%) free → **Disk space low**.
  - Below `DISK_MIN_FREE_PCT` (5%) → new renders are refused with a retryable error, temp files older than 1 h are purged, and the alert is critical.
- **Client approvals:** a client email given with "Send for review" is emailed the link. A pending approval due within 24 h, or overdue, gets one reminder a day with a fresh link (FR-APR-07).
- **Audit log:** Ops → Audit log (`/audit`, admin), with filters and CSV export.

## 6. Runbooks

### 6.1 A run failed

1. Open the run, select the red step, and read the inspector: error class, message and the last attempts.
2. Choose the action by error class:

| Error class | Action |
|---|---|
| `BadOutputError` | Click **Regenerate**, optionally with guidance |
| `ResourceError` | Fix the resource (start ComfyUI, free disk), then click **Retry** |
| `AuthError` | Replace the key in AI Model Settings, then click **Retry** |
| `PermanentError` | Fix the input (scene prompt, file), then click **Retry** |

3. If the same failure repeats across runs, check the provider's status page and switch the route in AI Model Settings.

### 6.2 Provider circuit open

1. Check the provider status on the Ops page and on the provider's own status page.
2. The router already falls back automatically. Only act if there is no fallback, which shows as `waiting_gate('no_provider')`.
3. To act: temporarily allow another tier, or reorder the providers in AI Model Settings.

### 6.3 Local engine down (Ollama / ComfyUI / Kokoro)

1. Start the app, or open `http://localhost:11434` for Ollama and `:8188` for ComfyUI.
2. If the GPU ran out of memory, close other GPU apps and lower the image size in the ComfyUI workflow config.
3. Waiting jobs continue automatically. In Hybrid mode they may already have moved to the cloud.

### 6.4 Queue backlog

1. Open Bull Board and find the queue whose oldest job is aging.
2. Check the cause:

| Cause | Fix |
|---|---|
| `ai-local` with no consumer | The laptop worker is offline; start it |
| Rate-limited | Wait, or add a provider to the route |
| `render` slow | Check CPU use; keep render concurrency at 1 on the laptop |

3. Never delete jobs by hand. Use the run's Stop or Retry commands so Postgres stays consistent.

### 6.5 Publishing problem

| Symptom | Action |
|---|---|
| Account `needs_reconnect` | Social Accounts → Reconnect (ADM). Held posts resume automatically |
| Post `failed` with `QuotaError` | Wait for the reset (time is shown); the post auto-reschedules |
| Post stuck in `uploading`/`processing` > 30 min | Leave it. The reconciler checks the platform by its stored handle. **Do not re-post manually** |
| Suspected duplicate on a platform | Check `publish_attempts` for the post; if two exist, delete the extra post on the platform and file an **S1 incident** |

### 6.6 Budget reached

1. Steps that need paid providers wait with "Budget reached".
2. Options:
   - raise the cap (ADM, audited);
   - switch the project to Cheap mode or free tiers;
   - wait for the next month.
3. Review `usage` grouped by provider and by client to find unexpected spend.

### 6.7 Disk space low

1. The Ops page shows the usage breakdown.
2. Run maintenance → cleanup now. This deletes temp frames older than 24 h and assets of failed runs older than 30 days.
3. If space is still low, move old final renders to R2 only (archive policy) or add storage.

### 6.8 API down / app not loading

1. `docker compose ps` to find which container is unhealthy.
2. `docker compose logs <service>`. Common causes:
   - Postgres not ready;
   - an env var missing (the startup Zod check names it);
   - disk full.
3. `docker compose restart backend`. Runs resume on their own (outbox + reconciler).
4. If Postgres is corrupted, restore it (§4.1).

### 6.9 Security incident (key or token leak suspected)

1. Revoke the exposed credential at the provider or platform.
2. Rotate it in the app (AI Model Settings / reconnect the account).
3. Review the `audit_logs` and `ai_usage` anomalies for the period.
4. If client accounts were affected, notify the client within 24 h using the communication template.
5. Write a post-incident review within 5 working days.
6. If `ENCRYPTION_KEY` itself may be exposed, rotate it (section 6.9.1).

#### 6.9.1 Rotating ENCRYPTION_KEY (docs/29 §4.5)

Every encrypted value records the id of the key that wrote it (`v2.<keyId>.…`), so the key can change without downtime.

1. Generate a new key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
2. In `.env.production`:
   - move the current key to `ENCRYPTION_KEYS_OLD=k1:<old base64>`;
   - put the new key in `ENCRYPTION_KEY`;
   - set a new `ENCRYPTION_KEY_ID`, for example `k2`.
3. Deploy. New writes use `k2`, and old values still decrypt with `k1`.
4. Run `pnpm --filter @cf/backend keys:rotate --dry-run`, then `pnpm --filter @cf/backend keys:rotate`. It re-encrypts TOTP secrets, provider keys, social tokens and webhook secrets. It is resumable, and it never overwrites a value it cannot decrypt.
5. When it reports `failed 0` and a second run rotates nothing, remove `ENCRYPTION_KEYS_OLD` and deploy again. The run is recorded in the audit log as `platform.keys_rotated`.
6. `BACKUP_ENCRYPTION_KEY` is separate. To rotate it, keep the old one somewhere safe for as long as the backups it encrypted are retained.

### 6.10 Billing

Payments are simulated until a payment provider is configured: checkout uses test cards and no money moves.

**Payment failed** (`payment_failed`, high). A renewal was declined, or a trial ended with no card. The workspace is **past due**, and nothing stops working.
1. Billing shows a red banner and the unpaid invoice (status Failed, with the reason).
2. An admin uses **Update card**. Every unpaid invoice is retried with the new card. When they are all paid, the subscription becomes Active again and the alert resolves itself.
3. Alternatively, switch to Free. This voids the unpaid invoices.
4. Renewals stop while a workspace is past due. After the card is fixed, the next tick catches up any missed periods.

**Plan videos used** (`plan_limit`, info). The workspace has used 80% (or all) of its plan's videos this period. Nothing is blocked: extra videos are billed at the plan's overage price on the next invoice. Suggest an upgrade if the trend continues.

**Refund failed** (`refund_failed`, high; platform staff only). A refund sent through Razorpay from Admin → Workspace → Billing → Refund was refused later (webhook `refund.failed`, e.g. the customer's bank account is closed). The credit note is marked **failed** with Razorpay's reason, and the invoice shows that amount as not refunded again.
1. Open the workspace from the alert and read the reason on the credit note.
2. Return the money another way (bank transfer), then record it with **Refund → I already returned it by bank**.
3. Resolve the alert.

A refund Razorpay refuses at once (amount too high, payment already refunded) is never recorded as done: the dialog shows Razorpay's message, and the credit note is kept as **failed** so its number is not reused. Refunds normally reach the customer in 5–7 working days; until the `refund.processed` webhook arrives they show **Pending**. The Razorpay dashboard must send `refund.processed` and `refund.failed` (as well as `payment_link.paid`) to `/api/v1/billing/webhooks/razorpay`.

**Checks:** each period renews once, because the renewal invoice's idempotency key is the period's end. A duplicate charge would show as two `renewal` invoices for the same period in `invoices`. That must never happen; investigate it if it does.

## 7. Routine operations calendar

| Task | Frequency | Owner |
|---|---|---|
| Check Ops page + alerts | Daily | On-duty engineer |
| Review spend vs budget | Weekly | Delivery Lead |
| Dependency updates (security) | Weekly | Engineers |
| Restore drill | Monthly | Tech Lead |
| Provider price/limit review | Quarterly | Tech Lead |
| Access review (team, keys, accounts) | Quarterly | ADM |
| Rotate DB/Redis passwords | Quarterly | Tech Lead |

## 8. Go-live checklist

**The live version of this checklist is Admin › Launch** (GA). It has 25 items: those the system can measure are checked on every load (keys, simulation, backups, restore drill, alert delivery, budgets, AI labels, UAT counts, production config), and the rest are signed off there with a note (a waiver needs a reason). The Business Owner records the go-live decision on that page, and only when nothing required is blocking. Everything is in the audit log.

Status as of Phase 9 (2026-11-26). ✅ done in the product · 🧪 done in simulation, needs the real account or key · ⏳ needs a person or an external review.

**Added for GA (2026-11-27):**
- ✅ AI-content label on every post by default (NFR-CMP-04)
- ✅ Draft privacy policy, terms and data deletion pages, with Meta's data deletion callback (`POST /api/v1/platforms/meta/data-deletion`); ⏳ counsel review
- ✅ Production stack (`docker-compose.prod.yml`, Cloudflare Tunnel, Redis password, no exposed ports) and the start-up guard
- ✅ UAT feedback per video (AI Video Studio → Render) with the summary on Admin › Launch

**Platform and security**
- ⏳ YouTube audit approved (or private-mode workaround accepted)
- ⏳ Meta App Review approved for the needed permissions
- ⏳ Privacy policy and terms published (required by platform reviews)
- ⏳ BitLocker on the laptop; strong OS login
- ⏳ `ENCRYPTION_KEY` (MASTER_KEY) stored in the password manager; secrets not in git. The app never returns or logs secrets (TC-SEC-02).
- 🧪 Real AI provider keys, platform app credentials, `RESEND_API_KEY` / `TELEGRAM_BOT_TOKEN` added; everything runs simulated until then

**Data and recovery**
- ✅ Nightly encrypted backups running (§4.0); one restore drill passed (scratch DB, 10/10 tables)
- 🧪 Backups pointed at R2 (`S3_*` for production)
- ✅ Budgets and alerts configured (AI Model Settings → budgets; Settings → Notifications)

**Readiness**
- 🧪 Alert channel tested: **Send test alert** works; email/Telegram are simulated until their keys exist
- ✅ Chaos tests passing (see the Phase 9 entry in docs/21 for the latest results)
- ✅ Accessibility: no serious/critical axe violations on 27 screens × 2 themes (E2E-07)
- ⏳ UAT sign-off by the Product Owner and Business Owner
- ⏳ Pilot clients' accounts connected and tested with a private post
- ⏳ Runbooks reviewed by the on-duty engineer
