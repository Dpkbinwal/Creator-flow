# Load test — API read latency (NFR-PERF-02, NFR-PERF-07)

Run: 2026-11-26T16:59:42.433Z → 2026-11-26T17:03:16.085Z · harness `apps/backend/load/run-load.mjs` · built API `node dist/main.js` ROLE=all on :4101 (API + worker in one process, like the laptop install), QUEUE_PREFIX `cfload-ee9fa4`, database `creatorflow_chaos`, Docker Compose Postgres 16 / Redis 7 / RustFS. Load generator: autocannon, 20 connections × 20 s per endpoint, no think time (closed loop: every connection fires its next request as soon as the last one returns), authenticated admin session. Percentiles are computed from every individual response time. API DATABASE_URL parameters: none (Prisma default pool: 2 × physical cores + 1).

Machine: 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz × 8 logical, 32 GB RAM, Windows_NT 10.0.26300, Node v24.13.0. Load generator, API, Postgres, Redis and RustFS all on the same laptop; the user's own dev backend (:4000) was running alongside.

Dataset: clients 6, projects 45, workflow_runs 37, workflow_steps 481, step_tasks 222, step_events 1026, ai_usage 571, media_assets 217, media_versions 310, approvals 10, social_accounts 12, posts 316, analytics_snapshots 6864, alerts 0, audit_logs 161.

## Results

| Target | Result |
|---|---|
| NFR-PERF-02 — reads, idle system: p95 ≤ 300 ms, p99 ≤ 800 ms | ❌ FAIL (`/dashboard`, `/analytics/summary?range=30`, `/approvals`, `/posts`, `/ops/summary`) |
| NFR-PERF-07 — reads while 3 runs render: p95 ≤ 500 ms | not measured |

### Idle system (NFR-PERF-02)



| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 2404 | 120.2 | 155.7 | 280.6 ✅ | 334.7 ✅ | 605.2 | 19.1 / 23.2 | 0 | 22.5 |
| `/runs?status=active` | 2651 | 132.6 | 130.7 | 285.1 ✅ | 447.5 ✅ | 568.9 | 30.9 / 150 | 0 | 1.1 |
| `/dashboard` | 119 | 6 | 3264.9 | 4331.1 ❌ | 4965.3 ❌ | 5099.4 | 249.8 / 396.8 | 0 | 0.8 |
| `/analytics/summary?range=30` | 61 | 3.1 | 5571.9 | 6538.6 ❌ | 6552.2 ❌ | 6552.2 | 315.3 / 741.2 | 0 | 10.3 |
| `/approvals` | 1814 | 90.7 | 208 | 339.3 ❌ | 473.8 ✅ | 523.5 | 30.6 / 174.6 | 0 | 2 |
| `/posts` | 422 | 21.1 | 802.7 | 1572.5 ❌ | 1998.2 ❌ | 2220 | 105.2 / 343.2 | 0 | 302.5 |
| `/media` | 2245 | 112.3 | 174.3 | 252.1 ✅ | 292.3 ✅ | 344.2 | 33.1 / 77 | 0 | 16.5 |
| `/ops/summary` | 363 | 18.2 | 1032.8 | 1452.1 ❌ | 1670.3 ❌ | 1768.2 | 191.5 / 336.9 | 0 | 1.7 |

*1 conn* = 30 sequential requests (no concurrency) measured just before the 20-connection test: the service time of one request without queueing.


Raw results: `apps/backend/load/logs/results.json`; API log: `apps/backend/load/logs/api.log`.

<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->

