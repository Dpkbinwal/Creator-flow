# 38 — Next features: nine flows from the prototype (Build plan)

| Field | Value |
|---|---|
| Status | **In build** (started 2026-12-24) |
| Prototype | Design canvas "CreatorFlow next features prototype": https://claude.ai/artifact/1KjouFggdJxhehyN1xuqRG (overview + one clickable screen per feature) |
| Branch / worktree | `feature/next-features` from dev `cec6ab6`, worktree `Desktop/AI-Agent/creatorflow-next`. Not merged |
| Local stack | DBs `creatorflow_next` (dev, seeded admin) and `creatorflow_next_test`; builders use `creatorflow_next_t1..t3` for parallel Jest. Web **3300**, API **4300**, `QUEUE_PREFIX=cfnext`. Never :3000/:4000 |
| Migrations | **0100–0119** reserved (0080–0089 video styles, 0090–0099 Story Mode) |
| Rules that hold | AI stays simulated (`AI_SIMULATE=true`), every AI call has a `simulate()` fallback; no AI call inside an HTTP request (`InteractiveJobs` / queued jobs, docs/29 Stage 2); tests never use real creds (`test/setup-env.ts`); module boundaries (`pnpm check:boundaries`); every route has an `@Act` action in `policy.ts`; the UI matches then beats the prototype screen (light + dark, 390 px) |

## 1. What already exists (code check, 2026-12-24)

| Feature | Reuse | Missing |
|---|---|---|
| 1 Create chat | MCP tool set (`mcp/internal/tools.ts`), `RunsService.start/estimate/stepCommand`, `ContentService.regenerateScene`, assistant conversations + `propose_action` confirm pattern, live events (`web/lib/live.ts`), `AiGateway.call` JSON-out with `simulate` | `agent` module, conversation + plan + version tables, Inbox project, edit planner, Create page |
| 2 Clip finder | `POST /media/uploads` (MP4/MOV ≤ 500 MB), local Whisper ASR in `engines/voice.worker.ts`, `RenderService.reframeFile` (9:16), `captionsAss` + `CAPTION_STYLES`, `VideosService.create` | Source-video + clip tables, free ASR as a gateway capability, moment ranking, clip cut job, page. **URL download is not built** (YouTube ToS): links are accepted only for sources the owner uploads or a direct MP4 URL; YouTube links show "upload the file" |
| 3 Product to ad | `platform/ssrf.ts safeGet`, `extract.ts`, brand kit, `Scene.assetId` (use a media asset instead of generating), `ContentService.saveScript`, custom template | Product extractor (Open Graph + JSON-LD), image import into media, variant writer, kept variant → video + run |
| 4 Dub studio | `SCRIPT_LANGUAGES`, per-language scripts, voice routing by language (Kokoro en/hi, Gemini/Google/ElevenLabs others), alignment, posts per video | Translate step with fit + back-translation check, "derive a video in language X" (copy storyboard + scenes, rerun voice → render), Dub tab |
| 5 Autopilot | `PostingSchedule` + `schedule.service` (tick, plan, autoApprove, late, digest), batch review links | Opportunities as a topic source, best-time suggestion from the learning loop, week view with "approve the week" |
| 6 Radar | `IntelService` (sources, opportunities, scores), `trends.ts youtubeSignals` | Competitor model, public-stats polling (YouTube Data API; simulated without a key), outlier detection (views ÷ channel median), "why it worked", "make our take" → idea, Radar page |
| 7 Hook lab | Learning loop (hook arms, Thompson sampling, `PostOutcome.hookHold`), `VideoFeature.hookType/hookText` | Hook variants (text + cover), predicted score, test record + winner, cover upload (`Post.coverAssetId` is stored but never sent) |
| 8 Inbox | Comment counts in platform `metrics()`, `MessagesService` | Comment table, fetch adapters (YouTube commentThreads, Meta comments) with simulated generator, intent classification, reply drafts, send reply, lead → client. Live use needs new scopes (`youtube.force-ssl`, `instagram_manage_comments`, `pages_manage_engagement`) → platform review |
| 9 Client report | `client-reports.service.ts` (links, `report()`, monthly email), `client-results.tsx`, `/report/[token]` | AI narrative (summary, what worked, next month), sections on/off, white-label agency name + logo, PDF (Playwright is already a dependency) |

## 2. Build waves

Three builders run at once, each on its own feature, its own migration number and its own test DB. After each wave the lead runs typecheck, boundaries and the **full** Jest suite once, fixes what broke, updates docs/21 and commits locally on `feature/next-features` (no push).

| Wave | Feature | Migration | Backend home | Web |
|---|---|---|---|---|
| 1 | Create chat | 0100 | new `agent` module | `/create` (Create group, first item) |
| 1 | Clip finder | 0101 | new `clips` module | `/clips` |
| 1 | Product to ad | 0102 | new `ads` module | `/ads` |
| 2 | Dub studio | 0103 | `content` (translate + derive) | Dub tab on the video page + `/dub` list |
| 2 | Autopilot | 0104 | `orchestration/schedule` | week view on `/calendar` + schedule panel |
| 2 | Radar | 0105 | `intel` (competitors) | `/radar` |
| 3 | Hook lab | 0106 | `learning` (variants, tests) | Hook lab tab on the video page |
| 3 | Inbox | 0107 | new `engagement` module | `/inbox` (Deliver group) |
| 3 | Client report | 0108 | `analytics/client-reports` | report builder on the client page + PDF |

0109–0119 stay free for fixes.

## 3. Feature designs (what "done" means)

### 3.1 Create chat (docs/36 phases 1–2, slimmed)
- Tables: `agent_conversations` (workspace, user, project, video, current plan JSON, status), `agent_messages` (role, text, cards JSON, version label, cost).
- `POST /agent/conversations` with a prompt → queued job writes a **plan** (gateway JSON, simulated): outline lines, look, voice, length, mode, credit estimate from `RunsService.estimate`. No client named → the workspace's "Inbox" client + project (created once).
- `POST /agent/conversations/:id/make` → creates the video, saves the outline as its script, starts a run (`RunsService.start`). Progress = the run's live events, mirrored as message cards.
- `POST /agent/conversations/:id/messages` → **edit planner** (gateway JSON, simulated by keyword rules): maps a request to one operation — `regenerate_scene(n, guidance)`, `revoice(language/voice)`, `trim_hook`, `restyle_scene`, `rerender`, `new_video` — shows a confirm card with cost, then runs it via existing services. Each finished change = version v2, v3… (media versions already exist).
- Guard rails: confirm before spending; role checks via the same `@Act` actions the target routes use; regen limit applies; audit every operation.
- Tests: plan → make → run starts; edit "make scene 3 brighter" → regenerate scene 3 only; editor cannot exceed role; Inbox project created once.

### 3.2 Clip finder
- Tables: `source_videos` (media asset, duration, transcript JSON, status), `clip_candidates` (start/end ms, title, hook, reason, score, selected, video id when made).
- Upload (existing media upload) or a direct MP4 URL via `safeGet` (size-capped). YouTube URLs → a clear "download it and upload the file" message.
- Job: transcribe (new gateway capability `asr`: local Whisper worker; simulated transcript in simulation) → rank moments (gateway JSON; simulate = sentence-window heuristic) → candidates.
- `POST /clips/sources/:id/make` with candidate ids, reframe mode (track/centre/split) and caption style → job cuts each with ffmpeg, reframes 9:16, burns captions, creates a **video per clip** in the chosen project with that file as its final media version, so approvals/scheduling/analytics work unchanged.
- Tests: upload → candidates ranked; make 2 → 2 videos with media versions; YouTube URL refused with code.

### 3.3 Product to ad
- Table: `product_briefs` (url, title, description, price, claims JSON, image asset ids, client), `ad_variants` (angle, hook, style, length, kept, video id).
- `POST /ads/briefs {url, clientId}` → job: `safeGet` page, parse Open Graph + JSON-LD Product, download ≤ 6 images through SSRF guard into media, extract claims (gateway JSON; simulate from description sentences). Claims are editable.
- `POST /ads/briefs/:id/variants {angles[], lengthSec}` → gateway JSON writes variants (simulated templates per angle). "Customer story" requires pasted review text or is labelled a dramatisation.
- `POST /ads/variants/:id/make` → video in the client's project, script saved from the variant, custom run without niche/research/script, product images bound as scene assets.
- Tests: fixture HTML with JSON-LD → brief; variants per angle; make → video + script + run; private-IP URL refused.

### 3.4 Dub studio
- Table: `dub_jobs` (source video, language, target video, status, fit report JSON, cost).
- `POST /videos/:id/dubs {languages[], voiceMode, translateOnScreen, publishAs}` → per language: translate the approved script (gateway JSON; simulate = tagged copy), shorten lines that run long, back-translation check flags drifted lines, create a derived video (same project, `language` set) with the translated script and copied storyboard/scenes, start a run from voice → render. Lip-sync is shown as "needs a vendor" (disabled).
- Tests: dub hi + es → two derived videos with scripts in those languages and runs from voice; fit report present; unsupported language refused.

### 3.5 Autopilot
- `PostingSchedule.topicSource` (`backlog` | `opportunities` | `both`), `bestTimeHint` read from the learning loop (slot with the highest shrunken mean of `PostOutcome.score` by hour, min sample), endpoint to apply it.
- Week endpoint: planned slots + drafts with status for 2 weeks; `POST /schedules/:id/approve-week` approves every draft of that week (through the existing approval path).
- Web: schedule panel (days, time, zone, topic source, tip) and week grid on `/calendar`.
- Tests: opportunity used as a topic; best-time hint with enough data, none without; approve-week approves only that week's drafts.

### 3.6 Trend and competitor radar
- Tables: `competitors` (client, platform, handle/channel id, name), `competitor_posts` (external id, title, published, views, median ratio, why).
- Periodic poll (6 h): YouTube Data API uploads + stats when a key exists, otherwise simulated; outlier = views ≥ 1.5 × channel median; "why it worked" (gateway JSON, simulated).
- `GET /clients/:id/radar` → rising topics (existing opportunities sorted by velocity) + competitor outliers. `POST /competitor-posts/:id/take` → creates a `ContentIdea` ("our take", never a copy, originality note).
- Tests: add competitor → simulated posts → outliers; take → idea; cross-tenant read refused.

### 3.7 Hook lab
- Tables: `hook_variants` (video, label A/B/C, hook text, cover text, hook type, predicted score, why), `hook_tests` (video, status, started, winner, metrics JSON per variant).
- `POST /videos/:id/hooks` → 3 variants (gateway JSON; simulated), predicted score = learning-loop arm mean for the hook type × length/number heuristics, with the reason.
- `POST /videos/:id/hooks/test` → records a test (live variant publishing is simulated until platform approval: Instagram trial reels / YouTube Test & Compare are noted as manual); simulated metrics; `POST .../winner` sets the winner, writes `VideoFeature.hookText/hookType` and feeds a `PostOutcome`-style record to learning. Cover upload: YouTube `thumbnails.set` in the adapter (simulated in tests).
- Tests: variants scored and ordered; test → winner → learning features updated.

### 3.8 Engagement inbox
- Table: `comments` (workspace, client, post, platform, external id, author, text, intent, reason, status, reply draft, replied at, lead sent at), unique `(platform, external_id)`.
- Periodic fetch for published posts (simulated generator in simulation; adapters for YouTube `commentThreads` and Meta `/{media}/comments` behind the existing token handling, inactive until scopes are granted).
- Classify (gateway JSON; simulate = keyword rules: lead / question / praise / needs care / spam) and draft a reply from the brand kit tone (simulated).
- `POST /comments/:id/reply`, `/hide`, `/lead` (emails the client contact via `MessagesService`, simulated in tests).
- Tests: fetch → classified; reply → status replied, idempotent; lead email queued; other workspace refused.

### 3.9 Client report
- `client_report_links` gains `sections` JSON + `white_label`; workspace gains `agency_name` + `agency_logo_asset_id` (or reuse existing branding fields if present).
- Narrative (gateway JSON, simulated from the numbers): one-line summary, what worked (from learning hints), next month plan (from schedule + opportunities). Cached per month.
- `GET /report-links/:id/pdf` (and token variant) renders the report page to PDF with Playwright.
- Web: builder on the client page (sections, white label, monthly email, Send now, Download PDF); `/report/[token]` shows narrative + agency branding.
- Tests: narrative present; sections respected; white label hides CreatorFlow; PDF route returns `application/pdf` (skipped if Chromium missing in CI).

## 4. Out of scope tonight (needs the owner)
- Real provider keys, platform reviews and new OAuth scopes (Inbox, Hook lab live tests, cover upload go live only after them).
- Lip-sync / presenter vendors; URL download of YouTube videos.
- Merging `feature/video-styles` or `feature/story-mode`; pushing this branch.

## 5. Progress
| Wave | Feature | State |
|---|---|---|
| 1 | Create chat | ✅ |
| 1 | Clip finder | ✅ |
| 1 | Product to ad | ✅ |
| 2 | Dub studio | ✅ |
| 2 | Autopilot | ✅ |
| 2 | Radar | ✅ |
| 3 | Hook lab | ✅ |
| 3 | Inbox | ✅ |
| 3 | Client report | ✅ |

All nine are built (commit `d4b4a7d`). On 2026-12-25 `feature/story-mode` was merged in (`f05d7b4`), so this branch is the one app: Story Mode + home modes + Claude Code switch + these nine features.
