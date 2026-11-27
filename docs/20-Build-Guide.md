# 20 · Build Guide: From Zero to GA

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Step-by-step build flow for engineers |
| Version | 1.0 |
| Date | 2026-11-25 |
| Related | [06-SAD](06-Solution-Architecture.md) · [07-LLD](07-Technical-Design.md) · [13-Project-Plan](13-Project-Plan.md) · [05-POC](05-POC.md) |

This guide turns the documentation pack into a build order: **what to build, in which order, how to build it, and how to know each step is done.** The rule throughout is **one thin working slice first, then widen it.**

---

## 0. Where we are today

| Have | Don't have yet |
|---|---|
| The full docs pack (BRD to UX, 01–19) | Any production code |
| POC-1: a clickable prototype (`creatorflow/index.html`, `core.js`, `data.js`, `views-*.js`) | The `creatorflow-app/` monorepo |
| Architecture decided (ADR-001 … 008) | Proof from the POC-2 spikes (GPU, Motion render, publishing) |

**So we start at Phase 0: setup and spikes.** Do not begin building features until spikes S2, S4 and S5 pass. Those are the go/no-go gate.

---

## 1. The whole flow on one page

```mermaid
flowchart LR
  P0[0 Setup + spikes] --> P1[1 Foundation]
  P1 --> P2[2 Orchestration core]
  P2 --> P3[3 AI gateway]
  P3 --> P4[4 Content steps]
  P4 --> P5[5 Visuals + render]
  P5 --> P6[6 Approval portal]
  P6 --> P7[7 Publishing]
  P7 --> P8[8 Analytics]
  P8 --> P9[9 Hardening + Beta]
  P9 --> GA((GA))
  EXT[[YouTube audit + Meta App Review<br/>submit on DAY 1]] -.-> P7
```

What the finished system does for one video:

```
Brief → Niche (HUMAN picks) → Research → Ideas → Script → Storyboard → Voice + timings
     → Visuals (Cheap / Motion / Premium per scene) → FFmpeg assembly → QC
     → Client approval (HUMAN, bound to that exact version) → Publish ×4 → Analytics
```

Each arrow is a **workflow step**, a row in Postgres and a job in BullMQ. Every step can be paused, retried, skipped or regenerated.

---

## 2. Day 1 checklist (start here)

1. **Submit the platform approvals.** These take weeks and gate GA.
   - Google Cloud project → YouTube Data API v3 → apply for the audit (needed for public uploads).
   - Meta developer app → request `instagram_content_publish`, `pages_manage_posts` and the Threads publish scopes → App Review.
2. **Get the provider keys:** Gemini (AI Studio), Groq, Cloudflare Workers AI, Anthropic, Pexels, Pixabay.
3. **Install the tools on the laptop:** Node 20+, pnpm, Docker Desktop, Git, FFmpeg, Ollama, (ComfyUI), Python for Kokoro and whisper.cpp.
4. **Check the GPU:** run `nvidia-smi` and note the VRAM. This decides All Local vs Hybrid (spike S1).
5. **Create the repo** `creatorflow-app/` and `git init`.

---

## 3. Phase by phase: what and how

### Phase 0: Setup and spikes (W1–W2)

**Goal:** prove the risky parts before investing in features.

| Step | Build | Done when |
|---|---|---|
| 0.1 | pnpm monorepo: `apps/web`, `apps/backend`, `packages/shared` (layout in [07 §1](07-Technical-Design.md)) | `pnpm install && pnpm build` passes |
| 0.2 | `docker-compose.yml`: postgres 16, redis 7 (AOF, `noeviction`), minio | `docker compose up` is healthy |
| 0.3 | CI (GitHub Actions): lint, typecheck, test, boundaries rule | Green on an empty PR |
| 0.4 | **S1** GPU benchmark | Table of speeds → choose the default preset |
| 0.5 | **S2** Motion HTML → MP4: Claude writes 5 scenes → Playwright `seek(t)` frame capture → FFmpeg | 5/5 render, re-render gives identical frames |
| 0.6 | **S4** crash-safe skeleton: one NestJS endpoint + outbox + one BullMQ job; `kill -9` tests | No lost job, no duplicate job |
| 0.7 | **S5** publish: YouTube private upload + IG test container → publish, crash in between | Exactly one post, with a platform ID |
| 0.8 | S3 (script quality) and S6 (voice alignment) | Choose the default script model; drift < 100 ms |

**Gate M0:** go/no-go per [05-POC §4](05-POC.md).

### Phase 1: Foundation (W2–W3)

**Goal:** log in, create a client and a project.

1. **Prisma schema v1:** users, workspaces, workspace_members, clients, brand_kits, projects, settings, audit_logs ([08](08-Data-Model.md)).
2. **Backend `platform/`:** config (Zod-validated env), Prisma, Redis, logger (Pino), Sentry, `/health`.
3. **`main.ts` with ROLE:** `api` starts HTTP and WebSocket; `worker` starts processors; `all` starts both.
4. **auth module:** login, sessions, RBAC guards (ADM / EDT / CLI roles).
5. **workspace module:** CRUD for clients, brand kits and projects.
6. **Encrypted secrets** (AES-GCM, key from env) for provider and social tokens.
7. **Frontend shell:** Next.js app, light/dark tokens ported from the prototype, sidebar, login, projects page.

**Done when:** login → create a project works, and the RBAC tests are green.

### Phase 2: Orchestration core (W4–W6) — the heart of the system

**Goal:** a crash-safe pipeline running on **fake providers**.

1. Tables: workflow_templates, workflow_runs, workflow_steps, step_tasks, step_events, run_commands, outbox_events.
2. **State machine** in `packages/shared` (step states and transitions, [07 §2](07-Technical-Design.md)).
3. **Race-free transitions:** `UPDATE … WHERE id=? AND state=?`; act only if one row changed.
4. **Transactional outbox:** write the state change and the event in one transaction. A relay moves unsent rows into BullMQ with `jobId = outbox id`.
5. **Queues:** orchestration, ai-cloud, ai-local, render, publish, analytics, maintenance ([06 §6](06-Solution-Architecture.md)). Stalled settings: lock 60 s, `maxStalledCount` 2.
6. **Reconciler** (every minute): finds steps stuck in Postgres with no job in Redis and requeues them.
7. **Commands:** Pause / Stop / Skip / Retry / Regenerate.
8. **Human gates:** the niche choice and approval wait as `awaiting_input`.
9. **Live status:** Socket.IO with the Redis adapter. Workers publish, the API pushes to browsers.
10. **Automation Studio screen** on real data, plus Bull Board for admins.

**Done when:** chaos tests CH-01, 02, 04, 05, 06 pass (kill the worker or Redis mid-run, and nothing is lost or duplicated).

### Phase 3: AI gateway (W6–W7)

**Goal:** every AI call goes through one router, with a Local/Cloud toggle and a budget cap.

1. **Adapter interface** ([07 §7.1](07-Technical-Design.md)): `capabilities`, `estimateCost`, `invoke`, `health`.
2. Adapters: Gemini, Groq, Claude, Cloudflare, Ollama, ComfyUI, Kokoro, whisper.cpp (plus Fake for tests).
3. **Router:** preset → ordered list → skip if the circuit is open, out of quota, or paid while paid is not allowed → call → fall back.
4. **Circuit breakers and rate limits** stored in Redis.
5. **Budgets:** reserve before a paid call, settle after, release on failure.
6. **AI Model Settings page:** a toggle per kind of work, presets, and spend.

**Done when:** TC-AI-*, TC-BUD-* and CH-07/08/10 pass.

### Phase 4: Content steps (W7–W9)

Build each step as a processor: **input → router call → validate with a Zod schema → save a version → emit next.**

1. Niche suggestions (human gate) → 2. Research → 3. Ideas → 4. Script (versions, languages) → 5. Storyboard (scenes) → 6. Voice (Kokoro/Gemini TTS) + word timings (whisper.cpp).

**Done when:** a real Hybrid run produces a script, a storyboard and a voice track.

### Phase 5: Visuals and render (W9–W12) — the biggest phase

1. **Cheap mode:** scene image (ComfyUI/Cloudflare FLUX) → FFmpeg Ken Burns zoom/pan, or Pexels clips.
2. **Motion mode:** Claude Sonnet 5.5 writes HTML against the contract → validate in a sandbox (Playwright) → repair loop → checkpointed frame capture → MP4. Includes preview and Download HTML/MP4.
3. **Premium mode:** Wan adapter (Replicate) per scene.
4. Per-scene **fan-out** with BullMQ Flows (one child job per scene).
5. **FFmpeg assembly:** scenes + voice + music + burned-in captions, 9:16, loudness normalized.
6. **QC step:** duration, black frames, audio levels, caption sync, safe areas.
7. **Video Studio screen:** scene list, retry one scene.

**Done when:** E2E-01/02/03, TC-MOT-* and CH-11 pass. **M2: the first real video.**

### Phase 6: Approval portal (W12–W13)

1. Signed review links (expiring, scoped to one video).
2. Mobile-first portal: player, timestamped comments, Approve / Request changes.
3. **Approval is bound to a `media_version` id.** A new render invalidates the approval.
4. Request changes → revision → regenerate only the affected steps.

**Done when:** TC-APR-* and E2E-05 pass. **M3.**

### Phase 7: Publishing (W13–W15)

1. OAuth for YouTube, Instagram, Facebook and Threads; tokens encrypted; refresh handled.
2. **Publish attempt state machine:** record the intent → upload (resumable) → confirm with the platform ID. The reconciler checks the platform before any retry, so nothing is posted twice.
3. Per-account limits (`publish` queue group key), scheduling, a missed-slot policy.
4. Calendar / schedule screen.

**Done when:** TC-PUB-*, CH-09/12 and E2E-06 pass on test accounts. **M4.**

### Phase 8: Analytics (W15–W16)

Nightly metric pulls per post → analytics_snapshots → dashboard charts, plus cost vs performance per video.

### Phase 9: Hardening and Beta (W16–W18) → GA (W19–W20)

Full chaos suite, load tests, security review ([11](11-Security-Privacy.md)), nightly backups to R2 plus a restore drill, alerts (email/Telegram), Ops page, runbooks. Beta with 2 pilot clients → UAT → go-live checklist ([15 §8](15-Operations-Runbook.md)).

---

## 4. How to build each feature (repeatable recipe)

For every module or step, follow the same loop:

1. **Schema:** Prisma model + migration.
2. **Contract:** Zod DTOs and events in `packages/shared` or `modules/<x>/public/`.
3. **Service:** logic in `internal/`, imported by other modules only through `public/`.
4. **Processor** (if it is async): idempotent; conditional state update first; output saved as a new version.
5. **API endpoint + WebSocket event.**
6. **UI screen:** must reach and then exceed its prototype view (see §4.1), using real data.
7. **Tests:** unit + integration; chaos test if it touches state.
8. **Update the traceability matrix** ([17](17-Traceability-Matrix.md)).

### 4.1 The real app must beat the prototype

The prototype (POC-1) is the **floor**, not the target. A screen counts as done only when:

1. **Parity:** it does everything its prototype view does, at the same visual quality and in both themes.
2. **Beyond the prototype:** it adds what a simulation can't, such as:
   - real, live data;
   - per-step cost, timing and attempts;
   - recovery after a crash or reconnect;
   - keyboard and screen-reader support;
   - mobile layouts;
   - empty, loading and error states.

| Prototype screen | Real screen | Phase | Status |
|---|---|---|---|
| Dashboard | `/`: KPIs, recent projects, live active runs | 1–2, then charts in 8 | Partial: charts wait on Phase 8 data |
| Automation Studio | `/runs/[id]` | 2 | **Beyond the prototype.** Run bar, 13-step canvas, inspector, filterable run log. Extras: live updates, per-step cost and timing, per-scene retry, follow mode, mobile layout |
| Niche Discovery | `/projects/[id]/niche` + Studio gate | 2, 4 | **Beyond the prototype.** Versions, sort, filter, search, pick at the gate, regenerate with guidance |
| Content Research, Script Studio, Storyboard Studio | `/projects/[id]/research`, `/script`, `/storyboard` | 4 | **Beyond the prototype.** Trend sources, choose an idea; script versions, compare, restore, length and hook checks, banned-word highlighting, Hindi; scene editing and per-scene regenerate, timeline, out-of-date warnings. Gaps: per-section script regenerate, storyboard version history |
| Voice Studio | `/projects/[id]/voice` | 4 | **Beyond the prototype.** Real local Kokoro voice (no API key), Whisper word timings, karaoke highlighting, waveform, preview, project voice. Gaps: takes list, per-line regenerate (FR-VO-03) |
| AI Video Studio | Video page: scene list, timeline, QC | 5 | Not started |
| Media Library | Media page (presigned uploads) | 5 | Not started |
| Client Approval and Review portal | Approval queue and `/review/[token]` | 6 | Not started (interim internal approve in Phase 2) |
| Content Calendar, Social Accounts | Calendar and accounts pages | 7 | Not started |
| Analytics | Analytics page | 8 | Not started |
| AI Model Settings | `/ai` "AI models" | 3 | **Beyond the prototype.** Prototype parity (providers per capability, masked keys, test and replace, health) plus: presets that know the machine has no GPU, per-capability mode and fallback order, a "used next" marker, circuit-breaker and quota state, a simulation lab, budget and spend (caps, held amount, alerts, spend by provider, job, client or day), Studio gate cards, phone layout |
| Team, Billing, Settings | `/team`, `/billing`, `/settings` | 1, billing in 9 | **Done, beyond the prototype.** Billing: plan usage, spend KPIs, monthly spend, categories, client budgets, plan cards, plus simulated checkout (test cards), prorated upgrades, renewals with overage, past-due recovery, printable invoices, client cost statements with markup + CSV |

## 5. Non-negotiable rules (from the ADRs)

- Postgres is the truth; Redis is rebuildable.
- No state change without an outbox row in the same transaction.
- No paid AI call without a budget reservation.
- No publish without an approval of that exact version, and no publish retry without checking the platform first.
- Modules talk only through `public/` and events.
- Build against **Fake providers** first; add real providers afterwards.

## 6. Suggested first week (concrete)

| Day | Work |
|---|---|
| Mon | Submit YouTube + Meta approvals; get keys; run `nvidia-smi`; create the monorepo |
| Tue | Docker Compose (pg, redis, minio); NestJS skeleton with ROLE; Next.js skeleton; CI |
| Wed–Thu | Spike S4: outbox + BullMQ + kill -9 tests |
| Fri | Spike S2: Claude → Motion HTML → Playwright → MP4 |
| Week 2 | S5 publish spike, S1/S3/S6, go/no-go meeting |
