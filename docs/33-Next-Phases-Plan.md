# 33 — Next Phases: from "built" to live, then beyond (Plan)

Status: **Phase 1 in progress** (2026-12-09). Step 1 (typed publish outcomes) built.

| Field | Value |
|---|---|
| Builds on | [29-Scale-and-Extensibility-Plan](29-Scale-and-Extensibility-Plan.md): Stages 1, 2 and 4–7 are built in code. What remains there waits for the owner, except **Stage 3 publishing maturity (§10)**, which this plan picks up |
| Inputs | docs/29; a code check of `modules/publishing` (2026-12-09); a read of the local reference clones: Postiz, Postly, Remotion, LangGraph |
| Licence rule | **Postiz and Postly are both AGPL-3.0**: use their ideas, never their code. Name the source of each idea in the PR. (docs/29 §14 #5, extended to Postly.) Remotion needs a company licence past 3 employees. LangGraph is MIT |
| Not in scope | Temporal as the workflow runtime ([32](32-Temporal-Workflow-Plan.md), separate decision). The publish classes below map 1:1 onto Temporal failure types if it is adopted |

## Where things stand (checked in code)

| Area | State |
|---|---|
| docs/29 Stages 1, 2, 5, 7 | Built; exit criteria met or waiting for owner steps |
| docs/29 Stage 4 (API keys, OAuth, MCP, skills, webhooks) | Built; exit needs a real Claude client |
| docs/29 Stage 6 (video v2) | Built except V4 and V11 (owner decisions) |
| **Publishing maturity (docs/29 §10.1)** | **Mostly missing**: two error classes only; refresh only at use; whole file in memory (`publisher.service.ts`, `getBuffer`); no pre-flight; AI label only on YouTube; in-memory permalink maps; no TikTok or LinkedIn |
| Track X (platform reviews) | Not submitted (Progress Log 0.A, 0.B) |

## Phase 0 — Owner actions (start now, in parallel with Phase 1)

1. Submit Google verification (with `yt-analytics.readonly`), the YouTube quota extension, Meta Business Verification and App Review.
2. Choose hosting (docs/29 D3): managed Postgres with a pooler and PITR, managed Redis, R2.
3. Fund the provider keys (Anthropic, Gemini, Groq, Cloudflare).
4. Decide D10 (approve the post text too) and D5 (AI label on by default).
5. Recreate the containers (B11).

## Phase 1 — Publishing maturity (code, no approvals needed)

| # | Step | Idea from | State |
|---|---|---|---|
| 1 | **Typed publish outcomes**: `retry`, `unconfirmed`, `reconnect`, `quota_hold`, `bad_content`, `published_with_error`; Retry-After and Meta usage headers honoured | docs/29 §10.1; Postiz `RefreshToken`/`BadBody` failures; Postly "unconfirmed, check before reposting" | ✅ 2026-12-09 |
| 2 | Pre-flight media check against a per-platform spec table (duration, size, aspect, codec, fps, audio, moov first) | docs/29 §10.1 #3 | ⬜ |
| 3 | Streamed, resumable uploads (YouTube 8 MiB chunks with offset probe; Meta rupload with offset); no whole file in memory | docs/29 §10.1 #4 | ⬜ |
| 4 | Proactive token refresh at ~80 % of lifetime (a scheduled `publish` job); Threads 90-day permission warning | docs/29 §10.1 #2; Postiz refresh workflow | ⬜ |
| 5 | Send every platform's AI label; send first comment and cover (stored today, unused) → uses `published_with_error` | docs/29 §10.1 #5 | ⬜ |
| 6 | Disconnect revokes at the platform; Meta deauthorize callback; move the in-memory caption/permalink maps to the database | docs/29 §10.1 #6 | ⬜ |
| 7 | Per-platform publish concurrency, so one platform's backlog never blocks another | Postiz (one task queue per provider) | ⬜ |
| 8 | Quota ledger per platform and account; "bring your own Google Cloud project" for agencies | docs/29 §10.2 | ⬜ |
| 9 | Chaos and checklist tests: crash after accept, revoked token, 3 replicas (docs/29 §10.3) | docs/29 §10.3 | ⬜ |

### Step 1 design (built)

- `publishing/internal/publish-errors.ts`: `PublishError` extends the shared `StepError`, so other callers still read the usual class. `reconnect` → AuthError (token refresh treats it as a refusal), `quota_hold` → QuotaError (refresh treats it as "try later"), `retry`/`unconfirmed` → TransientError.
- **Adapters.**
  - Meta: 190/102 → `reconnect`. Rate codes → `quota_hold` for `estimated_time_to_regain_access`, else 15 min. IG cap (9/2207042) → `quota_hold` 1 h. 5xx → `retry`.
  - YouTube: `quotaExceeded`/`dailyLimitExceeded`/`uploadLimitExceeded` → `quota_hold` until midnight Pacific. 401 (not the token endpoint), `authError`, `insufficientPermissions` → `reconnect`. 429/5xx → `retry` with Retry-After.
  - A missing token or a Page no longer shared → `reconnect`.
- **Publisher.**
  - `reconnect` flags the account (`AccountsService.flagReconnect`, once, audited) and holds the post. No retry is used.
  - `quota_hold` holds until the reset. No retry is used.
  - A `retry` on the publish call itself becomes `unconfirmed`. The next try looks the post up by its tag before publishing again. The marker survives later retries.
  - An `unconfirmed` post that runs out of tries goes to `needs_decision`, never `failed`: it may be live.
  - A person's retry resets the try count.
- **Tests.** `test/publish-classes.spec.ts` covers the mapping, the helpers, and the four publisher paths. g4-meta, youtube and phase7 TC-PUB-04 were updated for the new classes.

## Phase 2 — Go live (docs/29 Stage 3 exit; as approvals land)

1. One real video per mode (Cheap, Motion, Premium) with live providers.
2. One unlisted live publish per approved platform, with a real post id.
3. 72 h analytics stored automatically.
4. docs/29 §10.3 checklist per platform.
5. Two pilot clients.
6. A real Claude client over OAuth (closes docs/29 Stage 4).

## Phase 3 — Scheduling ideas not yet in docs/29 (after the pilot)

1. **Wall-clock time plus an IANA zone per client** for slots, so a 6 pm post stays 6 pm across DST. *(Postly `lib/schedule.js`)*
2. **Recurring slots** ("Mon/Wed/Fri 18:00 on IG"):
   - drafts are written 24 h ahead under a unique `(schedule, slot_key)`, editable before they go out;
   - the learning loop's best-time output feeds them. *(Postly automations)*
3. **Link tracking**: a `/r/:id` redirect with UTM tags; clicks join the post's outcome. *(Postly `/r/[id]`, Postiz short-link providers)*
4. **Delayed first comments and threads.** *(Postiz)*
5. *Owner decision:* an aggregator (Zernio-class) as a bridge while platform reviews are pending. It costs money, and a third party holds client tokens.

## Phase 4 — More platforms (docs/29 D9)

1. **TikTok**:
   - Inbox upload first;
   - Direct Post after the audit.
2. **LinkedIn**: only on client demand.
3. **The social connector contract** (docs/31; shaped like Postiz's `IAuthenticator` + `ISocialMediaIntegration`), so Pinterest, X or Bluesky can be added cheaply later.

## Phase 5 — Leftovers from docs/29

- pgvector image → embeddings and hybrid search.
- V4: a commercially licensed image provider that keeps references, or a ComfyUI GPU box (closes the Stage 6 character check).
- V11: Remotion pilot (D6). Only for human-written templates, after the licence decision.
- LangGraph stays, at most, inside one step (docs/29 §14 #1).
- Production partitions and a real read replica.

## Order

- Phases 0 and 1 run together.
- Phase 2 starts as each approval arrives.
- Phases 3–5 come after the pilot.
- docs/29 §14 #6 still holds: no new admin or billing features before Phase 2 is done.
