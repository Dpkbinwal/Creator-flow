# Chaos report — orchestration core

Run: 2026-11-26T16:18:31.776Z → 2026-11-26T16:34:29.969Z · harness `apps/backend/chaos/run-chaos.mjs` · real app (`node dist/main.js`, ROLE=api and ROLE=worker as separate processes) · Docker Compose Postgres 16 + Redis 7 (AOF)

Settings: template `topic` (11 enabled steps: start, script, story, voice, image, video, edit, qc, approval, publish, analytics; `image` + `video` fan out to 8 scenes each), `simulate.fakeMedia` (instant media/approval/publish/analytics fakes), FAKE_SPEED=0.4 (video scene ≈ 1 s), AI_CLOUD_CONCURRENCY=2 (scenes per worker at a time), RELAY_MS=200, RECONCILE_MS=2000, RECONCILE_GRACE_MS=1000, WORKER_LOCK_MS=5000, WORKER_STALLED_MS=2000, BACKOFF_SCALE=0.01, LOCAL_VOICE=sim, CH-03 freeze 180 s, QUEUE_PREFIX=`cfchaos-f7fcea`, database `creatorflow_chaos` (schema reset per harness run), rounds: 2.

Every fault is injected while the `video` fan-out step is mid-scene: ≥ 1 scene succeeded, ≥ 1 running and ≥ 2 still queued (waiting in BullMQ). The run is then driven through the client-approval gate via the API.

Baseline (fault-free reference run, completed cleanly): 26 `ai_usage` rows — analytics 1, approval 1, edit 1, image 8, publish 1, qc 1, script 1, start 1, story 1, video 8, voice 2; max rows per call: voice 2.

| Scenario | Round | Fault | Result | Time (s) | Recovery (s) | Outputs | ai_usage | Re-executions (attempt > 1) | Reconciler requeues | BullMQ stalled | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| CH-01 | 1 | `SIGKILL` the ROLE=worker process during `video`; start a new worker | ✅ PASS | 25.8 | 8.9 | 11/11 | 26/26 | 1 (video#1×2) | 0 | 2 | 1 scene(s) finished before the fault were not re-executed; killed with video at running:1 succeeded:1 queued:6; BullMQ events: ai-cloud stalled job 26d3eca4-de4f-4821-b081-7f9489ec2d49; ai-cloud stalled job 1ac1ec3d-0d81-4f7a-a6ef-5862b6da5783; video at fault: running:1 succeeded:1 queued:6 |
| CH-02 | 1 | `SIGKILL` the ROLE=api process during `video`; restart it at the gate | ✅ PASS | 23.8 | 3.4 | 11/11 | 26/26 | 0 | 0 | 0 | API down: worker progressed video succeeded:2 running:2 queued:4 → gate in 7.1 s (start, script, story, voice, image, video, edit, qc succeeded); after API restart GET /runs/:id matches Postgres (waiting / client_approval, all steps + 16 scenes) with the old session cookie; 1 scene(s) finished before the fault were not re-executed; video at fault: succeeded:1 running:1 queued:6 |
| CH-03 | 1 | the only ROLE=worker blocks its event loop 180 s (Atomics.wait, CHAOS_FREEZE_FILE) during `video`; lock 5 s, stalled check 2 s | ✅ PASS | 201.6 | 184.5 (frozen 180.1) | 11/11 | 26/26 | 0 | 0 | 2 | API answered during the freeze: 36 × GET /runs/:id, 0 errors, max 77 ms; video finished 3.9 s after the worker woke up; 2 scene(s) finished before the fault were not re-executed; worker reports its event loop was blocked 180 s; woken worker logged 6 lock/stalled line(s), e.g. { level :40, time :1795710192400, pid :20608, hostname : DESKTOP-KDAK2IU , err : could not renew lock for job 00c6ebd1-e8d6-447d-8f4f-6e9754f6c536 , msg : bullm; froze worker#3 with video at succeeded:2 running:2 queued:4; just before it woke: succeeded:2 running:2 queued:4; BullMQ events: ai-cloud stalled job 8eb9ed2f-0e58-4a00-bde1-5ea8c7a956bc; ai-cloud stalled job 00c6ebd1-e8d6-447d-8f4f-6e9754f6c536; video at fault: succeeded:1 running:1 queued:6 |
| CH-03b | 1 | 2 workers; worker #1 blocks its event loop 180 s during `video`, worker #2 takes over its stalled jobs; #1 then wakes up holding stale jobs | ✅ PASS | 192.3 | 7.7 (frozen 180) | 11/11 | 26/26 | 2 (video#6×2, video#5×2) | 0 | 2 | API answered during the freeze: 36 × GET /runs/:id, 0 errors, max 43 ms; video finished 172.5 s before the frozen worker woke up (taken over by the other worker); 4 scene(s) finished before the fault were not re-executed; worker reports its event loop was blocked 180 s; woken worker logged 6 lock/stalled line(s), e.g. { level :40, time :1795710398864, pid :20608, hostname : DESKTOP-KDAK2IU , err : could not renew lock for job 5118ac6f-7670-4969-8ab9-507ea4a6ac42 , msg : bullm; froze worker#3 with video at succeeded:4 running:4; just before it woke: succeeded:8; BullMQ events: ai-cloud stalled job 5a5411a7-14a2-479c-af40-b48935f53956; ai-cloud stalled job 5118ac6f-7670-4969-8ab9-507ea4a6ac42; video at fault: running:3 succeeded:1 queued:4 |
| CH-01 | 2 | `SIGKILL` the ROLE=worker process during `video`; start a new worker | ✅ PASS | 25.7 | 8.4 | 11/11 | 26/26 | 1 (video#2×2) | 0 | 2 | 1 scene(s) finished before the fault were not re-executed; killed with video at succeeded:1 running:1 queued:6; BullMQ events: ai-cloud stalled job 025893d2-e0fb-4a96-bdcc-029a3c15302f; ai-cloud stalled job 03be6e5f-37c7-4459-8ada-68b9efcdc4c3; video at fault: succeeded:1 running:1 queued:6 |
| CH-02 | 2 | `SIGKILL` the ROLE=api process during `video`; restart it at the gate | ✅ PASS | 23.2 | 3.4 | 11/11 | 26/26 | 0 | 0 | 0 | API down: worker progressed video succeeded:2 running:2 queued:4 → gate in 7.1 s (start, script, story, voice, image, video, edit, qc succeeded); after API restart GET /runs/:id matches Postgres (waiting / client_approval, all steps + 16 scenes) with the old session cookie; 1 scene(s) finished before the fault were not re-executed; video at fault: succeeded:1 running:1 queued:6 |
| CH-03 | 2 | the only ROLE=worker blocks its event loop 180 s (Atomics.wait, CHAOS_FREEZE_FILE) during `video`; lock 5 s, stalled check 2 s | ✅ PASS | 210.6 | 182.7 (frozen 180) | 11/11 | 26/26 | 0 | 0 | 2 | API answered during the freeze: 36 × GET /runs/:id, 0 errors, max 46 ms; video finished 2.3 s after the worker woke up; 2 scene(s) finished before the fault were not re-executed; worker reports its event loop was blocked 180 s; woken worker logged 6 lock/stalled line(s), e.g. { level :40, time :1795710645930, pid :26792, hostname : DESKTOP-KDAK2IU , err : could not renew lock for job 75ef9d92-e5e5-432d-b8f6-c0142e7aef6f , msg : bullm; froze worker#6 with video at succeeded:2 running:2 queued:4; just before it woke: succeeded:2 running:2 queued:4; BullMQ events: ai-cloud stalled job e7941020-ad46-46c4-95b7-e0427f34f165; ai-cloud stalled job 75ef9d92-e5e5-432d-b8f6-c0142e7aef6f; video at fault: succeeded:1 running:1 queued:6 |
| CH-03b | 2 | 2 workers; worker #1 blocks its event loop 180 s during `video`, worker #2 takes over its stalled jobs; #1 then wakes up holding stale jobs | ✅ PASS | 193.3 | 7.3 (frozen 180) | 11/11 | 26/26 | 2 (video#5×2, video#6×2) | 0 | 2 | API answered during the freeze: 36 × GET /runs/:id, 0 errors, max 471 ms; video finished 173.1 s before the frozen worker woke up (taken over by the other worker); 4 scene(s) finished before the fault were not re-executed; worker reports its event loop was blocked 180 s; woken worker logged 6 lock/stalled line(s), e.g. { level :40, time :1795710865467, pid :26792, hostname : DESKTOP-KDAK2IU , err : could not renew lock for job 6971b547-36ca-47a2-9681-45927ee8e239 , msg : bullm; froze worker#6 with video at succeeded:4 running:4; just before it woke: succeeded:8; BullMQ events: ai-cloud stalled job 3c826f06-264d-4115-ac76-4e9de5787d94; ai-cloud stalled job 6971b547-36ca-47a2-9681-45927ee8e239; video at fault: succeeded:1 running:3 queued:4 |

**Overall: PASS** (8/8 scenario runs, baseline ok).

## What “pass” means (checked in Postgres for each run)

- run `completed`; every enabled step `succeeded`; all 16 scene tasks `succeeded`;
- exactly one `step_outputs` row per enabled step (no duplicate assets), none on disabled steps;
- `ai_usage` rows per step exactly equal to the fault-free baseline (26 rows), and no single (step, task) call has more rows than in the baseline — no double charge, nothing lost; `workflow_runs.cost_actual` = sum of `ai_usage.cost`;
- scenes that had already succeeded when the fault hit were never executed again (their `attempt` is unchanged);
- CH-03 / CH-03b: the frozen worker wakes up by itself; the API keeps answering while it sleeps; the run then completes under the same invariants;
- CH-05 / CH-05b: the `video` step finished within 2 min of the fault (docs/12: reconciler rebuilds the queues ≤ 2 min);
- CH-02: while the API was down the worker carried the run to the approval gate; after the restart `GET /runs/:id` matched Postgres exactly;
- no backend process crashed on its own.

**Columns.** *Time* = run start → completed (includes the approval round-trip). *Recovery* = fault → `video` step succeeded (for CH-03 it includes the sleep). *Re-executions* = steps/tasks whose `attempt` > 1, i.e. work that started again after the fault (absorbed by the idempotent outputs/usage tables). *Reconciler requeues* = `reconciler.requeued` events: work whose BullMQ job was gone and was recreated from Postgres. *BullMQ stalled* = `stalled` events on the queues (read by the harness from the Redis event streams): jobs whose lock expired and that BullMQ moved back to waiting.

## Reconciler requeue detail

- **CH-01** (round 1): none
- **CH-02** (round 1): none
- **CH-03** (round 1): none
- **CH-03b** (round 1): none
- **CH-01** (round 2): none
- **CH-02** (round 2): none
- **CH-03** (round 2): none
- **CH-03b** (round 2): none

Process logs: `apps/backend/chaos/logs/processes.log` (overwritten each run); raw results: `apps/backend/chaos/logs/results.json`.

<!-- Hand-written notes below this line are kept when the harness regenerates the report. -->

## Phase 9 notes (2026-11-26, written by hand)

**Command:** `CHAOS_REPEAT=2 node chaos/run-chaos.mjs` (default list CH-01 CH-02 CH-03 CH-03b, each run twice, after one fault-free baseline). Result: **9/9 PASS** (baseline + 8 scenario runs), 16 min wall time.

**What changed in the harness since Phase 2**
- Runs use `simulate.fakeMedia` plus an explicit `topic`. The `topic` template now has 11 steps including approval, publish (no social accounts, so it records the "nothing published" note) and analytics. Spawned processes get `LOCAL_VOICE=sim`, `RENDER_WIDTH=108`, `RENDER_HEIGHT=192`, `AI_SIMULATE=true` and `PUBLISH_SIMULATE=true`.
- The hard-coded `EXPECTED_USAGE = 25` was replaced by a **fault-free BASELINE run**. Its per-step `ai_usage` counts (now 26: Voice records 2 rows per call, speech + timings) are the reference. Every scenario must match them per step, and no single (step, task) may have more rows than in the baseline. The Phase 2 check "rows = distinct (step, task)" would have flagged Voice's legitimate 2 rows as a double charge.
- **CH-03 / CH-03b (new).** `src/platform/chaos.ts` is armed only when `CHAOS_FREEZE_FILE` is set, and never in production. The worker polls that file every 500 ms. When the file appears, the worker blocks its own event loop with `Atomics.wait` for the number of ms written in it: no timers, no BullMQ lock renewals, no socket reads. It then deletes the file. Freeze is 180 s; the lock is 5 s and the stalled check runs every 2 s. The harness subscribes to BullMQ `QueueEvents` from its own process (which never freezes) and counts `stalled` events as proof that stalled detection kicked in.
- Default list: only scenarios that touch the harness's own processes. CH-04/05/05b/06 restart or flush the **shared** Docker Redis/Postgres. They were not run in Phase 9 because the user's dev server uses those containers. Run them only by name, on a quiet machine.
- Hand-written notes below the marker survive regeneration.

**CH-03: the only worker sleeps for 3 min (2/2 PASS)**
- At the freeze: 2 scenes done, 2 in flight, 4 queued. For the full 180 s the run did not move (only one worker). The API answered all 36 `GET /runs/:id` probes (max 77 ms, 0 errors).
- On wake-up the worker logged `could not renew lock` ×2, then `Missing lock for job … moveToFinished` and `… moveToDelayed` for the 2 in-flight scene jobs. Its first stalled check moved both jobs back to wait (2 BullMQ `stalled` events). They ran again, found the task already `succeeded` in Postgres and did nothing: **0 re-executions, 0 extra `ai_usage` rows, 1 `step_outputs` row per step**. `video` finished 2–4 s after wake-up; the run completed after approval.
- No reconciler requeues were needed: the jobs still existed in Redis, only their locks had expired.

**CH-03b: one of two workers sleeps for 3 min (2/2 PASS). This is the dangerous variant: real double execution.**
- Worker #1 froze holding 2 scene jobs. Within about 7 s worker #2's stalled checker took them over (2 `stalled` events) and re-ran them: `video#5×2` and `video#6×2`, attempt 2. It then finished `video` and carried the run to the approval gate, 173 s before #1 woke up.
- Worker #1 then woke up holding the stale jobs. Its writes were refused (`Missing lock` on moveToFinished/moveToDelayed), and the Postgres side stayed idempotent: still **26/26 `ai_usage` rows, no duplicate per call, 11/11 outputs**. Scenes finished before the freeze kept attempt 1.
- In production (lock 60 s, stalled check 30 s), the takeover would happen about 60–90 s into a sleep instead of about 7 s.

**Caveats**
- `Atomics.wait` freezes the main thread only. Worker threads (the Kokoro voice thread) and child processes (FFmpeg, Chromium) keep running. A real laptop sleep also suspends Docker, so Redis TTLs and Postgres timeouts would not advance either. In that sense this freeze is harsher on locks than a real sleep.
- CH-01/CH-02 behaved as in Phase 2. CH-01 recovered in 8–9 s through BullMQ stalled detection (2 `stalled` events); the 1 in-flight scene re-ran (attempt 2) without a duplicate charge. CH-02: the worker carried the run to the gate with the API down, and `GET /runs/:id` matched Postgres after the restart.

## Phase 2 validation history (2026-11-26, written by hand)

| Pass | Settings | Result | Notes |
|---|---|---|---|
| 1 | FAKE_SPEED 0.4, scene concurrency 5, trigger "≥1 done & ≥1 running" | 6/6 PASS | CH-05: 3 requeues, CH-05b: 6 |
| 2 | FAKE_SPEED 0.2, scene concurrency 5, same trigger | 6/6 PASS | **Weak:** CH-04/CH-05 landed as `video` was finishing (recovery 0.6–0.9 s, 0 re-executions, 0 requeues), so they barely tested anything |
| 3 | FAKE_SPEED 0.4, scene concurrency 5, same trigger | 6/6 PASS | **Weak:** CH-05 again had 0 requeues, because all remaining scenes were already active when FLUSHALL ran |
| 4 | FAKE_SPEED 0.4, **scene concurrency 2**, trigger "≥1 done & ≥1 running & **≥2 queued**" | 6/6 PASS | CH-05: 6 requeues, CH-05b: 6 |
| 5 (table above) | same as pass 4 | 6/6 PASS | CH-05: 6 requeues, CH-05b: 7 |

Passes 2 and 3 led to the current settings: every fault now hits scenes that are finished, in flight **and** still waiting in BullMQ, so CH-05 always loses real queued jobs.

**Observations (no application bugs found; no `src/` changes):**
- **CH-01:** recovery takes about 7–10 s. That is BullMQ stalled-job detection (lock 5 s + stalled check every 2 s), not the reconciler. Only scenes that were in flight re-ran (attempt 2). Scenes that had finished kept attempt 1. With the production defaults (lock 60 s, stalled check 30 s), expect roughly 60–90 s.
- **CH-02:** with the API down, the worker carried the run from mid-`video` all the way to the approval gate. The relay and reconciler live in the worker. After the restart, the old session cookie still worked (sessions are stored in Postgres), and `GET /runs/:id` matched Postgres field for field.
- **CH-04:** a graceful `docker compose restart redis` loses nothing: Redis flushes the AOF on shutdown and ioredis queues commands while it reconnects. So far there have been no re-executions or requeues. A hard kill (`docker kill`, which can lose up to 1 s of AOF) has **not** been tested.
- **CH-05 / CH-05b:** the reconciler recreated every lost job (`job was missing; re-queued`) within 4–10 s, far inside the 2-minute budget. BullMQ logs `Missing key for job … moveToFinished` for jobs that were in flight during FLUSHALL. That is harmless: the result had already been committed to Postgres.
- **CH-06:** jobs that hit the restart failed with infrastructure errors. BullMQ retried them (custom backoff), and the relay and reconciler passes logged warnings and continued. No crash, no duplicate output or charge.
- **Not covered here:** CH-03 (worker paused for 3 min) and the other catalogue entries (CH-07+).

## CH-15 — 3 replicas, no duplicate side effects (2026-12-08T07:35Z)

75 s race, ticks: alerts.scan 3 s, alerts.deliver 2 s, backups.scheduled 6 s, ops.prune 10 s, schedule.tick 4 s, retention.tick 10 s. Result: **PASS**

| Check | Result | Detail |
|---|---|---|
| one scheduled backup | PASS | 1 scheduled backup row(s): succeeded |
| one alert per condition | PASS | 3 alerts, 3 distinct keys |
| each alert delivered | PASS | 3/3 delivered |
| one e-mail per alert and admin | PASS | 6 e-mails (expected 6); repeated: none |
| alerts.scan once per tick | PASS | ran 25 times across replicas (12/5/8); at most 30 ticks in 86 s |
| alerts.deliver once per tick | PASS | ran 38 times across replicas (14/13/11); at most 45 ticks in 86 s |
| backups.scheduled once per tick | PASS | ran 12 times across replicas (4/5/3); at most 16 ticks in 86 s |
| ops.prune once per tick | PASS | ran 7 times across replicas (1/2/4); at most 10 ticks in 86 s |
| schedule.tick once per tick | PASS | ran 19 times across replicas (9/4/6); at most 23 ticks in 86 s |
| retention.tick once per tick | PASS | ran 7 times across replicas (3/3/1); at most 10 ticks in 86 s |
| replicas stayed up | PASS | #1: 0 missed health checks; #2: 0 missed health checks; #3: 0 missed health checks |
