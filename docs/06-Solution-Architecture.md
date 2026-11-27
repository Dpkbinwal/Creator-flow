# 06 · Solution Architecture Document (SAD)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Solution Architecture |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline |
| Owner | Solution Architect / Tech Lead |
| Related | [07-Technical-Design](07-Technical-Design.md) · [08-Data-Model](08-Data-Model.md) · [16-ADRs](16-ADRs.md) · [04-NFRD](04-NFRD.md) |

---

## 1. Architecture at a glance

CreatorFlow is a **modular monolith**:

- one **Next.js** frontend;
- one **NestJS** backend, containing all business logic in clearly bounded modules;
- **PostgreSQL** as the source of truth;
- **Redis + BullMQ** for background work, scheduling, rate limits and live updates;
- S3-compatible **object storage** for media.

There are **no microservices**. The backend is one codebase and one Docker image. It runs with a role: `api`, `worker` or `all`.

Local AI engines and cloud AI or social APIs are **external dependencies**, called through adapters. We do not build or run them as our own services.

## 2. Context diagram

```mermaid
flowchart LR
  ED[Editor / Admin] -->|browser| CF[CreatorFlow AI]
  CL[Client reviewer] -->|signed review link| CF
  CF -->|LLM, TTS, image, video| CAI[Cloud AI APIs<br/>Gemini, Groq, Claude,<br/>Cloudflare AI, Replicate]
  CF -->|localhost / CLI| LAI[Local AI engines<br/>Ollama, ComfyUI, Kokoro,<br/>whisper.cpp, FFmpeg, Chromium]
  CF -->|OAuth, upload, publish, insights| SOC[Social platforms<br/>YouTube, Instagram,<br/>Facebook, Threads]
  CF -->|stock clips| STK[Pexels / Pixabay]
  CF -->|alerts| NTF[Email / Telegram]
  CF -->|backups, media| R2[Cloudflare R2]
```

## 3. Container diagram

```mermaid
flowchart TB
  subgraph Client
    WEB[Next.js frontend<br/>TypeScript, Tailwind,<br/>TanStack Query, Socket.IO client]
  end
  subgraph Backend["NestJS backend: one app, one image"]
    API[ROLE=api<br/>REST + WebSocket gateway<br/>guards, validation]
    WRK[ROLE=worker<br/>BullMQ processors<br/>outbox relay, reconciler,<br/>schedulers]
  end
  PG[(PostgreSQL<br/>source of truth)]
  RD[(Redis AOF<br/>BullMQ, rate limits,<br/>breakers, pub/sub, cache)]
  OBJ[(Object storage<br/>MinIO → R2)]
  WEB <-->|HTTPS + WS| API
  API --> PG
  API --> RD
  WRK --> PG
  WRK <--> RD
  WRK --> OBJ
  API --> OBJ
  WRK --> EXT[Adapters → local engines,<br/>cloud AI, social APIs]
```

## 4. Backend modules

| Module | Responsibility | Owns (tables) | Talks to |
|---|---|---|---|
| auth | Login, sessions, RBAC, client review links | users, sessions, workspace_members, review_links | all, via guards |
| workspace | Workspaces, clients, brand kits, projects, defaults | workspaces, clients, brand_kits, projects, settings | content, orchestration |
| content | Niches, research, ideas, scripts, storyboards, scenes | niches, research_reports, content_ideas, scripts, storyboards, scenes, characters | ai-gateway |
| orchestration | Runs, steps, tasks, gates, commands, outbox, reconciler | workflow_templates, workflow_runs, workflow_steps, step_tasks, step_events, run_commands, outbox_events | every module, through events |
| ai-gateway | Provider Router, adapters, health, quotas, budgets, usage | provider_configs, provider_health, provider_quotas, budgets, budget_reservations, ai_usage | external AI |
| media | Assets, immutable versions, renders, QC | media_assets, media_versions, renders, qc_reports, voice_tracks | storage, FFmpeg, Playwright |
| review | Approvals bound to a version, comments, revisions | approvals, review_comments, revisions | media, publishing |
| publishing | Social accounts, posts, schedules, publish attempts | social_accounts, posts, publish_attempts | social APIs |
| analytics | Metric pulls, aggregates | analytics_snapshots | social APIs |
| notifications | In-app and external alerts | notifications, alert_rules | email/Telegram |
| audit | Append-only audit log | audit_logs | — |

**Boundary rules (enforced by a lint rule in CI):**
- A module imports only another module's `public` interface, never its internals.
- Cross-module side effects travel as **domain events** through the outbox, for example `ApprovalGranted` → publishing.
- Each module owns its tables. Other modules read them only through the owning module's service.

## 5. What Redis and BullMQ do

| Concern | Mechanism |
|---|---|
| Background jobs | BullMQ queues: one job per step, per-scene child jobs via **Flows** |
| Isolation of heavy work | Separate queues with their own concurrency (see §6) |
| Retries | `attempts` + exponential backoff with jitter; a custom backoff honours `Retry-After` |
| Crash detection | Job locks + **stalled-job detection** (`lockDuration` 60 s, `maxStalledCount` 2) |
| Scheduling | BullMQ **job schedulers**: scheduled publishes, nightly analytics, backups, the reconciler every minute, outbox relay |
| Rate limiting | Queue limiter + Redis token buckets per provider and per social account |
| Circuit breakers | Shared state in Redis keys |
| Live updates | Socket.IO **Redis adapter**: workers publish events, the API gateway pushes them to browsers |
| Cache | Provider health, trends and quota snapshots (TTL) |
| Visibility | **Bull Board** (ADM only) |

Redis is configured with AOF (`appendfsync everysec`) and `maxmemory-policy noeviction`, as BullMQ requires. **Redis holds nothing that cannot be rebuilt from Postgres.**

## 6. Queues and lanes

| Queue | Consumers | Concurrency | Work |
|---|---|---|---|
| `orchestration` | worker | 10 | Step transitions, fan-out, gate checks |
| `ai-cloud` | worker (server or laptop) | 5–10 | Cloud LLM, TTS, image, video calls |
| `ai-local` | **laptop worker only** | 1 | GPU work: Ollama, ComfyUI |
| `render` | worker | 1–2 | FFmpeg assembly, Motion HTML capture (Chromium) |
| `publish` | worker | 1 per social account (group key) | Uploads, container publish, status polling |
| `analytics` | worker | 2 | Metric pulls |
| `maintenance` | worker | 1 | Outbox relay, reconciler, cleanup, backups |

## 7. Main flow (sequence)

```mermaid
sequenceDiagram
  participant U as Editor (browser)
  participant A as API
  participant P as Postgres
  participant Q as Redis / BullMQ
  participant W as Worker
  participant X as Provider (local or cloud)
  U->>A: POST /runs (template, mode)
  A->>P: BEGIN, insert run + steps + outbox(StepReady), COMMIT
  A-->>U: 201 run id
  W->>P: outbox relay reads unsent rows
  W->>Q: add job (jobId = outbox id)
  Q->>W: deliver job (lock 60 s)
  W->>P: conditional update step → running (+ budget hold)
  W->>X: call via Provider Router (timeout, breaker)
  X-->>W: result
  W->>P: verify + save output, step → succeeded, outbox(next step)
  W->>Q: publish event (pub/sub)
  Q-->>A: event
  A-->>U: WebSocket: step succeeded
```

## 8. Deployment views

### 8.1 v1: everything on the agency laptop (Windows)

```mermaid
flowchart LR
  subgraph Laptop["Windows laptop"]
    subgraph Docker["Docker Compose"]
      W1[web]
      B1[backend ROLE=all]
      PG1[(postgres)]
      RD1[(redis)]
      MN1[(minio)]
    end
    OL[Ollama native GPU]
    CU[ComfyUI native GPU]
  end
  B1 --> OL
  B1 --> CU
  B1 -.nightly backup.-> R2[(Cloudflare R2)]
```

- `docker compose up` starts web, backend, Postgres, Redis and MinIO, all with `restart: always` and health checks.
- Ollama and ComfyUI are installed natively so they can use the GPU. The backend reaches them through `host.docker.internal`.
- Nightly `pg_dump` and a media sync go to R2.

### 8.2 Hosted (when clients depend on it)

```mermaid
flowchart LR
  subgraph Cloud
    LB[HTTPS load balancer] --> W2[web]
    LB --> AP[backend ROLE=api ×2]
    WK[backend ROLE=worker<br/>ai-cloud, render, publish,<br/>analytics, maintenance]
    PG2[(Managed Postgres + PITR)]
    RD2[(Managed Redis, TLS)]
    R2b[(Cloudflare R2)]
  end
  subgraph Laptop2["Agency laptop"]
    LW[backend ROLE=worker<br/>queue: ai-local only]
  end
  AP --> PG2
  AP --> RD2
  WK --> PG2
  WK --> RD2
  WK --> R2b
  LW -->|outbound TLS only| RD2
  LW --> PG2
```

The laptop runs the **same backend image** with `ROLE=worker`, consuming only `ai-local`. It makes outbound connections only, so no ports are opened on the laptop.

## 9. Integrations

| System | Purpose | Protocol / auth | Limits to respect |
|---|---|---|---|
| Gemini API | LLM, TTS (free tier) | HTTPS, API key | Per-project RPM/RPD (read from AI Studio) |
| Groq | LLM, Whisper (free tier) | HTTPS, API key | RPM, RPD, TPM |
| Anthropic Claude API | Scripts (Haiku 5.5), Motion HTML (Sonnet 5.5), complex work (Opus 5.5) | HTTPS, API key | Rate limits per tier |
| Cloudflare Workers AI | FLUX schnell images | HTTPS, API token | 10k free neurons/day |
| Replicate / Alibaba | Wan video (Premium) | HTTPS, token | Per-second billing |
| Ollama / ComfyUI | Local LLM, images, video | HTTP on localhost | GPU memory |
| Kokoro, whisper.cpp, FFmpeg, Playwright | Local TTS, alignment, render | In-process / CLI | CPU time |
| YouTube Data API v3 | Upload, status, analytics | OAuth 2.0; resumable upload | Daily quota; private until audit |
| Instagram Graph API | Reels publish, insights | OAuth via Meta; containers | 50–100 posts/24 h; container 24 h expiry |
| Facebook Pages API | Reels publish, insights | OAuth via Meta | 30 Reels/24 h per Page |
| Threads API | Video posts, insights | OAuth via Meta | Platform limits |
| Pexels / Pixabay | Stock clips | API key | Hourly limits |
| Email / Telegram | Alerts | SMTP / Bot API | — |

## 10. Key quality attributes and how the architecture meets them

| Attribute | Approach |
|---|---|
| No lost work | Postgres is the source of truth; outbox; BullMQ stalled recovery; reconciler |
| No duplicates | Idempotency keys, `jobId` dedupe, conditional updates, unique constraints, publish intent→confirm |
| Cost control | Budget reservations before paid calls; router never falls back to paid unless allowed |
| Vendor independence | Adapter interface + config-driven routing |
| Security | RBAC guards, encrypted secrets, sandboxed Motion HTML, private network for data stores |
| Simplicity | One backend deployable; Docker Compose locally; no service mesh |
| Growth path | Stateless API scales horizontally; workers scale per queue; any module could be extracted later behind its interface |

## 11. Technology choices (summary)

The full rationale is in [16-ADRs](16-ADRs.md).

| Layer | Choice |
|---|---|
| Frontend | Next.js, TypeScript, Tailwind, TanStack Query, Socket.IO client |
| Backend | NestJS (modular monolith), Prisma, Zod |
| Data | PostgreSQL 16 |
| Queue / cache | Redis 7 + BullMQ, Bull Board |
| Media | FFmpeg, Playwright/Chromium |
| Local AI | Ollama, ComfyUI, Kokoro, whisper.cpp |
| Storage | MinIO (local) → Cloudflare R2 |
| Observability | Pino, OpenTelemetry, Sentry |
| Packaging | Docker, Docker Compose; pnpm monorepo |
