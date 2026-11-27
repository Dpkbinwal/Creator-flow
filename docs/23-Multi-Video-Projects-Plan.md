# 23 — Multi-Video Projects: Implementation Plan

Status: P0 decided (ADR-013) · **P1–P7 done** (0025–0028 applied to dev; committed in c764324; end-to-end verified: a scheduled video planned, made, auto-approved and posted at its slot) · open items in §7.4 · 2026-11-27 · Migrations: 0025–0028 (0020 assistant, 0021–0024 reserved by docs/22)

## 1. Goal

Today **one Project = one video**. The goal is:

```
Client: DPK
 └─ Project: "DPK Sales & Branding"           ← brand brief, platforms, accounts, posting schedule
     ├─ Video #1  "Diwali offer – 20% off"    → 09:00  IG + YT + FB
     ├─ Video #2  "Founder story"             → 13:00  IG + YT
     ├─ Video #3  "Customer review"           → 17:00  IG + YT + FB
     ├─ Video #4  ...                         → 21:00
     └─ ... (3–4 per day, every day, until the end date or until paused)
```

A Project becomes a **content stream** for one client: a shared brief, brand settings and posting
schedule. Each **Video** inside it goes through the existing pipeline on its own: idea → script →
storyboard → voice → visuals → edit → QC → client approval → publish → analytics.
The project's **posting schedule** creates videos ahead of time, runs them, and books each one into
a time slot on the right social accounts.

### Out of scope (later)
- Multi-language variants of one video (still one language per video).
- Cross-client campaigns.
- AI choosing the best posting time (v1 uses fixed slots the user picks).

## 2. What the code assumes today (why this is a real refactor)

| Area | Today | Impact |
|---|---|---|
| `Project` | one `topic`, `targetSeconds`, `voice`, `publishAt` | these move to `Video`; Project keeps the defaults |
| Versioned outputs | `@@unique([projectId, version])` on ContentNiches, Storyboard, VoiceTrack; `[projectId, language, version]` Script; `[projectId, sceneNo, version]` MotionVersion; `[projectId, format, version]` MediaVersion | v1/v2 would collide between videos → keys become `videoId` |
| "Latest" lookups | `findFirst({ where: { projectId }, orderBy: { version: 'desc' } })` all over content/production (≈270 `projectId` refs in backend; content.service 69, production processor 29, analytics 19, production.service 18) | each must take `videoId` |
| Runs | `WorkflowRun.projectId`; `POST projects/:id/runs` | a run belongs to one video |
| Billing | "videos this period" = `count(DISTINCT project_id)` from media_versions (`entitlements.service.ts:77`) | must count `video_id`, otherwise a 120-video project counts as 1 |
| Publishing | `Post` has `projectId`, `publishAt` set by hand | `videoId`; `publishAt` comes from the schedule slot |
| Web | `/projects/[id]/(content)/{niche,research,script,storyboard,voice,video,publish}` + `/automation` | those pages move under `/projects/[id]/videos/[videoId]/…` |
| API | 19 `projects/:id/...` routes (ideas, scripts, storyboard, voice, video, versions, runs, analytics …) | new `videos/:videoId/...` routes |

Models that carry `projectId` today: WorkflowRun, ContentNiches, ContentIdea, Script, Storyboard,
MediaAsset, VoiceTrack, MotionVersion, MediaVersion, MediaUpload, Approval, Post, UatFeedback.

## 3. Target data model

### 3.1 New: `Video`

```prisma
enum VideoStatus { planned  producing  in_review  late  approved  scheduled  published  failed  skipped  cancelled }

model Video {
  id            String      @id @default(uuid(7)) @db.Uuid
  workspaceId   String      @map("workspace_id") @db.Uuid
  projectId     String      @map("project_id") @db.Uuid
  clientId      String      @map("client_id") @db.Uuid
  seq           Int                                   // #1, #2 … inside the project
  title         String?
  topic         String?
  ideaId        String?     @map("idea_id") @db.Uuid  // idea it was made from
  targetSeconds Int         @map("target_seconds")    // copied from project defaults, editable
  videoMode     VideoMode   @map("video_mode")
  language      String
  voice         String?
  voiceSpeed    Decimal     @default(1) @map("voice_speed") @db.Decimal(3, 2)
  platforms     Platform[]
  slotAt        DateTime?   @map("slot_at") @db.Timestamptz(3)  // the schedule slot it fills
  status        VideoStatus @default(planned)
  statusReason  String?     @map("status_reason")
  origin        String      @default("manual")       // manual | schedule
  budgetCap     Decimal?    @map("budget_cap") @db.Decimal(12, 6)
  costActual    Decimal     @default(0) @map("cost_actual") @db.Decimal(12, 6)
  createdBy     String?     @map("created_by") @db.Uuid
  version       Int         @default(1)
  createdAt     DateTime    @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime    @updatedAt @map("updated_at") @db.Timestamptz(3)
  project       Project     @relation(fields: [projectId], references: [id], onDelete: Restrict)

  @@unique([projectId, seq])
  @@unique([projectId, slotAt])          // one video per slot → the planner is idempotent
  @@index([workspaceId, status])
  @@index([workspaceId, slotAt])
  @@map("videos")
}
```

### 3.2 New: `PostingSchedule` (one per project)

```prisma
model PostingSchedule {
  id             String    @id @default(uuid(7)) @db.Uuid
  workspaceId    String    @map("workspace_id") @db.Uuid
  projectId      String    @unique @map("project_id") @db.Uuid
  enabled        Boolean   @default(false)
  timezone       String                                   // defaults to client.timezone
  slots          Json                                     // [{ "time": "09:00", "days": [1,2,3,4,5,6,0], "platforms": ["instagram","youtube"] }, …]
  accountIds     String[]  @map("account_ids") @db.Uuid   // which connected accounts to post to
  startDate      DateTime  @map("start_date") @db.Date
  endDate        DateTime? @map("end_date") @db.Date
  leadHours      Int       @default(36) @map("lead_hours")  // how far ahead a video is created and started
  topicSource    String    @default("ideas") @map("topic_source") // ideas | queue
  topicQueue     Json      @default("[]") @map("topic_queue")     // user-entered topics, used first-in-first-out
  approvalMode   String    @default("team") @map("approval_mode")   // team | client  (who reviews)
  autoApprove    Boolean   @default(false) @map("auto_approve")     // toggle: approve when QC passes, no human
  lateDefault    String    @default("post_late") @map("late_default") // post_late | skip — used when nobody answers the late prompt
  lateMaxHours   Int       @default(24) @map("late_max_hours")      // after this, an unanswered late video is skipped
  dailyBudgetCap Decimal?  @map("daily_budget_cap") @db.Decimal(12, 2)
  pausedReason   String?   @map("paused_reason")
  version        Int       @default(1)
  createdAt      DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("posting_schedules")
}
```

### 3.3 Changes to existing models

| Model | Change |
|---|---|
| Project | keeps `title, clientId, videoMode, platforms, language, voice, voiceSpeed, targetSeconds, budgetCap, noFreeTiers, motionWriter` (added by 0021) as **defaults for new videos**; `provider_overrides` (0021) stays project-level; add `brief` (brand/product brief that all videos share); `topic` and `publishAt` become deprecated (kept until P6, then dropped) |
| ContentNiches | stays **per project** (niche/strategy is decided once for the stream) |
| ContentIdea | stays per project = the **idea backlog**; add `videoId String?` (which video used the idea) + `@@index([projectId, videoId])` |
| WorkflowRun | add `videoId` (required after backfill) |
| Script, Storyboard, VoiceTrack, MotionVersion, MediaVersion, MediaUpload, MediaAsset, Approval, Post | add `videoId` (required after backfill; nullable on MediaAsset for project-level assets such as a logo) |
| Unique keys | `[projectId, …version]` → `[videoId, …version]` on Script, Storyboard, VoiceTrack, MotionVersion, MediaVersion |
| AiUsage | add optional `videoId` so cost per video can be shown |

`projectId` stays on all of them (tenant scoping, project rollups, cheap filters).

### 3.4 Migration `0025_multi_video` (one file, safe for existing data)

1. Create `videos`, `posting_schedules`, `VideoStatus` enum.
2. Add nullable `video_id` columns + indexes.
3. **Backfill**: for every project, insert Video `seq = 1` copying topic/targetSeconds/videoMode/language/voice/platforms/publishAt→slotAt; status derived from the latest run / approval / posts. Then `UPDATE <table> SET video_id = v.id FROM videos v WHERE v.project_id = <table>.project_id`.
4. Set `video_id NOT NULL` where required; swap the unique constraints.
5. RLS / tenant policies for the new tables, same as 0016_multitenant.

Ordering note: 0021–0024 are reserved by the parallel session (docs/22). If 0025 is ready first,
coordinate before merging. The dev DB has no `_prisma_migrations` table (see progress log 2026-11-27),
so apply by hand the same way as 0015/0016.

## 4. How it works at runtime

### 4.1 The planner (new `modules/scheduling`)
A `setInterval` tick (`SCHEDULE_TICK_MS`, default 60 s), same pattern as `publisher.service.ts`,
guarded by a Postgres advisory lock so only one worker plans:

```
for each enabled PostingSchedule:
  slots = expand(slots, timezone, now → now + leadHours)        // e.g. next 36 h → 6 slots at 4/day
  for each slot without a Video (unique [projectId, slotAt] makes this idempotent):
     check: plan video limit, daily budget cap, project budget, accounts connected
       fail → create Video(status=skipped, statusReason) + alert, continue
     topic = topicQueue.shift()  or  claim best unused ContentIdea (refill backlog if < 2 days left)
     create Video(origin=schedule, slotAt, platforms from slot)
     start a run for the video, template "topic" (niche/research already done at project level)
```

- **Idea backlog** (on-topic, §9.5): when unused ideas run low, the planner starts a project-level "ideas" run
  (niche + research) grounded on the project title + brief + brand kit, that adds a new set to ContentIdea.
  Each idea gets a relevance score against the project topic; low scores are dropped. Dedup against the
  titles and hooks of the project's existing videos.
- **Approval** (ADR-013): `approvalMode = team` (default) = any team member with Editor+ approves in the app
  (Videos tab, bulk approve); `client` = the batch review link (4.3). Team members can always approve, even in `client` mode.
  **`autoApprove` toggle** (Schedule tab, off by default): approves when QC is `pass`; a `warn`/`fail` video
  falls back to human review. Every approval records who/what approved it (`decidedBy = auto` for the toggle) in the audit log.
- **Publishing**: when a video is approved, Posts are created for `accountIds ∩ slot platforms`
  with `publishAt = slotAt`. The existing publisher, PublishAttempt and idempotency code stay unchanged.
- **Late video** (not approved by `slotAt`, ADR-013): the video becomes `late` and is never dropped silently.
  The client (review link, plus a notification/email) and the team (app, Dashboard "Needs you") both see
  **"This video missed its 09:00 slot — Post now / Skip"**. First answer wins and is audited.
  No answer: once approved it follows `lateDefault` (default **post late**); if still unanswered and
  unapproved after `lateMaxHours`, it is skipped and kept for manual reuse. A skipped video can later be
  dragged onto a free slot.
- **Pause**: the schedule auto-pauses after a disconnected account, an exhausted budget, a plan limit,
  or 3 failed videos in a row. It sends a notification and an alert.

### 4.2 Capacity check: 4 videos/day per project
- **Plan limits (decided §9.7–9.8)**: two checks in `entitlements`:
  - *monthly allowance* `videos` (existing): counted once per video (`count(DISTINCT video_id)`), any platforms.
  - *daily cap* new `videosPerClientPerDay` on each plan (Free 1, Starter 2, Creator 4, Agency 6, Enterprise 6), hard max 6,
    also in `LimitOverrides` (zod `.max(6)`). **Per client, not per workspace** (§9.9): counted as the client's videos
    whose first post goes out that day in the **client's** timezone. There is no workspace-wide daily cap
    (an agency with 10 clients can post up to 60 a day); the monthly allowance still applies to the workspace.
  - The Schedule tab totals slots per day across all of **that client's** project schedules and refuses to save
    a day above the cap ("DPK can post 6 videos a day; these schedules need 8"). The planner checks again
    before creating a video. A manual "Post now" is also refused above the cap, with the next free day offered.
  - **YouTube capacity** is a separate, app-wide limit (§4.4) — the per-client cap does not solve it.
  - The 7-day preview shows "uses ~N of your M videos this period" and warns before the allowance runs out.
- **Platform quotas**: the YouTube Data API default quota (10,000 units/day, ~1,600 per upload) allows
  about **6 uploads/day per Google project**, shared by every client. That limits the whole system
  at scale, so the quota-increase request must be filed early. Instagram allows 50 API posts per 24 h per account (fine).
  The planner reads `ProviderQuota`/platform limits and refuses slots that can't be posted.
- **AI cost**: estimated cost per video × videos/day shown before enabling; `dailyBudgetCap` enforced through `BudgetHold`.
- **Worker load**: 4/day × N projects concurrent runs → add the scheduled-mode scenario to the load test (`apps/backend/load`).

### 4.4 YouTube capacity across all clients (proposed)

The problem: the YouTube Data API quota belongs to **CreatorFlow's Google Cloud project**, not to the user.
The default is 10,000 units/day and an upload costs ~1,600, so **≈6 uploads a day for the whole app** —
one agency with 10 clients at 6/day (60) is 10× over. Also, uploads from an API project that has not passed
Google's API audit are **forced to private**. Instagram/Facebook/Threads limits are per account (IG 50/24 h) and are fine.

Plan, in order:
1. **Google API audit + quota increase (must do, start now, no code).** Submit the YouTube API Services
   audit and quota extension form for the production Google Cloud project. Ask for sizing from the plan
   mix, e.g. 1,000,000 units/day ≈ 600 uploads/day. Free, takes days to weeks. Without the audit, public
   posting to YouTube does not work at all, so this is needed regardless of volume.
2. **Quota ledger + fair YouTube queue (build in P4).** Track units used per day app-wide (`ProviderQuota`,
   resets midnight Pacific). Before an upload, reserve its units. When the day's quota is short, uploads
   wait in a queue ordered by slot time with round-robin across workspaces (same fairness idea as ADR-011),
   so one agency can't use up everyone's quota. The Schedule tab and Dashboard show "YouTube capacity" and
   warn when a slot is likely to post late; Instagram/Facebook posts of the same video go out on time.
3. **Bring your own Google project (Agency + Enterprise, P6 or later).** An agency can enter its own
   Google OAuth client (from its own Google Cloud project with its own quota); its clients' channels connect
   through it, and their uploads use the agency's quota, not CreatorFlow's. Secrets stored encrypted like
   social tokens. Matches the existing "Bring your own model keys" Enterprise feature.
4. **Fallback when quota is gone:** the video is marked "YouTube quota reached — posts at HH:MM" (next reset),
   with a "Download and upload by hand" option that marks the post published once the user pastes the link.

Not allowed: spreading uploads over several CreatorFlow-owned Google projects to get around the quota —
Google's API terms forbid it and it risks losing API access for everyone.

### 4.3 Client review at volume
Reviewing 4 videos a day one link at a time doesn't scale. New **batch review link** per project:
one link lists every video waiting for review (player, script, caption, slot time) with
Approve / Request changes on each, plus "Approve all passing QC". It reuses Approval and ReviewLink
(a ReviewLink gets an optional `projectId` scope instead of a single approval).
Reminders (FR-APR-07) are grouped into one daily digest per client.

## 5. API changes

New (all workspace-scoped, same guards/RBAC as today):

```
GET    projects/:id/videos?status=&from=&to=          list + counts per status
POST   projects/:id/videos                             manual video (topic, slot optional)
GET    videos/:videoId                                 detail (status, slot, cost, latest run, posts)
PATCH  videos/:videoId                                 title, topic, slot, platforms, length, voice
POST   videos/:videoId/cancel | skip | retry
GET    videos/:videoId/{scripts,scripts/:v,storyboard,voice,video,versions,runs,analytics}
POST   videos/:videoId/{runs,scripts,scripts/:v/restore,voice/preview}
PUT    videos/:videoId/{voice,video-mode}
GET    projects/:id/schedule      PUT projects/:id/schedule      POST projects/:id/schedule/{pause,resume}
GET    projects/:id/schedule/preview?days=7          slots the planner would create (dry run)
GET    projects/:id/ideas         (stays project-level; shows which video used each idea)
GET    review/:token              (batch link variant)
```

Transition: the old `projects/:id/<thing>` routes stay for one release and resolve to the project's
**most recent video**, returning `Deprecation` headers. Removed in P6.

Shared types (`packages/shared`): `VideoStatus`, `VideoSummary`, `PostingScheduleBody` (zod),
`expandSlots()` (pure, unit-tested, DST-safe — used by backend planner and web preview).

## 6. Web changes (must match then beat POC-1, per the UI rule)

| Screen | Change |
|---|---|
| Project detail `/projects/[id]` | becomes the **stream hub**: hero (client, schedule on/off, next slot, videos this week, spend vs cap); tabs **Videos · Calendar · Schedule · Ideas · Settings** |
| Videos tab | list/board by status (Planned → Producing → In review → Approved → Scheduled → Published / Failed / Skipped), thumbnail, slot time, platforms, cost; bulk select → approve / skip / reschedule |
| Calendar tab | project-filtered version of the Content Calendar; empty slots show as dashed "will be created"; drag a video onto another slot |
| Schedule tab | slot editor (times × weekdays, platforms per slot), accounts, start/end date, topic source + topic queue editor, approval mode, missed-slot policy, daily budget; live **7-day preview** and capacity check (plan limit, YouTube quota, est. cost) |
| Ideas tab | the backlog: used/unused, "generate more", drag to reorder, pin an idea to a slot |
| Video workspace `/projects/[id]/videos/[videoId]/…` | today's niche→publish pages move here (niche/research links back to project level); breadcrumbs Projects / client / project / Video #12 |
| Old URLs | `/projects/[id]/script` etc. redirect to the latest video |
| Dashboard "Needs you" | adds "N videos waiting for review", "schedule paused", "slot at risk (not approved, < 6 h)" |
| Batch review page `/review/[token]` | grid of pending videos, approve-all-passing-QC |
| New project dialog | choose **Single video** or **Content stream (scheduled)**; stream goes straight to the Schedule tab |

e2e: update the automation/content/approval/publish/video specs for the new URLs; new
`e2e/stream.mjs` (create stream → schedule 4/day → planner creates videos → batch approve → posts booked).

## 7. Phases

| Phase | Scope | Exit criteria | Est. |
|---|---|---|---|
| **P0 Decisions** | confirm open questions §9 | answers recorded in docs/16-ADRs.md (new ADR) | 0.5 d |
| **P1 Schema + backfill** | migration 0025, Prisma models, backfill, shared types | existing data migrates; every project has Video #1; all current jest suites green with no behaviour change | 2 d |
| **P2 Backend: video-scoped pipeline** | content, production, media, approval, publishing, orchestration, analytics, assistant tools, platform-admin take `videoId`; new `videos/*` routes; old routes as aliases; billing counts `video_id` | two videos in one project run in parallel without colliding versions; billing counts 2 | 4–5 d |
| **P3 Web: project hub + video workspace** | project tabs (Videos, Settings), video workspace pages under the new URLs, redirects, breadcrumbs | manual single-video flow works end to end in the new UI; e2e updated and green | 4 d |
| **P4 Scheduling** | `PostingSchedule`, `expandSlots`, planner tick, idea backlog refill, auto-start runs, slot→Post.publishAt, missed-slot policies, auto-pause, alerts | a 4/day schedule over a simulated 3 days creates 12 videos, posts 12 × platforms once each (chaos test: restart worker mid-plan → no duplicates) | 4 d |
| **P5 Review + UI at volume** | batch review link, approval modes, Schedule/Calendar/Ideas tabs, dashboard "Needs you", digest reminders | client approves 4 videos from one link; schedule preview matches what the planner creates | 3–4 d |
| **P6 Hardening + cleanup** | load test scenario (N streams × 4/day), YouTube quota guard, drop deprecated `Project.topic/publishAt` and alias routes, docs (FRD, Data Model, API Spec, UX Spec, Traceability), progress log | load test within NFR targets; docs updated | 2–3 d |

Total ≈ **20–23 dev-days** for one session. P2 and P3 can overlap once P1 lands; P4 needs P2.

### 7.1 As built — P1/P2 notes (2026-11-27)

- **Video settings are overrides.** `videos.title/topic/target_seconds/video_mode/language/voice/voice_speed/slot_at`
  are NULL (platforms `[]`) unless the video sets its own; `platform/videos.ts → settingsOf()` resolves video → project.
  Editing the project (Settings card) therefore still changes every video that has no override — Video #1 of every
  pre-existing project included. Display title: own title, else `<project>` for #1 and `<project> #n` after.
- **Every project has Video #1** (created with the project). Older projects get it lazily (`latestVideo()`).
- **One active run per video** (`one_active_run_per_video`, was per project): a stream's videos are produced in parallel.
- **Old project routes = the project's newest video**, so the current web app keeps working unchanged until P3.
  Project-level `PUT projects/:id/voice` and `/video-mode` still set the project default; the `videos/:videoId/...`
  versions set that video's override.
- **Video Studio route** is `GET videos/:videoId/studio` (`videos/:videoId` is the video detail).
- **Ideas**: one idea serves one video (`content_ideas.video_id`); research auto-claims its top idea for the run's video.
- **Status** (`refreshVideoStatus`) is derived from runs, approvals and posts after each change; `late`, `skipped`
  and `cancelled` are only set explicitly.
- **Safety net kept:** trigger `cf_fill_video_id` attaches rows written with `project_id` only (raw SQL, old scripts)
  to the newest video, creating Video #1 if needed. Drop it in P6 once nothing relies on it.
- Analytics, launch/UAT feedback and AI budgets stay project-level in P2 (per-video rollups come with the P5 UI).

### 7.2 As built — P4 notes (2026-11-27)

- **API**: `GET/PUT projects/:id/schedule` (If-Match honoured), `POST …/schedule/pause|resume`, `GET …/schedule/preview?days=7`,
  `POST videos/:videoId/late-decision {post_late|skip}`, `POST approvals/:id/decision {approve|request_changes, comment}`
  (team approval, ADR-013). Turning a schedule on returns 409 with `details.blockers` (no connected account for a slot's
  platform, the client's daily cap, archived project, no slots); warnings (monthly allowance, YouTube's app-wide daily uploads) don't block.
- **Plan limit** `videosPerClientPerDay` (Free 1, Starter 2, Creator 4, Agency 6, Enterprise 6), super-admin override 0–6,
  never above `MAX_VIDEOS_PER_CLIENT_PER_DAY` = 6. Counted per client per local day (client timezone) over all its videos with a slot.
- **Planner** (`orchestration/internal/schedule.service.ts`, every `SCHEDULE_TICK_MS` = 60 s, Redis lock): per enabled schedule,
  every slot inside `lead_hours` gets a video (`origin = schedule`): topic = next in the topic queue, else the best unused idea
  of the project (claimed for the video), else none → its run starts with research on the project brief. Runs are custom
  pipelines without the niche gate (`research`? `script → story → voice → image → video → edit → qc → approval → publish`),
  started as the team member who last saved / turned on the schedule (`posting_schedules.created_by`, migration 0027).
  A slot over the client's daily cap still gets a **skipped** video with the reason (decided once, visible in the preview).
  Auto-pause: plan limit reached on run start, the owner left the workspace, or the last 3 scheduled videos failed.
- **Auto-approve** (toggle): pending approvals of scheduled videos whose QC is `pass` are approved as
  "Auto-approve (quality check passed)" (audit `approval.auto_approve`); `warn`/`fail` always wait for a person.
- **Late**: past its slot and not approved → `late` ("Missed its slot … Post late or skip?"); late default `skip` skips at once;
  no answer within `late_max_hours` → skipped (run stopped, unpublished posts cancelled, everything kept). A `post_late`
  video publishes immediately when approved (its slot is in the past).
- **Ideas on the brief**: niche, research and script prompts include the project brief (fenced as data) and research gets the
  project's earlier hooks to avoid; repeats are dropped before they enter the backlog.
- **Accounts**: a scheduled video posts to the schedule's chosen accounts (none chosen = the client's newest per platform).
- **Web**: "Posting schedule" card on the project page (times × weekday chips × platform chips, timezone, start/end, topic
  queue, who approves, auto-approve switch, late default, late cut-off, lead time, blockers / warnings, next 7 days with each
  slot's video or "Will be created" / "Over the daily cap"); on the video page a late banner (Post late / Skip) and a
  "waiting for approval" bar (Approve / Request changes with a note).
- **Not in P4** (moved): client batch review link and late-decision from the portal (P5); YouTube quota ledger and fair queue
  (P6: today the publisher's existing `YOUTUBE_DAILY_UPLOADS` hold applies); daily AI budget cap enforcement (stored, not enforced yet).

### 7.3 As built — P5 notes (2026-11-27)

- **Project review link** (migration 0028 `project_review_links`; token shown once, SHA-256 stored, revocable, 1–30 days):
  team `GET/POST projects/:id/review-links`, `DELETE project-review-links/:id` (optional client e-mail and message; the e-mail
  goes through the notifications module); client (no session, `Authorization: Review <token>`) `GET review/batch`,
  `POST review/batch/approvals/:approvalId/decision`, `POST review/batch/videos/:videoId/late-decision`. Every id must belong to
  the link's project (else 404); bad / revoked / expired → 401; same rate limits and bad-token throttle as the single-version portal.
  Client decisions use `ApprovalService.clientDecideOnProject` (same checks as the portal, audited with the link id); late
  answers go through the planner's `lateDecision` (registered as a handler: approval never imports orchestration).
- **Client-approval schedules**: once a day (claimed via `posting_schedules.digest_sent_at`) the client's contact e-mail gets a
  fresh 7-day link when videos wait for review or a late video waits for an answer.
- **Web**: `/review/batch/[token]` (phone first, no app chrome; name asked once and remembered; per video: player, topic, posting
  time, platforms, Approve / Request changes, Post late / Skip; "Done" list for the last 7 days; refreshes every 30 s); project
  page **Client review link** dialog (create, copy once, e-mail, list with when it was opened, revoke).
- **Rest of P5 (done the same day)**: `GET videos/attention` → Dashboard "Needs you" lists late videos without an answer,
  videos due within 6 h and not approved, and paused schedules (with the reason); `GET videos?from&to[&clientId]` (≤ 62 days) →
  the Content Calendar shows scheduled videos that have no posts yet as dashed chips on their slot (and in the day panel, with
  status); `GET projects/:id/idea-backlog` → project page **Ideas** card (unused / all, which video used each, "Make a video"
  creates a video that uses the idea). Choosing an idea from an older research set is allowed now (the backlog is the point).
  Captions per platform: the Publish form already keeps one draft per platform; scheduled videos use the default caption cut to
  each platform's limits.

### 7.4 As built — P6 notes (2026-11-27)

- **Fair YouTube queue**: the publisher's claim orders competing YouTube posts by the workspace's YouTube uploads in the last
  24 h (fewest first), then by slot. Together with the existing app-wide hold at `YOUTUBE_DAILY_UPLOADS` (rolling 24 h), one
  busy workspace no longer takes every freed upload. Other platforms keep slot order.
- **Daily AI budget** (`posting_schedules.daily_budget_cap`): the planner sums today's `ai_usage` (schedule timezone) of the
  schedule's videos; at or over the cap it starts no new video until tomorrow, and the preview says "Today's AI budget is used".
  Runs already going are not stopped (the project budget cap still applies to them).
- **Scale check** (`multi-video-p6.spec.ts`): 24 schedules (6 workspaces × 2 clients × 2 projects; 4 + 2 slots a day per client
  = the cap of 6) → one planner pass plans all 108 videos in ≈ 3.2 s on the laptop, the second pass ≈ 0.6 s and plans nothing.
- **Kept on purpose**: trigger `cf_fill_video_id` (safety net for writers that only know the project; costs one index lookup on
  insert) and `projects.topic` / `projects.publish_at` (they are the defaults Video #1 inherits). The `projects/:id/...` routes stay:
  they mean "the newest video" and the web app still uses them for single-video projects.
- **Docs**: FRD §32 (FR-MV-01…14), Data Model §3.10, API Spec §2.12, Traceability §3.x, UX Spec §8.
- **Still open (outside this plan)**: Google API audit + YouTube quota increase, and bring-your-own Google project (§4.4 steps 1
  and 3); real Instagram / Facebook / Threads publishing (the parallel session's G4); an end-to-end run where a scheduled video is
  made, approved and posted with real renders (tests stub the run start); the production web build on :3000 predates P5.

## 8. Testing

- **Unit**: `expandSlots` (timezones, DST change days, end date, weekday masks), topic picking, missed-slot policies, entitlement maths.
- **Integration (jest)**: backfill on a seeded DB; two concurrent videos in one project; planner idempotency (run the tick twice → same videos); worker crash mid-plan; budget/plan-limit skip paths; approval modes; post booking at `slotAt`.
- **Simulated time**: planner takes a clock injection so a 3-day schedule runs in seconds with the fake providers + `SimPlatformPost` counts.
- **e2e**: updated existing specs + `stream.mjs`; a11y run on the new tabs (both themes).
- Jest/build etiquette with the parallel session: announce before jest runs and `.next-prod` builds.

## 9. Decisions (P0, owner, 2026-11-27 — ADR-013)

1. **Approval:** a team member can approve. `team` is the default; client review is optional per schedule.
2. **Auto-approve:** yes, behind an on/off toggle (off by default; never on QC `warn`/`fail`).
3. **Late videos:** post late by default, and the **client is asked "Post now or Skip?"** (the team can answer too).
4. **Billing:** each video counts as one video against the plan limit.

5. **Ideas stay on the project's topic.** The project name + brief (e.g. "DPK Sales & Branding") is the seed:
   niche discovery, research and every idea are generated *for that topic only* (prompt is grounded on
   project title, brief, client brand kit and the topics of videos already made, so ideas don't repeat).
   The user's own topic list, if any, is used first and must also fit the project; ideas that drift off-topic
   are filtered by a relevance score before they enter the backlog.
6. **Lead time** 36 h ahead — accepted.
7. **Charge per video, monthly allowance.** A plan gives N videos per billing period (e.g. 120). The user
   spreads them however they like across days and projects. One video = one unit no matter how many
   platforms it is posted to. Above the allowance, the existing `overageUsd` per video applies.
8. **Daily cap: at most 6 videos published per day**, set by plan, hard ceiling 6 for every plan
   (super-admin overrides cannot go above 6). Proposed: Free 1, Starter 2, Creator 4, Agency 6, Enterprise 6.
   So "all 120 in one day" is not possible: 120 videos need at least 20 days at 6/day.

9. **Daily cap scope: per client only.** No workspace-wide daily cap. YouTube's app-wide quota is handled by §4.4.

Still open (defaults used unless changed):
- Different captions per platform: UI only (Post already has a caption per row) — in P5.
- Late cut-off `lateMaxHours` 24 h.
