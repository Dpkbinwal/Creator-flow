# 03 · Functional Requirements Document (FRD)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Functional Requirements (FRD) |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline, ready for review |
| Owner | Product Owner, with the Tech Lead |
| Related | [02-PRD](02-PRD.md) · [04-NFRD](04-NFRD.md) · [07-Technical-Design](07-Technical-Design.md) · [09-API-Spec](09-API-Spec.md) · [17-Traceability-Matrix](17-Traceability-Matrix.md) |

---

## 1. Conventions

- **Requirement IDs:** `FR-<MODULE>-<nn>`.
- **Priority:** **M** = Must, **S** = Should, **C** = Could.
- **Acceptance criteria** use *Given / When / Then* where useful. Each requirement maps to tests in [17-Traceability-Matrix](17-Traceability-Matrix.md).
- **Roles** (workspace roles rank OWN > ADM > EDT; a route open to ADM also admits OWN):
  - **OWN**: Owner of a workspace: everything an admin can do, plus transferring ownership
  - **ADM**: Admin
  - **EDT**: Editor
  - **CLR**: Client Reviewer, via a signed link
  - **PSU** / **PSA**: platform support / platform super admin. These are CreatorFlow staff, a platform role separate from any workspace role (ADR-010).

## 2. Module map

| Module | Code | Screen(s) |
|---|---|---|
| Authentication and access | AUTH | Login, Team |
| Workspace, clients, brand kits | WS | Settings, Team |
| Orchestration (pipeline) | ORC | Automation Studio, Dashboard |
| Niche discovery | NIC | Niche Discovery |
| Content research | RES | Content Research |
| Script | SCR | Script Studio |
| Storyboard | SB | Storyboard Studio |
| Voice | VO | Voice Studio |
| Video: common, Cheap, Premium | VID | AI Video Studio |
| Video: Motion mode | MOT | AI Video Studio (Motion tab) |
| Edit and render | REN | AI Video Studio (Edit tab) |
| Quality control | QC | AI Video Studio (QC tab) |
| Media library | MED | Media Library |
| Client approval | APR | Client Approval, Review portal |
| Publishing and social accounts | PUB | Social Accounts |
| Content calendar | CAL | Content Calendar |
| Analytics | ANL | Analytics, Dashboard |
| AI providers and Local/Cloud toggle | AI | AI Model Settings |
| Budgets and cost | BUD | AI Model Settings, Dashboard |
| Notifications and alerts | NOT | Topbar, email/Telegram |
| Settings and appearance | SET | Settings |
| Operations | OPS | Ops page, Bull Board |
| Audit | AUD | Settings → Audit |
| Tenancy, sign-up and invites | TEN | Sign up, Verify email, Reset password, Invite, workspace switcher, Team |
| Billing and plans | BIL | Billing & usage, Invoice |
| Plan enforcement and fairness | ENT | Upgrade dialog, Billing (limits) |
| Platform administration | PLAT | Admin Panel (`/admin`), support view |
| Go-live readiness and compliance | GA | Launch readiness, UAT card, Publish (AI label), Privacy / Terms / Data deletion |

---

## 3. Authentication and access (AUTH)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-AUTH-01 | Team members sign in with email and password. Sessions expire after 7 days of inactivity. | Wrong password 5 times → locked for 15 minutes. A logout ends the session on that device. | M |
| FR-AUTH-02 | Workspace roles are OWN, ADM, EDT and CLR, ranked OWN > ADM > EDT. Each role sees only what it is allowed to see (see the RBAC matrix in [11-Security-Privacy](11-Security-Privacy.md)). | Given an EDT, when they open AI Model Settings → Keys, then key actions are hidden and the API returns 403. An OWN passes every ADM route. | M |
| FR-AUTH-03 | ADM can invite, deactivate and change the role of members. Invites are links; deactivation applies to one workspace only. | An invite is a single-use link valid for 72 h; re-inviting the same email replaces the old link. A role change or deactivation revokes the member's sessions for **that workspace only**. Invites can grant ADM or EDT, never OWN. | M |
| FR-AUTH-04 | Client reviewers use a **signed, expiring, revocable link** scoped to one project version. No account is needed. | An expired or revoked link shows "Link no longer valid". A link for v3 cannot open v2 or other projects. | M |
| FR-AUTH-05 | All data is scoped to a workspace, so users never see another workspace's data. | Cross-workspace ID access returns 404. | M |

## 4. Workspace, clients, brand kits (WS)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-WS-01 | Create and edit clients: name, contact, default platforms, language and timezone. | Client list shows active projects and spend this month. | M |
| FR-WS-02 | Brand kit per client: logo, colours, fonts, tone of voice, banned words, default voice and music style. | Script, Motion HTML and captions use the brand kit. Banned words are flagged in QC. | M |
| FR-WS-03 | Workspace defaults: video mode (Cheap/Motion/Premium), AI run mode, budget, approval due time, publish grace window. | A new project inherits the defaults. Each one can be overridden per project. | M |
| FR-WS-04 | Projects: client, title, video mode, target platforms, publish date, status, "no free tiers" flag. | A project with "no free tiers" never routes to a free-tier provider (verified in the router tests). | M |

## 5. Orchestration / Automation Studio (ORC)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-ORC-01 | A run has 13 steps: Start → Niche → Research → Script → Storyboard → Voice → Images → Video → Edit/Render → QC → Client approval → Publish → Analytics. | The canvas shows every step with its status: pending, queued, running, done, waiting, failed, skipped or disabled. | M |
| FR-ORC-02 | Templates: Full pipeline, Script + voice only, Topic → publish, and Custom (choose which steps are on). | Disabling a step marks it *disabled*. **Turning Publish on always turns Approval on too.** | M |
| FR-ORC-03 | Run controls: **Start, Pause, Resume, Stop, Restart**. | Pause takes effect at the next scene boundary within 15 s. Stop kills running child processes within 10 s and marks remaining steps *cancelled*. | M |
| FR-ORC-04 | Step controls: **Retry, Skip, Regenerate, Edit output**. | Regenerate creates a new version and keeps the old one. Skip is not allowed for Approval when Publish is on. | M |
| FR-ORC-05 | **Gates** pause the run until a human acts: niche selection, client approval, and "budget reached". | The run shows *waiting* with a clear call to action. Nothing downstream starts. | M |
| FR-ORC-06 | Scene-level work: image, video and Motion steps run one task per scene. A failed scene can be retried alone. | Given scene 5 of 8 fails, when the user clicks Retry, then only scene 5 reruns. | M |
| FR-ORC-07 | Live status updates on the canvas, run log and dashboard without a page refresh. | Status change visible in the UI ≤ 2 s after it happens. | M |
| FR-ORC-08 | Run log: time-stamped events per step (started, provider used, retry, fallback, cost, error). | The log can be filtered by step. An error row shows its error class and message. | M |
| FR-ORC-09 | Only one active run per project. | A second Start shows "A run is already active". | M |
| FR-ORC-10 | Automatic recovery: after a crash, restart or laptop sleep, runs continue from the last finished scene **without duplicate outputs or charges**. | Chaos tests CH-01 to CH-05 pass. | M |
| FR-ORC-11 | Inspector panel: inputs, outputs, provider, cost, duration and attempts for the selected step. | Opens on click. Shows the last 3 attempts. | S |

## 6. Niche discovery (NIC)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-NIC-01 | Generate 10 niche suggestions for a client. Each has a score (0–100), audience, competition, monetisation and example formats. | Results appear in ≤ 60 s in Hybrid mode and are validated against the schema. | M |
| FR-NIC-02 | The user selects one niche (gate). Optionally they can lock a niche for the client, so later runs skip this step. | After selection, the run resumes automatically. | M |
| FR-NIC-03 | Regenerate the suggestions with optional guidance text. | A new set is stored as a new version. | S |

## 7. Content research (RES)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-RES-01 | Produce 10 ideas for the chosen niche, each with a hook, angle, format and a "why now" signal. | Each idea cites its trend source (YouTube search or Google Trends) where available. | M |
| FR-RES-02 | Researched web content is used as **data only**, never as instructions to the model. | Prompt-injection test (TC-SEC-04) passes. | M |
| FR-RES-03 | The user can pin or choose an idea. Otherwise the top-scored idea is used automatically. | The choice is recorded in the run log. | M |

## 8. Script (SCR)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-SCR-01 | Generate a script with hook (≤ 3 s), body, CTA, an on-screen caption per scene, a scene split, and a target length. | Output validated with the JSON schema. Estimated spoken length is within ±10% of the target. | M |
| FR-SCR-02 | Languages: English and Hindi at minimum, plus any language the chosen model supports. Translation keeps the timing. | Language can be chosen per project. | M |
| FR-SCR-03 | Inline editing, versions, compare, and restore a version. | Each save is a new version, and the diff view highlights changes. | M |
| FR-SCR-04 | Brand-kit tone and banned words are applied. | A banned word produces a warning before Storyboard starts. | S |

## 9. Storyboard (SB)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-SB-01 | One scene card per script scene: duration, image/video prompt, camera, movement, transition, character flag, and video mode override. | Durations add up to the script length within ±0.5 s. | M |
| FR-SB-02 | Edit or regenerate a single scene. | Other scenes are not changed. | M |
| FR-SB-03 | Consistent character: reference description and image reused across scenes. | The character reference is attached to every scene flagged as a character scene. | S |

## 10. Voice (VO)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-VO-01 | Pick a voice (provider, voice, language, speed, pitch) and preview a sample sentence. | Preview plays within 5 s with a local or cloud provider. | M |
| FR-VO-02 | Generate the full voice-over and produce word-level timings (via speech-to-text alignment). | A WAV/MP3 file and a timings JSON are stored. Timings drift < 100 ms. | M |
| FR-VO-03 | Regenerate a single line without regenerating the whole track. | Only that segment changes, and the track is re-joined. | S |

## 11. Video: common, Cheap and Premium (VID)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-VID-01 | **Video mode per project and per scene**: Cheap, Motion or Premium. | The mode is shown on each scene card. The cost estimate updates instantly. | M |
| FR-VID-02 | **Cheap mode:** create an image per scene (local FLUX or cloud), then add motion (zoom/pan) with FFmpeg. Optionally use a matching stock clip from Pexels or Pixabay. | Each scene clip matches its duration ±1 frame. | M |
| FR-VID-03 | **Premium mode:** an image-to-video or text-to-video clip per scene through the selected provider. | Clip stored with its provider, cost and seed. A failed clip can be retried per scene. | S |
| FR-VID-04 | Cost estimate before running, and actual cost after. | Estimate shown on the Start dialog; the actual cost appears on the run. | M |
| FR-VID-05 | Scene thumbnails and per-scene status in the Video Studio. | Failed scenes show a reason and a Retry button. | M |

## 12. Video: Motion mode (MOT)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-MOT-01 | The AI writes **one self-contained animated HTML file** per scene (or for the whole video), using the script, the voice timings, the brand kit and the format (1080×1920, 30 fps). | The file has no external network requests and passes the contract checks (FR-MOT-03). | M |
| FR-MOT-02 | The model that writes the HTML can be chosen: Claude Sonnet 5.5 (default), Claude Haiku 5.5, Claude Opus 5.5, Gemini, or a local LLM. | The setting is on AI Model Settings and can be overridden per project. | M |
| FR-MOT-03 | **Contract checks:** the page loads, it exposes `window.__cf = {duration, fps, seek(t)}`, it makes no network calls, and test frames at 0, 50 and 100% are not blank. | If a check fails, there is one automatic repair attempt. If that also fails, the step fails with the reason shown. | M |
| FR-MOT-04 | **Preview** in a sandboxed player with play, pause and a scrub bar. | The preview cannot access app cookies or storage; it is sandboxed and on a separate origin. | M |
| FR-MOT-05 | **Download HTML**. | Downloads the exact HTML used for the render. | M |
| FR-MOT-06 | **Download MP4**: render the HTML frame by frame to 1080×1920 at 30 fps, with the voice, music and captions mixed in if chosen. | Two renders of the same HTML give identical frames. A 60 s video renders in ≤ 3 minutes on the laptop CPU. | M |
| FR-MOT-07 | Edit the text or colours, then regenerate the HTML. | A new version is created and the old one is kept. | S |
| FR-MOT-08 | Motion scenes can be mixed with Cheap and Premium scenes in one video. | The final render joins all scene clips in order. | M |

## 13. Edit and render (REN)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-REN-01 | Assemble the scene clips, voice, music (with auto-ducking), burned-in captions (brand font), and logo intro and outro into a 9:16 MP4. | Output is H.264 + AAC, 1080×1920, 30 fps, at −14 LUFS ±1. | M |
| FR-REN-02 | Timeline view: scenes, voice, music and captions; trim scene start and end; swap music. | A change triggers a re-render of only the final assembly. | S |
| FR-REN-03 | Each render is an **immutable media version** with a SHA-256 checksum. | Re-rendering creates v(n+1). Old versions stay downloadable. | M |
| FR-REN-04 | Optional extra formats: 1:1 and 16:9. | Each format is its own media version. | C |

## 14. Quality control (QC)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-QC-01 | Automatic checks: duration, resolution, fps, loudness, silence gaps > 1.5 s, black or frozen frames, caption sync, banned words, captions inside safe areas, file size within platform limits. | Each check is pass, warn or fail, with details. | M |
| FR-QC-02 | A *fail* blocks sending for approval unless an ADM or EDT overrides it with a reason. | The override is written to the audit log. | M |

## 15. Media library (MED)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-MED-01 | Browse all assets (images, clips, audio, Motion HTML, renders) by client, project, type and date. | Thumbnails load lazily. Filters combine. | S |
| FR-MED-02 | Upload your own assets (drag-drop): images, video, audio, up to 500 MB each. | Type and size are validated. The checksum is stored. | S |
| FR-MED-03 | Reuse an asset in a scene. | The scene shows the asset reference. | C |

## 16. Client approval (APR)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-APR-01 | Send for review: create a review link for a specific media version, with an optional due date and message. | The client receives the link by email, and it can also be copied. | M |
| FR-APR-02 | The review portal shows the video player, timestamped comments, version history, caption text and the planned platforms and schedule. | Works on a phone. Needs no login. | M |
| FR-APR-03 | Comments are pinned to a timestamp and can be replied to and resolved. | Clicking a comment jumps the player to that time. | M |
| FR-APR-04 | **Approve this version** or **Request changes** (a comment is required). | Request changes sets the run to *changes requested*. The editor is notified. | M |
| FR-APR-05 | **An approval is bound to the exact media version and its SHA-256.** Any later edit voids the approval. | Given an approved v3, when the editor re-renders to v4, then the approval status becomes *pending* for v4. | M |
| FR-APR-06 | Approval queue for editors: all items awaiting review, overdue items highlighted. | Sorted by due date. | S |
| FR-APR-07 | Reminder to the client 24 hours before the due date and when overdue. | Sent at most once per day. | C |

## 17. Publishing and social accounts (PUB)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-PUB-01 | Connect accounts with OAuth: YouTube channel, Instagram professional account, Facebook Page, Threads profile. | Tokens are stored encrypted. Status shows connected, expiring or needs reconnect. | M |
| FR-PUB-02 | Publish form per platform: title, caption, hashtags, thumbnail or cover, visibility, schedule time, first comment (where supported). | Fields are validated against each platform's limits. | M |
| FR-PUB-03 | **Publishing is blocked unless the media version is approved** and its hash matches. | The API rejects it with `APPROVAL_REQUIRED`, and the UI shows why. | M |
| FR-PUB-04 | Publish now or at a scheduled time. A missed slot (system was off) is published within the grace window (default 2 h); otherwise the user is asked. | Matches chaos test CH-12. | M |
| FR-PUB-05 | **Status shows Published only after the platform returns the live post ID.** The stages are Queued → Uploading → Processing → Published, or Failed. | The post URL opens the live post. | M |
| FR-PUB-06 | **No double posts.** Retries and crash recovery never create a second post for the same version, platform and account. | Chaos test CH-09 shows exactly one post. | M |
| FR-PUB-07 | Respect platform limits (Instagram daily cap read at runtime, YouTube quota, Pages Reels cap). | When the limit is reached, the post is held with "Daily limit reached, will post at <time>". | M |
| FR-PUB-08 | If a token is revoked or expired, publishing for that account pauses and a "Reconnect" banner and alert appear. | Other accounts are unaffected. | M |
| FR-PUB-09 | Preview of how the post looks on each platform (phone frame). | Shows the caption truncation each platform applies. | S |

## 18. Content calendar (CAL)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-CAL-01 | Schedule list with week and month views of planned and published posts, filterable by client and platform. | Times are shown in the client's timezone. | S |
| FR-CAL-02 | Reschedule by editing the time (v1) or by drag-and-drop (later). | Rescheduling an already-published post is not allowed. | S (DnD: C) |

## 19. Analytics (ANL)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-ANL-01 | Nightly pull of metrics per post (views, likes, comments, shares, watch time or retention where available) for 30 days after publishing. | Re-running the pull does not duplicate data (idempotent upsert per post per day). | S |
| FR-ANL-02 | Dashboard charts: views over time by platform, top content, campaign summary. | A chart tooltip shows the exact values. A table view is available. | S |
| FR-ANL-03 | Cost per video next to its performance (views per $). | Shown on the project page. | C |

## 20. AI providers and Local/Cloud toggle (AI)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-AI-01 | Each capability (Text, Image, Voice, Video, Captions, Motion HTML writer) has a mode: **Local**, **Cloud Free** or **Cloud Paid**. | Changing a mode applies to new tasks immediately. Running tasks finish on their current provider. | M |
| FR-AI-02 | A global switch sets **All Local / Hybrid / All Cloud** in one click. | The per-capability modes update to match the preset. | M |
| FR-AI-03 | Ordered provider list per mode; the router picks the first that is allowed, healthy, has quota and fits the budget. | Router tests TC-AI-01 to TC-AI-06 pass. | M |
| FR-AI-04 | **Fallback**: if a provider fails, is down or is out of quota, the next one is used. Fallback **never goes to a paid provider unless Paid is allowed**. | The run log shows "Used backup provider X". | M |
| FR-AI-05 | Health panel: status of each provider (up, degraded, down, circuit open), latency, quota left today, local engine status (Ollama, ComfyUI, Kokoro). | Refreshes every 30 s. | M |
| FR-AI-06 | API keys: add, replace, test, remove. Keys are **never shown again** after saving (masked `sk-…abcd`). | A test call returns OK or the error class. The key value never appears in an API response. | M |
| FR-AI-07 | Prices and limits are editable in a config table (ADM). | A new price applies to the next cost estimate. | S |

## 21. Budgets and cost (BUD)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-BUD-01 | Monthly AI budget for the workspace, with an optional cap per client and per run. | Alerts at 80% and 100%. | M |
| FR-BUD-02 | **Hard cap**: a paid call that would go over the cap does not start. The step waits with "Budget reached". | The CH-08 test shows spend never above the cap. | M |
| FR-BUD-03 | Cost tracking per call, step, run, project, client and month. | Totals match the sum of `ai_usage` rows. | M |
| FR-BUD-04 | Loop guards: a maximum number of regenerations and retries per step, and a maximum cost per run. | The limit is shown in the step inspector when reached. | M |

## 22. Notifications and alerts (NOT)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-NOT-01 | In-app notifications: gate waiting, approval received or changes requested, publish succeeded or failed, budget threshold. | A bell badge shows the unread count. | M |
| FR-NOT-02 | External alerts (email and/or Telegram): run failed for good, budget at 80% or 100%, provider circuit open, account needs reconnect, local engine down while jobs wait, queue backlog over 15 min, disk below 10%, backup failed. | Each alert type can be switched on or off in Settings. | M |

## 23. Settings and appearance (SET)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-SET-01 | Appearance: **System / Light / Dark** theme, remembered per user. | Every screen and chart is readable in both themes (WCAG AA contrast). | M |
| FR-SET-02 | Workspace settings: defaults (FR-WS-03), templates, notifications. | Changes are saved and audited. | M |
| FR-SET-03 | Architecture and help: links to the docs and a system status summary. | — | C |

## 24. Operations (OPS)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-OPS-01 | Ops page (ADM): queue depth and age per queue, running jobs, failure and retry rates, local engine status, disk space, last backup time. Machine-wide data (backups, restore drills, system alerts) is shown to platform admins only. | Data is ≤ 30 s old. A workspace admin never sees another tenant's or system-wide data. | M |
| FR-OPS-02 | Bull Board queue dashboard, for platform super admins only. | Workspace owners and admins get 403. | M |
| FR-OPS-03 | Health endpoints for the API and worker (liveness and readiness). | Readiness fails when Postgres or Redis is unreachable. | M |

## 25. Audit (AUD)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-AUD-01 | Append-only audit log covering login, role change, key change, budget change, approval, publish, QC override, and settings change. | Entries cannot be edited or deleted through the app. Log is filterable and exportable as CSV. | M |

---

## 26. Tenancy, sign-up and invites (TEN)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-TEN-01 | Public self-sign-up with name, email, password (12+ characters) and a workspace name. It creates the user, the workspace with the user as OWN, and the trial, then signs the user in. | A duplicate email or a short password is refused. The new account is **unverified** and a verification email is sent. | M |
| FR-TEN-02 | Email verification. Until the email is verified, the user can look around but cannot start runs, connect social accounts or invite members. | Those actions return `403 EMAIL_UNVERIFIED`. The verification link is single-use and valid for 48 h; "Resend" replaces it. | M |
| FR-TEN-03 | Forgotten password: request a link, then set a new password. | The request always answers the same, whether or not the account exists. The link is single-use and valid for 1 h. A reset signs the user out on every device. | M |
| FR-TEN-04 | One person can belong to several workspaces and switch between them in the sidebar. They can also create another workspace and become its owner. | Switching rotates the CSRF token and scopes every request to the new workspace; IDs from the previous workspace return 404. Sign-in opens the last-used active workspace. | M |
| FR-TEN-05 | Accept an invite. A new person sets a name and password and is created already verified. An existing account proves itself by signing in or entering its password. | An expired, revoked, used or foreign-workspace link returns `410 INVITE_INVALID`. | M |
| FR-TEN-06 | Ownership. Only an owner can transfer ownership; the previous owner becomes an admin. | A workspace always keeps at least one active owner. An owner's role cannot be changed except by transfer. | M |
| FR-TEN-08 | **Get started checklist** for owners and admins on the dashboard: verify email, first client, brand kit, social account, first automation, first finished video, plus optional "invite a teammate" and "choose a plan". Each step links to where it is done. | Steps tick themselves off from real data. Hide is audited and lasts until restored. Editors do not see the card. | M |
| FR-TEN-09 | **Lifecycle emails** to verified, active owners (and admins for billing and the digest) of active workspaces: welcome; a nudge after 3 days without a run; trial ending in 3 days without a card; payment reminders on days 0, 3 and 6 before the 7-day block; a weekly digest after Monday 08:00 UTC. | Each email is sent once (claimed by a unique key), also across restarts and workers. The digest can be switched off and previewed in Settings → Notifications; billing emails cannot be switched off. | M |
| FR-TEN-07 | Suspended or deleted workspaces cannot be used by their members. | Tenant routes return `403 WORKSPACE_SUSPENDED`; `/me` still works so the app can explain it. Support view (FR-PLAT-04) can still read the workspace. | M |

## 27. Billing and plans (BIL)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-BIL-01 | Plans: Free, Starter, Creator, Agency and Enterprise (custom). Each sets videos per period, clients, social accounts, team seats and runs at once. A new workspace gets a 14-day Agency trial. | The Billing page shows the plan, its period, its limits and current use. | M |
| FR-BIL-02 | Checkout through the payment provider's page. Payments are simulated (test cards) until a real provider is connected. | Card •••• 4242 is charged; card •••• 0002 is declined and nothing changes. A checkout link works once, for 30 minutes. | M |
| FR-BIL-03 | Plan changes. Upgrades apply immediately and charge the price difference for the time left in the period. Downgrades and cancellations apply at renewal and can be undone until then. Ending a trial moves the workspace to Free. | An upgrade invoice equals (new − old price) × the share of the period left. | M |
| FR-BIL-04 | Renewals: one invoice per period, covering the next period's plan plus the ending period's overage. Missed periods are caught up after downtime. | Renewing the same period twice creates one invoice. | M |
| FR-BIL-05 | Failed payment. A declined renewal, or a trial that ends without a card, makes the subscription past due, raises an alert and shows a banner. A new card retries the unpaid invoices. | When every unpaid invoice is paid, the subscription is active again and the alert resolves itself. | M |
| FR-BIL-06 | Invoices: number, lines, status, card, failure reason; printable as PDF. | Each workspace sees only its own invoices. | M |
| FR-BIL-07 | Client cost statements per month: AI cost per client through its runs, videos, published posts, a markup %, and CSV. | Statement totals plus "not tied to a client" equal the month's `ai_usage` total. | S |
| FR-BIL-08 | Real payments through Razorpay Payment Links: card, UPI or netbanking on Razorpay's page. A payment counts only when its signature checks out (browser return or webhook), and it is applied once. Renewals arrive as an invoice paid by link. | A forged signature changes nothing; the return and the webhook for one payment create one invoice; a different paid amount is not applied and is audited. | M |
| FR-BIL-09 | **Plans & pricing (PSA):** edit each plan's price, overage, limits, feature bullets, "hidden from new buyers" and "grandfather existing customers"; set the trial length and plan; set a negotiated price per workspace. | A new price applies to new buyers at once and to existing subscribers at their next renewal (never when grandfathered). A negotiated price wins and survives renewal; a plan change drops it. Free stays $0; self-serve paid plans need a price above $0; the trial plan cannot be hidden. Hidden plans are refused at checkout (409). Every change is audited. | M |
| FR-BIL-10 | **Per-customer currency and GST.** A workspace with a billing profile in India is billed in INR at the plan's rupee price, with 18% GST: CGST + SGST when it is in the seller's state, IGST otherwise. Elsewhere (or with no profile) it is billed in USD with no GST. The profile holds the legal name, country, state, optional GSTIN, address and e-mail; invoices keep a snapshot of buyer and seller. Staff set the GST rate and the seller's name, GSTIN, state and address. | The state is required in India; a GSTIN must be valid and match the state; a GSTIN outside India is refused. The currency cannot change while a paid plan runs (409). Razorpay links are in the invoice's own currency; nothing is converted. | M |
| FR-BIL-11 | **Yearly billing.** Each paid plan can have a yearly price (USD and INR, set together or not at all). A yearly subscription runs 12 months. Upgrades keep the period; switching between monthly and yearly is scheduled for renewal. | A different period at checkout while paying → 409. A plan without a yearly price cannot be bought yearly. MRR counts a yearly price as 1/12 a month. | S |
| FR-BIL-12 | **Coupons (PSA).** Codes with % or fixed (USD + INR) off plan charges (never overage), for the first charge, N charges or forever, optionally limited to plans, a billing period, a number of uses and an expiry date. Customers enter a code at checkout (with a price preview); staff can give or remove a code on a workspace. | Each workspace uses a code once; expired, switched-off and used-up codes are refused with the reason; codes never apply to upgrades; a 100% discount needs no payment page. The discount of a code never changes once created. Every change is audited. | S |
| FR-BIL-13 | **Invoice actions (PSA).** Mark an open/failed invoice paid with a payment reference (bank transfer), void it, issue a credit note against a paid invoice as a refund or as account credit, and resend an invoice by e-mail (billing e-mail, else owners and admins). Goodwill account credit (or a correction) without an invoice. Account credit is used up by the next checkout or renewal in the same currency, after GST. | Settling the last unpaid invoice makes a past-due workspace active and resolves its alert. A credit note never exceeds what is left on the invoice; its GST share follows the invoice; a full refund marks the invoice refunded. Credit never goes below zero. Credit notes (CN-YYYY-NNNNN) survive a workspace purge. Every action is audited. | M |
| FR-BIL-14 | **Revenue and profit (PSU/PSA).** Revenue by month per currency (paid invoices minus credit notes), new and lapsed paying customers, MRR; profit per customer (revenue against AI cost) over 30/90/365 days, INR converted with a reporting rate set by staff. | USD and INR are never added without the reporting rate; without it, INR customers show no profit. Least profitable first. | S |
| FR-PLAT-07 | **Staff notes and tags.** Any platform admin adds, pins and reads notes on a workspace; the author or a super admin deletes; super admins set up to 10 tags; the workspace list filters by tag. | Tenants never see notes or tags (403 on every route). Adding and deleting notes and changing tags are audited. | S |

## 28. Plan enforcement and fairness (ENT)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-ENT-01 | **Soft block:** at 100% of a plan limit, new work is refused. This covers a run that would add a new video this period, a client, a new social account connection, and an invite (members + pending invites = seats). Work already queued or running is never stopped. | The response is `402 PLAN_LIMIT` with `{resource, used, limit, plan, upgradeTo}`, and the app shows the upgrade dialog. Re-running a project already counted this period, reconnecting an account and re-inviting the same email are allowed. | M |
| FR-ENT-02 | Super-admin limit overrides per workspace: a higher limit or unlimited, for any resource. | The override applies at once, and Billing notes custom limits. | M |
| FR-ENT-03 | Past due: from 7 days after the first unpaid invoice, new runs are refused. | `402 PLAN_LIMIT` with `resource: "past_due"`. | M |
| FR-ENT-04 | Fairness: at most the plan's "runs at once" (Free 1, Starter 2, Creator 3, Agency 5, Enterprise 10) of one workspace execute at the same time. Extra runs wait their turn without using a retry. | Another workspace's runs are not delayed. A run that is already executing always continues. | M |
| FR-ENT-05 | Plan-limit alert once per period at 80% of the plan's videos. | Shown in the bell and on Billing. | S |

## 29. Platform administration (PLAT)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-PLAT-01 | Admin Panel for platform staff (PSU reads, PSA also changes). It shows an overview (workspaces, users, MRR, AI spend, runs, failures, system alerts) and lists of workspaces, users, runs, usage, billing and the audit log across tenants, with CSV export. | Workspace owners and admins get 403 on every platform route. | M |
| FR-PLAT-02 | Tenant management (PSA): create a customer (workspace + plan + owner invite); change name, plan, trial, AI caps and limit overrides; suspend or reactivate; soft delete. | Every action is audited, and written into the customer's own audit log as "CreatorFlow staff". **Suspension** ends the workspace's sessions, stops publishing (no post is claimed) and pauses renewals (caught up after reactivation). Runs and analytics pulls already in flight finish. A **deleted** workspace can be restored for 30 days. | M |
| FR-PLAT-03 | User management (PSA): ban or unban, sign out everywhere, send a password reset, reset two-factor, set the platform role. | Nobody can ban or demote themselves, and the last active super admin cannot be banned or demoted. | M |
| FR-PLAT-04 | **Support view**: a platform admin opens a workspace read-only for 30 minutes, with a reason. | Only reads are allowed; any change returns `403 READ_ONLY`. The start and end appear in the customer's audit log. The session does not slide, and ending it returns to the admin's own session. | M |
| FR-PLAT-05 | Two-factor (TOTP) for platform admins. It is required in production; each session must re-enter a code every 12 h. An optional IP allowlist applies. | Platform routes return `403 MFA_REQUIRED` until the code is entered. | M |
| FR-PLAT-06 | Purge workspaces deleted more than 30 days ago (retention). | Every 6 h, a deleted workspace older than 30 days loses its stored files and every row that belongs to it, in one transaction. Kept: a renamed tombstone row, subscriptions, invoices and the audit log. Users keep their accounts. Restore is refused after purge or after 30 days. Audited as `platform.workspace_purged`. | S |

## 30. Go-live readiness and compliance (GA)

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-GA-01 | Launch readiness page (ADM): the go-live checklist. Automatic items are measured on every load; manual items are signed off with a note, and a waiver needs a reason. | Reopening an item withdraws the decision. Every sign-off is audited. | M |
| FR-GA-02 | The Business Owner records the go-live decision. | Refused (409, naming the blocking items) while any required item blocks. | M |
| FR-GA-03 | UAT feedback per finished video: usable without edits, minutes taken, approval clear, errors. One answer per person; Launch shows the summary per client. | Feedback without a finished video returns 409. Errors need a description. | M |
| FR-GA-04 | AI-content label on posts, on by default, sent to each platform (YouTube "Altered or synthetic content", Meta "AI info"). | It can be turned off per post with a warning. The post dialog shows its state. | M |
| FR-GA-05 | Public privacy policy, terms and data deletion page, linked from sign-in and the review portal. Meta's data deletion callback removes the person's tokens and returns a status code. | The callback verifies the signed request (HMAC-SHA256). The status is looked up by confirmation code. | M |
| FR-GA-06 | Production safety: the server refuses to start in production on plain HTTP, with default or weak secrets, with internal approval allowed, or with simulated AI or publishing. | It prints what to fix. `GET /health/version` shows what is running. | M |

## 31. Business rules (system-enforced)

| Rule | Enforced by |
|---|---|
| BRL-01 Approval of the exact version before publish | FR-APR-05, FR-PUB-03, FR-ORC-02 |
| BRL-02 Budget never exceeded | FR-BUD-02 |
| BRL-03 Published only after platform confirmation | FR-PUB-05 |
| BRL-04 "No free tiers" for confidential projects | FR-WS-04, FR-AI-03 |
| BRL-05 Commercially licensed models and assets only | FR-AI-07 (provider config includes the licence), QC review |
| BRL-06 Audit everything sensitive | FR-AUD-01 |
| BRL-07 Tenant isolation: no workspace ever sees another's data (404 across) | FR-AUTH-05, FR-TEN-04, FR-OPS-01 |
| BRL-08 Plan limits block new work only, never work in flight | FR-ENT-01, FR-ENT-03 |
| BRL-09 Platform staff read a workspace only in the audited, read-only, 30-minute support view | FR-PLAT-04 |
| BRL-10 A workspace always keeps at least one owner, and the platform at least one super admin | FR-TEN-06, FR-PLAT-03 |

## 32. Multi-video projects and posting schedules (MV)

A project is a content stream for one client: it holds many videos and, optionally, a posting schedule that makes and posts them by itself (docs/23, ADR-013).

| ID | Requirement | Acceptance criteria | P |
|---|---|---|---|
| FR-MV-01 | A project holds many videos. Each video has its own script, storyboard, voice, renders, approval, posts and runs; version numbers count per video. | Two videos of one project can run at the same time (one active run per video). The project routes act on the newest video. | M |
| FR-MV-02 | A video's settings (title, topic, length, mode, language, voice, platforms, posting time) default to the project's; a video can set its own and clear it again. | Editing the project changes every video without its own value. `PATCH /videos/:id` needs If-Match. | M |
| FR-MV-03 | Ideas are a project backlog: research is grounded on the project brief, repeats of earlier hooks are dropped, and each idea is used by one video. | Choosing an idea another video uses → 409 naming that video. The Ideas card shows which video used each idea. | M |
| FR-MV-04 | Posting schedule: times × weekdays × platforms, timezone, start/end, lead time, topic queue, chosen accounts. The planner creates and starts a video for every slot within the lead time, once. | A second planner pass creates nothing. Topic queue first, then an unused idea, else research on the brief. No niche gate in scheduled runs. | M |
| FR-MV-05 | Per-client daily cap from the plan (Free 1, Starter 2, Creator 4, Agency 6, Enterprise 6; never above 6), counted in the client's timezone over all its projects. | Turning on a schedule over the cap → 409 with the reason. A slot over the cap becomes a skipped video with the reason. | M |
| FR-MV-06 | Approval for scheduled videos: a team member (default) or the client; an auto-approve switch approves only videos whose quality check passed. | `warn` / `fail` always wait for a person. Team and auto approvals are audited (`approval.team_approve`, `approval.auto_approve`). | M |
| FR-MV-07 | A video not approved by its slot becomes late. The client and the team choose Post late or Skip; with no answer it is skipped after the schedule's cut-off (default 24 h), or at once when the schedule's late default is Skip. | Skipping stops the run and cancels unpublished posts; everything made is kept. Post late publishes as soon as it is approved. | M |
| FR-MV-08 | Project review link for the client: one private link lists every video waiting for review and every late video; the client approves / requests changes per video and answers late videos without logging in. | Token stored as SHA-256, revocable, 1–30 days. Ids of another project → 404; bad / revoked / expired → 401. | M |
| FR-MV-09 | Client-approval schedules e-mail the client a fresh review link at most once a day when something waits. | Not sent when nothing waits. | S |
| FR-MV-10 | The schedule pauses itself (with the reason) when the plan limit is reached, its owner leaves the workspace, or 3 scheduled videos fail in a row. | The Dashboard lists paused schedules. | M |
| FR-MV-11 | Daily AI budget per schedule: over it, no new video starts that day. | The schedule preview says "Today's AI budget is used". | S |
| FR-MV-12 | Fair YouTube queue: when uploads compete for the shared quota, the workspace with the fewest YouTube uploads in the last 24 h goes first. | Other platforms keep slot order. | S |
| FR-MV-13 | Visibility: Dashboard "Needs you" lists late videos, videos due within 6 h and not approved, and paused schedules; the Content Calendar shows planned videos on their slot. | Each item opens the video or project. | S |
| FR-MV-14 | Billing counts videos, not projects: one video counts once per period however often it is re-rendered or how many platforms it is posted to. | Entitlements and Billing use `count(DISTINCT video_id)`. | M |
