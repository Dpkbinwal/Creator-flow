# Load test — API read latency (NFR-PERF-02, NFR-PERF-07)

Run: 2026-11-26T17:03:24.030Z → 2026-11-26T17:07:11.692Z · harness `apps/backend/load/run-load.mjs` · built API `node dist/main.js` ROLE=all on :4101 (API + worker in one process, like the laptop install), QUEUE_PREFIX `cfload-3d5784`, database `creatorflow_chaos`, Docker Compose Postgres 16 / Redis 7 / RustFS. Load generator: autocannon, 20 connections × 20 s per endpoint, no think time (closed loop: every connection fires its next request as soon as the last one returns), authenticated admin session. Percentiles are computed from every individual response time. API DATABASE_URL parameters: connection_limit=25.

Machine: 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz × 8 logical, 32 GB RAM, Windows_NT 10.0.26300, Node v24.13.0. Load generator, API, Postgres, Redis and RustFS all on the same laptop; the user's own dev backend (:4000) was running alongside.

Dataset: clients 6, projects 45, workflow_runs 37, workflow_steps 481, step_tasks 222, step_events 1026, ai_usage 571, media_assets 217, media_versions 310, approvals 10, social_accounts 12, posts 316, analytics_snapshots 6864, alerts 0, audit_logs 162.

## Results

| Target | Result |
|---|---|
| NFR-PERF-02 — reads, idle system: p95 ≤ 300 ms, p99 ≤ 800 ms | ❌ FAIL (`/dashboard`, `/analytics/summary?range=30`, `/posts`, `/ops/summary`) |
| NFR-PERF-07 — reads while 3 runs render: p95 ≤ 500 ms | not measured |

### Idle system (NFR-PERF-02)



| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 2305 | 115.3 | 163.6 | 266 ✅ | 338.2 ✅ | 389.9 | 30.1 / 80.4 | 0 | 22.5 |
| `/runs?status=active` | 2755 | 137.8 | 132.5 | 258.3 ✅ | 350.8 ✅ | 406 | 32.7 / 66.4 | 0 | 1.1 |
| `/dashboard` | 82 | 4.1 | 4097.2 | 6480.6 ❌ | 6983.9 ❌ | 6983.9 | 466 / 651.9 | 0 | 0.8 |
| `/analytics/summary?range=30` | 99 | 5 | 3911 | 4782.8 ❌ | 5103.8 ❌ | 5103.8 | 360.5 / 577.1 | 0 | 10.3 |
| `/approvals` | 2984 | 149.2 | 122.7 | 210.3 ✅ | 244.9 ✅ | 454.6 | 19.2 / 37.6 | 0 | 2 |
| `/posts` | 706 | 35.3 | 535.9 | 796.9 ❌ | 901.5 ❌ | 928 | 42.4 / 90.2 | 0 | 302.5 |
| `/media` | 3052 | 152.6 | 119.9 | 207.1 ✅ | 328.8 ✅ | 484.9 | 21.4 / 39.4 | 0 | 16.5 |
| `/ops/summary` | 700 | 35 | 547.7 | 742.8 ❌ | 797.6 ✅ | 952.8 | 127.6 / 246.9 | 0 | 1.7 |

*1 conn* = 30 sequential requests (no concurrency) measured just before the 20-connection test: the service time of one request without queueing.


Raw results: `apps/backend/load/logs/results.json`; API log: `apps/backend/load/logs/api.log`.

<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->

