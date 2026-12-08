# Stage 7 — 10k videos a month shape (2026-12-08T13:21Z)

Shape: 2 × ROLE=api, 5 lane workers (orchestration, ai-cloud, render, interactive, system), one machine. Fake media: this measures orchestration, queues, the database and the API, not rendering (see docs/benchmarks for render speed).

Data: one workspace with a month of history: 10000 videos and runs, 1000000 step events, 300000 AI calls, 10000 published posts, 159321 analytics rows, 200000 audit rows; monthly partitions (convert of all three tables took 19 s).

Arrivals: 120 new runs evenly over 900 s (480 an hour, over 11× the busiest hour of 10,000 videos a month).

Result: **PASS**

| Check | Result | Detail |
|---|---|---|
| 120 runs started over 900 s (480/h; 10k a month needs ~42/h at the busiest hour) | PASS | 120 started |
| every run reached the approval gate | PASS | 120 at the gate, 0 failed; last one 920 s after the first start |
| start → gate p95 ≤ 300 s (throughput keeps up with arrivals) | PASS | p50 21 s, p95 25 s; at most 4 runs in flight |
| no failed steps | PASS | 0 failed steps |
| no double charges | PASS | 0 (step, task, provider, model) groups with more than one ai_usage row |
| API reads p95 ≤ 500 ms on a month of data | PASS | p50 32 ms, p95 108 ms, p99 1173 ms over 13743 requests at 15/s; 3 non-200/errors |
| lane queue age ≤ 120 s | PASS | orchestration 0.2 s, ai-cloud 2.0 s, render 0.0 s, interactive 0.0 s, system 0.0 s |
| no process died | PASS | all up |

## Read latency per endpoint (15 requests a second over both APIs, open loop)

| Endpoint | Requests | p50 | p95 | p99 |
|---|---|---|---|---|
| `/projects` | 1964 | 46 ms | 106 ms | 870 ms |
| `/runs?status=active` | 1964 | 30 ms | 82 ms | 825 ms |
| `/dashboard` | 1963 | 53 ms | 173 ms | 1007 ms |
| `/approvals` | 1963 | 14 ms | 44 ms | 621 ms |
| `/media` | 1963 | 25 ms | 65 ms | 826 ms |
| `/posts` | 1963 | 42 ms | 110 ms | 962 ms |
| `/analytics/summary` | 1963 | 13 ms | 178 ms | 1859 ms |
