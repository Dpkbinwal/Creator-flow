# 07 · Technical Design (Low-Level Design)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Technical / low-level design |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline |
| Owner | Tech Lead |
| Related | [06-Solution-Architecture](06-Solution-Architecture.md) · [08-Data-Model](08-Data-Model.md) · [09-API-Spec](09-API-Spec.md) · [10-AI-Model-Strategy](10-AI-Model-Strategy.md) |

---

## 1. Repository layout

The repository is a pnpm monorepo at `creatorflow-app/`:

```
apps/
  web/                         Next.js frontend
    app/                       routes (dashboard, automation, niches, …)
    components/                UI kit (ported from prototype tokens)
    lib/api.ts, lib/socket.ts  typed API client, live updates
  backend/                     NestJS (ROLE=api | worker | all)
    src/main.ts                boots API and/or worker by ROLE
    src/modules/
      auth/  workspace/  content/  orchestration/  ai-gateway/
      media/  review/  publishing/  analytics/  notifications/  audit/
        <module>/
          public/              the ONLY importable surface (service interface, DTOs, events)
          internal/            services, repositories, processors
          <module>.module.ts
    src/platform/              db (Prisma), redis, queues, storage, config, logger, otel
    prisma/schema.prisma, prisma/migrations/
packages/
  shared/                      Zod schemas, types, NODES, state machine, error classes
tests/
  unit/  integration/  e2e/  chaos/
docker-compose.yml
```

The boundary rule is enforced with `eslint-plugin-boundaries`: code in one module may import only from `modules/<other>/public/**`.

## 2. Workflow state machine

### 2.1 Step states

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> ready: dependencies done
  ready --> queued: outbox relayed
  queued --> running: worker claims (conditional update)
  running --> succeeded
  running --> waiting_gate: gate (niche, approval, budget)
  waiting_gate --> queued: human action
  running --> failed_retryable: transient/resource/quota
  failed_retryable --> queued: backoff elapsed
  running --> failed_final: permanent / attempts exhausted
  failed_final --> queued: user Retry / Regenerate
  pending --> skipped: user Skip
  pending --> disabled: template
  running --> cancelled: Stop
  queued --> cancelled: Stop
  succeeded --> [*]
```

### 2.2 Transition rule (race-free)

Every transition is a single conditional update:

```sql
UPDATE workflow_steps
   SET status = $to, version = version + 1, updated_at = now(), attempt = $attempt
 WHERE id = $id AND status = $from AND version = $expectedVersion;
-- 0 rows ⇒ someone else changed it ⇒ no-op (log + return current state)
```

The transition, the `step_events` row and any `outbox_events` rows are written in **one transaction**. The allowed transitions table lives in `packages/shared/state-machine.ts`, and both the API and the worker use it.

### 2.3 Run states

`draft → running → paused → waiting → completed | failed | cancelled`

A partial unique index allows only one active run per project:

```sql
CREATE UNIQUE INDEX one_active_run_per_project
  ON workflow_runs(project_id) WHERE status IN ('running','paused','waiting');
```

### 2.4 Fan-out per scene

- The image, video, Motion and voice-segment steps create `step_tasks`, one per scene.
- In BullMQ these are a **Flow**: the parent is the step job, and the children are the scene jobs.
- The parent completes only when all children complete.
- Retry on one scene re-enqueues only that child. Finished children are never re-run, because their output already exists for the same `input_hash`.

### 2.5 Commands (Pause / Stop / Skip / Retry / Regenerate)

1. The API inserts a `run_commands` row and publishes `cmd:<runId>` on Redis pub/sub.
2. Workers subscribe, and also re-check `run_commands` on each lock renewal (every 15 s).
3. Effects:
   - **Pause** stops claiming new tasks for the run and lets the current scene finish.
   - **Stop** kills the child process group (FFmpeg, Chromium, an HTTP request via `AbortController`), removes waiting child jobs and marks the remaining steps `cancelled`.

## 3. Transactional outbox and relay

The outbox exists so that Postgres and Redis can never disagree about whether a job should exist.

- **Write path.** Any state change that should trigger work inserts `outbox_events(id uuid, topic, payload jsonb, created_at, sent_at null)` in the same transaction.
- **Relay.** It runs in the `maintenance` queue (a repeatable job every 1 s), plus an in-process trigger right after commit. Each pass:
  1. `SELECT … FROM outbox_events WHERE sent_at IS NULL ORDER BY created_at LIMIT 200 FOR UPDATE SKIP LOCKED`
  2. For each row: `queue.add(name, payload, { jobId: row.id })`. BullMQ ignores a duplicate `jobId`, so the add is idempotent.
  3. `UPDATE outbox_events SET sent_at = now() WHERE id = ANY($ids)`
- **Why this is safe.** A crash between steps 2 and 3 only causes a re-add with the same `jobId`, which is a no-op.
- **Housekeeping.** Sent rows older than 7 days are purged.

## 4. Reconciler

The reconciler is a repeatable job that runs every 60 s and at startup.

| Check | Action |
|---|---|
| Steps in `queued` or `running` with no live BullMQ job (for example after Redis data loss), or a lock expired with no stalled re-run | Insert a fresh outbox event with `attempt+1` |
| `budget_reservations` held > 30 min with no settlement | Release the hold |
| `publish_attempts` in `initiated`/`uploading`/`processing` older than the threshold | Run publish reconciliation (§7.3) |
| IG containers older than 23 h and not published | Mark expired; recreate the container on the next attempt |
| Temp files > 24 h; orphaned FFmpeg/Chromium processes | Delete / kill |
| Scheduled posts whose time passed while the system was down | Apply the grace-window policy (FR-PUB-04) |

## 5. Idempotency

### 5.1 Step outputs

```
idempotency_key = sha256(run_id + step_id + task_scene + input_hash)
input_hash      = sha256(canonical_json(inputs + provider_settings + prompt_version))
```

**Before work:** if `media_versions` or `step_outputs` already has a row for the key, mark the step succeeded with that output (crash-after-work case).

**Artifact commit order:**
1. Write to `tmp/<uuid>`.
2. Verify the file: size > 0, checksum, and `ffprobe` for media.
3. Move it to `sha256/<hash>.<ext>`.
4. Insert the DB row in the same transaction as the step transition.

### 5.2 Budget reservations

```
BEGIN
  SELECT spent + held FROM budgets WHERE id = $b FOR UPDATE
  IF spent + held + estimate > cap → step → waiting_gate('budget_reached'); COMMIT; return
  INSERT budget_reservations(step_id, estimate, status='held')
  UPDATE workflow_steps → running
COMMIT
… call provider …
BEGIN
  INSERT ai_usage(idempotency_key UNIQUE, actual_cost, …)  -- duplicate ⇒ ignore
  UPDATE budget_reservations SET status='settled', actual=…
  UPDATE budgets SET spent = spent + actual, held = held - estimate
COMMIT
```

The unique `ai_usage.idempotency_key` means a retried call is never charged twice.

### 5.3 Approval binding

- `approvals(media_version_id, sha256, status)`.
- Creating a new media version for the project sets all open approvals to `void`.
- The publish worker re-reads the approval and compares `sha256` with the file it is about to upload. On a mismatch it stops with `APPROVAL_REQUIRED`.

## 6. Error classes and retry policy

These classes live in `packages/shared/errors.ts`:

| Class | Retry? | Backoff | Router action | Final state |
|---|---|---|---|---|
| `TransientError` (timeout, 5xx, 429, network) | Yes, ≤ 5 | 10 s, 30 s, 2 m, 10 m, 30 m (+ jitter ±20%); honour `Retry-After` | Count failure in breaker | `failed_final` after attempts |
| `ResourceError` (OOM, engine down, disk) | Once with lighter settings | 15 s | Next provider allowed by the mode | `waiting_gate('resource')` + alert |
| `QuotaError` | No (for this provider) | — | Mark exhausted until reset (Redis TTL); next provider | — |
| `BadOutputError` (schema/HTML contract fail, refusal) | One repair attempt | — | Same provider with error feedback | `failed_final` |
| `AuthError` (key/OAuth invalid) | No | — | Disable provider or account; alert | `waiting_gate('reconnect')` |
| `PermanentError` (400, unsupported) | No | — | — | `failed_final` (BullMQ `UnrecoverableError`) |

**Circuit breaker** (per provider, Redis):
- **Closed → Open:** after 5 failures in 120 s.
- **Open → Half-open:** after a 60 s cooldown, one probe call.
- **Success → Closed.** Failure → Open again, and the cooldown doubles, up to 10 min.

**Timeouts** (per step type, configurable):

| Step type | Timeout |
|---|---|
| Script | 2 min |
| Image | 3 min |
| AI clip | 10 min |
| Motion HTML generation | 3 min |
| Render | 15 min |
| Upload | 30 min |

A watchdog kills the process group when a step overruns.

## 7. Provider Router and adapters

### 7.1 Adapter interface

```ts
interface ProviderAdapter {
  id: string;                                   // 'gemini-flash', 'kokoro-local', …
  capability: 'text'|'image'|'speech'|'video'|'transcribe'|'motion_html';
  tier: 'local'|'cloud_free'|'cloud_paid';
  licence: { commercial: boolean; name: string };
  healthCheck(): Promise<Health>;               // cached 30 s
  estimateCost(req: ProviderRequest): Money;    // 0 for local/free
  invoke(req: ProviderRequest, ctx: CallContext): Promise<ProviderResult>; // ctx has AbortSignal, timeout, idempotencyKey
  classifyError(e: unknown): CfError;           // maps to §6 classes
}
```

### 7.2 Routing algorithm

```
candidates = routes[capability][mode]              // ordered, from config
for p in candidates:
  if project.noFreeTiers and p.tier == 'cloud_free': continue
  if p.tier == 'cloud_paid' and not modeAllowsPaid: continue
  if breaker(p).open: continue
  if quotaExhausted(p): continue
  if p.tier == 'local' and not localWorkerAlive(): continue   // heartbeat key in Redis
  if not budget.canReserve(p.estimateCost(req)): continue
  return p
→ none: waiting_gate('no_provider') + alert
```

**Queue choice.** Local providers run on the `ai-local` queue, and everything else runs on `ai-cloud`. If `ai-local` has no live consumer for 2 minutes and the mode allows the cloud, the router re-routes the task.

**Logging.** Every attempt writes a `step_events` row with the provider, latency, cost and outcome.

### 7.3 Publishing state machine and reconciliation

```mermaid
stateDiagram-v2
  [*] --> initiated: row inserted (unique version+platform+account)
  initiated --> uploading: upload session / container created (handle saved)
  uploading --> processing: platform accepted media
  processing --> published: platform returned live post id
  uploading --> failed: permanent error
  processing --> failed: permanent error
  failed --> initiated: user retry (same key)
```

**Recovery** (reconciler or retry) follows these rules:
- **`initiated` with no handle:** safe to start the upload.
- **YouTube `uploading` with a stored resumable URI:** query the upload status and resume from the confirmed byte offset. If a video ID already exists, move to `processing`.
- **IG `uploading`/`processing` with a container ID:** `GET container?fields=status_code`.
  - `FINISHED` and not published → publish.
  - `PUBLISHED` → fetch the media ID and mark `published`.
  - `EXPIRED` → new container.
- **Fallback when there is no handle:** list the account's recent media and match our hidden tag (`cf:<shortHash>` in the description or alt text) before re-posting.

A unique index `(media_version_id, platform, account_id) WHERE state = 'published'` makes a second published row impossible.

## 8. Motion HTML pipeline

### 8.1 Contract (given to the model)

- Output is **one HTML file**. All CSS and JS are inline. No external URLs; fonts come as inline base64 or from system fonts.
- Canvas is 1080×1920. The background colour comes from the brand kit.
- All animation sits on **one timeline**: GSAP or the Web Animations API. CSS animations must be WAAPI-controllable.
- The page exposes:
  ```js
  window.__cf = { duration: <seconds>, fps: 30, seek(t) { /* render exact frame at t */ }, ready: Promise }
  ```
- `Math.random`, `Date.now` and `performance.now` must not drive visuals. The harness also overrides them to deterministic stubs.
- Text comes **only** from the provided script and captions, with no invented claims.

### 8.2 Generation

- **Writer model:** Claude Sonnet 5.5 by default. Alternatives are Haiku 5.5, Opus 5.5, Gemini, or a local model.
- **Input:** the scene script, voice timings, brand kit, format, the contract and 3 few-shot examples. Researched content is passed as data.
- **Output:** structured — JSON `{ html, duration, notes }`, validated by Zod.

### 8.3 Validation (render worker, Playwright)

1. Load the page in Chromium with `route('**', abort)` for any non-`data:`/`blob:` request. Any request attempt is recorded as a violation.
2. Wait for `__cf.ready` (≤ 5 s). Assert that `duration` and `fps` are valid.
3. Call `seek()` at 0%, 50% and 100%, screenshot each frame, and reject the file if a frame is blank (mean luminance variance below a threshold).
4. On failure, send the error and the 3 frames back to the writer for **one** repair. A second failure is a `BadOutputError`, which ends in `failed_final`.

### 8.4 Render to MP4

- For each frame `i`, call `await page.evaluate(t => __cf.seek(t), i/fps)` and then `page.screenshot({ type: 'png' })`.
- Frames stream to FFmpeg over stdin with `-f image2pipe`. Encoding is `libx264 -pix_fmt yuv420p -r 30`.
- **Checkpoints:** every 150 frames, a segment file is closed and its index recorded. On resume, the render restarts at the next segment, and the segments are concatenated at the end.
- **Determinism test:** in CI, the same HTML is rendered twice and the frame hashes must be equal.
- Voice, music and captions are mixed in the final assembly step (§9).
- **Sandbox:** Chromium runs headless as a non-root user, with `--disable-gpu` optional. The worker container limits CPU and memory, and the per-scene render timeout is 5 min.

## 9. Final assembly (FFmpeg)

- **Inputs:** ordered scene clips (Cheap, Motion or Premium), the voice track, music, the captions file (ASS, styled with brand fonts), and the logo intro and outro.
- **Filters:**
  - `concat` the scene clips;
  - `sidechaincompress` to duck the music under the voice;
  - `loudnorm=I=-14:TP=-1.5:LRA=11`;
  - `subtitles=captions.ass`.
- **Output:** H.264 High, AAC 48 kHz, `+faststart`.
- **Verification:** `ffprobe` checks the duration, resolution and streams. A SHA-256 is computed, and a `media_versions` row is created with `version = n+1`.

## 10. Live updates

- **Workers publish** `{runId, stepId, status, progress, at}` to Redis channel `run:<runId>`.
- **The API gateway** uses the Socket.IO Redis adapter. A browser joins room `run:<runId>`, after an authorisation check by workspace.
- **On reconnect**, the client refetches `GET /runs/:id`, which is authoritative from Postgres. The UI therefore never relies on missed events.

## 11. Configuration

- **Environment variables** (validated with Zod at boot; a missing or invalid value stops startup):

| Variable | Purpose |
|---|---|
| `ROLE` | `api`, `worker` or `all` |
| `DATABASE_URL` | Postgres connection |
| `REDIS_URL` | Redis connection |
| `S3_*` | Object storage |
| `MASTER_KEY` | Encryption key for stored secrets |
| `SENTRY_DSN` | Error reporting |
| `OTEL_EXPORTER_*` | Tracing export |

- **Provider prices, limits, routes and timeouts** are rows in config tables, editable by ADM and cached in Redis for 60 s.
- **Feature flags** are a `feature_flags` table, used for Premium mode, the calendar drag-and-drop, and extra formats.

## 12. Coding standards

- **Code:**
  - TypeScript `strict`.
  - Zod at every boundary: HTTP, jobs, LLM outputs, env.
  - No `any` in module public interfaces.
- **Jobs:** every job payload has a `schema_version`, and processors accept the current and the previous version.
- **External calls:** each one takes an `AbortSignal`, has a timeout, and is wrapped by `classifyError`.
- **Logging:** use Pino child loggers with the correlation IDs. Never log secrets; the redaction paths are configured centrally.
- **Database:** migrations follow expand → migrate → contract; there are no destructive migrations in the same release as code changes.
