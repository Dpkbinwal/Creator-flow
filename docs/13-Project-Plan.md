# 13 · Project Plan

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Delivery plan, milestones, RACI |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline. Dates are set at kickoff. |
| Owner | Delivery Lead / PM |
| Related | [01-BRD](01-BRD.md) · [05-POC](05-POC.md) · [12-Test-Strategy](12-Test-Strategy.md) · [14-RAID-Log](14-RAID-Log.md) |

---

## 1. Approach

- **Iterative phases, each ending in something that can be demonstrated.** Reliability is built in from Phase 2 onwards, not added at the end.
- **Work runs in parallel.** Platform approvals (YouTube audit, Meta App Review) start on day 1, because they take weeks and gate GA.
- **Rituals:**
  - two-week sprints;
  - a demo at the end of each phase;
  - a weekly RAID review.

## 2. Team (by role)

| Role | Allocation | Responsibilities |
|---|---|---|
| Product Owner | 50% | Priorities, acceptance, UAT |
| Delivery Lead / PM | 50% | Plan, RAID, stakeholder updates |
| Tech Lead / Solution Architect | 100% | Architecture, orchestration, AI gateway, code reviews |
| Backend engineer | 100% | Modules, queues, publishing, integrations |
| Frontend engineer | 100% | Next.js app, ported screens, review portal |
| Designer (UI/UX) | 30% | Design system, screen states, accessibility |
| QA engineer | 60% from Phase 2 | Test automation, chaos suite, UAT support |

## 3. Phases, deliverables and exit criteria

Durations are in weeks (W) from kickoff, based on the team above.

| Phase | Weeks | Deliverables | Exit criteria |
|---|---|---|---|
| **0. Setup and spikes** | W1–W2 | Repo, CI, Docker Compose; GPU check; POC-2 spikes S1, S2, S3, S6; YouTube audit and Meta App Review **submitted**; provider keys | Spike reports done; go/no-go decision ([05-POC](05-POC.md) §4) |
| **1. Foundation** | W2–W3 | Auth, RBAC, workspaces, clients, projects, brand kits; Prisma schema v1; encrypted secrets; audit log; app shell (light/dark); logging, Sentry, health | Login → create project works; RBAC tests green |
| **2. Orchestration core** | W4–W6 | State machine, outbox + relay, BullMQ queues/flows, stalled settings, reconciler, commands, gates, Socket.IO live status, Bull Board; Automation Studio on real data (fake providers) | CH-01, CH-02, CH-04, CH-05, CH-06 pass; TC-ORC-* green |
| **3. AI gateway** | W6–W7 | Adapter interface; Gemini, Groq, Claude, Cloudflare, Ollama, ComfyUI, Kokoro, whisper.cpp adapters; router + toggle + presets; breakers, limiters, quotas; budgets + reservations; AI Model Settings page | TC-AI-*, TC-BUD-*, CH-07, CH-08, CH-10 pass |
| **4. Content steps** | W7–W9 | Niche (gate), research, script (versions, languages), storyboard, voice + timings | Real run produces a script, storyboard and voice in Hybrid mode |
| **5. Visuals and render** | W9–W12 | Cheap mode; **Motion mode** (contract, preview sandbox, Download HTML/MP4, checks + repair, checkpointed render); Premium adapter; FFmpeg assembly; QC | E2E-01/02/03 pass; TC-MOT-* and CH-11 pass |
| **6. Approval portal** | W12–W13 | Review links, portal (mobile-first), comments, decisions, version binding, approval queue | TC-APR-* pass; E2E-05 |
| **7. Publishing** | W13–W15 | OAuth for 4 platforms, publish attempts with reconciliation, resumable uploads, limits, schedule list, missed-slot policy | TC-PUB-*, CH-09, CH-12 pass; E2E-06 on private/test accounts |
| **8. Analytics** | W15–W16 | Nightly pulls, dashboard charts, cost-vs-performance | FR-ANL-01/02 accepted |
| **9. Hardening and Beta** | W16–W18 | Full chaos suite, performance tests, security review, backups + restore drill, alerts, Ops page, runbooks; **Beta with 2 pilot clients** | All exit criteria in [12-Test-Strategy](12-Test-Strategy.md) §6 |
| **GA** | W19–W20 | UAT sign-off; platform approvals granted (or an accepted workaround); go-live checklist ([15-Operations-Runbook](15-Operations-Runbook.md) §8) | Business Owner sign-off |

```mermaid
gantt
  dateFormat  YYYY-MM-DD
  axisFormat  W%W
  title CreatorFlow AI delivery (relative weeks; set the start date at kickoff)
  section Setup
  Setup and spikes          :p0, 2026-12-01, 14d
  Platform approvals (ext.) :crit, ap, 2026-12-01, 70d
  section Build
  Foundation                :p1, after p0, 10d
  Orchestration core        :p2, after p1, 21d
  AI gateway                :p3, after p2, 10d
  Content steps             :p4, after p3, 14d
  Visuals and render        :p5, after p4, 21d
  Approval portal           :p6, after p5, 10d
  Publishing                :p7, after p6, 14d
  Analytics                 :p8, after p7, 7d
  section Release
  Hardening and Beta        :p9, after p8, 14d
  GA                        :milestone, ga, after p9, 0d
```

The Gantt chart uses an illustrative start date so the chart can render. The real dates are set at kickoff.

## 4. Milestones

| Milestone | When | Evidence |
|---|---|---|
| M0 Spikes done, go/no-go | End W2 | Spike reports |
| M1 Crash-safe pipeline (fake providers) | End W6 | Chaos CH-01 to CH-06 report |
| M2 First real video (Cheap + Motion) | End W12 | MP4s + cost report |
| M3 Client approves in the portal | End W13 | Demo |
| M4 First confirmed publish (private/test) | End W15 | Platform post IDs |
| M5 Beta start | W16 | Pilot onboarding |
| M6 GA | W20 | Sign-off |

## 5. RACI

R = Responsible · A = Accountable · C = Consulted · I = Informed

| Activity | Business Owner | Product Owner | Delivery Lead | Tech Lead | Engineers | Designer | QA |
|---|---|---|---|---|---|---|---|
| Scope and priorities | A | R | C | C | I | C | I |
| BRD / PRD | A | R | C | C | I | C | I |
| FRD / NFRD | I | A | C | R | C | C | C |
| Architecture and ADRs | I | C | I | A/R | C | I | C |
| Build | I | C | A | R | R | C | C |
| UX and design system | I | A | I | C | C | R | C |
| Test strategy and chaos suite | I | C | I | A | C | I | R |
| Platform approvals | A | C | R | R | C | I | I |
| Provider accounts and budgets | A | C | R | C | I | I | I |
| UAT | A | R | C | C | C | C | R |
| Go-live decision | A | R | R | C | I | I | C |
| Operations after GA | I | C | A | R | R | I | C |

## 6. Dependencies and critical path

**Critical path:** Orchestration core → AI gateway → Visuals and render → Approval → Publishing → Hardening.

**External dependencies:**

| Dependency | Needed by | Submitted / status |
|---|---|---|
| YouTube API audit (public uploads) | GA | Submit W1 |
| Meta App Review (IG, FB, Threads publish) | GA | Submit W1 |
| Provider keys (Gemini, Groq, Cloudflare, Anthropic) | W3 | Phase 0 |
| Pilot clients' accounts connected (test/professional) | W13 | Phase 6 |
| Music library and stock API keys | W9 | Phase 4 |

## 7. Communication

| What | Audience | Frequency |
|---|---|---|
| Sprint demo | All stakeholders | Every 2 weeks |
| Status report (progress, RAID, spend) | Business Owner | Weekly |
| RAID review | Delivery Lead, Tech Lead, Product Owner | Weekly |
| Release notes | Team, pilot clients | Each release |

## 8. Change control

1. Changes to scope after baseline go through the Product Owner.
2. An impact note covers time, cost and risk.
3. The Business Owner approves the change.
4. The Product Owner updates the PRD/FRD version and the traceability matrix.
