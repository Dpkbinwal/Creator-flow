# 32 — Temporal as the Workflow Runtime (Plan)

Status: **Parked — plan only, nothing built** (written 2026-12-08, parked 2026-12-09) · Owner: orchestration / platform / ops · Supersedes part of ADR-003 if accepted (proposed ADR-014)

> **Decision (2026-12-09): not needed now.** The current engine (Postgres state machine + outbox + BullMQ +
> reconciler) already covers durability, retries, timeouts, stop/pause, gates, fan-out and fairness, and is tested.
> Revisit this plan only when one of these is true, and start with the Phase 0 spike:
> - Temporal becomes an external requirement (a client, investor, or a shared stack with Postiz);
> - new pipeline shapes (branches, loops, sub-pipelines) make `advance()` and the reconciler hard to change safely;
> - long waits grow large (runs gated for weeks, thousands of scheduled posts) and polling starts to hurt;
> - support time spent debugging stuck or slow runs justifies a full per-run history UI;
> - Redis/BullMQ itself causes incidents at scale (10k+ videos a month).

> Goal: run each video pipeline run as a **Temporal workflow** instead of BullMQ jobs + outbox relay + reconciler.
> Temporal **drives** the run: what to execute next, retries, timeouts, cancellation, and waiting at gates.
> **Postgres stays the source of truth** for run, step, task, output and usage state (ADR-003 is kept on that
> point). The UI, the API, MCP, approvals and the tests keep reading Postgres exactly as today.

## 1. Verdict

- **The current engine works and is well tested.** It is a race-free Postgres state machine (docs/07 §2) with a
  transactional outbox (§3), a reconciler (§4), idempotent outputs and usage (§5), lanes (docs/29 §4.1), a fairness cap
  per tenant (ADR-011) and a watchdog. Moving to Temporal is **not a bug fix**. It is a trade of our own plumbing for a
  runtime that someone else maintains.
- **What Temporal gives us:**
  - It removes about 600 lines of hand-written runtime code: the outbox→BullMQ relay, the reconciler, the custom
    backoff, the watchdog, the Redis "stop" pub/sub, `tooNew` deploy guarding, the fairness re-delay, and (later) the
    periodic-job scheduler with its Redis leases and hand-offs.
  - **Timers that survive restarts.** A gate can wait days for a client approval, and a post can sleep until its
    `publishAt`, without polling.
  - **Heartbeats** for long renders, in place of BullMQ lock duration and stalled-job tuning.
  - **A full history per run** in Temporal UI: every attempt, input, error and timer, for support and debugging.
  - **Safe deploys** through worker versioning and replay tests, instead of the envelope `schemaVersion`.
- **What it costs:**
  - A new service to run and upgrade (Temporal server and its database), or a Temporal Cloud bill.
  - Strict determinism rules in workflow code.
  - A period of 4–6 weeks with two engines running side by side.
- **ADR-003 rejected Temporal as "heavy to run on a laptop".** That is no longer true for development: the Temporal CLI
  dev server is a single binary (SQLite, about 100–200 MB RAM). Production still needs a real deployment (§8).
- **Recommendation:** run the Phase 0 spike (§10). Go ahead only if the owner accepts the infrastructure cost (§13).
  If we go ahead, roll out behind a flag, one engine per run, with BullMQ kept as the fallback until Phase 5.

## 2. What exists today, and what replaces it

| Concern | Today (file) | With Temporal |
|---|---|---|
| Sequencer: what runs next | `EngineService.advance` (engine.service.ts) | Same function, called from the `nextAction` activity. The workflow loops on it |
| Delivery of work | Outbox row → `relayOnce` → BullMQ lane queue (worker.service.ts) | Workflow starts an activity on the lane's task queue |
| Commit ↔ delivery atomicity | Outbox, `jobId = outbox id` | Outbox kept, but carries **signals** (`wake`/`stop`) to the workflow (§4.3) |
| Lost Redis data | `reconcileOnce` re-queues steps and tasks | Temporal persists activity state; a small `ensureWorkflows` safety net remains (§4.8) |
| Retries 10 s → 30 m ±20 % | `backoffStrategy` + `SCHEDULE_MS` | Activity `RetryPolicy`; `retryAfterMs` → `ApplicationFailure.nextRetryDelay` |
| Watchdog per node | `TIMEOUT_MS`, `AbortSignal.timeout` | `startToCloseTimeout` per node + `heartbeatTimeout` |
| Stop aborts in-flight work | Redis `cmd:<runId>` pub/sub → `abortRun` | Workflow cancels the activity scope → activity `cancellationSignal` |
| Pause | Run status `paused`; claims refuse | Same Postgres status; workflow sees `wait` from `nextAction` |
| Gates (niche, approval, QC, facts, provider, budget) | `waiting_gate` + run `waiting` | Same Postgres state; the workflow waits for a `wake` signal |
| Fan-out per scene | Tasks + outbox per task on `ai-cloud` | Workflow runs N `executeTask` activities in parallel (bounded) |
| Fairness (maxConcurrentRuns) | `fairClaim` + `moveToDelayed` | Same check inside `nextAction`; returns `wait 5–10 s` (§4.6) |
| Deploy safety | Envelope `schemaVersion`, `tooNew` | Worker Versioning + `patched()` + replay tests in CI |
| Periodic jobs (17) | `PeriodicJobs.every` on the `system` lane | Temporal Schedules, overlap policy `SKIP` (Phase 6, optional) |
| Interactive lane | BullMQ + `QueueEvents` | Unchanged at first; optional later (§6) |
| Publish at a time / retry | `publisher.service.ts` polls `nextTryAt` | Optional per-post workflow with durable sleep (§7) |
| Realtime to the browser | Redis pub/sub + Socket.IO | **Unchanged.** Temporal is not a pub/sub system |

## 3. The core design choice: Postgres is the truth, Temporal is the driver

There are two ways to adopt Temporal:

1. **State in the workflow.** The workflow holds the step graph and Postgres becomes a projection of it. This is the
   most "Temporal-native" option, but it rewrites `runs.service.ts` (every command), `engine.service.ts` and most of
   the 80 specs. It also gives us two sources of truth during migration.
2. **State in Postgres, Temporal drives (chosen).** The workflow is a thin, deterministic loop:
   *ask Postgres what to do next → do it as an activity → repeat → wait for a signal when nothing can run*.
   Every state change still happens in `EngineService` transactions with the same conditional updates and lock order
   (run → step → task).

Why option 2:

- All behaviour that already works stays the same: claims, the `jobId` ownership check, idempotent `step_outputs` and
  `ai_usage`, budget settlement, `refreshVideoStatus`, and realtime events emitted after commit.
- The workflow code stays small (about 150 lines), so it rarely changes. That is what keeps Temporal versioning cheap.
- Commands (`pause`, `resume`, `stop`, `retry`, `skip`, `regenerate`, gate resolution, QC/fact overrides) keep their
  current transactions. They only add one outbox row that signals the workflow.
- Rollback is trivial: a run is pinned to one engine, and the BullMQ path stays until Phase 5.

## 4. Workflow design

### 4.1 Names and task queues

- **Namespace:** `creatorflow` (tests use `QUEUE_PREFIX` as a task-queue prefix, so parallel test runs stay
  isolated).
- **Workflow:** `videoRunWorkflow`, id `run-<runId>`, `workflowIdReusePolicy: REJECT_DUPLICATE`, plus
  `workflowIdConflictPolicy: USE_EXISTING` for `signalWithStart`.
- **Task queues (one per lane, same split as docs/29 §4.1):**
  - `cf-orchestration`: the workflow and orchestration-lane activities;
  - `cf-render`: `edit` and `qc`;
  - `cf-ai-cloud`: scene tasks;
  - later `cf-system` and `cf-interactive`.
- **Which queues a process serves:** `WORKER_QUEUES` still decides. The render worker in `docker-compose.prod.yml`
  serves only `cf-render`.

### 4.2 The workflow loop (pseudocode)

```ts
export async function videoRunWorkflow({ runId }: { runId: string }) {
  let woke = false, stopped = false;
  setHandler(wakeSignal, () => { woke = true; });
  setHandler(stopSignal, () => { stopped = true; scope.cancel(); });
  const scope = new CancellationScope();

  for (let i = 0; ; i++) {
    if (stopped) return;
    const a = await orch.nextAction({ runId });          // activity: reads Postgres, may call engine.advance
    switch (a.kind) {
      case 'execute':   await scope.run(() => lane(a.lane).executeStep({ stepId: a.stepId, jobId: a.jobId })); break;
      case 'fanout':    await scope.run(() => runBounded(a.tasks, (t) => ai.executeTask(t), a.parallel)); break;
      case 'wait':      woke = false; await condition(() => woke || stopped, a.recheck ?? '10 minutes'); break;
      case 'terminal':  return;                           // completed / failed / cancelled in Postgres
    }
    if (workflowInfo().continueAsNewSuggested || i > 500) await continueAsNew<typeof videoRunWorkflow>({ runId });
  }
}
```

- `nextAction` returns one of:
  - `execute`: a `queued` step and its `jobId`;
  - `fanout`: the step's `queued` tasks;
  - `wait`: the run is paused, gated, failed, or held by fairness, with a re-check time;
  - `terminal`.
- The `wait` re-check time is a safety net: a lost signal costs at most that delay. Gates use 10 minutes; fairness
  uses 5–10 s.
- `continueAsNew` keeps the history small for runs with many regenerations or long gate waits.

### 4.3 Signals, and keeping the outbox

- A command commits its Postgres change and, **in the same transaction**, an outbox row
  `{ queue: 'temporal', name: 'signal.wake' | 'signal.stop', payload: { runId } }`.
- The relay delivers the row with `signalWithStart(videoRunWorkflow, { workflowId: 'run-<runId>', signal })`.
  - It is idempotent: an extra `wake` only causes one more `nextAction` call.
  - Postgres and Temporal still cannot disagree, which is the guarantee proven in spike S4.
- `RunsService.start` writes `signal.wake` too. `signalWithStart` creates the workflow on first delivery.
- **Stop:** the `stop` signal cancels the activity scope. Activities receive the cancellation through
  `Context.current().cancellationSignal`, which is the same `AbortSignal` the handlers already accept.
  - The Redis `cmd:` channel is no longer needed for runs on Temporal.

### 4.4 Activities: the current processors, moved behind a port

- **Shared runner:** `processStep` and `processTask` in `worker.service.ts` become a transport-neutral `StepRunner`
  (claim → handler → `completeStep` / `gateStep` / `regenerateScenes` / `failStep`). BullMQ and Temporal both call it.
- **Ownership token:** `jobId` keeps its meaning. `enqueueStep` and `enqueueTask` still set `status = queued` and a
  fresh `jobId`; only the dispatch differs:
  - **BullMQ:** an outbox row to the lane queue (today's behaviour);
  - **Temporal:** no per-step outbox row. The workflow picks the step up through `nextAction`, and a `signal.wake`
    row is written once per transaction.
- **Retries:** `RetryPolicy`
  `{ initialInterval: '10s', backoffCoefficient: 3, maximumInterval: '30m', maximumAttempts: 6 }`.
  - `StepError` with `retryable: false` → `ApplicationFailure.nonRetryable`.
  - `retryAfterMs` → `nextRetryDelay`.
  - The activity still records `failed_retryable` with a "retrying automatically" event before it rethrows, so the
    timeline is unchanged.
  - On the last attempt, `failStep(final = true)` or the `no_provider` gate runs inside the activity, which then
    returns normally. The workflow never sees business failures, only "done".
- **Timeouts:**
  - `startToCloseTimeout` comes from `timeoutFor(node)` (same `TIMEOUT_MS`, `STEP_TIMEOUT_SCALE`,
    `RENDER_TIMEOUT_FLOOR_MS`).
  - `heartbeatTimeout: '60s'` on voice, edit, qc and video. Handlers report progress through a `heartbeat()` callback
    passed with the signal.
- **Infrastructure errors** (DB or Redis down) are thrown as plain errors: Temporal retries them, and the claim
  accepts `running`, as today.

### 4.5 Fan-out, regenerate and QC auto-regenerate

- Fan-out: `nextAction` returns the queued tasks. The workflow runs them with a concurrency limit (`AI_CLOUD_CONCURRENCY`
  per run, default 4). `completeTask` → `finishFanOutIfDone` → `advance` stay in Postgres.
- `retry`, `skip` and `regenerate` (including scene and `withClips` variants) keep their current transactions in
  `runs.service.ts` and then emit `signal.wake`.
- `RegenerateScenes` from QC runs inside the activity (`engine.regenerateScenes`). The next `nextAction` sees the new
  pending or queued work.

### 4.6 Fairness across tenants (ADR-011)

- **Now:** `nextAction` runs the same check as `fairClaim`, under the same short Redis lock. If the workspace is at its
  cap and this run is not already executing, it returns `wait` with a 5–10 s re-check.
- **Later:** Temporal's task-queue **priority and fairness keys** (newer servers and Cloud) can replace this. Re-check
  when the server version we deploy supports them.

### 4.7 Tracing, logs and metrics

- **Traces:** `traceparent` travels in the activity input (or through `@temporalio/interceptors-opentelemetry`).
  Activities call `withLogContext(...)` like `jobLogFields`, so NFR-OBS-01 log fields stay.
- **Step metrics:** `cf_step_seconds` and `cf_task_seconds` are observed in an activity interceptor.
- **SDK metrics:** enable them through `Runtime.install({ telemetryOptions: { metrics: { prometheus } } })` and scrape
  them in `ops/observability/prometheus.yml`.
- **Autoscaling:** scale on `activity schedule_to_start_latency` per task queue, which replaces
  `cf_queue_oldest_waiting_seconds`. KEDA has a Temporal scaler for `ops/k8s/autoscaling.yaml`.

### 4.8 Safety net (replaces most of the reconciler)

A periodic `orchestration.ensure-workflows` job (every 5 min) does two things:

- For each `running` or `waiting` run with `engine = 'temporal'` whose workflow is not running (for example after a
  Temporal DB restore), it calls `signalWithStart(wake)`.
- It also runs `budget.releaseStale()`, which stays as is.

The reconciler's step and task re-queue logic is removed for Temporal runs.

## 5. Periodic jobs → Temporal Schedules (Phase 6, optional)

- `PeriodicJobs` gets a third mode, `SCHEDULER=temporal`, behind the same `every(name, ms, fn)` call. Modules don't
  change.
- On boot, it upserts a Schedule `periodic-<name>` with `{ every: ms }` and `overlap: SKIP` that starts
  `periodicJobWorkflow(name)`. That workflow runs one activity on `cf-system`.
- This removes the Redis lease, the handoff loop and the "first tick" skip. Runs show in Temporal UI with history.
- Seventeen jobs use it today: analytics, approval reminders, billing, intel, learning, lifecycle, alerts ×2, backups,
  prune, partitions, retention, schedule, purge, offboarding, motion scratch sweep. `schedule.tick` (the posting
  schedule) is the most valuable to move first.

## 6. Interactive lane (optional)

`InteractiveJobs` can become `client.workflow.execute(interactiveWorkflow, { args, taskQueue: 'cf-interactive' })`
with one activity and `maximumAttempts: 1`. This keeps the "one attempt, the person retries" rule. Temporal adds tens
of milliseconds to a request a person is waiting for. Do this only after Phase 5, and only if we want to drop BullMQ
entirely.

## 7. Publishing (optional)

- A `postWorkflow(postId)` can do the publishing work that `publisher.service.ts` does today by polling `nextTryAt`:
  - sleep until `publishAt`;
  - honour daily limits by sleeping until the next allowed time;
  - poll platform processing with a durable timer.
- It is a good second use of Temporal: it is self-contained, and it removes a poll loop.
- `posts` stays the truth. Hold, reconnect and cancel become signals.

## 8. Infrastructure

**Development (laptop, Windows):**

- Run the Temporal CLI dev server:
  `temporal server start-dev --ip 127.0.0.1 --port 7233 --ui-port 8233 --db-filename .data/temporal.db --namespace creatorflow`
- It can run natively, or as a `temporal` service in `docker-compose.yml` bound to `127.0.0.1` like the other
  services. Confirm the current official image name and tag in Phase 0: the old `temporalio/auto-setup` image was
  deprecated in 2025.
- Add `pnpm infra:up`, and a `dev:temporal` script for the native route.

**Production (decide in §13):**

- **Option A, self-hosted:** the Temporal server on the existing Postgres 16 instance, with its own databases
  (`temporal`, `temporal_visibility`) and its own DB user, plus Temporal UI.
  - Expose the UI only through the existing cloudflared tunnel behind Access.
  - On Kubernetes, use the official Helm chart.
  - Needs upgrades, schema migrations and backups (add them to docs/15 Runbook).
- **Option B, Temporal Cloud:** no server to run; mTLS or API-key auth; billed per action.
  - Rough load at 10,000 videos a month (docs/29 §12): about 13 steps plus 16 scene tasks per run, with signals,
    timers and retries, is about 100–200 actions per run, so about 1–2 M actions a month.
  - Check current pricing before deciding.

**Config (platform/config.ts, zod-validated like the rest):**

- `ORCHESTRATOR` = `bullmq | temporal`, default `bullmq`. It sets the engine for **new** runs.
- `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `TEMPORAL_API_KEY` / `TEMPORAL_TLS_CERT` / `TEMPORAL_TLS_KEY` (optional).
- `TEMPORAL_TASK_QUEUE_PREFIX`, defaulting to `QUEUE_PREFIX`.
- Add every new secret key to the blank list in `test/setup-env.ts`. Tests never get real credentials.

**Health:** `/health/ready` checks the Temporal connection when this process serves Temporal task queues.

## 9. Code layout

```
apps/backend/src/platform/temporal.ts                       client + connection + Runtime (like queues.ts)
apps/backend/src/modules/orchestration/internal/
  dispatch.ts                                               RunDispatcher port: BullDispatcher | TemporalDispatcher
  step-runner.ts                                            claim → handler → complete/gate/fail (from worker.service)
  temporal/
    workflows/index.ts                                      exports videoRunWorkflow (+ periodicJobWorkflow later)
    workflows/run.workflow.ts                               imports ONLY @temporalio/workflow and ./types
    workflows/types.ts                                      Action, signal and activity interfaces (pure TS)
    activities.ts                                           Nest @Injectable: nextAction, executeStep, executeTask
    temporal-worker.service.ts                              one Worker per served task queue (OnApplicationBootstrap)
apps/backend/scripts/bundle-workflows.mjs                   bundleWorkflowCode → dist/workflow-bundle.js for prod
scripts/check-workflow-determinism.mjs                      bans Date.now, Math.random, setTimeout, node:*, prisma, platform/* in workflows/
apps/backend/test/fixtures/temporal-histories/*.json        recorded histories for replay tests
```

- **Dependencies:** pin exact versions of `@temporalio/client`, `@temporalio/worker`, `@temporalio/workflow`,
  `@temporalio/activity`, `@temporalio/common`, and `@temporalio/testing` (dev). Postiz uses `^1.14`; take the latest
  1.x at build time.
- **NestJS wiring:** use our own small module, not `nestjs-temporal-core`. This keeps the platform/ and module
  boundary rules (`check-boundaries.mjs`) and avoids another dependency.
- **The workflow must not import `@cf/shared`'s `pipeline.ts`,** because it pulls in zod. The activity returns
  everything the workflow needs.
- **Migration (next free number; agree it with parallel sessions, about 0070 today):**
  - add `workflow_runs.engine` (`bullmq | temporal`, default `bullmq`, set at `start`);
  - allow `outbox_events.queue = 'temporal'`.

## 10. Phases

| Phase | Scope | Exit criteria | Effort |
|---|---|---|---|
| **0. Spike + ADR** | `spikes/s7-temporal`: dev server on this laptop; 3-node fake pipeline with a gate and a fan-out; kill the worker during a step; restart Temporal; measure RAM and step latency. Write ADR-014 (amends ADR-003). | RAM and latency recorded; crash cases recover with no double charge; owner picks self-host or Cloud (§13) | 2–3 d |
| **1. Foundation** | Dependencies, `platform/temporal.ts`, config + setup-env blanks, compose/dev script, health check, SDK metrics, worker bootstrap per `WORKER_QUEUES`, workflow bundling in `build`, determinism lint in `check:boundaries` | `tsc` clean; boundaries OK; a hello-workflow spec green against the local test server | 3–4 d |
| **2. Engine port (no behaviour change)** | Extract `StepRunner` and `RunDispatcher` from worker.service / engine.service; BullMQ uses them | **All existing specs green** with `ORCHESTRATOR=bullmq`; orchestration coverage ≥ 90 % lines | 3–5 d |
| **3. Run workflow** | Workflow + activities + signals via outbox; pause/resume/stop/gates/fan-out/retry/skip/regenerate/QC auto-regen/fact gate/budget gate/no-provider; fairness in `nextAction`; `ensure-workflows` safety net; `engine` column | phase2–9, multi-video, stage2-lanes and stage4-mcp-tasks specs green under **both** engines (jest matrix); new workflow unit specs with time skipping; chaos: worker killed mid-render, Temporal restart, Postgres restart, lost signal, duplicate signal | 1.5–2 wk |
| **4. Rollout** | `ORCHESTRATOR=temporal` per workspace (internal workspace first, then new sign-ups, then all); runs pinned to their engine; BullMQ runs drain; Grafana panels; Runbook (docs/15) and Operations sections; `load:scale10k` under Temporal | A week of real runs with no stuck runs and no double charges; load test meets the docs/29 §12 targets | 1 wk + soak |
| **5. Retire BullMQ for runs** | Remove the relay → lane queues for steps/tasks, the reconciler's re-queue part, `fairClaim` delay, `tooNew`, the `cmd:` stop channel; update docs/06, docs/07 §3–4 and §6, ADR-003 | Zero BullMQ runs in flight; specs green; Redis still used for realtime, rate limits, caches and (until Phase 6) system/interactive lanes | 2–3 d |
| **6. Optional extensions** | Schedules for periodic jobs (§5); post workflows (§7); interactive lane (§6) | Each one ships and rolls back on its own | 1 wk each |

The total through Phase 5 is about **5–7 weeks for one engineer**. After each phase, add an entry to
docs/21 Progress Log.

## 11. Testing

- **Workflow unit tests:** `TestWorkflowEnvironment.createTimeSkipping()` with mocked activities. Cover:
  - a gate that waits 3 days, then a signal;
  - the full retry schedule (10 s → 30 m);
  - stop during fan-out;
  - `continueAsNew`;
  - fairness waits.
- **Integration:** the existing orchestration specs run against `TestWorkflowEnvironment.createLocal()` (the CLI dev
  server).
  - Start it once in `test/global-setup.ts`.
  - The first run downloads the binary, so cache it for CI.
  - It needs no credentials.
- **Replay tests:** record histories from Phase 3 and Phase 4 runs in `test/fixtures/temporal-histories`.
  `Worker.runReplayHistories` runs on every CI build, so a non-deterministic workflow change fails before deploy.
- **Coverage:** workflow code runs in an isolated VM and does not report to jest coverage. Either exclude
  `temporal/workflows/**` from `collectCoverageFrom` and rely on the replay and time-skipping tests, or add
  Temporal's coverage plugin. Do not lower the 90 % orchestration threshold.
- **Chaos:** add the Temporal cases to `chaos/run-chaos.mjs`: kill a worker, restart Temporal, partition from
  Postgres.
- **Load:** run `load:scale10k` under Temporal.

## 12. Risks

| Risk | Mitigation |
|---|---|
| Non-deterministic workflow code (Date, random, I/O) | Determinism lint; workflows import only `@temporalio/workflow`; replay tests in CI |
| Workflow history too large (long gate waits, many regenerations) | `continueAsNew` on `continueAsNewSuggested` or after 500 iterations |
| Two engines during migration | Engine pinned per run; one `StepRunner` shared by both; jest matrix runs both |
| Temporal outage stops new progress | Postgres state is intact; the outbox holds the signals; `ensure-workflows` re-attaches; the Runbook covers restore |
| Ops load (self-hosted upgrades, schema migrations) | Pin server version; schedule upgrades; or choose Cloud |
| Cost on Cloud | Count actions per run in Phase 0; alert on monthly actions |
| Test speed and Windows dev | CLI dev server runs natively on Windows; reuse one server per jest run |

## 13. Decisions needed from the owner

1. **Go / no-go** after the Phase 0 spike. The current engine is not broken. This is a maintainability and
   operability investment.
2. **Self-hosted (Option A) or Temporal Cloud (Option B)** for staging and production.
3. **Scope:** pipeline runs only (Phases 0–5), or also periodic jobs, publishing and the interactive lane (Phase 6).
4. **New infrastructure:** approval to add a Temporal service to `docker-compose.prod.yml`, `ops/k8s`, backups and
   monitoring.

## 14. What not to do

- Don't move run, step or task state into the workflow. Postgres stays the truth (ADR-003).
- Don't call Prisma, Redis, `Date.now()` or `Math.random()` in workflow code. Use activities and the workflow APIs.
- Don't run one run on both engines, and don't switch a run's engine while it is in flight.
- Don't use Temporal for realtime updates to the browser. Redis pub/sub + Socket.IO stays.
- Don't put LangGraph or any agent loop in charge of the run (docs/29 §14). It may run *inside* one activity.
