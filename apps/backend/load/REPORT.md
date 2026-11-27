# Load test — API read latency (NFR-PERF-02, NFR-PERF-07)

Run: 2026-11-26T17:33:34.321Z → 2026-11-26T17:38:29.113Z · harness `apps/backend/load/run-load.mjs` · built API `node dist/main.js` ROLE=all on :4101 (API + worker in one process, like the laptop install), QUEUE_PREFIX `cfload-94bdad`, database `creatorflow_chaos`, Docker Compose Postgres 16 / Redis 7 / RustFS. Load generator: autocannon, 20 connections × 15 s per endpoint, no think time (closed loop: every connection fires its next request as soon as the last one returns), authenticated admin session. Percentiles are computed from every individual response time. API DATABASE_URL parameters: none (Prisma default pool: 2 × physical cores + 1).

Machine: 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz × 8 logical, 32 GB RAM, Windows_NT 10.0.26300, Node v24.13.0. Load generator, API, Postgres, Redis and RustFS all on the same laptop; the user's own dev backend (:4000) was running alongside.

Dataset: clients 7, projects 58, workflow_runs 50, workflow_steps 650, step_tasks 294, step_events 1352, ai_usage 753, media_assets 382, media_versions 321, approvals 21, social_accounts 12, posts 332, analytics_snapshots 6864, alerts 0, audit_logs 305.

## Results

| Target | Result |
|---|---|
| NFR-PERF-02 — reads, idle system: p95 ≤ 300 ms, p99 ≤ 800 ms | ❌ FAIL (`/posts`, `/media`) |
| NFR-PERF-07 — reads while 3 runs render: p95 ≤ 500 ms | ❌ FAIL (`/dashboard`, `/approvals`, `/posts`) |

### Idle system (NFR-PERF-02)



| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 2470 | 164.7 | 114.9 | 177.2 ✅ | 203.5 ✅ | 234.1 | 21.4 / 35.9 | 0 | 24.9 |
| `/runs?status=active` | 3396 | 226.4 | 82.4 | 125.1 ✅ | 243.8 ✅ | 398.7 | 15.8 / 21.7 | 0 | 1.1 |
| `/dashboard` | 1598 | 106.5 | 180.5 | 271.6 ✅ | 326 ✅ | 353.3 | 18.8 / 29.3 | 0 | 0.8 |
| `/analytics/summary?range=30` | 5200 | 346.7 | 51.6 | 98.4 ✅ | 150.6 ✅ | 241.3 | 10.5 / 86.5 | 0 | 11.7 |
| `/approvals` | 1704 | 113.6 | 169.2 | 248.7 ✅ | 314.1 ✅ | 361 | 30.4 / 55.2 | 0 | 4.6 |
| `/posts` | 767 | 51.1 | 375.1 | 536.3 ❌ | 604 ✅ | 648.8 | 41.7 / 121.8 | 0 | 100.7 |
| `/media` | 1099 | 73.3 | 221.3 | 631.6 ❌ | 1301.5 ❌ | 1432.2 | 29.7 / 42.3 | 0 | 16.5 |
| `/ops/summary` | 3388 | 225.9 | 68.5 | 206.1 ✅ | 453 ✅ | 689.1 | 14.2 / 42.2 | 0 | 1.7 |

### 3 concurrent real runs (NFR-PERF-07)

Runs: template `topic`, 15 s, Cheap, real renders at 108×192 (LOCAL_VOICE=sim, simulated AI providers at FAKE_SPEED=1). A keeper loop held 3 runs working the whole time (approving at the gate and starting a new run when one completed): 6 runs started, 3 approved, 3 completed during the test. Max concurrently active steps seen while measuring: image 3, video 3, edit 3, qc 1, approval 1, publish 1, analytics 1, start 1, script 2, story 2, voice 2.

| Endpoint | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | 1 conn p50 / p95 ms | Errors | KB/resp |
|---|---|---|---|---|---|---|---|---|---|
| `/projects` | 1278 | 85.2 | 216.2 | 373.2 ✅ | 495.7 | 627.1 | 22.4 / 65.1 | 0 | 24.9 |
| `/runs?status=active` | 1274 | 84.9 | 216.3 | 400.5 ✅ | 479.5 | 681.7 | 31 / 109.6 | 0 | 2 |
| `/dashboard` | 734 | 48.9 | 340.8 | 839.7 ❌ | 971.5 | 1003.9 | 31.3 / 100.3 | 0 | 0.8 |
| `/analytics/summary?range=30` | 2241 | 149.4 | 106 | 339.5 ✅ | 440.4 | 467.7 | 11.8 / 32.4 | 0 | 11.7 |
| `/approvals` | 847 | 56.5 | 314.3 | 615.6 ❌ | 676 | 755.8 | 38.1 / 810.9 | 0 | 4.6 |
| `/posts` | 507 | 33.8 | 569.5 | 822 ❌ | 989.8 | 1004 | 67.6 / 289.3 | 0 | 100.8 |
| `/media` | 1291 | 86.1 | 219 | 339.6 ✅ | 630.5 | 737.5 | 27.1 / 82.2 | 0 | 16.5 |
| `/ops/summary` | 3268 | 217.9 | 77 | 171.3 ✅ | 350.4 | 933.5 | 10.8 / 30.1 | 0 | 1.7 |

*1 conn* = 30 sequential requests (no concurrency) measured just before the 20-connection test: the service time of one request without queueing.


Raw results: `apps/backend/load/logs/results.json`; API log: `apps/backend/load/logs/api.log`.

<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->

## Verdict and findings (2026-11-26, written by hand)

**NFR-PERF-02: FAIL. NFR-PERF-07: FAIL.** The cause is the same in both. Four read endpoints are 5–25× over budget, and three of them get worse as analytics history grows:

| Endpoint | idle p95 (run B) | 1 request alone p50 | What it does per request | Pool 25 experiment, idle p95 |
|---|---|---|---|---|
| `/analytics/summary?range=30` | 7.6 s | 545 ms | loads **every** published post and **all** their snapshots (all time, no lower date bound) through Prisma, then aggregates in JS (`analytics.service.ts` `summary()` → `deltas()`; the series is built by filtering the whole delta list once per day × platform) | 4.8 s |
| `/dashboard` | 5.2 s | 468 ms | 13 counts (12 ms in parallel) **plus** `views30()`: loads 90 days of snapshots (6,864 rows) into JS to sum two numbers | 6.5 s (no gain: CPU-bound) |
| `/posts` | 1.1 s | 52 ms | no date range → up to 500 posts plus their attempts; **289 KB** per response | 0.8 s |
| `/ops/summary` | 1.2 s | 125–187 ms | about 20 queries + BullMQ `getJobCounts` + an S3 `HeadBucket` on every call | 0.74 s |

Evidence (`load/profile-endpoints.mjs` → `logs/profile.md`, same data):
- Postgres is not the bottleneck. `EXPLAIN ANALYZE` of the views30 snapshot query: 2.0 ms (seq scan, 99 buffers). The published-posts query: 0.2 ms. The month `ai_usage` sum: 0.9 ms. Nothing needs an index at this size.
- The cost is **materialising the rows in Node**. The same 6,864-row `findMany` takes **169 ms median** in Prisma for views30, and **192 ms** for the analytics snapshots of 316 posts, every request, before any JS aggregation. With 20 connections on one event loop that is about 20 × 200–500 ms of CPU queued, which gives the 4–7 s p50s. Run A had 50 posts and 1,142 snapshots: dashboard p95 0.94 s and analytics 1.2 s. The endpoints already fail with a small history, and their latency grows roughly linearly with snapshot rows: 30 days × posts, so about 9k rows per year for one busy client.
- A larger Prisma pool (`?connection_limit=25`, config only, not committed) does not fix them. Dashboard and analytics are CPU-bound. `/ops/summary` is partly pool-bound: about 20 queries against the default pool of 9 (2 × 4 physical cores + 1), so it halves (1.45 s → 0.74 s p95) but still fails.

**Suggested fixes (not applied: application code):**
1. `views30` and analytics KPIs: compute in SQL. Per-post daily deltas with `lag()` over `analytics_snapshots`, summed by day/platform with `GROUP BY` and bounded to `prevFrom − 1 day … to`. Or keep a small daily rollup table, written by the analytics pull. Either returns tens of rows instead of thousands of Prisma objects. Also select only the metric columns (skip `retention` JSON).
2. `/dashboard`: reuse the same rollup. Optionally cache the response per workspace for 30–60 s.
3. `/posts`: make the calendar range mandatory (or default it to the visible month), and page the result. The UI already has `from`/`to`.
4. `/ops/summary`: cache `health()` / `queueStats()` / `diskInfo()` for 5–10 s (the Ops page polls), and fold the 9 counts into one `GROUP BY status` query per table.
5. Consider setting `connection_limit` explicitly (for example 15–20) in the production `DATABASE_URL`. The default 9 is small for an API and worker sharing one process.

**The other endpoints** (`/projects`, `/runs?status=active`, `/approvals`, `/media`) take 12–30 ms for a single request. With 20 closed-loop connections they sit at p95 140–270 ms on a quiet machine (run A: all pass) and 250–490 ms when the laptop is busy (run B and the idle repeat). During the 3 concurrent runs, `/runs?status=active` (p95 674 ms) and `/approvals` (666 ms) went over 500 ms in run B, but not in run A (496 / 310 ms). They are at the edge rather than broken. Each endpoint was measured on its own, so the heavy ones did not slow these down directly. What these share is the CPU with the renders and the worker inside the same ROLE=all process. Re-measure them once the four heavy endpoints are fixed.

**Runs used for this report**

| Run | Dataset | Notes | Kept as |
|---|---|---|---|
| A | 50 posts, 1,142 snapshots | seed hit the account bug below (2 accounts instead of 12) | `logs/REPORT-runA-50posts.md`, `logs/results-runA.json` |
| **B (tables above)** | 304 posts, 6,864 snapshots, 12 accounts | final | `REPORT.md`, `logs/results.json` |
| B idle repeat | same as B | variance check: dashboard 4.3 s, analytics 6.5 s, posts 1.6 s, ops 1.45 s p95 | `logs/REPORT-idle-repeat.md` |
| B pool 25 | same as B, `connection_limit=25` | experiment only | `logs/REPORT-pool25.md` |

**Machine notes.** Laptop i5-1135G7 (4 cores / 8 threads, 2.4 GHz), 32 GB, Windows 11, Node 24, Docker Desktop (Postgres/Redis/RustFS on WSL2). The load generator, API (ROLE=all: API and worker in one process, as in the laptop install), Postgres, Redis and RustFS all ran on the same machine. VS Code, browsers, Teams, ProtonVPN, Docker Desktop, the user's dev backend (:4000) and another agent were also active: CPU sat at about 57 % with none of the test processes running. Absolute numbers are therefore pessimistic and noisy (±40 % between runs on the light endpoints). The ranking and the four failures were stable across all runs.

**Bug found while seeding (simulated publishing, not perf):** `publishing/internal/platforms.ts:58` builds the simulated account id as `sim-<yt|ig>-${clientId.slice(0, 8)}`. Client ids are UUIDv7, whose first 8 hex digits are the timestamp's top bits (they change only every ~65 s). Two clients created within about a minute get the **same** simulated `externalId`, so connecting the second one silently moves the first client's account (and its future posts) to the second client. Across workspaces it would answer "already connected to another workspace". Fix: use the full client id, or random bits. The seed works around it by making the ids unique right after each connect.
