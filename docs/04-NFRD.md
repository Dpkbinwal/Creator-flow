# 04 · Non-Functional Requirements Document (NFRD)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Non-Functional Requirements (NFRD) |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline, ready for review |
| Owner | Tech Lead |
| Related | [03-FRD](03-FRD.md) · [06-Solution-Architecture](06-Solution-Architecture.md) · [07-Technical-Design](07-Technical-Design.md) · [11-Security-Privacy](11-Security-Privacy.md) · [12-Test-Strategy](12-Test-Strategy.md) · [15-Operations-Runbook](15-Operations-Runbook.md) |

---

Every NFR has a **measurable target** and a **verification method**. The ID format is `NFR-<AREA>-<nn>`.

## 1. Performance

| ID | Requirement | Target | Verified by |
|---|---|---|---|
| NFR-PERF-01 | UI page load (cached shell, broadband) | First contentful paint ≤ 1.5 s; interactive ≤ 2.5 s | Lighthouse in CI |
| NFR-PERF-02 | API response for reads | p95 ≤ 300 ms, p99 ≤ 800 ms (excluding AI calls) | Load test (k6) |
| NFR-PERF-03 | Live status delay (worker event → browser) | ≤ 2 s p95 | E2E timing test |
| NFR-PERF-04 | Time to produce a 60 s, 8-scene video, Hybrid mode, excluding gates | Cheap ≤ 15 min; Motion ≤ 15 min; Premium ≤ 45 min | E2E benchmark |
| NFR-PERF-05 | Motion HTML → MP4 render of 60 s | ≤ 3 min on the laptop CPU | Render benchmark |
| NFR-PERF-06 | Final FFmpeg assembly of 60 s | ≤ 90 s | Render benchmark |
| NFR-PERF-07 | Concurrent runs on the laptop | 3 concurrent runs without UI slowdown (p95 API ≤ 500 ms) | Load test |
| NFR-PERF-08 | Concurrent runs, hosted | 20 concurrent runs | Load test, Phase 9 |

## 2. Reliability and fault tolerance

| ID | Requirement | Target | Verified by |
|---|---|---|---|
| NFR-REL-01 | No lost work on a process crash (API or worker), restart or laptop sleep | 100% of runs resume from the last finished scene | Chaos CH-01, CH-02, CH-03 |
| NFR-REL-02 | No duplicate outputs or charges on retry or recovery | 0 duplicate `ai_usage` charges for the same idempotency key | CH-01, TC-ORC-07 |
| NFR-REL-03 | **Exactly-once publishing** | 0 duplicate posts | CH-09, TC-PUB-04 |
| NFR-REL-04 | Survive Redis restart and full data loss | Queue rebuilt from Postgres ≤ 2 min; runs complete | CH-04, CH-05 |
| NFR-REL-05 | Survive Postgres restart | No step lost; workers resume ≤ 1 min after the DB returns | CH-06 |
| NFR-REL-06 | Provider failure handling | Transient errors retried with backoff (max 5); circuit breaker opens after 5 failures in 2 min; fallback to the next allowed provider | CH-07, TC-AI-04 |
| NFR-REL-07 | Timeouts on every external call and child process | Script 2 m, image 3 m, AI clip 10 m, render 15 m, upload 30 m; watchdog kills overruns | TC-ORC-09 |
| NFR-REL-08 | Runs reaching approval with no manual fix | ≥ 95% | Production metric |
| NFR-REL-09 | Scheduled posts live within 15 min of their slot | ≥ 99% | Production metric |
| NFR-REL-10 | Safe deploys | Jobs carry `schema_version`; expand → migrate → contract migrations; rollback ≤ 10 min | Deploy drill |

## 3. Availability and recovery

| ID | Requirement | Target | Verified by |
|---|---|---|---|
| NFR-AVL-01 | Availability, laptop-hosted v1 | Best effort, business hours; auto-restart on crash ≤ 30 s | Supervisor test |
| NFR-AVL-02 | Availability, hosted | 99.5% monthly for API and UI | Uptime monitor |
| NFR-AVL-03 | RPO (maximum data loss) | Laptop: ≤ 24 h (nightly off-site dump). Hosted: ≤ 5 min (PITR) | Restore drill |
| NFR-AVL-04 | RTO (time to recover) | ≤ 1 h | Monthly restore drill |
| NFR-AVL-05 | Graceful degradation | If cloud AI is down, local providers are used (if allowed). If the laptop is off, cloud is used (if allowed). If both are unavailable, steps wait and an alert is sent; nothing is lost | CH-07, CH-10 |

## 4. Scalability

| ID | Requirement | Target |
|---|---|---|
| NFR-SCL-01 | Stateless API, horizontally scalable | ≥ 2 replicas behind a load balancer when hosted |
| NFR-SCL-02 | Workers scale per queue | Concurrency per queue is configurable without a deploy |
| NFR-SCL-03 | Data volume | 10k videos/year, 100k assets, 1M analytics rows without schema change |
| NFR-SCL-04 | Multi-workspace ready | Every table carries `workspace_id`; no global singletons in business logic |

## 5. Security

| ID | Requirement | Target |
|---|---|---|
| NFR-SEC-01 | Transport | TLS 1.2+ for all external traffic when hosted; HSTS |
| NFR-SEC-02 | Authentication | Passwords hashed with Argon2id; lockout after 5 failures; session expiry after 7 days of inactivity |
| NFR-SEC-03 | Authorisation | RBAC enforced server-side on every endpoint; workspace scoping on every query |
| NFR-SEC-04 | Secrets | API keys and OAuth tokens encrypted with AES-256-GCM; never returned by any API; redacted in logs |
| NFR-SEC-05 | Untrusted Motion HTML | Rendered with no network, sandboxed iframe on a separate origin, CPU/memory/time limits |
| NFR-SEC-06 | Dependency security | No high or critical vulnerabilities at release (npm audit / Dependabot) |
| NFR-SEC-07 | OWASP | No OWASP Top 10 findings in the pre-release review |
| NFR-SEC-08 | Infrastructure | Postgres, Redis and MinIO not exposed publicly; strong passwords; Bull Board behind ADM login |

## 6. Privacy and data

| ID | Requirement | Target |
|---|---|---|
| NFR-PRV-01 | Data minimisation | Only the data needed for production and publishing is stored; no end-viewer personal data |
| NFR-PRV-02 | Free-tier prompt logging | Projects flagged "no free tiers" never use free providers |
| NFR-PRV-03 | Retention | Temp frames 24 h; failed intermediate assets 30 days; final renders kept until the client is offboarded; logs 30 days; audit log 2 years |
| NFR-PRV-04 | Client offboarding | Export and delete all client data within 30 days of a request |
| NFR-PRV-05 | Legal | Comply with the DPDP Act (India) and GDPR principles for any EU client data |

## 7. Observability

| ID | Requirement | Target |
|---|---|---|
| NFR-OBS-01 | Structured logs | JSON with `run_id`, `step_id`, `job_id`, `attempt`, `provider` on 100% of job logs |
| NFR-OBS-02 | Tracing | OpenTelemetry trace across API → queue → worker → provider for every step |
| NFR-OBS-03 | Metrics | Queue depth and age, step p50/p95, failure rate per provider, cost per day, quota left, publish success |
| NFR-OBS-04 | Error tracking | All unhandled errors reach Sentry with release tags |
| NFR-OBS-05 | Alerting | Alert ≤ 5 min after the condition (list in FR-NOT-02) |

## 8. Maintainability

| ID | Requirement | Target |
|---|---|---|
| NFR-MNT-01 | Modular monolith boundaries | Lint rule blocks cross-module imports outside the public interfaces; CI fails on violations |
| NFR-MNT-02 | Test coverage | ≥ 80% lines on orchestration, ai-gateway, review and publishing modules; ≥ 60% overall |
| NFR-MNT-03 | Type safety | TypeScript `strict`; shared Zod schemas in `packages/shared` |
| NFR-MNT-04 | Add an AI provider | One adapter file + config row; no change elsewhere |
| NFR-MNT-05 | Documentation | ADR for every significant decision; API spec generated from code (OpenAPI) |
| NFR-MNT-06 | One-command local setup | `docker compose up` brings up a working system ≤ 10 min on a fresh machine |

## 9. Usability and accessibility

| ID | Requirement | Target |
|---|---|---|
| NFR-UX-01 | Accessibility | WCAG 2.2 AA: contrast, keyboard navigation, focus visible, labels, reduced motion respected |
| NFR-UX-02 | Themes | Light, Dark and System; every screen and chart verified in both |
| NFR-UX-03 | Responsive | Usable from 360 px (phone) to 1920 px; review portal designed mobile-first |
| NFR-UX-04 | Browsers | Latest 2 versions of Chrome, Edge, Safari and Firefox |
| NFR-UX-05 | Clear errors | Every failure shows what happened, why, and the next action (Retry / Reconnect / Raise budget) |
| NFR-UX-06 | Language | UI in English in v1; content languages per FR-SCR-02 |

## 10. Cost

| ID | Requirement | Target |
|---|---|---|
| NFR-COST-01 | AI cost per 60 s video | Cheap ≤ $0.01; Motion ≤ $0.05; Premium ≤ $4 |
| NFR-COST-02 | Infrastructure, v1 | $0 beyond the laptop + R2 free tier; hosted ≤ $80/month at agency scale |
| NFR-COST-03 | Budget enforcement | Actual spend never exceeds the cap (0 breaches) |

## 11. Compliance and licensing

| ID | Requirement | Target |
|---|---|---|
| NFR-CMP-01 | Platform terms | YouTube API Services Terms and Meta Platform Terms followed; required disclosures in the privacy policy |
| NFR-CMP-02 | Platform audits | YouTube API audit and Meta App Review approved before GA (or a documented workaround accepted) |
| NFR-CMP-03 | Model and asset licences | Only models/assets permitting commercial use; licence recorded per provider and asset |
| NFR-CMP-04 | AI-content disclosure | Platform "altered or synthetic content" labels applied where the platform requires them |

## 12. Portability

| ID | Requirement | Target |
|---|---|---|
| NFR-PRT-01 | Runs on Windows (laptop) and Linux (server) | Same Docker images; local GPU engines installed natively |
| NFR-PRT-02 | Storage portability | S3 API for both MinIO and R2; switch by config |
