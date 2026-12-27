# 21 · Progress Log

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Running record of build progress |
| Started | 2026-11-25 |
| Plan | [20-Build-Guide](20-Build-Guide.md) |

How to use: update the **status board** when a step changes state, and add a dated entry to the **journal** (newest on top) for every work session: what was done, decisions, blockers, next step.

Status: ⬜ Not started · 🟡 In progress · ✅ Done · ⛔ Blocked

---

## 1. Status board

### Phase 0: Setup and spikes
| Step | Task | Status | Date | Notes |
|---|---|---|---|---|
| 0.0 | Docs pack (01–19) + Build Guide (20) + Progress Log (21) | ✅ | 2026-11-25 | Baseline docs ready |
| 0.A | Submit YouTube API audit | ⬜ | | Day-1 task, long lead time |
| 0.B | Submit Meta App Review (IG / FB / Threads) | ⬜ | | Day-1 task, long lead time |
| 0.C | Provider keys (Gemini, Groq, Cloudflare, Anthropic, Pexels, Pixabay) | ⬜ | | |
| 0.D | Install tools (Node, pnpm, Docker, FFmpeg, Ollama, Python) | ⬜ | | |
| 0.1 | pnpm monorepo `creatorflow-app/` | ✅ | 2026-11-25 | apps/backend (NestJS, ROLE), apps/web (Next.js 15), packages/shared. Typecheck + build green |
| 0.2 | Docker Compose (Postgres, Redis, S3 storage) | ✅ | 2026-11-25 | PG :5433, Redis :6380, RustFS :9000/9001, bucket `media`. `/health` → ok |
| 0.3 | CI pipeline | 🟡 | 2026-11-26 | Two jobs: build (boundary check, typecheck, build) and backend tests with Postgres + Redis services. **Every step passes locally**; it runs on GitHub once the repo is pushed |
| 0.4 | S1 GPU benchmark | ✅ | 2026-11-25 | **No NVIDIA GPU** (Intel Iris Xe, i5-1135G7, 32 GB). Local images, video and LLM not viable → **Hybrid default, cloud images/text**. Local: Kokoro voice, Whisper, render. Report: `spikes/s1-gpu-check/REPORT.md`. ⚠️ Confirm this is the production laptop |
| 0.5 | S2 Motion HTML → MP4 | 🟡 | 2026-11-26 | Harness **done and passing** on a reference scene: determinism fixed, 60 s renders in 78–109 s (target ≤ 180), negative tests pass. ⛔ **Claude part blocked: API account has no credits.** `spikes/s2-motion-render/` |
| 0.6 | S4 Crash-safe pipeline skeleton | ✅ | 2026-11-25 | **PASS** — CH-01, 04, 05, 05b, 06 all green. Exactly 8/8 outputs and charges every time. Code + REPORT.md in `creatorflow-app/spikes/s4-crash-safe/` |
| 0.7 | S5 Publish to test accounts | ⬜ | | Go/no-go critical |
| 0.8a | S6 voice alignment | ✅ | 2026-11-25 | **PASS** — drift 6 ms, worst 10 ms after onset snapping (raw Whisper: 102 ms drift, 335 ms worst). Kokoro 1.47× real time on CPU. `spikes/s6-voice-alignment/` |
| 0.8b | S3 script quality | ⬜ | | Needs Gemini, Groq, Anthropic keys |
| M0 | Go / no-go decision | ⬜ | | |

### Phases 1–9
| Phase | Name | Status | Started | Finished | Milestone |
|---|---|---|---|---|---|
| 1 | Foundation | ✅ | 2026-11-26 | 2026-11-26 | **Exit criteria met:** login → create project works in a real browser (12/12 smoke steps); RBAC and security tests green (27/27, stable over repeated runs) |
| 2 | Orchestration core | ✅ | 2026-11-26 | 2026-11-26 | **M1 crash-safe pipeline met:** TC-ORC-01…10 green (43/43 API tests, 3 runs in a row); chaos CH-01/02/04/05/05b/06 pass twice in a row against the real app; Automation Studio browser test 9/9 |
| 3 | AI gateway | ✅ (simulation) | 2026-11-26 | 2026-11-26 | **Done in simulation mode:** TC-AI-01…07, TC-BUD-01…04, CH-07/08/10 green (63/63 API tests, repeated runs); AI models browser test 11/11. Live adapters wait for real keys |
| 4 | Content steps | ✅ | 2026-11-26 | 2026-11-26 | **Done:** a Hybrid run produces niches, ideas, a script, a storyboard and a **real local voice track** (Kokoro + Whisper timings) in the browser. 97/97 API tests (repeated runs), browser tests 50/50. Text is still simulated until keys |
| 5 | Visuals and render | ✅ | 2026-11-26 | 2026-11-26 | **M2 first real video met:** a Motion video written, rendered at 1080×1920, assembled with captions, QC-checked, approved and played in the browser. **138/138 API tests** (Phases 1–5, media, render) and **browser tests 67/67** (smoke 12, AI settings 11, automation 9, content 18, video 17), all after the app-shell redesign. Text and video providers still simulated until keys |
| 6 | Approval portal | ✅ | 2026-11-26 | 2026-11-26 | **M3 met:** on a phone, a client commented at a timestamp, requested changes, the team re-rendered, and the client approved the new version; the run continued and completed (approval browser test 22/22). TC-APR-01..04 and E2E-05 green; **151/151 API tests**. Review emails not sent yet (copy link) |
| 7 | Publishing | ✅ (simulated platforms) | 2026-11-26 | 2026-11-26 | **M4 met on simulated platforms:** a client approved, the run's Publish step posted to YouTube + Instagram, both reached Published only with the platform id, and the permalinks opened (publishing browser test 20/20). TC-PUB-01..06, CH-09, CH-12 and E2E-06 green; **API tests 166/166** (Phases 1–7). Real platforms wait for app credentials |
| 8 | Analytics | ✅ (simulated platforms) | 2026-11-26 | 2026-11-26 | **Done:** daily pulls per published post for 30 days (idempotent upsert, backfill after downtime), Analytics page (KPIs vs previous period, daily views by platform with tooltips + table view, campaigns with views per $, top content, CSV), cost vs performance on the project page. **174/174 API tests in one run**; analytics browser test 14/14 |
| 9 | Hardening and Beta | 🟡 built (simulation) | 2026-11-26 | | **Hardening done, Beta not started:** alerts (email/Telegram, simulated without keys), Ops page, audit log, encrypted backups + a passed restore drill, CH-13/14, health probes, review e-mails + reminders, security fixes (Next 15.5.29, headers, limits), WCAG AA on 28 screens × 2 themes, **Billing & usage** (simulated payments). API: Phase 9 14/14, billing 11/11. Chaos 9/9. **M5 Beta waits for** real keys, 2 pilot clients and UAT |
| SaaS-A | Multi-tenant foundation | ✅ | 2026-11-27 | 2026-11-27 | **Done:** self sign-up with email verification, password reset, 72 h email invites, one account in many workspaces with a switcher, Owner role, per-workspace deactivation, suspended-workspace and no-workspace screens, Bull Board for platform super admins only. API 221/221 (incl. new tenancy suite 15/15); browser smoke (sign-up → 2nd workspace → switch → verify → invite → accept) passes with no console errors |
| SaaS-B | Admin Panel | ✅ | 2026-11-27 | 2026-11-27 | **Done:** `/admin` for the platform operator. Overview KPIs and 30-day charts; workspaces (search, filters, detail with usage vs limits, members, runs, billing, audit, Manage: plan, trial, limit overrides, AI caps); create customer + owner invite; suspend / reactivate / soft delete; users (ban, sign out everywhere, reset link, platform role, reset 2FA); cross-tenant runs, usage, billing, ops (system alerts, queues, backups, drills, platform e-mails) and audit with CSV; read-only 30-min support view; TOTP for staff (required in production). API 231/232 in one run (the one miss was the Phase 3 CH-07 timing test, which passed 20/20 on re-run), incl. new platform suite 11/11; browser smoke over every Admin page incl. support view, suspend, TOTP setup + gate on phone width ([ADR-010](16-ADRs.md)) |
| SaaS-C | Plan enforcement + fairness | ✅ | 2026-11-27 | 2026-11-27 | **Done:** soft block at 100% (402 `PLAN_LIMIT` with resource, used, limit and upgrade) for new videos, clients, social accounts and seats; super-admin `limitOverrides`; 7-day past-due grace; running work never stopped; per-workspace `maxConcurrentRuns` fairness in the orchestration worker; Billing shows the effective limits (`GET /billing/limits`). phase11 **7/7 ×3**, regression **54/54**, ADR-011 |
| SaaS-E | Docs and bookkeeping | ✅ | 2026-11-27 | 2026-11-27 | **Done:** BRD/PRD scope (v1 SaaS), FRD +31 requirements (TEN, BIL, ENT, PLAT, GA) and 4 new business rules, data model (0013–0017), API spec (§2.1 rewritten, §2.9–2.11 new, error codes, rate limits), security (RBAC with Owner and platform roles, SaaS threat model, audit), traceability (130 FRs, 129 with tests). ADR-010/011 |
| F1 | Onboarding + lifecycle emails | ✅ | 2026-11-27 | 2026-11-27 | **Done:** Get started checklist (8 steps from real data, hide) on the dashboard; lifecycle emails (welcome, first-run nudge, trial ending, payment reminders days 0/3/6, weekly digest with opt-out + preview), each sent once. API phase13 **6/6**, phase9 + billing **25/25**, browser onboarding **6/6** |
| F4 | Git + CI safety net | ✅ (no commits yet: owner's OK pending) | 2026-11-27 | 2026-11-27 | **Done:** the existing repo (created 2026-11-25, 0 commits) reviewed. `.gitignore` was letting 550 files / ~250 MB of `.next-prod` cache and any `.env.*` through: fixed (948 → 399 files). New `scripts/check-secrets.mjs`. CI hardened: secret scan, Playwright Chromium for render tests, RustFS pinned by digest, concurrency, timeouts, least-privilege token. Locally: secrets clean, boundaries OK, typecheck OK, lockfile frozen OK, full backend suite **268/269** (1 load flake, see journal) |
| F3 | Real payments (Razorpay) | ✅ (needs Razorpay keys) | 2026-11-27 | 2026-11-27 | **Done:** Razorpay Payment Links provider (card, UPI, netbanking), signed browser return + webhook applied once, amount check, renewals as invoices paid by link, "Pay now" wording on Billing and in reminder emails. **5/5** against a local fake of the Payment Links API; billing + phase13 + launch + phase11 **32/32**; browser billing **10/10** |
| F2 | Real Claude adapter | ✅ (needs a funded key) | 2026-11-27 | 2026-11-27 | **Done:** official `@anthropic-ai/sdk` 1.8.0 adapter for Claude Haiku/Sonnet/Opus 5.5; the gateway text path now reaches live adapters (content steps + Motion HTML); streaming, adaptive thinking, cacheable system prompt, cache-aware billing, error mapping. **8/8** against a local fake of the Messages API (incl. end to end with `AI_SIMULATE=false`); phase3 + phase4 **37/37**. Goes live with a key that has credits |
| GA | Go-live | 🟡 ready to sign | 2026-11-27 | | **Software done; sign-offs pending:** Admin › Launch measures and records the go-live checklist (25 items) and the Business Owner's decision (refused while anything required blocks); UAT feedback per video; AI-content labels on posts (NFR-CMP-04); draft privacy/terms/data deletion pages + Meta deletion callback; production stack (Docker images, Cloudflare Tunnel, Redis password) and a start-up guard. GA API 8/8, GA browser 8/8. **M6 waits for** platform approvals, real keys, pilots/UAT and the sign-offs |
| SM-A | Story Mode phase A ([37](37-Story-Mode-Plan.md)) | ✅ built (branch `feature/story-mode`, not merged) | 2026-12-24 | 2026-12-24 | Story writer + bible + chapters-as-videos (16:9), versioned chapter scripts, run one/all chapters, web pages. story.spec 8/8; phase2/phase4/g3-formats/stage4/stage7/multi-video-p1 green. Phases B (multi-voice), C (join), D (consistency) next |
| SM-B | Story Mode phase B: multi-voice ([37](37-Story-Mode-Plan.md) §7) | ✅ built (branch `feature/story-mode`, not merged) | 2026-12-24 | 2026-12-24 | Each line in its speaker's voice (one speech call per turn, joined, one alignment), speaker-aware captions, per-line voice on line regenerate, voice change re-scripts affected chapters, "Hear" previews. story.spec 13/13; 12 voice/caption/render/contract suites 104/104 |
| SM-C | Story Mode phase C: join chapters ([37](37-Story-Mode-Plan.md) §8) | ✅ built (branch `feature/story-mode`, not merged) | 2026-12-24 | 2026-12-24 | Approved chapters joined into a "full story" video (stream copy, one -14 LUFS pass, chapter marks in the MP4 and a YouTube description), full-story QC, own approval → normal publishing. Migration 0091. story.spec 18/18; approval/publishing/render/voice suites 138/138 |
| HM | Home mode switch: All · Shorts · Story · Audio | ✅ built (branch `feature/story-mode`, not merged) | 2026-12-25 | 2026-12-25 | `projects.kind` (migration 0094), `/dashboard?mode=`, `/projects?kind=`, `projectKind` on runs; segmented switch on the dashboard, app-wide: sidebar Create group, mode badge, project switcher and Projects page follow it; kind marks on projects. Audio is a "Soon" preview. home-modes.spec 5/5; phase6/7/8 36/36; e2e/home-modes.mjs all checks |
| AM-A | Audio Mode phase A: episodes ([39](39-Audio-Mode-Plan.md)) | ✅ merged into dev (`8343ff5`) | 2026-12-26 | 2026-12-28 | Episode writer (one AI call, repair, simulator), `episodes` table (migration 0120), one audio project + video per episode, run voice → edit (music bed, ducking, −16 LUFS master, MP3 with chapters/tags/cover, 16:9 waveform video) → QC → approval. Web: Audio mode live on the dashboard, Episodes list, New episode, episode workspace. audio.spec 14/14; home-modes, g6-schema-lint, phase10-tenancy, story, phase5 63/63 |

### AI Video Styles (docs/34) — branch `feature/video-styles`
| Phase | Name | Status | Date | Notes |
|---|---|---|---|---|
| VS-0 | Style benchmark (real renders, blind ranking) | 🟡 harness ready | 2026-12-09 | `pnpm --filter @cf/backend style-bench` estimates for free (192 calls ≈ $133). **Waits for** a funded `FAL_KEY` and the owner's OK to spend up to $150 (`-- --run`) |
| VS-1 | Foundations: style catalog, fal.ai adapters, style routing | ✅ | 2026-12-09 | 12 styles × 3 tiers, 11 fal models (FLUX Kontext, Kling, Veo, Hailuo, Wan, Seedance), one key per vendor (key groups), platform `FAL_KEY`, provider contract 1.3.0. Tests 19/19 + regression suites green |
| VS-2 | Styles in the pipeline | ✅ | 2026-12-09 | Style on project/video (migration 0080), run keeps its resolved route, storyboard writes in the style, keyframes + hero clips on the style's models, FFmpeg finishing passes, new code-lane kits `comic_panel` and `lowpoly_3d`. Tests 29/29 + 9 regression suites green |
| VS-3 | Credits | ✅ | 2026-12-09 | Wallet, append-only ledger, run holds, packs (migration 0081); plan grants and tier gating; `GET /styles`, `/credits/*`; 402 `CREDITS_NEEDED`; pack checkout on the existing billing (simulated / Razorpay link, `credits` invoice). Ledger = ai_usage in tests. Tests 7/7 + 10 regression suites green |
| VS-4 | Style UX | ✅ | 2026-12-09 | Style gallery (12 animated previews), tier switch with plan locks, AI-motion slider, live credit estimate; project default (Style page) and per-video style (video page); Credits panel in Billing; top-up dialog on 402. Browser check `e2e/video-styles.mjs` 8/8 |
| VS-5 | Quality loop | ✅ | 2026-12-09 | Safe zones (shared), scene judge `scene-qc@3` (style adherence + UI overlap), QC "not checked" list, pilot → style lock → series, post kit per render, own-voice upload (migration 0082). Tests 7/7 + 13 regression suites (103 tests) green |
| VS-6 | Mobile | 🟡 M0 ✅, M1–M4 to do | 2026-12-10 | [35-Mobile-App-Plan.md](35-Mobile-App-Plan.md). **M0:** app sign-in tokens (B1, migration 0083), lite Studio view (B5), `apps/mobile` Expo app with sign-in and home. Tests 8/8 + app unit tests 5/5. Store-billing decision D-M1 for the owner |

---

## 2. Decisions log
| Date | Decision | Why | Ref |
|---|---|---|---|
| 2026-11-25 | Start with Phase 0 spikes before any feature work | De-risk Motion render, crash safety, publishing first | [05-POC §4](05-POC.md) |
| 2026-11-25 | Code lives in `AI-Agent/creatorflow-app/` (sibling of `creatorflow/`) | Keeps docs and prototype separate from production code | [07 §1](07-Technical-Design.md) |
| 2026-11-25 | RustFS instead of MinIO for local S3 storage | MinIO images are no longer publicly pullable (Docker Hub and quay.io both refuse); RustFS speaks the same S3 API. Prod target is still Cloudflare R2 | [06 §8](06-Solution-Architecture.md) |
| 2026-11-25 | Host ports: Postgres 5433, Redis 6380 | 5432 used by a native Windows Postgres; 6379 used by another project's container (`tfs_redis`) | — |
| 2026-11-25 | Raw `pg` + `ioredis` for the health check; Prisma comes in Phase 1 | Keep the scaffold minimal | — |
| 2026-11-25 | One monorepo (web + backend + shared) | Shared types, one PR per feature, one CI; fits the modular monolith | [ADR-001](16-ADRs.md) |
| 2026-11-26 | Start **Phase 1 before M0** go/no-go | All remaining spikes wait on external inputs (credits, keys, test accounts). Phase 1 (auth, workspace, projects) is needed whatever the spike outcome, so there is no risk of wasted work | [13](13-Project-Plan.md) |
| 2026-11-26 | Prisma **6.19** + NestJS **10** (not the newest majors) | Stable, well-known APIs; Prisma 7+/8 and Nest 11+/12 changed a lot | — |
| 2026-11-26 | Sessions: opaque 256-bit token in an HttpOnly, SameSite=Lax cookie; only its SHA-256 is stored; CSRF token bound to the session; 7-day sliding expiry | Matches docs/11 §3.1. A database leak does not expose live sessions | [11](11-Security-Privacy.md) |
| 2026-11-26 | Audit log made append-only with a **database trigger** (rejects UPDATE/DELETE) | Enforced even if app code has a bug; simpler than a separate DB role for v1 | [08 §3.8](08-Data-Model.md) |
| 2026-11-26 | Emails stored lowercase, enforced by a CHECK constraint (migration 0002) | A test showed mixed-case emails would never match at login | — |
| 2026-11-26 | Team invites return a **one-time password** shown once to the admin | There's no email delivery yet (that comes with the notifications module) | [09 §2.1](09-API-Spec.md) |
| 2026-11-26 | Web calls the API **same-origin** via a Next.js rewrite (`/api/v1` → :4000) | Keeps the session cookie first-party and needs no CORS; production uses a reverse proxy the same way | — |
| 2026-11-26 | Module boundary rule enforced by `scripts/check-boundaries.mjs` in CI (not an ESLint plugin) | Zero config; fails CI on any import into another module's internals | [ADR-001](16-ADRs.md) |
| 2026-11-26 | Spikes use their own database `creatorflow_spikes`; tests use `creatorflow_test` (reset each run) | Spike tables in the app database blocked Prisma's first migration | — |
| 2026-11-26 | Render worker: Chromium `--disable-partial-raster --force-color-profile=srgb`; CDP JPEG q90 capture; 150-frame segments rendered by 3 parallel pages, joined with `-c copy` | Without the flag frames differed by seek history; PNG capture was 6× slower; segments give parallelism **and** checkpoint/resume (TC-MOT-07) with one mechanism | S2 |
| 2026-11-26 | Determinism is defined on the real render path (full re-render, any parallel layout, every frame bit-identical); random backward scrubbing is not required to be bit-exact | Long backward-jump chains can differ slightly on text scaled by transforms; only preview scrubbing does that | S2 |
| 2026-11-25 | Default preset **Hybrid**; images, text and premium video go to the cloud; the All Local preset is disabled when there's no GPU | S1: no NVIDIA GPU on the laptop | [05 §4](05-POC.md), S1 |
| 2026-11-25 | Voice: keep **Kokoro local first** even though it misses the 30 s target (86 s) | Free, background work, fine at 10–30 videos/week; Gemini TTS remains the fallback | S1/S6 |
| 2026-11-25 | Captions = **script text + Whisper timings + onset snapping** (alignment, not recognition) | Raw Whisper starts words up to 335 ms early after pauses and misspells some words; snapping brings drift to 6 ms | S6 |
| 2026-11-25 | Steps carry `job_id` (owning job); only that job may execute or finish the step | Lets the reconciler safely supersede a lost job; stale jobs become no-ops. Carry into the Phase 2 data model | S4 |
| 2026-11-25 | BullMQ pinned to 5.x (~5.81) | Stable, well-known API; 6.x evaluated later | S4 |
| 2026-11-25 | Scalability strategy: scale processes, not services | Load is background work; stateless API + per-queue workers + multi-tenant scale far; extract modules only on measured need | [ADR-009](16-ADRs.md) |
| 2026-11-26 | Scene fan-out goes through the **outbox**, one job per scene; no BullMQ Flows | Same crash-safety path as every step; a per-scene retry is just a new job; Flows' parent/child state lives only in Redis, so a Redis wipe (CH-05) would lose it | [07 §2](07-Technical-Design.md) |
| 2026-11-26 | Pipeline templates (full, scriptvoice, topic, custom) live in code (`packages/shared/src/pipeline.ts`), not the database | Shared by web and API, type-checked; a DB table only when users can make templates | — |
| 2026-11-26 | Interim **internal approval** endpoint (admin only, `ALLOW_INTERNAL_APPROVAL`, off in production) | Lets the full pipeline be tested before the Phase 6 client portal; removed then | [09](09-API-Spec.md) |
| 2026-11-26 | Live status: Socket.IO at `/ws` (websocket only, Origin allow-list, session-cookie auth); each API instance subscribes to Redis pub/sub; no Socket.IO Redis adapter | Workers publish to Redis, so every API instance already sees every event; the UI refetches authoritative state from Postgres after events and on reconnect | [09 §4](09-API-Spec.md) |
| 2026-11-26 | Bull Board at `/api/v1/admin/queues`, admin session only | Queue visibility for operators without another service | — |
| 2026-11-26 | Workers close the Redis connections they open on shutdown | BullMQ does not close connections passed in; leaked one per restart and hung Jest | — |
| 2026-11-26 | **Retry and Resume re-issue jobs for deferred scenes** (`queued` / `failed_retryable`) with a fresh job id | The Studio browser test showed scenes queued when the run failed were left waiting ~45 s for the reconciler; a new job id makes any old job unable to claim the task, so there is no double execution | TC-ORC-03 |
| 2026-11-26 | **The real web app must match, then beat, the prototype on every screen** | The prototype is what stakeholders saw; the production app cannot look like a step back. Parity table in the Build Guide | [20 §4.1](20-Build-Guide.md) |
| 2026-11-26 | Tailwind colours defined with `color-mix(… <alpha-value> …)` | Opacity modifiers (`border-bad/40`) silently produced nothing with plain `var()` colours | — |
| 2026-11-26 | **Phase 3 built in simulation mode first** (`AI_SIMULATE=true`): the whole gateway is real; only the provider call itself is simulated, with realistic latency, usage and prices. A provider without a key uses an automatic dummy key | Owner's request: run everything on dummy keys now, add real keys later. Live adapters plug into `LIVE_ADAPTERS` with no other changes | [10 §8](10-AI-Model-Strategy.md) |
| 2026-11-26 | Provider catalog (capability, tier, price, limits, licence) is code in `packages/shared/src/ai.ts`, not a `provider_configs` table | One source for router and UI; editable prices (FR-AI-07, a "should") deferred until someone needs to edit them | [08 §3.6](08-Data-Model.md) |
| 2026-11-26 | API keys are **per workspace** (`provider_keys`, AES-256-GCM), not on the global provider config | Multi-tenant: one agency's key must never pay for another's calls. Circuit breakers and quotas are per workspace for the same reason | [11](11-Security-Privacy.md) |
| 2026-11-26 | A capability's **mode is the most expensive tier allowed** (local ⊂ cloud free ⊂ cloud paid); the ordered list sets priority | Matches docs/10 §3 presets (e.g. Hybrid text: Gemini → Groq → Haiku); "no paid unless allowed" is a single comparison | [10 §3](10-AI-Model-Strategy.md) |
| 2026-11-26 | No provider / budget blocked → the step **waits at a gate** (`no_provider`, `budget_reached`) and Retry continues it; when every allowed provider keeps failing, the retries run first and then the step waits instead of failing | A provider outage or a budget is fixed by a person, not by retrying content; the run must never spend past a cap or silently go paid | TC-AI-03, FR-BUD-02 |
| 2026-11-26 | Budget holds are settled **in the same transaction as the `ai_usage` row**; every budget-row lock is taken in id order | Budget spend always equals the ledger; one global lock order removes the reserve/settle deadlock seen under load | TC-BUD-02 |
| 2026-11-26 | Captions (`transcribe`) are routed for the Edit step; the Video step uses the `video` capability for every video mode for now | Phase 5 splits Video by mode (Cheap → local Ken Burns, Motion → `motion_html` + render, Premium → `video`) | [10 §2](10-AI-Model-Strategy.md) |
| 2026-11-26 | One `ai-cloud` queue for all provider calls in Phase 3 (no `ai-local` queue yet) | Real local engines arrive in Phase 5; until then the split adds nothing | [07 §7.2](07-Technical-Design.md) |
| 2026-11-26 | **Content rows are written in the step's own transaction** (`NodeResult.persist`), keyed by `<stepId>:r<regen>` | A script, scenes, usage rows and budget settlement commit together or not at all; a retried or duplicate job never makes a second version | [07 §3](07-Technical-Design.md) |
| 2026-11-26 | Versioned prompts in code (`niche@1`, `research@1`, `script@1`, `storyboard@1`, `scene@1`), each with a Zod schema, **one repair attempt**, then `BadOutputError`; a deterministic simulator answers while there are no keys | docs/10 §6. Real models plug in behind the same prompts | [10 §6](10-AI-Model-Strategy.md) |
| 2026-11-26 | Research text is fenced in `<untrusted_data>` (tags inside it neutralised) and the system rule says "data only"; a simulated injection signal runs on every research step | FR-RES-02 / TC-SEC-04 | [11](11-Security-Privacy.md) |
| 2026-11-26 | Scripts, storyboards and voice tracks are **immutable versions**; editing a scene makes a new storyboard version; downstream items show "out of date" when their source changed | History, compare and restore for free; later steps can't silently use mismatched inputs | [08 §3.4](08-Data-Model.md) |
| 2026-11-26 | **Voice is real now, with no key:** local Kokoro-82M + Whisper (`onnx-community/whisper-base_timestamped`) in a long-lived **worker thread**; captions keep the script words, Whisper gives only the timings | Free and private; the worker thread keeps the BullMQ lock renewals running during ~90 s of synthesis | S6, [10 §2](10-AI-Model-Strategy.md) |
| 2026-11-26 | Whisper runs in **20 s windows with a 3 s stride** (not 30/5), with an automatic retry on 15 s windows if timings look collapsed | transformers.js 3.8 dropped the first window's word timestamps on a 57 s track (83 words stuck at 29.98 s); 20/3 timed all 152 words | — |
| 2026-11-26 | Voice step timeout 20 min | Kokoro runs ~1.6× real time on this CPU; a 3-minute script needs ~5 min plus alignment | [07 §6](07-Technical-Design.md) |
| 2026-11-26 | Media in S3 (RustFS locally, R2 later) with content-addressed keys `ws/<ws>/<kind>/<sha256>`; the UI uses a same-origin `/media/:id/file` that redirects to a 5-minute signed URL | Workspace check on every access; no public objects | [11](11-Security-Privacy.md) |
| 2026-11-26 | Video by mode: **Cheap** = local Ken Burns (FFmpeg zoompan), **Motion** = AI-written HTML validated in a locked-down Chromium page, one repair, then frame-by-frame render with checkpoints, **Premium** = gateway `video` call | Cheap is free; Motion gives crisp brand text at low cost; Premium buys realism | [07 §8](07-Technical-Design.md) |
| 2026-11-26 | QC failures stop the run at a `qc_review` gate; an override needs a reason (≥ 10 chars) and is audited | A bad render never reaches the client silently, but a person can accept an intended result | FR-QC-01 |
| 2026-11-26 | Regenerating a scene's image or clip resets Edit and QC, so the final video is re-rendered and re-checked automatically | The final video can never be older than its scenes | FR-REN-03 |
| 2026-11-26 | Captions end at the voice length | The last caption lingered 0.4 s past the video and failed QC | — |
| 2026-11-26 | Orchestration tests (Phase 2) run with `simulate.fakeMedia` (instant media fakes); real rendering is covered by phase5/render specs | Real renders made 13-step orchestration tests slow and starved each other | — |
| 2026-11-26 | App shell follows the prototype: Workspace / Create / Deliver / Admin sidebar with icons, top bar (search Ctrl K, New automation, theme, avatar), 24 px page titles, content left-aligned to the sidebar up to 1440 px. Create studios open for the current project; later-phase screens show as "Soon" | User review: the real app must look like the prototype, with no centring gap | [18](18-UI-Design.md) |
| 2026-11-26 | Dashboard KPIs come from `GET /dashboard` (real counts); published/scheduled show "—" until Phase 7 | Never show fake numbers | — |
| 2026-11-26 | Review links are 256-bit random tokens; only their SHA-256 is stored and the scope (approval → one media version) comes from the database row | Same strength as an HMAC token, plus revocation, expiry and "last opened" for free; the raw link is shown once | [11 §3.2](11-Security-Privacy.md) |
| 2026-11-26 | Approval module never imports orchestration: orchestration registers a decision handler at start-up; production voids approvals inside the same transaction that creates a media version | Keeps module boundaries acyclic; an approval can never outlive its version | [07 §5.3](07-Technical-Design.md) |
| 2026-11-26 | "Request changes" keeps the run at the approval gate with reason `changes_requested`; regenerating scenes or re-rendering resets Edit → QC → Client approval, which opens a new approval for the new version | The run never continues on a version the client did not approve | FR-APR-04/05 |
| 2026-11-26 | Review emails are not sent yet; the API returns `emailed: false` and the UI makes "Copy link" the main action | No mail provider until the notifications work (Phase 9); never pretend a mail was sent | FR-APR-01 |
| 2026-11-26 | Publishing uses simulated YouTube / Instagram / Facebook / Threads (simulated OAuth consent, uploads, containers, daily limits) that keep their own records in `sim_platform_posts` | No platform app credentials yet; chaos tests can count real "platform" posts; real adapters plug in behind the same interface | [06 §7](06-Solution-Architecture.md) |
| 2026-11-26 | Postgres is the publish queue: posts are claimed with a lease (`FOR UPDATE SKIP LOCKED`), one per account at a time; an expired lease is how a crashed worker shows | Simpler than another BullMQ lane and exactly what crash recovery (CH-09) needs; state survives in the same rows | [07 §7.3](07-Technical-Design.md) |
| 2026-11-26 | Publish attempt rows: one per (version, platform, account), reused by retries; the durable handle is saved before bytes are sent; "published" only with the platform id; partial unique index on published attempts; recovery checks the handle, then a hidden `cf:` tag | No double posts across retries, timeouts and crashes (FR-PUB-06, TC-PUB-04) | [07 §7.3](07-Technical-Design.md) |
| 2026-11-26 | The approval and the SHA-256 of the exact bytes are re-checked right before upload | TC-PUB-06; a changed file never goes out under an old approval | [11 §3.3](11-Security-Privacy.md) |
| 2026-11-26 | The run's Publish step finishes with a "nothing published" note when the client has no connected accounts | Runs for clients that publish manually (or not yet connected) still complete; nothing is faked | — |
| 2026-11-26 | Analytics stores the platforms' lifetime totals per post per UTC day (unique post+day, upserted); daily numbers are differences | Re-pulls never duplicate (FR-ANL-01); a missed day is filled by the next catch-up; finished days are stable | [08](08-Data-Model.md) |
| 2026-11-26 | The "nightly" pull is a catch-up every 10 min that fills every finished day without a snapshot, plus an admin "Sync now" that also refreshes today (partial) | Survives downtime without a cron; data shows the day after publishing, or at once with Sync now | FR-ANL-01 |
| 2026-11-26 | Views per $ uses the project's run costs (sum of `cost_actual`) | FR-ANL-03 without a second cost model | — |
| 2026-11-26 | Interactive AI edits (scene regenerate, voice preview) go through the same router and budgets without a run (workspace and client caps apply, no run cap) | One path for every AI call: routing, fallback, budgets and usage stay consistent | — |
| 2026-11-26 | Alerts are rules evaluated from the database every minute (failed runs, stuck gates, queue backlog, open AI circuits, disk, backups, publish problems), deduplicated by key (the count goes up) and resolved automatically when the condition clears | No alert storms; the bell shows what is wrong now | [15 §5](15-Operations-Runbook.md) |
| 2026-11-26 | Email goes through Resend's HTTP API and Telegram through the Bot API; with no key set, every message is recorded as "Simulated" in Ops → Messages instead | Same simulation-first rule as AI and publishing; nothing pretends to be sent | — |
| 2026-11-26 | Backups: `pg_dump` (through `docker exec` here) → AES-256-GCM → S3 bucket `backups` (RustFS now, R2 later); keep 30 daily + 12 monthly; a restore drill restores into a throwaway database and compares row counts per table | A backup only counts when it has been restored (docs/15 §4) | [15 §4](15-Operations-Runbook.md) |
| 2026-11-26 | Renders are refused (retryable, alert raised) below `DISK_MIN_FREE_PCT` free space, after purging temp files | CH-13: a full disk delays work instead of corrupting it | [14](14-Testing-Strategy.md) |
| 2026-11-26 | Jobs carry a `schemaVersion`; a worker that is older than the job leaves it delayed for a compatible worker | CH-14: rolling deploys never run a job with the wrong code | — |
| 2026-11-26 | Analytics stores daily deltas next to the lifetime totals; reads aggregate in SQL and are cached for 60 s (cleared by every pull); the dashboard is one query | Load test: dashboard and analytics were 5–25× over NFR-PERF-02 because rows were materialised in Node | NFR-PERF-02 |
| 2026-11-27 | Review portal: an IP that sends 20 invalid tokens in a minute gets 429 before any lookup; every 429 has `Retry-After`; API responses are `no-store`; simulated publishing is off by default in production | Security check findings 6–11 | [11](11-Security-Privacy.md) |
| 2026-11-27 | Billing uses the prototype's plans (Free $0 / Starter $29 / Creator $79 / Agency $249 / Enterprise custom) on a **simulated payment provider**: a checkout page with test cards (•••• 4242 is charged, •••• 0002 is declined), the same flow a real provider's hosted checkout + return URL will use | Simulation-first, like AI and publishing; BRD §6.2 keeps real subscription payments out of v1, so Stripe/Razorpay plug in behind `PaymentsProvider` later | [01 §6.2](01-BRD.md) |
| 2026-11-27 | New workspaces get a 14-day Agency trial. Upgrades are immediate and prorated for the time left; downgrades and cancellations wait for the end of the period; ending a trial moves to Free | Standard SaaS behaviour that never charges twice for the same days | — |
| 2026-11-27 | Renewals run from the database every minute: one invoice per period (idempotency key = the period's end), several missed periods are caught up, each invoice = next period's plan + the ending period's overage | Survives downtime; a renewal can never bill twice | — |
| 2026-11-27 | A declined renewal (or a trial ending without a card) → **past due** + a `payment_failed` alert; adding a card retries every unpaid invoice and makes it active again. Nothing is blocked while past due | Plan limits and payment state are shown and alerted, never enforced (BRD §6.2) | — |
| 2026-11-27 | "Videos" for plan limits = projects that produced a final video in the period (re-renders of the same project count once) | Client-requested changes must not use up the plan | — |
| 2026-11-27 | Client cost statements: AI spend per client through its runs, with videos and posts, a markup % and CSV; spend outside runs is shown as "not tied to a client" | Agencies rebill their clients; totals reconcile with the ai_usage ledger | — |
| 2026-11-27 | GA readiness is a live page (Admin › Launch), not a document: 25 items from docs/15 §8 and test strategy §6/§8. Automatic items are measured on every load; manual items need a note (waivers a reason of 10+ characters). The go-live decision is refused while anything required blocks, and reopening an item withdraws it | A checklist that can drift from reality is not evidence; the M6 sign-off must be traceable | [15 §8](15-Operations-Runbook.md) |
| 2026-11-27 | Posts carry an `aiDisclosure` flag, on by default, sent to the platform as its AI-content label (YouTube "altered or synthetic content", Meta "AI info"). Editors can turn it off per post with a warning | NFR-CMP-04: our videos use AI voices and generated scenes, which count as realistic synthetic content | NFR-CMP-04 |
| 2026-11-27 | Meta data deletion callback: verify `signed_request` (HMAC-SHA256, app secret), delete that person's tokens, disconnect the accounts, hold their scheduled posts, return a status URL + confirmation code | Meta App Review requirement; deletion is immediate and auditable | NFR-CMP-01 |
| 2026-11-27 | v1 production = `docker-compose.prod.yml` on the laptop with a **Cloudflare Tunnel** for HTTPS (no open ports, outbound only) instead of a reverse proxy with a public IP | Clients must reach review links from the internet; a laptop should not expose ports | [06 §8.1](06-Solution-Architecture.md) |
| 2026-11-27 | In production the backend refuses to start on HTTP, weak/default secrets, internal approval or simulated AI/publishing (`ALLOW_SIMULATION_IN_PRODUCTION` for staging only) | NFR-SEC-08: misconfiguration fails loudly at start instead of silently in front of clients | NFR-SEC-08 |
| 2026-11-27 | **CreatorFlow becomes a multi-tenant SaaS** (ADR-010, supersedes BRD §6.2 "no public sign-up"): customers self-sign-up (own workspace + trial) or are created by the platform super admin; one login can belong to many workspaces | Owner asked to onboard many customers and track them from an admin panel | plan file |
| 2026-11-27 | Roles: workspace `owner > admin > editor` (rank check, so every existing `@Roles('admin')` admits owners unchanged) + a separate **platform role** (`none / support / superadmin`) on the user for the SaaS operator | Keeps tenant RBAC and operator access apart; no controller had to change | [11 §2](11-Security-Privacy.md) |
| 2026-11-27 | Deactivation moved from the user to the membership; `users.deactivated_at` is now a platform ban only | Removing a freelancer from agency A must not lock them out of agency B | — |
| 2026-11-27 | Invites are 72 h single-use email links (only the SHA-256 is stored, link redacted in the outbox); the link is also shown to the inviting admin so it can be shared while email is simulated. Accepting with an existing account needs its password (or a live session) | FR-AUTH-03 as written; replaces the one-time password | FR-AUTH-03 |
| 2026-11-27 | Self sign-ups can explore immediately but must verify their email before starting runs, inviting, or connecting social accounts. Admin-created and invited accounts count as verified (column default) | Stops throwaway sign-ups from spending AI budget; no friction for invited people | — |
| 2026-11-27 | Switching workspace re-points the session and rotates its CSRF token; the web app then reloads on the dashboard | No cached data, socket room or "last project" can leak across tenants | — |
| 2026-11-27 | The ops outbox list shows only the workspace's own messages; null-workspace messages (verify/reset emails) are platform-only | Those rows belong to no tenant | — |

## 3. Blockers / open questions
| Date | Item | Owner | Status |
|---|---|---|---|
| 2026-11-27 | (2026-11-29: config done, apply with `docker compose up -d`) Docker Compose publishes Postgres, Redis (no password) and RustFS on 0.0.0.0 with default credentials. Fix: bind to `127.0.0.1` and set a Redis password, which means recreating the shared containers (data volumes stay) | Owner | Open: needs a go-ahead, must be done before hosting (NFR-SEC-08) |
| 2026-11-27 | Real keys for Beta: AI providers, YouTube/Meta app credentials (and app review), Resend, Telegram bot, Cloudflare R2 | Owner | Open |
| 2026-11-27 | Beta needs 2 pilot clients and UAT | Owner | Open |
| 2026-11-26 | Anthropic API account has **no credits** ("credit balance is too low"); blocks the Claude part of S2 and S3 | Owner | ⛔ Open: add ~$5 in Console → Billing |
| 2026-11-25 | Is this dev laptop the production laptop? (affects S1) | Owner | Open |
| 2026-12-06 | Add `yt-analytics.readonly` to the Google scope list ([24 §2](24-Platform-Review-Pack.md)) **before** submitting verification; YouTube now allows 100 uploads/day per API project, so file the quota extension early ([29 §10.2](29-Scale-and-Extensibility-Plan.md)) | Owner | Open |
| 2026-12-06 | Decisions D1–D9 for the scale and extensibility plan ([29 §15](29-Scale-and-Extensibility-Plan.md)) | Owner | Open |

---

## 4. Journal (newest first)

### 2026-12-28 — feature/audio-mode merged into dev ✅
- **Merge `8343ff5`** (dev was the branch's base, so no conflicts); dev and feature/audio-mode pushed.
- **Dev DB:** 0120 (episodes) applied by hand with psql. Backup: `AI-Agent/db-backups/creatorflow-before-audio-merge-2026-12-28.dump`.
- **Not in yet:** feature/next-features (:3200) and the creatorflow-app checkout (now on feature/shared-client) still show Audio as Soon until they take dev.

### 2026-12-26 — Audio Mode phase A (docs/39) ✅ built, not merged (branch feature/audio-mode, worktree creatorflow-audio)
- **Plan:** docs/39-Audio-Mode-Plan.md (docs/38 was already the next-features plan). An episode is a project with `kind='audio'` and one video; its lines are that video's script (one scene per line with speaker and voice). Production is a normal run with the template start → voice → edit → qc → approval; edit and QC branch to `EpisodeSteps` for audio projects.
- **Data and API:** `packages/shared/src/audio.ts` (formats, segment plan, schemas, checks, show notes); migration 0120 `episodes`; `modules/audio` with `GET/POST /episodes`, `GET/PATCH /episodes/:id` (If-Match), `POST /episodes/:id/runs`.
- **Sound:** a music bed (60 s generated segment per style, cached, crossfaded for longer beds), louder for the intro and outro and ducked under speech; loudness to −16 LUFS, true peak ≤ −1 dBTP; MP3 128k with ID3 tags, chapters per segment and cover art; a 16:9 waveform video (cover card, waveform, speaker names, captions) as the version that goes for approval. QC: loudness, peak, dead air, length, voice present, chapters.
- **Web:** Audio is live in the mode switch (no longer Soon); sidebar Episodes / New episode; `/episodes`, `/episodes/new`, `/episodes/[id]` (segment strip, line editor, hosts with Hear, live checks, music, Produce with run progress, master player with chapters and downloads, link to Review & approve).
- **Worktree setup:** DBs `creatorflow_audio` / `creatorflow_audio_test`, ports 3500/4500, queue prefix `cfaudio`; migrations 0120–0129 reserved for audio.
- **Long episodes and the watchdog:** runs can carry `options.stepTimeoutsMs` (raises a step's base timeout, never lowers it; restarts keep it). An episode's voice step gets 5× its expected speech + 5 min, because local Kokoro runs at ~1.6× real time and a 15-minute episode would pass the fixed 20-minute voice watchdog.
- **Fresh worktrees:** copy `creatorflow-app/.cache/hf` (Kokoro model, 369 MB) first; without it the first voice step downloads the model and looks hung.
- **Browser check:** `apps/web/e2e/audio-mode.mjs` (dashboard Audio, New episode, workspace edit + save, Produce, 390 px). Fixed from it: list cards overflowing at 390 px, cramped segment tiles, simulated titles cut mid-phrase.
- **Tests:** audio.spec 14/14; home-modes, g6-schema-lint, phase10-tenancy, story, phase5 63/63. Shared, backend and web tsc clean.

### 2026-12-25 — feature/video-styles merged into dev ✅
- **Merge `fd01780`:** AI video styles (docs/34: catalog, fal adapters, style routing, credits, gallery, quality loop, style lock, post kits) and mobile M0 (docs/35, `apps/mobile`) joined dev, which already had Story Mode and the docs/38 features. 19 conflicts: lists and imports kept from both sides; the storyboard step does story chapter → named style → reference look, in that order; image calls keep the story references and add the style's provider order; captions keep speaker breaks and add the style-lock caption; run start keeps the simulation guard and Create-chat step guidance and adds the style route, style lock and credit estimate; routing still puts Claude Code first when it is on. Schema: both sides' fields and models. Shared, backend and web tsc clean, boundaries OK, secrets clean.
- **Dev DB:** 0080–0083 applied by hand with psql (no `_prisma_migrations` there); the schema diff shows nothing missing. Backup: `AI-Agent/db-backups/creatorflow-before-video-styles-merge-2026-12-25.dump`. :3000 and :4000 answer.
- **Not done yet:** the full backend suite on this merge; `apps/mobile` dependencies are not installed in this checkout (`npx pnpm@9 install` before working on the app).

### 2026-12-25 — feature/next-features merged into dev ✅
- **Commits on dev:** `64f060f` (the pending publishing error classes, dialog portal, solid floating layers, email notes, which had been left uncommitted) and `52c2781` (merge of `feature/next-features`: Story Mode, home modes, Claude Code switch, the nine docs/38 features and the start picker). Conflicts: imports only, in the Facebook, Instagram, Threads and YouTube adapters (both sides kept). Both tsc clean, boundaries OK, secrets clean.
- **Dev DB (`creatorflow`):** it has no `_prisma_migrations` table (built with `db push`), so `migrate deploy` would replay 0001. Applied only the missing migration files 0090–0094 and 0100–0108 with psql (one transaction each); a schema diff then shows no missing tables or columns. Do not run `prisma db push` there: its diff drops the hand-written full-text indexes (`intel_*_tsv_idx`). Backup before the change: `AI-Agent/db-backups/creatorflow-before-next-merge-2026-12-25.dump`.
- **Tests on the merge:** hook-lab, engagement, youtube, g4-meta and publish-classes pass. phase7 timed out at its setup run (render retried 5×, QC never picked up) while another suite was rendering; rerun on a quiet machine.

### 2026-12-25 — One app: Story Mode merged into next features; wave 3 done ✅ (branch feature/next-features)
- **Wave 3:** Hook lab (0106, `learning/hook-lab`; hook + thumbnail variants, YouTube `thumbnails.set` / Instagram `cover_url`; spec 14/14), Engagement inbox (0107, module `engagement`, `/inbox` with nav count, optional engagement scopes, `client.lead` email; spec 18/18), Client report v2 (0108, analytics; AI narrative, branded HTML + PDF via `pdfFromHtml`, share link with `?t=` redacted in logs; spec 7/7). All nine docs/38 features are done (commit `d4b4a7d`).
- **Merge (`f05d7b4`):** `feature/story-mode` merged into `feature/next-features`. Conflicts in schema.prisma (both sides kept; a missing `}` at the seam fixed), app.module.ts (+StoryModule), shared index.ts (+story, voice-lines), sidebar layout (story NavItem modes + `inbox` count; new features sit at the top of Create with SHORTS/VIDEO modes). Backend + web tsc clean, boundaries OK, secrets clean.
- **Where it runs:** **3200/4200 against `creatorflow_story`** (`QUEUE_PREFIX=cfstory`), replacing the old story-worktree servers (owner approved; the story session stopped its servers and keeps off those ports). 0100–0108 applied to `creatorflow_story` (additive). `.env.next-backup` keeps the old 3300/4300 + `creatorflow_next` config; `creatorflow_next` holds a snapshot copy of the story data. New commits on `feature/story-mode` must be merged in again to show on 3200.
- **Browser check** (`apps/web/e2e/next-features.mjs`, now also /stories, /stories/new, /media, /): 17/17 OK, 0 page errors, light + dark, 1440 + 390.

### 2026-12-25 — Next features (docs/38), wave 2: Dub studio, Autopilot, Trend radar ✅ (branch feature/next-features)
- **Dub studio (0103, new module `dub`; `content` can't import orchestration):** one approved video → derived video per language (translate, shorten lines over 1.25×, back-translation drift check, fit report), storyboard copied with the source clips bound, custom run from voice to approval. New `voice_consents` table gates "same voice"; lip-sync and YouTube extra audio tracks are not built (UI shows them disabled / stored as intent). Languages stay `SCRIPT_LANGUAGES` (caption fonts cover Latin + Devanagari only). Spec `dub.spec.ts` 9/9.
- **Autopilot (0104, orchestration):** `posting_schedules.topic_source` (backlog / opportunities / both) with a 60-day no-repeat rule (`videos.opportunity_id`), best-time tip from the learning loop (90 days, ≥ 6 posts, shrunken mean by hour; apply/dismiss audited), two-week week view, approve-week via `ApprovalService.teamDecide` (admin, like the policy table). UI at `/calendar?view=autopilot`. Spec `autopilot.spec.ts` 5/5; schedule/policy/intel specs still pass.
- **Trend radar (0105, intel):** competitors + competitor posts, 6-hourly poll (YouTube Data API uploads + stats with a key; sample posts flagged `simulated` otherwise), outliers ≥ 1.5 × channel median, "why it worked" cached per outlier, "Make our take" → idea in the client's project backlog (idempotent). Page `/radar`. Spec `radar.spec.ts` 13/13.
- **Open questions for the owner:** the single-video `POST /approvals/:id/decision` lets editors approve while approve-week is admin-only (policy table); no screen yet to record a voice consent; no "viewer" role exists, so read-only checks use API keys.

### 2026-12-24/25 — Next features (docs/38), wave 1: Create chat, Clip finder, Product to ad ✅ (branch feature/next-features)
- **Why:** the owner approved the nine flows in the "next features" prototype canvas and asked for them to be built overnight. Built in worktree `creatorflow-next` (dev had another session's uncommitted publishing work). Migrations 0100–0119 reserved; DBs `creatorflow_next(_test)`; ports 3300/4300.
- **Create chat (0100, module `agent`):** prompt → plan card (outline, look, voice, length, credits) → Make it (Inbox client/project created once, outline saved as script v1, run without niche/research/script) → live progress → edit by chat (keyword/LLM planner → confirm card → only the touched scene/voice/hook redone) → versions v2, v3… `RunsService.start` gained optional `stepGuidance`. Spec `agent-chat.spec.ts` 14/14.
- **Clip finder (0101, module `clips`):** upload (or direct MP4 link; YouTube links refused with `SOURCE_UNSUPPORTED`) → transcript (new request type on the existing `transcribe` route: local Whisper when `LOCAL_VOICE=real`, Groq Whisper, else simulated) → moments ranked on sentence boundaries → each selected moment cut, reframed 9:16 (track / centre / split) and captioned into its own video with media version 1 and a pending approval. Spec `clips.spec.ts` 9/9.
- **Product to ad (0102, module `ads`):** product page → Open Graph + JSON-LD brief, up to 6 photos imported, editable claims → variants per angle (made-up numbers dropped, banned words removed, customer stories without a real review labelled dramatisation) → kept variant becomes a video whose script scenes carry the product photo (`SaveScriptBody` scenes accept `assetId`; the storyboard copies it to `Scene.assetId`). Spec `ads.spec.ts` 11/11.
- **Test DB note:** `global-setup.ts` only resets a DB whose URL contains "test"; parallel builders use `creatorflow_next_test_t1..t3`.
- **Gaps:** clip silence removal and speaker detection; JS-rendered product pages; simulated translation; plan replies are polled, not pushed.

### 2026-12-25 — The mode is app-wide: sidebar, project switcher and Projects page follow it ✅ built, not merged
- **Why:** the owner asked that the sidebar change with the dashboard switch, as a food app's veg mode applies to the whole app.
- **Shared state:** `useHomeMode` is now one store (`useSyncExternalStore` over `localStorage` `cf:homeMode`, other tabs follow via `storage`), so the dashboard switch, the sidebar and the Projects page change together.
- **Sidebar Create group** (`app/(app)/layout.tsx`, `NavItem.modes`): All = unchanged; Shorts = Niche, Research, Script, Storyboard, Voice, AI Video, Media, Motion templates; Story = Stories, New story, Script, Storyboard, Voice, AI Video, Media, Motion templates (no niche/research, which chapters skip, and no duplicate Story Mode link); Audio = Episodes, Music beds, Mastering as Soon. Workspace, Deliver and Admin are the same in every mode; quick find (Ctrl K) searches every page whatever the mode.
- **Mode badge** next to "Create" (kind mark + name, × back to All). **Project switcher** lists the mode's projects (plus the one on screen if it is another kind), shows kind marks, opens the last project that fits the mode, has a mode-specific empty link ("Write a story to use the studios"), and shows a placeholder while projects load instead of "create one". Hidden in Audio.
- **Projects page:** fetched with `?kind=` for the mode, a "Showing Story projects only · Show all" bar, New story instead of New project in Story mode (disabled in Audio), mode-specific empty states.
- **Checks:** web `tsc` clean; `e2e/home-modes.mjs` extended with sidebar and Projects checks, all passing, no page errors (Story: 8 story projects only; All: 9). Screenshots `6-nav-story`, `6-nav-audio`, `7-projects-story` in `apps/web/e2e/screenshots/home-modes`.

### 2026-12-25 — Home mode switch (All · Shorts · Story · Audio), like a food app's veg switch ✅ built, not merged
- **Why:** the owner asked for a switch on the home dashboard, like Veg / Non-veg in a food delivery app. Story Mode was only reachable from the sidebar, and every dashboard number mixed shorts and stories.
- **Data:** migration `0094_project_kind`: `projects.kind` text (`shorts` default | `story` | `audio`, CHECK), backfilled to `story` for projects with a `stories` row, index (workspace_id, kind). The story writer creates its project with `kind: 'story'`. Shared: `PROJECT_KINDS`, `LIVE_PROJECT_KINDS`, `ProjectListQuery`, `DashboardQuery`.
- **API:** `GET /dashboard?mode=` narrows project, render, approval, run and post counts to that kind (clients, AI spend and social views stay workspace-wide) and echoes `mode`; `GET /projects?kind=`; run summaries carry `projectKind`. No mode = the old answer.
- **Web** (`components/home-mode.tsx`, dashboard): a segmented switch in the hero (radio group, arrow keys / Home / End, sliding thumb, reduced-motion safe), remembered in `localStorage` `cf:homeMode`, default All = the old dashboard unchanged. Each mode changes the hero text, the main button (Start new short / Start new story → `/stories/new`), the pipeline strip (Story: Idea → Story bible → Chapters → Voices → Draw → Produce → Join → Approval → Publish), the quick actions, tile labels, Needs you, Active runs and Recent projects. Workspace-wide tiles say "· all modes". Items a mode hides are counted under Needs you ("N more in other modes · show all"), so nothing urgent disappears silently; projects of unknown kind stay visible. The **kind mark** (a square outline with a tall bar for 9:16, a wide bar for 16:9, a dot for audio, coloured accent / info / ok) shows on recent projects, Needs you (All) and the Projects page.
- **Audio** is a "Soon" preview: its own blurb and pipeline (Topic → Script → Voices → Music → Master → Publish), disabled "Coming soon" button, tiles show —, no request is made. The plan for real Audio mode (docs/38) is not written yet.
- **Checks:** shared/backend/web `tsc` clean; boundaries OK; `home-modes.spec.ts` 5/5; phase6, phase7, phase8 36/36. Browser (`e2e/home-modes.mjs`, :3200): every check passed, no page errors; all four modes, dark theme, keyboard, reload memory, 9 marks on /projects, no overflow and no cut label at 390 px. Screenshots in `apps/web/e2e/screenshots/home-modes`.

### 2026-12-24 — Captions in step with dialogue voices; smoother picture motion ✅ built, not merged
- **Reported:** on the Claude Code chapter, captions lagged the speech, and the video looked low on frames.
- **Captions (cause):** a dialogue track (several voices, one speech call per turn, joined with 250 ms gaps) was aligned in one Whisper pass over the whole 85 s; the 20 s chunk merge drifted, so words from 24–74 s were up to ~4 s early or late and 40 of 211 words were squashed under 50 ms. **Fix** (`content/internal/processor.service.ts`, voice step): with more than one turn, each turn's own wav is aligned on its own ("Voice word timings (k/n)"), in the same lane right after its speech call (3 lanes, so alignment overlaps the other turns' speech), and its words are shifted by the turn's start in the joined track (`joinWavs().startsMs`). One voice still makes one call.
- **Tests:** `story.spec` phase B now expects one alignment usage row per turn (agent-run; no Ken Burns test asserted the old filter). render, caption-styles, phase4, phase5 (QC freeze), g3-voice-line, stage5-learning, media, g2-video, stage6-voice-backlog, stage6-formats/scene-qc/render-reliability, g3-formats, g3-brand-render, live-adapters pass; g2-stock and phase2 failed once under load, then passed alone. **Watch:** phase A's 7-turn voice step is close to its 6 s test watchdog (1 200 s × `STEP_TIMEOUT_SCALE` 0.005) on a loaded machine. It took 6.1–9 s with the CPU at 83–88 % from other sessions, so it fails some runs and passed the last one. If it still fails on a quiet machine, give that test a longer step timeout.
- **Motion (cause):** the file was a true 30 fps, but "static" scenes moved ~1 % in a whole scene (looked frozen), the full ease-in-out made every move start and end almost still, and sampling at output size shimmered. **Fix** (`render/internal/motion-still.ts`): "static" is now a gentle push (1.01→1.06 with half drift), easing is 60 % linear + 40 % sine, and Ken Burns runs at 1.5× size with linear sampling, then area-downscales to the output size (`KB_SUPERSAMPLE`). The cinematic look is unchanged.
- **Measured on the real chapter** (story "The Lamp That Loved the Truth", chapter 1: picture clips and the voice regenerated on the same run, the drawings were kept): independent Whisper vs the caption timings: mean error **0.43 s → 0.03 s**, worst **3.96 s → 0.56 s**, words more than 0.3 s off **30 → 4**, squashed words **40 → 4**. Near-still frames **12.8 % → 1.8 %** and no frozen seconds (was 2). On 4 s test clips the motion step evenness improved from 0.45–0.48 to 0.18–0.22 (std/mean of frame differences). Over the whole video the figure stays about the same (median 0.31 → 0.43), because the karaoke highlights and the slower moves in the former "static" scenes count in it. Ken Burns renders ~1.3–1.6× slower. QC passed, waiting for approval. Old and new MP4s are in `apps/web/e2e/screenshots/claude-code/` (`…-BEFORE.mp4` and the new one).

### 2026-12-24 — Claude Code on this laptop: a switch in AI models (writing, Motion, drawings on the person's own subscription) ✅ built, not merged
- **Why:** an organisation Claude seat gives no API key. The signed-in Claude Code CLI can be run headless on the same machine (the timesheet bot's `claude-cli.ts` pattern), so the app can use the subscription the person already has, for local work only.
- **Providers:** `claude-code` (text + Motion HTML) and `claude-code-draw` (images), tier local, free, in the catalog. **AI models → Claude Code** switch (`PUT /ai/claude-code {model: sonnet|haiku|opus|null}`, admin, audited `ai.claude_code.set`) stores `workspaces.claude_code` (migration `0093_claude_code`). When on, the route puts it first for text, Motion and images, ahead of a project's preferred Motion writer; the rest of each route stays as the fallback. Saved routes never hold it (the switch owns it). Refused in production and when the CLI is not found.
- **Engine** (`ai-gateway/internal/engines/claude-code.ts`): `claude --print --output-format json --model … --system-prompt … --tools "" --max-turns 1 --strict-mcp-config --setting-sources "" --disable-slash-commands --no-session-persistence`, prompt on stdin, empty temp folder as cwd, `ANTHROPIC_*` removed from the child's environment (so it always uses the login, never an API key), never `--bare` (bare ignores the login). 3 calls at once, 170 s timeout. Limits → QuotaError (falls back, waits 15 min), sign-in problems → AuthError, the rest retry. It is real in simulation mode too, like Kokoro: the switch is the on/off for real writing and drawings, and `AI_SIMULATE` is unchanged.
- **Drawings:** Claude writes one SVG (storybook style, no text), the app cleans it (no scripts, handlers, foreignObject, outside links or imports), Chromium renders it to PNG (`RenderService.svgImage`, network blocked), and the SVG travels inside the PNG (zTXt `cf-svg`). A character reference drawn this way is copied by later scenes ("Character reference: … look exactly like this drawing"), so characters stay consistent.
- **Web:** Claude Code section on AI models: switch, model picker, found/version status, usage-limit note; the simulation banner says Claude Code is real while it is on.
- **Tests:** `claude-code.spec.ts` 10/10 with a fake CLI (`test/fake-claude-code.mjs`; under NODE_ENV=test only a fake script may run, and `CLAUDE_CODE_BIN` is blanked in `setup-env.ts`): SVG cleaning, PNG round trip, error mapping, off by default, routes, audit, real calls with no Anthropic env, reference copying, fallback on a limit and on a non-drawing, off again. phase3, live-adapters, style-pack, claude-adapter, g1-overrides, stage6-comfyui, g1-languages pass (72/73); stage4-capabilities' breaker timing test failed once while a chapter was rendering (CPU at 100 %) and passes on an idle machine (4/4). Shared/backend/web `tsc` clean.
- **Real run** (`e2e/claude-code-chapter.mjs`, Sonnet, `AI_SIMULATE` still true): switch turned on in the browser; Claude Code wrote the story "The Lamp That Loved the Truth" (3 characters) in ~45 s; drew the 3 character references (32–39 s each); chapter 1 (13 lines, the hero line set to Motion) produced in ~33 min on a busy CPU: storyboard and 3 Motion scenes by `claude-code`, 10 pictures by `claude-code-draw` (each copying its character's reference: same dress, shawl, braid), voices `kokoro`, captions `whisper-cpp`. 85.5 s, 1920×1080, every QC check passed, cost $0, waiting for approval. One stand-in: the QC "Scene content" vision judge answered from simulated Gemini (Claude Code gets no images here), so that one check is not a real review.

### 2026-12-24 — Story Mode phase D: hero clips, music, cost, reference pictures, prototype extras (docs/37 §9) ✅ built, not merged
- **Hero clips:** the storyboard step sets each scene's `videoModeOverride` from the line's kind (`STORY_KIND_MODE`: still → cheap, motion → motion, hero → premium), so a hero line becomes an AI video clip from its scene picture.
- **Music per chapter beat:** new `suspense` bed (`audio.ts`, `MUSIC_TRACKS`). Each chapter's music is its explicit pick, else the beat default (hook/re-hook/cliffhanger → suspense, climax → cinematic, rising/resolution → calm), with genre overrides (`chapterMusic`). It is written to the chapter video on create, on a beat or music edit, and before a run.
- **Cost before producing:** `POST /stories/:id/estimate` prices each chapter through `gateway.estimate` with that chapter's still/motion/hero mix and length, plus missing reference pictures; the remaining and total cost appear on the Produce button, on a "Cost to produce" card and on each chapter.
- **Character reference pictures:** `POST /stories/:id/characters/:cid/reference` (`{redraw?}`) draws a reference sheet per character look. Migration `0092_story_phase_d` adds the `story_character_refs` table (unique story + character + look hash) and allows `suspense` in `videos.music`. The image step uses the focus character's picture (the speaker, else the first in the cast) as the reference image and names the others in the prompt. When the look is edited, the picture is marked out of date.
- **Prototype extras:** "YouTube checks" card (hook, re-hooks, chapters, slideshow share, length, AI disclosure); `POST /stories/:id/rewrite` "Rewrite with Claude" per line, with an optional instruction, result left unsaved for review; chapter Preview player (browser speech with a pitch per speaker, picture with Ken Burns, captions, prev/next, mute; respects reduced motion).
- **Checks:** shared/backend/web `tsc` clean; `story.spec.ts` + `g3-music.spec.ts` 30/30, incl. 4 unit and 5 end-to-end phase D tests (a real chapter run checks the modes, the reference per focus character, the premium hero task); story, g3-music, phase5, stage6-scene-library, style-look, g2-stock, flow-gaps-batch3 70/71: the one miss was phase5's QC gate test timing out in the render step on a loaded machine (suite took 760 s); it passes when re-run alone (2/2).
- **Browser:** `e2e/story-phase-d.mjs` against the dev stack: no page errors, cost card, 6 checks, picture drawn, rewrite leaves the unsaved bar, auto music label "Auto for a hook: Suspense", preview plays 1/9, no overflow at 390 px. Screenshots in `apps/web/e2e/screenshots/story-phase-d`.
- **Still simulated:** `AI_SIMULATE=true` in this worktree; real providers have not been run for phase D.

### 2026-12-24 — Story Mode phase C: joining chapters (docs/37 §8) ✅ built, not merged
- Phase B committed and pushed first (`8c80e58`).
- **Join:** `POST /stories/:id/join` (interactive lane, 10 min) needs every chapter's newest master render approved (409 with per-chapter blockers otherwise). `RenderService.joinFiles`: concat demuxer stream copy when formats match, else scale/pad + re-encode; one loudnorm pass to -14 LUFS; FFMETADATA chapter marks in the MP4.
- **Full-story video:** `videos.story_chapter_no = 0`, made on first join; each join is a new 16:9 master media version (old approval voided, new pending via `ensureLive`), so review links, team approval and publishing work unchanged. Idempotent per set of chapter versions; `outdated` when a chapter has a newer render. Migration `0091_story_full_cut` (`stories.full_cut`).
- **Description and QC:** logline + "Chapters" + `m:ss N. Title` lines; the publish form's default caption for the full-story video. QC: length = chapters' total, YouTube chapter rules (3+, each ≥ 10 s), -16…-12 LUFS, horizontal; misses are warnings.
- **Fix (pre-existing):** the real local voice engine checked the voice id before mapping a cloud voice (`cloud_f`/`cloud_m`) to the Kokoro voice of the same gender, so any cloud voice failed locally ("Invalid voice id"); simulated tests use the sim engine and never hit it. Found by the browser run (story characters get cloud voices). Now checked after mapping.
- **Phase B follow-up:** multi-voice turns are now voiced up to 3 at a time (three chapters producing at once hit the voice watchdog in tests when turns ran one by one).
- **Web:** Full story panel on the story page (progress and blockers before joining; player with clickable chapter marks, checks, description with Copy, approval badge, Review & approve / Publish, Join again when outdated); "Full story joined" badge on the list.
- **Checks:** shared/backend/web `tsc` clean; boundaries OK; `story.spec.ts` 18/18; phase6, phase7, stage1-publishing, g5-approval-pages, render, flow-gaps-batch4, multi-video-p1 93/93; phase4, g3-voice-line, stage6-voice-backlog, g1-languages, caption-styles 45/45.
- **Browser:** the Full story panel renders before joining (Join disabled, 0/3 approved, a reason per chapter), no page errors. The joined state was not checked in a browser: the machine was at 100% CPU from other long-running node processes, so producing three real chapters did not finish. `e2e/story-join.mjs` (with `STORY_ID` to resume) is ready for that run.

### 2026-12-24 — Story Mode phase B: multi-voice (docs/37 §7) ✅ built, not merged
- Phase A committed and pushed first (`c11a63d`, `origin/feature/story-mode`).
- **Voice step:** a script scene may carry `speaker` and `voice` (optional on `ScriptScene`). Consecutive lines in one voice form a turn (`voiceTurns`); one speech call per turn, joined with 250 ms gaps (`joinWavs`, ai-gateway public), aligned once. Single-voice scripts are unchanged (one call). Step output adds `voices`, `turns`.
- **Story service:** character lines get their character's voice on the chapter script; the voice that speaks each line is part of the chapter's script key, so a voice change gives a new script version to the chapters that character speaks in (narrator change: all).
- **Line regenerate** uses the line's own voice; the voice view lists each line's voice. `voiceLines` moved to `@cf/shared` with `speakerBreaks`; the edit step passes speaker breaks to captions, and every caption style ends a phrase there.
- **Web:** "Hear" buttons for narrator and characters on the story bible, same-voice warning, updated "How a chapter is made"; voice page shows a voice chip per line when a track has several voices.
- **Checks:** shared/backend/web `tsc` clean; `story.spec.ts` 13/13; caption-styles, g3-voice-line, g1-languages, render, phase4, phase5, stage6-voice-backlog, g3-brand-render, g3-intro-outro, stage7-contracts, g3-formats, stage2-interactive 104/104. Browser `e2e/story.mjs`: no errors, narrator preview plays, no overflow at 390 px.
- **Not done:** phase C (join chapters), D (reference images, hero clips, music).


### 2026-12-24 — Story Mode phase A (docs/37) ✅ built, not merged
- **Where:** worktree `creatorflow-story`, branch `feature/story-mode` from dev `cec6ab6`. Own databases `creatorflow_story` / `creatorflow_story_test`, ports web 3200 / API 4200, queue prefix `cfstory`. Migration range **0090–0099** reserved for Story Mode.
- **Design:** a story is a 16:9 project and each chapter (~90 s, ≤ 20 lines) is one of its videos, so every per-video limit (QC 180 s, 20 scenes, voice watchdog, ffmpeg arg length) still holds and runs, retries and approvals are reused.
- **Backend:** migration `0090_story_mode` (`stories`, `videos.story_chapter_no`); `@cf/shared` `story.ts` (bible, lines, chapters, create/update bodies, `storyProblems`); new `story` module (writer prompt `story-writer@1` with a deterministic simulator, one repair, billed outside runs on the interactive lane; create/list/get/PATCH with If-Match; run one chapter or all). Chapter lines are written as the video's script, so chapter runs start at the storyboard. The storyboard step reads the bible (style, character look, per-scene cast/place/time/shot; `motion` lines become Motion scenes) and every non-9:16 project now states its format in the prompt (scene prompts no longer say "Vertical 9:16" for 16:9).
- **Web:** nav item Story Mode; `/stories` (cards with chapter progress), `/stories/new` (idea with examples, genre, language, style picker, 3–12 min slider showing the chapter count, narrator voice, live writing steps), `/stories/[id]` (stats, story arc strip by chapter length and state, chapter cards with produce / open video / stale badge, line editor for speaker, picture type, text, caption, place, time, shot, cast; editable bible with voices; unsaved bar with If-Match save).
- **Checks:** shared + backend + web `tsc` clean; `story.spec.ts` **8/8**; phase2, phase4, g3-formats, multi-video-p1, stage4-dispatch, stage4-skills, stage7-contracts green. `g6-schema-lint` fails on `support_ticket_messages` (table from 0075 on dev, not this branch). Browser: `node e2e/story.mjs` against 3200/4200 wrote a story from the form, edited and saved a line, produced chapter 1; no page errors, no horizontal overflow at 390 px.
- **Not done:** multi-voice (B), joining chapters (C), character reference images / hero clips / music (D); not committed (owner's OK pending).

### 2026-12-24 — Flow gaps batch 4 (docs/35) ✅
- Batch 4 (G12, G14, G17, G18, G25, G31–G36) fixed. docs/35 now reads "Batches 1–4 done".
  - G12: a new version's review starts with the previous version's open client notes ("from v1"); the portal opens earlier reviewed versions read-only and has "Compare versions" (TC-APR-04 still holds for later versions).
  - G14: Results card on the client page; report links (expiry, revoke) open a printable `/report/<token>` page with results only (never AI cost); optional monthly `client.report` email.
  - G17: `social.connect_request` email; "Email it to {client}" on connect links; "Ask client to reconnect" on accounts that need it.
  - G18: `removed` post status; `POST posts/:id/unpublish` (admin; YouTube, Facebook and Threads delete through the API, Instagram is marked after deleting in the app); the analytics pull marks posts that vanished from the platform.
  - G25: final render progress from FFmpeg `-progress`, and each running step's usual duration, give a real bar and "about N min left".
  - G31: editors at a plan limit "Tell an admin" (alert `limit_request`); Seats tile on /team.
  - G32: assistant history; two-way support tickets (staff replies, `support.reply` email, unread badge, reopen on reply).
  - G33: media rename, archive and delete (refused while the file is used somewhere).
  - G34: a hidden setup checklist can be shown again. G35: the phone menu is inert when closed, Escape closes it, focus is handled.
  - G36: "Export data" for a client with no deletion; workspace-wide export; owner "Delete workspace" (type the name, 30 days' grace, banner).
- Migrations 0074–0079 (this session's range is full). The `posts_status_valid` check now allows `removed`.
- Tests: new `test/flow-gaps-batch4.spec.ts` (15 pass); `phase6.spec.ts` updated for G12; 16 affected suites re-run (160 of 161 pass; phase7 TC-PUB-05 timed out once in the long combined run and passes on its own, 15 of 15).
- Follow-ups: live YouTube deletes need the `youtube.force-ssl` scope and Threads `threads_delete` (until requested, the app offers "mark as deleted"); Motion frame progress for G25.

### 2026-12-23 — Flow gaps batch 3 (docs/35) ✅
- Batch 3 (G11, G13, G21, G22, G24, G26–G30, G38) fixed:
  - G11: client comments carry the scene they were made on (`sceneAt()` over the render's scene timeline). The review player has a scene band; the Video Studio shows open client comments per scene, and the Regenerate dialog starts with them.
  - G13: the project batch review link takes time-pinned comments (`POST review/batch/approvals/:id/comments`), shows captions and scenes, and lists each video's posts with the live link.
  - G21: `POST runs/:id/restart` for a stopped run: a new run keeps every finished step and scene and continues from the first unfinished one. Step commands on a stopped run say to restart; the run page has a Restart banner.
  - G22: the estimate follows length (`targetSeconds`) and the storyboard: scene count, each scene's seconds and mode (per-scene override); scenes with their own picture skip the image. A Premium 60 s full run is now $3 (was a fixed 8 × 5 s).
  - G24: `GET /runs` pages by cursor with client/status/search filters; `GET /runs/stats` sums runs and spend in SQL. /runs and /projects page with "Load more"; /projects has a spend column and multi-select Set active / Archive.
  - G26: approvals open the reviewed video; the Studio mode picker shows the video's own mode.
  - G27: Settings → Security: change email (link to the new address, migration **0072** `auth_tokens.new_email`, notice to the old one), change password (signs out other devices, notice), sessions list with sign out, Leave workspace (not the only owner, not the last workspace). Three new Account email templates.
  - G28: the launch checklist is installation-wide (migration **0071**) and for platform staff only.
  - G29: `.env` / SMTP / circuit-breaker wording for staff only; "All local" only where a GPU is found.
  - G30: `/help` from the assistant's help library (`GET assistant/help`, admin articles hidden from editors, search); `/guide` is staff-only.
  - G38: "Use for a project" sends `opportunityId` (migration **0073** `projects.opportunity_id`): length, platforms, topic and a brief (angle, hooks, sources) are prefilled and editable; the server marks the idea used; research reads its cited passages first.
- Migrations 0071–0073 applied to the dev DB with `prisma db execute`; Prisma client regenerated.
- Tests: new `test/flow-gaps-batch3.spec.ts` (12 pass); `launch.spec.ts` rewritten for staff-only; `phase3.spec.ts` estimate now $3. Affected suites pass in one run: 16 suites, 163 tests (launch, phase1, phase3, phase5, phase10-tenancy, email-templates, email-templates-api, assistant, g5-approval-pages, multi-video p1/p5, withdraw-review, stage5-intel, batches 1–3). Backend and web typecheck clean.

### 2026-12-23 — Flow gaps batch 2 (docs/35) ✅
- Batch 2 (G9, G10, G15, G16, G19, G20, G23, G37, G39–G43) fixed:
  - G9: client comments, "asked for changes" and "approved" reach the team's bell (`review_comment`, `approval_changes_requested` (medium, emailed by default), `approval_approved`). Only client decisions notify; each notice clears when it is handled.
  - G10: alert scan rules for posts waiting on "publish now or reschedule" (`publish_needs_decision`, high) and a one-off "Post is live" notice with the link (`post_published`). Notices clear by themselves after 3 days.
  - G15: "Client approval due" fires a day before the due date and again when overdue; clears on a decision or when the review closes.
  - G16: `/calendar?post=<id>` opens that post on its day.
  - G19: Send for review prefills the client's contact email and says the link is emailed.
  - G20 (partly): budget and gateway alerts emit `alert.raised`. `accounts.service.ts` still emits the old event: another session is editing those lines.
  - G23: workspace setting "Regenerations per step" (migration **0070**, default 10, 0 = no limit; applied to the dev DB with `prisma db execute`). `LIMIT_REACHED` 409 and "N of M regenerations used in this run" in the Regenerate dialog and the step inspector. Reruns caused by an earlier step do not count.
  - G37: Settings → Connected apps for every member. G39: idea Undo, New / Used / Dismissed filter with Restore, 30 ideas. G40: planned videos sit on their client's day in the calendar. G41: editors are told to ask an admin about AI providers. G42: `ai.changed` refreshes the AI page and run gates live. G43: source fetch errors read as plain sentences.
- Alert scan: a direct `scan()` during the periodic one now waits and scans again (it used to return at once; the alerts test missed its alerts with the longer rule set).
- Tests: new `test/flow-gaps-batch2.spec.ts` (7 pass); batch 1 (8) and the affected suites pass (phase4–6, phase9, g5-approval-pages, multi-video p1/p4/p6, stage4-policy, stage4-oauth, stage5-intel, withdraw-review). Backend and web typecheck clean.
- Plan: `docs/36-AI-Video-Agent-Plan.md`, prompt-to-video agent on top of the pipeline and the docs/34 styles engine (Phases 0–4, ~8–12 weeks to Phase 3).
- Note: the render tests timed out while about 40 `nodemon -L` processes from another project kept the CPU at 100%; with those stopped the batch 2 spec ran in 41 s.

### 2026-12-14 — Flow gaps plan (docs/35) + batch 1 ✅
- Gap analysis of the whole flow: 43 gaps, each checked against the code by a separate verifier (29 confirmed as reported, 14 real with a detail corrected, none disproved). Written up in `docs/35-Flow-Gaps-Plan.md` with a fix and effort per gap and four batches.
- Batch 1 (G1–G8) fixed:
  - G1: regenerating niche / research / script / story / voice reruns every later step built on it, rebuilds the scene tasks from the new storyboard, and closes the open client review. The confirm lists the steps that rerun.
  - G2: production, QC and the Video Studio use the newest storyboard edits; scenes edited after their media was made show "Out of date" with "Regenerate N changed scenes".
  - G3: an idea picked with "Make a video" survives research; Start run shows "Writing from idea".
  - G4: `/ops/summary` keeps health, queues, disk, engines and backups for platform staff.
  - G5: connecting and disconnecting social accounts is admin-only (`account.connect`, `account.disconnect`).
  - G6: the dashboard shows a load error instead of "All clear".
  - G7: alerts for a late video, an auto-skipped video and an auto-paused schedule.
  - G8: rehearsal fault switches only exist (and only apply) in AI simulation.
- Tests: new `test/flow-gaps-batch1.spec.ts` (8 pass); affected suites pass (11 suites, 105 tests); backend and web typecheck clean.

### 2026-12-13 — Production build mode in dev.cmd ✅
- `.\dev.cmd prod` stops the apps, builds the shared package, the backend (`dist/`) and the web app (`apps/web/.next-prod`, so it never clashes with `next dev`), then starts `node dist/main.js` and `next start` on 4000 and 3000.
  - `build` only builds; `start -Prod -NoBuild` starts the last build; `restart -Prod` rebuilds and restarts.
  - A failed build starts nothing and shows the last lines of the error. Build logs go to `.dev/build-*.log`.
- Each app's mode is recorded. `start` and `start -Prod` switch a running app to the other mode, and `status` shows the mode.
- The built backend keeps the `.env` NODE_ENV, so simulation keeps working locally. Real deployments use docker-compose.prod.yml.
- Tested: `prod` (shared 29 s, backend 235 s, web 670 s on the reference desktop; both apps up), then `start` switching both back to development.

### 2026-12-12 — One command to start and stop the local stack ✅
- `dev.cmd` at the repo root runs `scripts/dev.ps1` (Windows PowerShell 5.1, with the execution policy bypassed). Commands: `start | stop | restart | status | logs [web]`. The npm route works too: `npm start`, `npm stop`, `npm run restart`, `npm run status`.
- **start:**
  - Starts Docker Desktop if needed, then the existing containers with `docker compose start` (never recreated; `up -d` only when no container exists yet).
  - Launches the backend and the web app together in the background and waits until both answer.
  - Output goes to `.dev/*.log` (ignored by git). A cold start takes about 2 minutes on the reference desktop.
- **stop:** stops each app's whole process tree, including a copy started by hand that holds port 3000 or 4000 (only node processes), then runs `docker compose stop`. `-KeepInfra` leaves Docker running for other checkouts that share the database.
- README: new "Start and stop" section.
- Tested: status, cold start (132 s, both apps up), `stop -KeepInfra` (ports freed, no processes left), `npm run status`. `docker compose stop` itself was not run, so the parallel video-styles session's database stays up.

### 2026-12-10 — Mobile app, M0: sign-in tokens, lite Studio view, Expo app ✅ (docs/35)
- **Sign-in tokens for apps (B1, migration 0083):** `POST /auth/token`, `POST /auth/token/refresh`, `DELETE /auth/token`. A mobile session is a `sessions` row with `client = 'mobile'`: a 60-minute access token (`cfm_…`) and a 60-day refresh token (`cfr_…`) that rotates on every use. Re-using an old refresh token ends the session. Settings `MOBILE_ACCESS_TTL_MIN`, `MOBILE_REFRESH_TTL_DAYS`.
- **Kept apart from the web:** a cookie never opens a mobile session and a bearer token never opens a web one. Bearer calls need no CSRF token (there is no cookie to forge). The Admin Panel refuses bearer tokens; an account with no workspace cannot sign in to the app. Sign-out, removal from the workspace and deactivation end mobile sessions as they do web ones. The WebSocket takes the token in the handshake.
- **Lite Studio view (B5):** `GET /videos/:id/studio?lite=1` leaves out Motion scene previews, older versions and extras.
- **`apps/mobile`:** Expo SDK 58 + Expo Router + React Query, in the pnpm workspace, reusing `@cf/shared` types. Tokens in the device's secure store; the API client refreshes once, just before expiry or on a 401, and signs out if the refresh is refused. Screens: sign in, and home (workspace, credits available, videos that need you, sign out). Colours copied from the web's light and dark themes.
- **Tests:** `test/mobile-auth.spec.ts` 8/8 (sign-in, web/mobile separation, refresh rotation and reuse, expiry, sign-out and removal, workspace switch, WebSocket, lite view); app client unit tests 5/5 (`node --test`); 13 regression suites (137 tests) green: `phase2` TC-ORC-03 (scene retry, unrelated to auth) failed once while the machine was busy installing and passed on re-run. Backend, web and app typechecks clean; the app bundles for Android offline (`expo export`, 1,182 modules). The lockfile now also records Next's optional React Compiler peer (brought in by Expo); Next itself is unchanged.
- **Not done here:** running the app on a simulator or phone (no simulator on this machine). To try it: `cd apps/mobile`, set `EXPO_PUBLIC_API_URL` (Android emulator: `http://10.0.2.2:4100`), `npx expo start`. Next: M1 (new video, style gallery and estimate, start run, run progress).

### 2026-12-09 — AI Video Styles, Phase 6: mobile plan 📝 (docs/35)
- New [35-Mobile-App-Plan.md](35-Mobile-App-Plan.md): an Expo (React Native) app in `apps/mobile` that reuses `@cf/shared`. Scope: make, follow, record your own voice, review, post. Admin, billing setup and the canvas stay on the web.
- Backend needs only 5 small additions (B1–B5), listed in the plan; everything else already exists in docs/09.
- **Owner decisions:** D-M1 (selling credits in the app triggers App Store / Play billing rules: the proposal is no in-app selling at first), D-M2 (who the app is for), D-M3 (both platforms at once).
- Nothing was built for mobile; the BRD still lists native apps as out of scope for v1.

### 2026-12-09 — AI Video Styles, Phase 5: quality loop ✅ (docs/34 §1c, §5)
- **Safe zones** (`shared/quality-loop.ts`): the bands the platform UI covers, per frame shape (vertical: top 10 %, bottom 20 %, right rail 12 %). The caption safe-area check now uses them and says what it needs. The scene judge is told them too.
- **Scene judge `scene-qc@3`**: given the video's named style. `off_style` fails a scene only when a style is named, so V8 remakes that scene automatically; `ui_overlap` (text or a face under the app's buttons) warns. Simulation flag `sceneQcOffStyle` for tests.
- **Honest QC**: every report stores `unchecked` (migration 0082). It holds what QC never checks (facts and claims, how the voice sounds, the hook, rights to uploads) plus checks that could not run. The Studio QC card lists it under "Not checked automatically".
- **Pilot → style lock → series**: `POST/GET/DELETE /projects/:id/style-lock` locks a finished pilot's style, tier, recipe version, character and reference image, and caption style. A video's style is its own, else the lock, else the project default. Runs copy the lock; the storyboard takes the locked character and reference image; the render takes the locked caption style.
- **Post kit**: `GET/POST /videos/:id/post-kit` writes a caption, 3–5 hashtags and a cover line, plus the cover frame, for the newest render. It runs on the interactive worker lane, billed like other editor actions, with a deterministic simulated answer. The Publish form's defaults use it.
- **Own voice**: `PUT /videos/:id/own-voice` with an uploaded MP3/WAV/M4A. The Voice step converts it (FFmpeg → 24 kHz mono WAV, at most 3 min), aligns it for captions and makes no speech call, so it uses no credits.
- **Web**: on the video page, a Series look card (lock or re-lock to this video, unlock), a Post kit card (cover preview, copy caption) and a Your own voice card (upload, play, back to the AI voice). The project Style page shows the lock. The video style card says when it follows the lock.
- **Tests**: `test/quality-loop.spec.ts` 7/7; 13 regression suites (103 tests: scene QC, formats, phase 5, styles pipeline, credits, publishing, voice, multi-video) green. Backend and web typecheck clean.
- **Checked in a browser** on the isolated stack (:4100 / :3100), desktop and 390 px: a simulated storybook run, then the Series look, Post kit and own-voice cards, locking, the post kit, the QC "not checked" list and the lock on the Style page. Fixed: badge wrapping and an overflowing character line.
- **Not built yet**: a separate pre-render frame check (today the judge reads the finished render and only failing scenes are remade), a style-score dashboard, and the ≥ 80 % style-pass benchmark (needs Phase 0's real models).

### 2026-12-09 — AI Video Styles, Phase 4: style UX ✅ (docs/34 §6)
- **Style gallery** (`components/video-style.tsx`): 12 styles + "No named style", each with a small animated preview drawn in SVG (no assets; still for reduced motion), its description and the credits of a 60 s video per tier (locked tiers marked). Search box; works at phone width and in dark theme.
- **Style card**: preview, Change style, the quality tier switch (tiers outside the plan are locked with a hint), the AI-motion slider for AI-video tiers (hook, ending and longest scenes first), and a live estimate from the server (credits, ≈ $, what it is made of, share of available credits; "not enough" links to top up; a lowered tier names the plan it needs).
- **Where**: the project's Style page sets the default for new videos; the video page sets one video's own style ("Use project's" goes back). Saves use If-Match like the other settings.
- **Billing → Credits** (`components/credits.tsx`): available / plan credits with renewal date / purchased / set aside; three packs with USD and INR prices and the per-1,000 price (the cheapest per credit is marked); history from the ledger with links to runs. Buying needs admin.
- **402 CREDITS_NEEDED** anywhere opens a dialog: needed, available, short by, and a one-click buy of the smallest pack that covers it.
- **Checked in a browser** on an isolated stack (this worktree's backend on :4100 with the test database, queues prefixed, AI and payments simulated, real keys blanked; web on :3100): `node e2e/video-styles.mjs` 8/8. Web typecheck clean.
- **Not built yet**: per-scene style override in the storyboard editor, the "preview one scene" button (needs a paid preview endpoint), watermark / 720p enforcement on Free.
- **Next**: Phase 5, the quality loop.

### 2026-12-09 — AI Video Styles, Phase 3: credits ✅ (docs/34 §4)
- **Data** (migration 0081): `credit_wallets` (plan credits this period, purchased credits, held), `credit_ledger` (append-only, unique idempotency key, balances after each change), `credit_holds` (one per paid-tier run), `credit_purchases` (one per paid pack, keyed by its invoice).
- **Rules** (`packages/shared/src/credits.ts`): 1 credit = $0.01; a paid call costs ceil(vendor cost × 100 × 2.5). Plan grants per period: Free 100, Starter 1,000, Creator 3,000, Agency/Enterprise 12,000 (the rest expires at the period end). Packs: 1k $10/₹899, 5k $45/₹3,999, 20k $160/₹13,999, valid 12 months. Tiers by plan: Free and Starter up to Pro, Creator and above get Ultra (a higher tier is lowered, and the run says which plan it needs).
- **Flow**: run start estimates the credits (stills per scene + hero seconds on the route's first models) and sets them aside in the start transaction, or answers 402 `CREDITS_NEEDED` {needed, available, packs} and starts nothing. Each paid style call is charged in the transaction that writes its ai_usage row, with the same key, so it is never charged twice and the ledger always matches ai_usage. The run's unspent hold comes back when it completes, fails or is stopped. Standard and code-lane styles use no credits; a workspace's own fal key (BYOK) is not charged.
- **Buying**: `POST /credits/packs/:id/checkout` uses the existing checkout (simulated test cards or a Razorpay payment link, GST for Indian buyers, account credit applied); the pack is credited once with a `credits` invoice, from the browser return or the webhook.
- **API**: `GET /styles`, `/credits/wallet`, `/credits/ledger`, `/credits/packs`, `/credits/estimate` (docs/09 §2.13). Tables in docs/08 §3.11.
- **Tests**: credits 7/7 (maths, plan gating, grant once per period, pack bought once and declined card, 402 then pack then run, Pro run reconciles with ai_usage and releases its hold, Standard spends nothing); regression billing 12/12, billing-phase2 8/8, billing-phase3 8/8, video-styles 19/19, video-styles-pipeline 10/10, live-adapters 15/15, g2-video 13/13, phase3 20/20, phase4 17/17.
- **Follow-ups**: expiry job for packs older than 12 months, Admin credit adjustments screen (`CreditsService.adjust` exists), margin dashboard, re-hold when a failed run is retried.
- **Next**: Phase 4, the style gallery and wallet in the web app.

### 2026-12-09 — AI Video Styles, Phase 2: styles in the pipeline ✅ (docs/34)
- **Data** (migration 0080): `projects.default_style / default_quality_tier`, `videos.style / quality_tier / hero_seconds` (CHECK constraints). A video's own choice wins over its project's; no style = the pipeline is unchanged.
- **Run start**: the style route (lane, provider order, hero seconds) is resolved once and kept in `workflow_runs.options.styleRoute`; the run's video mode follows the lane (code → motion, hybrid → cheap, ai_video → premium).
- **Storyboard**: the style's look and vocabulary go first in the prompt (replacing the 4 generic looks); look graphics are skipped for a named style.
- **Scenes**: heroes are picked without randomness (hook first, then the last scene, then the longest) up to the hero seconds; hero scenes become AI clips on the style's video models, the rest use the lane's cheap path. Image prompts carry the style and its negative prompt; the character reference is drawn in the style; stock footage only for the realistic style.
- **Finishing passes** (`RenderService.postFx`): `frame_step_12` (stop-motion), `paper_grain`, `halftone`, `film_grade`, `scanlines`; frame count stays exact.
- **Code-lane kits**: `comic_panel` (panels, halftone, speech bubbles) and `lowpoly_3d` (flat-shaded canvas mesh over a retro grid). Kits are offered only to videos of their style (`motion@4`), never to un-styled videos.
- **Edit**: the style's caption style and music mood apply unless the video chose its own.
- **Tests**: video-styles 19/19, video-styles-pipeline 10/10 (incl. a Pro claymation run end to end on simulated fal models, and real FFmpeg for postFx); regression motion-presets 17/17, style-look 6/6, stage6-templates 5/5, stage6-scene-library 3/3, phase4 17/17, phase5 15/15, g2-stock 5/5, caption-styles 13/13, multi-video-p2 5/5.
- **Next**: Phase 3, credits.

### 2026-12-09 — AI Video Styles, Phase 1: catalog, fal.ai, style routing ✅ (docs/34)
- **Plan**: [34-AI-Video-Styles-Plan](34-AI-Video-Styles-Plan.md). Owner decisions: credits on top of plans, fal.ai first (Replicate backup), all 12 styles, Auto model choice with a quality tier (Standard / Pro / Ultra).
- **Style catalog** (`packages/shared/src/video-styles.ts`): 12 styles with versioned recipes (style prompt, negative prompt, camera, motion, caption style, music), a scene kit, FFmpeg finishing passes, and a render plan per tier: `code` (Claude HTML), `hybrid` (AI stills + Ken Burns) or `ai_video` (image-to-video on hero scenes). `resolveStyleRoute` turns style + tier + plan into the provider order and hero seconds, and lowers a tier the plan does not allow.
- **IP-safe prompts**: `styleTermProblems` blocks studio, brand and franchise names; a test checks every recipe ("global illumination" stays allowed).
- **fal.ai** (`ai-gateway/internal/fal.ts`): queue submit → poll → result → CDN download; cancel on stop; per-model clip lengths (Veo "6s", Kling "10"), sound off; error classes (content refusal → next provider). FLUX Kontext uses the edit endpoint when a reference is given (closes docs/29 V4 once live).
- **Key groups**: all fal models share one key; a workspace stores it once. The platform's `FAL_KEY` serves credit-billed tiers when the workspace has none. `FAL_KEY` is blanked in tests.
- **Gateway**: `preferList` + `paidStyle` on the call scope: a paid style tier may use its paid providers even when the workspace route is free-only; every other rule (fit, key, quota, breaker, budget) still applies.
- **Phase 0 harness**: `style-bench` (estimate free; `--run` spends with a hard cap, blind review sheet + key).
- **Tests**: video-styles 19/19; regression live-adapters 15/15, g2-video 13/13, phase3 20/20, stage4-capabilities 4/4, stage7-contracts 5/5 (own test DB `creatorflow_vstyles_test`, so the parallel session's Jest is untouched).
- **Next**: Phase 2, styles in the pipeline.


### 2026-12-08 — Stage exit review ✅
- Checked docs/29 §11 against what is built. **Stage 2 and Stage 7 exit criteria are met**; docs/29 status updated.
- Stage 5 exit pieces are covered in simulation by stage5-sources, stage5-factcheck and stage5-learning.
- **Left, all needing the owner:**
  - Track X platform reviews and Stage 3 live runs.
  - Stage 4 exit with a real Claude client over OAuth.
  - Stage 6 character match across 8 scenes (needs V4 reference images or a ComfyUI GPU box).
  - V11 Remotion.
  - pgvector (needs a Postgres image change, which means recreating the container).
  - Converting production tables to partitions.

### 2026-12-08 — Shared Motion renders, ComfyUI, voice scaling, benchmark, 10k-a-month load test ✅
- **Motion segments as shared work (V2):** a long Motion scene is split into 30-frame segments. Each segment is claimed with a Redis lease (renewed every 10 s; a lapsed lease is taken over) and saved in the bucket under `scratch/motion/<input hash>/`.
  - The worker running the scene queues up to `MOTION_HELPERS` (2) `motion.help` jobs on the render lane. Helpers render the free segments; the coordinator renders the rest, takes over any lapsed lease, fetches what others rendered and joins.
  - The output is frame-identical to a single-worker render. A retry resumes from saved segments.
  - Scratch objects are swept by `render.scratch-sweep`.
  - Off by default: set `MOTION_SEGMENT_JOBS=true` together with the `split-render` workers.
- **ComfyUI adapter (V5):** versioned workflow templates (`flux-schnell@1`) with named inputs and the models each one needs. Set `COMFYUI_URL` and the image route can use FLUX.1-schnell on the ComfyUI box (its GPU, not ours). Before each job the adapter checks that ComfyUI is up and has the models, and names any that are missing. A cancel interrupts the ComfyUI job.
- **Voice scaling (V13):**
  - `VOICE_WORKERS` (1–8) local voice threads, least-loaded routing.
  - When more than `VOICE_BACKLOG_MAX` (3) lines wait, the router tries a cloud voice first, with a note on the step.
  - The voice models are baked into the production image (`BAKE_VOICE_MODELS`, `pnpm --filter @cf/backend voice:warm`), so the first run no longer downloads them.
- **Benchmark (V3) on the reference desktop:** per 60 s video, cheap 171 s, Motion 143 s, premium 369 s. Renders are deterministic. Peak process memory 443 MB. Report: `docs/benchmarks/2026-12-08-desktop-kdak2iu.md`.
- **Stage 7 load test, 10k videos a month shape (`pnpm --filter @cf/backend load:scale10k`): PASS.**
  - Data: one workspace with a month of history (10k videos and runs, 1 M step events, 300 k AI calls, 10 k posts, 160 k analytics rows, 200 k audit rows), converted to monthly partitions.
  - Load: 2 APIs + 5 lane workers; 120 new runs over 15 min (480 an hour, 11× the busiest hour).
  - Result: all 120 reached the approval gate, start → gate p50 21 s and p95 25 s, 0 failed steps, no double charges, every lane's oldest job under 2 s.
  - API reads at a steady 15 a second: p50 32 ms, p95 108 ms, p99 1.2 s.
  - Report: `apps/backend/load/SCALE10K.md`.
  - The test lifts the free-tier daily caps and sets a matching monthly budget, as an agency of that size would. Without those, it measured the simulated quotas, not the platform.
- **Fixes found along the way:**
  - **Analytics summary:** the per-campaign table looked rows up with nested scans (about 1,000 projects × 30 k rows). It now uses indexes in memory. The first, uncached load on a month of data dropped from 2.9 s to 1.2 s.
  - **"Sync now" during the nightly analytics pull:** the nightly pull starts 5 s after every worker boots. A Sync now that arrived during it returned at once with nothing pulled. It now waits for the pull, then fills every missing day. A second nightly tick during a run is still skipped.
  - **No provider after the last retry:** a step or scene whose last retry ended with every provider down or out of quota stopped at the gate without the "no provider" alert. It now raises the same alert (deduplicated per step and hour) as the gateway path.
- **Tests:** new `stage6-motion-farm` (4: frame-identical, helper hand-off, lease takeover, helper jobs on the render lane), `stage6-voice-backlog` (4), `stage6-comfyui` (3, against a fake ComfyUI server) and `analytics-sync-during-catchup` (1).
  - **Full backend suite: 742/744**, run in two halves.
  - The two failures are known flakes under full-suite load that pass when re-run alone: `g5-offboarding` (shared-file count; 5/5 alone, twice) and the `render.spec` Ken Burns determinism check (passes alone).
- **Owner decisions still open:** V4 (a commercial image vendor with references), V11 (Remotion), converting production to partitions, and the platform reviews.
- Note: Docker Desktop had stopped during the run (tests got connection refused on 5433). Starting it brought the existing containers back; none were recreated.

### 2026-12-08 — Application services, AI settings cache, partitions, read replica, extension contracts ✅
- **Application services (docs/29 §5.2):** `VideosService`, `ClientsService` and `AiSettingsService` now hold the rules for videos, clients and brand kits, and AI keys, overrides, simulation, routes, budgets and usage. Each asserts the policy itself, so the same rules hold for HTTP, MCP, the assistant and jobs. The controllers only parse and reply.
  - New policy actions: `client.create`, `client.update`, `brand_kit.edit`, `video.create`, `video.update` (editor), `ai.read` (editor), `ai.manage` and `budget.manage` (admin). All of them are closed to API keys, as the routes were before.
- **AI settings cache (Capability Registry, second half):** a provider call used to read routes, overrides and keys from Postgres each time (about 15 queries).
  - Each process now keeps a workspace's settings in memory.
  - A change bumps a per-workspace Redis counter. The process that made the change sees it at once; other processes (workers) see it within 3 s; every entry is reloaded after 60 s anyway.
  - Without Redis it simply reads Postgres. A failed load is never cached.
- **Monthly partitions (Stage 7):** `step_events`, `audit_logs` and `analytics_snapshots` can be converted to monthly partitions with a swap in one transaction. The copy, keys, indexes, foreign keys and triggers are carried over, so the audit log stays append-only.
  - Commands: `pnpm --filter @cf/backend partitions status|convert|revert|finalize|ensure|drop-before|drill`.
  - A periodic job `ops.partitions` (every 6 h) keeps 3 future months ready.
  - Pruning and audit retention drop whole expired months first, then trim by row (`(tableoid, ctid)`, so a delete never hits another partition's row).
  - Offboarding exports and the workspace purge read through the parent table only.
  - **Owner step:** converting production (`partitions convert <table>`, then `finalize` once checked) during a quiet hour.
- **Analytics read replica:** set `DATABASE_READ_URL` (and optionally `DB_READ_POOL_SIZE`, `REPLICA_MAX_LAG_S`) and the analytics summary, CSV and 30-day views read from the replica.
  - Unset: the primary, as before.
  - A replica that is unreachable or more than 30 s behind falls back to the primary.
  - Metrics: `cf_db_reads_total{target}` and `cf_db_replica_lag_seconds`.
- **Extension contracts v1:** `packages/shared/src/contracts.ts` and docs/31. Covers the five extension points (provider, social, skill, tool, source), manifests, semver rules and a 180-day deprecation window. Built-in skills, MCP tools and social adapters are checked against them in tests.
- **Ops:** KEDA autoscaling per lane on queue age (`ops/k8s/autoscaling.yaml`).
- **Scheduler fix:** before this fix, a process that took a periodic job's tick but had no handler for it dropped the tick silently. This happens during a rolling deploy that adds a job, and it made `stage2-scheduler` flaky. Such a process now hands the tick back to the queue, up to 20 times, so a process that knows the job runs it.
- **CH-15 (3 replicas, `pnpm --filter @cf/backend chaos:ch15`): PASS.**
  - One scheduled backup.
  - One alert per condition, and each delivered.
  - Exactly one e-mail per alert and admin (6).
  - Every singleton job ran once per tick across the 3 replicas.
  - Report: `apps/backend/chaos/REPORT.md`.
- **NFR-PERF-08 (2 APIs + 5 lane workers, 20 concurrent runs, `load:perf08`): PASS.**
  - All 20 runs reached the approval gate in 127 s, with 0 failed steps and no double charges.
  - API read p95 was 400 ms (limit 500 ms).
  - The oldest queued job waited at most 9.9 s (ai-cloud lane; limit 120 s).
  - Report: `apps/backend/load/PERF08.md`.
- **Tests:** `stage4-services` 7/7, `stage7-partitions` 2/2 (includes the swap drill), `stage7-contracts` 5/5. Full backend suite: 100 suites, all passing.
  - One run had to be split in two after the Jest process ran out of heap.
  - `phase9` now expects the audit CSV's `via` column.
  - The tenant ratchet baseline is lowered from 36 to 18 unscoped calls.

### 2026-12-08 — Scene asset library (V6) and Motion template registry (V10) ✅
- **V6 scene library** (migration 0068 `scene_entities`, `scenes.entity_ids`):
  - On the client page, **Scene library** lists the client's characters, settings and props. Each has a name, aliases, a description, an optional reference picture from the Media Library, a seed and a licence note. One character can be the **main character**. Up to 40 per client; names are unique per kind.
  - API: `GET/POST /clients/:id/library`, `PATCH/DELETE /library/:id` (policy `library.read` / `library.manage`, closed to API keys). Changes are audited (`library.entity.*`).
  - Storyboards tag each scene with the entities its narration, caption or prompt names (whole words, aliases count); the main character joins every character scene and replaces an invented one.
  - The image step adds each tagged entity's description to the prompt and uses the library reference picture when the scene has none. A generated character sheet is saved back to the library, so later videos reuse it.
  - The storyboard editor shows the tags on each scene and can change them (only to this client's live entities).
- **V10 Motion templates** (migration 0069 `motion_templates`, `projects.motion_template_key`):
  - A template is data: a name, brand tokens (background, text and accent colours, weight, case, type style, motion easing, energy) and the presets the Motion writer may use. Every save is a new version; old versions stay.
  - It must keep at least one of Hook, Kinetic text or Sketch explainer, so any scene can be drawn.
  - **Route:** `/templates` (sidebar **Motion templates**, after Media Library). Editor on the left, a live sandboxed preview on the right (layout, shape and the client brand kit to fill unset tokens), version history with restore, archive.
  - Project settings has a **Motion template** picker. A project can only name a live template of its own workspace.
  - Runs use the latest version: tokens override the brand kit and approved look; the deterministic chooser and the writer prompt keep to the allowed presets; a writer that picks another preset is sent back to repair. Each Motion scene output records `motionTemplate {key, version}`.
  - API: `GET/POST /motion-templates`, `POST /motion-templates/preview`, `GET /motion-templates/:key/versions`, `PUT/DELETE /motion-templates/:key` (policy `motion_template.read` / `.manage`). Archiving clears projects that used it; re-creating the name continues its versions.
- **Tests:** `stage6-scene-library.spec.ts` and `stage6-templates.spec.ts` 8/8. Backend and web typecheck clean.

### 2026-12-08 — Video engine v2: native formats (V9), render reliability (V1), streaming media (V12), benchmark harness (V3) ✅
- **V9 native aspect ratios:**
  - Every project has a **Video shape**: 9:16, 16:9 or 1:1. Set it in Project settings, or with `aspectRatio` on `POST /projects` and the MCP `create_project` tool.
  - The video is made in that shape from the start:
    - image prompts get a composition hint;
    - stock search asks Pexels for landscape, portrait or square clips;
    - Motion scenes lay out for the frame;
    - captions move lower and get bigger, with longer lines, on wide frames;
    - QC checks resolution and caption safe areas against that shape.
  - Its version is the **master** (`media_versions.master`, migration 0067). Review, approval, launch and publishing use the master.
  - Extra formats are reframed copies (`master = false`) and cannot be sent for review. A 16:9 project can now ask for a 9:16 copy.
  - The video page, review page and approvals list size the player to the video's shape.
- **V1 render reliability:**
  - Chromium is recycled after `RENDER_BROWSER_RECYCLE_AFTER` pages (200). Pages still open finish on the old browser, which closes after its last page.
  - Each render process sweeps its own work dir every `RENDER_SWEEP_MS` (15 min): temp dirs older than `RENDER_TEMP_TTL_MIN` that no job of the process holds, and old Motion checkpoints. A render box has its own disk, so the cluster-wide retention job never cleaned it.
  - The watchdog still starts at slot acquire, now covered by a test.
  - New gauges: `cf_render_jobs_running/waiting`, `cf_render_browsers`, `cf_render_browser_recycles_total`, `cf_render_swept_dirs_total`. Worker-only processes answer `/healthz` on the metrics port.
  - `docker-compose.prod.yml` has a `render-worker` service under the `split-render` profile (`ROLE=worker`, `WORKER_QUEUES=render`, its own temp volume).
- **V12 streaming media:**
  - `MediaService.putFile` and `downloadToFile` stream (hash in one pass, upload from the file).
  - Edit downloads clips and voice into one work dir, assembles file to file (`assembleFiles`), and uploads the master and each reframed copy from disk.
  - QC streams the master to disk once; probe, analysis and every scene frame read that file. QC used to load it into memory and rewrite it to a temp file for every frame.
  - Optional `RENDER_HW_ENCODER=nvenc|qsv` with a libx264 fallback, sticky after the first failure. Off by default, because hardware encodes are not bit-for-bit repeatable.
- **V3 benchmark harness:**
  - `pnpm --filter @cf/backend bench -- --modes cheap,motion,premium --runs 2 --seconds 60` boots the real app with simulated AI at near-zero latency.
  - It reports p50/p95 wall time per video and step, Motion capture and encode frames per second per core, peak memory, a determinism hash check and AI cost per minute.
  - It uses its own `creatorflow_bench` database, created and migrated on first use. The first full run shared the test database, and a Jest run wiped it mid-benchmark.
  - A failed run is now recorded in the report instead of stopping the benchmark.
  - The published report needs a run on a quiet machine (see below).
- **Tests:**
  - `stage6-formats` 3/3 (sizes, a native 16:9 master with a 9:16 copy and QC pass, a square Motion project);
  - `stage6-render-reliability` 5/5 (recycling, timed sweep, watchdog, gauges, `/healthz`);
  - `stage6-streaming` 3/3 (file put/get, a real run where edit and QC load no clip or render into memory, encoder fallback).


### 2026-12-08 — Platform guide in the app (/guide) ✅
- **Route:** `/guide` (signed-in), shown as **Platform guide** at the end of the sidebar Admin group. Settings → Help links to it.
- **Source:** the page renders `docs/30-Platform-Guide.md` directly when it is built (and on every request in dev), so the doc and the page cannot drift. The web Dockerfile copies the file into the image.
- **Rendering:** a small Markdown renderer (`apps/web/lib/markdown.tsx`) for headings, nested lists, tables, code, rules and inline code, bold and links. It renders no raw HTML. Links to other repo docs show as their names.
- **Section index:** sticky on wide screens and a collapsible list on phones; it highlights the section being read, has a filter, and every heading is an anchor link.
- **Browser check:** `apps/web/e2e/guide.mjs` 8/8:
  - opens from the sidebar;
  - sections, tables and code render, with no raw Markdown;
  - the filter jumps to MCP;
  - the Settings → Help link;
  - dark theme;
  - no sideways scroll at 390 px;
  - no page errors.

### 2026-12-08 — docs/30 Platform Guide ✅
- New [30-Platform-Guide](30-Platform-Guide.md): how the system works today, in one place:
  - modules, processes and queues;
  - the 13 pipeline steps, gates, QC and automatic scene regeneration;
  - AI providers and routing;
  - the 7 skills;
  - the connectors (API keys and scopes, the permission rules, the 21 MCP tools, OAuth, signed webhooks, social platforms);
  - content intelligence, the learning loop and background jobs;
  - where to see each thing in the app, how to test it, and where to change the code.

### 2026-12-08 — Stage 6 batch 30: scene-attributed QC and automatic scene regeneration (docs/29 §7 V7 + V8) ✅
- **V7, QC looks at the content:**
  - The edit step now records where each scene sits in the final render (`sceneTimeline`: the intro plus each clip, after trims).
  - QC grabs one frame from the middle of every scene and sends them to a vision judge (`scene-qc@1`, one call per render) with each scene's caption and the storyboard's character.
  - It reports per scene: garbled AI text, a character that does not match, unsafe content and third-party watermarks fail; captions covering on-screen text warn.
  - The result is a new "Scene content" check whose `scenes` field names the blamed scenes (`QcCheck.scenes`).
  - No vision model or no budget is not a failure: the check warns "Not checked" and the rest of QC decides.
  - New `true_peak` audio check: pass at or under −1 dBTP, warn up to 0, fail above (clipping). Renders measure about −10 dBTP.
- **V8, regenerate only the failing scenes:**
  - When the only failing check is Scene content, the QC step throws `RegenerateScenes`.
  - In one transaction, the engine:
    - bills the judge call and saves the QC report of the bad render;
    - remakes only those scenes' images and clips (a Motion scene only its clip), then renders and checks again;
    - logs a `qc.auto_regenerate` event naming the scenes.
  - Other scenes keep their media.
  - Each scene gets 2 automatic tries (`SCENE_QC_MAX_AUTO`). After that, or when anything else fails (black frames, loudness…), the run waits at the `qc_review` gate as before.
  - Media Library scenes are never remade automatically.
  - `GateRequired` can now carry the step's result, so a QC gate also bills the judge call in the gate transaction.
- **Web:**
  - QC check lists show the blamed scenes as chips linking to the Scenes tab, with a note that failing scenes are remade automatically up to twice.
  - The run's QC output lists the scenes next to the check.
- **Tests:**
  - `test/stage6-scene-qc.spec.ts` 3/3, with real FFmpeg renders and the simulated judge (`simulate.sceneQcFail` / `sceneQcFailTimes`):
    - the check mapping;
    - scene 2 fails once → only scene 2's image and clip are remade (task regens `[0,1,0]`), version 2 passes, the run completes;
    - scene 2 keeps failing → 2 automatic tries, then the `qc_review` gate on version 3.
  - Regressions pass: phase2, phase5 (QC gate and override), phase6, stage2-lanes, stage4-dispatch, style-score, g3-music.
- **Deferred from V7:**
  - silence on the voice stem and the voice-to-music ratio (need a stems export from assembly);
  - the ASR word error rate against the script (needs a local Whisper).

### 2026-12-08 — Stage 5 batch 29: insight-summariser skill (docs/29 §9.3) ✅
- **New skill `insight-summariser` (`insight-summary@1`):**
  - Registered in the Skill Registry with 2 evals (no invented numbers; a flat playbook), and exported as `skills/insight-summariser/SKILL.md` with its golden output.
  - It declares the `playbook` context provider.
- **What it does:**
  - It explains a client's playbook to the creative team in 2–3 sentences and up to 5 actions.
  - The numbers stay the SQL-computed insights. A guard compares every number in the answer with the insights, sample size, suggestion and notes, and refuses the summary (502, not saved) if it contains any other number.
- **How it runs:**
  - `POST /clients/:id/playbook/summary` needs `playbook.edit` (editor; never keys) and a ready playbook (409 otherwise).
  - It runs on the worker `interactive` lane (no AI call in an HTTP request).
  - It is billed as an `ai_usage` row outside any run, settled against the budget hold, and audited as `playbook.summary`.
- **Storage:**
  - Migration 0066 adds `client_playbooks.summary` (text, bullets, skill, provider, simulated, `forVersion`, generatedAt).
  - When the nightly job writes a new version, the last summary is carried along. It still names the version it was written for, so the card can say the numbers have moved.
- **Web:** the playbook card gains "In plain words":
  - the summary with its actions;
  - the skill and provider that wrote it;
  - a note when it was written for an older version;
  - a Write / Rewrite button with an inline error.
- **Tests:**
  - `test/stage5-summary.spec.ts` 2/2:
    - the skill and its evals, and the number guard;
    - an end-to-end summary that is billed, audited and stored, then carried to version 2 as older; a not-ready playbook → 409; another workspace → 404.
  - Regressions pass:
    - stage4-skills (its list now includes the summariser);
    - stage5-learning, stage4-dispatch, stage4-policy, g6-schema-lint, stage2-lanes.

### 2026-12-08 — Stage 5 batch 28: richer platform metrics, metric definitions m2 (docs/29 §9.1) ✅
- **New numbers per platform**, all best effort, so the counters still arrive when a richer call is refused:
  - **YouTube:**
    - `yt-analytics.readonly` is now requested. It is added to docs/24 §2 with its justification and the demo step, before the Google verification is submitted.
    - With it, YouTube Analytics gives engaged views (falling back without it if the project lacks the metric), average view %, watch time, shares, subscribers gained, and the `audienceWatchRatio` curve kept as 10 points.
    - Channels connected before keep working without it.
  - **Instagram:** reel reach, saves, average watch time and `reels_skip_rate`, in a second call that a non-reel may refuse.
  - **Facebook:** `fb_reels_total_plays`, `post_video_avg_time_watched` and unique reach.
  - **Threads:** unchanged (views, replies, reposts, quotes, shares; no watch time).
  - **Simulator:** reports the same set per platform, deterministically.
- **Storage:**
  - Migration 0065 adds the following, all null when not reported:
    - on `analytics_snapshots`: `engaged_views`, `avg_view_pct`, `saves`, `reach`, `skip_rate`, `follows`;
    - on `post_outcomes`: `engaged_views`, `hook_hold`, `completion`, `save_rate`, `follow_rate`.
  - `METRIC_DEF_VERSION` is now `m2`.
- **Learning:**
  - **New terms** (shared `hookHoldOf` / `completionOf`):
    - hook hold = 1 − 3-second skip rate, else the retention curve's second point;
    - completion = average view %, else the curve's end;
    - saves per reach;
    - follows per view.
  - **How they enter the score:** the composite adds them with per-goal weights only when the post and at least 3 baseline posts have them. The four core terms keep the rest of the weight, so an account without them scores exactly as m1 (tested).
- **Web:**
  - The post's Performance card gains "How it held attention": engaged views, hook hold, average watched, saves (with the share of reach) and follows, shown only when reported.
  - It also shows a 10-bar retention curve with a full text alternative.
- **Tests:**
  - `test/stage5-metrics.spec.ts` 7/7:
    - m1 equality without rich numbers;
    - hook hold and saves raising the score;
    - the curve fallbacks;
    - YouTube Analytics parsing, and counters only without the scope;
    - the simulator's per-platform numbers.
  - Regressions pass (45/45): stage5-learning (now checks `METRIC_DEF_VERSION`), phase8, analytics-retention, youtube, g4-meta.

### 2026-12-08 — Stage 2 batch 27: trace context from request to provider call (docs/29 §4.4) ✅
- **W3C Trace Context** (`platform/trace.ts`), with no new dependencies.
- **HTTP:**
  - Every request continues the caller's `traceparent` or starts a trace.
  - It puts `traceId`/`spanId`/`parentSpanId` in the log context, so every log line of the request carries them (including pino-http's request line).
  - It returns its own `traceparent` header.
  - Invalid or all-zero ids start a fresh trace.
- **Jobs:**
  - Every outbox envelope carries a child `traceparent` of the span that enqueued it.
  - The worker opens each step or scene-task job as a new span of that trace.
  - So the request that started a run, every step and task after it (each enqueued by the job before), and each provider call (the gateway already adds `provider` to the log context) share one trace id.
- **MCP:** `tools/call` joins `_meta.traceparent` when the client sends one, and the loopback route call carries the current span.
- **Not done here, by choice:** exporting spans. The ids are standard, so an OpenTelemetry SDK and collector can be added at deploy time and continue the same traces (an owner/infra decision with a new dependency).
- **Tests:**
  - `test/stage2-trace.spec.ts` 3/3:
    - parse and format, rejecting bad and zero ids;
    - a request continues and echoes the trace;
    - a research → script run carries the caller's trace id in every job envelope, each job its own span.
  - Regressions pass (41/41): g6-log-context, stage4-mcp, stage4-mcp-tasks, stage2-lanes, phase3, stage4-audit-via.

### 2026-12-08 — Stage 2 batch 26: tenant guard for Prisma (docs/29 §4.3) ✅
- **`prisma.tenant(workspaceId)`** (`platform/tenant.ts`, a Prisma client extension) confines every query on a tenant model to one workspace. Tenant models are all models with a `workspaceId` column, read from the generated schema so new tables are covered.
  - **Reads, counts, aggregates, updates and deletes:**
    - ordinary filters get the workspace AND-ed on;
    - unique lookups (`findUnique`, `update`, `delete`, `upsert`) get it beside the id.
    - So another workspace's row is invisible even by id, and cannot be changed or removed.
  - **Creates** (including createMany and an upsert's create) are stamped with the workspace.
  - **Refused with `TenantViolation`:**
    - a row or relation naming another workspace;
    - a unique lookup filtered on another workspace;
    - an update that would move a row.
  - Works inside `$transaction`. `plainTx()` passes the scoped transaction to code that takes a plain one (audit).
  - **Not covered:** raw SQL and nested relation writes stay explicit.
- **First user:** `ProjectsService` (batch 25) now uses the tenant client for its project, video, render and client queries.
- **Lint ratchet** (`scripts/tenant-scan.mjs`, run by `check-boundaries`):
  - It counts tenant-model Prisma calls in controllers whose arguments never mention `workspaceId`.
  - Today there are 36, all scoped through a parent row the request already checked (for example a style reference by a verified project id).
  - The baseline is in `scripts/tenant-baseline.json`. The check fails if the count grows, and asks to lower the baseline when it shrinks.
  - Postgres RLS stays a growth-stage option.
- **Tests:**
  - `test/stage2-tenant.spec.ts` 5/5. It covers:
    - the tenant model list;
    - another workspace's client invisible and untouchable by id;
    - creates stamped, and cross-workspace data, filters, moves and batches refused;
    - transactions and non-tenant models;
    - the ratchet passing.
  - Regressions pass: stage4-audit-via, phase1, multi-video-p4 (41/41).

### 2026-12-08 — Stage 4 batch 25: application services start, and the audit trail records keys and apps (docs/29 §5.1, §5.2) ✅
- **Audit "via":**
  - New column `audit_logs.via` (migration 0064):
    - null = done in the web app;
    - `api_key:<id>` or `oauth:<grantId>` = done through an API key or a connected app.
  - The actor stays the person, as before. `via` records how the action was done.
  - **How it is filled:**
    - a request context (AsyncLocalStorage, `platform/request-context.ts`) is opened per HTTP request;
    - the bearer guard marks it;
    - `AuditService.record` fills `via` from it.
    - So all ~100 audit call sites record it without changes.
  - **Where it shows:**
    - the audit API returns `via: { kind, name }`, with the key's name or the connected app's name;
    - the CSV export gains a trailing `via` column;
    - the web audit page shows a "via API key “name”" / "via app “name”" chip under the actor.
- **§5.2 application services:**
  - **`ProjectsService`** (workspace module, exported from `public/`) now holds the project rules: list with video counts, create with Video #1 and audit, get, and optimistic update.
  - **Each method asserts the policy** for its actor, so a caller outside HTTP (agent, job, MCP) cannot skip the check. `ProjectsController` is HTTP only.
  - New policy action `project.update` (editor, write, not open to keys, which is unchanged behaviour). PATCH /projects/:id carries `@Act('project.update')`.
  - `RunsService` (orchestration) and `ContentService` (content) are now exported through `public/` as the plan asked.
  - **Not yet:** the heavier Prisma use in the videos, clients and ai controllers. It moves the same way when those entry points get MCP or agent callers.
- **Tests:**
  - `test/stage4-audit-via.spec.ts` 2/2. It covers:
    - a key-made project is audited via the key, and the same action in the app is not;
    - the audit API names the key;
    - the CSV carries `via`;
    - ProjectsService refuses a read-only key and an API-key update, and allows an agent create (which also makes Video #1).
  - Regressions pass (89/89): stage4-policy, stage4-mcp, stage4-oauth, stage4-mcp-tasks, phase1, phase13-lifecycle, g5-offboarding, g5-retention, g6-schema-lint, multi-video-p4, launch.

### 2026-12-08 — Stage 4 batch 24: StepHandlerRegistry and context providers (docs/29 §5.4) ✅
- **StepHandlerRegistry** (`orchestration/internal/step-handlers.ts`):
  - One table from pipeline node to the processor that runs it, built once at startup. A node claimed twice, or an unknown node, fails at boot.
  - It replaces the `handles()` ternary chain in both worker paths (steps and scene tasks).
  - Fake-media runs keep content steps and use the gateway stand-in for media, approval, publishing and analytics, exactly as before. `start` has no processor and uses the stand-in.
  - `describe()` lists every node with its owner module and skill (`script@N`).
  - The worker no longer injects the five processors.
- **Context providers** (content processor):
  - What a step reads beyond its own row now goes through `provide(ctx, skill, provider, key, load)`:
    - prior outputs: the niche pick, the project's used hooks, the chosen idea, the latest script;
    - the client's sources (research retrieval, and the fact check's corpus probe and retrieval);
    - the playbook;
    - the style look.
  - The engine refuses a provider the skill did not declare in its sidecar (`contextProviders`), so permissions sit in the engine, not the prompt.
  - Each load runs once per step.
  - The providers a step used are recorded on its output (`data.context`). For example, research uses `prior_outputs`+`sources`; script uses `playbook`+`prior_outputs`+`sources` (the last via its fact-checker skill); story uses `prior_outputs`+`style_look`.
  - The voice step has no skill and passes null.
  - Brand kit and brief still load with the step itself.
- **No behaviour change:** the outputs, hashes and dispatch order are unchanged; the artifact mapper (data-driven `persist`) is not done yet.
- **Tests:**
  - `test/stage4-dispatch.spec.ts` 5/5:
    - node ownership and skills;
    - the fake-media fallback;
    - provider names;
    - an undeclared provider is refused, and a repeated load runs once;
    - a research → script → story run records each step's providers.
  - Regressions all pass: stage4-skills, stage5-factcheck, stage5-sources, phase3–7, stage2-lanes, stage4-mcp-tasks (114/114).

### 2026-12-08 — Stage 5 batch 23: YouTube channels and uploaded documents as sources (docs/29 §8) ✅
- **YouTube sources (kind `youtube`):**
  - A channel address (`/channel/UC…`, `/@handle`, `/c/…`, `/user/…`, or the `feeds/videos.xml?channel_id=` feed) is resolved to the channel's Atom feed. A handle page is read once for its channel id (canonical link or `externalId`).
  - Each video is stored with its `media:description` as the text, then fetched on the same schedule as RSS.
  - No API key is needed.
- **Uploaded documents (kind `upload`):**
  - `POST /clients/:id/sources/upload` takes a title and either text or HTML (HTML is read as text, without nav or script). Limits are 200 to 200,000 characters. Needs the `source.manage` policy action.
  - The upload is chunked like any page and cited as `upload://<sourceId>`.
  - It is never fetched (a fetch-now request gets a 400), never ages out of retrieval, and is never pruned. It is the client's own reference material.
  - Audit `intel.source.upload`.
- **Web:**
  - The sources card has a "Paste a document" form, kind icons and a "Kept" badge for uploads, and no fetch or pause buttons on uploads.
  - The new `SourceLink` shows an uploaded document as a named, unlinked reference everywhere citations appear: opportunities, research and the fact check.
- **Migration 0063:** `intel_sources.kind` accepts `youtube` and `upload`.
- **Fix found by the regressions:**
  - The client offboarding export failed (`text = uuid`) because `oauth_grants.client_id` (the OAuth app id) matched its `client_id` link scan.
  - The OAuth tables are now skipped by offboarding.
  - This came from the OAuth batch, not this one.
- **Tests:**
  - `test/stage5-sources.spec.ts` 3/3. It covers:
    - channel address parsing;
    - a YouTube feed source storing descriptions;
    - an upload that is kept after 200 days and through the pruner, and that grounds a fact check, which flags a contradicting script with `upload://` evidence.
  - Regressions pass: stage5-intel, stage5-factcheck, stage2-scheduler, g6-schema-lint, g5-offboarding 5/5.

### 2026-12-08 — Stage 4 batch 22: MCP v3, tasks and idempotency (docs/29 §6.3) ✅
- **Tasks (MCP tasks extension):**
  - **How it is exposed:**
    - `initialize` advertises `capabilities.tasks.requests.tools.call`.
    - `tools/list` marks `start_run` with `execution.taskSupport: "optional"`.
  - **Starting a task:** calling `start_run` with `params.task` returns a `CreateTaskResult`. **The task id is the workflow run id:** the durable run is the task, so there is no second state machine.
  - **`tasks/get`** reads the run with the caller's own credentials and maps its status:
    - running / paused → `working` (with a "n/m steps done" message);
    - waiting → `input_required` ("Waiting for a person: pick_niche …");
    - completed / failed / cancelled stay as they are, with readable messages.
  - **`tasks/result`** returns the finished run (with `_meta io.modelcontextprotocol/related-task`). Before the run finishes it gives error -32002 "not finished, poll tasks/get".
  - Another workspace's run, or a non-UUID, is an unknown task (-32602).
  - Cancel is not offered: stopping a run stays with people.
- **New tool `choose_niche`** (new policy action `niche.choose`, spend scope; the niche gate route now carries `@Act('niche.choose')`). It continues a run waiting at `pick_niche`. A read-only key does not see the tool.
- **`idempotencyKey` on every write tool:**
  - it is added automatically to every non-read tool's schema by the policy projection;
  - a retry with the same key returns the first answer for 24 h, and for `start_run` as a task the same task;
  - a concurrent duplicate gets "IN_PROGRESS";
  - a refused call is forgotten, so it can be fixed and retried with the same key;
  - keys are scoped by workspace, caller (key or user) and tool.
- **Not yet:**
  - MRTR `input_required` confirmation for `schedule_post`, and `server/discover` (both need the 2026-07-28 stateless spec in clients);
  - `get_insights`;
  - per-connection rate limits beyond the existing per-key limit;
  - `traceparent` from `_meta` (comes with OpenTelemetry).
- **Tests:**
  - `test/stage4-mcp-tasks.spec.ts` 4/4:
    - the capabilities and task / idempotency schema;
    - idempotent create_project (one row; a new key makes a new project; a refused call can be retried);
    - start_run as a task: the same key gives the same task and one run, then working → completed and tasks/result; a stranger gets an unknown task;
    - a full run is input_required at pick_niche, tasks/result says not finished, and choose_niche continues it.
  - Regressions all pass (48/48): stage4-mcp, stage4-policy, stage4-oauth, g3-niche-lock, phase4.

### 2026-12-08 — Stage 4 batch 21: Capability Registry, router side (docs/29 §5.3) ✅
- **One place decides whether a provider fits a call** (`ai-gateway/internal/capabilities.ts` `fit()`). It replaces the scattered checks in the router.
  - **Hard requirements** (the provider is skipped, with the reason shown in the run log):
    - **Commercial licence:** weights that forbid commercial use (for example FLUX.1 [dev]) never make client work.
    - **Language:** the voice or alignment engine must speak it.
    - **Vision:** a call with images needs a model that can see them.
  - **Soft preference: the character reference.**
    - `ProviderDef.features.references` says how many reference images a provider can take, and providers that take one go first. No catalog provider takes one yet.
    - A provider that cannot take the reference still draws the scene. The step's notes now say "<provider> cannot take the character reference, so this scene follows the prompt only", instead of the reference being dropped silently.
- **Platform-wide circuit breaker:**
  - **When it trips:** the same provider failing for `BREAKER_GLOBAL_WORKSPACES` workspaces (default 3) within the breaker window is treated as a vendor outage. It opens one circuit for **every** workspace, instead of tripping separately in each of 1,000.
  - **Recovery:** one probe per cooldown goes through for the whole platform, and its success closes the circuit for everyone.
  - Rejected keys, quotas, permanent errors and bad output are each workspace's own problem and never count as an outage.
  - The run log says "failing for several workspaces (likely a provider outage)".
  - Tests set the threshold high (they inject faults in many throwaway workspaces); the new spec lowers it locally.
- **Not in this batch:**
  - **Per-workspace cache of routes, overrides and keys:** this needs cross-replica invalidation (Redis pub/sub) to be safe, so it comes with Stage 7.
  - The JSON-schema operation descriptors, `embed` and `vision` capabilities, and the `agent` call kind.
- **Tests:**
  - `test/stage4-capabilities.spec.ts` 4/4:
    - licence, language and vision refusals;
    - reference ranking and its note, through the real gateway;
    - the global breaker trips at 3 workspaces, lets one probe through, and is closed for all by a success;
    - auth and quota failures never trip it.
  - Regressions all pass (58/58): phase3 (breaker TC-AI-04, fallbacks), g1-languages, style-look, phase5, g2-stock, g3-brand-render.

### 2026-12-08 — Stage 4 batch 20: Skill Registry, first step (docs/29 §5.4) ✅
- **The existing prompts are now versioned skills, with no behaviour change.**
  - The six skills are `niche-finder` (niche@2), `idea-researcher` (research@1), `script-writer` (script@1), `storyboard-artist` (storyboard@1), `scene-rewriter` (scene@1) and `fact-checker` (factcheck@1).
  - Registry: `modules/content/internal/skills.ts`.
  - **Each skill declares:**
    - the step it serves;
    - its routing description;
    - required capabilities;
    - its context providers (brand kit, brief, style look, prior outputs, playbook, sources);
    - its effect (spend) and cost class;
    - its evals.
  - Permissions still come from the engine and the policy layer, never from a skill.
- **Evals:** 10 golden inputs, 1–3 per skill. Their graders check:
  - schema validity;
  - determinism;
  - each skill's own checks (for example: no banned word, hook ≤ 14 words, the fact checker catches the seeded contradiction, the storyboard keeps the scene count);
  - **no output change in simulation:** the digest of each simulated output must match `skills/<name>/evals/golden.json`.
- **Open Agent Skills export:**
  - `pnpm --filter backend skills:export` writes `apps/backend/skills/<name>/SKILL.md`. It has `name` and `description` frontmatter plus metadata, and the instructions are the prompt's system text. The same command refreshes the golden digests.
  - CI fails when a SKILL.md is out of date, or when a prompt change alters output without re-exporting.
- **Reproducibility:**
  - Every new run pins each step's skill version in `options.skills` at start.
  - The step's idempotency hash now includes the pinned version. Runs from before this keep their old hash.
  - Each content step's output records `skill` and an `inputDigest` (hash of the skill version and its first structured input).
  - A run pinned to a skill version this build no longer has fails with a clear PermanentError ("start a new run").
- **Not yet:**
  - replacing the processors' `handles()` chain with a `StepHandlerRegistry`;
  - context providers replacing `Ctx`, and data-driven artifact mappers;
  - the nightly live evals with a small budget;
  - the new skills (hook-writer, repurpose, brand-consistency, caption-writer, visual-qc, insight-summariser).
- **Tests:**
  - `test/stage4-skills.spec.ts` 15/15:
    - the registry;
    - every skill's evals against golden digests;
    - every SKILL.md in sync;
    - a changed output is caught;
    - a real run stores the pins, and its script output records `skill` and `inputDigest`.
  - Regressions all pass (79/79): phase2, phase3, phase4, stage2-lanes (redelivery / idempotency), g3-music (regenerate), g1-languages, stage5-learning, stage5-factcheck.

### 2026-12-08 — Stage 4 batch 19: policy layer and tool projection (docs/29 §5.1, §5.5) ✅
- **One action table** (`modules/auth/internal/policy.ts`), a closed list of 26 actions (`client.read` … `run.start`, `post.schedule`, `approval.decide`). Each action declares:
  - a minimum role;
  - an **effect** (read / write / spend / publish / destructive);
  - whether API keys and OAuth apps may call it;
  - `humanOnly`.
- **Derived from the table:**
  - The API-key scope **is** the effect.
  - The MCP hints follow the effect.
  - Actions keys may not use have no scope at all.
- **The invariant (Pendpost): an agent can never approve or wave through its own work.**
  - `approval.decide`, `qc.override` and `facts.override` are `humanOnly`.
  - They are refused for API keys, OAuth apps, agents and system jobs, even an owner's key with every scope.
  - They are asserted at the route (guard) **and** inside the service methods (`RunsService.approveInternally / overrideQc / overrideFacts`, `ApprovalService.approveInternally`), so a future non-HTTP entry point cannot bypass them.
- **`@Act(action)` replaces `@ApiKeyAllowed(scope)` on all 34 key-open routes.**
  - It sets the scope and the minimum role from the table.
  - The guard runs `Policy.assert` for sessions, keys and OAuth tokens, so a route cannot drift from the table.
  - The human gates and run/step commands also name their action now.
  - Behaviour for the web app is unchanged.
- **MCP tools (§5.5 projection):**
  - each tool declares its `action`; its scope and `readOnlyHint` come from the table;
  - a tool that points at a human-only action fails at load;
  - `tools/list` shows exactly what `Policy.allows` permits for the caller.
- **In-app assistant:** each of its 10 tools maps to an action and is checked with the assistant as an `agent` actor.
- `ActorContext` / `actorKind` now includes `agent` and `system`.
- **Not in this batch:** moving the remaining controller logic into application services (§5.2), and the capability and skill registries (§5.3–5.4).
- **Tests:**
  - `test/stage4-policy.spec.ts` 7/7:
    - human gates are refused for every non-human actor kind;
    - scopes match effects;
    - roles still apply;
    - **every route open to keys** (found by scanning all controllers) names its action, with the same scope, and the three human gates are not among them;
    - an owner's all-scope key gets 403 on approve, QC override and fact override, and `INSUFFICIENT_SCOPE` for a write with a read key;
    - MCP tools' scope and hints match their actions;
    - `tools/list` filtering;
    - assistant tools run as an agent.
  - With stage4-mcp, stage4-oauth, stage4-api-keys, assistant and stage5-factcheck: 49/49.
  - **Full backend suite:** 637 of 644 passed on the first run. The 7 failures, fixed or explained:
    - **Schema lint:** `claim_evidence` (batch 18) and the `oauth_*` tables (batch 14) were missing from the no-workspace allowlist. They are now listed with reasons: platform-wide, or children deleted with a parent that carries `workspace_id`.
    - **phase8 analytics:** a test clock bug. Its "fresh" post was seeded 2.4 h back, which falls on the previous UTC day just after midnight. It is now seeded earlier the same UTC day.
    - **g5-offboarding and phase7 TC-PUB-05:** they pass when run alone. They raced with the running dev server's workers on the shared database.

### 2026-12-08 — Stage 5 batch 18: content intelligence, part 2: grounding and fact check (docs/29 §8.3) ✅
- **Migration `0062_fact_check`:** `claims` (per script: sentence number, claim text, verdict supported / contradicted / unsupported, override by / reason / time) and `claim_evidence` (the source passage it was checked against: chunk, URL, title, the exact quote, stance supports / contradicts).
- **Research is grounded:** the client's own stored passages (best full-text matches for the niche, topic and brief) go to the research model first, as `source` signals, ahead of YouTube and Google Trends. The model never sees raw web text, only stored chunks.
- **Citation check:** a research idea may only cite a URL it was given. A YouTube or Google Trends search page counts only when that kind of signal was given. Anything else is renamed "Unverified: …", its link is removed, and the step notes how many were dropped. The output records `groundedOn` and `droppedCitations`.
- **Fact check on every script** (only when the client has sources, so there is no cost or noise otherwise). New prompt `factcheck@1`:
  - the narration is split into numbered sentences;
  - the best-matching passages (up to 8) are sent inside the untrusted-data fence;
  - the model marks each checkable claim (numbers, dates, findings, rankings; not advice or opinions) as supported, contradicted or unsupported, quoting the passage word for word.
  - **Every quote is verified** against the passage it names (`quoteMatches`). A quote that is not there is dropped, and a verdict left without a quote becomes "unsupported".
  - Unsupported and contradicted claims add warnings to the step.
- **New gate `fact_review` (docs/29 decision D4, the recommended option):**
  - a contradicted claim holds the run at the script step, so nothing more is spent on a wrong fact;
  - `FACT_CHECK_BLOCK=false` turns this into a warning only;
  - steps can now return a gate in their result (`NodeResult.gate`), not only providers and QC;
  - **Ways out:** regenerate or edit the script, or `POST /runs/:id/gates/facts {reason}` (5–500 characters). The override marks the open contradicted claims as overridden by that person, is audited (`facts.override`), and continues the run. Another workspace gets 404; a run that is not waiting gets 409.
  - The assistant's gate help explains it.
- **Script view:** `current.factCheck` is the newest checked version's claims with their quotes and counts.
- **Web:**
  - **Run page:** a "Fact check needs review" card lists only the contradicted claims, each with the source quote and a link (`rel=noopener`). It has Regenerate script, Edit script, and a "Continue anyway" reason box that stays disabled until a reason is typed.
  - **Script page:** a Fact check panel shows a supported / no source / contradicted bar, contradicted claims first and supported ones folded, with override notes. A client without sources gets an "Add sources" link to the client page's Ideas card.
  - Run badges, run lists and the pipeline canvas say "Fact check needs review" / "A source contradicts the script". The research page labels grounded ideas "Your sources".
- **Tests:**
  - `test/stage5-factcheck.spec.ts` 5/5:
    - sentence split;
    - the simulator's supported, contradicted and unsupported verdicts;
    - quote verification;
    - the citation check;
    - a real run against a local feed. A script regenerated with "40%" against a report saying "25%" stops at `fact_review`; the gate shows the quote; a too-short reason is refused; the override continues the run and is audited; a second override gets 409; another workspace gets 404;
    - a client without sources is not checked.
  - Regressions all pass, 57/57: phase4, stage4-mcp, stage5-intel, stage5-learning, g2-trends, assistant.
  - Browser check `e2e/facts.mjs` 7/7 (mocked gate on a real run, reason required, panel, dark theme, 390 px).

### 2026-12-08 — Stage 5 batch 17: content intelligence, part 1 (docs/29 §8) ✅
- **Migration `0061_intel`:**
  - `intel_sources` (RSS/Atom feed or web page per client, fetch interval, ETag / Last-Modified, failure count, lease);
  - `intel_items` (exact `content_hash` unique per client, 64-bit `simhash`, keywords, `duplicate_of`, generated full-text `tsv` + GIN);
  - `intel_chunks` (paragraph-packed passages of each item with their own `tsv`; `model_id` / `dimension` columns ready for embeddings);
  - `intel_opportunities` (score, its four factors, hooks, format, length, platform, citations, status).
- **No pgvector yet:** the Postgres image is `postgres:16-alpine`, which does not ship the `vector` extension, and the dev containers must not be recreated (B11). Search uses Postgres full-text search for now. **Owner step:** switch the image to `pgvector/pgvector:pg16` at the next planned container change; a later migration then adds the `embedding` column and HNSW index.
- **SSRF-safe fetcher (`platform/ssrf.ts` `safeGet`):**
  - every redirect hop is resolved and checked, so a public page cannot bounce us to an internal address;
  - the connection is pinned to the checked address;
  - at most 3 redirects, a byte cap (the read stops), and a 10 s deadline.
  - Webhooks share the same guard; its error text is now generic.
- **New `intel` module** (worker job `intel.fetch`, every `INTEL_TICK_MS`, default 5 min; due sources are claimed with SKIP LOCKED and a lease):
  - `robots.txt` is honoured. Our own group overrides `*`, and the longest matching rule wins.
  - Conditional GET (304 = nothing new).
  - RSS 2.0 / RDF / Atom parsing, plus a light Readability for pages (drops nav, header, footer, scripts and forms; prefers `<article>` / `<main>`).
  - Thin feed entries (under 600 characters) get their article page fetched, at most 5 per run.
  - **Dedupe:** an exact copy is skipped. A SimHash near-copy (≤ 3 bits) from the **same** source is an edit and is skipped. From **another** source it is kept as a mention (the story is spreading) but not chunked.
  - **Failures** back off exponentially (capped at 24 h) and stop the source after 5 in a row; Resume clears the error.
- **Opportunities:** recent items (14 days) are clustered by keyword overlap; a near-copy joins its original's cluster, and the oldest item is the stable key. The score is 0–100: **relevance × velocity × novelty × prior**.
  - **Relevance:** the full-text rank against the client's niche lock and recent project titles, topics and briefs.
  - **Velocity:** mentions in the last 3 days and the number of sources.
  - **Novelty:** 1 minus the highest keyword overlap with the client's past videos and decided ideas.
  - **Prior:** overlap with videos whose posts scored above +0.5σ in the learning loop.
  - **What each one carries:** 3 hooks (the playbook's Thompson-sampled hook type first), a format, the best-performing length from the playbook, and the client's first platform.
  - **Citations** are only stored chunks of fetched items (URL, title, the chunk's opening as the quote).
  - Dismissed and used ideas keep their status across rescoring; undecided ideas that fall away are removed.
- **API:** `GET/POST /clients/:id/sources`, `PATCH/DELETE /intel/sources/:id`, `POST /intel/sources/:id/fetch`, `GET /clients/:id/opportunities` (read, also for keys and apps), `PATCH /intel/opportunities/:id`. Adding a source fetches it at once, so a bad URL, a robots.txt block, a non-feed or a 4xx/5xx is a readable field error. Audited.
- **Limits:** 25 sources per client, 2 MB feeds, 1 MB pages, 50 entries per fetch. The pruner deletes items after 90 days, and undecided ideas after 28 days.
- **MCP:** new `list_opportunities` read tool (it tells the model to cite only the given sources).
- **Web:** an "Ideas from sources" card on the client page:
  - each idea shows its score badge, four factor meters (Fit, Momentum, New, Track record), hooks, and source links (`noopener noreferrer nofollow`) with quotes;
  - Dismiss;
  - "Use for a project" opens New project prefilled with the idea's title and topic and marks the idea used;
  - the source list shows status, last check and last error, with Check now, Pause/Resume and Remove.
  - Browser check `e2e/intel.mjs`: 8/8 (mocked routes; no dev data written, no outside site fetched).
- **Tests:** `stage5-intel.spec.ts` 7/7, covering:
  - parsing, readability, SimHash, robots.txt and chunking;
  - the fetcher's private-address refusal, redirects and byte cap;
  - a feed plus a thin article, a cross-source near-duplicate, niche relevance ranking, citations matching stored chunks, ETag 304, and dismiss surviving rescoring;
  - web pages and Atom through a redirect; robots.txt, non-feed, 404 and duplicate refusals; tenant 404s;
  - backoff to "error" after 5 failures, then resume and the worker tick;
  - MCP with a read key (keys cannot add sources).
  - Regression: webhooks, learning, MCP and scheduler 33/33.
- **Next (§8.3):** research grounded on retrieved chunks with checked citations, and the fact-check skill with the `fact_review` gate.

### 2026-12-08 — Stage 5 batch 16: performance learning loop, part 1 (docs/29 §9) ✅
- **Migration numbers:** this session now uses **0060 and up**; 0050–0059 are left for the parallel session (docs/28 work) so the two never collide.
- **Migration `0060_learning_loop`:**
  - `clients.content_goal` (`reach` | `community` | `conversion`, default `reach`);
  - `scripts.hook_type` (the script step now reports it);
  - `video_features` (one row per media version: hook type and text, hook length, duration, scene count, average shot, mode, caption style, voice, music, language, format, prompt version);
  - `post_features` (local hour and weekday in the client's timezone, caption length, hashtag count, AI disclosure);
  - `post_outcomes` (numbers frozen at **72 h, 7 d and 30 d**, unique per post and window);
  - `client_playbooks` (versioned; notes, pin, editor).
- **New `learning` module** (worker job `learning.nightly`, every `LEARNING_TICK_MS`, default 6 h):
  - Freezes each published post's outcome from the snapshot nearest the window's end. Only posts that have numbers there are selected, so posts a platform never reported cannot crowd out the rest.
  - Scores each outcome as a **composite z-score against the same account's last 20 posts**: log views, engagement per view, shares per view and watch time per view, weighted by the client's goal. Never views alone. Fewer than 3 earlier posts = no baseline, so the post is not learned from. Metric definitions are versioned (`m1`).
  - Rebuilds the playbook of each client that got new outcomes: per-feature effects (hook type, length, caption style, music, mode, posting time, weekday, hashtags), overall and per platform, **shrunk toward zero** (n / (n + 4)). It needs at least 6 posts in total and 3 per value; below that it says "not enough data". A new version is written only when something changed.
  - **Thompson sampling** over hook types picks the next video's hook. It is seeded by the step, so a retry keeps the same pick, and a less-proven pick is marked as an experiment.
- **Feedback into generation:** the script step gets the playbook (top effects, the team's notes and the suggested hook type) as fenced advice placed after the brand tone and banned words, with "brand tone, banned words and facts always win". It now returns `hookType`; hand-written or older scripts get a classified guess, marked `guessed`.
- **API:** `GET /clients/:id/playbook` (also for API keys and OAuth apps with `read`), `POST …/refresh`, `PATCH` (notes, pin, goal; a goal change re-scores past outcomes exactly from the stored rates). Edits and refreshes are audited.
- **MCP:** new `get_playbook` read tool.
- **Web:** a "What works for <client>" card on the client page:
  - the next-video suggestion (marked when it is an experiment);
  - diverging σ bars with platform and sample size;
  - a progress bar while there is not enough data;
  - the goal picker, team notes, Pin, and Recalculate.
  - Browser check `e2e/playbook.mjs`: 7/7, light, dark and 390 px.
- **Tests:** `stage5-learning.spec.ts` 8/8 (statistics, freezing and features, the minimum sample, effects with n, versioning, notes, pin, goal re-score, tenant 404, MCP, the script prompt). Regression: `phase4`, `phase8`, `stage4-mcp` and `analytics-retention` pass. The `phase4` "30 s → 4 scenes" check failed once and passed 3 of 3 alone; its simulator length varies with the random step id, so this flake predates this batch.
- **Still open in Stage 5:** the richer platform metrics of §9.1 (retention, skip rate, `yt-analytics.readonly`), the prose summariser skill, and content intelligence (§8).

### 2026-12-08 — Stage 4 batch 15: MCP review and scheduling tools, publish scope (docs/29 §6.3) ✅
- **New tools:**
  - `get_review_status` (read);
  - `send_for_review` (write; `clientEmail` required);
  - `list_accounts` and `list_posts` (read);
  - `schedule_post` (new `publish` scope): one account, `publishAt` must be at least a minute in the future and in ISO 8601, and the version must be **approved** (the REST route's FR-PUB-03 check, re-checked at upload);
  - `cancel_scheduled_post` (publish, marked destructive);
  - `regenerate_scene` (spend).
  - Still no approve or publish-now tool.
- **Security fix found while building:** `POST /versions/:id/approvals` returns the client review URL, and whoever holds that URL can approve. For API-key and OAuth callers the route now **requires `clientEmail`** (the link goes only to the client by e-mail) and **strips the URL** from the response, so an agent can open a review but never approve its own work.
- **Route markers:** `@ApiKeyAllowed` is added to the approvals list and get (read), send for review (write), social accounts list and posts list/get (read), create and cancel post (publish), and scene regenerate (spend). The decision, publish-now, retry and edit routes stay closed to keys and apps.
- **`publish` scope:**
  - Offered to OAuth: the consent page says "Schedule approved videos" with a "posts publicly" badge, and badge text is now per scope.
  - Offered to API keys: a new "Schedule" option.
- **MCP errors:** they now include field-level problems (e.g. `targets.0.title: YouTube needs a title.`), so the model can fix its arguments and retry.
- **Validation:** `checkArgs` also validates `date-time` and `email` formats and free-text string lists.
- **Tests:** a new end-to-end MCP case:
  - sending without an e-mail is refused (MCP and REST), and the link is never returned;
  - review status shows pending;
  - scheduling before approval fails with APPROVAL_REQUIRED;
  - past or malformed times are refused;
  - a missing YouTube title is reported field by field;
  - after a person approves, the post is scheduled, listed and cancelled;
  - the tool list has no approve or publish-now tool.
  - MCP, OAuth, API key, `phase6` and `phase8` suites: 47/47.
- **Stage 4 exit status:** create → start run → status → send for review now works over OAuth from Claude. Connecting the real Claude needs a public https deployment (owner step). Still open from Stage 4: the policy/services refactor (§5.1–5.2) and the skill and tool registries (§5.3–5.5).

### 2026-12-08 — Stage 4 batch 14: OAuth 2.1 for remote MCP clients (docs/29 §6.2) ✅
- **Migration 0049 `oauth`:**
  - `oauth_clients`: kind `cimd` or `dcr`, plus redirect URIs.
  - `oauth_grants`: one connection = `{client, user, workspace, scopes, resource}`.
  - `oauth_codes`: single use, 10 min.
  - `oauth_tokens`: SHA-256 only. Access tokens `cfo_…` last 1 h; refresh tokens `cfr_…` last 30 days.
- **Discovery:**
  - `/.well-known/oauth-protected-resource[/…]` (RFC 9728) and `/.well-known/oauth-authorization-server` (RFC 8414) on the web origin, through Next rewrites to `/api/v1/oauth/metadata/*`.
  - Every 401 carries `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/api/v1/mcp"`.
  - Token, registration and metadata endpoints send CORS headers for browser clients.
- **Clients:**
  - **CIMD:** the `client_id` is an https URL. Its metadata JSON is fetched through the SSRF guard (moved to `platform/ssrf.ts`, shared with webhooks), must name its own URL as `client_id`, and is cached for 24 h.
  - **RFC 7591 dynamic registration** (`cfc_…`) for older clients.
  - Public clients only. Redirects must be https or loopback, and loopback matches any port (RFC 8252), which is how Claude Code works.
- **Authorization:**
  - New web page `/oauth/authorize`: if signed out it goes to sign-in and returns via a safe `?next=` (same-origin paths only).
  - It shows who is asking (a verified host for CIMD), the workspace and the person's role, and each scope in plain words; spend is flagged as costing credits. It also says the app can never approve, publish, bill or manage the team.
  - Allow or Deny redirects back with `code`, `state` and `iss` (RFC 9207) or `error=access_denied`.
  - PKCE S256 is required. Scopes: `read`, `write`, `spend`, `offline_access`. `resource` must be this server (RFC 8707).
- **Token endpoint:**
  - `authorization_code` with PKCE verification.
  - **A replayed code revokes the grant.**
  - `refresh_token` **rotates**. The first presenter wins; presenting a used refresh token again revokes the whole connection and returns `invalid_grant`.
  - Responses are `no-store`.
  - The revocation endpoint (RFC 7009) is available.
- **Resource side:**
  - The guard accepts `Bearer cfo_…` on the same deny-by-default path as API keys (`@ApiKeyAllowed`), with `actorKind: 'oauth'`.
  - The member's current role and membership apply, so removing someone kills their tokens.
  - A missing scope returns 403 `INSUFFICIENT_SCOPE` plus `WWW-Authenticate: error="insufficient_scope", scope="…"` (step-up).
  - MCP `tools/list` is scope-filtered for OAuth too.
- **Settings → Developers:** a new Connected apps card shows the MCP URL to paste into Claude, the connections (app, scopes, person, last used) and Disconnect (audited `oauth.connect` / `oauth.disconnect`).
- **Pruning:** expired tokens and codes are pruned.
- **Tests:** new `stage4-oauth.spec.ts` (9):
  - discovery and the 401 challenge;
  - registration rules;
  - CIMD success and a mismatched document;
  - request validation (loopback ports, PKCE, scopes, resource, sign-in required);
  - deny;
  - the full code flow with a wrong verifier and code replay;
  - refresh rotation and theft detection;
  - step-up 403 and an invalid token;
  - revoke, disconnect and member removal.
  - The API key, MCP, security, webhooks, tenancy and platform suites still pass (101).
- **Owner step:** to connect Claude for real, the app must be on a public https origin, and `WEB_PUBLIC_URL` must be that origin. Then add `https://<host>/api/v1/mcp` as a custom connector.

### 2026-12-08 — Stage 2 batch 13: no AI calls in HTTP requests (docs/29 Stage 2 exit) ✅
- **Problem:** three editor actions called AI providers inside the API process: regenerate a storyboard scene (LLM), re-voice one line (TTS plus word alignment, CPU-heavy with local Kokoro and Whisper), and voice preview (TTS). They held API CPU and connections for up to 60 s.
- **New `platform/interactive.ts` (`InteractiveJobs`):**
  - A new BullMQ lane, `interactive`, served by workers (`WORKER_QUEUES`, `INTERACTIVE_CONCURRENCY` default 4). It is separate from `ai-cloud`, so an editor action never waits behind bulk pipeline scenes.
  - The API enqueues the action and waits for its outcome through `QueueEvents` (`INTERACTIVE_TIMEOUT_MS` default 150 s). The **HTTP contract is unchanged**, so no web change was needed.
  - Handlers return JSON values. An AppError thrown on the worker comes back with the same status, code, message and details. Any other error becomes a generic 500 that does not leak internals.
  - Each job is tried once, so an AI call is never silently repeated. A job that times out is removed if it has not started and returns 503 "taking longer than usual".
- **`ContentService`:** `regenerateScene`, `regenerateLine` and `preview` are now thin wrappers. The original code runs as `…Now` on the worker.
- **Queue list:** `QUEUES` includes `interactive`, so the metrics gauges cover it. `.env.example` notes that at least one worker must serve it.
- **Not moved:** the assistant chat, which is a conversation by design, and style analysis and tests, which already ran on worker loops.
- **Tests:**
  - new `stage2-interactive.spec.ts` (4): the value round trip runs on the queue; AppError is preserved; crash details are hidden; a timeout gives 503 quickly; unknown jobs are refused; the content actions are registered;
  - existing suites `phase4`, `phase5`, `g3-voice-line`, `stage2-lanes` and `stage2-metrics` pass unchanged (40 tests).

### 2026-12-08 — Stage 2 batch 12: encryption keyring and key rotation (docs/29 §4.5) ✅
- **New ciphertext format:** `v2.<keyId>.<iv>.<tag>.<ct>`, so the key that wrote a value is known.
  - Legacy `v1` values have no key id and are tried against each configured key.
  - AES-256-GCM authentication rejects a wrong key or tampering.
- **New config:**
  - `ENCRYPTION_KEY_ID` (default `k1`);
  - `ENCRYPTION_KEYS_OLD` (`id:base64,…`, retired keys still needed to read old data);
  - `BACKUP_ENCRYPTION_KEY`.
- **Backups:** they get their own key.
  - Format: `CFB2` + key id + iv + tag + ciphertext.
  - Legacy dumps (made with the main key) still restore.
  - A dump made with a key that is no longer configured fails with a clear message.
  - New production check `backup_key`: the backup key must be set and differ from `ENCRYPTION_KEY`, so one leaked key cannot expose both the live data and its backups.
- **`pnpm --filter @cf/backend keys:rotate [--dry-run]`** (`src/rotate-keys.ts` → `platform/key-rotation.ts`):
  - re-encrypts every `_enc` column (TOTP secrets, provider keys, social access and refresh tokens, webhook secrets) with the current key;
  - uses keyset batches and compare-and-set updates, so it is resumable and safe while the app runs;
  - skips values already on the current key;
  - never overwrites a value it cannot decrypt (reported as `failed`, exit code 2);
  - is audited as `platform.keys_rotated`.
- **Docs:** the runbook gets §6.9.1 with the step-by-step rotation procedure. `.env.example` and `.env.production.example` document the new variables, and the test env blanks them.
- **Tests:**
  - new `stage2-keyring.spec.ts` (5):
    - key ids are written;
    - v1 compatibility;
    - tamper detection;
    - old keys decrypt only while listed;
    - every `_enc` column in the database is covered (a schema check, so a new secret column cannot be missed);
    - rotation (dry run, small batches, failed rows untouched, rerun is a no-op, then the test database is put back on its key);
    - backups on their own key with legacy compatibility.
  - `launch.spec` expects the new production check.
- **Full suite** (run with batches 11 and 12): 597/598. The one failure was `g5-offboarding` (shared-file count under load), which passes alone (5/5).

### 2026-12-08 — Stage 2 batch 11: unbounded reads (docs/29 §4.3) ✅
- **`/posts` paging:**
  - The "most recent" list is now keyset-paged with `?limit=` (1 to 100, default 100) and `?cursor=` (the previous page's `nextCursor`). Ordering is `createdAt desc, id desc`, so there are no gaps or repeats when posts share a timestamp.
  - A cursor from another workspace is a 400.
  - Range, project and video lists keep their 500 cap in time order and now say `truncated: true` when there were more.
  - The response is additive (`items`, `truncated`, `nextCursor`), so the web app is unchanged.
- **`runs.get`:** it no longer loads every version of every step output. Only each step's current output is read, and versions are counted with `groupBy`.
- **Session resolution:**
  - It no longer loads all of a user's memberships on every request; it does one indexed lookup of the session workspace's membership.
  - Decision: **no Redis session cache**. A 60 s cache would delay logout, removal, role changes and suspension by up to a minute. The two point lookups are cheap, and correctness of revocation wins.
- **Tests:** new `stage2-reads.spec.ts` (5):
  - paging through 7 posts at 3 per page, with shared timestamps, sees every post once, newest first;
  - a foreign cursor and bad limits are refused;
  - the project list reports `truncated: false`;
  - promotion and removal apply on the very next request;
  - a multi-workspace member gets the session workspace's role.

### 2026-12-08 — Stage 4 batch 10: MCP server v2, write tools (docs/29 §6.3) ✅
- **New tools:**
  - `estimate_run` (read): cost per step and whether the plan and budget allow the run.
  - `create_project` (needs the `write` scope).
  - `start_run` (needs the `spend` scope): takes a project or one planned video, plus template, topic and length, and returns the run id at once with a pointer to `get_run_status`.
  - There is still **no approve, publish or delete tool**. The `start_run` description says the result needs human approval before it is published.
- **Scope-aware `tools/list`:** an API key only sees and can call the tools its scopes allow. The underlying REST route still checks the scope, role, plan, budget and tenant.
- **Calls:** tools now carry a method and body builder. POST tools forward JSON (plus `X-CSRF-Token` for a signed-in browser session); the timeout is 30 s.
- **Validation:** `checkArgs` now validates a JSON Schema subset:
  - UUIDs;
  - bounded, trimmed strings;
  - enums;
  - bounded integers;
  - enum lists (deduplicated);
  - cross-field rules (`start_run` needs exactly one of `projectId` and `videoId`).
- **Tests:** `stage4-mcp.spec.ts` grows from 5 to 9:
  - scope filtering;
  - `create_project` lands in the key's own workspace with trimmed input;
  - schema errors;
  - a foreign client is refused;
  - `start_run` without the spend scope or with a bad target is refused;
  - a foreign project is NOT_FOUND;
  - a real `start_run` returns the run id, and `get_run_status` sees it.
- **Next:** remaining Stage 2 items (`/posts` pagination, session cache, tenant guard, traces) and Stage 5.

### 2026-12-08 — Stage 4 batch 9: outbound webhooks (docs/29 §6.4) ✅
- **Migration 0048 `webhooks`:** `webhook_endpoints` (URL, encrypted secret, events, on/off, failure count) and `webhook_deliveries`, a Postgres delivery queue (status, attempts, next try, lease, last status and error).
- **Events:** `run.completed`, `run.failed`, `run.gate_waiting`, `review.decided`, `post.published`, `post.failed`, `analytics.updated`, plus `ping` for "Send test".
  - They come from the existing realtime hints through a new in-process `RealtimePublisher.onEvent` hook. Hints are published after their transaction commits, so a webhook never announces something that rolled back.
- **Delivery:**
  - Worker processes drain the queue every `WEBHOOK_TICK_MS` (2 s), claiming rows with `FOR UPDATE SKIP LOCKED` and a 60 s lease, so any number of replicas is safe.
  - Each event is a signed JSON POST:
    - `X-CreatorFlow-Signature: v1=HMAC-SHA256(secret, "<timestamp>.<body>")`;
    - `X-CreatorFlow-Timestamp`;
    - `X-CreatorFlow-Event`;
    - `X-CreatorFlow-Delivery`, which keeps the same id across retries so receivers can deduplicate.
  - Any 2xx response counts as success. Redirects are not followed, the timeout is 10 s, and the response read is capped.
  - Retries back off at 30 s, 2 m, 10 m, 1 h and 6 h, then the delivery is marked failed.
  - After 20 failures in a row the endpoint turns itself off and shows the reason.
- **SSRF guard (`ssrf.ts`):**
  - URLs must be https and carry no credentials.
  - Every resolved address must be public. Blocked: private, loopback, link-local and metadata (169.254.x), CGNAT, multicast, reserved, ULA, NAT64, and IPv4-mapped or IPv4-compatible IPv6 (including the hex form the URL parser produces).
  - The check runs on save and again at each send, and the connection is pinned to the checked address, which blocks DNS rebinding.
  - `WEBHOOK_ALLOW_PRIVATE=true` allows http and private addresses for tests and on-prem setups only.
- **API:** `/webhooks` supports list, create (the secret is shown once), PATCH on/off and events, delete, `POST :id/test`, and `GET :id/deliveries`.
  - It is admin only and closed to API keys, so a leaked key cannot redirect events.
  - Create, update and delete are audited.
  - There are at most 10 endpoints per workspace.
- **Pruning:** finished deliveries older than `PRUNE_MESSAGES_DAYS` are pruned.
- **Web:** Settings → Developers gets a Webhooks card:
  - URL and event picker;
  - one-time secret with copy;
  - on/off, "Send test" and delete;
  - a live delivery log with status, tries, HTTP code, error and next try.
- **Tests:** new `stage4-webhooks.spec.ts` (11):
  - SSRF address and URL cases;
  - the secret is encrypted at rest;
  - validation;
  - editors and API keys are refused;
  - tenant isolation;
  - signed ping verified with HMAC;
  - event routing only to subscribed endpoints of the same workspace;
  - run.* mapping;
  - retry after 500 and 503, then success with the same delivery id;
  - permanent failure after 6 tries;
  - a disabled endpoint gets nothing.
- **Next:** MCP v2 write tools, then the remaining Stage 2 items.

### 2026-12-08 — Stage 4 batch 8: MCP server v1 (docs/29 §6.3) ✅
- **New `mcp` module:** `POST /api/v1/mcp`, stateless Streamable HTTP. Every POST is a complete JSON-RPC exchange answered as `application/json`, so it scales across API replicas without sticky sessions. `GET` returns 405, since there is no server stream.
- **Protocol:**
  - `initialize` negotiates 2025-11-25, 2025-06-18 or 2025-03-26.
  - `ping`, `tools/list` and `tools/call` are supported.
  - Notifications get 202, batches work, and unknown methods return -32601.
- **Tools (read-only):** `list_clients`, `list_projects`, `get_project`, `list_videos`, `get_video`, `list_runs`, `get_run_status`, `get_analytics`.
  - Each tool calls the existing REST route on the same server with the caller's own key, so guards, scopes, roles and tenant filters apply unchanged and no logic is duplicated.
  - Arguments are validated (UUIDs only) before they become a path.
  - Failures come back as `isError` tool results.
  - There is **no approve, publish or delete tool**.
- **Auth:** an API key with the `read` scope (`Authorization: Bearer cfk_…`). Claude Code, for example: `claude mcp add --transport http creatorflow https://<host>/api/v1/mcp --header "Authorization: Bearer cfk_…"`.
- **No new dependency:** the protocol surface used is small, and the official SDK can replace the handler when v2 adds OAuth and write tools.
- **Tests:** new `stage4-mcp.spec.ts` (5): initialize, tools/list, tenant-scoped calls, argument validation, batches, 405, scope and no key.
- **Next (v2):** write tools (`create_project`, `start_run` with a task handle), the OAuth 2.1 server for remote connectors, and outbound webhooks.

### 2026-12-08 — Stage 4 batch 7: API keys (docs/29 §6.1, first part of §5.1) ✅
- **Migration 0047 `api_keys`:** a `cfk_<random>` key. Only its SHA-256 is stored, and the key is shown once. Each key has scopes (`read`, `write`, `spend`, `publish`), an optional expiry, `last_used_at`, and can be revoked. 0047 is in the Stage 1/2 range on purpose: the other session uses 0050+.
- **Guard:**
  - `Authorization: Bearer cfk_…` with no session cookie takes the key path, with no CSRF.
  - **Deny by default:** only routes marked `@ApiKeyAllowed(scope)` accept keys, and the key must hold that scope (`403 INSUFFICIENT_SCOPE` with `required`/`granted`).
  - The key acts as its maker with the maker's **current** role. A removed or deactivated member's keys stop working, as do keys in a suspended workspace.
  - Rate limit: 240 calls a minute per key.
  - `AuthContext.actorKind` is `'user' | 'api_key'`, the start of the policy layer (§5.1).
- **Open to keys:**
  - read: clients, projects, videos, runs (list/get/events), templates, estimates, analytics.
  - write: create project.
  - spend: start a run (project or video).
- **Never open to keys:** approvals and gates, team, billing, key management (a leaked key cannot mint keys), social accounts, platform routes.
- **UI:** Settings → **Developers** (admins). Create a key with a name, scopes and expiry; copy it once; see prefix, scopes and last use; revoke. Create and revoke are audited.
- **Tests:** new `stage4-api-keys.spec.ts` (7). Covered: hash-only storage, validation, editors refused, tenant isolation, each scope, closed routes, revoked/expired/unknown/orphaned keys, and CSRF still enforced for cookies. Green with phase1, phase10-tenancy and g3 (53).
- **Next:** MCP server v1 (read tools over API keys, §6.3).

### 2026-12-08 — Stage 2 batch 6: Prometheus metrics (docs/29 §4.4) ✅
- **`platform/metrics.ts`:**
  - A small registry in the Prometheus text format, with no new dependency. It is served on `METRICS_PORT` by each process, so worker-only processes have metrics too. An optional `METRICS_TOKEN` bearer protects the scrape.
  - **Queue gauges:** `cf_queue_jobs{queue,state}` and **`cf_queue_oldest_waiting_seconds{queue}`**, the signal to autoscale each lane on (ADR-009 #4).
  - **Histograms:** `cf_step_duration_seconds{lane,node,outcome}` and `cf_task_duration_seconds`.
  - **Counters:** `cf_provider_calls_total{provider,capability,outcome}`, `cf_provider_call_seconds`, `cf_ai_cost_usd_total{provider}` (cost per video = this ÷ finished `edit` steps), `cf_posts_total{platform,outcome}`, `cf_periodic_runs_total{job,outcome}`.
  - **Process:** `cf_event_loop_lag_seconds` (p99), resident and heap memory.
- **Not done yet:**
  - OpenTelemetry traces (HTTP → outbox → job → provider). They need the OTel SDK packages (a dependency change), so they are left for a later batch.
  - The dashboard itself (Grafana), which belongs with hosting decision D3.
- **Tests:** new `stage2-metrics.spec.ts` (3). Related suites green: phase2, phase3, phase7, phase9, claude-adapter, stage2-*; 82 tests.

### 2026-12-08 — Stage 2 batch 5: execution lanes (docs/29 §4.1) ✅
- **Lanes:**
  - `NODES` carries a `lane`: `edit` and `qc` go to a new **`render`** queue, every other step stays on `orchestration`, and scene tasks on `ai-cloud`. `laneOf()` lives in `@cf/shared`.
  - The outbox row records the lane.
  - The reconciler checks a lost job in the queue its outbox row was relayed to, so steps already in flight at deploy time are still found.
- **`WORKER_QUEUES`:** a comma list per process (empty = all). For example, a render box runs `WORKER_QUEUES=render` and scales on that queue's age. The `system` (periodic) queue follows the same switch. `RENDER_LANE_CONCURRENCY` defaults to 4; the render semaphore still bounds the heavy work.
- **Scheduler fix:**
  - BullMQ fires an `every` scheduler at once. The first iteration is now skipped (like `setInterval`), and an existing scheduler with the same interval is not re-created at boot.
  - The planner's Redis lock is now per environment (`<QUEUE_PREFIX>:schedule:planner`) and lasts at most 10 min. A pass killed mid-way had left the shared `cf:schedule:planner` lock for a whole hour (it was 1 h in tests), silencing the planner. The stale lock was removed from the dev Redis.
- **Tests:** new `stage2-lanes.spec.ts`. The full suite found the planner-lock problem (8 failures in multi-video p4/p6/e2e); after the fix those suites pass 10/10, and the rest of the run was green (555).

### 2026-12-08 — Stage 2 batch 4: one scheduler (B10), indexes, pruning, worker shutdown ✅ (docs/29 §4.2–4.5)
- **One scheduler (`platform/scheduler.ts`, `PeriodicJobs`):**
  - Eleven singleton loops are now BullMQ Job Schedulers on a new `system` queue. They run once per tick across all worker replicas and show in Bull Board. The loops: analytics catch-up, approval reminders, billing, lifecycle, alert scan, alert delivery, backups, retention, posting schedule, purge, offboarding.
  - A Redis lease stops a job from overlapping itself.
  - Every worker upserts the schedulers at boot, so a Redis wipe heals on restart.
  - `SCHEDULER=local` keeps the old timers for a single process.
  - Claim loops that are already safe on every replica stay local: the publisher, the style analysers and the outbox relay.
- **Indexes (migration 0046):** `media_versions` and `media_assets` (workspace, created), `workflow_steps` (workspace, status), runs and posts (status, updated), `audit_logs(at)`, `step_events(at)`, `sessions(expires_at)`, `outbound_messages(created_at)`, `sim_platform_posts(created_at)`, `outbox_events(sent_at)`. Applied to the dev DB.
- **Pruning (`ops/internal/prune.service.ts`, hourly):**
  - Retention per table: sent outbox rows after 1 day (except rows whose step or task is still in flight), expired sessions, expired checkout sessions after 7 days, `step_events` after 180 days, `outbound_messages` after 365 days, simulated platform posts after 60 days.
  - Deletes run in 5k-row batches by ctid.
  - `ai_usage`, invoices and the audit log are never pruned here.
- **Worker shutdown:** a `ROLE=worker` process now enables shutdown hooks, so SIGTERM closes BullMQ workers, schedulers and connections cleanly.
- **Tests:** new `stage2-scheduler.spec.ts`: registration, two replicas giving one run per tick with no overlap, lease, and pruning by retention. **Full backend suite: 560/561.** The one failure was `render.spec` Ken Burns determinism, a flake under load; it passed 26/26 when re-run alone.

### 2026-12-08 — Stage 1 batch 3 (publishing + analytics): B3, B4, B5, B12, B13 ✅ (docs/29)
- **B3 real analytics:** the background catch-up now takes **today's** snapshot for real accounts, re-reading it at most every 6 h. Real platforms only report current totals, so no back-fill is invented. One post's failure no longer stops the others, and "Sync now" lists a failing post as skipped instead of erroring. Moving "Sync now" onto a queue is part of Stage 2 (lanes).
- **B4 Instagram / Threads:** a container reported `PUBLISHED` without the media id is finished with the id found by our tag. If the platform has not listed the post yet, it checks again shortly. It is never finished with a null id and never published a second time.
- **B5 token refresh:**
  - Only a refusal (permanent error, `invalid_grant`, revoked, Graph code 190) marks an account `needs_reconnect`.
  - A network blip, 5xx or rate limit keeps it connected: the current token is used while valid, otherwise a retryable error is thrown.
  - There is a per-account Redis refresh lock: parallel refreshes call the platform once, which matters because Meta and Threads rotate tokens.
  - The row is re-read before flagging.
  - "Check connection" during an outage answers 503.
- **B12 recovery scan:**
  - `Graph.scan` and YouTube `pageToken` page back until posts are older than the attempt's start (with an hour of slack), up to 6 pages, instead of the newest 50 items.
  - The tag stays in the caption: none of the four platforms has a hidden field that its list endpoints return. Documented here as a known trade-off.
- **B13 post package:**
  - Every post edit now records the whole package (title, caption, hashtags, visibility, first comment, AI label, time) before and after in the audit log.
  - Re-approval of caption changes needs a product decision: the client review today shows the video only. Added to the decisions list.
- **Tests:** new `stage1-publishing.spec.ts` (11). Regression green: phase7, phase8, phase9, g4-meta, youtube, live-adapters, connect-link, multi-video-p6, launch, analytics-retention (88).

### 2026-12-08 — Stage 1 batch 2 (money + honesty): B6, B7, B9 ✅ (docs/29)
- **B6 plan limits under concurrency:**
  - `EntitlementsService.assert(…, tx)` now runs inside the caller's transaction and takes `pg_advisory_xact_lock(hashtext('cf:limit:<ws>:<resource>'))`, so two parallel requests cannot both pass the last free slot.
  - Used by run start (video), client create and team invite.
  - The video count now also includes videos with an active run (running / paused / waiting) this period, not only rendered versions.
- **B7 Razorpay checkout sessions in Postgres:**
  - Migration **0045** `checkout_sessions` replaces the Redis keys.
  - The session is consumed *inside* the payment transaction. If applying the payment fails, the session stays unconsumed and a retry works. A replay after success returns "expired". A late webhook still applies with `anyAge`.
- **B9 local engines in live mode:** with `AI_SIMULATE=false`, Ollama and ComfyUI (no engine built yet) are `not_configured` and `invoke()` throws a permanent error, instead of quietly returning simulated output. Kokoro and whisper.cpp stay available only with `LOCAL_VOICE=real`.
- **Tests:** new `stage1-live-local.spec.ts`. B6 races (5 parallel run starts on a 2-video plan give exactly 2 successes, 4 parallel client creates on a 1-client plan give 1) in `phase11-entitlements`. B7 retry-after-failure in `billing`. Thirteen suites, 154 tests green.

### 2026-12-08 — Stage 1 batch 1 (security): B1, B2, B8, B11 ✅ (docs/29)
- **B1 real client IP:**
  - `TRUST_PROXY` (Express trust value; default `loopback`) and optional `CLIENT_IP_HEADER` (e.g. `cf-connecting-ip`). The header is read only when the direct peer is a trusted proxy.
  - `docker-compose.prod.yml` sets `loopback, linklocal, uniquelocal` + `cf-connecting-ip`.
  - New production start-up check `client_ip` refuses loopback-only trust.
- **B2 system alerts:** alerts with no workspace (disk, backups, queues) are emailed only to `PLATFORM_ALERT_EMAILS`, or to every active platform staff user, plus an optional `PLATFORM_ALERT_TELEGRAM_CHAT`. The live nudge goes only to workspaces with staff members. Tenants no longer receive them.
- **B8 untrusted media:**
  - Every FFmpeg `-i` gets `-protocol_whitelist file,pipe,fd`. Newer FFmpeg reads stdin through `fd`; without it the Motion render broke.
  - Uploads are checked by file signature (`media/internal/sniff.ts`) before streaming to storage. A renamed file gets 415.
- **B11:** compose already binds to 127.0.0.1 with a Redis password. **Recreating the dev containers is still the owner's step.** The runbook (docs/15) now says the preview hostname must route only `^/media/ws/` with a 404 catch-all, never the whole S3 API.
- **Tests:** new `test/stage1-security.spec.ts` (15). It covers the old bug, forged X-Forwarded-For, the edge header from an untrusted peer, platform alert recipients, renamed uploads, and FFmpeg refusing an HLS playlist with an http segment. Re-run green: launch, preview-origin, phase9, phase5, render, media, g2-stock, style-score, style-references.
- **Next:** batch 2 (B6 plan limits, B7 Razorpay checkout in Postgres, B9 local engines in live mode). Migrations 0045–0049 are reserved.

### 2026-12-06 — Plan: scale and extensibility (docs/29)
- **What:** a code-level audit of the whole repo against an external architecture review and reference projects (Postiz clone, MCP and Agent Skills specs, Activepieces, Dify, ComfyUI, Remotion, LangGraph), plus current platform API rules. Result: [29-Scale-and-Extensibility-Plan](29-Scale-and-Extensibility-Plan.md).
- **Verified bugs found (Stage 1, not fixed yet):**
  - Proxy trust makes every user one IP in Docker.
  - Platform alerts are sent to every tenant.
  - Real-account analytics never auto-pull.
  - An IG/Threads post can be marked failed while live.
  - Any refresh error forces a reconnect.
  - Video plan limit can be bypassed.
  - A Razorpay payment is lost if Redis loses the checkout.
  - FFmpeg has no protocol whitelist.
  - Local engines give simulated output in live mode.
  - Loops run once per replica.
  - Preview hostname exposes the S3 API.
  - Recovery tag is in the public caption.
  - Post package isn't covered by approval.
- **Plan shape:** Track X (submit platform reviews now) → 1 correct → 2 scale foundation (lanes, scheduler, indexes, metrics) → 3 real pipeline + pilot → 4 open platform (policy, services, capability/skill/tool registries, API keys, OAuth, MCP) → 5 content intelligence + learning loop → 6 video v2 → 7 growth.
- **Next:** owner decisions D1–D9; reserve migrations 0045+ with parallel sessions; start Stage 1.

### 2026-11-30 — Style references, Phase E: style-match score + "closer to the references" ✅ (docs/27)
- **Migration 0043 `style_scores`:** one advisory score per render made while a pack is active, queued by the edit step in the media-version transaction.
- **Score:** measured parts (colour, pace, motion, brightness against the references) plus a vision judge (`style-judge@1`: look, character, graphics, notes, guidance). It is measured only when there is no vision model or budget. It is billed and never blocks publishing.
- **Closer to the references:** `withClips: true` on an image regenerate also remakes those scenes' clips. The image prompt now carries the regenerate guidance.
- **API:** `GET/POST /videos/:id/style-score`.
- **Web:** a Style match card on the video page.
- **Checked:** new `style-score.spec.ts` 5/5: helpers, a simulated run that is scored, checked again and made closer, and the live judge against the fake Anthropic. Backend and web `tsc` clean; boundaries OK.
- **Not done:** CLIP-type embedding similarity; per-scene "match reference 2".

### 2026-11-30 — Style references, Phase D: generation follows the approved pack ✅ (docs/27)
- **Built:** `StyleLookService` gives each step the project's active pack, and steps record `stylePack {id, version}`. Precedence: video → pack → brand kit → defaults.
  - **Storyboard:** the writer gets the look lines. Style and character come from the pack. Graphic-suited scenes become Motion scenes to match the references' mix (AI-read packs only; not in Motion projects).
  - **Images:** prompts get the pack's style suffix, and the pack's character sheet becomes the character reference. **Premium clips:** the pack's camera move.
  - **Motion:** the writer gets the look and preset mix. Presets render the style tokens (case, weight, font class, easing, zoom). The simulated writer follows the mix.
  - **Edit:** the pack's caption style and music, unless the video chose its own. The video page shows "Project look: …" as the default.
- **No migration.** No new routes; `VideoDetail.projectLook` added.
- **Checked:** new `style-look.spec.ts` 6/6, including a full simulated run with an active pack. Backend and web `tsc` clean; boundaries OK.
- **Not in D:** pace does not change scene lengths; no overlays on picture scenes; reference frames are not sent to image providers (no adapter accepts them yet).

### 2026-11-30 — Style references, Phase C: test shots + approval ✅ (docs/27)
- **Built:**
  - Migration **0042** `style_pack_tests`: test-round columns on `style_packs` (status, attempts, lock, error, request, last round) plus the original character sheet and the brief it was drawn from.
  - `StyleTestService` (worker tick): a round draws the character sheet when the brief is new or a redraw is asked for, then 3 stills (opening shot, character or detail, text space) and a 4 s clip from the first still. Every call is billed. With no video provider, only the clip is skipped (with a note); with no image provider, the round fails with the reason.
  - Shot prompts are built from the pack (`style-test@1`, no extra AI call): scene + style prompt + lighting + colour + "Avoid" + a no-copy rule. A round is "outdated" when the look changes after it.
  - Approval: draft → active, and the previous active pack is archived. "Copy to change" makes a new draft from an active or old pack (no AI call). "Turn off" archives the active pack.
  - API: `POST /projects/:id/style-pack/:packId/test-shots | approve | retire | copy`, all audited.
  - Web: a Test shots block on the Style Pack panel (sample scene, redraw character, the references next to the shots and the clip, prompts, notes), plus Approve, Copy and Turn off buttons and an "in use" banner.
- **Checked:** new `style-tests.spec.ts` 5/5; `style-pack`, `style-references`, `g6-schema-lint` 23/23; backend + web `tsc` clean; boundaries OK. Not viewed in a browser yet (the backend on :4000 is the other session's).
- **Next:** Phase D, so that new videos in the project follow the active pack.

### 2026-11-30 — Style references, Phase B: Style Pack ✅ (docs/27)
- **Built:**
  - Vision input on the AI gateway: `images` on text calls, a `vision` flag on providers (non-vision providers are skipped), and image support in the Claude and Gemini adapters.
  - A one-call style read (`style-read@1`), validated by zod with one repair. Without a vision model, the pack is built from the measurements.
  - Migration **0041** `style_packs` (versioned drafts, built by the worker), full-size reference frames from the chosen key screens, usage billing, and staleness when the references change.
  - API (GET/POST/PATCH) and a web Style Pack panel with editable prompts, character brief, captions, music, overlays and preset weights.
- **Gotcha:** models answer preset weights as relative numbers (`{hook: 2, kinetic: 1}`). The schema now accepts 0–100 and normalises them; a 0–1 cap made valid answers fail.
- **Checked:**
  - `style-pack.spec.ts` passes (10/10), including the live path against the fake Anthropic.
  - Backend and web typecheck pass; boundaries OK.
  - Not viewed in a browser (the other session's backend is on :4000).
- **Next:** Phase C, test shots and approve.

### 2026-11-30 — Style references, Phase A ✅ (docs/27)
- **Decisions (user):**
  - References are per project only.
  - Brand colours are the default.
  - We set the limits: 3 references, videos up to 90 s, all plans.
  - No paid provider spike.
  - The score is advisory only.
- **Built:**
  - Migration **0040** `style_references`, plus a new `style` module with an API and a DB-polled worker tick.
  - `RenderService.measureReference`: pace and cuts, energy, palette, brightness and contrast, loudness, and 3×3 keyframe contact sheets.
  - A web **Style** page per project, with upload, rights checkbox, numbers, swatches, key screens and a "Together" summary.
- **Gotcha:** scene detection.
  - In YUV, a cut between two colours of similar brightness scored only 0.25. Scoring in RGB fixes that.
  - Graphics cuts on the same background score only 0.09–0.23, the same range as in-shot animation. Cuts are therefore detected as a big score *or* a lone one-frame spike (≥ 3× its neighbours, ≥ 4× the local median). On the 36 s preset reel it found exactly its 8 cuts.
- **Checked:**
  - `style-references.spec.ts` passes (12/12).
  - Backend and web typecheck pass; module boundaries OK.
  - The contact sheets were reviewed visually.
  - **Not viewed in a browser:** the backend on :4000 belongs to another session and runs older code, so it was not restarted.
- **Next:** Phase B. Claude vision reads the key screens into a Style Pack: a style prompt and negative prompt, style crops, an original character brief, and tokens.

### 2026-11-30 — Plan: reference reels → project Style Profile (docs/27)
- The user wants each project to take 2–3 uploaded reference reels and have its generated videos follow their look. The plan is in [27-Reference-Reel-Style-Plan](27-Reference-Reel-Style-Plan.md):
  - The pipeline is ffmpeg measurements → keyframe sheets → Claude vision read → merge into a Style Profile → the team approves → generation follows it.
  - The presets get a `StyleTokens` layer, and every render gets a style-match score.
  - Style only, never content.
- Proposed migration: 0040. Four open questions are in §10. Nothing is built yet.
- **Revised the same day:** the references can now be images or videos, and the aim is the *visual* look (characters, art style, graphics) of AI-generated scenes, not only the motion graphics.
  - The plan adds a **Style Pack**: a style prompt and negative prompt, style reference crops, an *original* character sheet in the same style, and style tokens.
  - The Pack feeds the existing Premium path (AI image with a reference → image-to-video).
  - Also added: test shots before approval, a provider spike, and a CLIP-type similarity score. There are now five open questions, in §11.

### 2026-11-30 — Trending video styles, Phase 2: Motion presets ✅ (docs/26)
- **Built:** eight deterministic scene presets in `production/internal/presets.ts`: hook, kinetic, list_item, stat, compare, chat, quote and sketch (a stick-figure explainer).
  - The writer prompt is now **`motion@2`**. The writer answers `{preset, slots}` and the platform renders the HTML. Free-form `{html}` is still accepted as a fallback.
  - Slot errors, and a stat number that is not in the scene text, go back through the existing repair step.
  - The step output records `motionPreset`.
- **Offline writer:** the simulated writer now picks presets from the scene text. A preset named in the team's instructions wins. Fault injection still uses the old free-form file.
- **Gotchas:**
  - The validator rejects a blank frame at 0 %, so every preset shows content on its first frame.
  - SVG dashes on a stretched viewBox (`preserveAspectRatio=none` with `vector-effect`) drew the sketch underline as three dashes. The path is now drawn in real pixels.
- **Checked:**
  - Frames were reviewed visually, and every preset was rendered to MP4 (in the scratchpad, not the repo).
  - `motion-presets.spec.ts` passes. `phase5.spec.ts`: all Motion tests pass.
  - The Cheap-mode block timed out once in a run that took about 8 hours of wall-clock time (the laptop likely slept). It passed on a rerun (4/4, 40 s).
  - Backend typecheck passes. The full suite was not run.
- **Next (proposed, waiting for the user):** a per-project "Video style" (Bold creator, Clean corporate, Explainer, Storyteller) that bundles the preset mix, caption style and music, plus a per-scene preset picker in AI Video Studio.

### 2026-11-30 — Trending video styles, Phase 1: animated caption styles ✅ (docs/26)
- **Research:** a web search of current Reels/Shorts trends showed that animated word-by-word captions are the strongest signal (Opus Pro, 13.5 M clips: 80 % captioned, 78.6 % animated). Plan written in [26-Trending-Video-Styles-Plan](26-Trending-Video-Styles-Plan.md): Phase 1 captions, Phase 2 Motion presets, Phase 3 AI video clips.
- **Built:** six caption styles (`karaoke` default and unchanged, plus `word_pop`, `highlight`, `bounce`, `typewriter`, `clean`) as ASS override tags in `render/internal/captions.ts`. Precedence: video → brand kit → karaoke. Migration **`0039_caption_styles`** adds the columns on `videos` and `brand_kits`; tell parallel sessions before they use 0039.
- **UI:** a "Captions" picker next to Music in AI Video Studio, and a "Caption style" field in the brand kit, each with a looping CSS sample.
- **Gotchas:**
  - ASS override tags carry over to later words on the same line, so every word resets what it animates.
  - Scaling words on a shared line makes it shift sideways, so `bounce` stretches only vertically.
  - The first highlight attempt used a thick `\bord` and looked lumpy. It is now a BorderStyle 3 box on a second layer.
- **Checked:**
  - Frames were rendered with ffmpeg and reviewed visually.
  - `caption-styles.spec.ts` and `g3-brand-render.spec.ts` pass (17/17).
  - Backend and web typecheck pass; module boundaries OK.
  - The full suite was not run, and the web UI was not opened in a browser.
- **Next:** Phase 2 Motion presets.

### 2026-11-27 (session 11, continued): Phase F4, git + CI safety net ✅ (no commits yet)
- **Found:** `creatorflow-app` was already a git repo (initialised 2026-11-25 on `master`, **zero commits**, no remote), with a CI workflow from 2026-11-26. F4 therefore reviewed and hardened what existed instead of starting over.
- **.gitignore gaps fixed:**
  - `apps/web/.next-prod` (the production build dir, `NEXT_DIST_DIR`) was not ignored: 550 files including ~250 MB of webpack cache would have gone into the first commit. Added `.next-*/`.
  - Only `.env` was ignored; `.env.production` or `.env.local` would have been committed. Added `.env.*` with `!.env.example` and `!.env.production.example`.
  - Result: 948 → 399 files would be committed; the largest is `pnpm-lock.yaml` (265 KB).
  - Lesson: gitignore has no trailing comments; `.next-*/   # note` silently matched nothing.
- **Secret scan** (`scripts/check-secrets.mjs`): scans every file git would commit (tracked + untracked-not-ignored, so it works before the first commit) for Anthropic, OpenAI, Razorpay, AWS, GitHub, Slack, Resend, Google, Telegram keys and private keys; fails if `.env` is tracked. `apps/backend/test/` is allowed (obviously fake fixtures). It was proved with a planted AWS-style key (exit 1), then the probe was removed. Clean: 399 files.
- **CI** (`.github/workflows/ci.yml`):
  - **Gap fixed:** render tests launch Playwright's Chromium, which the CI job never installed (the production image gets it from the Playwright base image). Added `playwright install --with-deps chromium`.
  - The storage service was `rustfs/rustfs:latest`; it is now pinned to the digest the suite runs against locally.
  - Added a secret-scan step, `permissions: contents: read`, `concurrency` (a newer push cancels the old run), job timeouts (20 / 45 min), `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`, and push triggers limited to main/master (PRs still run).
- **Checked locally, as CI would run it:**
  - secret scan clean; boundaries OK; typecheck of all packages OK;
  - `pnpm install --frozen-lockfile --lockfile-only` passes and leaves the lockfile unchanged;
  - full backend suite **268/269**, about 20 minutes, jest turn coordinated with ai-agent-ee and ai-agent-46.
- **Known flake:**
  - phase2 `TC-ORC-01` (full run, asserts every scene `attempt === 1` and exactly 28 usage rows) failed once in the full suite. It took 131 s there against 66 s alone. It passed in three later runs (phase2 alone ×2, phase5 → phase2).
  - The error text was not captured (the run's output was filtered).
  - Suspect: under load, `WORKER_STALLED_MS=2000` marks a busy scene job stalled and runs it again.
  - The test was not changed without evidence. If CI hits it, read the assertion message first.
- **Not done (needs the owner):**
  - the first commit (only with the owner's OK);
  - a GitHub remote and branch protection requiring CI;
  - image publishing on tags (the runbook now says "planned").
- **Also noticed:** three `ts-node-dev` backends watch `apps/backend` and race for :4000 (reported by ai-agent-46). Left for the owner; they are not this session's processes.

### 2026-11-27 (session 11, continued): Phase F3, real payments with Razorpay ✅ (needs Razorpay keys)
- **Decision:** the owner chose Razorpay. It uses Payment Links through plain REST, with renewals paid by link; automatic mandates are deferred (ADR-012).
- **Provider** (`billing/internal/razorpay.ts`):
  - `createLink` POSTs `/v1/payment_links` with Basic auth; 5xx or network → TransientError, other errors → PermanentError.
  - `verifyReturn` checks `razorpay_signature` = HMAC-SHA256(key secret, `link_id|reference_id|status|payment_id`). It was checked against the test vector in Razorpay's docs.
  - `verifyWebhook` checks `X-Razorpay-Signature` over the raw body (timing-safe).
  - The provider is active when `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` are set; otherwise billing stays simulated.
- **Billing service:**
  - Checkout creates a link for the plan quote or the unpaid total; the link lives 24 hours.
  - The return and the webhook both call `applyHostedPayment`, which takes the session once (GETDEL) and otherwise finds the invoice `checkout:<token>`, so one payment gives one invoice.
  - A different paid amount → `billing.amount_mismatch` audit, nothing applied.
  - A renewal → open invoice "Awaiting payment by link", past due, alert "Invoice due".
  - The summary reports `provider`.
- **Web and email:**
  - Billing shows a Razorpay note.
  - The past-due banner says "Invoice due" with **Pay now**.
  - The payment method row reads "Razorpay: card, UPI or netbanking, paid by link".
  - Reminder emails say "Your CreatorFlow invoice is due".
- **Fixes on the way:**
  - The webhook returned 500 "stream is not readable" because Nest's JSON parser had already consumed the body. Switched to Nest `rawBody: true`.
  - The test sent a Buffer that supertest serialised as JSON; it now sends the string.
- **Tests:**
  - `test/razorpay.spec.ts` **5/5** against a local fake: signed return, forged signature, webhook + replay, amount mismatch, renewal by link.
  - Regression: billing + phase13 + launch + phase11 **32/32**; browser billing **10/10** (simulated mode unchanged).
- **Open:** Razorpay test keys, a webhook pointed at the public API URL, the FX rate, and KYC before live keys.
- **Next:** F4, git + CI safety net (no commits without the owner's OK).

### 2026-11-27 (session 11, continued): Phase F2, real Claude adapter ✅ (needs a funded key)
- **Gap found first:** the gateway only sent `node` requests to live adapters, but every content step (niche, research, script, storyboard, scene edits) and Motion HTML make `text` requests. A live adapter would never have been used. The gateway now sends text requests to a live adapter's `text()` when one exists, AI_SIMULATE is off and a real key is stored.
- **Adapter** (`ai-gateway/internal/claude.ts`):
  - Uses the official `@anthropic-ai/sdk`, pinned to **1.8.0**, the newest release over two weeks old (1.14.0 was 2 days old).
  - Registered for `claude-haiku-5-5`, `claude-sonnet-5-5` and `claude-opus-5-5`.
  - Request: `messages.stream(...).finalMessage()`; adaptive thinking left on (the 5.5 default) with 8K tokens of room on top of the prompt's output budget; a cacheable system prompt (top-level system block with `cache_control`).
  - Output: ```json fences and surrounding prose are stripped; the step's own schema validation and single repair still apply.
  - Usage: billed with cache writes counted at 1.25× and reads at 0.1×, so the existing price × units formula stays correct.
  - Errors: 401/403 → AuthError; 429 → QuotaError with Retry-After; 5xx, overloaded or network → TransientError; other 4xx → PermanentError; refusal or cut-off → BadOutputError, after which the gateway tries the next provider.
  - "Test key" makes one `models.list({limit:1})` call.
  - `maxRetries: 0`, because the gateway owns retries, fallback and circuit breakers.
  - `ANTHROPIC_BASE_URL` (optional) supports a proxy.
- **Prices checked** against the Claude API reference (not from memory): Haiku 5.5 $0.10/$0.50, Sonnet 5.5 $2/$10 and Opus 5.5 $4/$20 per million tokens all match `packages/shared/src/ai.ts`. Haiku's price above 100K-token prompts ($0.50/$2.50) is not modelled; our prompts are far smaller.
- **Tests:**
  - **Harness:** `test/fake-anthropic.ts` is a local HTTP fake of the Messages API speaking the real wire format: JSON errors and the SSE event sequence. The real SDK is exercised end to end without network or credits.
  - **Adapter 6/6:** fence stripping and request shape; cache-aware units; refusal and cut-off; 401/429/529/400 mapping; abort; key test.
  - **App with `AI_SIMULATE=false` 2/2:** store a key, Test key, route text to Claude, then a call through `AiGateway.call` is answered by Claude and billed $0.0007 for 2K in + 1K out; a rejected key shows AuthError.
  - **Regression:** phase3 + phase4 37/37.
- **Learned:** SDK 1.x sends the key as `Authorization: Bearer`, not `x-api-key`. I checked it in the SDK source; the fake accepts both.
- **Open:**
  - A real call needs an Anthropic key **with credits**. The earlier blocker, "credit balance is too low", still applies.
  - The prompts have not been tuned against real Claude output yet.
- **Next:** F3, real payments (Razorpay).

### 2026-11-27 (session 11, continued): Phase F1, onboarding + lifecycle emails ✅
- **Why:** the user chose the next phase from a ranked list, in this order: onboarding + emails, a real Claude adapter, real payments, then git + CI. They also approved the purge job, which the parallel session built (FR-PLAT-06 is now done; docs updated).
- **Built:**
  - **Backend:**
    - a new `lifecycle` module and migration `0018_lifecycle` (`lifecycle_emails`, `workspaces.onboarding_dismissed_at`);
    - `GET /onboarding`, `PUT /onboarding/dismissed`, `GET /lifecycle/digest-preview`;
    - a worker tick every `LIFECYCLE_TICK_MS`. Each email is claimed by a unique key before it is sent and goes through MessagesService, simulated until Resend is set up;
    - `weeklyDigest` added to notification settings (default on).
  - **Web:** the `GetStartedCard` on the dashboard (progress, next step highlighted, resend verification, Hide), plus the weekly digest switch and preview dialog in Settings → Notifications.
- **Verified:**
  - phase13 6/6: checklist from data; welcome only to verified owners and never to suspended workspaces; nudge only without runs; trial ending to owners and admins, not editors, and not when a card exists; reminders on days 0/3/6 once each and none after the block; digest once per ISO week after Monday 08:00, honouring the opt-out.
  - phase9 + billing 25/25. One phase9 exact-equality assertion now includes `weeklyDigest`.
  - Browser onboarding 6/6: a real sign-up, the card, resend, links, phone width, Hide persists, digest preview.
- **Coordination:** migration numbers were agreed (0018 mine, 0019 the purge), and test runs taken in turns.
- **Next:** F2, a real Claude adapter for text steps.
### 2026-11-27 (session 13, continued): 30-day purge of deleted workspaces ✅ (FR-PLAT-06)
- **Built:**
  - **`PurgeService` (platform-admin):** runs every `PURGE_TICK_MS` (6 h) on worker processes. It purges workspaces that are `deleted` and older than `WORKSPACE_RETENTION_DAYS` (30).
    1. Stored files go first: `MediaService.deleteWorkspaceObjects`, everything under `ws/<id>/`.
    2. Then every table with a `workspace_id`, in one transaction. The children-first order is computed from the live foreign keys, so tables added later are covered automatically.
    3. The workspace row stays as an anonymised tombstone (`purged_at`). The subscription, invoices and the append-only audit log are kept; people keep their accounts.
    4. A Redis lock prevents two purges of the same workspace at once. Failures are retried on the next tick. Each purge is audited as `platform.workspace_purged`, with row and file counts.
  - **Migration `0019_workspace_purge`** (`workspaces.purged_at`), applied to the dev DB.
  - **Restore rules:** restore is refused after a purge and after the retention window.
  - **Admin Panel:** shows "Restorable until <date>" or "Data permanently erased on <date>", and hides Restore once purged.
- **Verified:** `workspace-purge.spec.ts` 2/2:
  - files and rows are erased while tombstone, billing and audit stay;
  - workspaces inside the window and live ones are untouched;
  - a second pass does nothing;
  - a purged workspace can't be restored, and one inside the window can.
  - The platform suite stays at 11/11.

### 2026-11-27 (session 13, continued): Real YouTube adapter + clear "simulated" labels 🟡 (waits for Google credentials)
- **Why:** the owner saw "Connect" link an account instantly without knowing whose it was. Every platform was simulated: a stand-in account named after the client, and nothing posted.
- **Built:**
  - **`modules/publishing/internal/youtube.ts`:** a real YouTube adapter on the YouTube Data API v3 and Google OAuth, using plain `fetch`.
    - Sign-in uses Google's own consent screen (`access_type=offline`, `prompt=consent select_account`), so the person picks the Google account and channel. Scopes: `youtube.upload` and `youtube.readonly`.
    - Code exchange reads the channel name and handle. A Google account without a channel, or without the upload permission, is refused. Refresh keeps the refresh token; `invalid_grant` means reconnect.
    - Upload is resumable: the session URL is the durable handle, then the bytes are PUT, the status is polled (`uploaded` → processing, `processed` → ready), and the video id is recovered from the session after a crash.
    - Privacy comes from the post and `containsSyntheticMedia` from the AI label. Crash recovery finds the hidden tag in the channel's uploads. Statistics give views, likes and comments.
    - The daily cap is the Google project quota (`YOUTUBE_DAILY_UPLOADS`, default 6), counted across real accounts. Quota and permission errors are permanent; 429 and 5xx are retried.
  - **Per-platform mode:**
    - YouTube is live when `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET` are set; the others stay simulated.
    - `adapterFor(account)` keeps every existing simulated account on the simulator and sends real accounts to the real API. A simulated `sim-` code is accepted only while simulation is on.
    - `GET /social-accounts/modes` tells the UI which mode each platform is in.
  - **Analytics:** real accounts snapshot only today, because the platform reports totals as of now.
  - **UI:**
    - The Social Accounts page shows a "Simulation mode for …" banner, a "Simulated: not a real account" or "Real account" badge on each account, "Connect test YouTube" vs "Connect YouTube" (which says it opens Google sign-in), and "Not set up" when neither mode is available.
    - The simulated consent page carries a yellow "Simulator, not the real YouTube" warning.
- **Also fixed (from the docs session's review):**
  - The publisher no longer claims posts of suspended or deleted workspaces.
  - Billing renewals skip them.
  - Restoring a deleted workspace is refused after 30 days.
- **Verified:**
  - `youtube.spec.ts` 9/9 against a scripted fake of Google's APIs (no network).
  - Phases 7 and 8, launch and the platform suite: 51/51 together.
  - Browser: the banner, the badges, the simulated consent warning, then connect, with no page errors.
- **Not verified yet:** a real upload to YouTube. It needs the owner's Google Cloud OAuth client: a project, the YouTube Data API v3, a consent screen with test users, and redirect URI `<web URL>/api/v1/social-accounts/callback/youtube`.
- **Next:** the owner creates the Google credentials, then a live test on their own channel (unlisted). After that, Meta (Instagram, Facebook, Threads) once its app review starts.

### 2026-11-27 (session 11, continued): Multi-tenant SaaS, Phase E (docs) ✅
- **Split:** this session wrote the docs. The parallel session fixed the gaps they surfaced and is building a real YouTube adapter.
- **Method:** a read-only inventory of the code (every route with its guard, migrations 0013–0017, error codes, TTLs and rules). The docs describe what the code does, and every test name cited in the traceability matrix was checked against the specs (41 of 41 found).
- **Updated:**
  - **01-BRD:** §6.1a adds the SaaS scope. §6.2 now keeps only a real payment provider, organisations and row-level security for later.
  - **02-PRD:** PR-23 is in scope; new PR-25 to PR-28, user stories US-14 to US-18, and a "v1 SaaS" release row.
  - **03-FRD:** Owner and platform roles; FR-AUTH-02/03 and FR-OPS-01/02 revised; new modules TEN (7), BIL (7), ENT (5), PLAT (6), GA (6); business rules BRL-07 to BRL-10.
  - **08-Data-Model:** new and changed columns on users, sessions, workspaces and members; invites, auth_tokens, subscriptions, invoices, launch_items, uat_feedback and data_deletion_requests; ER diagram; retention.
  - **09-API-Spec:** error codes 402/403/410; §2.1 auth and team rewritten (sign-up, verify, reset, switch, workspaces, invites, transfer); new §2.9 billing, §2.10 platform administration (PSU/PSA, TOTP, support view) and §2.11 go-live and compliance; `/health/version`; rate limits.
  - **11-Security:** RBAC with Owner, support and super admin; guard order; support-view and TOTP rules; §3.7 SaaS threat model; audited events.
  - **17-Traceability:** PR-23 and PR-25 to PR-28 map to their requirements, and 31 new requirements map to tests.
- **Found while documenting:**
  - Suspended or deleted workspaces kept publishing queued posts and renewing subscriptions. The parallel session fixed both, and also made reactivation refuse deleted workspaces older than 30 days.
  - A suspected missing email-verification gate on runs and social connections was a false alarm.
- **Open:**
  - FR-PLAT-06: purging deleted workspaces after 30 days is not built (it waits for the owner's go-ahead).
  - Invoice retention period: to be confirmed by the owner.
  - The real payment provider.

### 2026-11-27 (session 11, continued): Multi-tenant SaaS, Phase C (plan enforcement + fairness) ✅
- **Split:** this session built C while the parallel session built B + D2. Both share the `LimitOverrides` contract in `packages/shared/src/billing.ts`, which the Admin Panel writes and the entitlements read. Decision record: ADR-011.
- **Built:**
  - **Plans:** `seats` and `maxConcurrentRuns` per plan (Free 1/1, Starter 3/2, Creator 5/3, Agency ∞/5, Enterprise ∞/10), plus `LIMIT_RESOURCES`, `PAST_DUE_GRACE_DAYS` = 7 and the `EffectiveLimits` / `LimitsView` / `PlanLimitDetails` types.
  - **`EntitlementsService`** (billing module, its own `EntitlementsModule`, which depends only on Prisma):
    - The light public entry `billing/public/entitlements` avoids import cycles from auth, workspace, publishing and orchestration.
    - `assert()` throws 402 `PLAN_LIMIT` with `{resource, used, limit, plan, upgradeTo}`, the format the existing web upgrade dialog reads.
    - It covers: starting a run (re-running a project already counted this period is free), creating a client, connecting a new social account (reconnecting is free) and inviting (re-inviting the same email is free; platform-created owner invites are exempt).
    - Runs are refused when payment is past due after the 7-day grace.
    - Also `limits()`, `usage()`, `snapshot()` and `maxConcurrentRuns()`.
  - **Fairness:** before claiming a step, the orchestration worker counts the workspace's runs that have a running step.
    - At the cap, a step from another run is re-delayed (`FAIR_DELAY_MS` plus jitter, no retry attempt used). Its own run's next steps and fan-outs always proceed.
    - A Redis lock per workspace serialises check and claim, and fails open if Redis is down.
  - **Billing:** `GET /billing/limits`. Billing → Plan and payment now shows the effective limits (videos, clients, accounts, team seats, runs at once), a "custom limits set by support" note when there are overrides, and the soft-block rule. Plan cards say overage applies only to videos finished past the limit.
- **Verified:**
  - `phase11-entitlements` 7/7, three runs in a row: all four resources, upgrade suggestions, overrides (higher limit and unlimited), past-due grace, running work untouched, a cap of 1 with a second run waiting, and another tenant not delayed.
  - Regression: phase1 + phase2 + billing 54/54. The parallel session's full suite (without phase11) passed 231/232; the one failure was a load-flaky phase3 timing test that passes 20/20 alone.
  - Browser: billing 10/10. a11y: no serious violations on 32 screens × 2 themes, including the parallel session's two fixes.
- **Fixed on the way:**
  - `return promise` inside try with an async finally left the `DelayedError` rejection briefly unhandled, and Jest blamed the test. It's now `return await`.
  - The fairness test first asserted a hold the test watchdog legitimately breaks; it now checks the invariant on one SQL snapshot.
- **Coordination:** two sessions running Jest at once wreck each other, because `global-setup` drops the test schema, so test runs were taken in turns. The production web build is served from `NEXT_DIST_DIR=.next-prod`.
- **Next:** Phase D items that remain after B + D2 (see the plan), Phase E docs (FRD, data model, API spec, security RBAC matrix), and a load test of the per-tenant cap with several tenants.

### 2026-11-27 (session 13, continued): Multi-tenant SaaS, Phase B (Admin Panel) ✅
- **Split with the parallel session:** this session built B + D2 (Admin Panel); the other built C (plan enforcement). They share one contract: `LimitOverrides` in `packages/shared/src/billing.ts` (missing key = plan default, number = limit, null = unlimited).
- **Built (backend):**
  - **Migration `0017_platform_admin`:** `users.totp_secret_enc` and `totp_enabled_at`; `sessions.platform_verified_at`. Applied to the dev DB.
  - **`modules/platform-admin`:** the only code that queries across tenants on purpose.
    - Reads: overview, workspaces (list and detail), users, runs (failed, stuck, active), usage by workspace, provider or day, billing (MRR/ARR, past due, trials ending), audit with CSV export, system alerts, platform e-mails.
    - Changes (super admin only): create a tenant with an owner invite, patch a tenant (plan, state, trial end, `limitOverrides`, AI caps), suspend, reactivate, soft delete, ban and unban, sign out everywhere, send a reset link, set a platform role, reset two-factor.
    - Two safeguards: you cannot act on yourself, and the platform always keeps at least one super admin.
  - **Support view:**
    - `POST /platform/workspaces/:id/impersonate` opens a read-only session for 30 minutes that never slides, with a required reason.
    - The admin's own cookie is parked, and `POST /platform/impersonation/end` restores it.
    - Both the start and the end are written to the customer's own audit log as actor `platform`, shown there as "(CreatorFlow support)".
  - **TOTP:**
    - RFC 6238 on `node:crypto`, checked against the RFC test vectors; the secret is AES-GCM encrypted.
    - A session must be verified within the last 12 hours. Required in production, optional elsewhere (`PLATFORM_TOTP`). Optional `PLATFORM_ADMIN_IPS` allowlist.
    - Bull Board needs it too.
  - **Installation-wide data is platform-only:**
    - `ops/backups` and restore drills are behind `@PlatformAdmin`.
    - Alerts with no workspace are hidden from workspace admins.
    - The Ops summary counts them only for platform staff.
  - **Suspension:** suspended or deleted workspaces publish nothing; the publisher skips them.
  - **Billing:** `BillingService.adminSetPlan` (no payment, audited) and `usageFor`.
- **Built (web):**
  - `/admin` shell with its own sidebar and a "Platform" bar.
  - Pages: overview, workspaces (+ detail), users (+ detail), runs, usage, billing, ops & alerts, audit, security.
  - Two-factor gate and setup; support-view and suspend/delete dialogs with reasons.
  - Tenant Ops page hides the backups card from non-staff.
  - The audit page understands the `platform` actor.
- **Docs:** [ADR-010](16-ADRs.md) records the whole multi-tenant decision. Code comments now cite ADR-010 (they used to say ADR-014).
- **Verified:**
  - **API:** 231/232 in one full solo run. `phase12-platform.spec.ts` (11 tests) covers access per role, TOTP vectors and gate, reads, tenant creation through owner acceptance, plan and overrides, suspension, support view, bans and system alerts. The one miss was the Phase 3 CH-07 timing test, which passed 20/20 on re-run.
  - **Browser smoke:** overview, list and detail, create, Manage save, support view (enter and end), suspend, all panel pages, TOTP setup, then the code gate in a new session at phone width. No page errors.
  - Test runs from the two sessions must not overlap, because global-setup drops the test schema. We now take turns.
- **Dev data:** `admin@creatorflow.local` is a platform super admin (granted at the owner's request with `platform:grant`). Smoke-test accounts `*@test.local` and the workspaces "Smoke Studio", "Second Brand", "Operator Home" and "Northwind Media" (suspended) are in the dev DB.
- **Next:**
  - A retention job to purge workspaces deleted more than 30 days ago.
  - A real payment provider.
  - Optionally, an organisation level above workspaces and Postgres row-level security (ADR-010 alternatives).

### 2026-11-27 (session 13): Multi-tenant SaaS, Phase A (identity + tenancy) ✅
- **Why:** the owner wants many customers to sign up and run their own workflows, with an admin panel to view and track them all. The full plan (phases A–E) is in `~/.claude/plans/now-ok-i-want-giggly-crane.md`.
- **Built (backend):**
  - Migrations `0015_owner_role` (enum value on its own, because Postgres cannot use a new enum value in the same transaction) and `0016_multitenant`:
    - platform role, email verified, last workspace on users;
    - status, suspension, `created_via` and limit overrides on workspaces;
    - per-member deactivation;
    - nullable session workspace plus impersonation fields;
    - `invites` and `auth_tokens`.
  - Backfill: the earliest admin of each workspace became its owner, and user deactivation moved onto memberships.
  - **Applied to the dev DB** with `prisma db execute`, because the dev DB has no migration history. This unblocked dev sign-in for the parallel session.
  - **Guard:** role rank (owner ≥ admin ≥ editor); `@AllowNoWorkspace`, `@PlatformAdmin`, `@RequireVerifiedEmail` and `@ReadOnlyAllowed`; `NO_WORKSPACE`, `WORKSPACE_SUSPENDED`, `EMAIL_UNVERIFIED` and `READ_ONLY` errors.
  - **Auth:** sign-up, verify and resend, forgot and reset (signs out all devices), switch workspace, create workspace. Login opens the last-used active workspace. `/me` lists every workspace.
  - **Team:** token invites (create, list, resend, revoke), public preview and accept, owner-only ownership transfer, last-owner protection.
  - **Other:**
    - Bull Board is open to `platformRole=superadmin` only.
    - Sockets refuse sessions with no workspace or an inactive one.
    - The seed grants `SEED_PLATFORM_ADMIN_EMAIL`, and there is a new `pnpm --filter @cf/backend platform:grant <email>` command.
    - The outbox redacts tokens.
- **Built (web):**
  - `/signup`, `/verify-email`, `/forgot-password`, `/reset-password` and `/invite/[token]`, all on a shared `AuthShell` (the login page uses it too).
  - Sidebar workspace menu is now a real switcher, with a "Create workspace" dialog and an Admin Panel link for platform admins.
  - Shell states: no-workspace screen, suspended screen, banners for support view and unverified email.
  - Team page: Owner role, pending invites (resend, revoke, expiry), invite-link dialog, transfer-ownership dialog, "last active".
  - Global handling of `PLAN_LIMIT` (upgrade dialog, ready for Phase C).
  - Every `role === 'admin'` check is now `atLeast(role, 'admin')`.
- **Verified:**
  - API 221/221 across all 14 suites. The new `phase10-tenancy.spec.ts` (15 tests) covers sign-up, verification gate, reset, cross-workspace 404s after a switch, CSRF rotation, per-workspace deactivation, the owner hierarchy, suspension, platform-only Bull Board, and platform admins with no workspace.
  - Phase 1 and Phase 9 tests were updated for invites by link and Bull Board for super admins only.
  - Real-browser smoke passes end to end with no console or hydration errors. Screenshots were checked at desktop and phone width.
- **Next:** Phase B, the Admin Panel (`/admin`: overview KPIs, workspaces, users, runs, usage, billing, ops, audit), read-only support view, TOTP for platform admins, and moving backups/system alerts behind it. Then Phase C, plan soft-block plus per-tenant run fairness.

### 2026-11-27 (session 11, continued): GA go-live readiness 🟡 (software done, sign-offs pending)
- **Built:**
  - **Admin › Launch:** the go-live checklist as a live page (25 items in 6 groups).
    - Automatic checks: production config, AI/platform/payment simulation, a really delivered test alert, a backup in the last 26 h, off-site storage, a restore drill in the last 30 days, budgets plus alert recipients, AI labels and UAT counts.
    - Manual sign-offs need a note; a waiver needs a reason. Reopening an item withdraws the decision.
    - The Business Owner's go-live decision is refused (409, naming the blocking items) until nothing required blocks.
    - Also shows the running version and is audited.
  - **UAT feedback (test strategy §8):** a card under each finished video (AI Video Studio → Render) with the four questions, one answer per person, plus a summary on Launch (usable %, average minutes, approval clear %, errors, per-client progress to 10 videos, recent error reports).
  - **NFR-CMP-04:** posts carry the AI-content label by default. There is a toggle per platform on the Publish page, and the label is shown in the post dialog, sent to the platform and shown on the simulated live post.
  - **Legal and Meta:** draft `/privacy` (YouTube API Services disclosure, Google/Meta policy links, DPDP/GDPR, retention from docs/08), `/terms` and `/data-deletion` (instructions plus a confirmation-code status lookup), linked from login and the review portal. Also Meta's signed data deletion callback.
  - **Production:**
    - `apps/backend/Dockerfile` and `apps/web/Dockerfile` (both run as non-root users);
    - `docker-compose.prod.yml` (no exposed ports, a Redis password, release-tagged images, a Cloudflare Tunnel with `/ws` routed to the backend for live updates) and `.env.production.example`;
    - a start-up guard that refuses unsafe production configs;
    - `GET /health/version`;
    - runbook §3 for first start, deploy and rollback.
- **Verified:**
  - **API:** GA 8/8 (checklist, sign-off rules, refused decision, UAT, disclosure, Meta callback, production checks, version).
  - **Browser:** GA 8/8 (Launch page, sign-off/reopen/waiver, UAT card → summary, the AI-label toggle on Publish, public legal pages without sign-in, the login footer, dark theme and phone width).
  - **Images:** both production images build. The web image serves `/login` and `/privacy`.
  - **Backend image:** runs as `pwuser`, has pg_dump 16 and ffmpeg, and launches Chromium. Started in production with dev-style settings, it refused and listed 5 problems (exit 1).
  - **Compose and Dockerfiles:** `docker compose config` is valid and `docker build --check` reports no warnings.
- **Fixed on the way:**
  - the backend image needed pnpm from npm (no corepack in the Playwright image) and `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`, because the CUDA download returns 404;
  - the web image's WebSocket address must be the public URL behind the tunnel.
- **Parallel work (resolved):**
  - Another session's multi-tenancy migrations (`0015_owner_role`, `0016_multitenant`) briefly broke dev sign-in; that session applied them. The admin is now `owner`, and invites are 72 h email links.
  - Re-verified on top of it: API billing + launch + Phase 9 **33/33**, browser GA **8/8** and billing **10/10**. The billing editor step now uses the invite link.
  - The a11y sweep now covers **32 screens × 2 themes**, and the 4 new GA screens pass. Two remaining violations are on the dashboard and run detail that another session redesigned today; reported to that session.
  - Fixed: the UAT card no longer flashes an empty form before earlier answers load.
  - The production web build on :3000 is served from `NEXT_DIST_DIR=.next-prod`, because a parallel `next dev` uses `.next`.
- **Next (people, not code):**
  - submit the YouTube audit and Meta App Review, using `/privacy` and the deletion callback;
  - counsel reviews the legal drafts;
  - real keys, R2, and a Cloudflare tunnel for the first production start;
  - Beta with 2 pilots, UAT answers on 10 videos each, then the sign-offs on Admin › Launch.

### 2026-11-27 (session 11, continued): Phase 9 hardening + Billing & usage 🟡
- **Built (Phase 9):**
  - **Alerts and notifications:** alert rules with dedupe and auto-resolve, delivery by email (Resend) and Telegram according to the notification settings, simulated delivery when no keys are set. The bell, the Alerts page and Settings → Notifications show them.
  - **Ops and audit:** the Ops page (health, queues, pipeline, providers, engines, disk, backups, alerts, messages) and the audit log with filters and CSV.
  - **Backups:** encrypted backups to S3 with 30 daily + 12 monthly kept, and a restore drill that compares row counts. A real backup and drill passed against the dev database.
  - **Chaos guards:** CH-13 (a nearly full disk pauses renders) and CH-14 (a worker leaves jobs from a newer version).
  - **Health probes and review e-mails:** `/health/live` and `/health/ready`; review e-mails plus FR-APR-07 reminders.
- **Billing & usage (new, the prototype's Admin › Billing):** `/billing` and printable `/billing/invoices/[id]`, built on a new `billing` module (migration `0013_billing`: `subscriptions`, `invoices` and an invoice-number sequence).
  - **Like the prototype:** spend this month with projection, cost per video vs last month, plan usage, the next invoice, monthly AI spend (6 months, keyboard tooltips), usage by category, client budgets with editable limits, and the five plan cards.
  - **Beyond the prototype:**
    - a working simulated checkout: a declined card changes nothing, a successful one pays an invoice, and upgrades are prorated;
    - downgrades and cancellation at renewal, with Resume;
    - past-due recovery by updating the card;
    - invoices with lines, card, status and print to PDF;
    - client cost statements with markup and CSV;
    - live updates through the `billing.updated` event, and `payment_failed` / `plan_limit` alerts in the bell.
  - The sidebar's Billing item is now a real link, for admins only.
- **QA results:**
  - **Chaos:** 9/9 (CH-01/02/03/03b, two rounds).
  - **Load:** analytics and the dashboard were rebuilt on SQL aggregates, stored deltas and short caches, which brought the idle dashboard from about 4 s to 272 ms and analytics to 98 ms. `/posts` (536 ms idle) and the dashboard or approvals during renders (615–840 ms) are still over target on this busy laptop: re-measure on a quiet machine.
  - **Security:** 11 findings; 9 are now fixed.
    - The 5 critical advisories in `next@15.1.3` were fixed by upgrading to Next 15.5.29 and React 19.0.9; the upgrade also needed an `app/not-found.tsx`.
    - Also fixed: security headers, `no-store`, `Retry-After`, a per-IP limit for invalid review tokens, no `X-Powered-By` on Bull Board, OAuth callback queries redacted in logs, simulated publishing and billing off by default in production, and a simulated account id collision.
    - Still open: the Compose ports and Redis password (they need the shared containers recreated), and high advisories in multer/body-parser (Nest 10), sharp and zod 3.
  - **Accessibility:** axe finds no serious or critical issues on 28 screens × 2 themes, including Billing. Scroll areas that fill with data are now keyboard-reachable, and the deactivated team-member card is no longer faded below contrast.
- **Tests:**
  - **API:** Phase 9 14/14 and billing 11/11.
  - **Browser:**

    | Suite | Result |
    |---|---|
    | billing | 10/10 |
    | ops | 16/16 |
    | analytics | 14/14 |
    | AI settings | 11/11 |
    | publish | 20/20 |
    | a11y | clean |
    | approval | 12/13: the re-render step timed out at 10 min while renders ran 4–10× slower than normal on this machine |
    | smoke | 12/12 before tonight's parallel UI redesign of Clients, Projects and the project page; it now stops at "edit and save the project" because the project page has no Status dropdown any more, so the test needs updating to the new design |

  - **Not re-run:** the full backend suite and Phase 7 (render-heavy) wait for a quiet machine.
- **Next:**
  - Re-run the render-heavy suites and the load test on a quiet machine.
  - Owner decisions: the container hardening, and real keys (AI, platforms, Resend, Telegram, R2, a payment provider).
  - Then Beta with 2 pilot clients and UAT.

### 2026-11-27: UI polish, pinned sidebar header + Team grid
- **Sidebar:** the brand ("CreatorFlow AI") and the workspace switcher stay pinned at the top, and the profile card stays at the bottom. Only the nav groups (Workspace → Admin) scroll.
- **Team page:** the member list now fills the page width as a responsive card grid (3 columns on wide screens) instead of a narrow list with empty space on the right.

### 2026-11-26 (session 11, continued): Phase 8 Analytics ✅ (simulated platforms)
- **Work split:** I built the contract, migration `0010_analytics`, simulated platform metrics (deterministic growth curves), the analytics module (catch-up pull, Sync now, summary, per-post / per-project analytics, CSV, the run's Track performance step) and the dashboard views tile. A web subagent built `/analytics` (hand-rolled SVG line chart with keyboard + hover tooltips and a table view, KPI cards, campaigns, top content), the project Cost vs performance card, per-post stats in the calendar dialog and the dashboard tile.
- **Fixed during integration:** the browser test hovered the chart below the fold (now hovers the element); the coverage note repeated the pending-posts sentence.
- **Tests:** Phase 8 API 8/8 (backfill, idempotent re-pull, gap fill, KPIs reconcile with snapshots, previous period, cost per view, CSV, admin-only sync, isolation). Full backend **174/174** in one run. Browser: analytics 14/14.
- **Open:** real platform metric APIs (need credentials), a PDF campaign report (CSV export covers the data for now).
- **Next:** Phase 9, hardening and Beta.

### 2026-11-26 (session 11, continued): Phase 7 Publishing ✅ (simulated platforms)
- **Work split:** I built the contract, migration `0009_publishing` (social_accounts with encrypted tokens, posts, publish_attempts, sim_platform_posts, leases), the publishing module (OAuth with a simulated consent page, accounts, posts, the lease-based publisher state machine, the run's Publish step, simulated platforms and permalink pages) and the dashboard numbers. A web subagent built Social Accounts, the Publish page (per-platform fields, phone previews), the Content Calendar (month/week, drag to reschedule, post dialog with attempts) and post status on the run page; it was cut off by a network error after finishing, before its report.
- **Fixed during integration:** a browser test lookup matched two "Title" labels (scoped to the platform panel).
- **Tests:** Phase 7 API 15/15 (OAuth, E2E-06 via the run, TC-PUB-01..06, CH-09, CH-12, limits, retry with the same key, reschedule/cancel, isolation, no-accounts run). Full backend 166/166 (Phase 5 re-run alone after a run that overlapped another test process). Browser: publish 20/20, approval 22/22.
- **Environment note:** the user's backend dev server runs with default speeds (real-time simulated AI steps, real voice), so the long content/video browser suites need the fast test settings to finish in their time limits.
- **Open:** real platform adapters (need app credentials), YouTube resumable byte offsets, FR-PUB-07 quota reads from real APIs, reminders/alerts by email (Phase 9).
- **Next:** Phase 8, analytics.

### 2026-11-26 (session 11, continued): Phase 6 Approval portal ✅
- **Work split:** I built the shared contract, migration `0008_approvals` (approvals, review_links, review_comments; one live approval per version enforced by a partial unique index), the approval module (send for review, links, comments, portal, decisions, void-on-new-version, rate limit, audit), the approval step processor and the orchestration wiring. A web subagent built `/approvals`, Send for review (Video Studio + run page), the run-page approval / changes-requested cards and the public portal `/review/<token>`.
- **Dev DB note:** the dev database has no Prisma migration history; migrations are applied with `prisma db execute` there. Tests use `migrate deploy` on the test database.
- **Tests:** Phase 6 API 13/13 (E2E-05, TC-APR-01..04, revoke/expiry, isolation, rate limit); full backend 151/151. Browser: approval 22/22 on the first run (phone portal, request changes, re-render, approve the new version, revoke, invalid link, dark theme, 390 px).
- **Open:** review emails and reminders (FR-APR-07) wait for notifications (Phase 9); pagination for the approval queue.
- **Next:** Phase 7, publishing.

### 2026-11-26 (session 12): Login not working, fixed
- **Cause 1:** the backend API on :4000 was not running (web on :3000 was up and proxies `/api/v1` to it, so every login failed). Restarted with `pnpm dev:backend`; `/health` reports db and redis up.
- **Cause 2:** the `creatorflow` database had **no users** (also no workspaces or projects), so it had been reset since the last session. Re-ran the seed (`pnpm --filter @cf/backend seed`) and it created the admin from `.env`.
- **Verified:** login through the web proxy returns 200 and `/me` returns the admin profile.
- **Open question:** what emptied the app database? Tests are meant to use `creatorflow_test` only. Worth checking.

### 2026-11-26 (session 11): Phase 5 Visuals and render ✅
- **Work split (subagents):** a render subagent built the render engine (Chromium Motion validation and rendering with checkpoints, FFmpeg Ken Burns, assembly, captions, probes, QC analysis; 26 tests). A web subagent built the AI Video Studio and the Media Library. I built the production module (image, video, edit and QC processors), gateway image/video kinds, media uploads, QC override and the orchestration wiring. The render subagent stopped at the usage limit while tuning full-size render speed (about 16 fps); its work was complete and green.
- **Fixed during integration:** captions ran 0.3 s past the video (QC fail); runs without a Storyboard step fanned out 8 scenes instead of the storyboard's count; a per-scene mode override did not apply to the current run; clips did not report the mode they were made with; scene regeneration left a stale final video.
- **Web fixes:** form fields are labelled with `htmlFor` (a wrapping label folded the selected option and hint into the accessible name); the New run mode picker updates instantly.
- **UI review from the user:** login redesigned (brand panel + card, show password, Caps Lock); app shell rebuilt to the prototype's navigation and top bar; content no longer centred with a gap; dashboard rebuilt like the prototype with real KPIs.
- **Tests:** full backend suite 138/138 in one run (render 26, Phase 5 15, Phase 2 16 with `fakeMedia`, Phases 1/3/4, media). Browser 67/67 after the shell redesign (tests updated for the renamed nav links, the top-bar theme button and real-render timings).
- **Next:** Phase 6, the client approval portal.
- **Open:** CI needs Chromium and ffmpeg for render tests; prototype extras not built yet (export formats 1:1/16:9, top-bar client filter, notifications).

### 2026-11-26 (session 10): Phase 4 Content steps ✅
- **Work split (subagents):** I built the gateway changes, prompts, processors, content API and tests. A backend subagent built media storage and the local voice engines; a web subagent built the five content screens. File ownership was strict, so no one edited the same files.
- **Backend built:**
  - **Gateway:** a typed `call()` (text with prompt and schema, speech, transcription). Each call carries its own budget hold and usage row, and the run is optional, so interactive edits are billed too.
  - **Content module:**
    - Processors for niche, research, script, storyboard and voice.
    - Versioned prompts with Zod validation and one repair attempt.
    - Script checks: length against the target (±10%), hook ≤ 3 s, banned words.
    - Storyboard scene durations fitted to the script length (±0.5 s); the run's scene fan-out follows the storyboard.
  - **Content API:**
    - Niches (with versions), ideas and choosing one.
    - Script versions: save (412 on conflict), restore, first version in a new language.
    - Storyboard: edit a scene, regenerate a scene.
    - Voice: track, voices, project voice, preview.
  - **Media:** S3 module and the `/media/:id/file` redirect.
  - **Migration:** `0005_content`.
- **Web built (subagent, then fixed and verified by me):**
  - Project content tabs, plus Niche Discovery, Content Research, Script Studio (edit, versions, compare, restore, live checks), Storyboard Studio (scene edit and regenerate, timeline) and Voice Studio (voice picker, preview, waveform, word-by-word highlighting).
  - Topic and target length on the project and New run pages.
- **Exit criterion met:** a Hybrid run in the browser produced a script, a storyboard and a **real Kokoro voice track** with word timings; clicking a word seeks to it and playback moves the highlight.
- **Tests:**
  - **API:** 97/97, several full runs in a row: phase 1 27, phase 2 16, phase 3 20, phase 4 17 (including TC-SEC-04, repair, Hindi, isolation), media 17.
  - **Browser:** content 18/18 (real voice for the voice steps), Automation Studio 9/9, smoke 12/12, AI models 11/11.
- **Bugs found and fixed:**
  1. **Real Whisper word timings collapsed** (83 words at 29.98 s) because of a transformers.js chunk-merge bug. Switched to 20 s windows plus a collapse check.
  2. **The 5-minute default timeout was too short** for real voice on this CPU. Voice now has 20 minutes.
  3. **The simulated script missed its own rules:** Hindi ran to 77 s against a 60 s target, and hooks ran over 3 s. The simulator now fits length and keeps hooks short.
  4. **Regenerate could repeat a hook**, because the starting choice was seeded with the take number.
  5. **The Script Studio scrolled sideways on phones.**
     - Responsive grids had no base column.
     - Screen-reader-only tab labels (`position: absolute`) escaped the tab strip's clipping. The strip is now `position: relative`.
  6. **Script versions showed the editor's user id**; they now show the name.
  7. **The project create API ignored topic and target length.**
  8. **CI had no object storage.** Added a RustFS service and simulated voice to the CI test job.
- **Known gaps (follow-ups):**
  - Script: no per-section regenerate; no record of which idea a script came from (`ideaId`/`ideaStale`).
  - History: no version list for storyboard or voice, and no voice takes or per-line regenerate (FR-VO-03).
  - No live "content changed" event when someone else edits.
  - Hindi word timings are approximate (whisper-base), and Hindi pronunciation uses a rule-based converter.
- **Next:** Phase 5, visuals and render: images, scene video by video mode (Cheap Ken Burns, Motion HTML, Premium), Motion HTML rendering, edit and render with captions, QC, and the Media Library.

### 2026-11-26 (session 9): Phase 3 AI gateway ✅ (simulation mode)
- **Approach (owner's request):** build everything now on dummy keys; plug in real keys later. Only the provider call is simulated. Routing, fallback, breakers, quotas, budgets, keys, alerts and the UI are the real thing.
- **Backend built:**
  - **Provider catalog:** 18 providers across 6 capabilities, with prices, limits and licences from docs/10.
  - **Presets:** All Local, Hybrid and All Cloud, plus custom per-capability routes. All Local is refused because this laptop has no GPU (S1).
  - **Router:** checks mode and tier, the "no free tiers" project flag, engine and key availability, daily quota and circuit breaker, then makes a budget reservation before any paid call. On failure it falls back to the next provider and logs "Used backup provider X".
  - **Circuit breakers:** in Redis, per workspace and provider; 5 failures in 2 minutes opens one, followed by a single half-open probe.
  - **Daily quotas:** in Postgres, so they survive a Redis wipe.
  - **Budgets:** workspace monthly, client monthly and per run. Holds are row-locked, settled together with `ai_usage`, released on failure, and stale holds are released by the reconciler. Alerts fire once each at 80% and 100%.
  - **Keys:** encrypted, write-only per-workspace keys, with Test and Remove.
  - **Simulation lab:** inject down, rate-limited, bad-key or slow faults per provider.
  - **New APIs:** `/ai/providers`, `/ai/routes`, `/budgets`, `/usage`; run estimates now come from the routes.
  - **Migration:** `0004_ai_gateway`, with CHECK constraints.
- **Web built (subagent, then verified by me in a browser):**
  - **AI models page (`/ai`):** presets, route cards, providers and keys, simulation lab, and budget and spend.
  - **Studio:** gate cards for "No AI provider" and "Budget reached".
  - **Quality:** parity with the prototype is met and exceeded; see the Build Guide §4.1 table.
- **Tests:**
  - **API:** 63/63 (phase 1: 27; phase 2: 16; phase 3: 20), many runs in a row.
  - **Browser:** AI models 11/11, Automation Studio 9/9, smoke 12/12.
- **Bugs found and fixed:**
  1. Reserve and settle locked budget rows in different orders, which could deadlock under parallel scenes. Fixed with one global lock order.
  2. When every provider kept failing, a step could end failed instead of waiting. Fixed: it now waits after its retries (TC-AI-03).
  3. At phone width the AI page was 136 px too wide. Fixed by giving the route grid a `minmax(0, 1fr)` column.
  4. "Remove key" was shown for automatic dummy keys.
  5. A stray test loop left over from an interrupted session was running in parallel and resetting the test DB under other runs. Killed by PID.
  6. Test assertions that assumed exact timing were replaced with invariants: spend ≤ cap, and spend = charged scenes × price.
- **Next:** Phase 4, the content steps (niche, research, script, storyboard with real prompts, Zod-validated JSON and the step pages), still on the simulated gateway. When keys arrive: add live adapters (Claude first), contract tests, then set `AI_SIMULATE=false`.

### 2026-11-26 (session 8): Phase 2 Orchestration core ✅
- **Backend built:**
  - **State machine:** runs, steps and scene tasks. Every transition is a conditional update, the lock order is run → step → task, and one active run is allowed per project (partial unique index).
  - **Job delivery:** a transactional outbox with a relay (`FOR UPDATE SKIP LOCKED`). The outbox id is the BullMQ job id, and each step/task records the `job_id` that owns it.
  - **Retries and timeouts:** BullMQ `orchestration` and `ai-cloud` queues; the 10 s / 30 s / 2 m / 10 m / 30 m backoff schedule; a watchdog timeout per node through `AbortSignal`.
  - **Recovery:** a reconciler re-queues work whose job has disappeared.
  - **Fan-out:** one job per scene through the outbox.
  - **Commands:** Pause, Resume and Stop for a run (Stop aborts in-flight work through Redis pub/sub); Retry (per scene), Skip and Regenerate for a step.
  - **Gates:** pick a niche; client approval, with an interim admin-only internal approve.
  - **Live status:** Socket.IO at `/ws`; Bull Board for admins.
  - **Fake AI provider:** realistic outputs and costs, plus failure and hang simulation.
  - **Spend:** per-step cost read from the `ai_usage` ledger.
- **Web built:**
  - **Automation Studio** (`/runs/[id]`), rebuilt to beat the prototype:
    - A run bar with live elapsed time, cost against the estimate, Pause/Resume/Stop, and Retry/Skip when a step fails.
    - The 13-step **pipeline canvas**, with a single-column layout on mobile.
    - A **step inspector**: attempts, timing, provider, latency, per-step cost, scene chips with per-scene retry, output preview and follow mode.
    - A filterable **run log**.
  - **Other pages:** a New run page with templates and failure simulation, the Automation list, and active runs on the dashboard and project page.
- **Tests:**
  - **API:** 43/43 (phase 1: 27; phase 2: 16), three runs in a row.
  - **Chaos (subagent):** `apps/backend/chaos/run-chaos.mjs` runs the real app with the API and worker as separate processes. CH-01/02/04/05/05b/06 pass twice in a row. Each run has 11/11 outputs and 25/25 `ai_usage` rows, no duplicate charges, and finished scenes are never re-run. CH-05 recovers in 4–10 s.
  - **Browser:** Automation Studio 9/9 and smoke 12/12.
- **Bugs found and fixed:**
  1. Worker Redis connections leaked on shutdown.
  2. Scenes deferred while the run was failed waited ~45 s for the reconciler after Retry. Now Retry and Resume re-issue their jobs. Video retry went from 47.6 s to 3.4 s, with a regression test proven to fail without the fix.
  3. Tailwind opacity modifiers produced no CSS.
  4. TC-ORC-03 was flaky because it waited for deferred scenes that never settle on their own.
- **Not covered yet:** CH-03 (laptop sleep or worker paused for 3 min); a hard `docker kill` of Redis; CH-07 onward.
- **Next:** Phase 3, the AI gateway (provider registry, routing and fallback, budget reservations, encrypted keys, the AI Model Settings page). Real Claude calls still need API credits.

### 2026-11-26 (session 7): Fixes + Phase 1 Foundation ✅
- **Issues fixed:**
  1. `.env` had lost the S3 storage variables → restored.
  2. Adding `ENCRYPTION_KEY` got appended onto the Anthropic key line (the file had no trailing newline) → split back; both keys verified intact without printing them.
  3. The S2 network test was failing for the wrong reason (a layout error) → it now checks a script-initiated request, which is blocked and recorded correctly.
  4. CI steps verified locally.
  5. S4 spike tables blocked Prisma → spikes moved to their own database.
- **Phase 1 built:**
  - **Backend:** Prisma schema (8 tables, uuid v7, `workspace_id` everywhere); Argon2id; sessions, CSRF, lockout and per-IP rate limit; RBAC guard (deny by default); workspace isolation (404 across workspaces); If-Match/ETag; append-only audit; AES-256-GCM helper; Pino logs with request ids; optional Sentry; seed script.
  - **Web:** login, app shell (light/dark tokens from prototype v2, theme saved to the profile), dashboard, clients + brand kit, projects, team (admin), settings.
  - **Shared:** Zod contracts used by both.
- **Tests:** 27 API integration tests (TC-SEC-01 RBAC, isolation, CSRF, lockout, rate limit, If-Match, audit immutability, crypto) → 27/27, three runs in a row. 12-step browser smoke test → 12/12, with screenshots in light and dark.
- **Bugs the tests caught and I fixed:**
  1. Mixed-case emails could never log in → lowercase CHECK constraint.
  2. Rate-limit counters leaked between test runs → keys cleared and IPs randomised.
  3. Platform buttons were wrapped in a `<label>` (an accessibility bug: clicking the label toggled YouTube) → now `role="group"`.
  4. A `postinstall` Prisma generate broke `pnpm install` on Windows while the API was running → moved to an explicit CI step.
- **Environment notes:** a test run failed once because the laptop slept (Docker paused), not because of the code. Another project's Next.js server (`TFS-Admin-ops-dashboard`) runs on this machine, and I left it untouched.
- **Still blocked:** S2 (Claude) needs API credits; S3 needs Gemini/Groq keys; S5 needs test accounts; M0 go/no-go waits on those.
- **Next:** Phase 2, the orchestration core (state machine, outbox, BullMQ, reconciler, commands, live status), building on the S4 spike.

### 2026-11-25/26 (session 6): Spike S2, render harness
- **Key:** found a typo in the `.env` variable name (`ANTHRPOIC_API_KEY`) and fixed it. The key is valid (HTTP 200 on the models endpoint), but the account has **no credits**, so Claude can't write scenes yet.
- **Built** `spikes/s2-motion-render/`: a Sonnet 5.5 writer (structured JSON, one repair turn with probe frames, refusal fallback on), a sandboxed validator, a segment renderer and FFmpeg encoding, plus a hand-written reference scene.
- **Problems found and fixed (without Claude):**
  1. Non-deterministic frames → `--disable-partial-raster`.
  2. Render too slow (14 min per 60 s) → JPEG capture + parallel 150-frame segments → **78–109 s per 60 s**.
  3. Checked that parallel segments are bit-identical to a single forward pass (1800/1800).
- **Next:** add credits → run `node src/run.mjs` (5 scenes, about $0.3–1) → finish S2 → S3.

### 2026-11-25 (session 5): Spikes S1 + S6
- **Agreed order for the rest of Phase 0:** S1 → S6 (no keys needed) → S2 (Anthropic key) → S3 (Gemini, Groq, Anthropic keys) → S5 (YouTube/IG test accounts) → M0 go/no-go.
- **S1:** no NVIDIA GPU → Hybrid default; local images, video and LLM ruled out; LLM speed is *estimated*, not measured (Ollama not installed). Open question: is this the production laptop?
- **S6:** built in Node (kokoro-js + transformers.js), no system installs. The first run showed raw Whisper starting words after pauses ~140 ms early. Added **onset snapping** → drift 6 ms, worst 10 ms. Also switched matching to script-aware alignment after Whisper wrote "Fones" for "phones". **PASS**, with a caveat: mid-sentence words aren't independently measured.
- **Blocked next:** S2 needs an **Anthropic API key**; S3 needs Gemini + Groq + Anthropic keys; S5 needs test accounts.

### 2026-11-25 (session 4): Spike S4, crash-safe core — PASS
- **Built** (`creatorflow-app/spikes/s4-crash-safe/`): an 8-step pipeline with a transactional outbox + relay, BullMQ worker (locks and stalled-job recovery), conditional state updates, job ownership (`job_id`), idempotent outputs and charges, and a reconciler. Plus a chaos harness that injects real faults against the Docker stack.
- **Results:**

  | Test | Fault | Result | Notes |
  |---|---|---|---|
  | CH-01 | kill -9 worker mid-step | ✅ | Stalled job re-ran; 1 re-execution, still 8/8 outputs and charges |
  | CH-04 | Redis restart | ✅ | AOF restore, no re-execution |
  | CH-05 | Redis FLUSHALL | ✅ | In-flight job had already committed in Postgres; next step relayed normally |
  | CH-05b | kill worker + FLUSHALL (job truly lost) | ✅ | **Reconciler** detected the lost job and re-queued it; 8/8 |
  | CH-06 | Postgres restart | ✅ | Workers reconnected, nothing lost |

- **Finding:** the plain CH-05 didn't exercise the reconciler, so I added CH-05b to prove it. Recommend adding CH-05b to the official chaos catalogue ([12](12-Test-Strategy.md)).
- **Not covered yet:** CH-02 (no API process yet) and CH-03 (laptop sleep); they go to Phase 2.
- **Next:** Spike S2 (Motion HTML → MP4), which needs an Anthropic API key, or S5 (publishing), which needs YouTube and Instagram test accounts. Owner tasks 0.A–0.C are still open.

### 2026-11-25 (session 3): Scalability decision
- **Done:** Wrote **ADR-009 Scalability strategy** in [16-ADRs](16-ADRs.md) and referenced it in the README's key decisions. Confirmed the one-repo (monorepo) approach.
- **Impact on upcoming work:** from Phase 1, every tenant table gets `workspace_id`; the API stays stateless; boundary lint goes into CI; observability (OpenTelemetry) is set up early.
- **Next:** Spike S4 (outbox + BullMQ + kill -9 tests).

### 2026-11-25 (session 2): Scaffold, steps 0.1–0.2
- **Done:**
  - Created the `creatorflow-app/` pnpm monorepo with `git init`: root config, `.env.example`, a CI workflow and a README.
  - `packages/shared`: pipeline steps, step states, roles and video modes as typed constants.
  - `apps/backend`: NestJS with a Zod-validated config and a `ROLE` switch (api / worker / all), plus a `/health` endpoint that checks Postgres and Redis.
  - `apps/web`: Next.js 15 page that renders the pipeline steps from `@cf/shared`.
  - `docker-compose.yml`: Postgres 16, Redis 7 (AOF, noeviction), RustFS and a one-shot bucket-init job.
- **Verified:** `pnpm install`, typecheck and build all pass. All containers are healthy and the `media` bucket was created. `GET /health` → `{"status":"ok","db":"up","redis":"up"}`.
- **Issues hit:** MinIO images can't be pulled → switched to RustFS. Ports 5432 and 6379 were already taken → remapped to 5433 and 6380.
- **Next:** Spike **S4** (outbox + BullMQ + kill -9 tests) in the backend. In parallel, the owner submits the YouTube and Meta approvals and collects the provider keys (0.A–0.C).

### 2026-11-25
- **Done:** Reviewed full docs pack (01–19) and prototype. Wrote [20-Build-Guide](20-Build-Guide.md) (phase-by-phase build order). Created this progress log. Linked both in [README](README.md).
- **Decisions:** Begin at Phase 0; build against fake providers first.
- **Next:** Submit YouTube + Meta approvals; get provider keys; scaffold `creatorflow-app/` monorepo + Docker Compose (steps 0.1–0.2).

- 2026-11-26 — Theme reduced to two modes (Light / Dark). Sidebar toggle flips light/dark; legacy `system` prefs resolve to the OS preference. Files: apps/web/lib/theme.ts, apps/web/app/(app)/layout.tsx, settings/page.tsx.
- 2026-11-26 — Project settings: Language is now a dropdown (English / Hindi from SCRIPT_LANGUAGES) instead of a free-text code field.
- 2026-11-26 — Client edit page: Language is now a dropdown (English / Hindi).
- 2026-11-26 — Navigation and UX pass (web):
  - **Breadcrumbs** on every detail page via `PageHeader crumbs` / `Breadcrumbs` (components/ui.tsx): Project, New run, Run, Client, Projects-for-client, and the content studios (Projects / Client / Project / Studio).
  - **Workspace card** in the sidebar is now a menu (components/shell.tsx `WorkspaceMenu`): role, client and project counts, links to Workspace settings, Clients, Team, Social accounts, AI settings.
  - **Create-section project switcher** (`ProjectSwitcher`): search and pick the project the studios open; keeps you on the same studio when switching.
  - **New automation** now opens a dialog (`NewAutomationDialog`): step 1 pick an existing project (search + client filter) or create one (client + title + mode), then on to the run setup page. Also used by Automation Studio's header and empty state.
  - **Custom confirm dialog** (components/confirm.tsx, `confirmDialog()`): replaces every `window.confirm`. The unsaved-changes guard uses it for in-app links and for F5 / Ctrl+R; the browser reload button and tab close still show the browser's own prompt (browsers do not allow custom UI there).
  - **Loaders**: new `Spinner` (accent ring), `AppLoader` (branded boot screen), `Skeleton` (shimmer).
  - **Settings redesigned**: profile hero, section nav, Light/Dark theme cards with previews, unsaved/saved states, unsaved-changes guard.
- 2026-11-27 — Directory pages redesigned + resizable sidebar (web):
  - **Clients, Projects, Team** rebuilt on a shared kit (components/list-kit.tsx: colour avatars, stat tiles, search, segmented filters, grid/list toggle remembered per page, illustrated empty states, skeleton loading).
  - Clients: stat row, Active/Archived/All filter, cards (projects, language, timezone, platforms, quick links) or table; "New client" in a dialog that opens the new client.
  - Projects: stat row (runs in progress, waiting gates), search, client + status filters, cards with the latest run's status and progress, or table; "New project" dialog with a video-mode picker.
  - Team: stat row, role/deactivated filters, member rows with presence dot, last sign-in, inline Admin/Editor switch (confirm on promote), confirm before deactivate, roles explainer; "Add member" dialog shows the one-time password with Copy.
  - **Sidebar resizable** like VS Code: drag the edge (200–420 px), drag past 150 px to collapse to a 64 px icon rail, double-click to reset, Ctrl+B / header button to toggle, arrow keys on the focused handle; remembered in localStorage (`cf:sidebar`).
  - next.config: `distDir` can be overridden with `NEXT_DIST_DIR` (default `.next`) so a preview server doesn't clobber a running build.
- 2026-11-27 — Client + Project detail redesigned; wide-screen and sidebar fixes (web):
  - **Client detail**: hero (avatar, status, contact, language, timezone, platforms), stat row (projects, live runs, completed, AI spend), projects list with latest run status, brand kit with colour pickers + live 9:16 preview + banned-word chips, sticky Details card, Archive card with confirm, "New project" dialog for this client.
  - **Project detail**: hero with chips (mode, language, length, publish date, platforms) and a run strip (latest run, progress, runs, spend vs cap), "run in progress" banner, Content tiles, cost vs performance, runs list; settings moved to a sticky right card grouped Basics / Video / Publishing / Budget & privacy with mode cards and a confidential switch.
  - **UnsavedBar** (list-kit): floating Save/Reset pill while a form is dirty (project settings, client details/brand kit).
  - **Wide screens**: content cap raised to 1760 px (was 1440, Settings 1040), so 1920 px screens have no empty band; Settings sections become label-left / card-right rows on xl.
  - **Sidebar resize edge**: sidebar scrollbar is thin and only visible on hover; the drag zone moved to sit on and just outside the border so the scrollbar no longer covers it.
- 2026-11-27 — Run detail (Automation Studio) + New run redesigned (web):
  - **Run detail**: hero with a progress ring, status, live badge, template/start/finish/run-id chips and Pause / Resume / Stop / Open project / New run; a **stage ribbon** (Plan · Produce · Deliver, one clickable segment per step); a numbers row (progress, elapsed, AI spend vs estimate, current step); failed and paused banners.
  - **Canvas** (components/pipeline-canvas.tsx): status-tinted step cards with done ticks, animated flow on active connectors, a **Finish line** tile in the empty slots (run complete → content/posts/analytics links; failed/stopped → where it stopped; running → steps to go, up next, gates ahead). The 5-5-3 snake follows the canvas's own width, so it adapts to the sidebar width.
  - **Wide screens (content ≥ 1340 px)**: the step inspector docks to the right of the canvas (sticky, scrolls inside), with the run log under the canvas; narrower: canvas full width, inspector and log side by side.
  - **Inspector**: previous/next step buttons, status band, detail tiles (attempt, start, duration, cost, provider, versions, latency), output panel with "Open in … Studio".
  - **Run log**: timeline with step tags (click to inspect), provider/latency/cost, filters All / Problems / This step.
  - **New run page**: breadcrumbs (Projects / client / project / New run), hero with the 3-step progress (Choose project ✓ → Set up the run → Watch it build); numbered sections: template cards (with 13-dot step ribbon), custom step picker grouped by stage, brief (topic textarea + length presets), video mode, test scenarios as switches; sticky summary with estimated cost, project cap bar, steps/length/language/gates, a "What will run" timeline (skipped steps struck through, gates marked) and Start automation. Enter in a field no longer starts a run.
  - fmtDuration shows hours/days for long waits (was "494m 56s").
  - e2e: template is now a radio group (`radiogroup "Template"` → `input[value=…]`), updated in automation/content/approval/publish/video; smoke.mjs updated for the project page's Status / Video mode buttons (broken by the earlier project-detail redesign).
- 2026-11-27 — Dashboard + Automation Studio list redesigned (web):
  - **Shared run kit** (components/run-kit.tsx): `runNeed()` (what a run needs from a person: pick a niche, client changes, QC review, no provider, budget, failed), segmented step progress, `LiveRunRow` cards (current step icon, status, need, elapsed timer, cost, template), and `RunActivityChart` (runs started per day for 14 days, stacked Completed / In progress / Failed / Stopped in the status colours, legend with totals, hover tooltip, screen-reader table).
  - **Dashboard**: hero with greeting, workspace/month, live-runs pill, Start new automation, the 10-step pipeline as icons, quick links; the 9 KPI tiles now carry icons (label/value markup kept for publish.mjs); a **Needs you** panel (runs blocked on a person, failures in the last 7 days, approvals with clients, next scheduled post) with an "All clear" state; Active runs as live cards; Recent projects with client avatar, updated-ago and a Running marker.
  - **Automation Studio list** (/runs, h1 now "Automation Studio"): stat tiles (running now, needs you, completed + success rate + average duration, AI spend), in-progress and needs-attention cards first, run activity chart + templates-used breakdown, and a History table (project + client, template, status, step segments, started, duration, cost) with search, client filter and All / Completed / Failed / Stopped counts.
  - Verified in the browser (1920 / 1366 / 390 px, light + dark, no page errors, no horizontal scroll) once 0015_owner_role / 0016_multitenant were in the dev DB (applied outside this session; the dev DB has no _prisma_migrations table, so `migrate deploy` would restart from 0001). Fixes from the check: live-run grids got an explicit minmax(0,1fr) column (they overflowed at 390 px), the History client filter is a fixed 200 px, and fmtDuration floors seconds (no more "5m 60s").
- 2026-11-27 — a11y fixes from the axe run (reported by the parallel session): Dashboard pipeline strip (`ol`, scrolls on narrow screens) is now focusable (`tabIndex=0`, label "Pipeline steps", inset focus ring); pipeline canvas "Off" / cancelled steps use `bg-surface-2 [&_*]:!text-fg-3` instead of opacity, so the step number and pill keep AA contrast. Confirmed: `e2e/a11y.mjs` on the rebuilt :3000 copy reports no serious or critical violations across 32 screens × 2 themes.
- 2026-11-27 — Client Approval + Content Calendar redesigned (web):
  - **Client Approval**: header with live pill; stat tiles (with the client + not opened yet, overdue, changes requested, approved + average turnaround); queue card with search, status chips with counts, larger 9:16 thumbnails with version tag, open-comment badge, sent → opened progress per row and a red edge when overdue. Detail: breadcrumbs (Projects / client / project / vN review), hero tinted by status with client avatar, due date, version/duration/sha and actions; a **review timeline** (sent → opened → client commented → decision or "waiting / overdue"); decision note and link message; player (sticky) beside comments with a team-note composer; review links with active count.
  - **Content Calendar**: header with live pill; stat tiles for the visible period (scheduled + next post, published, publishing now, needs attention); toolbar card (period nav, Today, Month/Week, client/platform/status filters with Clear, legend, timezone note); weekend and out-of-month tints, today highlighted, day numbers select a day; post chips carry a status edge. Wide screens add a side panel: the chosen day's posts, "Coming up" and "Needs attention". Phone agenda unchanged. Drag-to-reschedule and all test hooks (data-post/-status/-platform/-locked, li[data-today], "Posts on the chosen day") kept.
  - Verified in the browser at 1920 / 1366 / 390 px (no page errors, no horizontal scroll, post dialog opens, published posts locked). Fixed from the check: the approval header squeezed the title at phone width (title now has a 240 px basis), stat tiles are two per row on phones.
- 2026-11-27 — Dev environment: three `ts-node-dev --respawn` backends were watching apps/backend at once (PIDs 32740, 7012 and a leftover 6488 from this session), racing for :4000 on every save (intermittent 500s / API down, duplicate workers). Run exactly one backend. Root .env now sets `WEB_ORIGINS=http://localhost:3000,http://localhost:3005` so live updates also work from the :3005 dev server (needs a backend restart). :3000 serves a production build from 10:04; rebuild it (`NEXT_DIST_DIR=.next-prod`) to see later UI changes.
- 2026-11-27 — Admin Panel two-factor setup redesigned (web, `components/admin-mfa.tsx`): /admin/security no longer nests a card inside a card or repeats the page title; setup is two numbered steps — (1) a **QR code** rendered in the browser with `qrcode@1.5.4` (new dep in apps/web; the secret never goes to a third-party service; always black-on-white so it scans in dark mode) beside a "Can't scan?" setup key shown as a 4-column group grid with a copy button, (2) the 6-digit code + "Turn on two-factor". The full-screen gate (when TOTP is required) uses the same steps, with "Back to the app" / "Sign out" below the card. Verified at 1440 / 390 px, light + dark, with /platform/mfa mocked so no real secret was rotated. Access review: the Admin Panel is enforced server-side (`guards.ts` platform role check on every /platform route, plus TOTP and the optional `PLATFORM_ADMIN_IPS` allowlist); roles are only granted by `SEED_PLATFORM_ADMIN_EMAIL` + seed, `platform:grant`, or an existing super admin.
- 2026-11-27 — Plan written: **docs/23-Multi-Video-Projects-Plan.md** (no code yet). A Project becomes a content stream that holds many Videos plus a PostingSchedule (e.g. 4/day at fixed slots per platform); a planner tick creates and runs videos ahead of each slot and books Posts at the slot time. New `videos` + `posting_schedules` tables, `video_id` on runs/scripts/storyboards/voice/motion/media versions/approvals/posts (unique keys move from projectId to videoId), billing counts `video_id`, batch client review link. Migration **0025** reserved (0021–0024 belong to docs/22). Phases P0–P6, ≈20–23 dev-days; P0 open questions listed in §9.
- 2026-11-27 — Multi-video projects P0 decided (owner) → **ADR-013** in docs/16; docs/23 §3.2/§4.1/§9 updated: team members approve (default), client review optional; auto-approve allowed behind a per-schedule on/off toggle (off by default, never on QC warn/fail); a video that misses its slot becomes `late` and the client (and team) choose **Post now / Skip** — default post late, skipped after 24 h unanswered; every video counts against the plan's video limit. Next: P1 (migration 0025).
- 2026-11-27 — Multi-video projects, more owner decisions (ADR-013, docs/23 §4.1/§4.2/§9): ideas are generated only for the project's own topic (title + brief + brand kit, relevance-scored, de-duplicated); lead time 36 h accepted; charging is per video from a monthly allowance spent however the user likes (one video = one unit across platforms, existing overage above it); new plan limit `videosPerDay` (proposed Free 1 / Starter 2 / Creator 4 / Agency 6 / Enterprise 6), hard ceiling 6 for every plan and override. Open: is the daily cap per workspace (default) or per client/project.
- 2026-11-27 — Multi-video projects: daily cap is **per client** (`videosPerClientPerDay`, max 6, client's timezone), no workspace-wide cap (owner). Added docs/23 §4.4 YouTube capacity plan: (1) Google API audit + quota extension now (unaudited projects upload as private; default ≈6 uploads/day for the whole app), (2) quota ledger + fair round-robin YouTube queue in P4, (3) bring-your-own Google OAuth project for Agency/Enterprise later, (4) quota-reached fallback with manual upload. ADR-013 updated.
- 2026-11-27 — **Multi-video projects P1 done** (docs/23, ADR-013), no behaviour change:
  - Migration **0025_multi_video**: `VideoStatus` enum; `videos` (seq per project, topic, slot_at, status, origin, late decision, cost; unique [project_id, seq] and [project_id, slot_at]) and `posting_schedules` (slots JSON, timezone, accounts, start/end, lead 36 h, topic queue, approval team|client, auto-approve toggle, late default post_late, late cut-off 24 h, daily budget); `projects.brief`; nullable `video_id` + index on workflow_runs, scripts, storyboards, voice_tracks, motion_versions, media_versions, media_uploads, media_assets, approvals, posts, and content_ideas (= the video that used the idea). Backfill: Video #1 per project with status from posts/approvals/latest run.
  - **Temporary triggers (dropped in 0026 / P2)**: `cf_project_first_video` (new project → Video #1) and `cf_fill_video_id` (row inserted without video_id → project's latest video; content_ideas excluded), so today's project-only code keeps working.
  - Prisma: `Video`, `PostingSchedule`, optional `videoId` on the 11 models. `migrate diff` against a throwaway shadow DB shows no drift from 0025 (only the pre-existing `launch_items_workspace_id_fkey` difference).
  - Shared `packages/shared/src/video.ts`: statuses, `PostingScheduleBody` (zod; max 6 slots per weekday = per-client cap, no duplicate times, valid IANA zone, end ≥ start), `expandSlots` / `zonedTimeToUtc` / `localDate` (Intl only, DST-safe), `VideoSummary`.
  - Tests: new `test/multi-video-p1.spec.ts` 9/9 (IST slots, weekday masks, date range, New York DST spring/fall, cap, triggers, one video per slot); regression phase1/3/7/8, billing, phase11-entitlements, workspace-purge, launch 98/98.
  - Dev DB: 0025 applied by hand in one transaction (no `_prisma_migrations` table) — 23 projects → 23 videos (10 in_review, 8 planned, 3 published, 2 approved), no row left without video_id.
  - Next: P2 — services and routes take videoId (`videos/:videoId/...`), billing counts `video_id`, then 0026 makes video_id required, moves unique keys to video_id and drops the triggers.
- 2026-11-27 — **Multi-video projects P2 done** (docs/23 §7.1): the backend works per video.
  - Migration **0026_multi_video_keys** (applied to dev in one transaction): video settings become overrides (NULL / [] = the project's; Video #1 rows reset so project edits keep applying); `video_id` NOT NULL on runs, scripts, storyboards, voice_tracks, motion_versions, media_versions, approvals, posts; unique version keys per video; `one_active_run_per_video` replaces the per-project index (a stream's videos run in parallel); trigger `cf_project_first_video` dropped; `cf_fill_video_id` kept as a safety net for project-only writers (creates Video #1 if needed).
  - `src/platform/videos.ts`: `resolveVideo` (video id, or project id = newest video), `runVideo`, `settingsOf` (video → project), `latestVideo`, `refreshVideoStatus` / `touchVideo` (status from runs, approvals, posts).
  - Content, production (incl. motion, render, QC), approval, publishing, orchestration (start/list/estimate, engine fan-out, worker) and media read/write by video; media files carry `video_id`. Billing, entitlements and the platform admin count `DISTINCT video_id` (charged per video, ADR-013). Projects get Video #1 on create; `projects.brief` in the API.
  - New routes: `GET/POST projects/:id/videos`, `GET/PATCH videos/:videoId` (If-Match), `POST videos/:videoId/cancel`, and per-video `videos/:videoId/{ideas, ideas/:ideaId/choose, scripts, scripts/:v, scripts/:v/restore, storyboard, voice, voice/preview, studio, versions, video-mode, runs}`. The old `projects/:id/...` routes act on the newest video, so the web app works unchanged. Ideas: one idea serves one video (409 "already used by video #n").
  - Tests: new `multi-video-p2.spec.ts` (5); P1 spec updated for 0026; 16 direct creates in 7 older specs pass a video id (`test/videos.ts`). **Full suite 26/26 suites, 314/314 tests.** Web typecheck clean.
- 2026-11-27 — **Multi-video projects P3 done (web)** (docs/23 §6):
  - `lib/video-scope.tsx`: `<VideoScope>` + `useScope(projectId)` (API prefix `/videos/:videoId` or `/projects/:id`, cache scope `v:<videoId>` or the project id, in-app `href()`), `videoRoot()`. The content hooks in `lib/content.ts` (ideas, scripts, script versions, storyboard, voice, video studio, runs, video mode, estimates, live updates) read the scope, so the same pages serve both routes. New `useRunVideo(run)` (the run's own video in the run page and the approval gate).
  - New routes `/projects/:id/videos/:videoId` (video page: hero with #n, status, topic, chips marked when the video overrides the project, run strip, previous/next video, content tiles, this video's runs, **Video settings** card: each field "Same as project" until set, If-Match save, Cancel video) and `/projects/:id/videos/:videoId/{niche,research,script,storyboard,voice,video,publish,automation}` (re-exports of the project pages inside the video scope; breadcrumb gains "#n title" and the video status).
  - Project page: **Videos** section (cards with 9:16 thumbnail, #n, status, posting time, platforms; filters All / In progress / Scheduled / Published / Needs attention; **New video** dialog: topic, title, posting time, length, platforms, empty = the project's) above "Content of the newest video"; settings card says "Defaults for every video"; new **Project brief** field. Motion HTML writer field and "Save project" unchanged (g1.mjs relies on them).
  - Run page, approval gate and post links open the run's / post's own video (`videoRoot`), breadcrumb "Video #n", "Open video #n".
  - `lib/videos.ts`: `useVideos`, `useVideoDetail`, `useCreateVideo`, `useUpdateVideo` (If-Match), `useCancelVideo`, `VIDEO_STATUS` words and tones.
  - New browser check `e2e/videos.mjs` (9/9 on :3005, no console errors): Video #1 on a new project, New video → #2 page, rename with If-Match, per-video Script tab, a script on #1 does not show on #2, both videos listed, 390 px without sideways scroll, dark theme. Screenshots `e2e/screenshots/videos-*.png`. Web typecheck clean apart from the generated `.next-prod` route types (they refresh on the next production build; :3000 still serves the older build).
- 2026-11-27 — **Multi-video projects P4 done: posting schedule + planner** (docs/23 §7.2, ADR-013):
  - Migration **0027_posting_schedule** (dev applied): `posting_schedules.created_by` (whose access the planner's runs use), `last_planned_at`, `failures_in_row`; index `videos(status, slot_at)`.
  - Plan limit **`videosPerClientPerDay`** (Free 1, Starter 2, Creator 4, Agency 6, Enterprise 6; override 0–6; hard max 6) in `packages/shared/billing.ts` and entitlements.
  - API: `GET/PUT projects/:id/schedule` (409 `CONFLICT` + `details.blockers`: no connected account for a slot platform, client daily cap across all its schedules, archived, no slots; warnings: monthly allowance, YouTube daily uploads), `POST …/schedule/pause|resume`, `GET …/schedule/preview?days=`, `POST videos/:videoId/late-decision`, **`POST approvals/:id/decision`** (team approval; `ApprovalService.teamDecide`, also used by auto-approve; run log says "Approved by X (team)" / "Auto-approved").
  - Planner `orchestration/internal/schedule.service.ts` (`SCHEDULE_TICK_MS` 60 s, Redis lock): one video per slot in the lead time (topic queue → unused project idea → research on the brief), custom run without the niche gate as the schedule owner; over-cap slot = skipped video with the reason; auto-approve on QC `pass` only; late (missed slot) → `late`, late default `skip` → skipped at once, no answer in `late_max_hours` → skipped (run stopped, unpublished posts cancelled); auto-pause on plan limit, owner gone, or 3 failures in a row. `startRun` is the seam tests replace.
  - Content: niche / research / script prompts take the project **brief** (fenced as data; `fenceUntrusted` also strips `<brief>` tags); research gets the project's earlier hooks and drops repeats. Publish step honours the schedule's chosen accounts for scheduled videos.
  - Web: "Posting schedule" card on the project page (`components/schedule.tsx`, `lib/schedule.ts`): times × weekday chips × platform chips, timezone, start/end, topics queue, who approves, auto-approve switch, late default + cut-off, lead time, live "busiest day n of cap", blockers/warnings, next 7 days (video / "Will be created" / "Over the daily cap"). Video page: late banner (Post late / Skip) and "waiting for approval" bar (Approve / Request changes) — `components/video-decisions.tsx`. Fix after the first screenshot: the saved schedule's blockers are hidden while the form has unsaved edits.
  - Tests: `multi-video-p4.spec.ts` 6/6 (API + blockers + cap, planner idempotency + topic queue + no niche, cap → skipped, late paths, team + auto approval, auto-pause). Full suite 325/328; the 3 failures (phase7 TC-PUB-05, workspace-purge, razorpay) were load timeouts during a parallel production build and pass 22/22 re-run alone. `e2e/schedule.mjs` 6/6 on :3000 and :3005. :3000 was rebuilt by the parallel session (includes the videos pages and the schedule card; the blocker fix needs the next rebuild).
- 2026-11-27 — **Multi-video projects P5 (core) done: project review link** (docs/23 §7.3, ADR-013):
  - Migration **0028_project_review_links** (dev applied; sequenced with the parallel session's 0022 edit of schema.prisma): `project_review_links` (hashed token, expiry, revoke, last used, client e-mail, message) + `posting_schedules.digest_sent_at`.
  - `approval/internal/batch.service.ts` + `batch.controller.ts`: team create (shown once, optional e-mail) / list / revoke; client portal `GET /review/batch`, per-approval decision (`ApprovalService.clientDecideOnProject`) and late decision (handler registered by the planner). Scoped to the link's project, rate-limited, audited (`review_batch.create|revoke|late_*`, `approval.approve` with `projectLinkId`).
  - Planner: `digest()` e-mails a fresh link once a day for schedules in client-approval mode with waiting or late videos.
  - Web: public `/review/batch/[token]` page; "Client review link" dialog on the project page (`components/review-link.tsx`).
  - Tests: `multi-video-p5.spec.ts` 5/5 (link + hash, portal content, approve / request changes / skip / post late, scoping 404, bad / revoked / expired 401, single-version token refused, digest once a day); p4 6/6 again. Browser `e2e/review-batch.mjs` 3/3 on :3005 (team creates the link; a guest browser skips a late video; bad token page; 390 px).
- 2026-11-27 — **Multi-video projects P5 complete** (docs/23 §7.3): Dashboard "Needs you" gets late videos ("Video #n missed its slot" → Decide), videos posting within 6 h without approval, and paused schedules (`GET videos/attention`); the Content Calendar shows scheduled videos without posts yet as dashed chips + a "planned" list in the day panel (`GET videos?from&to&clientId`, ≤ 62 days); project page **Ideas** card (`GET projects/:id/idea-backlog`: all research sets, used by #n with status, "Make a video" from an unused idea); an idea from an older research set can now be chosen. Tests: `multi-video-p5.spec.ts` 8/8 (3 new), phase4 + p2 green (30/30 together); `e2e/review-batch.mjs` 4/4 on :3005 (dashboard + calendar + ideas card added). Planned-video times use the calendar's time format.
- 2026-11-27 — **Multi-video projects P6 done** (docs/23 §7.4): fair YouTube queue (publisher claim orders competing YouTube posts by the workspace's YouTube uploads in the last 24 h, fewest first); schedule daily AI budget enforced (planner waits at the cap until tomorrow; preview says "Today's AI budget is used ($x of $y)"); planner scale check: 24 schedules → 108 videos in ≈ 3.2 s, idempotent second pass ≈ 0.6 s. Kept on purpose: `cf_fill_video_id` trigger, `projects.topic/publish_at` as Video #1 defaults, the `projects/:id/...` routes. Docs: FRD §32 FR-MV-01…14, Data Model §3.10, API Spec §2.12, Traceability §3.x, UX Spec §8. Tests: `multi-video-p6.spec.ts` 3/3; p4, p5, phase7 green with the claim change. Lesson: a JS `String.replace` replacement turns `$$` into `$` — the budget message lost its dollar signs once (caught by the test).
- 2026-11-28 — **Multi-video projects P7: end-to-end verified and released.** Full backend suite with `--forceExit` (the first full run hung idle after ~60 min with buffered output; rerun logged per suite): 32/33 suites, 364/365 tests; the one failure was a time-of-day bug in the P6 budget preview (only today's slots were flagged; after the day's last slot none were) — fixed in `schedule.service.ts`, p6 3/3. Committed by the parallel session as **c764324** on `dev` (local, not pushed; both sessions' work). :3000 rebuilt from c764324; browser checks on :3000: `e2e/videos.mjs` 9/9, `e2e/schedule.mjs` 6/6, `e2e/review-batch.mjs` 4/4. New **`test/multi-video-e2e.spec.ts`** (nothing stubbed): schedule (topic queue, auto-approve, slot 5 min ahead) → planner creates the video and starts its run → real tiny renders → QC → auto-approved → publish step books the post at the slot on the schedule's account → the publisher posts it to the simulated YouTube channel at 19:27:00.27Z for a 19:27:00Z slot → video Published. First attempt held the post ("Reconnect …") because the test made the account without tokens; it now connects through the simulated OAuth flow like phase7.
- 2026-11-28 — **Platform review readiness (Google OAuth verification, YouTube audit, Meta App Review)**, new **docs/24-Platform-Review-Pack.md** (checklist, form answers, scope justifications, demo-video scripts, domain steps). App changes: public homepage **`/welcome`** (what the app does, the exact YouTube and Meta uses, links to the legal pages; signed-out visitors to `/` go there instead of `/login`); privacy policy gains "Google and YouTube data" (the four uses, the Google API Services User Data Policy / Limited Use statement, no AI training) and "Cookies and your device"; contact address from `NEXT_PUBLIC_CONTACT_EMAIL`; **YouTube data rule** (Developer Policies III.E.4): `AnalyticsService.purgeUnauthorizedYouTube()` runs at the start of each analytics pass and deletes the statistics of YouTube channels disconnected or needing reconnect for 7 days (policy limit 30); new `test/analytics-retention.spec.ts`. Still open: a domain with HTTPS, deployment, a real mailbox, demo videos, legal sign-off (then `LEGAL_DRAFT = false`), and the 30-day refresh question for YouTube statistics snapshots (docs/24 §3).
- 2026-11-28 — **Platform review pages verified in the browser** (commit 167b1bd on :3000): new `e2e/public-pages.mjs` 7/7: signed-out `/` → `/welcome`, the YouTube and Meta use texts and the legal links, `/privacy` Limited Use + 7-day rule + cookies, other pages still → `/login`, 390 px without sideways scroll, dark theme, no console errors. Fix after the phone screenshot: the homepage header wrapped at 390 px ("Create an account" → "Sign up" on phones, no-wrap); re-checked 7/7 on :3005.
- 2026-11-28 — **Withdraw a video from client review.** Gap: stopping a run left its approval open and the client's review link working, so a client could still approve a dropped video. Now `ApprovalService.withdrawForVideo(tx, videoId)` voids the video's open approvals (`pending` / `changes_requested`; decided ones stay as history) and revokes their review links. It is called in the same transaction as **run stop** (`runs.service.ts`; the `run.stop` audit lists `withdrawnApprovals`), so a skip by the planner or a late decision also closes the review. New **`POST videos/:videoId/withdraw`** (`ScheduleService.withdraw`): stops active runs, closes open approvals, cancels unpublished posts (scheduled / held / needs_decision), marks the video `cancelled` ("Withdrawn from review by X"), audits `video.withdraw`. It is idempotent and refused (409) once a post is queued, uploading, processing or published. A void approval with no newer render now says **"Withdrawn"** (badge, decision note, and a 409 to client and team: "The team withdrew this video from review…") instead of "Replaced". Web: the video page's "Cancel this video" uses withdraw (no more "stop the run first"); the Client approval gate on the run page has **Withdraw & cancel video**. Unchanged: there is still no hard delete. Projects and clients are archived; a client's data is deleted only through offboarding (export, then delete). Tests: new `withdraw-review.spec.ts` 3/3; phase2, phase4, g2-video, g5-approval-pages, multi-video-p2/p4/p5 green; phase6 FR-APR-02 failed once in the batch run and printed no failure when re-run alone (the signed URL regex expects `localhost:9000`, and the dev `.env` now uses 127.0.0.1). Backend + web typecheck clean. Not committed yet.
- 2026-11-28 — **Email: SMTP provider alongside Resend.** `EMAIL_PROVIDER` = `auto` (default: Resend if `RESEND_API_KEY` is set, else SMTP if `SMTP_HOST/USER/PASS` are set, else simulated) | `resend` | `smtp` | `simulated`. A forced provider without its credentials falls back to simulated, never to another provider. New `emailProvider` in `platform/config.ts`; `emailMode` keeps its old meaning ('smtp' = really sends) so the web UI is unchanged. `messages.service.ts` sends through `nodemailer` (cached transport, 15 s timeouts) for SMTP and keeps the Resend HTTP call; SMTP login failures read "SMTP login rejected". Gmail: `smtp.gmail.com:465`, a 16-character App Password, `EMAIL_FROM` = the Gmail address. New deps: `nodemailer`, `@types/nodemailer`; `.env.example` / `.env.production.example` updated. Backend typecheck clean; needs a backend restart to load. Not committed yet.
- 2026-11-28 — **Niche suggestions follow the project.** Problem: with `AI_SIMULATE` on (the default; not set in the dev `.env`), the niche step showed a fixed generic list (finance, travel, plants…) whatever the project was, e.g. "Cafe's Sales and Branding". Now the simulator (`content/internal/prompts.ts`) takes the project's subject from the run/project topic, then the title, then the brief, then the client name (`nicheSubject()`: drops goal words like sales, branding, campaign, and words with digits such as Q3). It then builds the 10 niches from subject templates ("Cafe best-sellers ranked", "Behind the scenes at the cafe", "Day in the life of a cafe owner"…). The old pool is only a fallback when no subject is found. Real-model prompt: adds `Topic:` and an explicit "every niche must be about this client's subject" rule; version **niche@2**; `processor.service.ts` passes `topic`. Backend typecheck clean; phase2, phase4, g1, g2, g3-niche-lock and multi-video-p4 pass (6/6 suites, 56 tests). Needs a backend restart. Not committed yet.
- 2026-11-28 — **Env files synced (backend + web).** `.env.example` now lists every key the code reads (was 84 of ~150), grouped into BACKEND and WEB (frontend) sections, with defaults and comments; local hosts use 127.0.0.1. **Web:** `next dev` never read the root `.env`, so `NEXT_PUBLIC_*` set there did nothing. `apps/web/next.config.mjs` now copies only the web keys (`BACKEND_URL`, `NEXT_PUBLIC_WS_URL`, `NEXT_PUBLIC_CONTACT_EMAIL`, `NEXT_PUBLIC_DOCS_URL`, `NEXT_DIST_DIR`) from the root `.env`, never the backend secrets; values already in the environment or in `apps/web/.env.local` win. **Production:** `NEXT_PUBLIC_CONTACT_EMAIL` (needed for Google/Meta review) never reached the web image. It and `NEXT_PUBLIC_DOCS_URL` are now Docker build args (`apps/web/Dockerfile`, `docker-compose.prod.yml`). `.env.production.example` gains the platform keys (YouTube, Meta, Threads, YouTube API key), Admin Panel (TOTP, IP allowlist, platform admin seed), assistant, Razorpay, `LOG_LEVEL`, `ALLOW_SIMULATION_IN_PRODUCTION` (staging) and a note on what compose sets. **Bug found:** a blank `RAZORPAY_FX_INR_PER_USD=` (as the old example had it) fails validation and the backend refuses to start. The line is now commented out in both examples; the real fix (`emptyToUndefined` in `config.ts`) is still to do. Local `.env` rebuilt in the example's layout (all 22 values kept, duplicate `EMAIL_FROM` removed; `ANTHROPIC_API_KEY` is read by nothing in the app, only by spikes). Checked with the backend's own config schema: `.env`, `.env.example` and `.env.production.example` (with its secrets filled) all pass. Not committed yet.
- 2026-11-28 — **Tests were sending real email.** ~80 real Gmail messages in a day (weekly digests, run-failed alerts, welcomes…) came from jest: `test/setup-env.ts` loads the root `.env` (`EMAIL_PROVIDER=smtp` + Gmail app password) and never overrode it, so the test DB's `outboundMessage` rows were status `sent`. Fix: setup-env forces `EMAIL_PROVIDER=simulated` and blanks `SMTP_PASS`, `RESEND_API_KEY`, `TELEGRAM_BOT_TOKEN`. No test asserts a real send. Dev DB sent only 1 mail (a verify email). Not committed yet.
- 2026-11-28 — **Tests can never use real paid services.** `test/setup-env.ts` now also forces `PUBLISH_SIMULATE` / `BILLING_SIMULATE` = true (AI_SIMULATE already true), deletes every real credential the root `.env` might hold (SMTP, Resend, Telegram, Anthropic/assistant, OpenAI, Gemini, Groq, Cloudflare, Replicate, ElevenLabs, Pexels, Pixabay, Razorpay, YouTube, Meta, Threads, Sentry), and wraps `fetch` so any non-localhost URL throws "Blocked real network call in tests". Tests that need a vendor already use local fakes with fake keys. Verified: claude-adapter, live-adapters, g2-trends, razorpay 4/4 suites, 32 tests pass. Not committed yet.

## 2026-11-28 — Plan: branded HTML email templates + admin editor
- Wrote docs/25-Email-Templates-Plan.md (plan only, no code yet). All 13 email kinds are plain text today; plan covers MJML-rendered HTML, DB-versioned templates, and an Admin → Email templates editor.

## 2026-11-28 — Branded HTML emails + Admin → Email templates (docs/25, phases 1–3)
- **Shared:** `packages/shared/src/email.ts` holds the template list (13 emails + defaults), the block content model, validation (required sign-in link button, unknown variables) and the renderer (table layout with inline CSS, 600 px, preheader, mobile breakpoint, values escaped, http(s)-only links, plain-text part generated alongside).
- **Backend:** `EmailTemplatesService` (published DB version → falls back to the code default if missing or invalid; 60 s cache). `MessagesService` takes `template` + `vars` and sends HTML + text over SMTP or Resend; the outbox stores html/template_key/template_version; sign-in links are redacted; a template that is switched off is recorded as `skipped`. All 13 call sites moved to templates (wording kept; existing tests unchanged and passing). Admin API under `/platform/email-templates` (list, detail, draft, discard, preview, test-to-me, publish with note, restore, reset, on/off) and `/platform/email-layout`; changes need superadmin and are written to the audit log.
- **Migration `0034_email_templates`** (outbound_messages columns, email_templates, email_template_versions, email_layout). Dev DB: applied with `db execute`. Tables added to the G6 schema-lint allowlist (platform-wide).
- **Web:** Admin nav → **Email templates**: list grouped by category (status, draft, on/off, sent/failed in 30 days, last edited) + **Brand & layout** tab with live preview; editor `/admin/emails/[key]` with subject/preheader, clickable variable chips, block list (add/reorder/duplicate/delete, per-block "show only if"), live sandboxed preview (desktop/mobile, HTML/plain text, editable sample data), save draft, send test, publish with note, history/restore, discard, reset. Ops → Messages dialog renders the stored HTML.
- **Tests:** new `email-templates.spec.ts` (renderer) and `email-templates-api.spec.ts` (API end to end): 9/9. Re-ran phase9/10/12/13, multi-video-p5, g6: 55/55.
- **Not done yet:** browser check of the new admin pages at 1920/390 px; real-inbox check (Gmail/Outlook); client branding on approval emails (phase 4).
- **Same day, switched the renderer to MJML 5 (MIT):** shared `buildEmail()` now outputs MJML + text; `renderEmail(…, compile)` takes the compiler — `mjml@5.4.1` in the backend, `mjml-browser@5.4.1` (loaded on demand) for the Admin preview. Email tests 9/9 again.

## 2026-11-28 — Mode picker: "Unavailable" instead of a misleading $0.00
- **Problem:** with `AI_SIMULATE=false`, a step with no usable provider (no key, dummy key, live adapter not built, tier blocked) was priced at 0, so all three video modes showed `~$0.00` — would also happen in production whenever a provider is missing.
- **Backend:** `GatewayService.estimate()` lines with `providerId: null` now carry a `reason` (each skipped provider + why). `RunEstimate.lines[].reason` added to the web type.
- **Web:** `ModePicker` takes `unavailable` (built by `unavailableByMode(est.data)`); such a mode shows **Unavailable** + an info icon whose tooltip (hover/focus) lists each blocked step and its reason, with a pointer to AI Model Settings. Wired into Automation and Video Studio pages. Mode stays selectable.
- **Checks:** web + backend `tsc --noEmit` clean. **Not done yet:** jest re-run of phase5/estimate specs; browser check at 1920/390 px.
- **Same day, "Use this" on AI routes:** each provider row in a route card (not the one already "Used next") has a **Use this** button: moves it to position 1 and, if the job's mode blocks its tier, switches the mode to that tier. Staged as a draft like the arrows, so it still needs **Save … route**. Web `tsc` clean.

### 2026-11-28 — Project cards: pipeline type + video counts; final video playable on the video page
- **Backend:** `GET /projects` items now carry `videos: { total, rendered, published }` (cancelled excluded; "rendered" = has a 9x16 `MediaVersion`).
- **Web, project card:** a chip under the run bar says **Full pipeline** (green) or **Partial · <template>** (amber); a line shows `N videos · N rendered · N published`.
- **Web, video page:** new Final video card above Content: plays the latest final render (from the Studio view), with Download MP4 + Open Video Studio. With no render, it explains why (e.g. the last run was Script + voice-over, which skips the render) and links to New run.
- **Checks:** web + backend `tsc --noEmit` clean. **Not done yet:** jest for the projects list; browser check.

### 2026-11-28 — Client connect links (clients connect their own social accounts)
- **Why:** platform app credentials belong to the operator (.env, once); each client should sign in to their own YouTube/Meta/Threads without a CreatorFlow login.
- **Backend:** one live link per client in Redis (`cf:clink:<token>`, 7 days; new link replaces old, revoke deletes). Team routes `GET/POST/DELETE /social-accounts/connect-links`. Public `GET /public/connect-links/:token` (page data) and `GET /public/connect-links/:token/connect/:platform` (starts OAuth). OAuth state gains `linkToken`.
- **Callback change:** `GET /social-accounts/callback/:platform` is now `@Public()` (the single redirect URI registered with each platform). Link sign-ins re-check the link is still live (revoke mid-sign-in → `error=expired`); team sign-ins read the session in the handler (no session → `/login`; read-only/suspended refused) and the service still checks the member matches the state. Client connections: `connectedBy = null`, audit `actorKind: client`, `via: connect_link`. `PublishingModule` now imports `AuthModule`.
- **Web:** `components/connect-link.tsx` ("Send connect link" on Social Accounts: create, copy, replace, revoke). Public page `app/connect/[token]` (no chrome, device theme, no-referrer, noindex). "Not set up" button now shows a hover/focus tooltip naming the missing .env keys / `PUBLISH_SIMULATE`.
- **Checks:** web + backend `tsc` clean; new `test/connect-link.spec.ts` 3/3; `phase7` + `phase11-entitlements` 22/22. **Not done yet:** rate limit on the public link routes; browser check at 390 px.

### 2026-11-29 — Launch readiness: honest provider checks + alert channel live
- **Backend (`launch.service.ts`):** `platform_credentials` now fails when `PUBLISH_SIMULATE=false` but the YouTube or Meta app credentials are missing (before it passed on the flag alone). `payments` likewise fails when `BILLING_SIMULATE=false` without `RAZORPAY_KEY_ID` + `RAZORPAY_KEY_SECRET`.
- **Local setup (CreatorFlow Agency):** alert email recipient added (was 0 recipients, so `budgets_alerts` failed); test alert sent through real SMTP → `alert_channel` passes.
- **Checklist now:** 6 of 25 ready (budgets + alert channel now pass; platform credentials + payments correctly moved to failing). Still failing locally: platform credentials (no YouTube/Meta apps), payments (no Razorpay secret, optional), UAT feedback (1 of 10 videos, 1 of 2 clients); production config + off-site backups only pass in production; 15 manual sign-offs open.
- **Checks:** backend `tsc --noEmit` clean; launch spec unaffected (runs simulated). **Not done yet:** jest re-run of `test/launch.spec.ts`.

### 2026-11-29 — Config: blank .env values, connect-link rate limit, Docker bound to localhost
- **Config bug fixed (`platform/config.ts`):** blank `.env` values (`KEY=` or only spaces) are dropped before validation, so they fall back to their default instead of failing. Covers the reported `RAZORPAY_FX_INR_PER_USD=` crash and every other numeric/enum key. Verified: backend restarted with the blank key and is healthy. Examples now list `RAZORPAY_FX_INR_PER_USD=` uncommented.
- **Rate limit on public connect links:** `GET /public/connect-links/:token` and `/:token/connect/:platform` use the review-link limits: `REVIEW_BAD_TOKENS_PER_MIN` unknown tokens per IP per minute → 429; `REVIEW_RATE_LIMIT_PER_MIN` per valid link; fails open without Redis. Verified: 21st bad token → 429.
- **Docker hardening (`docker-compose.yml`):** all ports bound to `127.0.0.1`; credentials from `.env` (`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`) with the old values as defaults; Redis requires a password when `REDIS_PASSWORD` is set. `docker compose config` valid. **Not applied yet:** needs `docker compose up -d` (recreates containers, volumes kept), agreed with the parallel session. New keys added to `.env.example` and local `.env`.
- **Checks:** backend `tsc --noEmit` clean. **Not done yet:** jest re-run.
- **Same day, applied:** `docker compose up -d` run; all ports now `127.0.0.1` only, data intact (23 workspaces, 51 projects). **Gotcha:** Docker Compose reads a blank key's inline comment as its value (`REDIS_PASSWORD=   # …` set the comment as the Redis password → backend `redis: down`). Comments for compose-read keys (`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`) must be on their own line. Fixed in `.env`, Redis recreated, backend `/health` ok.


### 2026-11-29 — Admin → Plans & pricing, Phase 1 (FR-BIL-09) ✅
- **Why:** plan prices were constants in code (`PLANS` in packages/shared/src/billing.ts); the platform owner could not change what customers are charged.
- **Migration `0035_plan_catalog`:** `plan_catalog` (per plan, only the settings that differ from the code defaults), `billing_settings` (trial days + trial plan), `subscriptions.price_usd` (price locked for the current period; backfilled for paying subscribers) and `subscriptions.custom_price_usd` (negotiated). Dev DB: applied with `db execute`. Both new tables added to the G6 schema-lint allowlist.
- **Backend:** `PlanCatalogService` (EntitlementsModule, so every process loads it) overlays the catalog on the shared `PLANS` object at start-up and every 30 s; the saving process applies at once. Billing `currentPrice` / `renewalPrice`: a new price reaches existing subscribers at renewal, grandfathered plans keep the locked price, a negotiated price wins and survives renewal, a plan change drops it. Checkout, upgrades and downgrades compare against what the workspace really pays. Hidden plans: refused at checkout (409) and skipped in upgrade hints. Trial length/plan from settings (also in the welcome e-mail). Admin MRR now sums real prices. Routes: `GET /platform/plans`, `PUT|DELETE /platform/plans/:id`, `PUT /platform/billing-settings`, `PATCH /platform/workspaces/:id {customPriceUsd}`; all audited (`platform.plan_update`, `platform.plan_reset`, `platform.billing_settings`, `platform.custom_price`).
- **Web:** new **Admin → Plans & pricing** page (trial card, plan cards with subscribers / "on older price" / negotiated counts, edit dialog with confirm when paying customers are affected, reset to defaults). Workspace → Manage: negotiated price field; Billing tab shows the price paid. Customer Billing page now uses the live plans from `GET /billing` (`plans`, `subscription.priceUsd`) and hides hidden plans.
- **Checks:** shared + backend + web `tsc` clean; boundaries OK; new `plans-pricing.spec.ts` **7/7**; billing, phase11, phase12, phase13, g6-schema-lint **37/37**; razorpay **5/5**. **Not done yet:** browser check at 1920/390 px; running dev backends need a restart to pick up the new Prisma client.
- **Next (Phase 2):** coupons/discounts, yearly prices, INR prices + GST.

### 2026-11-29 — Plans & pricing, Phase 2: INR + GST, yearly billing, coupons (FR-BIL-10…12) ✅
- **Decisions (owner):** each customer pays in one currency — INR with a rupee price list for India, USD elsewhere (no FX conversion); GST 18% for Indian customers only (CGST + SGST in the seller's state, IGST otherwise; none abroad, export of services).
- **Migration `0036_billing_currency_coupons_gst`:** subscriptions `price_usd`/`custom_price_usd` renamed to `price`/`custom_price` (now in the subscription currency) + `currency`, `billing_interval`, `scheduled_interval`, `coupon_id`, `coupon_periods_left`; invoices + `currency`, `subtotal`, `tax_total`, `tax_lines`, `buyer`, `seller`; new `coupons` (platform-wide, G6 allowlist), `coupon_redemptions`, `billing_profiles`; `billing_settings` + GST rate and seller name/GSTIN/state/address. Dev DB: applied with `db execute`.
- **Catalog:** every plan has `priceInr`, `yearlyPriceUsd`, `yearlyPriceInr`, `overageInr` (defaults ₹1,999 / ₹5,999 / ₹19,999; yearly = 10 months).
- **Backend:** new pure `billing/internal/pricing.ts` (GST lines, coupon checks and discount). A checkout now works out one quote (plan price in the buyer's currency and period, coupon, GST) when it starts and stores it with the session; the simulated card or the Razorpay link charges exactly that and the invoice records it. Renewals use `renewalLines()` (scheduled plan/period, coupon while it covers the plan, overage) and `bill()` (GST). Razorpay: links in the invoice currency, `RAZORPAY_CURRENCY`/`RAZORPAY_FX_INR_PER_USD` no longer used. New routes: `GET|PUT /billing/profile`, `POST /billing/quote`, `GET|POST /platform/coupons`, `PATCH /platform/coupons/:id`, `POST|DELETE /platform/workspaces/:id/coupon`; `PUT /platform/billing-settings` takes the tax fields; `PATCH /platform/workspaces/:id` takes `customPrice` (was `customPriceUsd`). Admin MRR is per currency.
- **Web:** Billing page — prices in the workspace currency, Monthly / Yearly switch with "save up to N%", a checkout dialog with the exact charge (discount code, GST, total), a Billing details card (India → state + optional GSTIN), coupon and period-switch notes on the plan card. Invoice page — tax invoice layout (seller/buyer, GSTINs, taxable value, CGST/SGST/IGST, total in its currency). Admin — Plans & pricing gets rupee and yearly prices and a Tax & invoicing card; new **Coupons** page; workspace Billing tab shows currency, period, coupon, billing details and can give/remove a code; Billing and Overview show MRR in USD and INR separately.
- **Known naming debt:** invoice line and summary amounts keep their `*Usd` field names (`amountUsd`, `totalUsd`, `overageUsd`) although they are in the invoice's currency; documented on the types.
- **Checks:** shared + backend + web `tsc` clean; boundaries OK; new `billing-phase2.spec.ts` **8/8**; billing, razorpay, plans-pricing, phase11/12/13, assistant, workspace-purge, launch, g6-schema-lint — **78/78** in one run. **Not done yet:** browser check at 1920/390 px; SAC code on tax invoices (needs the owner's tax adviser); legal review of GST wording; restart the dev backends (Prisma client + renamed columns).

### 2026-11-29 — Plans & pricing, Phase 3: invoice actions, account credit, revenue & profit, staff notes (FR-BIL-13/14, FR-PLAT-07) ✅
- **Migration `0037_billing_ops_revenue_notes`:** `subscriptions.credit_balance`; invoices + `credit_applied`, `refunded_total`, `staff_note`, status `refunded`; new `credit_notes` (+ `credit_note_number_seq`, kept by the 30-day purge like invoices); `billing_settings.reporting_inr_per_usd`; `workspaces.staff_tags`; new `workspace_notes`. Dev DB: applied with `db execute`.
- **Backend:** account credit comes off after GST in every checkout quote, the renewal and the Billing preview (invoice `total` = what was due; `credit_applied` kept). New staff actions in BillingService: mark paid, void (credit used goes back), credit note (refund or credit, GST split by `creditSplit()`), goodwill credit. Platform admin: notes (support can write), tags (super admin), resend invoice e-mail, `GET /platform/revenue` and `/platform/profit`.
- **Web:** new **Admin → Revenue** (MRR, net collected per month per currency with a chart, new vs lapsed, profit per customer least-profitable first); workspace page: tags in the header, Staff notes on Overview, invoice row actions (Mark paid, Void, Refund, Credit, Resend), Account credit box and Credit notes list; workspace list: tag chips + tag filter; Plans & pricing → Tax: reporting rate. Customer side: credit balance on the plan card; invoice page shows credit used and its credit notes; "Refunded" status.
- **Checks:** shared + backend + web `tsc` clean; boundaries OK; new `billing-phase3.spec.ts` **7/7**; billing-related suites **78/78**. **Not done yet:** browser check at 1920/390 px; real refunds through the Razorpay refunds API (today a refund is recorded and the money is returned in Razorpay or by bank); restart the dev backends.

### 2026-11-29 — Real refunds through Razorpay (FR-BIL-13 extended) ✅
- **Migration `0038_razorpay_refunds`:** credit notes + `refund_method` (provider | manual), `refund_status` (requested → pending / processed, or failed), `provider_refund_id` (unique), `refund_error`, `refunded_at`; earlier refunds back-filled as manual + processed. Dev DB: applied with `db execute`.
- **Flow:** a refund on an invoice paid through the provider (Razorpay `pay_…`, simulated `sim_ch_…`) defaults to the provider. The credit note is recorded first as "requested" (row-locked, so two clicks can never refund more than was paid), then `POST /v1/payments/{id}/refund {amount in paise, speed: normal, receipt: CN number}`. Accepted → refund id + pending/processed; refused → note marked failed with Razorpay's reason, invoice amount restored, the admin sees the message (409). Webhooks `refund.processed` settle the note; `refund.failed` reverses it once, raises the new platform alert `refund_failed` and is audited. Bank-paid invoices can only be refunded "manual" (record only).
- **Web:** Refund dialog asks how the money goes back (through the provider / already returned by bank); credit notes show status (Sending, Pending, Processed, Failed), the Razorpay refund id and any error; the customer's invoice says "refund on its way (usually 5–7 working days)" until processed. Runbook §6.10 gained "Refund failed".
- **Checks:** shared + backend + web `tsc` clean; boundaries OK; razorpay spec +1 (refunds API against the local fake, processed / failed webhooks, refusal, duplicate delivery), phase3 spec +1 (simulated provider, refusal, manual); billing-related suites **101/101**. **Owner to do:** in the Razorpay dashboard, subscribe the webhook to `refund.processed` and `refund.failed`.

### 2026-11-29: Browser check of the billing pages (1920 and 390 px)
- Checked with Playwright against the dev stack (simulated card checkout, India buyer): customer Billing (monthly/yearly), tax invoice, admin Plans & pricing, Coupons, Revenue, Billing, and the workspace Billing tab with the refund dialog. No console errors, no 5xx responses, no sideways scroll at 390 px.
- Fixed: admin money columns mixed "$249" with "$0.00" (the admin dollar formatter dropped cents from $100 up). Revenue, Billing, Plans and the workspace page now always show cents.
- Fixed: the Account credit form's Amount and Reason fields were misaligned; the hint is now the placeholder.

### 2026-12-06: Settings → Appearance (theme customisation, phases 1–6)
- **Backend:** migration `0044_appearance_prefs` adds `users.appearance` (JSONB, default `{}`). `PATCH /me` accepts a partial `appearance` (`AppearancePrefs` in `@cf/shared`: light palette, dark palette, glass, sidebarPinned, font, scale). Partial updates merge onto the stored value and are audited; `/me` fills defaults for missing keys. `themePref: system` is back (Light / Dark / System).
- **Tokens:** `globals.css` now holds 6 palettes (CreatorFlow default, Studio, Canopy, Current, Hearth, Orchid), each with a light and a dark variant. They are chosen by `data-palette`; `data-glass`, `data-font` and `data-scale` sit on `<html>`. Every appearance rule also requires `data-theme`, so public review pages that clear it stay neutral. `scripts/check-palettes.mjs` checks WCAG contrast; all 12 variants pass. Tailwind type sizes are now rem, so UI scale (90/100/110/125%) resizes text and spacing. Inter is added as an optional font (next/font).
- **Web:** `lib/theme.ts` has `applyAppearance` and a boot script that applies everything before first paint. System mode follows live OS changes. New `components/appearance-settings.tsx` (segmented theme control, glass and pin switches, palette grids per mode, font, scale, Reset to default): changes apply instantly, save in the background and roll back on error. The header theme button cycles Light → Dark → System. "Don't collapse the sidebar" disables Ctrl+B and drag-to-rail.
- **Checks:** shared + backend + web `tsc` clean; web production build OK; palette contrast OK; 0044 applied to the dev DB; backend phase1 spec **28/28**; `node e2e/appearance.mjs` **9/9** (every palette in light and dark, glass, pin, font, scale, reload persistence, live System switch, header cycle, keyboard, reset). Fixed during the browser check: palette names were cut to one letter in the six-column grid; the grid now fits as many columns as the card allows.

### 2026-12-14: Verify / invite emails not arriving
- **Cause:** root `.env` had `EMAIL_PROVIDER=simulated` (changed on 2026-12-04; `.env.real-backup` still had `smtp`). Every message since then was only recorded in the outbox (Ops → Messages, status `simulated`), including two `auth.verify_email` sends on 2026-12-13. Nothing was delivered.
- **Fix:** `.env` is back to `EMAIL_PROVIDER=smtp` (Gmail). A login-only SMTP check (`verify()`, no mail sent) passed. Tests stay locked to simulated by `test/setup-env.ts`. The backend must be restarted to pick up the change, because config is read at startup.

### 2026-12-14: Dialogs trapped inside glass cards
- **Bug:** with Glass on, the "Client review link" dialog opened inside the Videos card: the grey backdrop covered only the card, the panel was clipped (no title bar), and the card's heading showed through. Cause: `globals.css` gives every `.bg-surface` a `backdrop-filter` in glass mode, and a backdrop-filter makes the element the containing block for `position: fixed` children. The shared `Dialog` rendered inline, so it filled the card instead of the viewport.
- **Fix:** `components/dialog.tsx` now renders through `createPortal(…, document.body)`. This fixes every `Dialog` opened from inside a card. `ConfirmHost` is mounted in the root providers, and the other full-screen overlays (style lightbox, media drop target) are at page level, so they were not affected. Web `tsc` clean.

### 2026-12-24: Notification popover see-through in glass mode
- **Bug:** with Glass on, the bell's Alerts popover was 68% opaque, so the page behind it (docs text, the "On this page" list) showed through the alert card. Its blur did not help either, because the popover sits inside the top bar, which has its own backdrop-filter.
- **Fix:** new class `.bg-surface-solid` in `app/globals.css` (`background-color: var(--surface-base)`, opaque in every mode; plain CSS rather than a Tailwind colour so a running `next dev` picks it up without a restart). Floating layers now use `bg-surface-solid` instead of `bg-surface`: the alerts popover and alert toasts (`components/ops.tsx`), workspace and account menus (`shell.tsx`), the quick-find list (`app/(app)/layout.tsx`), the confirm dialog, and the chart, run, video and social tooltips. Cards and panels keep the glass look. The same change is applied in the `creatorflow-video`, `creatorflow-video-demo` and `creatorflow-story` copies.

### 2026-12-26: New story page fills the width
- **Issue:** `/stories/new` sat in a centred `max-w-4xl` column, leaving wide empty margins on desktop.
- **Change:** `app/(app)/stories/new/page.tsx` is now a two-column grid on `xl` screens (`minmax(0,1fr) 360px`). The left column holds the form (idea, client/genre/language, picture style, length and narrator). The right column is a sticky "Your story" panel: style swatch, idea preview, chosen details, a chapter strip (~minutes · 16:9), "What happens next" and the "Write the story" button. Below `xl` the panel stacks under the form; at 390 px there is no horizontal overflow. Committed on dev (`34d7e72`) and cherry-picked to `feature/next-features` (`48f11aa`). Web `tsc` clean.
