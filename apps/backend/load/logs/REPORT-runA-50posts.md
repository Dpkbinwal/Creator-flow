# Load test — API read latency (NFR-PERF-02, NFR-PERF-07)

Run: 2026-11-26T16:38:54.783Z → 2026-11-26T16:48:04.466Z · harness `apps/backend/load/run-load.mjs` · built API `node dist/main.js` ROLE=all on :4101 (API + worker in one process, like the laptop install), QUEUE_PREFIX `cfload-c33856`, database `creatorflow_chaos`, Docker Compose Postgres 16 / Redis 7 / RustFS. Load generator: autocannon, 20 connections × 20 s per endpoint, no think time (closed loop: every connection fires its next request as soon as the last one returns), authenticated admin session. Percentiles are computed from every individual response time.

Machine: 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz × 8 logical, 32 GB RAM, Windows_NT 10.0.26300, Node v24.13.0. Load generator, API, Postgres, Redis and RustFS all on the same laptop; the user's own dev backend (:4000) was running alongside.

Dataset: clients 6, projects 36, workflow_runs 28, workflow_steps 364, step_tasks 168, step_events 800, ai_usage 444, media_assets 104, media_versions 54, approvals 4, social_accounts 2, posts 50, analytics_snapshots 1142, alerts 0, audit_logs 111.

## Results

| Target | Result |
|---|---|
| NFR-PERF-02 — reads, idle system: p95 ≤ 300 ms, p99 ≤ 800 ms | ❌ FAIL (`/dashboard`, `/analytics/summary?range=30`, `/posts`, `/ops/summary`) |
| NFR-PERF-07 — reads while 3 runs render: p95 ≤ 500 ms | ❌ FAIL (`/dashboard`, `/analytics/summary?range=30`, `/media`, `/ops/summary`) |

### Idle system (NFR-PERF-02)



| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 4199 | 210 | 90.8 | 140 ✅ | 171.2 ✅ | 204.2 | 12.8 / 17.6 | 0 | 18.2 |
| `/runs?status=active` | 3058 | 152.9 | 111.3 | 228.1 ✅ | 629.7 ✅ | 1280 | 16.8 / 20.2 | 0 | 1.1 |
| `/dashboard` | 563 | 28.2 | 692.1 | 942.9 ❌ | 1064.4 ❌ | 1178.4 | 78.4 / 179 | 0 | 0.8 |
| `/analytics/summary?range=30` | 481 | 24.1 | 756.5 | 1171.2 ❌ | 1289 ❌ | 1360.7 | 55.3 / 97.7 | 0 | 7.7 |
| `/approvals` | 3138 | 156.9 | 121.3 | 176.5 ✅ | 221.7 ✅ | 323.2 | 24.5 / 36.1 | 0 | 2 |
| `/posts` | 1752 | 87.6 | 224.9 | 318.6 ❌ | 406.3 ✅ | 438 | 22.9 / 41.2 | 0 | 47.7 |
| `/media` | 2118 | 105.9 | 181.8 | 271.8 ✅ | 352.9 ✅ | 408.2 | 27.5 / 99.2 | 0 | 16.4 |
| `/ops/summary` | 292 | 14.6 | 1206.3 | 2640.9 ❌ | 3128.5 ❌ | 3220.3 | 186.7 / 430.1 | 0 | 1.7 |

### 3 concurrent real runs (NFR-PERF-07)

Runs: template `topic`, 15 s, Cheap, real renders at 108×192 (LOCAL_VOICE=sim, simulated AI providers at FAKE_SPEED=1). A keeper loop held 3 runs working the whole time (approving at the gate and starting a new run when one completed): 8 runs started, 6 approved, 5 completed during the test. Max concurrently active steps seen while measuring: image 3, video 3, edit 3, qc 2, approval 1, publish 2, analytics 1, start 2, script 3, story 3, voice 3.

| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 1931 | 96.6 | 193.7 | 310.1 ✅ | 465.3 | 487.4 | 21.6 / 26.1 | 0 | 19.6 |
| `/runs?status=active` | 1695 | 84.8 | 195.1 | 495.8 ✅ | 841.3 | 990.1 | 29.8 / 85.4 | 0 | 2 |
| `/dashboard` | 396 | 19.8 | 927.4 | 1676.2 ❌ | 2017.7 | 2164.2 | 85.9 / 140.4 | 0 | 0.8 |
| `/analytics/summary?range=30` | 460 | 23 | 866.5 | 1120.2 ❌ | 1230.7 | 1268.3 | 97.4 / 148 | 0 | 7.7 |
| `/approvals` | 2356 | 117.8 | 145.6 | 310.3 ✅ | 575.5 | 771.7 | 19.9 / 32.7 | 0 | 2 |
| `/posts` | 1215 | 60.8 | 308.6 | 496.6 ✅ | 570.9 | 635 | 46.1 / 120.4 | 0 | 47.7 |
| `/media` | 910 | 45.5 | 321.3 | 1088.5 ❌ | 1628.5 | 1700.3 | 27.9 / 219.2 | 0 | 16.5 |
| `/ops/summary` | 280 | 14 | 1269.2 | 2217.1 ❌ | 3247.4 | 3270.8 | 264.1 / 1469.3 | 0 | 1.7 |

*1 conn* = 30 sequential requests (no concurrency) measured just before the 20-connection test: the service time of one request without queueing.


Raw results: `apps/backend/load/logs/results.json`; API log: `apps/backend/load/logs/api.log`.

<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->

