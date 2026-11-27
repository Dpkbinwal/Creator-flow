# Load test — API read latency (NFR-PERF-02, NFR-PERF-07)

Run: 2026-11-26T16:48:46.448Z → 2026-11-26T16:59:12.342Z · harness `apps/backend/load/run-load.mjs` · built API `node dist/main.js` ROLE=all on :4101 (API + worker in one process, like the laptop install), QUEUE_PREFIX `cfload-67e8b7`, database `creatorflow_chaos`, Docker Compose Postgres 16 / Redis 7 / RustFS. Load generator: autocannon, 20 connections × 20 s per endpoint, no think time (closed loop: every connection fires its next request as soon as the last one returns), authenticated admin session. Percentiles are computed from every individual response time. API DATABASE_URL parameters: none (Prisma default pool: 2 × physical cores + 1).

Machine: 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz × 8 logical, 32 GB RAM, Windows_NT 10.0.26300, Node v24.13.0. Load generator, API, Postgres, Redis and RustFS all on the same laptop; the user's own dev backend (:4000) was running alongside.

Dataset: clients 6, projects 36, workflow_runs 28, workflow_steps 364, step_tasks 168, step_events 800, ai_usage 444, media_assets 104, media_versions 304, approvals 4, social_accounts 12, posts 304, analytics_snapshots 6864, alerts 0, audit_logs 115.

## Results

| Target | Result |
|---|---|
| NFR-PERF-02 — reads, idle system: p95 ≤ 300 ms, p99 ≤ 800 ms | ❌ FAIL (`/projects`, `/runs?status=active`, `/dashboard`, `/analytics/summary?range=30`, `/approvals`, `/posts`, `/media`, `/ops/summary`) |
| NFR-PERF-07 — reads while 3 runs render: p95 ≤ 500 ms | ❌ FAIL (`/runs?status=active`, `/dashboard`, `/analytics/summary?range=30`, `/approvals`, `/posts`, `/ops/summary`) |

### Idle system (NFR-PERF-02)



| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 2349 | 117.5 | 136.6 | 345.2 ❌ | 587.6 ✅ | 1047.7 | 28.9 / 82.2 | 0 | 18.2 |
| `/runs?status=active` | 2331 | 116.6 | 135.2 | 396.9 ❌ | 568.1 ✅ | 830.8 | 21.3 / 52.8 | 0 | 1.1 |
| `/dashboard` | 96 | 4.8 | 3933.8 | 5241.6 ❌ | 5708.9 ❌ | 5708.9 | 467.9 / 963.2 | 0 | 0.8 |
| `/analytics/summary?range=30` | 50 | 2.5 | 6803.6 | 7625 ❌ | 9273.9 ❌ | 9273.9 | 545 / 721.6 | 0 | 9.2 |
| `/approvals` | 1515 | 75.8 | 220 | 486.7 ❌ | 875.9 ❌ | 1178.5 | 30.2 / 50.4 | 0 | 2 |
| `/posts` | 540 | 27 | 706.1 | 1120.1 ❌ | 1200.5 ❌ | 1313.5 | 51.6 / 207 | 0 | 289.1 |
| `/media` | 2017 | 100.9 | 176.7 | 362.1 ❌ | 415.4 ✅ | 460.6 | 28.2 / 48 | 0 | 16.4 |
| `/ops/summary` | 480 | 24 | 744.5 | 1194.3 ❌ | 1372.6 ❌ | 1465.3 | 124.9 / 176.7 | 0 | 1.7 |

### 3 concurrent real runs (NFR-PERF-07)

Runs: template `topic`, 15 s, Cheap, real renders at 108×192 (LOCAL_VOICE=sim, simulated AI providers at FAKE_SPEED=1). A keeper loop held 3 runs working the whole time (approving at the gate and starting a new run when one completed): 9 runs started, 6 approved, 6 completed during the test. Max concurrently active steps seen while measuring: image 3, video 3, edit 3, qc 2, approval 1, publish 2, start 1, analytics 1, script 2, story 2, voice 2.

| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 2065 | 103.3 | 175.2 | 338 ✅ | 410.8 | 479.6 | 24.8 / 50.4 | 0 | 19.6 |
| `/runs?status=active` | 1559 | 78 | 202.3 | 673.6 ❌ | 902.5 | 1044.6 | 28.7 / 64 | 0 | 2 |
| `/dashboard` | 92 | 4.6 | 4035.1 | 5944.1 ❌ | 6417.5 | 6417.5 | 550.9 / 998.3 | 0 | 0.8 |
| `/analytics/summary?range=30` | 54 | 2.7 | 6669.6 | 7772.8 ❌ | 9298.3 | 9298.3 | 553.5 / 813.6 | 0 | 9.8 |
| `/approvals` | 1366 | 68.3 | 252.5 | 666.3 ❌ | 906.9 | 976.6 | 57.8 / 349.4 | 0 | 2 |
| `/posts` | 310 | 15.5 | 1223.4 | 1869.8 ❌ | 2099.4 | 2287.5 | 179.1 / 558.5 | 0 | 295.8 |
| `/media` | 1612 | 80.6 | 225.2 | 480.1 ✅ | 646.7 | 732.2 | 50 / 136.3 | 0 | 16.5 |
| `/ops/summary` | 280 | 14 | 1255 | 3478.5 ❌ | 3649 | 3762.3 | 249.3 / 501.4 | 0 | 1.7 |

*1 conn* = 30 sequential requests (no concurrency) measured just before the 20-connection test: the service time of one request without queueing.


Raw results: `apps/backend/load/logs/results.json`; API log: `apps/backend/load/logs/api.log`.

<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->

