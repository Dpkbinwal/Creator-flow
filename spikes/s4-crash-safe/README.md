# Spike S4: crash-safe pipeline core

Proves the reliability design in docs/07 §2–§5 before Phase 2: **no lost work, no duplicate output, no duplicate cost** when workers, Redis or Postgres crash mid-run.

## Run

```bash
pnpm infra:up                          # from the repo root
cd spikes/s4-crash-safe && pnpm chaos  # ~2 min, writes REPORT.md + chaos.log
```

## What's inside

| File | Role |
|---|---|
| `src/db.ts` | Schema (runs, steps, outbox, outputs, charges, executions) and `enqueueStep()`: the state change and the outbox row in one transaction |
| `src/worker.ts` | The `ROLE=worker` process: BullMQ processor, outbox relay, reconciler |
| `src/chaos.ts` | Starts workers, runs an 8-step pipeline, injects a fault mid-run, then verifies the results |

## Mechanisms proven

1. **Transactional outbox.** A step's state change and its "run next" event commit together. The relay pushes events to BullMQ with `jobId = outbox id`, so re-sending after a crash is a no-op.
2. **Job ownership.** `steps.job_id` names the only job allowed to execute the step. Superseded jobs exit as `stale`.
3. **Conditional updates.** Every transition is `UPDATE … WHERE status = ? AND job_id = ?`, which avoids races.
4. **Idempotent outputs and charges.** These are unique on the input hash or idempotency key. A re-execution after a crash creates no second asset and no second cost.
5. **Stalled-job recovery** (BullMQ locks). A killed worker's job is picked up again.
6. **Reconciler.** If Postgres says a step is in flight but Redis has no job, it re-queues the step with a new job id.

The spike uses shortened timings (lock 10 s, reconciler 5 s); the production values are in the comments in `worker.ts`.
