# 29 — Scale and Extensibility Plan: from a working pilot to a platform (Plan)

Status: **Stage 1 built on 2026-12-08** (B1–B13; B11 config only, container recreate is the owner's step). **Stage 2 in progress:** scheduler, indexes, pruning, worker shutdown, execution lanes, metrics and bounded reads (paged /posts, lean run detail, single-membership session lookup) and the encryption keyring with `keys:rotate` and a separate backup key done; editor AI actions moved off the API onto a worker `interactive` lane. Tenant guard done (`prisma.tenant(ws)` confines every tenant-model query and write to one workspace; a check-boundaries ratchet stops new unscoped controller queries). W3C trace context done (one trace id from the request through the outbox, every step and task job and the provider call logs; span export waits for the OpenTelemetry collector choice). **Stage 4 in progress:** API keys, MCP server v2 (read tools plus estimate, create_project and start_run) and signed outbound webhooks done; MCP review and scheduling tools (approved versions only, review links never returned to apps) done; OAuth 2.1 (CIMD + DCR, PKCE, rotating refresh tokens, consent bound to a workspace) done. Policy layer done (one closed action table with role, effect and key access; `@Act` on every key-open route, asserted by the guard; approve, QC override and fact override refused for keys, apps, agents and jobs, also inside the services); MCP tools and assistant tools projected from it. Skill Registry first step done (the 5 pipeline prompts and the fact check are versioned skills with evals and golden outputs, exported as open Agent Skills SKILL.md folders; runs pin skill versions and outputs record an input digest). Capability Registry router side done (one fit check for licence, language, vision and character references; a platform-wide circuit breaker for vendor outages). MCP v3 done (start_run as an MCP task backed by the run, tasks/get and tasks/result, choose_niche, idempotencyKey on every write tool). Skill dispatch done (StepHandlerRegistry replaces the handles() chain; context providers enforce each skill’s declared context and record what a step used). Application services done for the main surfaces (ProjectsService, VideosService, ClientsService and AiSettingsService assert the policy themselves, controllers are thin; RunsService and ContentService exported). Capability Registry done (a per-workspace AI settings cache with a Redis generation counter replaces about 15 Postgres reads per provider call). The audit trail records the key or app an action came through. **Stage 5 in progress:** learning loop part 1 done (frozen 72 h / 7 d / 30 d outcomes scored against each account's baseline, video and post features, versioned client playbooks with shrunken effects and Thompson-sampled hook suggestions that steer the script step); content intelligence part 1 done (SSRF-safe feed and page fetching with robots.txt, SimHash dedupe, full-text chunks, ranked and cited opportunities; pgvector waits for an image change); content intelligence part 2 done (research grounded on the client’s own sources with citation checks, per-claim fact check of every script with verified quotes, and a `fact_review` gate with an audited override); YouTube channel sources and uploaded documents (kept, never pruned, cited as upload://) done, so the Stage 5 exit source mix (RSS + uploads + YouTube) is in place. Richer platform metrics done (metric definitions m2: YouTube Analytics with yt-analytics.readonly, Instagram skip rate and saves, Facebook watch time; hook hold, completion, saves and follows enter the score when the baseline has them). The insight-summariser skill writes the playbook prose (numbers only from SQL, checked). **Stage 6 in progress:** scene-attributed QC (a vision judge blames scenes; true-peak gate) and automatic regeneration of only the failing scenes (2 tries, then the QC gate) done (V7 vision + V8). Native aspect ratios done (V9: a project is 9:16, 16:9 or 1:1 end to end, from image prompts, stock search and Motion layout to caption placement and QC; the reframed copies are marked as non-masters). Render reliability done (V1: Chromium recycled every N pages, the work dir swept on a timer by every render process, a `split-render` render-only worker in the production compose file). Streaming media done (V12: edit, reframe and QC go storage → disk → FFmpeg → storage, never holding a video in memory; optional NVENC/QSV with an x264 fallback). Benchmark harness built (V3, `pnpm --filter @cf/backend bench`, own database). Scene asset library done (V6: a client's characters, settings and props with description, reference picture, seed and licence; storyboards tag scenes by name and the image step keeps them consistent). Motion template registry done (V10: versioned brand tokens plus allowed presets, a `/templates` studio with live preview, a project picker; Motion scenes record the template version). Motion segments as shared work done (V2: checkpoints in the bucket, Redis leases, `motion.help` jobs on the render lane; behind MOTION_SEGMENT_JOBS). ComfyUI adapter done (V5: versioned templates with named inputs and required models; FLUX.1-schnell via COMFYUI_URL, GPU on the ComfyUI box). Voice scaling done (V13: VOICE_WORKERS threads, cloud voice tried first when the local queue backs up, models baked into the image). V4 (a commercial image vendor with references) and V11 (Remotion) wait for owner decisions. **Stage 7 exit criteria met** (load test at the 10k shape, partition swap drill, read replica serving analytics; converting production and running a real replica are owner steps): monthly partitions for step_events, audit_logs and analytics_snapshots by swap (`pnpm --filter @cf/backend partitions`; a swap drill, future months topped up, whole months dropped by retention; switching production waits for the owner), an analytics read replica (`DATABASE_READ_URL`, lag-checked, falls back to the primary), KEDA autoscaling per lane on queue age (`ops/k8s`), and extension contracts v1 (docs/31). Benchmark run on the reference desktop (docs/benchmarks/2026-12-08). **Load test at the 10k-videos-a-month shape passed** (`load:scale10k`: a month of data, 1 M step events, partitioned; 120 runs in 15 min, 11× the busiest hour; all reached the gate, p95 25 s; API reads p95 108 ms; report `apps/backend/load/SCALE10K.md`). **Stage 2 observability:** Prometheus recording rules and alerts and a Grafana dashboard in `ops/observability` (compose profile `observability`). **Stage 2 exit criteria met** (NFR-PERF-08 green with per-lane workers, no AI calls in HTTP requests, CH-15 green, metrics dashboard). **Left, all needing the owner:** Track X reviews and Stage 3 live runs; Stage 4 exit with a real Claude client; Stage 6 character match across 8 scenes (needs V4 references or a ComfyUI GPU box); V11 Remotion; pgvector (a Postgres image change). See the Progress Log.

| Field | Value |
|---|---|
| Inputs | An external architecture review (pasted by the owner, 2026-12-06); a code-level audit of this repo (six parallel audits: core engine, video, publishing, platform/security, ecosystem research, platform-API research); the local Postiz clone |
| Scale target | **Growth stage: 1,000 workspaces and 10,000 videos a month**, with no rewrite needed to reach 100,000 a month |
| Builds on | [ADR-001](16-ADRs.md) modular monolith, ADR-003 outbox, ADR-004 provider router, ADR-009 scale processes not services, ADR-010/011 SaaS |
| Migration numbers | Last applied: **0044**. Proposed reservations are in §12. **Confirm them with parallel sessions before using them.** |

How to read this:
- §1 gives the verdict.
- §2 says what is real today.
- §3 lists the bugs to fix first.
- §4–§10 are the designs.
- §11 is the roadmap.
- §12–§15 cover capacity, risks, the things not to do, and the decisions the owner needs to make.

---

## 1. Verdict

**The external review is right about direction, but it underestimates the code and misses the risks.**

| The review said | What the code shows |
|---|---|
| Publishing is only simulated | **Real adapters exist for YouTube, Instagram, Facebook and Threads.** They switch on when credentials exist, but none has run against a real platform. TikTok and LinkedIn are missing. |
| Video needs word-level captions, 3 aspect ratios and per-scene regeneration | **Word-level captions are real** (6 styles, 6 ms drift). **Per-scene regeneration is real.** 1:1 and 16:9 exist, but only as blurred reframes of the 9:16 master. |
| Add MCP | Correct. There is no MCP server, no API keys and no OAuth server. |
| Add Agent Skills | Correct. Prompts are versioned and Zod-validated, but steps are a fixed `if/else` dispatch with no registry. |
| Content intelligence | Correct, and the gap is bigger than stated. Research reads only one YouTube search (one shared key, about 100 calls a day across all tenants). The model can invent citations. There are no embeddings. |
| Learning loop | Correct. Nothing reads analytics back into generation, and **real accounts never get automatic analytics** (bug, §3). |
| 30-day roadmap: integrations → skills/MCP → intelligence → real publishing | **The order is unsafe.** The audit found **verified correctness and security bugs that must come first** (§3). Platform reviews have lead times of weeks, so they must be **submitted now**, not in week 4. |

**What the review missed entirely:**
- **Security.** Behind Docker, rate limits see every user as one IP. System alerts are emailed to every tenant.
- **Scale and correctness bugs:**
  - Plan limits can be bypassed.
  - Background loops run once per replica.
  - Rendering and publishing share one queue lane.
  - There are no metrics.
- **Platform quotas.** Since June 2026, **YouTube allows 100 uploads a day per API project, across all tenants.**
- **Licences:**
  - Postiz, TryPost and Postly are AGPL: we can use their ideas, but not their code (Postly added 2026-12-09, docs/33).
  - Dify cannot be run as a multi-tenant service.
  - FLUX [dev] and the InsightFace weights are **non-commercial**.
  - Remotion needs a paid licence (from $100 a month).

**The principle for everything below:** do not rewrite. Keep the engine, the outbox, the gates and the provider router. Add a **thin extensibility layer** (capabilities, skills, tools, policy, external access) **on top of** the existing services. Then make each lane scale on its own.

---

## 2. What is real today

Key:
- **REAL**: works now.
- **NEEDS-CREDS**: the code is real, but it has only been tested against local fakes.
- **SIM**: simulated.
- **PARTIAL**: partly built.
- **MISSING**: not built.

| Area | Capability | State | Where |
|---|---|---|---|
| Engine | State machine, outbox, reconciler, gates, scene fan-out, budgets, holds, usage ledger | REAL | `orchestration/internal/*`, `ai-gateway/internal/budget.service.ts` |
| Engine | Step dispatch | REAL but hard-coded: an `if/else` over `handles()`, then a `switch`; a fixed linear list of 13 steps | `worker.service.ts:184-191`, `content/internal/processor.service.ts:48-55`, `packages/shared/src/pipeline.ts` |
| AI | Claude, Gemini text and TTS, Groq text and Whisper, Cloudflare FLUX schnell, Replicate Wan, Pexels, Pixabay | NEEDS-CREDS | `ai-gateway/internal/adapters.ts:176-188` |
| AI | Kokoro TTS and Whisper alignment (CPU) | REAL | `engines/voice.worker.ts` |
| AI | Ollama, ComfyUI, fal, Google TTS, ElevenLabs, LTX | MISSING (catalog entries only) | `packages/shared/src/ai.ts` |
| AI | Embeddings, tool use in the gateway | MISSING | — |
| Content | Research sources | PARTIAL: one YouTube search call with a platform-wide key | `content/internal/trends.ts` |
| Content | Citations, fact-checking, RAG | MISSING. Citations come from the model and are not checked. | `processor.service.ts:165` |
| Video | Captions (word-level, 6 animated styles) | REAL | `render/internal/captions.ts` |
| Video | Character consistency | PARTIAL. A reference image is made, but the live image adapter drops it. | `cloudflare.ts:40` |
| Video | Visual QC | PARTIAL: black and frozen frames, technical specs. Nothing checks content. | `production/internal/qc.ts` |
| Video | Audio QC | PARTIAL: LUFS is gated. True peak is not gated, and silence is checked on the mix instead of the voice. | `qc.ts:53-57` |
| Video | Templates | PARTIAL: 8 Motion presets written as JS inside TS strings. No registry. | `production/internal/presets.ts` |
| Publish | YT, IG, FB, Threads: OAuth, upload, status polling, idempotency, scheduling | NEEDS-CREDS | `publishing/internal/*` |
| Publish | Media pre-flight checks, chunked or resumable upload, proactive token refresh, reconnect error class | MISSING | — |
| Publish | TikTok, LinkedIn | MISSING | — |
| Analytics | Snapshots (views, likes, comments, shares) | REAL in simulation; **broken for real accounts** (§3). No watch time, retention, saves or reach. | `analytics/internal/analytics.service.ts:79,117` |
| Approval | Bound to the version and its SHA-256, re-checked before upload | REAL and strong. Gap: the caption, title and schedule are **not** covered by the approval. | `approval/internal/approval.service.ts` |
| Platform | API keys, OAuth server, MCP, outbound webhooks | MISSING | — |
| Platform | Metrics and tracing (OpenTelemetry, Prometheus) | MISSING. There are Pino logs and Sentry. | — |
| Assistant | In-app helper with 10 read-only tools in JSON Schema | REAL. These tools are reusable for MCP. | `assistant/internal/tools.ts` |

---

## 3. Verified bugs and risks to fix first (Stage 1)

Each item was confirmed by reading the code, not taken from an agent report alone.

| # | Problem | Evidence | Fix | Size |
|---|---|---|---|---|
| B1 | **Proxy trust.** In Docker the backend trusts only loopback, so `req.ip` is the web container's IP for every user. Login, signup and review rate limits become platform-wide (one attacker blocks everyone), audit IPs are useless, and `PLATFORM_ADMIN_IPS` cannot work. | `bootstrap.ts:18`; web → backend through the Next rewrite | Trust the Docker or proxy subnet from config; read `CF-Connecting-IP` from Cloudflare; test with a proxied request | S |
| B2 | **Alerts with no workspace go to every tenant.** Disk, backup and queue alerts reach all owners and admins by email, Telegram and live updates, which leaks infrastructure details and sends N× email. | `alerts.service.ts:68,174` | Send platform alerts to platform staff only, using a new `platform_alert_settings` | S |
| B3 | **Real analytics never auto-pull.** `pullOne` only takes "today" for real accounts, while `catchUp` walks only up to "yesterday". | `analytics.service.ts:79,117` | Catch-up takes today's snapshot for real accounts; "Sync now" becomes a job | S |
| B4 | **An Instagram or Threads post that is live can be marked failed.** `status()` returns `externalId:null` for `PUBLISHED`, and `finish(…, null!)` breaks the DB check. | `instagram.ts:90`, `threads.ts:93`, `publisher.service.ts:220` | Look up the media id from the container (or search by tag) before finishing | S |
| B5 | **Any refresh error forces a reconnect.** A network blip or 5xx marks the account `needs_reconnect`, and two refreshes can race. | `accounts.service.ts:349-352` | Classify errors (only `invalid_grant` or revoked means reconnect); per-account refresh lock; re-read before flagging | S |
| B6 | **Plan limits can be bypassed.** The video count uses `media_versions`, which are written only when a render finishes, so N runs started together all pass. Clients, seats and accounts are check-then-insert. | `entitlements.service.ts:79-82`, `runs.service.ts:95` | Reserve a usage row in the run-start transaction, under the subscription row lock | M |
| B7 | **A paid Razorpay checkout can be lost.** The checkout session lives in Redis and is `GETDEL`'d before the transaction; the webhook then answers 200 "expired". | `billing.service.ts:626-640` | Move checkout sessions to Postgres and apply them in the same transaction | S |
| B8 | **FFmpeg runs on untrusted uploads** with no `-protocol_whitelist`, and the MIME type is trusted from the header. | `render/internal/ffmpeg.ts`, `media.controller.ts:74` | `-protocol_whitelist file,pipe`, pin the input format, check magic bytes on upload | S |
| B9 | **Local GPU engines answer with simulated output in live mode.** `availability()` doesn't require a live adapter for the local tier. | `gateway.service.ts:79-83` | Require a live adapter or a health probe for every tier when not simulating | S |
| B10 | **Singleton loops run once per replica.** About 15 `setInterval` loops. Backups (duplicate dumps), the alert scan (create race), analytics and offboarding are not replica-safe. | `grep setInterval` | One scheduler (§4.2) | M |
| B11 | **Exposed services.** Containers have not been recreated with `127.0.0.1` binding and a Redis password. The preview hostname exposes the whole S3 API, including the `backups` bucket. | Progress Log §3; `docker-compose.prod.yml` | Recreate the containers; serve the preview origin from a separate public-read bucket or path, never the backups store | S |
| B12 | **Hidden recovery tag in the public caption.** `cf:<hex>` is appended to captions, and recovery scans only 50 items. | `publisher.service.ts:181-191` | Store the tag in a non-visible field where the platform has one; otherwise keep it but say so in docs; widen the scan by time window | S |
| B13 | **Approval does not cover the post package.** Caption, title, hashtags, visibility and schedule can change after approval. | `posts.service.ts:189-205` | Hash the post package into the approval, or require re-approval when it changes | M |

**Exit criteria for Stage 1:**
- Every row has a regression test.
- The B1 test runs through a real reverse proxy.
- The chaos suite CH-04 to CH-06 runs again; it was skipped in Phase 9.

---

## 4. Scale foundation (Stage 2)

ADR-009 already chose the right strategy. The code has not caught up with it yet.

### 4.1 Execution lanes: one queue per kind of work

There are **two** queues today: `orchestration` and `ai-cloud` (`platform/queues.ts:7`). Renders (15 min), uploads (30 min) and cheap LLM steps share one lane, so one slow job blocks the others behind it and worker memory is at risk.

| Lane | Work | Scales on | Hardware |
|---|---|---|---|
| `orchestration` | Step control only (advance, gates, small DB work) | Queue age | Small |
| `ai-cloud` | Text, image and video **API** calls | Provider rate limits | Small; I/O-bound |
| `ai-local` | Kokoro/Whisper voice; later ComfyUI | Queue depth | CPU now, GPU later |
| `render` | Motion frames, Ken Burns, edit/assembly, QC | Queue depth × age | 8 vCPU nodes, Chromium + FFmpeg image |
| `publish` | Uploads, status polls, token refresh | Platform quotas | Small; streaming I/O |
| `analytics` | Metric pulls, outcome freezing, insight jobs | Schedule | Small |
| `intel` | Source fetch, extraction, embeddings, clustering (§8) | Queue depth | Small; I/O-bound |
| `system` | Singleton scheduled jobs (§4.2) | — | Any |

**Changes:**
- Add a `lane` field to every node in `NODES`.
- Add `WORKER_QUEUES=render,ai-local` (a list) next to `ROLE`.
- Set each lane's BullMQ concurrency to match its in-process semaphore.
- **Start the step watchdog when a render slot is acquired**, not while the job waits for one. Today, queued scenes time out and retry, which adds even more load.
- **Interactive AI calls inside HTTP requests** (scene regenerate up to 120 s, voice-line regenerate up to 300 s, voice preview, assistant) move to jobs. The request returns 202 and the result arrives by realtime event.
- The assistant goes through the gateway, so its spend is budgeted like everything else.
- **Fairness:**
  - Replace the Redis spin-lock with a lightweight per-workspace claim, keeping the existing `maxConcurrentRuns`.
  - Add the missing `(workspace_id, status)` index.
  - Include scene tasks in the fairness rules.
  - Revisit BullMQ Pro groups only if measurements show starvation.

### 4.2 One scheduler for every periodic job

Replace the roughly 15 `setInterval` loops with **BullMQ Job Schedulers** (`upsertJobScheduler`, BullMQ 5.x) on the `system` queue. That gives exactly one execution per tick across replicas, and the jobs appear in Bull Board.

**Startup and Redis wipes.** Every process upserts all schedulers at boot. Upserting is idempotent, so a Redis wipe heals on the next start. The reconciler keeps a fallback advisory lock (`pg_try_advisory_lock`) through a `withLeader(name, fn)` helper.

**Per-job notes:**
- **Outbox relay:** stays a fast loop. It already uses `SKIP LOCKED`, which is safe on every replica. It should still:
  - claim rows first (set `sent_at` plus a lease);
  - add the BullMQ jobs after commit, outside the transaction;
  - purge sent rows older than 1 day.
- **Reconciler:**
  - Batch the queries: one outbox `IN` query and `getJobs` by state.
  - Add `orderBy updated_at` with a cursor; today an unordered `take` can skip rows forever.
- **Billing plan check:** event-driven, or once an hour with indexes. It must not count every workspace's `media_versions` every minute.

### 4.3 Data tier

- **Indexes:**
  - `media_versions(workspace_id, created_at)`
  - `media_assets(workspace_id, created_at)`
  - `workflow_steps(workspace_id, status)`
  - `workflow_runs(status, updated_at)` and `posts(status, updated_at)` for the alert scans
  - `audit_logs(at)` for retention
- **Pruning job:** sent outbox rows, expired sessions, `step_events`, `ai_usage` detail, `outbound_messages` and `sim_platform_posts`. Each table gets a retention period. Usage is first rolled up into monthly aggregates, so billing history is never lost.
- **Unbounded reads:**
  - paginate `/posts`;
  - `runs.get` loads only the latest output of each step;
  - session resolution stops loading every membership on every request (cache it in Redis for 60 s).
- **Pooling:** 20 connections per process × 6 processes is more than the default `max_connections` of 100. Add **PgBouncer** in transaction mode, or the managed pooler, before going hosted.
- **Growth stage:**
  - Monthly range partitions for `step_events`, `ai_usage`, `audit_logs` and `analytics_snapshots`. UUIDv7 keys already make this possible.
  - A read replica for analytics, dashboards and admin reads, using `@prisma/extension-read-replicas`.
- **Tenant isolation:**
  - Today it relies on manual `workspaceId` filters, about 272 queries keyed by `id` alone.
  - Add a **Prisma client extension that requires `workspaceId` on tenant models**, plus a lint rule in `check-boundaries`.
  - Postgres RLS stays a growth-stage option (ADR-010 rejected it for v1).

### 4.4 Observability: needed before autoscaling (ADR-009 #9)

- Add OpenTelemetry traces (HTTP → outbox → job → provider call) and a Prometheus `/metrics` endpoint on each role.
- **Metrics to emit:**
  - queue depth and age per lane;
  - step p50/p95 per node;
  - provider error rate and latency;
  - **cost per video**;
  - DB pool saturation;
  - event-loop lag;
  - render frames per second.
- Autoscale workers on **queue age per lane**, not CPU (ADR-009 #4).

### 4.5 Deployment

- **Run migrations as a one-off release job,** not in each container's start command. Use expand-then-contract migrations, and add a schema-drift check in CI.
- Baseline the dev database (it has no `_prisma_migrations` table).
- **Graceful shutdown for workers:** `enableShutdownHooks` covers only the API today.
- **Hosted:**
  - Managed Postgres with point-in-time recovery, which replaces in-memory `pg_dump`.
  - Managed Redis with `maxmemory`, and a separate cache instance if needed.
  - Cloudflare R2 for storage.
  - API ×2 behind a load balancer, which also serves `/ws`.
  - Workers split by lane.
- **Secrets:**
  - Move to a secret manager.
  - Give `ENCRYPTION_KEY` key IDs (a keyring with a `v2.` prefix) and a rotation command.
  - Backups get their own key, so losing one key does not lose both the data and its backups.
- **Container hygiene:** image scanning and an SBOM in CI; actions pinned by SHA; no `:latest` images.

**Stage 2 exit criteria:**
- The NFR-PERF-08 load test (20 concurrent runs, hosted shape) passes with per-lane workers.
- No HTTP request makes an AI call.
- Replicas ×3 produce no duplicate backups, alerts or emails (a new chaos case, CH-15).
- A metrics dashboard exists.

---

## 5. The extensibility layer

Everything new (MCP, skills, agents, third-party connectors) needs five building blocks. **Build them in this order**, because each depends on the one before:

```
External clients ── REST (web) ── API keys ── OAuth 2.1 ── MCP server ── Webhooks out
                          │            │             │             │
                          ▼            ▼             ▼             ▼
                 ┌────────────────── Policy layer ──────────────────┐   ← 5.1
                 │  Application services (commands + queries)       │   ← 5.2
                 └──────────────────────────────────────────────────┘
                     │                  │                    │
               Tool Registry ──── Skill Registry ──── Capability Registry   ← 5.3–5.5
                     │                  │                    │
               Orchestration engine (unchanged core) ── AI gateway ── Lanes
```

### 5.1 Policy layer: identity and permission outside HTTP

Roles, readOnly and verified-email checks live in HTTP guards today (`guards.ts:73`). Any non-HTTP entry point (MCP, jobs, skills) would bypass them.

- Add `ActorContext = AuthContext + { actorKind: 'user'|'api_key'|'mcp'|'agent'|'system', scopes[], onBehalfOf? }`.
- Add `Policy.assert(actor, action, resource)`.
  - Actions are a closed enum (`project.create`, `run.start`, `post.schedule`, …).
  - Each action declares a minimum role, a scope and an `effect`: `read`, `write`, `spend`, `publish` or `destructive`.
- Guards call the policy layer, so behaviour does not change for the web app.
- **Invariant, borrowed from Pendpost: an agent can never approve its own work.**
  - `approval.decide` is never granted to `api_key`, `mcp` or `agent` actors.
  - Client approval stays human, in the review portal.

### 5.2 Application services: one place for business logic

Some logic still sits in controllers: project creation (`projects.controller.ts:61`) and heavy Prisma use in the videos, clients and ai controllers. Some services are also not exported from `public/` (`RunsService`, `ContentService`).

- Extract command and query services for the operations in the MCP tool list (§6.3). Each takes an `ActorContext` and calls `Policy.assert`.
- Controllers, MCP tools, agent tools and webhooks **all call these services**, so no logic is duplicated.
- Export them through each module's `public/index.ts`. The boundary rule still holds.

### 5.3 Capability Registry: replaces the static `PROVIDERS` array

```ts
interface ProviderDescriptor {
  id: string; version: string; vendor: string;
  tier: 'local'|'cloud_free'|'cloud_paid';
  licence: { commercialUse: boolean; notes?: string };        // FLUX [dev] = false
  operations: Array<{
    capability: Capability;                                   // text, image, video, tts, transcribe, embed, vision, agent…
    input: JSONSchema; output: JSONSchema;                     // what the adapter accepts
    features: { references?: number; tools?: boolean; streaming?: boolean; aspect?: string[]; maxDurationS?: number; contextTokens?: number };
    limits: { rpm?: number; rpd?: number; concurrency?: number; maxBytes?: number };
    cost: (req) => { estimateUsd: number; unit: string };      // used by estimate + budgets
  }>;
  health: { global: BreakerState; perWorkspace: BreakerState }; // NEW: platform-wide breaker
  deprecatedAfter?: string;
}
```

- **The router matches on features** (for example "image with ≥1 reference, commercialUse=true, 9:16"), not only on capability.
  - This is the fix for "the reference image is dropped".
  - It also blocks non-commercial weights from production.
- **A platform-wide breaker** trips once for a vendor outage, instead of separately in each of 1,000 workspaces.
- Cache routes, overrides and decrypted keys per workspace, with a TTL and invalidation on change. Today each call makes about 15 uncached DB or Redis round trips.
- **New capabilities:**
  - `embed` (§8);
  - `vision` judge (QC, §7);
  - an `agent` call kind with tool definitions and iteration and budget caps, for the research sub-agent.
- The catalog stays in code. Workspace overrides stay in the database.

### 5.4 Skill Registry: steps become versioned skills

**Format:**
- A **superset of the open Agent Skills format** (agentskills.io: `SKILL.md` with `name` and `description` frontmatter, loaded progressively). Skills can later be exported to Claude or other agents unchanged.
- CreatorFlow-specific fields go in a sidecar `skill.ts`, typed and checked in CI.

```
packages/skills/
  script-writer/
    SKILL.md            # name, description (routing contract), instructions = the prompt body
    skill.ts            # version, input/output Zod (→ JSON Schema 2020-12), requiredCapabilities,
                        # contextProviders, tools[], effects, costClass, artifact mapper
    references/         # optional long guidance, loaded on demand
    evals/              # golden inputs + graders (deterministic + LLM judge)
```

**Rules:**
- **The migration is a strangler, with no behaviour change.** Today's prompts become the first skills: `niche@2`, `research@1`, `script@1`, `storyboard@1`, `scene@1`. `Prompt<I,O>` and `structured()` already have the right shape (`prompts.ts:11-19`, `processor.service.ts:84-106`).
- **Dispatch:** `StepHandlerRegistry.get(node)` replaces the `handles()` chain. A node maps to `skill@major`.
- **Reproducibility:**
  - The run pins skill versions at start.
  - `inputHash` includes the skill version **and an input digest**. Today it is only `runId|node|regen`, despite the comment in `prompts.ts:1`.
- **Context providers** replace the hand-built `Ctx`: brand kit, brief, style look, prior outputs, client playbook (§9) and retrieved sources (§8). A skill declares which ones it needs.
- **The artifact mapper** replaces `persist` closures, so a skill's output → rows mapping is data, not code.
- **Evals:**
  - Every skill ships `evals/`.
  - CI runs them in simulation (schema, determinism).
  - A nightly live run with a small budget catches prompt or model regressions.
  - A skill can't be promoted to the default version unless its evals pass.
- **Permissions are enforced by the engine, never by frontmatter.** This is the lesson from Anthropic's Agent SDK: frontmatter is not a sandbox.
- **New skills this plan needs:**
  - `fact-check`
  - `hook-writer`
  - `repurpose` (long → short, one → many platforms)
  - `brand-consistency` (judge)
  - `caption-writer` per platform
  - `visual-qc` (judge)
  - `insight-summariser` (§9)
- **Not now:**
  - A DAG step model. The linear 13-step model stays. Add a DAG only when a concrete feature needs branching; repurposing is the likely first.
  - Third-party skills. When they come, they are **declarative only** (instructions + schema + allowed tools), with no code.

### 5.5 Tool Registry: one definition, many projections

A tool is a typed operation over application services:

```ts
defineTool({ name, description, input: Zod, output: Zod, action: PolicyAction,
  annotations: { readOnly, destructive, idempotent, openWorld }, run: (actor, input) => service.call(...) })
```

One definition is projected into four places, as Activepieces does for its pieces:
1. MCP `tools/list` and `tools/call` (§6);
2. the in-app assistant (its 10 read tools move here);
3. agent skills (the `tools[]` a skill may call);
4. optionally, public REST.

**Rules:**
- Annotations come from the policy `effect`.
- Annotations are hints for clients. Safety comes from the policy layer and the human gates.

---

## 6. External access and the MCP server (Stage 4)

### 6.1 API keys (first)

- **Token format:** `Authorization: Bearer cfk_<random>`. Only the SHA-256 is stored, in a new `api_keys` table: workspace, created by, scopes, expiry, last used.
- **Guard behaviour:** resolved in `SessionGuard` into the same `ActorContext` with `actorKind: 'api_key'`.
  - **No CSRF check**, since there is no ambient cookie.
  - Platform routes are denied.
  - Rate limits are per key (Redis).
- **UI:** Settings → Developers. The key is shown once, and every create, use and revoke is audited.
- This unlocks automation tools (n8n, Zapier) and an MCP server that runs on the client's machine.

### 6.2 OAuth 2.1 authorization server (for remote MCP and Claude connectors)

- **Discovery:**
  - Protected Resource Metadata (RFC 9728).
  - `401` with `WWW-Authenticate: Bearer resource_metadata=…`.
  - Audience checked against the `resource` parameter (RFC 8707).
- **Client registration:**
  - **CIMD** (Client ID Metadata Documents) is preferred.
  - DCR is kept for older clients.
- **Flow:** PKCE S256, `offline_access`, **rotating refresh tokens**, and `invalid_grant` returned when a refresh fails.
  - These are the details Claude's connector auth is strict about.
  - The token endpoint must answer in under 10 s.
- **The consent screen binds the connection to one workspace,** as TryPost does. The token is bound to `{user, workspace, scopes}`, and RBAC still applies per user on every call.
- **Scopes:** `projects:read`, `projects:write`, `runs:write`, `spend` (anything that costs AI budget), `publish:schedule`, `analytics:read`.
  - A missing scope returns `403 insufficient_scope` listing all the scopes the operation needs (step-up).
- **Callback URLs to allow:**
  - Claude web, desktop and Cowork: `https://claude.ai/api/mcp/auth_callback`.
  - Claude Code: a loopback redirect, any port.

### 6.3 MCP server

**Where it runs.** It is a new `mcp` module mounted at `/mcp` on the API role. It uses Streamable HTTP with the official TypeScript SDK (v2 packages: `@modelcontextprotocol/server` plus the Express adapter; check npm for the stable version before pinning).

**Protocol version:**
- **Build for the 2026-07-28 spec, which is stateless:**
  - no session header;
  - a `server/discover` method;
  - multi-round-trip requests (MRTR) instead of server-initiated requests.
- **Also keep 2025-11-25 compatibility**, because clients will lag.
- A stateless server scales horizontally with no sticky sessions.

**Tools.** All of them call the application services (§5.2); none has its own logic.

| Tool | Effect | Notes |
|---|---|---|
| `list_clients`, `list_projects`, `get_project` | read | |
| `get_run_status`, `list_runs` | read | |
| `list_videos`, `get_video` (preview URL, QC, style score) | read | Signed short-lived URLs |
| `get_review_status` | read | Comments and decision; **no approve tool** |
| `get_analytics`, `get_insights` | read | §9 playbook included |
| `find_opportunities` | read | §8 |
| `create_project` | write | |
| `start_run` (template, video mode, topic) | spend | Returns a **task** handle (MCP tasks extension) backed by the workflow run |
| `choose_niche`, `regenerate_scene` (with guidance) | spend | |
| `send_for_review` | write | Opens the human approval gate |
| `schedule_post` | publish | **Only for an approved version.** Re-checked at upload, as today. Asks for confirmation through an MRTR `input_required` step that summarises platform, time, caption and cost. |
| `cancel_scheduled_post` | destructive | |

**Rules:**
- **Kept out of MCP on purpose,** as TryPost does: billing, members, connecting social accounts, API keys, the approval decision, and "publish now without approval".
- **Long-running work** (`start_run`, `regenerate_scene`) returns a task handle. Clients poll `tasks/get`, which reads `RunsService.get`. The durable run is the task, so there is no second state machine.
- **Write tools take an `idempotencyKey`.**
- **Rate limits:** about 240 a minute and 2,400 an hour per connection, plus the per-tenant plan limits.
- **MCP-started runs count against the same entitlements and budgets.**
- **`traceparent` from `_meta`** is passed into OpenTelemetry.
- **Rollout:**
  - v1 is the read tools with API keys.
  - v2 adds write tools and OAuth.
  - v3 adds tasks and MRTR confirmations.

### 6.4 Outbound webhooks

- **Events:** `run.completed`, `run.gate_waiting`, `review.decided`, `post.published`, `post.failed`, `analytics.updated`.
- **Delivery:**
  - Sent through the existing outbox into a `webhook_deliveries` table.
  - Signed with HMAC-SHA256 over a timestamp and the body.
  - Retried with backoff, with a delivery log in the UI.
- **SSRF protection for destination URLs:**
  - resolve DNS and refuse private and link-local addresses;
  - no redirects;
  - re-check the address at send time.

---

## 7. Video engine v2 (Stage 6; some items earlier)

| # | Change | Why / evidence |
|---|---|---|
| V1 | **`render` lane on its own hardware** (§4.1); the watchdog starts at slot acquire; recycle the browser every N jobs; sweep temp files on a timer, not only at startup | Today rendering is pinned to one process and crashed jobs leak temp files |
| V2 | **Motion segments become queue jobs with checkpoints in S3** | Resume on any node. Parallelism is no longer limited by short scenes; most scenes have only 1–2 segments, so the third page sits idle. |
| V3 | **End-to-end benchmark harness** on the target instance type: p50/p95 per 60 s video per mode, frames per second per core, memory per page, determinism hashes, cost per minute | No end-to-end measurement exists; capacity numbers in §12 are estimates until this runs |
| V4 | **Image provider with reference support and a commercial licence** (FLUX Kontext/Pro via an API vendor, or ComfyUI with commercially licensed weights). Pass the character reference and the Style Pack crops. | The live `cloudflare-flux` drops references (`cloudflare.ts:40`). FLUX [dev] and the InsightFace models are non-commercial. |
| V5 | **ComfyUI adapter:** versioned workflow templates with named inputs; `POST /prompt` → WebSocket progress → `/history` as the source of truth → S3; one ComfyUI process per GPU worker in `ai-local`; or Comfy Cloud. Pin the image digest, custom-node commits and model hashes. | ComfyUI is GPL-3.0, which is fine over HTTP without distribution. Check each custom node's licence. |
| V6 | **Scene asset library:** characters, settings and props as entities (description, reference images, seed, licence), referenced by scenes | Today only `style` and `character` are stored on the storyboard |
| V7 | **Scene-attributed QC:** sample frames per scene; vision judge (garbled AI text, legibility, caption collision with on-screen text, character match, NSFW, watermarks); audio checks (true-peak gate, clipping, silence on the **voice stem**, ASR word error rate against the script, voice-to-music ratio) | QC never looks at the content today |
| V8 | **Auto-regenerate only failing scenes,** at most 2 attempts, then the human `qc_review` gate | Today a QC failure means a human gate plus a full re-assembly |
| V9 | **Native aspect ratios per video:** image prompts, Motion layout, caption safe areas and QC per format | 16:9 is currently 608 px of content padded with blur |
| V10 | **Template registry:** versioned, brand tokens as a schema, preview studio, UI picker. Move presets out of TS strings. | Prerequisite for agency-branded templates |
| V11 | **Remotion: pilot only,** for human-authored templates, after the V3 benchmark and a licence decision (Automators tier: $0.01 a render, $100 a month minimum) | It is not faster per frame. Its advantage is authoring and distributed chunking, which V2 also gives. |
| V12 | Stream media to files instead of loading `Buffer`s in edit and reframe; optional NVENC/QSV; skip unrequested reframes | Peak memory today is about 3–5 GB per worker |
| V13 | Bake the voice model cache into the image; a pool of voice workers; Gemini TTS fallback when the voice queue backs up | Voice is serial: about 35 voice-overs an hour per process |

---

## 8. Content Intelligence module (Stage 5)

**What it is:** a new module, `intel`, with its own lane. It turns sources into ranked, cited content opportunities.

### 8.1 Pipeline

```
Sources ─► Fetch ─► Extract ─► Normalise ─► Dedupe ─► Chunk ─► Embed ─► Cluster/Topic ─► Score ─► Opportunities
   │                                                                                         ▲
   └── per client (workspace_id + client_id)                     learning-loop priors (§9) ──┘
```

**Sources, in build order:**
1. **RSS/Atom and websites.** An SSRF-safe fetcher: resolve DNS and deny private addresses, follow robots.txt, size and time caps, Readability-style extraction.
2. **Uploaded files:** PDF, DOCX and text.
3. **YouTube:**
   - Per-workspace keys (BYOK), because `search.list` is capped at 100 calls a day per project.
   - `videos.batchGetStats` (1 unit) to track public stats of competitor videos.
   - **Note:** since July 2025, `chart=mostPopular` returns only the music, movies and gaming charts, so it is not a general trend signal.
4. **Telegram:**
   - The **Bot API for channels the client owns** (the bot must be an admin).
   - The public `t.me/s/<channel>` preview, as **best effort and behind a feature flag, after legal review.**
   - No user-account (MTProto) access for tenants: ban risk, and the API terms forbid using Telegram data to train AI.
5. **Hacker News and GDELT** (free).
6. **Paid, per workspace:** Reddit needs a commercial contract; X costs about $0.005 a read; a news API.

**Processing:**
- **Dedupe:** a SimHash of the normalised text, then embedding similarity, within the client's corpus.
- **Chunking:** parent-child (search small chunks, return the parent passage), as Dify does.
- **Storage:**
  - Postgres **pgvector ≥ 0.8.7**, with HNSW and iterative scans for `WHERE workspace_id/client_id` filters.
  - Hybrid search: Postgres full-text plus vectors, merged by reciprocal rank fusion (RRF) in SQL.
  - Store `model_id` and `dimension` on every vector row, so a later model change can re-embed.
  - A dedicated vector database only past tens of millions of vectors.
- **Embedding provider:** behind the `embed` capability. A Voyage-class or OpenAI model in the cloud, or a local open-weights model.

### 8.2 Scoring an opportunity

`score = relevance(client niche embedding) × velocity(mentions/time, competitor view growth) × novelty(vs the client's past videos) × prior(learning loop: formats and hooks that worked for this client)`

Each opportunity carries:
- suggested hooks, a suggested format and length, a suggested platform and posting window;
- **citations to the stored source chunks.**

### 8.3 Source-grounded research and fact-checking

- **The research skill receives retrieved chunks, never raw web text,** fenced as `<untrusted_data>`, as today.
- **Citations are checked:** every `source.url` must match a fetched document, and a quote must match a stored chunk. Unmatched citations are dropped and flagged. **Today the model's citations are stored unchecked.**
- **The `fact-check` skill:**
  1. Extract the factual claims from the script.
  2. Retrieve evidence from the corpus; if needed, call a search API (Brave, Tavily or Exa; per-workspace budget).
  3. Label each claim supported, contradicted or unsupported, with a quote.
  4. Contradicted claims block at a new `fact_review` gate (decision D4). Unsupported claims show a warning in the script editor.
- **Licence notes:**
  - Brave's standard plan does not allow storing results, so store only our own fetch of the primary source.
  - Google's Fact Check Tools API is a weak, extra signal only.

### 8.4 Data model (new tables)

`sources`, `source_items` (with a dedupe hash), `chunks` (with `embedding vector`, `model_id`), `topics`, `opportunities`, `claims` and `claim_evidence`. All are keyed by `workspace_id` and `client_id`, with a retention period per source type.

---

## 9. Performance learning loop (Stage 5)

### 9.1 Fix and widen the data first

- **B3 (§3)** first.
- **Then pull the metrics that matter:**
  - **YouTube Analytics API:** `engagedViews`, `averageViewPercentage`, `averageViewDuration`, the `audienceWatchRatio` retention curve, `shares` and `subscribersGained`.
    - **This needs the `yt-analytics.readonly` scope. It is not in `docs/24` §2 today; add it before submitting Google verification.**
  - **Instagram:**
    - `reels_skip_rate`: the share skipped within 3 s, a direct hook metric.
    - `ig_reels_avg_watch_time`, `saved`, `shares`, `reach`.
  - **Facebook:** `post_video_avg_time_watched`, `post_video_retention_graph`, `fb_reels_total_plays`.
  - **Threads:** views, shares, reposts and quotes. There is no watch time.
  - **TikTok** (when built): `average_time_watched` and `full_video_watched_rate` through the Business API.
- **Learn from `engagedViews` and retention, not `views`.** YouTube changed how views are counted in 2025 and 2026.
- **Version the metric definitions.**

### 9.2 Features and outcomes

- **`video_features`**, written when the video is generated, so there is no guessing afterwards:
  - **Hook:** type (an enum the script skill must now return: question, bold claim, statistic, pattern interrupt, story, how-to), duration, and the on-screen text in the first frame.
  - **Format and shape:** format, template, length, scene count, average shot length.
  - **Style:** caption style, voice, music mood, CTA type, topic or opportunity id.
  - **Versions:** skill and model versions.
- **`post_features`:**
  - local posting hour and weekday, in the client's timezone;
  - caption length and hashtag count;
  - AI disclosure;
  - platform.
- **`post_outcomes`:**
  - Frozen at **72 h, 7 d and 30 d**, because platform data arrives 48–72 h late.
  - Normalised against the account's own baseline (a z-score against its last 20 posts).
  - **Composite score:** hook hold, completion %, shares or sends per reach, saves per reach, follows per view.
    - The weights depend on the client's goal: reach, community or conversion.
    - **Never views alone.**

### 9.3 From outcomes to the next video

- **Insight job** (`analytics` lane, nightly):
  - Shrunken (Bayesian) estimates of the effect of each feature value, per client and platform.
  - A minimum sample size; below it, the result says "not enough data".
- **`client_playbooks`:**
  - A versioned, human-readable result, for example "Question hooks: +0.4σ hook hold on IG (n=23)".
  - **The team can see, edit and pin it.**
  - The `insight-summariser` skill writes the prose. The numbers come from SQL.
- **Feedback into generation:**
  - The playbook is a **context provider** for the niche, idea, hook and script skills (§5.4).
  - Content intelligence uses it as the prior (§8.2).
- **Exploration so the system doesn't lock in on one style:** Thompson sampling over hook types and formats. About 20% of videos test a less-proven choice, and these are marked as experiments.
- **Safety:** the playbook never overrides brand rules, banned words or fact-check results.

---

## 10. Publishing maturity (Stage 3)

These are patterns learned from Postiz (AGPL: **design ideas only, our own code**) plus the research on platform rules.

### 10.1 Changes for every platform

1. **Typed adapter results.** Replace today's two classes (transient / permanent) with:
   - `retry`
   - `reconnect` (YouTube 401, Meta code 190)
   - `quota_hold` (YouTube `quotaExceeded` today becomes a *permanent* failure; it should hold)
   - `bad_content`
   - `published_with_error` (the post is live but a follow-up step failed)
   - `unconfirmed`: "couldn't confirm, check before reposting"

   One central HTTP helper honours `Retry-After` and the usage headers.
2. **Proactive token refresh:** an `analytics`/`publish` lane job refreshes at about 80% of the token's lifetime.
   - Meta and Threads tokens die after 60 days if nobody refreshes them.
   - Threads permissions also lapse after 90 days.
3. **Pre-flight media validation** against a per-platform spec table: duration, size, aspect, codec, fps, audio and the moov atom at the front of the file.
4. **Streamed, chunked uploads that resume from an offset:**
   - YouTube resumable in 8 MiB chunks, with an offset probe.
   - Facebook through `rupload`.
   - Today the whole file is in memory and sent in one shot.
5. **Platform features actually sent:** AI label, thumbnail, first comment, tags, made-for-kids.
   - `firstComment` and `coverAssetId` are stored today but never used.
   - **AI label fields:** YouTube `containsSyntheticMedia`, IG/FB `is_ai_generated`, Threads `is_made_with_ai`, TikTok `is_aigc`.
   - Default the label to **on** for generated video, and audit it per post.
6. **Disconnect:**
   - Revoke at the platform (Google revoke endpoint).
   - Meta deauthorize callback.
   - Remove the in-memory caption and permalink maps (`facebook.ts:92`, `instagram.ts:25`); they break with several workers.
7. **New platforms:** TikTok (Direct Post and Inbox upload, chunked, `creator_info` first) and LinkedIn (Videos API, multipart with ETags).

### 10.2 Per-platform constraints that shape the product

| Platform | Constraint | Product consequence |
|---|---|---|
| YouTube | **100 `videos.insert` per day per API project** (June 2026), across all tenants. Uploads from unverified projects are no longer locked to private (Nov 2026; re-check). | File the quota extension early. Track quota per platform in a ledger. Offer agencies a "bring your own Google Cloud project" option. |
| Instagram | 100 (or 50; Meta's docs disagree) API posts per 24 h. Insights arrive up to 48 h late. Instagram Login needs a public `video_url`. | Read `content_publishing_limit` live, as today. Use short-lived signed URLs. |
| Facebook | **30 API Reels per 24 h per Page;** 3–90 s | Pre-flight check on duration; schedule within the cap |
| Threads | 250 posts per 24 h; ≤5 min; 1 GB; no watch time | — |
| TikTok | **Before audit: private posts only, at most 5 users.** About 15 posts a day per creator. Docs conflict on token lifetimes: read `expires_in`. | Plan the audit (2–6 weeks). Until then, Inbox upload ("the creator finishes posting in TikTok"). |
| LinkedIn | Development → Standard tier application; versioned API header; analytics kept 6 months | Low priority unless pilot clients ask for it |

### 10.3 Checklist per platform before "Live"

1. The app is approved.
2. A test account is connected.
3. Refresh works and is safe when two refreshes run at once.
4. Disconnect revokes access at the platform.
5. Pre-flight checks pass.
6. Chunked, resumable upload works.
7. A platform id comes back in every recovery path.
8. Typed errors.
9. A quota ledger.
10. The AI label is sent.
11. Analytics are pulled at 72 h and 7 d.

It must also pass:
- one live unlisted publish;
- a chaos test that crashes the worker after the platform accepts the upload;
- a revoked-token test.

---

## 11. Roadmap

There are seven stages. Stages run in **tracks** that parallel sessions can take. The calendar dates depend on external reviews, so each stage has exit criteria, not dates.

```
Track X (external, START NOW) ─ Google verification + YouTube quota extension · Meta Business Verification + App Review
                                · TikTok app review + Content Posting audit · fund Anthropic key · domain
Stage 1  Correct & safe        ─ B1–B13                                                   (≈1 week)
Stage 2  Scale foundation      ─ lanes, scheduler, indexes, pruning, pool, metrics, deploy  (≈2 weeks)
Stage 3  Real pipeline + pilot ─ live AI end-to-end, publishing maturity, real analytics    (as approvals land)
Stage 4  Open platform         ─ policy, services, capability registry, API keys, MCP, skills, tools, webhooks (≈3 weeks)
Stage 5  Smart                 ─ content intelligence, fact-check, learning loop            (≈3 weeks)
Stage 6  Video v2              ─ references, ComfyUI, scene QC, assets, native formats, templates (≈3 weeks)
Stage 7  Growth                ─ partitions, read replica, autoscaling, tenant guard rails, extension contracts
```

**Why this order**

| Stage | Reason it comes here |
|---|---|
| Track X | Has the longest lead times, so it starts now. **Finalise the OAuth scopes first** (`yt-analytics.readonly`), because reviews approve a fixed scope list. |
| Stage 1 | Fixes are small and the risks are real. B3 and B4 block real analytics and publishing outright. |
| Stage 2 | Before real customers, not after. |
| Stage 3 | This is the review's "Week 1 + Week 4". It depends on credentials, so it runs as approvals arrive. |
| Stage 4 | Its policy and services work is also what makes Stages 5 and 6 cleaner to build. |

**Stage exit criteria**

| Stage | Done when |
|---|---|
| 1 | All B-items fixed, each with a test; chaos CH-04 to CH-06 green again |
| 2 | NFR-PERF-08 green with per-lane workers; no AI calls in HTTP requests; CH-15 (3 replicas, no duplicate side effects) green; metrics dashboard |
| 3 | One real video per mode made with live providers; one unlisted live publish per approved platform with a real post id; 72 h analytics stored automatically; 2 pilot clients onboarded |
| 4 | Claude (web and Code) connects over OAuth and runs create → start run → task status → send for review; an agent cannot approve or publish unapproved work (test); the 5 existing prompts run as skills with evals and no output change in simulation |
| 5 | A client with RSS + uploads + YouTube sources gets ranked opportunities with **verified** citations; fact-check flags a seeded false claim; a playbook appears after n ≥ 20 posts and changes the hook distribution |
| 6 | Character match passes the vision judge across 8 scenes; a QC failure regenerates only the failing scene; native 16:9 output; the benchmark report is published |
| 7 | Load test at 10k videos a month shape; partition swap drill; read replica serving analytics |

---

## 12. Capacity model at 10,000 videos a month (estimates, confirmed by V3)

| Resource | Estimate | Notes |
|---|---|---|
| Videos | ~333 a day; peak ~80 an hour if most land in 12 h | |
| Render | 12–20 core-minutes per Motion video → 2,000–3,300 core-hours a month. **4–6 render nodes of 8 vCPU at peak.** | Compute cost ~$150–400 a month. LLM tokens and Premium video dominate total cost. |
| Voice | ~98 s of CPU per 60 s of audio → 2–3 voice processes, or Gemini TTS when the queue backs up | |
| Postgres | ~0.3M `ai_usage` + 0.3M `step_events` + ~0.9M analytics rows a month | Fine with indexes and pruning; partition at the growth stage |
| Connections | PgBouncer required past ~4 processes | |
| YouTube | 100 uploads a day per project = **~3,000 a month: below target** | Quota extension or per-agency Google projects is a **hard requirement** |
| Facebook | 30 Reels a day per Page | Per-page cap; fine for agencies |

**Proposed migration reservations** (confirm with parallel sessions):

| Numbers | For |
|---|---|
| 0045–0049 | Stage 1 and 2: checkout sessions, entitlement reservations, indexes, platform alert settings, pruning |
| 0050–0054 | Stage 4: api_keys, oauth_clients/grants/tokens, webhooks, skill versions on runs |
| 0055–0059 | Stage 5: intel tables + pgvector, features and outcomes, playbooks |
| 0060+ | Stage 6 |

**Proposed ADRs** (write when approved):

| ADR | Topic |
|---|---|
| 014 | Execution lanes and singleton scheduling |
| 015 | Capability registry and licence-aware routing |
| 016 | Skills framework (superset of Agent Skills) |
| 017 | External access: API keys, OAuth 2.1, MCP |
| 018 | Content intelligence on pgvector |
| 019 | Learning loop and client playbooks |
| 020 | Third-party code and model licence policy (AGPL/GPL/non-commercial weights) |

---

## 13. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Platform reviews take months (Meta Business Verification reported stuck for 22+ business days; TikTok audit 2–6 weeks) | High | Blocks launch | Submit now (Track X); YouTube first; TikTok Inbox mode meanwhile |
| YouTube 100 uploads a day per project | Certain | Caps growth at ~3k uploads a month | Quota extension; BYO Google project for large agencies |
| Model licence violation (non-commercial weights) | Medium | Legal | `licence.commercialUse` on every provider (§5.3); router refuses non-commercial weights in production |
| AGPL contamination from studying Postiz, TryPost or Postly | Low if careful | Legal | Patterns only; no copy-paste; note the source of each idea in the PR |
| MCP spec churn (stateless 2026-07-28; SDK v2 beta vs stable) | Medium | Rework | Thin MCP module over services; support two protocol versions |
| An AI agent spends or posts unexpectedly | Medium | Trust | Policy effects; `spend`/`publish` scopes; MRTR confirmations; budgets; human approval invariant |
| The learning loop optimises for clickbait | Medium | Brand damage | Composite score, never views alone; brand rules and fact-check override it; human-editable playbook |
| Telegram terms (no AI training; sponsored messages) | Medium | Account bans | Bot API for owned channels only; legal review before the public preview |
| Parallel sessions collide on schema and shared files | High | Broken dev | Reserve migration numbers (§12); one owner per stage; small edits to shared files |

---

## 14. What not to do

1. **Don't replace the workflow engine with LangGraph.** At most, use it *inside* one step for a research sub-agent, with the step-run id as `thread_id`, and never for human gates.
2. **Don't replace the Motion renderer with Remotion.** Pilot Remotion only for human-authored templates, after the benchmark and a licence decision.
3. **Don't build a marketplace.** Define the contracts in Stage 7: provider adapter, social connector, skill package, tool, source connector, each with Activepieces-style semver rules. Run third-party code only after there is a sandbox.
4. **Don't split into microservices.** Extract the render worker image only when the ADR-009 triggers are measured.
5. **Don't embed Dify or Flowise,** and don't copy Postiz, TryPost or Postly code.
6. **Don't add more admin or billing SaaS features** until Stage 3 is done. This is the review's advice, and it is correct.
7. **Don't move to a DAG pipeline** until a feature needs one.

---

## 15. Decisions needed from the owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Approve the stage order (correctness and scale before MCP and intelligence)? | Yes |
| D2 | Submit platform reviews now, with the scope list widened to include `yt-analytics.readonly`? | Yes, this week |
| D3 | Hosting target for Stage 2: which managed Postgres, Redis and container platform? | Pick one with PgBouncer and PITR built in |
| D4 | Should a contradicted fact **block** at a gate, or only warn? | Block contradicted claims; warn on unsupported ones |
| D5 | Default AI-label setting | On for generated video |
| D6 | Remotion licence ($100 a month minimum) worth piloting? | Decide after the V3 benchmark |
| D7 | Embedding provider (cloud vs local) | Cloud for quality; store `model_id` so it can change |
| D8 | Telegram public-preview ingestion | Only after legal review; Bot API first |
| D9 | TikTok and LinkedIn priority | TikTok after the pilot; LinkedIn only on client demand |
| D10 | B13: should the client approve the post text (caption, title, hashtags) as well as the video, with re-approval when it changes? Today edits are fully audited but need no new approval | Yes for agency clients: show the post package on the review page and hash it into the approval |
