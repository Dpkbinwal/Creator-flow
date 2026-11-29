# 17 · Requirements Traceability Matrix

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Traceability: BR → PR → FR/NFR → tests |
| Version | 1.0 |
| Date | 2026-11-25 |
| Owner | QA Lead, with the Product Owner |
| Related | [01-BRD](01-BRD.md) · [02-PRD](02-PRD.md) · [03-FRD](03-FRD.md) · [04-NFRD](04-NFRD.md) · [12-Test-Strategy](12-Test-Strategy.md) |

---

## How to read this matrix

**Every requirement has at least one test.** Two kinds of tests are referenced.

- **`AT-<FR id>`** is the automated **acceptance test** for that requirement. It is written directly from the FR's acceptance criteria in [03-FRD](03-FRD.md). There is one per FR, at API or E2E level. Example: `AT-FR-PUB-03`.
- **`TC-*`, `CH-*` and `E2E-*`** are the named cases in [12-Test-Strategy](12-Test-Strategy.md). They cover cross-cutting behaviour such as concurrency, chaos and full journeys.

When a requirement changes, update the following in the same change:

1. the FR or NFR version;
2. this matrix;
3. the test that covers it.

## 1. Business requirements → product features

| BR | Objective | Product features (PR) |
|---|---|---|
| BR-01 | 5× output per editor | PR-02, PR-03, PR-04, PR-05, PR-06, PR-07, PR-08, PR-11 |
| BR-02 | ≤ 30 min hands-on per video | PR-02, PR-08, PR-09, PR-11, PR-12 |
| BR-03 | AI cost near zero | PR-08, PR-09, PR-17, PR-18 |
| BR-04 | Faster, clearer approvals | PR-13 |
| BR-05 | Reliable publishing, zero duplicates | PR-14, PR-15, PR-22 |
| BR-06 | Cost and performance visibility | PR-01, PR-16, PR-18 |
| BR-07 | Protect brands and accounts | PR-13, PR-14, PR-20, PR-22 |
| BR-08 | SaaS-ready architecture | PR-20, PR-23 (later), NFR-SCL-04 |
| BR-09 | Flexible quality levels | PR-08, PR-09, PR-10 |
| BR-10 | No vendor lock-in | PR-17 |

## 2. Product features → functional requirements

| PR | Feature | Functional requirements |
|---|---|---|
| PR-01 | Dashboard | FR-ORC-07, FR-ANL-02, FR-BUD-03 |
| PR-02 | Automation Studio | FR-ORC-01 … FR-ORC-11 |
| PR-03 | Niche Discovery | FR-NIC-01, FR-NIC-02, FR-NIC-03 |
| PR-04 | Content Research | FR-RES-01, FR-RES-02, FR-RES-03 |
| PR-05 | Script Studio | FR-SCR-01 … FR-SCR-04 |
| PR-06 | Storyboard Studio | FR-SB-01, FR-SB-02, FR-SB-03 |
| PR-07 | Voice Studio | FR-VO-01, FR-VO-02, FR-VO-03 |
| PR-08 | Video: Cheap mode | FR-VID-01, FR-VID-02, FR-VID-04, FR-VID-05 |
| PR-09 | Video: Motion mode | FR-VID-01, FR-MOT-01 … FR-MOT-08 |
| PR-10 | Video: Premium mode | FR-VID-01, FR-VID-03, FR-VID-04 |
| PR-11 | Auto edit and render | FR-REN-01 … FR-REN-04 |
| PR-12 | Quality Control | FR-QC-01, FR-QC-02 |
| PR-13 | Client Approval portal | FR-AUTH-04, FR-APR-01 … FR-APR-07 |
| PR-14 | Publishing | FR-PUB-01 … FR-PUB-09 |
| PR-15 | Content Calendar | FR-CAL-01, FR-CAL-02 |
| PR-16 | Analytics | FR-ANL-01, FR-ANL-02, FR-ANL-03 |
| PR-17 | AI Model Settings | FR-AI-01 … FR-AI-07 |
| PR-18 | Budgets and cost | FR-BUD-01 … FR-BUD-04 |
| PR-19 | Media Library | FR-MED-01, FR-MED-02, FR-MED-03 |
| PR-20 | Team and clients | FR-AUTH-01, FR-AUTH-02, FR-AUTH-03, FR-AUTH-05, FR-WS-01 … FR-WS-04 |
| PR-21 | Settings and appearance | FR-SET-01, FR-SET-02, FR-SET-03 |
| PR-22 | Ops and alerts | FR-NOT-01, FR-NOT-02, FR-OPS-01, FR-OPS-02, FR-OPS-03, FR-AUD-01 |
| PR-23 | Billing and plans | FR-BIL-01 … FR-BIL-14 |
| PR-24 | Competitor tracking | Later: no v1 FR |
| PR-25 | Sign-up and workspaces | FR-TEN-01 … FR-TEN-09, FR-AUTH-02, FR-AUTH-03 |
| PR-26 | Plan enforcement | FR-ENT-01 … FR-ENT-05 |
| PR-27 | Platform Admin Panel | FR-PLAT-01 … FR-PLAT-06, FR-OPS-01, FR-OPS-02 |
| PR-28 | Go-live readiness | FR-GA-01 … FR-GA-06 |

## 3. Functional requirements → tests

| FR | Tests |
|---|---|
| FR-AUTH-01 | AT-FR-AUTH-01 |
| FR-AUTH-02 | AT-FR-AUTH-02, TC-SEC-01 |
| FR-AUTH-03 | AT-FR-AUTH-03 |
| FR-AUTH-04 | AT-FR-AUTH-04, TC-APR-03, TC-APR-04 |
| FR-AUTH-05 | AT-FR-AUTH-05, TC-SEC-03 |
| FR-WS-01 | AT-FR-WS-01 |
| FR-WS-02 | AT-FR-WS-02 |
| FR-WS-03 | AT-FR-WS-03 |
| FR-WS-04 | AT-FR-WS-04, TC-AI-06 |
| FR-ORC-01 | AT-FR-ORC-01, TC-ORC-01 |
| FR-ORC-02 | AT-FR-ORC-02, TC-ORC-08 |
| FR-ORC-03 | AT-FR-ORC-03, TC-ORC-02, TC-ORC-06 |
| FR-ORC-04 | AT-FR-ORC-04, TC-ORC-04 |
| FR-ORC-05 | AT-FR-ORC-05, TC-ORC-01, TC-BUD-01 |
| FR-ORC-06 | AT-FR-ORC-06, TC-ORC-03 |
| FR-ORC-07 | AT-FR-ORC-07 |
| FR-ORC-08 | AT-FR-ORC-08 |
| FR-ORC-09 | AT-FR-ORC-09, TC-ORC-05 |
| FR-ORC-10 | AT-FR-ORC-10, CH-01, CH-02, CH-03, CH-04, CH-05 |
| FR-ORC-11 | AT-FR-ORC-11 |
| FR-NIC-01 | AT-FR-NIC-01 |
| FR-NIC-02 | AT-FR-NIC-02, TC-ORC-01 |
| FR-NIC-03 | AT-FR-NIC-03 |
| FR-RES-01 | AT-FR-RES-01 |
| FR-RES-02 | AT-FR-RES-02, TC-SEC-04 |
| FR-RES-03 | AT-FR-RES-03 |
| FR-SCR-01 | AT-FR-SCR-01 |
| FR-SCR-02 | AT-FR-SCR-02 |
| FR-SCR-03 | AT-FR-SCR-03 |
| FR-SCR-04 | AT-FR-SCR-04 |
| FR-SB-01 | AT-FR-SB-01 |
| FR-SB-02 | AT-FR-SB-02 |
| FR-SB-03 | AT-FR-SB-03 |
| FR-VO-01 | AT-FR-VO-01 |
| FR-VO-02 | AT-FR-VO-02 |
| FR-VO-03 | AT-FR-VO-03 |
| FR-VID-01 | AT-FR-VID-01, E2E-01, E2E-03, E2E-04 |
| FR-VID-02 | AT-FR-VID-02, E2E-01 |
| FR-VID-03 | AT-FR-VID-03, E2E-04 |
| FR-VID-04 | AT-FR-VID-04, E2E-04 |
| FR-VID-05 | AT-FR-VID-05, TC-ORC-03 |
| FR-MOT-01 | AT-FR-MOT-01, TC-MOT-01 |
| FR-MOT-02 | AT-FR-MOT-02 |
| FR-MOT-03 | AT-FR-MOT-03, TC-MOT-03, TC-MOT-04 |
| FR-MOT-04 | AT-FR-MOT-04, TC-MOT-06 |
| FR-MOT-05 | AT-FR-MOT-05, E2E-03 |
| FR-MOT-06 | AT-FR-MOT-06, TC-MOT-01, TC-MOT-02, TC-MOT-07 |
| FR-MOT-07 | AT-FR-MOT-07 |
| FR-MOT-08 | AT-FR-MOT-08, E2E-03 |
| FR-REN-01 | AT-FR-REN-01 |
| FR-REN-02 | AT-FR-REN-02 |
| FR-REN-03 | AT-FR-REN-03, TC-APR-02 |
| FR-REN-04 | AT-FR-REN-04 |
| FR-QC-01 | AT-FR-QC-01 |
| FR-QC-02 | AT-FR-QC-02 |
| FR-MED-01 | AT-FR-MED-01 |
| FR-MED-02 | AT-FR-MED-02 |
| FR-MED-03 | AT-FR-MED-03 |
| FR-APR-01 | AT-FR-APR-01 |
| FR-APR-02 | AT-FR-APR-02, E2E-05 |
| FR-APR-03 | AT-FR-APR-03, E2E-05 |
| FR-APR-04 | AT-FR-APR-04, E2E-05 |
| FR-APR-05 | AT-FR-APR-05, TC-APR-01, TC-APR-02 |
| FR-APR-06 | AT-FR-APR-06 |
| FR-APR-07 | AT-FR-APR-07 |
| FR-PUB-01 | AT-FR-PUB-01 |
| FR-PUB-02 | AT-FR-PUB-02 |
| FR-PUB-03 | AT-FR-PUB-03, TC-PUB-01, TC-PUB-06 |
| FR-PUB-04 | AT-FR-PUB-04, CH-12 |
| FR-PUB-05 | AT-FR-PUB-05, TC-PUB-02, E2E-06 |
| FR-PUB-06 | AT-FR-PUB-06, TC-PUB-04, CH-09 |
| FR-PUB-07 | AT-FR-PUB-07, TC-PUB-03 |
| FR-PUB-08 | AT-FR-PUB-08, TC-PUB-05 |
| FR-PUB-09 | AT-FR-PUB-09 |
| FR-CAL-01 | AT-FR-CAL-01 |
| FR-CAL-02 | AT-FR-CAL-02 |
| FR-ANL-01 | AT-FR-ANL-01 |
| FR-ANL-02 | AT-FR-ANL-02 |
| FR-ANL-03 | AT-FR-ANL-03 |
| FR-AI-01 | AT-FR-AI-01, TC-AI-01 |
| FR-AI-02 | AT-FR-AI-02, E2E-01, E2E-02 |
| FR-AI-03 | AT-FR-AI-03, TC-AI-01 … TC-AI-06 |
| FR-AI-04 | AT-FR-AI-04, TC-AI-02, TC-AI-03, CH-07, CH-10 |
| FR-AI-05 | AT-FR-AI-05, TC-AI-04 |
| FR-AI-06 | AT-FR-AI-06, TC-AI-07, TC-SEC-02 |
| FR-AI-07 | AT-FR-AI-07 |
| FR-BUD-01 | AT-FR-BUD-01, TC-BUD-04 |
| FR-BUD-02 | AT-FR-BUD-02, TC-BUD-01, TC-BUD-02, CH-08 |
| FR-BUD-03 | AT-FR-BUD-03, TC-ORC-07 |
| FR-BUD-04 | AT-FR-BUD-04 |
| FR-NOT-01 | AT-FR-NOT-01 |
| FR-NOT-02 | AT-FR-NOT-02, CH-13 |
| FR-SET-01 | AT-FR-SET-01, E2E-07 |
| FR-SET-02 | AT-FR-SET-02 |
| FR-SET-03 | AT-FR-SET-03 |
| FR-OPS-01 | AT-FR-OPS-01 |
| FR-OPS-02 | AT-FR-OPS-02, TC-SEC-01 |
| FR-OPS-03 | AT-FR-OPS-03, CH-06 |
| FR-AUD-01 | AT-FR-AUD-01 |
| FR-TEN-01 | `phase10-tenancy.spec.ts` "creates the user, a workspace they own and signs them in, unverified"; "rejects a duplicate email and a short password" |
| FR-TEN-02 | `phase10-tenancy.spec.ts` "blocks starting runs until the email is verified, then allows it"; "never stores the verification token in the outbox" |
| FR-TEN-03 | `phase10-tenancy.spec.ts` "answers the same for unknown emails and resets with a single-use link that signs out other devices" |
| FR-TEN-04 | `phase10-tenancy.spec.ts` "switching rotates the CSRF token and scopes every request to the new workspace (404 across)"; "a user can create another workspace and lands in it as owner" |
| FR-TEN-05 | `phase10-tenancy.spec.ts` "an existing account accepts an invite to a second workspace with its password"; browser `e2e/billing.mjs` (editor via invite link) |
| FR-TEN-06 | `phase10-tenancy.spec.ts` "owner passes admin routes; admins cannot touch owners; ownership moves by transfer; the last owner stays" |
| FR-TEN-08 | `phase13-lifecycle.spec.ts` "follows real data, completes when the required steps are done, and admins can hide it"; browser `e2e/onboarding.mjs` |
| FR-TEN-09 | `phase13-lifecycle.spec.ts`: welcome, first-run nudge, trial ending, payment reminders (days 0/3/6), weekly digest + opt-out; `e2e/onboarding.mjs` (digest preview) |
| FR-TEN-07 | `phase10-tenancy.spec.ts` "a suspended workspace answers WORKSPACE_SUSPENDED but /me still works; reactivation restores access" |
| FR-BIL-01 | `billing.spec.ts` "the first read starts a 14-day Agency trial; editors cannot see billing"; `e2e/billing.mjs` |
| FR-BIL-02 | `billing.spec.ts` "a declined card or Cancel changes nothing; a checkout link works once"; "paying for Starter during the trial…" |
| FR-BIL-03 | `billing.spec.ts` "upgrading Starter → Agency charges the price difference for the time left in the period"; "cancel at period end…" |
| FR-BIL-04 | `billing.spec.ts` "a downgrade waits for the renewal; renewal bills the next period + overage, exactly once"; "several missed periods are caught up after downtime" |
| FR-BIL-05 | `billing.spec.ts` "a declined renewal → past due + Payment failed alert; a new card pays it and resolves the alert"; "a trial that ends without a card…" |
| FR-BIL-06 | `billing.spec.ts` (invoice view, isolation); `e2e/billing.mjs` (invoice page) |
| FR-BIL-07 | `billing.spec.ts` "per-client AI cost reconciles with ai_usage, with markup and CSV" |
| FR-BIL-08 | `razorpay.spec.ts` (5): signature test vector, payment link in INR, tampered vs valid return applied once, webhook once with bad signature and wrong amount refused, renewal paid by link |
| FR-BIL-09 | `plans-pricing.spec.ts` (7): tenants 403; Free/$0/hidden-trial-plan refused; new price at renewal + audit; grandfathered keeps price; negotiated price wins, survives renewal, shown on Billing; hidden plan refused at checkout; trial settings + reset to defaults |
| FR-BIL-10 | `billing-phase2.spec.ts`: profile checks (state, GSTIN format and state, no GSTIN abroad); IGST vs CGST + SGST, none in USD; tax invoice parties; currency locked while paying. `razorpay.spec.ts`: INR link with GST, no FX |
| FR-BIL-11 | `billing-phase2.spec.ts`: yearly checkout (12 months, yearly price), other period at checkout refused, switch to monthly at renewal |
| FR-BIL-12 | `billing-phase2.spec.ts`: staff-only CRUD, validation, unique codes; 20% for 2 charges then full price; once per workspace; no codes on upgrades; expired / off / used-up refused; staff-given fixed INR code; 100% off without payment |
| FR-BIL-13 | `billing-phase3.spec.ts`: mark paid clears past due (tenant 403, reference required), void ends past due, refunds with GST share / cap / full refund, credit note → account credit used by the renewal, goodwill credit never below zero, resend to billing e-mail or owners |
| FR-BIL-14 | `billing-phase3.spec.ts`: revenue by month per currency, new paying; profit per customer, INR converted only with the reporting rate |
| FR-PLAT-07 | `billing-phase3.spec.ts`: support writes and pins notes, others cannot delete, tags super admin only and validated, list filter by tag, tenant 403 |
| FR-ENT-01 | `phase11-entitlements.spec.ts`: videos, clients, social accounts, seats; "work already running is never stopped when the limit is reached" |
| FR-ENT-02 | `phase11-entitlements.spec.ts` "videos: the 4th project on Free is refused; re-running a counted project is fine; overrides lift it"; `phase12-platform.spec.ts` "changes plan and limit overrides (validated)…" |
| FR-ENT-03 | `phase11-entitlements.spec.ts` "past due: new runs keep working during the 7-day grace, then are refused (resource past_due)" |
| FR-ENT-04 | `phase11-entitlements.spec.ts` "with a cap of 1, a second run waits until the first finishes; another workspace is not delayed" |
| FR-ENT-05 | `billing.spec.ts` "plan-limit alert once at 80% of the plan videos" |
| FR-PLAT-01 | `phase12-platform.spec.ts` "overview, workspace list/search/detail, users, runs, usage, billing and audit answer with real data"; "workspace owners and editors get 403 on every platform route…"; "support staff can read but not change anything" |
| FR-PLAT-02 | `phase12-platform.spec.ts` "creates a customer: workspace + plan + owner invite; the owner accepts and owns it"; "suspends (sessions end, WORKSPACE_SUSPENDED) and reactivates" |
| FR-PLAT-03 | `phase12-platform.spec.ts` "bans and unbans a user (signed out everywhere); never yourself or the last super admin" |
| FR-PLAT-04 | `phase12-platform.spec.ts` "is read-only, time-boxed, visible in the customer audit log, and ends back in the admin session" |
| FR-PLAT-05 | `phase12-platform.spec.ts` "matches the RFC test vectors and accepts ±1 step"; "once TOTP is on, every new session must enter a code before platform routes open" |
| FR-PLAT-06 | `workspace-purge.spec.ts` (2 tests) |
| FR-GA-01 | `launch.spec.ts` "manual sign-off needs a note, a waiver a reason; automatic items cannot be signed; every change is audited"; `e2e/launch.mjs` |
| FR-GA-02 | `launch.spec.ts` "the go-live decision is refused while required items block, naming them; nothing to withdraw" |
| FR-GA-03 | `launch.spec.ts` "needs a finished video; one answer per person (replaced on re-answer); errors need a description; summary on /launch"; `e2e/launch.mjs` |
| FR-GA-04 | `launch.spec.ts` "NFR-CMP-04: posts carry the AI-content label by default and it can be turned off before publishing"; `e2e/launch.mjs` (Publish toggle) |
| FR-GA-05 | `launch.spec.ts` "Meta's data deletion callback: verified request → the person's accounts lose their tokens; status by code"; `e2e/launch.mjs` (public pages) |
| FR-GA-06 | `launch.spec.ts` "the production guard lists what would stop a production start; the version endpoint says what is running"; backend image smoke test (refused to start, 5 problems listed) |

### 3.x Multi-video projects (FR-MV, docs/23)

| FR | Tests |
|---|---|
| FR-MV-01 | `multi-video-p2.spec.ts` "script versions are numbered per video…", "two videos of one project run side by side…"; `e2e/videos.mjs` |
| FR-MV-02 | `multi-video-p2.spec.ts` "a new project has Video #1 that follows the project…" |
| FR-MV-03 | `multi-video-p2.spec.ts` "ideas are a project backlog…"; `multi-video-p5.spec.ts` "ideas backlog…" |
| FR-MV-04 | `multi-video-p4.spec.ts` "one video per slot in the lead time…"; `multi-video-p1.spec.ts` slot maths (timezones, DST); `multi-video-p6.spec.ts` "planner at scale"; `e2e/schedule.mjs` |
| FR-MV-05 | `multi-video-p4.spec.ts` "schedule API … daily cap from the plan", "the client's daily cap…"; `multi-video-p1.spec.ts` body rules |
| FR-MV-06 | `multi-video-p4.spec.ts` "team approval in the app; auto-approve only on a passed quality check" |
| FR-MV-07 | `multi-video-p4.spec.ts` "missed slot → late…"; `multi-video-p5.spec.ts` "post late keeps the video…" |
| FR-MV-08 | `multi-video-p5.spec.ts` "team creates a link…", "the client approves one video and skips a late one…", "scope…"; `e2e/review-batch.mjs` |
| FR-MV-09 | `multi-video-p5.spec.ts` "client-approval schedules: a daily e-mail…" |
| FR-MV-10 | `multi-video-p4.spec.ts` "three scheduled videos failing in a row pause the schedule" |
| FR-MV-11 | `multi-video-p6.spec.ts` "daily AI budget" |
| FR-MV-12 | `multi-video-p6.spec.ts` "fair YouTube queue" |
| FR-MV-13 | `multi-video-p5.spec.ts` "attention…", "calendar…"; `e2e/review-batch.mjs` (Dashboard, calendar) |
| FR-MV-14 | `multi-video-p2.spec.ts` "two videos in one project are two videos…" |

## 4. Non-functional requirements → verification

| NFR | Verification |
|---|---|
| NFR-PERF-01 | Lighthouse in CI |
| NFR-PERF-02 | k6 load test |
| NFR-PERF-03 | E2E timing test |
| NFR-PERF-04 | E2E-01, E2E-03, E2E-04 benchmarks |
| NFR-PERF-05 | Render benchmark, TC-MOT-01 |
| NFR-PERF-06 | Render benchmark |
| NFR-PERF-07 | k6 + 3 concurrent runs |
| NFR-PERF-08 | k6 + 20 concurrent runs (Phase 9) |
| NFR-REL-01 | CH-01, CH-02, CH-03 |
| NFR-REL-02 | CH-01, TC-ORC-07 |
| NFR-REL-03 | CH-09, TC-PUB-04 |
| NFR-REL-04 | CH-04, CH-05 |
| NFR-REL-05 | CH-06 |
| NFR-REL-06 | CH-07, TC-AI-04 |
| NFR-REL-07 | TC-ORC-09, TC-MOT-05 |
| NFR-REL-08 | Production metric (Ops page) |
| NFR-REL-09 | Production metric; CH-12 |
| NFR-REL-10 | CH-14; deploy drill |
| NFR-AVL-01 | Supervisor restart test |
| NFR-AVL-02 | Uptime monitor (hosted) |
| NFR-AVL-03 | Monthly restore drill |
| NFR-AVL-04 | Monthly restore drill |
| NFR-AVL-05 | CH-07, CH-10 |
| NFR-SCL-01 | Two-replica API test (hosted) |
| NFR-SCL-02 | Config-change test (no deploy) |
| NFR-SCL-03 | Volume seed + query plan review |
| NFR-SCL-04 | Schema lint (every table has `workspace_id`), TC-SEC-03 |
| NFR-SEC-01 | TLS scan (hosted) |
| NFR-SEC-02 | AT-FR-AUTH-01 |
| NFR-SEC-03 | TC-SEC-01, TC-SEC-03 |
| NFR-SEC-04 | TC-SEC-02 |
| NFR-SEC-05 | TC-MOT-03, TC-MOT-05, TC-MOT-06, CH-11 |
| NFR-SEC-06 | Dependency scan in CI |
| NFR-SEC-07 | ZAP baseline + OWASP review |
| NFR-SEC-08 | Port scan + Bull Board auth test |
| NFR-PRV-01 | Data inventory review |
| NFR-PRV-02 | TC-AI-06 |
| NFR-PRV-03 | Retention job tests |
| NFR-PRV-04 | Offboarding export/delete test |
| NFR-PRV-05 | Legal review checklist |
| NFR-OBS-01 | Log schema test |
| NFR-OBS-02 | Trace presence test |
| NFR-OBS-03 | Metrics endpoint test |
| NFR-OBS-04 | Forced-error → Sentry test |
| NFR-OBS-05 | CH-13 + alert timing test |
| NFR-MNT-01 | Boundary lint in CI |
| NFR-MNT-02 | Coverage gate in CI |
| NFR-MNT-03 | `tsc --strict` in CI |
| NFR-MNT-04 | Add-provider exercise (fake adapter) |
| NFR-MNT-05 | OpenAPI generation in CI; ADR review |
| NFR-MNT-06 | Fresh-machine setup test |
| NFR-UX-01 | axe-core in E2E, manual keyboard pass |
| NFR-UX-02 | E2E-07 |
| NFR-UX-03 | Playwright at 360 / 768 / 1280 / 1920 px |
| NFR-UX-04 | Cross-browser E2E (Chromium, WebKit, Firefox) |
| NFR-UX-05 | Error-state review per screen ([18-UX-Spec](18-UX-Spec.md) §3) |
| NFR-UX-06 | Copy review |
| NFR-COST-01 | E2E cost reports per mode |
| NFR-COST-02 | Monthly cost report |
| NFR-COST-03 | CH-08, TC-BUD-02 |
| NFR-CMP-01 | Platform review checklist |
| NFR-CMP-02 | Approval letters / emails on file |
| NFR-CMP-03 | Licence field audit |
| NFR-CMP-04 | Publish-form disclosure test |
| NFR-PRT-01 | Windows + Linux CI runners |
| NFR-PRT-02 | Storage integration test against MinIO and R2 |

## 5. Coverage summary

| Set | Count | With ≥ 1 test |
|---|---|---|
| Business requirements (BR) | 10 | 10 (via PR → FR) |
| Product features (PR), v1 + v1 SaaS | 27 | 27 |
| Functional requirements (FR) | 132 | 132 |
| Non-functional requirements (NFR) | 66 | 66 |
