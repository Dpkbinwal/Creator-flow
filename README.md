# creatorflow-app

The CreatorFlow AI codebase (pnpm monorepo).
- Docs: `../creatorflow/docs`
- Build order: `20-Build-Guide.md`
- Progress: `21-Progress-Log.md`

## Quick start

```bash
corepack enable                      # or: npm i -g pnpm   (otherwise prefix commands with: npx pnpm@9.15.0)
pnpm install
cp .env.example .env                 # then fill ENCRYPTION_KEY and SEED_ADMIN_PASSWORD (see the comments)
pnpm infra:up                        # postgres, redis, S3 storage (+ the "media" bucket)
pnpm --filter @cf/shared build
pnpm --filter @cf/backend db:generate
pnpm --filter @cf/backend db:deploy  # apply migrations
pnpm --filter @cf/backend seed       # first workspace + admin (from SEED_* in .env)
```

Then start everything with one command (next section). Sign in with `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` from `.env`.

## Start and stop (one command, Windows)

Run from the repo root (`creatorflow-app`), in PowerShell, cmd or VS Code's terminal:

```powershell
.\dev.cmd start      # Docker services + backend (:4000) + web (:3000), waits until both answer
.\dev.cmd stop       # stops the backend, the web app and the Docker services
.\dev.cmd status     # what is running
```

| Command | What it does |
|---|---|
| `.\dev.cmd start` | Starts Docker Desktop if needed, then the existing containers (`docker compose start`; only created on the very first run). Then it launches the backend and the web app together in the background and waits until both answer. The first start can take a few minutes, because the backend compiles its TypeScript. |
| `.\dev.cmd stop` | Stops the backend and the web app, including a copy you started by hand with `npm run dev`, then stops the Docker containers. The containers and their data are kept. |
| `.\dev.cmd stop -KeepInfra` | Stops only the backend and the web app. Docker keeps running. Use this if another checkout (for example `creatorflow-video`) shares the database. |
| `.\dev.cmd restart` | Stops the apps, then starts everything. |
| `.\dev.cmd logs` / `.\dev.cmd logs web` | Follows the backend or web output (Ctrl + C to leave). |

### Production build instead of the development servers

```powershell
.\dev.cmd prod                    # stop the apps, build everything, start the built versions
.\dev.cmd start -Prod -NoBuild    # start the last build again, without rebuilding
.\dev.cmd build                   # only build
```

| Command | What it does |
|---|---|
| `.\dev.cmd prod` | Stops the apps, then builds the shared package, the backend (`apps/backend/dist`) and the web app (`apps/web/.next-prod`). Then it starts `node dist/main.js` and `next start` on the same ports, 3000 and 4000. If a build fails, nothing is started and the last lines of the error are shown. |
| `.\dev.cmd start -Prod` | Same as `prod`, but an app already running the production build is left as it is. |
| `.\dev.cmd start -Prod -NoBuild` | Starts the last build. It builds first only if there is no build yet. |
| `.\dev.cmd restart -Prod` | Rebuilds and restarts in production mode. |
| `.\dev.cmd start` | Back to the development servers. A running production app is switched over automatically. |

- `.\dev.cmd status` shows which mode each app runs in. `.\dev.cmd stop` stops either mode.
- Build output goes to `.dev\build-shared.log`, `.dev\build-backend.log` and `.dev\build-web.log`.
- The production web build lives in `.next-prod`, so it never clashes with `next dev` (which uses `.next`).
- The built backend uses the same `.env` as development and does not force `NODE_ENV=production`, so simulated AI, publishing and payments keep working locally. A real production deployment uses `docker-compose.prod.yml`.
- The production web app doesn't reload on code changes. Run `.\dev.cmd prod` again after you change code.

### Notes

- Open the app at **http://localhost:3000**. The API is at http://localhost:4000 (health check: `/health`).
- The output goes to `.dev\backend.log` and `.dev\web.log`. The `.dev` folder is ignored by git.
- The same commands work through npm from the repo root: `npm start`, `npm stop`, `npm run restart`, `npm run status`. From Git Bash use `./dev.cmd start`.
- The script lives in `scripts/dev.ps1`. `dev.cmd` only runs it with the execution policy bypassed, so no PowerShell setting has to change.
- To run one part by hand in its own terminal, use `npm run dev` in `apps/backend` or `apps/web`. Stop it with Ctrl + C.

| Service | Host port | Notes |
|---|---|---|
| Postgres 16 | **5433** | 5432 is used by a native Windows Postgres. Databases: `creatorflow` (app), `creatorflow_test` (tests, reset each run), `creatorflow_spikes` |
| Redis 7 (AOF, noeviction) | **6380** | 6379 is used by another local project |
| RustFS (S3 API) | 9000, console 9001 | creatorflow / creatorflow-secret. Replaces MinIO, which no longer publishes public images |

## Checks

```bash
pnpm check:boundaries                # module boundary rule (ADR-001)
pnpm typecheck && pnpm build
pnpm test                            # backend integration tests (real Postgres + Redis)
pnpm --filter @cf/web e2e:smoke      # browser smoke test; needs both servers running
node scripts/check-secrets.mjs       # fails on anything that looks like a real key in files git would commit
```

**CI** (`.github/workflows/ci.yml`, GitHub Actions, on every push to main/master and every PR):
- **checks:** secret scan → `pnpm install --frozen-lockfile` → module boundaries → typecheck → build.
- **backend-tests:** the full jest suite against Postgres 16, Redis 7 and RustFS service containers. Playwright's Chromium is installed for render tests, a throwaway `ENCRYPTION_KEY` is generated per run, and fake AI providers are used throughout.
- Browser e2e scripts (`apps/web/e2e/*.mjs`) need both servers and still run locally.

**Git:** `.env`, `.env.*` (except the two `.example` files), build output (`dist/`, `.next/`, `.next-*/`), logs and the local model cache are ignored.

## Layout

```
apps/backend          NestJS, one image, ROLE=api|worker|all
  prisma/             schema + SQL migrations (audit log is append-only via trigger)
  src/platform/       config (Zod), Prisma/Redis, errors, logging, crypto (AES-256-GCM)
  src/modules/<m>/    public/ (the only importable surface) + internal/
    auth/             login, sessions, CSRF, RBAC guard, team
    workspace/        workspace settings, clients, brand kits, projects
    audit/            append-only audit trail
    orchestration/    run state machine, outbox relay, workers, reconciler, commands, gates, live status
    ai-gateway/       Provider Router: routes, fallback, breakers, quotas, budgets, keys (simulated calls until real keys)
  chaos/              crash/restart chaos harness (Phase 2 exit gate)
  test/               integration tests
apps/web              Next.js: login, app shell (light/dark), clients, projects, team, settings, Automation Studio
packages/shared       Zod API contracts + types shared by backend and web
spikes/               POC-2 spikes (S2, S4, S6); not production code
```

## API (Phase 1: foundation)

Everything is under `/api/v1`. Errors use the format `{ error: { code, message, details?, requestId } }`.

- Every mutating request needs `X-CSRF-Token`. The token comes from `/me` or the login response.
- Updates to versioned resources need `If-Match` (the `ETag` from a GET); a stale version returns `412`.

| Endpoint | Role |
|---|---|
| `POST /auth/login`, `POST /auth/logout`, `GET/PATCH /me` | any |
| `GET /team`, `POST /team/invites`, `PATCH /team/:userId` | admin |
| `GET /workspace` · `PATCH /workspace` | any · admin |
| `GET/POST /clients`, `GET/PATCH /clients/:id`, `GET/PUT /clients/:id/brand-kit` | any member |
| `GET/POST /projects`, `GET/PATCH /projects/:id` | any member |

## API (Phase 2: orchestration)

| Endpoint | Role |
|---|---|
| `GET /templates`, `GET /runs/estimate?templateKey=&nodes=` | any member |
| `POST /projects/:id/runs` (start; `409 RUN_ALREADY_ACTIVE` if one is active), `GET /projects/:id/runs` | any member |
| `GET /runs?projectId=&status=active`, `GET /runs/:id` (steps, scenes, outputs, per-step cost), `GET /runs/:id/events` | any member |
| `POST /runs/:id/commands` `{command: pause\|resume\|stop}` | any member |
| `POST /runs/:id/steps/:node/commands` `{command: retry\|skip\|regenerate, sceneNo?}` | any member |
| `POST /runs/:id/gates/niche` `{nicheIndex}` | any member |
| `POST /runs/:id/gates/approval`: interim internal approve, until the Phase 6 portal; needs `ALLOW_INTERNAL_APPROVAL`, off in production | admin |
| `/api/v1/admin/queues`: Bull Board | admin session |

**Live status:** Socket.IO at path `/ws`, websocket transport only. It authenticates with the session cookie and checks the Origin against `WEB_ORIGINS`. Join `run:<id>` or `workspace`; events tell the UI to refetch from the API.

**Web pages:**
- `/runs`: the Automation list.
- `/runs/[id]`: the Automation Studio (run bar, 13-step canvas, inspector, run log).
- `/projects/[id]/automation`: start a run.

**Chaos suite** (Phase 2 exit gate). It runs the real app with the API and worker as separate processes, and kills or wipes Redis and Postgres mid-run:

```bash
cd apps/backend && npm run chaos          # all scenarios; results in chaos/REPORT.md
node chaos/run-chaos.mjs CH-01 CH-05      # selected scenarios
```

Browser test of the Automation Studio, with both servers running (backend preferably with `FAKE_SPEED=0.1`):

```bash
cd apps/web && node e2e/automation.mjs
```

## API (Phase 3: AI gateway, simulation mode)

| Endpoint | Role |
|---|---|
| `GET /ai/providers`: catalog with health, circuit breaker, today's quota, key mask (never the key) | any member |
| `PUT /ai/providers/:id/key` `{key}` → `{masked}` · `DELETE /ai/providers/:id/key` · `POST /ai/providers/:id/test` | admin |
| `PUT /ai/providers/:id/simulation` `{fault: none\|down\|rate_limited\|auth\|slow}`: simulation lab, only when `AI_SIMULATE=true` | admin |
| `GET /ai/routes` · `PUT /ai/routes` `{preset}` or `{routes:[{capability, mode, order}]}` | any member · admin |
| `GET/PUT /budgets` (workspace monthly cap, per-run cap, client caps, alerts) · `GET /usage?groupBy=provider\|capability\|client\|day&month=` | admin |

**Simulation mode** (`AI_SIMULATE=true`, the default for now):
- Every provider call is simulated with realistic latency, usage and price.
- A provider without a key uses an automatic dummy key.
- Routing, fallback, breakers, quotas, budgets and keys are all real.

**Going live:**
1. Add real keys on the **AI models** page.
2. Implement the provider in `apps/backend/src/modules/ai-gateway/internal/adapters.ts` (see the note there).
3. Set `AI_SIMULATE=false`.

`LOCAL_GPU=false` (this laptop) makes the GPU engines (Ollama, ComfyUI) unavailable, and the All Local preset is refused.

Browser test of the AI models page, with both servers running: `cd apps/web && node e2e/ai-settings.mjs`.

## API (Phase 4: content steps)

| Endpoint | Purpose |
|---|---|
| `GET /projects/:id/niches[?version=]` · `GET /projects/:id/ideas` · `POST /projects/:id/ideas/:ideaId/choose` | Niche sets (versioned) and research ideas |
| `GET /projects/:id/scripts?language=` · `GET /projects/:id/scripts/:version` | Script versions per language |
| `POST /projects/:id/scripts` `{language, basedOnVersion, …}` | Save a new version (412 if someone saved first; `basedOnVersion: 0` starts a new language) |
| `POST /projects/:id/scripts/:version/restore` `{language}` | Restore as a new version |
| `GET /projects/:id/storyboard` · `PATCH /scenes/:id` · `POST /scenes/:id/regenerate` | Storyboard; every scene change is a new version |
| `GET /projects/:id/voice` · `GET /voices` · `PUT /projects/:id/voice` · `POST /projects/:id/voice/preview` | Voice track with word timings, voice choice, preview |
| `GET /media/:id/file` | Redirects to a short-lived signed URL (workspace-checked) |

Any workspace member may read and edit content.

**Voice is real and local:**
- Kokoro-82M speaks the script and Whisper aligns word timings, in a worker thread, with no API key.
- Set `LOCAL_VOICE=sim` for instant fake audio; tests use it.
- Models are cached in `.cache/hf` (about 370 MB, git-ignored).
- To check the real engine: `cd apps/backend && node scripts/voice-smoke.mjs`.

**Web pages:**
- `/projects/[id]/niche`, `/research`, `/script`, `/storyboard`, `/voice`.

Browser test, with both servers running: `cd apps/web && node e2e/content.mjs`.

## API (Phase 5: visuals and render)

| Endpoint | Purpose |
|---|---|
| `GET /projects/:id/video` | Video Studio view: scenes with image and clip state, Motion versions, the final video, versions, QC report, estimate and actual cost |
| `PUT /projects/:id/video-mode` `{videoMode}` | Project video mode: `cheap`, `motion` or `premium` |
| `GET /projects/:id/versions` · `GET /versions/:id/qc` | Final video versions (immutable, with SHA-256) and their QC reports |
| `POST /versions/:id/qc/override` `{reason}` | Accept a failed QC with a reason of at least 10 characters (audited); resumes a run waiting at `qc_review` |
| `GET /media?kind=&clientId=&projectId=&from=&to=&cursor=` | Media Library: filters combine; cursor paging |
| `POST /media/uploads?filename=&projectId=` (raw body) | Upload a file: streamed, hashed in flight, size- and type-checked (500 MB max) |
| `GET /media/:id/file?download=1` | Signed URL that downloads instead of playing |
| `GET /dashboard` | Dashboard numbers: projects, videos, awaiting approval, runs, AI spend against the monthly cap |

**Video by mode:**
- **Cheap:** an AI image per scene with a slow zoom or pan, rendered locally by FFmpeg. Almost free.
- **Motion:** the AI writes an animated HTML page per scene. It is checked in a locked-down Chromium page (no network, `window.__cf` contract, no blank frames, killed if it loops), repaired once if needed, then rendered frame by frame with checkpoints.
- **Premium:** an AI video model per scene, via the gateway.

**Edit and QC:**
- Edit assembles the clips, voice-over, burned-in captions and ambient music into H.264/AAC at −14 LUFS.
- QC checks duration, resolution, fps, codecs, loudness, silence, black and frozen frames, caption sync, banned words, the caption safe area and file size.
- A failed check stops the run at a `qc_review` gate until someone fixes it or overrides it with a reason.

**Running it:**
- Rendering needs FFmpeg and Chromium. `pnpm install` brings FFmpeg (`ffmpeg-static`); download the browser once with `cd apps/backend && npx playwright install chromium`.
- `RENDER_*` settings are in `.env.example`; tests render at 108×192.

**Web pages:**
- `/projects/[id]/video` (AI Video Studio)
- `/media` (Media Library)
- the dashboard

The sidebar follows the prototype's Workspace / Create / Deliver / Admin groups.

Browser test, with both servers running: `cd apps/web && node e2e/video.mjs`.

## API (Phase 6: client approval)

| Endpoint | Purpose |
|---|---|
| `GET /approvals?status=open\|pending\|changes_requested\|approved\|void\|all&projectId=` · `GET /approvals/:id` | Approval queue (sorted by due date) and detail with threaded comments and links |
| `POST /versions/:id/approvals` `{dueAt?, message?, clientEmail?, expiresInDays?}` | Send a version for review: returns the review link **once** (only its SHA-256 is stored). 409 if a newer render replaced the version |
| `DELETE /review-links/:id` | Revoke a link |
| `POST /approvals/:id/comments` · `POST /approvals/:id/comments/:cid/resolve` | Team replies and notes; resolve a comment |
| `GET /review` · `GET /review/versions/:n` · `POST /review/comments` · `POST /review/decision` | The client portal, with `Authorization: Review <token>` and no session. 401 `REVIEW_LINK_INVALID` for unknown, expired or revoked links; 60 requests a minute per link |

**How approval works:**
- **Opening an approval:** the **Client approval** step opens a pending approval bound to the run's render (version id + SHA-256), then waits.
- **Approve:** continues the run.
- **Request changes:** needs a comment. It keeps the run waiting with reason `changes_requested`.
- **New renders:** re-rendering or regenerating a scene creates a new version. That voids every earlier approval in the same transaction, and the run waits for the client again on the new version. Old links then show "replaced by version N" and refuse decisions.
- **Audit:** client decisions and comments are audited with the reviewer's name and IP.
- **Email:** review emails are not sent yet (the API says so). The team copies the link.

**Web:**
- `/approvals` (Client Approval: queue + detail);
- "Send for review" in the Video Studio and on the run page;
- the public portal at `/review/<token>` (phone-first, no login).

Browser test: `cd apps/web && node e2e/approval.mjs`.

## API (Phase 7: publishing, simulated platforms)

| Endpoint | Purpose |
|---|---|
| `GET /social-accounts?clientId=` | Connected accounts with status (connected, expiring, needs_reconnect, disconnected) and daily limit use. Tokens are never returned |
| `GET /social-accounts/connect/:platform?clientId=&returnTo=` → consent → `GET /social-accounts/callback/:platform` | OAuth. In simulation, a built-in consent page stands in for the platform's |
| `DELETE /social-accounts/:id` · `POST /social-accounts/:id/refresh` | Disconnect (wipes the tokens) · check the connection |
| `GET /versions/:id/publish-setup` | Publish form data: approval, accounts, script defaults, existing posts |
| `POST /versions/:id/posts` `{targets:[…]}` | Create posts. 409 `APPROVAL_REQUIRED` unless the version is approved and its hash matches; 400 for platform field limits |
| `GET /posts?from&to&clientId&projectId&platform&status` · `GET /posts/:id` · `GET /posts/:id/attempts` | Calendar, detail, publish attempt history |
| `PATCH /posts/:id` · `POST /posts/:id/retry` · `POST /posts/:id/publish-now` · `DELETE /posts/:id` | Edit or reschedule before it starts · retry with the same idempotency key · publish a held or missed post now · cancel |

**The publish worker:**
- **Queue:** Postgres is the queue. Posts are claimed with a lease (`FOR UPDATE SKIP LOCKED`), one at a time per account. An expired lease means a worker died, and the next pass resumes the post.
- **States:** initiated → uploading → processing → published. The upload handle is saved before any bytes are sent. "Published" is only written with the platform's post id.
- **No double posts:** a partial unique index allows only one published attempt per version + platform + account. Recovery looks up the saved handle or our hidden `cf:` tag before posting again.

**Platform rules:**
- **Daily limits:** a post that hits a daily limit is held with "Daily limit reached, will post at …".
- **Token refresh:** a failed refresh sets that account to `needs_reconnect`. Its posts are held, other accounts keep publishing, and reconnecting resumes them.
- **Missed slots:** a slot missed by more than the workspace grace window (60 minutes by default) becomes `needs_decision`. A slot inside the window still publishes.
- **Upload-time check:** the approval and the SHA-256 of the exact file are checked again just before upload.

**The run's Publish step:**
- It creates one post per project platform on the client's connected accounts.
- With no accounts connected, it finishes with a "nothing published" note.

**Simulation:**
- `PUBLISH_SIMULATE=true` (the default) uses simulated YouTube, Instagram, Facebook and Threads. They keep their own records (`sim_platform_posts`), and permalinks open a simulated live-post page.
- Real platforms need each platform's app credentials, which are not set up yet.

Browser test: `cd apps/web && node e2e/publish.mjs`.

## API (Phase 8: analytics)

| Endpoint | Purpose |
|---|---|
| `GET /analytics/summary?range=7\|30\|90&clientId=&projectId=&platform=` | KPIs against the previous period, daily new views per platform, top content, campaigns (cost and views per $), coverage note |
| `GET /analytics/export.csv?…` | The same data as a table: one row per post per day |
| `POST /analytics/pull` `{day?}` | Admins: "Sync now" (backfill missing days, then re-pull the day, today by default) |
| `GET /posts/:id/analytics` · `GET /projects/:id/analytics` | Per-post lifetime totals per day (with retention); per-project cost against views (FR-ANL-03) |

**How the data is collected:**
- **Stored data:** platforms report lifetime totals. We store one `analytics_snapshots` row per post per UTC day, unique on (post, day) and upserted, so a re-pull never duplicates data. Rows cover the 30 days after publishing, and daily numbers are the differences between days.
- **Catch-up:** the worker runs a catch-up every `ANALYTICS_TICK_MS` (10 minutes by default). It fills every finished day that has no snapshot yet, which also covers downtime.
- **Simulation:** the simulated platforms return deterministic growth curves, so a re-pull of a finished day returns the same numbers.

Browser test: `cd apps/web && node e2e/analytics.mjs`.

## API (Phase 9: operations)

| Endpoint | Purpose |
|---|---|
| `GET /health/live` · `GET /health/ready` | No login. Ready = Postgres + Redis reachable (503 otherwise); point an uptime monitor at it |
| `GET /alerts?status=` · `POST /alerts/:id/ack` · `POST /alerts/:id/resolve` · `POST /alerts/test` | Alert centre (the top-bar bell). Acknowledge: anyone. Resolve / test: admins |
| `GET/PUT /notification-settings` | Email recipients, Telegram chat id, minimum severity, muted kinds (admin) |
| `GET /ops/summary` · `GET /ops/messages` | Ops page: health, queues, runs, publishing, circuits, engines, disk, backups, alerts; the email/Telegram outbox (admin) |
| `GET/POST /ops/backups` · `GET/POST /ops/restore-drills` | Encrypted backups to S3 and restore drills into a scratch database (admin) |
| `GET /audit?…` · `GET /audit/export.csv` | Audit log with filters, cursor paging and CSV (admin) |

- **Alerts:** the runbook's rules (docs/15 §5) run in the worker from the database. They are deduplicated by key and resolve themselves when the condition clears. Email (`RESEND_API_KEY`) and Telegram (`TELEGRAM_BOT_TOKEN`) are **simulated** until their keys are set: messages show in Ops → Messages and are never pretended sent.
- **Backups:** `pg_dump` (inside the Postgres container by default), encrypted with AES-256-GCM, SHA-256 recorded, nightly at `BACKUP_HOUR`, keeping 30 daily and 12 monthly. The restore drill restores the latest backup into `cf_restore_drill_*`, checks row counts, then drops it.
- **Disk:** below 5% free, new renders are refused (retryable) and temp files are purged (CH-13).
- **Deploys:** jobs from a newer deploy (higher envelope `schemaVersion`) are left for a compatible worker (CH-14).
- **Approvals:** review emails and reminders (FR-APR-07).

Browser tests: `cd apps/web && node e2e/ops.mjs` and `node e2e/a11y.mjs` (every screen, light + dark, axe WCAG 2.1 AA).

## API (Phase 9: billing, simulated payments)

| Endpoint | Purpose |
|---|---|
| `GET /billing` | Plan, subscription, plan usage (videos, accounts, clients), next invoice with overage, spend this month + projection, cost per video, 6 months of spend, spend by category (admin) |
| `POST /billing/checkout` `{mode:'plan',planId}` or `{mode:'card'}` | Starts a checkout and returns the provider page URL. Simulated: `/billing/sim-checkout/:token` with test cards |
| `GET /billing/checkout/return?session=&card=` | Where the provider sends the browser back: applies the purchase or card, then redirects to `/billing?checkout=paid\|card_saved\|declined\|canceled\|expired` |
| `POST /billing/plan` · `POST /billing/cancel` · `POST /billing/resume` | Downgrade at renewal (Free right away from a trial / past due), cancel at period end, undo the cancel |
| `GET /billing/invoices` · `GET /billing/invoices/:id` | Invoices with lines, card, status and failure reason |
| `GET /billing/statements?month=&markupPct=` · `GET /billing/statements.csv` | AI cost per client per month with videos and posts, a markup for rebilling, CSV |

- **Plans:** Free / Starter / Creator / Agency / Enterprise (`packages/shared/src/billing.ts`). New workspaces get a 14-day Agency trial.
- **Payments are simulated** (`BILLING_SIMULATE`, on by default except in production) unless Razorpay keys are set (see "Real payments: Razorpay" below): card •••• 4242 is charged and card •••• 0002 is declined. A provider implements `PaymentsProvider` (`modules/billing/internal/payments.ts`).
- **Renewals:** the worker renews every `BILLING_TICK_MS`. Each period is invoiced once, missed periods are caught up, and the next invoice = the next period's plan + the ending period's overage. A decline makes the workspace past due and raises an alert (runbook §6.10). Limits are alerted, never enforced.

Browser test: `cd apps/web && node e2e/billing.mjs`.

## GA: go-live readiness, UAT, compliance, production

| Endpoint | Purpose |
|---|---|
| `GET /launch` | The go-live checklist (25 items: automatic checks + signed-off items), UAT summary, running version (admin) |
| `PUT /launch/items/:key` `{status, note}` | Sign off a manual item (`done` needs a note, `waived` a reason of 10+ characters; `open` reopens it and withdraws the decision) |
| `POST /launch/decision` `{note}` · `DELETE /launch/decision` | The Business Owner's go-live decision: refused (409, with the blocking keys) while anything required blocks |
| `GET/PUT /projects/:id/uat-feedback` | UAT answers per video: usable without edits, minutes, approval clear, errors (one per person, replaced on re-answer) |
| `POST /platforms/meta/data-deletion` · `GET /data-deletion/:code` | Meta's data deletion callback (signed with `META_APP_SECRET`) and the public status by confirmation code |
| `GET /health/version` | Version, commit (`GIT_SHA`), environment, start time |

- **AI-content label (NFR-CMP-04):** every post has `aiDisclosure` (on by default). The platform adapter receives `synthetic`, which maps to YouTube's "altered or synthetic content" and Meta's "AI info".
- **Public pages:** `/privacy`, `/terms` and `/data-deletion` are drafts for counsel review, linked from the login page and the review portal.
- **Production:** `docker-compose.prod.yml` + `.env.production.example`; images are built from `apps/backend/Dockerfile` and `apps/web/Dockerfile`. HTTPS goes through a Cloudflare Tunnel and no ports are exposed. The backend refuses to start in production with weak or default secrets, plain HTTP, internal approval or simulated providers (`src/platform/production.ts`). Deploy and rollback: docs/15 §3.

Browser test: `cd apps/web && node e2e/launch.mjs`.

## SaaS Phase C: plan enforcement (soft block) and per-tenant fairness

- **Limits** per plan (`packages/shared/src/billing.ts`): videos per period, clients, social accounts, team seats (members + pending invites), and runs at once. A super admin can override any of them per workspace (`Workspace.limitOverrides`, shape `LimitOverrides`: missing key = plan, number = limit, `null` = unlimited).
- **Soft block:** `EntitlementsService.assert()` (billing module, light entry `billing/public/entitlements`) runs before new work: starting a run (a project already counted this period is free to re-run), creating a client, connecting a *new* social account (a reconnect is free), and inviting (re-inviting an email is free). At 100% it answers **402 `PLAN_LIMIT`** with `{resource, used, limit, plan, upgradeTo}`, and the web upgrade dialog opens. Work already queued or running is never stopped.
- **Past due:** 7 days after the first unpaid invoice, new runs answer 402 with `resource: "past_due"`.
- **Fairness:** the orchestration worker lets at most `maxConcurrentRuns` runs of one workspace execute steps at once (Free 1, Starter 2, Creator 3, Agency 5, Enterprise 10). Extra runs wait (re-delayed every `FAIR_DELAY_MS`, without using a retry attempt), and other tenants are not slowed.
- `GET /billing/limits` returns the effective limits and current use. Billing → Plan and payment shows them, including seats and runs at once.

Tests: `test/phase11-entitlements.spec.ts`.

## Onboarding and lifecycle emails

- **Get started** (dashboard, owners and admins): a checklist computed from real data. The steps are verify email, client, brand kit, social account, first automation and first video; inviting a teammate and choosing a plan are optional. `GET /onboarding`; `PUT /onboarding/dismissed` hides or restores it.
- **Lifecycle emails** (worker, every `LIFECYCLE_TICK_MS`), sent to verified, active owners or admins of active workspaces:
  - welcome;
  - a nudge after 3 days with no run;
  - trial ending in 3 days without a card;
  - payment reminders on days 0, 3 and 6 before the 7-day block;
  - a weekly digest after Monday 08:00 UTC.
- Each email is claimed in `lifecycle_emails` (unique key) before it is sent, so it is never sent twice. Email goes through Resend, or is simulated and listed in Ops → Messages.
- The digest can be switched off and previewed in Settings → Notifications (`weeklyDigest`; `GET /lifecycle/digest-preview`).

Tests: `test/phase13-lifecycle.spec.ts`; browser `node e2e/onboarding.mjs`.

## Real payments: Razorpay (pay by link)

- **Provider:** `modules/billing/internal/razorpay.ts` implements `PaymentsProvider` with Razorpay **Payment Links** (plain REST, no SDK). Setting `RAZORPAY_KEY_ID` + `RAZORPAY_KEY_SECRET` switches billing from simulated to Razorpay; leave them empty to stay simulated.
- **Checkout:** `POST /billing/checkout` creates a payment link for the plan price, or for the total of the unpaid invoices (`{mode:'card'}`), and returns Razorpay's hosted page. The customer pays by card, UPI or netbanking. The link expires after 24 hours.
- **Confirmation, two ways, applied once:**
  1. The browser comes back to `GET /billing/checkout/return`. The `razorpay_signature` (HMAC-SHA256 of `link_id|reference_id|status|payment_id` with the key secret) and the reference are checked.
  2. Razorpay calls `POST /billing/webhooks/razorpay` (public; `X-Razorpay-Signature` = HMAC-SHA256 of the raw body with the webhook secret). Event `payment_link.paid`.
  Whichever arrives first applies the payment; the other finds it already done. A paid amount that differs from the quote is not applied and is audited as `billing.amount_mismatch`.
- **Renewals:** Razorpay keeps no card on file here, so a renewal creates an **open invoice** ("Awaiting payment by link"), the subscription goes past due, and the Billing banner and the payment reminder emails say "Pay now". Paying the link marks every unpaid invoice paid. Automatic card or UPI mandates are out of scope (ADR-012).
- **Currency:** plans are priced in USD. With `RAZORPAY_CURRENCY=INR` the link is in rupees at `RAZORPAY_FX_INR_PER_USD`; invoices stay in USD.
- **Going live:**
  1. Create test keys in the Razorpay Dashboard and set the three `RAZORPAY_*` secrets and the FX rate.
  2. Add a webhook to `https://<api host>/api/v1/billing/webhooks/razorpay` for `payment_link.paid`.
  3. Pay a link with a Razorpay test card or UPI ID, then switch to live keys after KYC.

Tests: `test/razorpay.spec.ts` runs against a local fake of the Payment Links API (signed returns, a forged signature, the webhook, replays, an amount mismatch, renewals by link).

## Real Claude (Anthropic) for text and Motion HTML

- **Adapter:** `modules/ai-gateway/internal/claude.ts` uses the official `@anthropic-ai/sdk` (pinned 1.8.0) for `claude-haiku-5-5`, `claude-sonnet-5-5` and `claude-opus-5-5`. It serves the content steps (niche, research, script, storyboard, scene edits) and Motion HTML through the gateway's new text path.
- **Request behaviour:** it streams and collects the result with `finalMessage()`. Adaptive thinking stays on (the 5.5 default), with 8K tokens of room on top of each prompt's output budget. The versioned system prompt is marked cacheable. ```json fences or surrounding prose are stripped before the step validates the JSON (with one repair attempt).
- **Billing:** from real usage, with cache writes counted at 1.25× and reads at 0.1× of the input price. Prices are in `packages/shared/src/ai.ts` (Haiku 5.5 $0.10/$0.50, Sonnet 5.5 $2/$10, Opus 5.5 $4/$20 per million tokens).
- **Errors:**
  - 401/403 → AuthError;
  - 429 → QuotaError (Retry-After);
  - 5xx, overloaded or network → TransientError;
  - other 4xx → PermanentError;
  - refusal or cut-off → BadOutputError, and the gateway tries the next provider.
- **Going live:**
  1. Add a key with credits in AI Model Settings and press "Test key" (one `models.list` call).
  2. Put Claude in the text route.
  3. Set `AI_SIMULATE=false`.
  Providers without a live adapter are skipped in live mode, never silently simulated.

Tests: `test/claude-adapter.spec.ts`, which runs the real SDK against a local fake of the Messages API (`test/fake-anthropic.ts`), including an end-to-end call through the app with `AI_SIMULATE=false`.

## Ask CreatorFlow: in-app assistant and support (Phase F5)

- **Where:** an "Ask CreatorFlow" button on every signed-in page opens a side panel. Pages pass context: "Ask why" on a failed run, on the past-due billing banner and in the plan-limit dialog.
- **Engines:**
  - **Claude Haiku 5.5** (`modules/assistant/internal/claude-engine.ts`) runs when `ASSISTANT_ANTHROPIC_API_KEY` is set. It is the platform's own key, not the workspace's AI keys, and is not counted in workspace budgets.
  - It answers through read-only tools scoped to the caller's workspace: `workspace_overview`, `list_runs`, `get_run`, `get_billing`, `get_limits`, `list_social_accounts`, `list_post_problems` and `search_help` (17 help articles written from the real UI labels).
  - Without a key, or when Claude fails, the **built-in troubleshooter** (`guide.ts`) answers from the same tools, and the answer says so.
- **Actions:**
  - The model can only *propose* an action: `retry_step`, `resume_run`, `pay_invoice`, `open` (an in-app page) or a support ticket.
  - The server re-checks each one against the workspace, the run's and step's state, and the user's role, and drops it if it fails.
  - The panel runs an action only after the user presses **Confirm**, through the normal API, so the usual permissions, CSRF and audit apply.
- **Limits:** questions per workspace per UTC day: Free 10, Starter 50, Creator 100, Agency 200, Enterprise 500. Over the limit returns `429 RATE_LIMITED` with `resetsAt`. The last 10 turns are sent back as plain text.
- **Support:**
  - "Send to support" creates a ticket with the conversation; there is one open ticket per conversation.
  - Platform staff answer in **Admin Panel → Support** (transcript, reply, Resolve/Reopen). The user sees the reply under "Your requests".
  - Both steps are audited (`support.ticket_created`, `support.ticket_updated`).
- **Going live:** fund the Anthropic account, set `ASSISTANT_ANTHROPIC_API_KEY` (and optionally `ASSISTANT_MODEL`, default `claude-haiku-5-5`), then restart the backend. The panel header changes from "Built-in troubleshooter" to "AI assistant".

Tests:
- `test/assistant.spec.ts` (11): guide answers, isolation, roles, the daily cap, tickets, and the Claude tool loop against `test/fake-anthropic.ts`. That includes dropping a forged action and an outside link, and falling back on a 529.
- `e2e/assistant.mjs` (11 browser steps).
- `e2e/a11y.mjs` scans the open panel in both themes.
