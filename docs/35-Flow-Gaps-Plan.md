# 35 — Product Flow Gaps: what a real user hits, and how we close it (Plan)

Status: **Batches 1–4 done** (2026-12-14, 2026-12-15, 2026-12-23, 2026-12-24). All 43 gaps closed; follow-ups are noted in the batch 4 rows.

| Field | Value |
|---|---|
| Scope | The user journey end to end: sign-up → client → project → video → client review → publish → results, plus account, team, settings and ops |
| Method | Three read-only scans of the code, one per stage of the journey, then a completeness check for journeys none of them owned. Every gap was then checked against the code by a separate verifier that tried to disprove it. **43 gaps: 29 confirmed as reported, 14 real with a detail corrected (marked ◐). None were disproved.** |
| Not in scope | Already planned or waiting for the owner: platform reviews, live AI keys, hosting ([29](29-Scale-and-Extensibility-Plan.md) §15); publishing hardening, scheduling ideas, TikTok and LinkedIn ([33](33-Next-Phases-Plan.md)); V4, V11, pgvector, production partitions |
| Effort | **S** under a day · **M** 1–3 days · **L** more than 3 days |
| Severity | **High**: wrong output, data shown to the wrong people, or a dead end in the main flow · **Medium**: friction or a missing expected feature · **Low**: polish |

Paths are relative to the repo root. `be/` means `apps/backend/src/modules/`, `web/` means `apps/web/`, `shared/` means `packages/shared/src/`.

---

## 1. Wrong output, or data shown to the wrong people

### G1 · Regenerating script, storyboard or voice does not rebuild what comes after — High · M
- **What the user sees:** they regenerate the script (or the storyboard, the voice, or pick another research idea). The run reopens, re-makes that one step and completes again. Images, clips, the render and the approval keep their old outputs, so the client reviews a video built from the old script. A storyboard with a different scene count keeps the old scene tasks.
- **Evidence:** `be/orchestration/internal/runs.service.ts:254-264` re-queues only the chosen step; only `node === 'edit'` resets `qc` and `approval`. `engine.service.ts:399` creates scene tasks only when none exist. The storyboard and voice pages show an "out of date" note; nothing flags stale images, clips, render or approval.
- **Fix:** in `stepCommand('regenerate')` for `niche | research | script | story | voice`, set every later enabled step back to `pending` (bump `regen`, clear output) and void the live approval. Regenerating `story` deletes the image and video step tasks so `fanOut` rebuilds them from the new scene count. The Regenerate confirm lists the steps that will rerun.

### G2 · Storyboard edits are ignored by the Video Studio and the render — High · M
- **What the user sees:** editing a scene's prompt, duration, camera, narration or caption saves "Storyboard vN", but "Regenerate scene" and the final render still use the run's original storyboard. Nothing warns them.
- **Evidence:** `be/content/internal/content.service.ts:328-396` saves a new version and never updates the run's story output. `be/production/internal/processor.service.ts:85-93` (`storyboardFor`) reads the run's storyboard; `:123-137` carries over only `videoModeOverride`, `assetId`, `entityIds`. `edit()` (`:477`) uses the run's storyboard for timing but the newest voice track (`:113`), so timing can drift. `production.service.ts:69-71` shows the run's storyboard in the Studio.
- **Fix:** read the video's newest storyboard version in production (`storyboardFor`, `edit`, `production.service.video`). Record on each scene task which storyboard version made it; scenes made from an older version are marked **out of date** in the Studio with a "Regenerate N changed scenes" action.

### G3 · "Make a video" from a saved idea gets overridden — High · S
- **What the user sees:** they pick an idea from the backlog and press Make a video. A run with Research throws the idea away and picks its own; a run without Research demands a typed topic, which then wins over the idea.
- **Evidence:** `web/components/ideas.tsx:28-35`; `be/content/internal/processor.service.ts:211-220` (research clears the chosen idea), `:228-231` (run topic wins); `web/app/(app)/projects/[id]/automation/page.tsx:80-82` requires a topic, though `shared/pipeline.ts:75` makes it optional.
- **Fix:** research keeps an idea the user chose (it still saves its new ideas to the backlog). The script step prefers a user-chosen idea over the project's default topic. The Start run page shows "Writing from idea: …" and does not require a topic when an idea is chosen.

### G4 · Customer admins see installation internals on /ops — High · S
- **What the user sees:** an agency admin sees database, Redis and storage health, job counts for every tenant, disk space, engine install hints and (in the API response) backups. Breaks FR-OPS-01 ("a workspace admin never sees another tenant's or system-wide data").
- **Evidence:** `be/ops/internal/ops.service.ts:50-95` (health, global `queueStats()`, `diskInfo()`, backups) is returned by `GET ops/summary` with `@Roles('admin')` only. The UI hides some cards (`web/app/(app)/ops/page.tsx:93`); the data is still sent. `web/app/(app)/alerts/page.tsx:53,99` tells tenants they see "the whole installation".
- **Fix:** `OpsService.compute` returns health, queues, disk, engines and backups only to platform staff (`platformRole !== 'none'`); those fields become optional in `OpsSummary`. The page shows those cards only when present. Alerts copy says "your workspace".

### G5 · Editors can connect and disconnect client social accounts — High · S
- **What the user sees:** an editor disconnects a client's YouTube account, which holds every scheduled post for it. The permission matrix (docs/11 §RBAC) and the /team page say this is an admin power.
- **Evidence:** `be/publishing/internal/publishing.controller.ts`: `connect/:platform`, `connect-links` (list, create, revoke) and `DELETE :id` carry no role check.
- **Fix:** add policy actions `account.connect` and `account.disconnect` (admin) and assert them on those routes. `web/app/(app)/social/page.tsx` hides Connect, Disconnect and connect-link controls for editors.

### G6 · The dashboard says "All clear" when its data failed to load — High · S
- **Evidence:** `web/app/(app)/page.tsx:259-281` checks only `isLoading`; a failed request leaves the to-do list empty and shows "All clear — No run is waiting on you".
- **Fix:** show an error with Retry when any feeding query failed; show "All clear" only when all succeeded.

### G7 · Late videos, auto-skips and paused schedules happen silently — High · S
- **What the user sees:** the planner marks a video late, skips it after `lateMaxHours` (cancelling its scheduled posts) or switches a schedule off, and nobody is told.
- **Evidence:** `be/orchestration/internal/schedule.service.ts:276-280` (`pause` only audits and logs), `:405-410` (late), `:436-447` (`skip`).
- **Fix:** alert kinds `video_late`, `video_skipped`, `schedule_paused` in `shared/ops.ts`, raised through `AlertsService.raise` (bell, email/Telegram per the workspace's alert settings, mutable), linking to the project.

### G8 · Test-only fault switches are shown to real users and applied by the server — Medium · S
- **Evidence:** `automation/page.tsx:262-275` ("Simulate a failure on scene 5", "Simulate a QC failure") for anyone who can start runs; `:338` always says text steps run on the simulation provider. `runs.service.ts:111` stores `simulate` unchecked; `production/internal/processor.service.ts:158-162,:479` inject the faults on any provider.
- **Fix:** show the section and the footer only when simulation is on; the server drops `simulate.failScene` / `simulate.qcFail` unless AI simulation is on.

---

## 2. Team notifications and client feedback

| # | Gap | Evidence | Fix | Sev · Effort |
|---|---|---|---|---|
| G9 ◐ | The team is not told when a client approves, asks for changes or comments (FR-APR-04, FR-NOT-01). Only open screens update. | `be/approval/internal/approval.service.ts:101-107` (realtime + run gate only), `clientComment` `:440-448`; bell shows alerts only (`web/components/ops.tsx:173,283`) | Notification kinds `approval_approved`, `approval_changes_requested`, `review_comment` raised from `notify()` and `clientComment()`; bell, toast, optional email | Medium · M |
| G10 ◐ | Posts in `needs_decision` (maybe live) and missed slots raise no alert; a successful publish is never announced | `be/ops/internal/alerts.service.ts:315` scans `failed` only; `publisher.service.ts:98-109,:325` | A `publish_needs_decision` rule (resolves when the status changes); an info `post_published` notice with the permalink | Medium · S |
| G11 | Client comments carry only a time, not a scene; the regenerate dialog starts empty | `shared/approval.ts:85`; `web/components/approval.tsx:398`; `video/page.tsx:368` | Map `atMs` to scenes by summed durations; markers on the timeline; pre-fill the scene regenerate box with that scene's open comments | Medium · M |
| G12 | No version compare; comments are lost on a new version | `approval.service.ts:223-229` (new approval per version), `:305` (void copies nothing), `:409-413` (portal plays one version) | Portal serves earlier versions read-only; carry open comments over as "from v1"; "Compare with v1" toggle | Medium · L |
| G13 | The project batch review link has no time-pinned comments and no live links | `be/approval/internal/batch.controller.ts:34-53`; `shared/approval.ts:141-165` | `POST review/batch/approvals/:id/comments`; comments, captions and permalinks on each batch item | Medium · M |
| G14 | Nothing the client receives about results | `be/analytics/internal/analytics.controller.ts` (team-only routes); no results on `clients/[id]` | Short: a Results card on the client page. Full: a report link (token, expiry, revoke), printable page, optional monthly email | Medium · S / L |
| G15 ◐ | The "Client approval due" alert can be muted but never fires | `approval_due` only in `shared/ops.ts:6,23`; `remind()` `approval.service.ts:76-91` needs a due date and an email (matches FR-APR-07) | Raise `approval_due` from `remind()` (24 h before and when overdue); optional default due date per workspace | Medium · S |
| G16 | The publish-failed alert opens the calendar but not the post | `alerts.service.ts:317` links `/calendar?post=`; `web/app/(app)/calendar/page.tsx:51` reads only `clientId` | Read `post`, fetch it, jump to its day and open it | Medium · S |
| G17 | The client cannot be asked to reconnect; connect links cannot be emailed | `publishing.controller.ts:94-98`; no template in `shared/email.ts` | `social.connect_request` email; optional `sendTo` on connect links (default: client contact email); "Ask client to reconnect" | Medium · M |
| G18 | Published posts cannot be taken down | `be/publishing/internal/posts.service.ts:249` ("Published posts are locked."); no `removed` status | `removed` status; `POST /posts/:id/unpublish` via each platform's delete; mark removed when the analytics pull gets "not found" | Medium · M |
| G19 | Send-for-review ignores the client's contact email; its hint says "copy the link yourself" although the server emails it | `web/components/approval.tsx:72,165`; `approval.service.ts:262-269` | Default to the client's contact email; correct the hint; one-click re-send on a new version | Medium · S |
| G20 ◐ | An `alert` live event is emitted that the web never listens for (also from budgets and the gateway) | `accounts.service.ts:405`, `budget.service.ts:130`, `gateway.service.ts:364`; `web/lib/live.ts:26` | Route these through `AlertsService.raise` (`alert.raised`) or drop them | Low · S |

## 3. The production flow

| # | Gap | Evidence | Fix | Sev · Effort |
|---|---|---|---|---|
| G21 | A stopped run is a dead end: Regenerate buttons look usable but fail; there is no Restart (FR-ORC-03) | `runs.service.ts:150,186`; `web/lib/content.ts:153`; `runs/[id]/page.tsx:170` | Block Regenerate on stopped runs with a clear message; `restart` command: new run that reuses finished steps and continues from the first unfinished one | Medium · M |
| G22 | The cost estimate ignores video length and per-scene modes | `be/ai-gateway/internal/gateway.service.ts:373-412` (fixed units, always 8 scenes); `web/lib/content.ts:230-240` | `targetSeconds` and `videoId` on the estimate; scene count from the storyboard or length; per-scene mode pricing | Medium · S |
| G23 | No limit on regenerations (FR-BUD-04) | `runs.service.ts:192-231`; `content.service.ts:374` | Workspace setting for max regenerations per step; `LIMIT_REACHED` conflict; "2 of 5 used" in the inspector | Medium · S |
| G24 ◐ | Lists stop at 50/100; client spend is summed from the 50 newest runs; no bulk actions; no spend column (FR-WS-01). (/runs does have a client filter, applied to those 50) | `runs.service.ts:410-416`; `clients/[id]/page.tsx:46,114`; `projects/page.tsx:31,34` | Cursor + client/project/status filters on `GET /runs`; spend aggregates on the server; searchable pickers; multi-select actions | Medium · M |
| G25 | No time estimate; the render shows an indeterminate bar | `video/page.tsx:568-572`; `runs/[id]/page.tsx:206` | Frame progress from FFmpeg `-progress` and Motion frames; ETA from recent step durations | Low · M |
| G26 ◐ | In multi-video projects the approvals list opens the newest video, and the Studio mode picker shows the project's mode | `approvals/page.tsx:300`; `video/page.tsx:74` (the niche links are correct) | Build links with the video id; read the video's own mode on video routes | Medium · S |

## 4. Account, settings and polish

| # | Gap | Evidence | Fix | Sev · Effort |
|---|---|---|---|---|
| G27 | A mistyped sign-up email can never be fixed; no password change, sessions list or "leave workspace" | `web/app/(app)/settings/page.tsx:114`; `shared/api.ts:50-56`; `auth.controller.ts` | Security section: change email (re-verify, notify old address), change password (revoke other sessions), sessions, leave workspace | Medium · M |
| G28 | Every customer admin gets the operator's go-live checklist (BitLocker, encryption key, chaos tests) | `web/app/(app)/layout.tsx:51`; `shared/launch.ts:33-43`; `be/launch` | Platform-admin only, stored installation-wide; UAT feedback stays per workspace | Medium · S |
| G29 | Settings copy tells customers to edit `.env`, restart the backend or set up SMTP; shows the "All Local" GPU preset and circuit-breaker states | `social/page.tsx:241`; `ops/page.tsx:180`; `components/ai.tsx:27`; `settings/page.tsx:146`; `ai-providers.tsx:121` | Plain status text for tenants; operator hints for platform staff only; hide All Local unless local engines exist | Medium · S |
| G30 ◐ | `/guide` is the engineering document (an end-user help library exists inside the assistant, but no page shows it) | `web/app/(app)/guide/page.tsx:12,48`; `layout.tsx:53` | A `/help` page from the assistant's help articles, filtered by role; engineering guide for platform staff | Medium · M |
| G31 ◐ | An editor at a plan limit is sent to Billing, which they cannot open; /team shows no seats used | `web/components/upgrade.tsx:31-33`; `billing/page.tsx:48-52` | Role-aware dialog ("Tell an admin" notifies owners and admins); a Seats tile on /team | Low · S |
| G32 | Assistant history is lost in a new tab; support tickets are one-way | `web/components/assistant.tsx:17-19,177`; `assistant.controller.ts:19` | Recent conversations list; ticket threads with replies; notice when staff answer | Medium · M |
| G33 ◐ | Media cannot be deleted, renamed or archived (offboarding does erase a client's files) | `be/media/internal/media.controller.ts:24,35,71` | `DELETE /media/:id` (refused while in use), rename, archive | Medium · M |
| G34 ◐ | A hidden Get-started checklist cannot be restored (editors not seeing it is by design, FR-TEN-08) | `web/components/onboarding.tsx:27,50`; `lifecycle.service.ts:99-101` | "Show setup checklist" link that sends `dismissed: false` | Low · S |
| G35 | The phone menu stays in the Tab order when closed; no Escape, no focus handling (WCAG 2.2 AA) | `web/app/(app)/layout.tsx:150-153` | `inert` when closed; Escape; focus in on open and back on close | Medium · S |

## 5. Found by the completeness check

| # | Gap | Evidence | Fix | Sev · Effort |
|---|---|---|---|---|
| G36 ◐ | No self-service account or workspace deletion, and no export that keeps the client (a per-client export exists as the first step of "Export and remove") | `web/app/data-deletion/page.tsx:30`; `platform.controller.ts:348` | "Export data" without the deletion clock; workspace-wide export; owner "Delete workspace" (type the name, 30-day grace) | Medium · M |
| G37 | Editors cannot see or revoke the Claude/MCP apps they connected (the API already returns their own) | `be/auth/internal/oauth.service.ts:304-316`; `settings/page.tsx:25,174-182` | Show Connected apps to every member; API keys and webhooks stay admin-only | Medium · S |
| G38 ◐ | "Use for a project" from an opportunity keeps only the title: the angle, hooks, sources, length and platform are dropped, and the backend never reads the opportunity id | `web/app/(app)/clients/[id]/page.tsx:86,197` | Pre-fill length, platform and a brief from the opportunity; store it on the project and feed its sources into research | Medium · M |
| G39 | A dismissed idea is gone after one click with no undo; only 12 ideas are ever shown | `web/components/intel-card.tsx:29,54`; API supports `status=` (`intel.service.ts:445-448`) | Undo toast; New / Used / Dismissed filter with Restore; show all 30 | Medium · S |
| G40 | In the all-clients calendar, planned videos are placed in the viewer's timezone but posts in the client's (FR-CAL-01) | `calendar/page.tsx:56-57,92,100,302` | Add `clientTimezone` to `VideoBrief` and use it, as posts already do | Medium · S |
| G41 | The "no AI provider" gate tells editors to change settings only admins can change | `runs/[id]/page.tsx:463-465,653,707-731` (the budget gate already branches on role) | Role-aware copy: "Ask an admin to add a key or backup provider" | Medium · S |
| G42 ◐ | AI settings changes are not pushed to open pages (they refresh on tab focus) | `ai-settings.service.ts:47` emits `ai.changed`; not in `web/lib/live.ts:26` | Add `ai.changed` to live events; AI page and run gates refetch | Low · S |
| G43 ◐ | Some source fetch errors are shown raw (refused connection, certificate, parse); DNS and timeouts already have plain text | `be/intel/internal/intel.service.ts:273-279`; `intel-card.tsx:128` | Map error codes to plain sentences; keep the raw text in logs | Low · S |

---

## 6. Order

| Batch | Gaps | Why first | Size |
|---|---|---|---|
| **1** | G1–G8 | Wrong output, data shown to the wrong people, silent automation | ~3–4 days |
| **2** | G9, G10, G15, G16, G19, G20, G23, G37, G39, G40, G41, G42, G43 | One notification path for the team; small fixes | ~1 week |
| **3** | G11, G13, G21, G22, G24, G26, G27, G28, G29, G30, G38 | The feedback loop, agency scale and account basics | ~1–2 weeks |
| **4** | G12, G14 (full), G17, G18, G25, G31–G36 | After the pilot | as needed |

Rules for every batch: a test per fix (backend spec, or a web check where the gap is UI-only), the docs/21 journal entry, the status line here, `check-secrets` and `check-boundaries` before each push.

## 7. Batch log

| Gap | State | Notes |
|---|---|---|
| G1 | ✅ Done | Regenerating niche, research, script, story or voice resets every later step built on it (`REGEN_DOWNSTREAM` in `shared/pipeline.ts`), drops the image and clip scene tasks so they are rebuilt from the new scene count, and closes the open client review (approval void, links revoked). Refused once the publish step finished. The Regenerate dialog and the run page confirm list the steps that will rerun. |
| G2 | ✅ Done | Production reads the newest storyboard in the run's line (`production/internal/storyboard-lineage.ts`): scene tasks, render timing, QC and the Studio. Each picture and clip records the scene fingerprint it was made from; edited scenes show **Out of date** and a "Regenerate N changed scenes" action (new `sceneNos` on the step command). |
| G3 | ✅ Done | Research keeps an idea a person picked (or the schedule claimed) and only adds its new ideas to the backlog. Start run shows "Writing from idea", needs no topic, and no longer sends the prefilled project topic over the idea. |
| G4 | ✅ Done | `/ops/summary` sends health, queues, disk, engines and backups to platform staff only (optional in `OpsSummary`). Workspace admins see their runs, publishing, providers and alerts; copy says "your workspace". |
| G5 | ✅ Done | New policy actions `account.connect` / `account.disconnect` (admin). Connect, connect links and disconnect are admin-only, and the OAuth callback re-checks the role. Editors still list and check accounts; the Social page hides the controls and says an admin connects. |
| G6 | ✅ Done | The dashboard shows a load error with Retry instead of "All clear" when its data fails. |
| G7 | ✅ Done | Alert kinds `video_late`, `video_skipped`, `schedule_paused` (bell, email/Telegram per alert settings, mutable). Late resolves when someone decides; paused resolves when the schedule is turned on again. A person's own skip raises nothing. |
| G8 | ✅ Done | The server ignores `simulate` unless AI simulation is on; Start run shows the rehearsal switches and the simulation note only then. (No automated test: tests always run simulated.) |
| G9 | ✅ Done | Client comments, "asked for changes" and "approved" reach the bell (new kinds `review_comment`, `approval_changes_requested` (medium, so emailed by default), `approval_approved`). Only client decisions notify; a decision made in the app does not. Comments make one notice per review that counts them. Each clears when handled: comments and "due" on a decision, a change request when the team sends a version again or the review closes. |
| G10 | ✅ Done | Alert scan rules: `publish_needs_decision` (high) while a post waits for "publish now or reschedule", resolved when it moves on; `post_published` (info) once per post with the live link (`once` raises never reopen). Done in the alert scan, so the publisher is unchanged. |
| G15 | ✅ Done | `ApprovalService.dueAlerts()` (with the hourly reminder job) raises "Client approval due" a day before, and "overdue" after, with or without a client email; it clears on a decision or when the review closes. The optional per-workspace default due date is not done. |
| G16 | ✅ Done | `/calendar?post=<id>` loads the post, jumps to its day in its client's timezone and opens it; a missing post says so. |
| G19 | ✅ Done | Send for review prefills the client's contact email; the hint says the link is emailed (and empty means copy it yourself); the result says when it was emailed. |
| G20 | ◐ Partly | Budget and gateway alerts now emit `alert.raised` (the event the bell and toasts listen for). `accounts.service.ts` still emits the old `alert` event: another session is editing those lines; its "needs reconnect" alert still arrives from the alert scan. |
| G23 | ✅ Done | Workspace setting `maxRegenerations` (migration 0070, default 10, 0 = no limit, Settings → Workspace). Counts the regenerations a person asked for per step and run (run commands, plus storyboard scene regenerations); steps that rerun because an earlier step changed do not count. `LIMIT_REACHED` 409; "2 of 10 regenerations used in this run" in the Regenerate dialog and the step inspector, and the button stops at the limit. |
| G37 | ✅ Done | Settings → Connected apps for every member (their own apps; admins see the workspace's). API keys and webhooks stay admin-only. |
| G39 | ✅ Done | Dismiss shows "Idea dismissed · Undo"; New / Used / Dismissed filter with Restore; up to 30 ideas. |
| G40 | ✅ Done | `VideoBrief.clientTimezone`; the calendar places planned videos on their client's day, as posts already were. |
| G41 | ✅ Done | The "no AI provider" gate and the inspector note tell editors to ask an admin, and hide "Open AI models" from them. |
| G42 | ✅ Done | `ai.changed` is a live event; the AI page and the run page refetch providers, routes, budgets and usage when it arrives. |
| G43 | ✅ Done | `intel/internal/fetch-errors.ts` maps refused connections, resets, certificate, parser and decompression errors to plain sentences (on add and on each fetch); our own messages pass through; the raw error stays in the log. |
| G11 | ✅ Done | `sceneAt()` and `SceneSpan` in `shared/approval.ts`: each client comment carries `sceneNo` from the render's scene timeline (the edit step's output); the review page, the batch page and the team's approval view get `scenes`. The player shows a scene band and the current scene; comments show "Scene N". Video Studio → Scenes shows open client comments per scene and the Regenerate dialog starts with them. The changes-requested gate names the scenes. |
| G13 | ✅ Done | `POST review/batch/approvals/:approvalId/comments` (same body as the single review, replies allowed). The batch page uses the review player with time-pinned comments, captions and the scene band, and lists each video's posts (scheduled, publishing, live with the link). |
| G21 | ✅ Done | `POST runs/:id/restart` for a stopped run: a new run on the same video keeps every finished and skipped step (same outputs) and finished scene tasks, then continues from the first unfinished step ("Restarted from a stopped run: N finished steps kept"; audit `run.restart`). A failed run is told to retry or skip instead. Step commands on a stopped run say "Restart it to continue". The run page shows a stopped banner with Restart and a "Restarted from" chip. |
| G22 | ✅ Done | The estimate takes `targetSeconds` (or the video's own length) and the newest storyboard: scene count, each scene's seconds and mode (per-scene override), and scenes with their own picture skip the image. Voice and edit scale with length. Start run sends the brief's length and shows "N scenes · S s". The 60 s default is now $3 for a Premium full run (was a fixed 8 × 5 s). |
| G24 | ✅ Done | `GET /runs` pages by cursor with `clientId`, `status`, `q` filters (max 200); `GET /runs/stats` sums runs and AI spend in SQL, per project. /runs uses the stats tiles and "Load more"; /projects pages, shows a spend column, and has multi-select with Set active / Archive. Client pages read the SQL totals. Multi-select on /runs is not done. |
| G26 | ✅ Done | Approvals links open the reviewed video (`videoRoot`), and the Studio mode picker shows the video's own mode when a video is open. (Web only; checked by typecheck and in the app.) |
| G27 | ✅ Done | Settings → Security: change sign-in email (link to the new address, 24 h, migration 0072 `auth_tokens.new_email`; the old address gets a notice), change password (current password required, other devices signed out, notice email), sessions list with sign out one or all others, and Leave workspace (refused for the only owner and for a user's last workspace; the session moves to another workspace). New email templates `auth.change_email`, `auth.email_changed`, `auth.password_changed`. Not available in support mode. |
| G28 | ✅ Done | The launch checklist is installation-wide (migration 0071 moves sign-offs to one installation row) and for platform staff only; customer admins get 403 and no nav item. Audit rows carry no workspace. |
| G29 | ✅ Done | `.env`, SMTP, PUBLISH_SIMULATE and circuit-breaker wording show to platform staff only; customers see "isn't available yet, contact support" or "paused after repeated errors". The All local preset shows only where a GPU is found (or it is already chosen). (Web only.) |
| G30 | ✅ Done | `/help` from the assistant's help library (`GET assistant/help`, admin-only articles hidden from editors, search), grouped by topic, with "Ask CreatorFlow". `/guide` is for platform staff; the nav, QuickFind and Settings → Help point customers to /help. New article on account security; the stopped-run text mentions Restart. |
| G38 | ✅ Done | `opportunityId` on create project (migration 0073 `projects.opportunity_id`): unset length, platforms, topic and brief come from the opportunity (`opportunityDefaults` in `shared/intel.ts`, the same function the form uses to prefill them, editable); the server marks it used. Research reads the opportunity's cited passages first. |
| Alert scan | ✅ | A direct `AlertsService.scan()` call made while the periodic scan runs now waits for it and scans again (before, it returned at once; the longer batch 2 rule set made the alerts test miss its alerts). |
| Tests | ✅ | Batch 3: new `test/flow-gaps-batch3.spec.ts` (12 pass); `launch.spec.ts` rewritten for staff-only; `phase3.spec.ts` estimate now $3 (length-based). Affected suites pass in one run: 16 suites, 163 tests (launch, phase1, phase3, phase5, phase10-tenancy, email-templates, email-templates-api, assistant, g5-approval-pages, multi-video p1/p5, withdraw-review, stage5-intel, batches 1–3).. Batch 2: new `test/flow-gaps-batch2.spec.ts` (7 pass). Batch 2 affected suites pass: batch 1, phase4–6, phase9, g5-approval-pages, multi-video p1/p4/p6, stage4-policy, stage4-oauth, stage5-intel, withdraw-review. Batch 1: new `test/flow-gaps-batch1.spec.ts` (8 tests). Affected suites pass: phase4–7, phase9, multi-video p1/p4/p6, stage4-policy, connect-link, withdraw-review (105 tests). |
| G12 | ✅ Done | A new version's approval starts with the previous reviewed version's open client notes (top-level, unresolved, change requests included), marked "from v1" (migration 0077 `review_comments.from_version`). The portal opens EARLIER reviewed versions read-only (`GET review/versions/:n`, `readOnly: true`, `history[].viewable`); later or never-sent versions stay 404 (TC-APR-04, `phase6.spec.ts` updated). "Compare versions" plays both side by side with the earlier notes. |
| G14 | ✅ Done | Results card on the client page (30-day views, engagement, posts, best post). Admins make report links (`POST clients/:id/report-links`: 7/30/90 days, 1–365 day expiry, revoke; migration 0078 `client_report_links`, token hashed). `/report/<token>` is a printable page (`GET client-report`, `Authorization: Report <token>`) with totals, daily views, best posts and per-video rows, never AI cost. Optional monthly email `client.report` (template; same link, token kept encrypted only for monthly links, one email per calendar month). |
| G17 | ✅ Done | `social.connect_request` email. `POST social-accounts/connect-links/send` (client's contact email or `sendTo`, 409 with neither; token redacted in the outbox) and `POST social-accounts/:id/reconnect-request` (409 for a connected account). Web: "Email it to {client}" on the connect link, "Ask client to reconnect" on accounts that need it. |
| G18 | ✅ Done | `removed` post status (check constraint widened in 0079). `POST posts/:id/unpublish` (new action `post.unpublish`, admin): `delete` calls the adapter (`unpublish?` on PlatformAdapter: YouTube `videos.delete`, Facebook and Threads Graph DELETE; Instagram's API cannot delete), `mark` records a deletion done in the app. Failures answer 409 with `canMark`. The analytics pull marks a post removed when the platform says it is gone. Post dialog: "Delete from {platform}" / "I deleted it on {platform}". Follow-up: live YouTube deletes need the `youtube.force-ssl` scope and Threads `threads_delete`; until those are requested the 409 offers "mark". |
| G25 | ✅ Done | The final FFmpeg encode runs with `-progress pipe:2`; `out_time_us` / output length is stored on the step every 2 s (migration 0076 `workflow_steps.progress`). The run view gives each running step `expectedMs` (median of its last 20 successful runs here, else across workspaces). The Video Studio shows a real bar with "about N min left"; the run page shows the ETA next to the current step. Follow-up: Motion frame progress is not reported yet. |
| G31 | ✅ Done | Editors at a plan limit see "Tell an admin" (`POST alerts/limit-request`, alert kind `limit_request`, one per resource per day) instead of a Billing link they cannot open. /team has a Seats tile (used of plan). |
| G32 | ✅ Done | Assistant history list (recent conversations, reopen one). Support tickets are threads (migration 0075 `support_ticket_messages`, `support_tickets.user_seen_at`): staff reply from /admin/support (reply, reply and resolve, reopen), the user gets the `support.reply` email and an unread badge, reads and answers in Requests; a reply reopens a resolved ticket. |
| G33 | ✅ Done | `PATCH media/:id` (rename, archive / restore; migration 0074 `media_assets.archived_at`), "Archived" filter, `DELETE media/:id` refused with the list of places still using the file (scenes, versions, voice, posts, brand kits, style references…), otherwise the row and its stored object go. Preview dialog has Rename, Archive and Delete. |
| G34 | ✅ Done | A hidden setup checklist leaves a one-line "Setup checklist hidden (n of m done). Show it"; admins also get "Show setup checklist" in Help. |
| G35 | ✅ Done | The phone menu is `inert` while closed, Escape closes it, focus moves into it on open and back to the Menu button on close (`aria-controls`). |
| G36 | ✅ Done | "Export data" on a client: the same zip as "Export and remove" with no deletion and no clock (`export_only`, cannot be used to delete). Settings → Your data: workspace-wide export (every record with a workspace_id, secrets left out; files come with each client's export) and owner "Delete workspace" (type the name, 30 days' grace, cancel, banner on every page; then status `deleted` and sessions end). Migration 0079. The data-deletion page points to both. |
| Tests | ✅ | Batch 4: new `test/flow-gaps-batch4.spec.ts` (15 pass); `phase6.spec.ts` updated for G12 (a newer link opens v1 read-only; v2 and v3 stay closed to older links). Re-run: phase6–10, assistant, connect-link, email templates, offboarding, media, policy, withdraw-review, analytics retention, render, batches 1–2 (160 of 161 pass; phase7 TC-PUB-05 timed out once in the long combined run and passes on its own, 15 of 15). G34 and G35 are UI-only. |
