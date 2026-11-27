# 12 · Test Strategy and QA Plan

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Test strategy, chaos catalogue, UAT plan |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline |
| Owner | QA Lead, with the Tech Lead |
| Related | [03-FRD](03-FRD.md) · [04-NFRD](04-NFRD.md) · [17-Traceability-Matrix](17-Traceability-Matrix.md) |

---

## 1. Objectives

- Prove every FR and NFR with at least one test, as mapped in [17-Traceability-Matrix](17-Traceability-Matrix.md).
- Prove the **reliability promises**: no lost work, no duplicate outputs or charges, no duplicate posts, and the budget is never exceeded.
- Keep tests fast and deterministic. Real AI and social APIs run in a separate, opt-in suite.

## 2. Test levels

| Level | Scope | Tools | Runs |
|---|---|---|---|
| Unit | Pure logic: state machine, router, error classes, cost estimates, validators | Vitest | Every commit |
| Integration | Module + real Postgres + Redis (Testcontainers); outbox, conditional updates, BullMQ flows | Vitest + Testcontainers | Every PR |
| Contract | Provider adapters against recorded responses (success, 429, 5xx, auth, bad output); social API fakes | Vitest + nock / fake servers | Every PR |
| API | Endpoint behaviour, RBAC matrix, error codes | Supertest | Every PR |
| E2E (UI) | Main journeys in a browser, both themes | Playwright | Nightly + pre-release |
| Chaos / fault-injection | Kill processes, drop dependencies, fake failures | Scripted (Node + Docker CLI) | Nightly + pre-release |
| Performance | API latency, concurrent runs, render time | k6, render benchmark | Weekly + pre-release |
| Security | RBAC, dependency scan, ZAP baseline, prompt injection, Motion sandbox | ZAP, npm audit, custom | PR (subset) + pre-release |
| Accessibility | WCAG 2.2 AA checks | axe-core in Playwright | Nightly |
| Real-provider smoke (opt-in) | One call per enabled provider; one private YouTube upload; one IG test post | Scripted | Before each release |

## 3. Key test cases

### 3.1 Orchestration (TC-ORC)

| ID | Case | Expected |
|---|---|---|
| TC-ORC-01 | Full run in Cheap mode with fakes | All 13 steps succeed; gates wait correctly |
| TC-ORC-02 | Concurrent Pause and step-finish | Exactly one transition wins; no lost update |
| TC-ORC-03 | Retry one failed scene | Only that scene reruns; other outputs reused |
| TC-ORC-04 | Regenerate a step | New version created; old version kept |
| TC-ORC-05 | Start a second run on the same project | `409 RUN_ALREADY_ACTIVE` |
| TC-ORC-06 | Stop during a render | Child processes killed ≤ 10 s; steps cancelled |
| TC-ORC-07 | Duplicate job delivery (same `jobId`) | One execution; one `ai_usage` row |
| TC-ORC-08 | Turn Publish on in the Custom template | Approval forced on |
| TC-ORC-09 | Step exceeds its timeout | Watchdog kills it; classified `TransientError`; retried |
| TC-ORC-10 | Outbox row relayed twice | One BullMQ job |

### 3.2 AI gateway (TC-AI)

| ID | Case | Expected |
|---|---|---|
| TC-AI-01 | Hybrid, local engine up | Local provider chosen |
| TC-AI-02 | Hybrid, local engine down | Cloud free provider chosen; event logged |
| TC-AI-03 | All failing free providers, paid not allowed | `waiting_gate('no_provider')`; alert; **no paid call** |
| TC-AI-04 | 5 failures in 2 min | Circuit opens; provider skipped; half-open probe after cooldown |
| TC-AI-05 | Quota exhausted | Provider skipped until reset |
| TC-AI-06 | Project "no free tiers" | Free providers never chosen |
| TC-AI-07 | Key test endpoint | Returns `ok` or an error class; key never in the response |

### 3.3 Budget (TC-BUD)

| ID | Case | Expected |
|---|---|---|
| TC-BUD-01 | Reservation exceeds the cap | Step `waiting_gate('budget_reached')`; no provider call |
| TC-BUD-02 | Parallel reservations near the cap | Row lock prevents overshoot |
| TC-BUD-03 | Stale reservation | Released by the reconciler |
| TC-BUD-04 | 80% / 100% thresholds | One alert each |

### 3.4 Motion (TC-MOT)

| ID | Case | Expected |
|---|---|---|
| TC-MOT-01 | Valid HTML | Passes the contract; MP4 at 1080×1920, 30 fps |
| TC-MOT-02 | Determinism | Two renders → identical frame hashes |
| TC-MOT-03 | HTML makes a network request | Blocked and recorded; repair attempt |
| TC-MOT-04 | Missing `__cf` | Contract failure → repair → `failed_final` if still bad |
| TC-MOT-05 | Infinite loop | Timeout kill; clear error |
| TC-MOT-06 | Preview sandbox | Cannot read app cookies or `localStorage` (separate origin) |
| TC-MOT-07 | Render crash at frame 400 | Resumes from the checkpoint at segment 300 |

### 3.5 Approval and publishing (TC-APR, TC-PUB)

| ID | Case | Expected |
|---|---|---|
| TC-APR-01 | Approve v3 | Status approved, bound to the v3 hash |
| TC-APR-02 | Re-render to v4 after approval | v3 approval → void; v4 pending |
| TC-APR-03 | Expired or revoked link | 401 `REVIEW_LINK_INVALID` |
| TC-APR-04 | Token for v3 used to read v2 | 404 |
| TC-PUB-01 | Create a post for an unapproved version | 409 `APPROVAL_REQUIRED` |
| TC-PUB-02 | Status flow | Published only after the platform ID is returned |
| TC-PUB-03 | IG daily limit reached | Post held with a reason and the next slot |
| TC-PUB-04 | Retry after a timeout where the platform did receive the post | Reconciled; one post |
| TC-PUB-05 | OAuth refresh fails | Account `needs_reconnect`; others unaffected |
| TC-PUB-06 | Hash mismatch at upload time | Upload aborted; `APPROVAL_REQUIRED` |

### 3.6 Security (TC-SEC)

| ID | Case | Expected |
|---|---|---|
| TC-SEC-01 | RBAC matrix across all routes | Every forbidden combination → 403 / 404 |
| TC-SEC-02 | Secrets never in responses or logs | Grep of the response and log corpus finds none |
| TC-SEC-03 | Cross-workspace ID access | 404 |
| TC-SEC-04 | Prompt injection in research text | Instruction ignored; output follows the schema |
| TC-SEC-05 | CSRF missing | 403 |

## 4. Chaos catalogue

These scenarios run against the full Docker Compose stack, with fake providers and fake platforms.

| ID | Fault injected | Expected result | NFR |
|---|---|---|---|
| CH-01 | `kill -9` worker mid-scene (image step) | BullMQ stalled detection re-runs; only unfinished scenes rerun; no duplicate assets or charges | NFR-REL-01/02 |
| CH-02 | Kill the API during a run | Run continues in the worker; UI reconnects and shows the correct state | NFR-REL-01 |
| CH-03 | Pause the worker container (simulates laptop sleep) for 3 min, then resume | Jobs resume or are re-run; no duplicates | NFR-REL-01 |
| CH-04 | Restart Redis during a run | AOF restore; run completes | NFR-REL-04 |
| CH-05 | `FLUSHALL` Redis during a run | Reconciler rebuilds the queues ≤ 2 min; run completes | NFR-REL-04 |
| CH-06 | Restart Postgres during a run | Workers back off and reconnect; nothing lost | NFR-REL-05 |
| CH-07 | Fake provider: repeated 429 / 500 | Backoff → breaker opens → fallback; no paid fallback when disallowed | NFR-REL-06 |
| CH-08 | Budget set just below the run cost | Budget reached; spend ≤ cap | NFR-COST-03 |
| CH-09 | Crash the publish worker right after the fake platform accepts | Reconciled to published; the fake platform shows **one** post | NFR-REL-03 |
| CH-10 | Stop ComfyUI during a local image job | Hybrid → cloud; All Local → waits + alert | NFR-AVL-05 |
| CH-11 | Motion HTML infinite loop / network call | Killed / blocked; repair; clear failure | NFR-SEC-05 |
| CH-12 | System off across a scheduled slot | Publishes inside the grace window, or asks | NFR-REL-09 |
| CH-13 | Disk fills to 95% | New renders refused; temp purged; alert | NFR-OBS-05 |
| CH-14 | Deploy a new version mid-run (schema_version +1) | In-flight jobs finish on compatible processors | NFR-REL-10 |

## 5. End-to-end scenarios (E2E)

| ID | Journey | Pass criteria |
|---|---|---|
| E2E-01 | All Local, Cheap mode | MP4 produced; AI cost $0 |
| E2E-02 | All Cloud (local engines stopped) | Completes on cloud; costs logged |
| E2E-03 | Motion mode | Preview works; HTML opens in a browser; MP4 1080×1920 at 30 fps; voice in sync; deterministic |
| E2E-04 | Premium mode | Clips generated; cost matches the provider dashboard ±5% |
| E2E-05 | Client review on a phone | Comment at a timestamp; request changes; approve the new version |
| E2E-06 | Publish to a private YouTube upload + IG test account | Published only with a platform ID; links open |
| E2E-07 | Theme switch on every screen | No contrast failures (axe) in light or dark |

## 6. Entry and exit criteria

**Entry (per release candidate):**
- All unit, integration and contract tests are green.
- The build is deployed to the staging stack.

**Exit (Beta / GA):**
- 100% of Must-priority FRs pass.
- All chaos tests CH-01 to CH-14 pass.
- No open **S1/S2** defects.
- NFR performance targets are met.
- Security tests pass, with no high or critical vulnerabilities.
- Accessibility has no serious axe violations.
- UAT sign-off.

## 7. Defect severity

| Severity | Definition | Example | Fix target |
|---|---|---|---|
| S1 Critical | Data loss, duplicate post, unapproved publish, budget breach, secret leak | Post published twice | Immediate; blocks release |
| S2 High | Core journey blocked, no workaround | Render always fails in Motion mode | ≤ 2 days; blocks release |
| S3 Medium | Feature impaired, workaround exists | Calendar filter wrong | Next sprint |
| S4 Low | Cosmetic | Misaligned icon in dark mode | Backlog |

## 8. UAT plan

- **Who:**
  - 2 editors, from the agency.
  - 2 pilot client reviewers.
- **Duration:** 2 weeks in Beta.
- **Scope:** journeys J1–J4 from the [02-PRD](02-PRD.md), plus 10 real videos per pilot client (private and test publishing).
- **Feedback:** collected per video through a short form with these questions:
  - Was it usable without edits?
  - How many minutes did it take?
  - Was the approval experience clear?
  - Were there any errors?
- **Sign-off:** by the Product Owner and the Business Owner against the exit criteria in §6.

## 9. Test data and environments

| Environment | Purpose | Data |
|---|---|---|
| Local dev | Developer testing | Seed script (clients, brand kits, templates); fake providers by default |
| CI (GitHub Actions) | Secret scan, boundaries, typecheck, build, full backend suite | Service containers (Postgres 16, Redis 7, RustFS pinned by digest); fake providers only; browser e2e stays local |
| Staging (laptop profile or small VPS) | E2E, chaos, UAT | Seeded + pilot data; real free-tier providers; private/test social accounts |
| Production | Live | Real |
