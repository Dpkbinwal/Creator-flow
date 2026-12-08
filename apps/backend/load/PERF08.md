# NFR-PERF-08 — 20 concurrent runs, hosted shape (2026-12-08T07:40Z)

Shape: 2 × ROLE=api, 5 lane workers (orchestration, ai-cloud, render, interactive, system). Fake media (orchestration, queues, DB, API under concurrency).

Result: **PASS** · wall time 127 s

| Check | Result | Detail |
|---|---|---|
| 20 runs started | PASS | 20 started |
| every run reached the approval gate | PASS | 20 at the gate, 0 failed, in 127 s (budget 600 s) |
| no failed steps | PASS | 0 failed steps |
| no double charges | PASS | 0 (step, task, provider, model) groups with more than one ai_usage row (a step may call several providers, e.g. voice = TTS + transcribe) |
| API reads p95 ≤ 500 ms during the runs | PASS | p95 400 ms over 230 samples on 2 APIs; 0 non-2xx/errors |
| lane queue age ≤ 120 s | PASS | orchestration 1.8 s, ai-cloud 9.9 s, render 0.0 s, interactive 0.0 s, system 0.0 s |
| no process died | PASS | all up |
