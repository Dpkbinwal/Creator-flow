# CreatorFlow AI: Project Documentation Pack

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Pack version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline, ready for stakeholder review |
| Owner | Product Owner |
| Prototype (POC-1) | https://claude.ai/artifact/YQeEX55UCPTnaxRQ46Xyw4 |

---

## What CreatorFlow AI is

CreatorFlow AI turns a client brief into an approved, published and measured short-form video for YouTube Shorts, Instagram Reels, Facebook and Threads.

**The pipeline**

1. Niche
2. Ideas
3. Script
4. Voice
5. Visuals
6. Edit
7. Quality check
8. Client approval
9. Publish
10. Analytics

The pipeline runs mostly on its own. People step in only to **choose the topic**, for **client approval**, and when a **budget limit** is reached.

**Cost.** The system keeps AI costs near zero by using **free and open-source models** on the agency laptop or on free cloud tiers. There is a **Local/Cloud toggle** for each kind of AI work. Each project chooses one of three video modes:

| Mode | How it works | Cost per video |
|---|---|---|
| **Cheap** | AI images, motion effects and stock clips | ≈ $0 |
| **Motion** | AI-written animated HTML, rendered to MP4 | ≈ $0.02–0.05 |
| **Premium** | Full AI video | ≈ $1–4 |

**Architecture.** A modular monolith:

- Next.js frontend
- One NestJS backend
- PostgreSQL
- Redis + BullMQ

It is designed to survive crashes and outages **without losing work, overspending or double-posting**.

## How to read this pack

| If you are… | Start with |
|---|---|
| Business owner / sponsor | 01-BRD → 13-Project-Plan → 14-RAID-Log |
| Product owner / designer | 02-PRD → 03-FRD → 18-UX-Spec → 05-POC |
| Engineer | 06-Solution-Architecture → 07-Technical-Design → 08-Data-Model → 09-API-Spec → 16-ADRs |
| QA | 12-Test-Strategy → 17-Traceability-Matrix → 04-NFRD |
| Operations | 15-Operations-Runbook → 11-Security-Privacy |
| Client (scope review) | 02-PRD §6–7 → 05-POC (prototype link) |

## Documents

| # | Document | Purpose |
|---|---|---|
| 01 | [Business Requirements (BRD)](01-BRD.md) | Problem, objectives (BR-xx), business case and cost model, scope, rules, constraints |
| 02 | [Product Requirements (PRD)](02-PRD.md) | Vision, personas, features (PR-xx, MoSCoW), journeys, user stories, releases, metrics |
| 03 | [Functional Requirements (FRD)](03-FRD.md) | 99 functional requirements (FR-xxx) with acceptance criteria, by module |
| 04 | [Non-Functional Requirements (NFRD)](04-NFRD.md) | 66 measurable NFRs: performance, reliability, security, privacy, accessibility, cost |
| 05 | [Proof of Concept (POC)](05-POC.md) | Prototype walkthrough, findings, technical spikes, go/no-go |
| 06 | [Solution Architecture (SAD)](06-Solution-Architecture.md) | Context, containers, modules, Redis/BullMQ, queues, deployment, integrations |
| 07 | [Technical Design (LLD)](07-Technical-Design.md) | State machine, outbox, reconciler, idempotency, router, Motion pipeline, errors |
| 08 | [Data Model](08-Data-Model.md) | ER diagram, table catalogue, constraints, retention, backups |
| 09 | [API and Events Spec](09-API-Spec.md) | REST endpoints, WebSocket events, job payloads, error codes |
| 10 | [AI Model and Cost Strategy](10-AI-Model-Strategy.md) | Models per step (local / free / cheap / premium), presets, cost per video, licences |
| 11 | [Security and Privacy](11-Security-Privacy.md) | RBAC, STRIDE threat model, secrets, Motion sandbox, privacy, audit |
| 12 | [Test Strategy](12-Test-Strategy.md) | Test levels, key cases, chaos catalogue, E2E, exit criteria, UAT |
| 13 | [Project Plan](13-Project-Plan.md) | Phases, milestones, Gantt, RACI, critical path |
| 14 | [RAID Log](14-RAID-Log.md) | Risks, assumptions, issues, dependencies |
| 15 | [Operations Runbook](15-Operations-Runbook.md) | Deploy, rollback, backup/restore, alerts, incident runbooks, go-live checklist |
| 16 | [Architecture Decisions (ADRs)](16-ADRs.md) | ADR-001 … ADR-009 |
| 17 | [Traceability Matrix](17-Traceability-Matrix.md) | BR → PR → FR/NFR → tests |
| 18 | [UX Spec and Design System](18-UX-Spec.md) | Screens, states, interaction rules, light/dark tokens, accessibility |
| 19 | [Glossary](19-Glossary.md) | Terms used across the pack |
| 20 | [Build Guide](20-Build-Guide.md) | Step-by-step build order from zero to GA: what, how, done-when |
| 21 | [Progress Log](21-Progress-Log.md) | Live status board, decisions, blockers and dated journal of how the build is going |

## Key decisions at a glance

1. **Modular monolith.** No microservices. One NestJS backend, run by role (`api` / `worker` / `all`) (ADR-001).
2. **Postgres is the source of truth. Redis + BullMQ carry the work.** A transactional outbox and a reconciler keep the two consistent (ADR-003).
3. **Local/Cloud Provider Router.** Each kind of AI work can be set to Local, Cloud Free or Cloud Paid, with fallback, circuit breakers and budget holds (ADR-004).
4. **Motion mode.** Claude writes animated HTML, and we render it to MP4. Claude itself cannot output video (ADR-005).
5. **Exactly-once publishing.** Every publish records its intent first and is confirmed afterwards. Each approval is tied to the exact version of the video (ADR-006).
6. **Scale processes, not services.** Stateless API, queue-based workers scaled per queue, multi-tenant from day 1; extract a module only when metrics demand it (ADR-009).

## Status and next steps

1. Stakeholders review and sign off this pack (BRD, PRD, FRD, NFRD).
2. Phase 0 runs, as described in the [Project Plan](13-Project-Plan.md):
   - check the laptop GPU;
   - run the POC-2 spikes;
   - submit the YouTube audit and the Meta App Review on day 1.
3. The go/no-go decision follows, using the criteria in [05-POC](05-POC.md) §4.

## Change log

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-11-25 | First baseline of the full documentation pack |
