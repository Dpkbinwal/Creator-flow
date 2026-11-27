# Spike S4 report: crash-safe pipeline core

Run: 2026-11-25T17:37:10.060Z · 8 sequential steps per run · simulated work 1.5 s per step

| Test | Fault injected mid-run | Result | Time (s) | Outputs | Charges | Executions | Reconciler re-queues | Notes |
|---|---|---|---|---|---|---|---|---|
| CH-01 | kill -9 worker mid-step | ✅ PASS | 28.5 | 8/8 | 8/8 | 9 | 0 | 1 re-execution(s) absorbed by idempotency (no extra output/charge) |
| CH-04 | restart Redis mid-run | ✅ PASS | 16.3 | 8/8 | 8/8 | 8 | 0 | no re-execution needed |
| CH-05 | FLUSHALL Redis mid-run | ✅ PASS | 16 | 8/8 | 8/8 | 8 | 0 | no re-execution needed |
| CH-05b | kill worker + FLUSHALL (job lost) | ✅ PASS | 23.5 | 8/8 | 8/8 | 9 | 1 | 1 re-execution(s) absorbed by idempotency (no extra output/charge) |
| CH-06 | restart Postgres mid-run | ✅ PASS | 16.1 | 8/8 | 8/8 | 8 | 0 | no re-execution needed |

**Overall: PASS.** Pass = run completes, exactly one output and one charge per step.

Executions > outputs means a step started again after a crash; the output and charge tables
(unique on input hash / idempotency key) prove the retry caused no duplicate asset or cost.
