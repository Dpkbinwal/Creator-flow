# 36 — AI Video Agent: "ask, and get a finished video" (Plan)

Status: **Proposal** (2026-12-23). Nothing built yet. Needs the owner's decisions in §8.

| Field | Value |
|---|---|
| Goal | A person types what they want ("a 30-second reel on 3 AI tools for cafés, claymation, Hindi voice") and gets a finished, publish-ready video in the same conversation. They change it by talking ("shorter intro", "make scene 3 brighter", "use our logo"), the way people work with Claude on a document |
| Starting point | The production pipeline (niche → research → script → storyboard → voice → scenes → render → QC → approval → publish → analytics) and the Claude connector (MCP) on `dev`, plus the AI video styles engine on `feature/video-styles` (docs/34: phases 1–5 built, **not merged**) |
| Not in scope | Training our own video model; running video models on this laptop (no GPU); feature-length films |

---

## 1. What "like Claude creates the video" means for us

| Today (form-driven) | Target (conversation-driven) |
|---|---|
| Create client → project → open Start run → pick template, steps, topic, mode → watch the Automation Studio | One prompt box. The agent asks at most one or two questions, shows a short plan (script outline, look, voice, length, cost) and makes it after "Go" |
| Change something: find the right page (script, storyboard, voice, studio), edit, regenerate the right step | Say it in the chat. The agent maps it to the smallest change (one scene, one line, the voice) and regenerates only that |
| Progress lives on the run page | Progress streams into the chat: scene thumbnails appear as they finish, then the video plays inline |
| Versions are in history tabs | Every answer is a version (v1, v2, …) you can play, compare and go back to |

The pipeline, approvals, publishing, budgets and credits stay as they are. The agent is a new front door that drives them, not a second engine.

## 2. What we already have (checked in code and on the branch)

| Piece | State | Where |
|---|---|---|
| Full production pipeline, regenerate per step and per scene, cascade reruns (docs/35 G1/G2), QC, client review, publishing to YouTube / Instagram / Facebook / Threads | ✅ on `dev` | `orchestration`, `content`, `production`, `render`, `approval`, `publishing` |
| Claude-coded motion scenes (HTML/SVG/Canvas recorded by Chromium + FFmpeg) | ✅ on `dev` | `motion_html` capability, Claude Haiku / Sonnet / Opus 5.5 |
| Voices (Kokoro local, Gemini TTS, Google TTS, ElevenLabs), captions, music, stock footage (Pexels, Pixabay) | ✅ on `dev` | `ai-gateway`, `render` |
| 12 video styles × 3 quality tiers; AI-motion "hero seconds" through fal.ai (Kling, Veo, Seedance, Wan, Hailuo); credits wallet; style gallery; scene judge that remakes off-style scenes; pilot → style lock → series | ✅ built on `feature/video-styles`, **not merged** | docs/34 §11 |
| The Claude connector: `create_project`, `start_run`, `estimate_run`, `get_run_status`, `regenerate_scene`, `get_video`, `send_for_review`, `schedule_post`, … | ✅ on `dev` | `mcp` module |
| In-app assistant with help search and `propose_action` | ✅ on `dev` | `assistant` module |

**So the video engine is mostly there. What is missing is the conversation on top of it, plus a few capabilities the conversation will expose (§4).**

## 3. What the finished product can and cannot do

Honest expectations, per kind of video. Costs are what it costs us per 30–60 s video, from docs/34 §2 (third-party price readings Sep–Nov 2026; to be confirmed by the docs/34 Phase 0 benchmark).

| Kind of video | Achievable? | How | Cost to us | Time to first cut |
|---|---|---|---|---|
| Faceless explainers, listicles, news, tips, product features (the agency bread and butter) | **Yes, good quality** | Script + voice + Claude-coded motion scenes, AI images or stock, captions, music | $0.05–0.60 | 2–5 min |
| Illustrated styles: whiteboard, flat vector, comic, storybook, low-poly | **Yes** | Lane A/B of docs/34 (Claude HTML, or AI stills animated) | $0.05–0.30 | 3–6 min |
| Cinematic / claymation / 3D / anime with real motion | **Yes, for key scenes** | AI image-to-video for 10–40 "hero seconds", the rest in lane A/B | $1.6–16 | 5–15 min |
| Fully AI-generated real-looking footage for the whole video | Possible but expensive | Every scene through a top-band model | $12–40 for 60 s | 10–20 min |
| A consistent character or product across scenes and across a series | **Mostly** | Reference images (FLUX Kontext), style lock; small drift remains | +$0.05–0.30 | — |
| A talking presenter / avatar with lip-sync | Later (Phase 4) | A third-party lip-sync or avatar API | depends on vendor | — |
| Long videos (3–10 min, 16:9) | Later (Phase 4) | Chapters: each chapter is a short run, joined at the end | scales with length | 15–40 min |
| A real person's face or voice (clone) | Only with recorded consent | Own-voice upload exists on the branch; face likeness is out of scope at launch | — | — |
| Our own video model; feature films; live/real-time video | **No** | Not realistic for this team | — | — |

Target for launch: **at least 7 out of 10 faceless shorts usable without a manual edit**, measured on a fixed prompt set (§7).

## 4. Gaps between today and the target

| # | Gap | Why it matters |
|---|---|---|
| A1 | `feature/video-styles` is not merged into `dev` | The styles, AI motion and credits the agent should offer live only there |
| A2 | No prompt-to-video entry point: a client and a project are required before anything happens | The first minute must be one box, not a form |
| A3 | No agent loop in the app: the assistant can only propose actions; the connector's tools serve Claude outside the app | The agent must plan, act, watch the run and answer in one conversation |
| A4 | Edits are per page, not per sentence ("make scene 3 brighter" → which field, which step?) | Conversational editing needs a map from words to the smallest change |
| A5 | Progress and results are not streamed into a conversation | People wait in the chat; they need to see scenes arrive and the video play there |
| A6 | Versions cannot be compared, and comments do not carry over (docs/35 G12) | "Go back to the version before" is the core of iterating |
| A7 | The user's own material (logo, product photos, clips) is not an input to scenes | Brands want their product in the video |
| A8 | Cost is shown on Start run, not as part of a plan the person approves | AI motion can cost dollars per video; the person must say yes first |

## 5. Phases

| Phase | What we build | Size | Done when |
|---|---|---|---|
| **0. Merge the engine** | Merge `feature/video-styles` into `dev`: resolve the known conflicts (docs/21, docs/29 status line, `shared/ai.ts`, `gateway.service.ts`; its `docs/35-Mobile-App-Plan.md` clashes with our docs/35 and is renumbered), run the full backend suite, run the docs/34 Phase 0 benchmark with real fal keys and a spend cap | ~1 week | Styles, credits and AI motion work on `dev`; real prices and a quality ranking per style are in the catalog |
| **1. Prompt to video (MVP)** | A **Create** page with one prompt box and a chat. A server-side agent (Claude Sonnet 5.5, tools over our own services, the same tools the connector has plus `make_plan`) that: picks or creates the client and project quietly (an "Inbox" project when none is given), asks at most two questions, shows a **plan card** (outline, look, voice, length, cost in credits) with **Make it** / **Change**, starts the run, streams progress (step changes, scene thumbnails) into the chat and plays the result inline. Every agent action is audited and runs with the person's role | 2–3 weeks | From an empty workspace, one prompt gives a finished 30 s video in under 6 min with no other page opened |
| **2. Talk to edit** | An edit planner that turns a request into the smallest operation: one script line, one scene's prompt or style, the voice, the music, caption style, length, a re-render. It shows "I will change scene 3's picture and re-render (~1 min, 4 credits)" before doing it. Versions in the chat (play v1/v2, "go back to v1"), version compare (docs/35 G12). Uploads in the chat (logo, product photos, own clips) used as scene inputs | 2–3 weeks | 10 common edit requests (§7) each touch only what they should; a person can return to any earlier version |
| **3. Quality and consistency** | Product and character references across scenes and series (FLUX Kontext references, style lock), the pre-render frame check and style-score dashboard left from docs/34 Phase 5, automatic retry of weak scenes before the person sees the cut, a "director" pass that reviews the whole cut against the brief | 2–3 weeks | ≥ 70% usable-first-time on the fixed prompt set; ≥ 80% scenes pass the style judge |
| **4. More kinds of video** | 16:9 long-form by chapters, a talking presenter (third-party lip-sync or avatar API, consent-gated), multi-language versions of one video (dub + re-caption), templates and series ("every Monday, the week's news for this client"), the same agent inside Claude through the connector | 3–5 weeks, can be split | Each item has its own acceptance test |
| **Mobile** | The docs/34 Expo app gets the Create chat (the API is the same) | after Phase 2 | — |

**Total to a strong product: about 8–12 weeks** for Phases 0–3 (one developer working with Claude Code, as so far). Phase 4 is optional and can follow customer demand.

## 6. How the agent is built (Phase 1–2 design)

- **Where it runs**: a new `agent` module in the backend. One conversation = one row (messages, the project/video it works on, the current plan). The loop uses tool calls through `AiGatewayService` so budgets, fallbacks and usage records keep working.
- **Tools**: wrappers over existing services, not new logic: `make_plan`, `create_project`, `start_run`, `estimate`, `get_run`, `regenerate` (step or scenes), `edit_script_line`, `edit_scene`, `set_style`, `set_voice`, `set_music`, `rerender`, `list_versions`, `restore_version`, `send_for_review`, `schedule_post`. The MCP connector exposes the same set, so Claude outside the app and the in-app agent behave the same.
- **Guard rails**: anything that spends credits, contacts a client or publishes shows a confirm card first (like the `propose_action` pattern already in the assistant). The agent acts with the person's role (an editor's agent cannot connect accounts or raise budgets). Every tool call is in the audit log. The regeneration limit (docs/35 G23) and budgets stop runaway loops.
- **Live updates**: the chat subscribes to the run's existing live events (`run.status`, `step.status`, `task.status`) and shows them as chat updates. No new realtime system.
- **Model choice**: Claude Sonnet 5.5 for the conversation and planning, Haiku 5.5 for cheap classification ("is this an edit or a new video?"), Opus 5.5 kept for motion scene code where it already is. All configurable in AI models.

## 7. How we measure "good enough"

- A fixed set of 30 prompts (10 explainers, 10 styled shorts, 10 product videos) and 10 edit requests. Run nightly in simulation for regressions and weekly with real providers under a spend cap.
- **Scores**: usable without edits (human-rated, blind), time to first cut, cost per video against the estimate (within ±15%), edits that touched only what they should, style-judge pass rate.
- Publish the numbers in `docs/benchmarks/` after each phase.

## 8. Decisions for the owner

| Decision | Options | Recommendation |
|---|---|---|
| Who is the first user of the Create chat? | Agencies (clients, approvals) · solo creators · both | **Both**, with agencies' clients and approvals kept underneath; solo creators never see them unless they add a client |
| Merge `feature/video-styles` first? | Merge now · keep separate | **Merge now (Phase 0)**: everything else builds on it |
| Price of AI motion | Credits as in docs/34 · included in plans | **Credits (docs/34)**: AI motion costs $1–16 per video to us |
| Real provider keys for the benchmark | fal.ai (one key covers all video models) + Anthropic | Needed for Phase 0 and before launch; tests keep using simulated providers |
| Talking presenter / avatars | Phase 4 · never | Phase 4, only with consent records |

## 9. Risks

| Risk | Mitigation |
|---|---|
| Provider prices and quality change monthly | Prices are data in the catalog (docs/34); the benchmark re-ranks models; fallbacks per style |
| AI motion is slow (1–5 min per clip) | Scenes run in parallel; hero seconds only where they matter; drafts in the budget band, final in the chosen band |
| Agent does something costly or wrong | Plan card and confirm before spending, publishing or contacting a client; role-limited tools; audit; regeneration limit |
| Likeness, copyright and platform AI rules | IP-term lint (docs/34), consent for voice/face, AI disclosure on every post (already in publishing) |
| Hosting is still local | docs/29 Stage 3 (hosting) must be done before customers use AI motion at scale |
