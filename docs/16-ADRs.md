# 16 · Architecture Decision Records (ADRs)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Architecture decision records |
| Version | 1.0 |
| Date | 2026-11-25 |
| Owner | Tech Lead |

Each ADR records the context, the decision, the alternatives considered and the consequences. Changing a decision means a new ADR that supersedes the old one.

---

## ADR-001: Modular monolith, not microservices

- **Status:** Accepted
- **Context:**
  - The team is small.
  - The first deployment is a single laptop.
  - The domain has clear sub-areas (content, orchestration, AI, media, review, publishing), but they share data and transactions heavily. For example, a state change and its follow-up job must commit together.
- **Decision:**
  - One NestJS backend with strict module boundaries. Each module has a `public` interface, owns its own tables, and talks to other modules through domain events and the outbox.
  - The backend is one codebase and one image, run by role (`api` / `worker` / `all`).
- **Alternatives:**
  - **Microservices:** independent scaling, but much more ops work (service discovery, distributed transactions, many deployables). Rejected for v1.
  - **Single Next.js app with no separate backend:** simplest, but it mixes long-running jobs with the web tier and conflicts with the requested Next.js + NestJS stack.
- **Consequences:**
  - Simple deploys and transactions.
  - Boundaries must be enforced by lint.
  - Modules can be extracted later if one needs independent scaling.

## ADR-002: Next.js frontend + NestJS backend

- **Status:** Accepted
- **Context:**
  - The master brief named Next.js and NestJS.
  - The UI is rich and interactive (canvas, players, live updates).
  - The backend needs DI, guards, gateways and queue processors.
- **Decision:**
  - The frontend is Next.js (TypeScript, Tailwind, TanStack Query, Socket.IO client).
  - The backend is NestJS with Prisma.
  - Zod schemas are shared through `packages/shared`.
- **Alternatives:** Remix, or a SvelteKit frontend; Express or Fastify without a framework. Rejected for consistency with the brief and NestJS's built-in module system.
- **Consequences:**
  - The stack is TypeScript end to end.
  - There are two deployables (web, backend), which is acceptable.

## ADR-003: Postgres as source of truth; Redis + BullMQ for work; transactional outbox

- **Status:** Accepted
- **Context:**
  - Pipeline steps are long-running and must survive crashes.
  - Jobs need retries, scheduling, rate limiting and per-queue concurrency.
  - State and jobs must never disagree.
- **Decision:**
  - PostgreSQL holds all data and every run and step state.
  - Redis + BullMQ deliver the work (queues, Flows, schedulers, limiters, stalled-job recovery) and also handle pub/sub for live updates.
  - A **transactional outbox** connects the two. The relay uses `jobId = outbox id`, so adding the same job twice has no effect.
  - A **reconciler** rebuilds the queues if Redis data is lost.
- **Alternatives:**
  - **A Postgres-only queue (pg-boss):** fewer moving parts, but weaker for rate limiting, Flows, a dashboard and pub/sub. Not chosen, at the team's request for Redis/BullMQ.
  - **Temporal:** excellent durability, but heavy to run on a laptop.
  - **Redis as source of truth:** risks data loss.
- **Consequences:**
  - Robust and observable (Bull Board).
  - Needs the outbox and reconciler code.
  - Redis must run with AOF and `noeviction`.

## ADR-004: Provider Router with Local / Cloud Free / Cloud Paid modes

- **Status:** Accepted
- **Context:**
  - The main business constraint is cost.
  - Free compute exists (the laptop GPU and free tiers) but is unreliable.
  - Users want a toggle between local and cloud.
- **Decision:**
  - Each capability (text, image, speech, video, transcribe, motion_html) has a mode and an ordered provider list.
  - A router picks the first provider that the mode allows, that is healthy (circuit closed, local worker alive), that has quota left, and that fits the budget reservation.
  - One adapter per provider. Prices and limits come from config.
- **Alternatives:**
  - **Hard-code one provider per step:** cheap to build, but means lock-in and outages.
  - **A third-party LLM gateway:** covers text only, not image, voice or video, and adds a dependency.
- **Consequences:**
  - Vendor-independent and cost-controlled.
  - Every adapter needs contract tests and error classification.

## ADR-005: Motion mode — AI writes animated HTML, we render it to MP4

- **Status:** Accepted
- **Context:**
  - Claude models produce text only and cannot output video.
  - Animated text, numbers and charts suit facts, finance and education content, and can be made very cheaply as HTML.
  - Users want to preview the result and download it as both HTML and MP4.
- **Decision:**
  - A writer model (default Claude Sonnet 5.5; selectable) produces a **self-contained HTML file** that follows a contract: one timeline, `window.__cf.seek(t)`, deterministic, no network.
  - Playwright renders it frame by frame. FFmpeg encodes it and mixes in the audio.
  - Validation plus one repair attempt.
  - The preview runs in a sandbox on a separate origin.
- **Alternatives:**
  - **Remotion (React video):** strong, but the model would have to write React components plus a build step, which is more fragile.
  - **Real-time screen recording:** not deterministic.
  - **Only image/video models:** cost more for text-heavy content.
- **Consequences:**
  - Motion videos cost about $0.02–0.05.
  - The renderer is deterministic and resumable.
  - The model-written code is untrusted and must be sandboxed (see [11-Security-Privacy](11-Security-Privacy.md) §3.5).

## ADR-006: Publishing with intent → confirm and reconciliation

- **Status:** Accepted
- **Context:**
  - Social APIs don't support idempotency keys.
  - A crash between "the platform accepted the post" and "our DB recorded it" could lead to a duplicate post, which is a brand incident.
- **Decision:**
  1. Insert a `publish_attempts` row with a unique key (version + platform + account) **before** calling the platform.
  2. Save every platform handle immediately: the resumable upload URI, video ID or container ID.
  3. On recovery, query the platform with the stored handle before taking any action.
  4. A partial unique index allows only one `published` row.
  5. Approvals are bound to the media SHA-256 and re-checked right before upload.
- **Alternatives:** "retry and hope", or manual publishing only. Both rejected.
- **Consequences:**
  - Exactly-once publishing in practice.
  - The reconciliation logic needs to be written per platform.

## ADR-007: Object storage — MinIO locally, Cloudflare R2 when hosted

- **Status:** Accepted
- **Context:**
  - Media files are large.
  - Egress costs matter when clients stream reviews.
  - We need the same code locally and when hosted.
- **Decision:**
  - Use the S3 API everywhere: MinIO in Docker Compose, and Cloudflare R2 for backups now and as primary storage when hosted.
  - Keys are content-addressed (`sha256/…`) and versions are immutable.
- **Alternatives:** local filesystem only (no backups, no hosting path); AWS S3 (egress costs).
- **Consequences:**
  - The same storage interface everywhere.
  - Backups by `rclone`.
  - No egress fees on R2.

## ADR-008: Human gates limited to niche selection, client approval and budget

- **Status:** Accepted
- **Context:** The POC showed that more gates slow production. Fewer gates risk brand mistakes.
- **Decision:**
  - There are exactly three gates: niche selection, client approval and budget reached.
  - Everything else runs automatically, with Retry, Regenerate and Skip available.
  - Turning Publish on always turns Approval on.
- **Consequences:**
  - Fast runs.
  - Clients are always in control of what goes live.

## ADR-009: Scalability strategy — scale processes, not services

- **Status:** Accepted (2026-11-25). Builds on ADR-001 and ADR-003.
- **Context:**
  - The product must grow from one agency laptop to many clients and many videos per day.
  - Load comes mostly from **background work** (AI calls, rendering, uploads), not from web requests.
  - The team is small, so operational complexity has a high cost.
- **Decision:**
  1. **One repo, one backend image, many processes.** Scale by running more copies of the same image with different roles and queues, not by splitting into microservices.
  2. **Stateless API.** No sessions, files or in-memory state on the API node. State lives only in Postgres, Redis or object storage, so the API scales horizontally behind a load balancer.
  3. **All heavy work goes through queues.** Never do AI, render or upload work inside an HTTP request. Workers subscribe to specific queues and scale per queue (render, ai-cloud, ai-local, publish, analytics).
  4. **Autoscale workers on queue depth and age,** not on CPU.
  5. **Safe concurrency by design.** Idempotent jobs, conditional state updates, the outbox and the reconciler (ADR-003) let any number of workers run in parallel without duplicates.
  6. **Multi-tenant from day 1.** `workspace_id` on every tenant table and index; per-workspace rate limits, budgets and queue fairness (BullMQ groups), so one client can't starve the others.
  7. **Data tier growth path:** managed Postgres with PITR → read replicas for analytics and dashboards → time-partitioned big tables (`step_events`, `analytics_snapshots`, `audit_logs`). Redis: managed instance → separate instances for queues and cache if needed.
  8. **Media goes on object storage** (S3 API; Cloudflare R2 when hosted), with content-addressed immutable keys and signed URLs. No media on app disks.
  9. **Observability before scaling:** Pino logs, OpenTelemetry traces and metrics (queue depth, job latency, provider errors, cost per video). Scale only what the metrics show is the bottleneck.
  10. **Same container everywhere,** configured by environment variables (laptop → Docker Compose → PaaS/ECS/Kubernetes).
- **Growth stages:**

  | Stage | Shape |
  |---|---|
  | v1 (pilot) | Laptop, Docker Compose, `ROLE=all` |
  | Hosted | Managed Postgres + Redis + R2; API ×2, workers by queue; laptop or GPU box as an `ai-local` worker |
  | Growth | Container orchestrator with autoscaling per queue; read replicas; partitioned tables; more GPU workers |
  | Extraction (only if measured need) | Move one module out behind its existing `public/` interface and events. Likely first candidate: **media/render** |

- **Extraction triggers** (any one, backed by metrics): a module needs a different runtime or hardware; it needs its own release cadence or team; its load pattern harms others even after queue isolation.
- **Alternatives:**
  - **Microservices from the start:** independent scaling, but distributed transactions, more deployables, network failure modes and much more ops work for a small team. Rejected.
  - **Scale the monolith only vertically:** simple, but it caps throughput and creates a single point of failure. Rejected.
  - **Serverless functions per step:** good elasticity, but long render/AI jobs, GPU access and timeouts fit poorly. Rejected for core steps; may be used for edge tasks later.
- **Consequences:**
  - Simple operations now, with a clear path to high scale.
  - Boundary lint, stateless API and tenant scoping must be enforced in code review and CI from Phase 1.
  - Load tests (NFRD performance targets) must include queue-depth autoscaling scenarios before GA.

---

## ADR-010: Multi-tenant SaaS — self sign-up, many workspaces per person, a platform Admin Panel

- **Status:** Accepted (2026-11-27). Supersedes BRD §6.2 "no public sign-up" and the single-agency scope; builds on ADR-009 point 6.
- **Context:**
  - The owner wants many customers to sign up and run their own workflows, and an admin panel to view, track and manage all of them.
  - The data layer was already tenant-scoped (`workspace_id` on every table, 404 across workspaces). Identity was not: one workspace per login, no owner role, global deactivation, and machine-wide ops data visible to every workspace admin.
- **Decision:**
  1. **Two kinds of role.** Each workspace member has a role, `owner > admin > editor`. The guard compares rank, so `@Roles('admin')` also lets owners in. Separately, the user has a **platform role**, `none / support / superadmin`, for CreatorFlow staff. The two never mix: platform routes (`/platform/*`, `@PlatformAdmin`) ignore workspace roles, and tenant routes ignore platform roles.
  2. **One login, many workspaces.** The session points at one workspace and can be switched, which rotates its CSRF token. Deactivation applies to one membership; `users.deactivated_at` is a platform ban only.
  3. **Onboarding:**
     - Self sign-up creates the owner, the workspace and the trial. The email must be verified before runs, invites or social connections.
     - Alternatively, a super admin creates the workspace in the Admin Panel and sends an owner invite.
     - Invites are 72-hour, single-use links. Only token hashes are stored, and outbox bodies are redacted.
  4. **Admin Panel** (`modules/platform-admin`, web `/admin`):
     - It is the **only** code that reads across tenants on purpose.
     - Support staff can read; only a super admin can change anything.
     - Every change made to a workspace is written to **that workspace's** audit log as actor `platform`, so customers can see what staff did.
  5. **Support view instead of full impersonation.** It is a new read-only session lasting 30 minutes that never slides, with a required reason that the customer can see. The admin's own session is parked in an HttpOnly cookie and restored when the view ends.
  6. **TOTP for platform staff.** Implemented with `node:crypto` (RFC 6238), with the secret encrypted using AES-GCM. A session must be verified within the last 12 hours. It is required in production and optional elsewhere (`PLATFORM_TOTP`). An IP allowlist is optional (`PLATFORM_ADMIN_IPS`).
  7. **Installation-wide data is for platform staff only:** backups, restore drills, system alerts and Bull Board.
  8. **Suspension** blocks a workspace (`WORKSPACE_SUSPENDED`), signs everyone out and pauses publishing, but keeps the data. **Deletion** is soft and can be reversed within 30 days.
  9. **Plan limits** are a soft block (Phase C, `EntitlementsService`): new work at 100% gets 402 `PLAN_LIMIT`, running work is never stopped, and super-admin `limitOverrides` take precedence.
- **Alternatives:**
  - **Organisation level above workspaces:** not needed yet. Agencies already use one workspace with many clients. Rejected for now.
  - **Postgres row-level security:** defence in depth, but every query and worker would need a session variable. Deferred. Isolation is enforced by repositories and covered by the cross-workspace tests.
  - **Full impersonation (acting as the customer):** too dangerous and hard to audit. Rejected in favour of a read-only support view.
- **Consequences:**
  - Customers can serve themselves, and the operator can see and manage everything from one place.
  - New tenant routes must keep scoping by `workspace_id`. Platform routes must stay inside `platform-admin`.
  - Purging deleted workspaces after 30 days is still to do (retention job).

## ADR-011: Plan enforcement as a soft block, and per-tenant run fairness

- **Status:** Accepted (2026-11-27). Supersedes BRD §6.2 "plan enforcement out of v1" for multi-tenant use; builds on ADR-009 and ADR-010.
- **Context:**
  - With self sign-up (ADR-010), plans must mean something. The owner confirmed a soft block: new work stops at 100%, running work never does, and the super admin can override.
  - All tenants share the same `orchestration` and `ai-cloud` queues, so one busy tenant could starve the others (ADR-009).
- **Decision:**
  1. **Entitlements are checked when new work is created.** `EntitlementsService.assert()` covers four kinds of new work: a run that would add a new video this period, a client, a new social account connection, and an invite (a seat counts members plus pending invites).
     - At 100% it returns `402 PLAN_LIMIT` with `{resource, used, limit, plan, upgradeTo}`.
     - Nothing is checked or cancelled mid-flight.
     - Re-running a project already counted this period, reconnecting an existing account and re-inviting the same email are free.
  2. **Limits are the plan merged with `Workspace.limitOverrides`.** These are super-admin overrides, validated by `LimitOverrides`: a missing key means the plan's limit, a number replaces it, and `null` means unlimited. The service depends only on Prisma and is exposed through `billing/public/entitlements`, so callers in auth, workspace, publishing and orchestration create no import cycles.
  3. **Past due:** a subscription unpaid for 7 days after its first unpaid invoice refuses new runs (`resource: "past_due"`).
  4. **Overage only applies to work already in flight.** A video finished past the limit because its run started before the limit was hit is billed at the plan's overage price at renewal. New work at the limit is blocked instead.
  5. **Fairness:** before a worker claims a step, it counts the workspace's runs that have a running step. If the step's own run is not among them and the count has reached the plan's `maxConcurrentRuns`, the job is re-delayed (`FAIR_DELAY_MS` plus jitter, no retry attempt used). A short Redis lock per workspace serialises check and claim. Runs that are already executing always continue.
- **Alternatives considered:**
  - **Hard enforcement inside running pipelines:** it would break work clients are waiting for. Rejected.
  - **Separate queues per tenant:** an unbounded number of queues and workers. Rejected in favour of the per-workspace cap on shared queues.
  - **Billing all overage without blocking:** the owner chose a soft block.
- **Consequences:**
  - The web app needs only one handler: the upgrade dialog on 402 `PLAN_LIMIT`.
  - Billing shows effective limits (`GET /billing/limits`).
  - A capped tenant's extra runs wait in the queue rather than failing.
  - The cap is cached for 30 seconds per worker, so a super-admin change takes effect within 30 seconds.

## ADR-012: Razorpay Payment Links for real payments; renewals paid by link

- **Status:** Accepted (2026-11-27). The owner chose Razorpay over Stripe.
- **Context:**
  - Billing ran on simulated payments behind a `PaymentsProvider` interface.
  - Customers are mostly in India, where cards, UPI and netbanking all matter.
  - Charging a saved card automatically in India needs an RBI e-mandate (registration, pre-debit notices, limits): a project of its own.
- **Decision:**
  - Use Razorpay **Payment Links** through plain REST (no SDK): one hosted page per checkout, every Indian payment method.
  - A payment counts only after a signature check: the browser return (key secret) or the `payment_link.paid` webhook (webhook secret). It is applied once, keyed by the checkout token.
  - Renewals are **pay by link**: an open invoice, past due, a banner and reminder emails with "Pay now". Work continues during the 7-day grace period (ADR-011).
  - Prices stay in USD. INR links use a configured FX rate.
- **Alternatives:**
  - **Stripe:** weaker UPI support and harder Indian onboarding. Not chosen by the owner.
  - **Razorpay Subscriptions / e-mandates:** true auto-renewal, but mandate registration and pre-debit notices are a project of their own. Deferred.
  - **Razorpay Checkout (embedded JS):** needs the order flow inside our page. The hosted link fits the existing redirect checkout.
- **Consequences:**
  - No card details ever reach CreatorFlow, which keeps PCI scope minimal.
  - Customers pay each renewal by hand; an unpaid renewal shows up as past due.
  - The webhook needs the raw request body (`rawBody: true` in Nest).

## ADR-013: Multi-video projects with a posting schedule; team approval; client decides late posts

- **Status:** Accepted (2026-11-27). Decided by the owner (P0 of docs/23-Multi-Video-Projects-Plan.md).
- **Context:**
  - One Project produced one video. Agencies run a client stream of 3–4 videos a day per project.
  - Approving every video through the client does not scale to that volume.
- **Decision:**
  - A Project holds many **Videos** and one **PostingSchedule** (time slots × weekdays × platforms). A planner creates and runs videos ahead of each slot and books posts at the slot time.
  - **Approval:** a team member can approve a video inside the app; this is the default for scheduled videos. Client review stays available, per schedule.
  - **Auto-approve:** allowed, behind an on/off toggle (per schedule, off by default). It never approves a video whose QC is `warn` or `fail`.
  - **Late videos:** when a video is still not approved at its slot, it is not dropped. The client (review link) and the team (app) get the choice **Post late** or **Skip**; with no answer, an approved late video posts late.
  - **Billing:** every video counts as one video against the plan limit (entitlements count `video_id`).
  - **Ideas stay on topic:** niche, research and ideas are generated only for the project's topic (title + brief + brand kit), scored for relevance and de-duplicated against the project's videos.
  - **Charging:** per video. A plan gives a monthly allowance (e.g. 120); the user spreads it as they like. One video counts once however many platforms it goes to; overage per video above the allowance.
  - **Daily cap, per client:** at most 6 videos published per client per day. Each plan sets its own cap (`videosPerClientPerDay`), and no plan or override can go above 6. There is no workspace-wide daily cap.
  - **YouTube quota (app-wide):** get the Google API audit + quota increase; meter units in a ledger with a fair queue across workspaces; later let Agency/Enterprise bring their own Google project. Never spread uploads across several CreatorFlow Google projects (against Google's terms).
- **Alternatives:**
  - **Campaign above Project** (Project stays one video): smaller change, but not the model the owner wants.
  - **Client approval on every video:** too slow at 4/day.
  - **Auto-skip late videos:** loses paid-for work; the client should decide.
- **Consequences:**
  - The schema refactor of docs/23 §3 (migration 0025): `video_id` on runs, outputs, approvals and posts.
  - A monthly allowance can't be spent in one day: 120 videos need at least 20 days at 6/day.
  - An agency with 10 clients can post up to 60 videos a day, far above YouTube's default app-wide quota (~6 uploads/day), so the audit and quota increase are a launch blocker for scheduled streams.
