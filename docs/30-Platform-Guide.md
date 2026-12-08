# 30 · Platform Guide: How CreatorFlow Works, Its Connectors and Skills

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | How the system works today, and how to use and extend it |
| Version | 1.0 |
| Date | 2026-12-08 |
| Readers | Engineers joining the project, and anyone connecting tools (Claude, n8n, Zapier, scripts) to CreatorFlow |
| Related | [06-SAD](06-Solution-Architecture.md) · [07-LLD](07-Technical-Design.md) · [09-API-Spec](09-API-Spec.md) · [10-AI-Model-Strategy](10-AI-Model-Strategy.md) · [15-Runbook](15-Operations-Runbook.md) · [21-Progress-Log](21-Progress-Log.md) · [29-Scale-and-Extensibility-Plan](29-Scale-and-Extensibility-Plan.md) |

This guide describes **what is built and running**, not what is planned. Plans and the reasons behind them are in
[29-Scale-and-Extensibility-Plan](29-Scale-and-Extensibility-Plan.md). The build history is in the
[Progress Log](21-Progress-Log.md).

How to read this:
- §1 gives the big picture: modules, processes and queues.
- §2 explains how a video is made, step by step.
- §3 covers the AI models and how a call picks one.
- §4 covers the skills (the versioned AI prompts).
- §5 covers the connectors: API keys, the permission rules, the MCP server, OAuth, webhooks and social platforms.
- §6–§7 cover content intelligence and the learning loop.
- §8 lists the background jobs.
- §9–§11 are practical: where to see things in the app, how to test, and where to change the code.

---

## 1. The big picture

CreatorFlow is a **modular monolith** ([ADR-001](16-ADRs.md)): one NestJS backend, one Next.js web app and one shared
package, in a pnpm monorepo.

| Part | Path | What it is |
|---|---|---|
| Backend | `apps/backend` | NestJS API and workers. Each business area is a module in `src/modules/<name>`. |
| Web | `apps/web` | Next.js app on port 3000. It calls the API on the same origin; `/api/v1/*` is proxied to the backend on port 4000. |
| Shared | `packages/shared` | Types, Zod schemas and constants used by both, e.g. the pipeline steps and the provider catalogue. |
| Skills | `apps/backend/skills` | The AI skills exported as open `SKILL.md` folders (§4). |

**Modules** (`apps/backend/src/modules`): `ai-gateway`, `analytics`, `approval`, `assistant`, `audit`, `auth`,
`billing`, `content`, `intel`, `launch`, `learning`, `lifecycle`, `mcp`, `media`, `notifications`, `ops`,
`orchestration`, `platform-admin`, `production`, `publishing`, `render`, `style`, `webhooks`, `workspace`.

Each module has `internal/` (private) and `public/` (what other modules may import). `scripts/check-boundaries.mjs`
fails the build if a module imports another module's internals.

**One process, several roles.** The same build runs as the API, a worker, or both:

| Setting | Values | Meaning |
|---|---|---|
| `ROLE` | `all` (dev), `api`, `worker` | Which parts start in this process |
| `WORKER_QUEUES` | empty = all, or a list | Which queues this worker serves, e.g. `render` on a big machine |

**Queues (BullMQ on Redis).** Work is split by kind, so a 15-minute render never blocks a 3-second script step:

| Queue | What runs there |
|---|---|
| `orchestration` | Pipeline steps except edit and QC |
| `render` | Auto edit & render, and quality control (FFmpeg, Chromium) |
| `ai-cloud` | Per-scene tasks: images and clips |
| `system` | Periodic jobs (§8) |
| `interactive` | AI actions a person is waiting for in the editor (rewrite a scene, summarise a playbook). AI calls never run inside an HTTP request. |

Jobs are written to an **outbox** table in the same transaction as the state change, then sent to Redis. A crash can
never lose a job or run it twice ([ADR-003](16-ADRs.md)).

**Every query is confined to a workspace.** `prisma.tenant(workspaceId)` returns a client that refuses to read or write
another workspace's rows (`platform/tenant.ts`). A ratchet in `check-boundaries` stops new unscoped queries in
controllers.

**One trace id per request.** The API answers with a W3C `traceparent` header. The same id follows the request
through the outbox, every step and task job, and the AI provider call logs (`platform/trace.ts`).

---

## 2. How a video is made: the pipeline

A **run** takes a project (or one planned video) through the pipeline. The steps are defined once in
`packages/shared/src/pipeline.ts` (`NODES`).

| # | Step (`node`) | Label | What it does | Stops for a person? |
|---|---|---|---|---|
| 1 | `start` | Start project | Opens the run | No |
| 2 | `niche` | Niche discovery | Suggests niches for the client | **Yes:** `pick_niche` |
| 3 | `research` | Content research | Ideas grounded on the client's own sources (§6) | No |
| 4 | `script` | Script generation | Writes the script; the client playbook steers the hook (§7); every claim is fact-checked | Only if a claim is contradicted: `fact_review` |
| 5 | `story` | Storyboard | Splits the script into scenes with prompts, camera and captions | No |
| 6 | `voice` | Voice generation | Voice-over and word timings | No |
| 7 | `image` | Image generation | One task per scene (runs in parallel) | No |
| 8 | `video` | AI video generation | One clip per scene, in the project's video mode | No |
| 9 | `edit` | Auto edit & render | Assembles clips, voice, captions, music and logo into a 9:16 MP4, plus extra formats | No |
| 10 | `qc` | Quality control | Checks the render (below) | Only if a check fails: `qc_review` |
| 11 | `approval` | Client approval | The client reviews the exact version | **Yes:** `client_approval` |
| 12 | `publish` | Publish everywhere | Posts the approved version | No |
| 13 | `analytics` | Track performance | Collects results for 30 days | No |

**Run templates:**
- `full`: all 13 steps.
- `scriptvoice`: script and voice-over only.
- `topic`: bring your own topic, without the niche and research steps.
- `custom`: you list the steps.

**Video modes:**

| Mode | How clips are made | AI cost |
|---|---|---|
| `cheap` | Ken Burns motion on still images (FFmpeg) | $0 with local providers |
| `motion` | An AI writes HTML animation; Chromium renders it frame by frame | Low |
| `premium` | Image-to-video models | Highest |

A scene can override the project's mode, or use a file from the Media Library instead of generating anything.

**Gates.** A run that needs a decision waits with a `gateReason`:
- `pick_niche`: choose one of the suggested niches.
- `fact_review`: a script claim contradicts a source.
- `qc_review`: the render failed quality control.
- `client_approval`: the client reviews the version.
- `changes_requested`: the client asked for changes.
- `no_provider`: no AI provider can run the step.
- `budget_reached`: the budget blocks every paid option.

People continue a run from the run page with Retry, Skip, Regenerate or the gate's own action.

**Failures and retries:**
- A failed scene retries on its own (up to 3 times). Finished scenes keep their outputs.
- A step that no provider can run waits at `no_provider` instead of failing.
- A watchdog stops steps that hang.

**Quality control** (`production/internal/qc.ts` and `scene-qc.ts`) runs these checks:
- **Format:** duration, resolution, fps, codecs, file size.
- **Audio:** loudness (−14 LUFS ±1), true peak (at most −1 dBTP), silence gaps.
- **Picture:** black frames, frozen frames, safe area.
- **Text:** caption sync, banned words.
- **Scene content:** one frame from the middle of every scene goes to a vision model.
  - These fail a scene: garbled AI text, a character that does not match, unsafe content, a third-party watermark.
  - Captions covering on-screen text only warn.
  - The check names the scenes it blames.

**Automatic scene regeneration:**
- When the only failure is Scene content, only those scenes' images and clips are made again, then the video is rendered and checked again.
- Each scene gets 2 automatic tries.
- After that, or for any other failure, the run waits at `qc_review` for a person.
- A person can override with a written reason. The override is audited.

**Video shape (native formats):**
- Each project has a shape: vertical 9:16, wide 16:9 or square 1:1 (Project settings → **Video shape**).
- The whole video is made in that shape: image prompts, stock search, Motion layouts, captions and QC.
- That render is the **master**. Review, approval and publishing always use the master.
- **Extra formats** are reframed copies for download (the whole video on a blurred fill). They cannot be sent for review.

**Scene library (consistent characters, places and products):**
- On a client page, **Scene library** keeps the client's recurring characters, settings and props: a description, an optional reference picture, a licence note. One character can be the main character.
- A new storyboard tags each scene with the entries its words name (names and aliases, whole words). The main character joins every scene with a person.
- The image step adds each entry's description to the prompt and uses its reference picture, so the presenter or the product looks the same in every video.
- The storyboard shows the tags on each scene; change them there.

**Motion templates:**
- **Motion templates** (`/templates`) holds the agency's Motion looks: brand colours, text weight and case, type style, motion feel, and which animated layouts the writer may use.
- Edit on the left, watch the live preview on the right. Every save is a new version; restore an old one from Version history.
- Pick a template in Project settings → **Motion template**. Motion scenes then use its latest version; anything it leaves unset comes from the client's brand kit and approved look.
- Each Motion scene records the template key and version it was made with.

**Approval rules:**
- A new render voids every earlier approval of that video.
- Only the exact approved version can be scheduled or published, and the check is repeated at upload.

---

## 3. AI models and providers

Every AI call goes through the **AI gateway** (`modules/ai-gateway`). It picks a provider, applies the budget, retries
on another provider when one fails, and bills each call once.

**Capabilities**, the kinds of work a provider can do: `text`, `image`, `speech`, `transcribe`, `video`,
`motion_html`, `stock`.

**The provider catalogue** (`packages/shared/src/ai.ts`, `PROVIDERS`):

| Capability | Providers |
|---|---|
| Text | Gemini Flash, Groq Llama 3.3 70B, Claude Haiku 5.5, Claude Sonnet 5.5, Ollama Qwen 3 (local) |
| Motion HTML writer | Gemini Flash, Claude Haiku / Sonnet / Opus 5.5, Ollama Qwen 3 |
| Images | Cloudflare Workers AI FLUX schnell, fal FLUX schnell, ComfyUI FLUX (local) |
| Voice | Kokoro-82M (local, free), Gemini TTS, Google Cloud TTS, ElevenLabs |
| Captions / word timings | whisper.cpp (local), Groq Whisper |
| Video clips | Replicate Wan 2.x, LTX-2.5 Fast, ComfyUI Wan (local) |
| Stock footage | Pexels, Pixabay |
| Vision (reads images) | Gemini Flash, Claude Haiku 5.5, Claude Sonnet 5.5 |

**Which providers make real calls today:**
- Live adapters exist for Claude, Gemini (text and TTS), Groq (text and Whisper), Cloudflare FLUX and Replicate Wan.
- Kokoro and whisper.cpp run locally.
- The others are in the catalogue for routing and pricing; they run in the simulator until an adapter is added.

**How a call picks a provider:**
- Each workspace has a route per capability in **AI models** (`/ai`): an ordered list of providers.
- The gateway skips a provider when:
  - it has no key or its circuit is open after errors;
  - its licence does not allow commercial use;
  - it does not support the script language;
  - the call needs vision or a character reference it cannot handle;
  - the budget does not allow it.
- It then tries the rest of the list in order.
- A platform-wide breaker stops calls to a vendor during an outage.

**Simulation mode.** With `AI_SIMULATE=true` (the dev default), every call is simulated:
- realistic latency, usage and price;
- real pixels and audible audio, so the renders are real files.

Live mode never answers with simulated output.

**Budget.** Each workspace and run has a budget. A paid call places a hold first, and the hold is settled against
`ai_usage` in the same transaction that records the call. Budget spend therefore always equals the usage ledger.

---

## 4. Skills: the versioned AI prompts

A **skill** is one AI job with a fixed contract:
- a versioned prompt and an output schema (Zod);
- the capabilities it needs;
- the context it may read;
- evals with golden outputs.

The registry is `apps/backend/src/modules/content/internal/skills.ts` (prompts in `prompts.ts`).

| Skill | Version | Pipeline step | Context it may read | Evals |
|---|---|---|---|---|
| `niche-finder` | `niche@2` | `niche` | brand kit, brief | brief-led, topic-led |
| `idea-researcher` | `research@1` | `research` | brief, sources, prior outputs | with signals, no signals |
| `script-writer` | `script@1` | `script` | brand kit, brief, prior outputs, playbook | English 30 s, Hindi 15 s, playbook hook |
| `storyboard-artist` | `storyboard@1` | `story` | style look, prior outputs | scene count kept |
| `scene-rewriter` | `scene@1` | (editor action) | style look | closer shot |
| `fact-checker` | `factcheck@1` | (inside `script`) | sources | finds the contradiction |
| `insight-summariser` | `insight-summary@1` | (playbook card) | playbook | no invented numbers, flat playbook |

Other versioned prompts outside the registry:
- `motion` (the Motion HTML writer);
- `style-judge@1` (style match score);
- `scene-qc@1` (scene content check).

**How skills are used:**
- **Pinning.** A run pins the skill version of every step when it starts. A later prompt change does not change a run that is already going.
- **Recorded inputs.** Each step output records an input digest and which context it actually used.
- **Context is enforced.** A skill gets only the context it declares (`contextProviders`). Asking for anything else is an error.
- **Dispatch.** `StepHandlerRegistry` (`orchestration/internal/step-handlers.ts`) maps each step to the module that runs it. A test fails if a step has no owner, or two owners.
- **Export.** `pnpm --filter @cf/backend skills:export` writes `apps/backend/skills/<name>/SKILL.md` with the golden output, in the open Agent Skills format.

**To add or change a skill:**
1. Add or bump the prompt in `prompts.ts`, using a new version string (e.g. `script@2`).
2. Register it in `skills.ts` with its capabilities, context providers and at least one eval.
3. Run the evals: `test/stage4-skills.spec.ts`.
4. Run `skills:export` and commit the `SKILL.md` change.

---

## 5. Connectors: using CreatorFlow from other tools

All connectors live under **Settings → Developers** (admins only):
- API keys;
- Connected apps;
- Webhooks.

### 5.1 API keys

API keys are for automation: n8n, Zapier, scripts, or an MCP client on your machine.

- **Format:** `cfk_…`. It is shown once; only a hash is stored.
- **Use:** `Authorization: Bearer cfk_…` on any `/api/v1` route that keys may use.
- **Identity:** a key acts as the admin who made it, only within its scopes. It can have an expiry date and be revoked.

| Scope | Lets the key |
|---|---|
| `read` | See clients, projects, videos, runs, analytics, posts, accounts, review status, ideas and playbooks |
| `write` | Create projects; send a version for client review |
| `spend` | Start runs, choose a niche, regenerate a scene (uses AI budget) |
| `publish` | Schedule or cancel posts of **approved** videos |

Routes are closed to keys by default. A route opens to keys only when its policy action allows it (§5.2).

### 5.2 The permission rules (policy)

One table, `auth/internal/policy.ts` (`ACTIONS`), decides who may do what:
- the web app;
- API keys;
- connected apps;
- the in-app assistant;
- background jobs.

Each action has:
- a minimum role (`viewer`, `editor`, `admin`);
- an effect (`read`, `write`, `spend`, `publish`, `destructive`), which is also the scope a key needs;
- whether keys may use it.

**Always refused** for API keys, connected apps, AI agents and jobs (`humanOnly`), on every entry point and again
inside the services:
- approving a video for the client (`approval.decide`);
- overriding a failed quality check (`qc.override`);
- continuing past a contradicted fact (`facts.override`).

Also not open to keys:
- editing project settings;
- managing intel sources;
- editing playbooks;
- pause, resume and retry controls;
- billing;
- the team.

The MCP tools and the in-app assistant's tools are generated from this table, so they can never do more than it allows.

Every action is audited. The audit log records **which key or app** an action came through: **Audit** page, the "via"
chip; CSV export, the `via` column.

### 5.3 MCP server

The MCP server lets AI agents such as Claude use CreatorFlow.

- **Endpoint:** `POST /api/v1/mcp`. Locally that is `http://localhost:3000/api/v1/mcp`. It uses Streamable HTTP with JSON-RPC.
- **Sign-in:** an API key (`Bearer cfk_…`) or an OAuth token from a connected app (§5.4).
- **Code:** `modules/mcp/internal/mcp.controller.ts` and `tools.ts`.

**Tools** (each needs the scope of its action; `tools/list` shows only the tools the caller may use):

| Tool | Scope | What it does |
|---|---|---|
| `list_clients` | read | Clients (brands) with their default platforms |
| `list_projects` | read | Projects, newest first, optionally for one client |
| `get_project` | read | One project: client, settings, video mode, recent activity |
| `list_videos` | read | Videos of a project, or planned videos across the workspace |
| `get_video` | read | One video: topic, status, versions, QC and review state |
| `list_runs` | read | Pipeline runs, newest first |
| `get_run_status` | read | Run status, why it waits, and each step with its error |
| `get_analytics` | read | Views, likes, comments, shares, engagement |
| `get_playbook` | read | What has worked for a client (§7) |
| `list_opportunities` | read | Ranked, cited ideas from the client's sources (§6) |
| `estimate_run` | read | Cost of a run before starting it, and whether plan and budget allow it |
| `get_review_status` | read | Client review state of a video's versions. There is no approve tool. |
| `list_accounts` | read | Connected social accounts and their status |
| `list_posts` | read | Scheduled, published and failed posts |
| `create_project` | write | Create a project for a client (spends nothing) |
| `send_for_review` | write | Send a finished version to the client. The review link goes by e-mail and is never returned to the agent. |
| `start_run` | spend | Start a pipeline run. Can run as an MCP task. |
| `choose_niche` | spend | Pick a niche for a run waiting at `pick_niche` |
| `regenerate_scene` | spend | Rewrite one storyboard scene with guidance |
| `schedule_post` | publish | Schedule an **approved** version to one account |
| `cancel_scheduled_post` | publish | Cancel a post that has not started uploading |

**Behaviour:**
- **Idempotency.** Write tools take an `idempotencyKey`. A retry with the same key returns the first result instead of doing the work again.
- **Tasks.** `start_run` can run as an MCP task: the client polls `tasks/get` and reads `tasks/result`, both backed by the run.
- **Tracing.** A `_meta.traceparent` from the client joins CreatorFlow's trace.

**How to connect:**

| Client | How |
|---|---|
| MCP Inspector (local testing) | `npx @modelcontextprotocol/inspector` → Streamable HTTP, URL `http://localhost:3000/api/v1/mcp`, header `Authorization: Bearer cfk_…` |
| Claude Code | `claude mcp add --transport http creatorflow http://localhost:3000/api/v1/mcp`, then `/mcp` → Authenticate. The browser opens CreatorFlow's sign-in and consent page. |
| Claude (web) | Settings → Connectors → add a custom connector with `https://<your domain>/api/v1/mcp`. It needs a public HTTPS address; for local testing use a tunnel. |
| n8n, Zapier, scripts | Call the REST API (or the MCP endpoint) with an API key |

### 5.4 OAuth 2.1 (connected apps)

OAuth lets apps such as Claude connect without a person copying a key. Code: `auth/internal/oauth.controller.ts`.

**Discovery:**
- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-authorization-server`

An unauthenticated MCP call answers 401 with a `WWW-Authenticate` header that points to the first of these.

**Endpoints** (under `/api/v1/oauth`):

| Endpoint | Purpose |
|---|---|
| `register` | Registers the client (Dynamic Client Registration) |
| `authorize` | The consent page |
| `token` | Issues tokens; refresh tokens rotate |
| `revoke` | Revokes a token |
| `connections` | Lists the person's connected apps |

The client can also identify itself with a Client ID Metadata Document instead of registering.

**Rules:**
- PKCE is required.
- Consent is bound to **one workspace**.
- The person picks the scopes (`read`, `write`, `spend`, `publish`).
- A connected app is limited by the same policy as a key (§5.2).
- People see and disconnect their apps in **Settings → Developers → Connected apps**.

### 5.5 Outbound webhooks

CreatorFlow calls your URL when something happens. Set it up in **Settings → Developers → Webhooks**:
- up to 10 endpoints per workspace;
- public addresses only;
- a delivery log and a test ping.

**Events:**
- `run.completed`, `run.failed`, `run.gate_waiting`;
- `review.decided`;
- `post.published`, `post.failed`;
- `analytics.updated`.

**Headers:** `x-creatorflow-event`, `x-creatorflow-delivery` (unique id), `x-creatorflow-timestamp`,
`x-creatorflow-signature`.

**Signature:** `v1=` + hex HMAC-SHA256 of `timestamp + "." + rawBody` with the endpoint's secret. Verify it like this:

```js
const crypto = require('crypto');
function verify(secret, headers, rawBody) {
  const ts = headers['x-creatorflow-timestamp'];
  const want = 'v1=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const got = headers['x-creatorflow-signature'] || '';
  const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300; // reject replays older than 5 minutes
  return fresh && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
```

**Delivery:**
- Failed deliveries retry with backoff.
- An endpoint is turned off after 20 failures in a row; turning it back on resets the count.
- Use `x-creatorflow-delivery` to ignore duplicates.

### 5.6 Social platforms (publishing connectors)

| Platform | Connect | Publishes | Analytics |
|---|---|---|---|
| YouTube | Google OAuth (`yt-analytics.readonly` included) | Shorts upload | Views, likes, comments; retention and watch time from YouTube Analytics |
| Instagram | Meta OAuth | Reels | Views, likes, saves, shares, skip rate |
| Facebook | Meta OAuth | Page videos | Views, reactions, watch time |
| Threads | Meta OAuth | Video posts | Views, likes, replies |

Accounts belong to a client and are connected in **Social**. Code: `modules/publishing` and `modules/analytics`.

Live posting needs the platform reviews listed in [24-Platform-Review-Pack](24-Platform-Review-Pack.md). Until those
are approved, posting is limited to the accounts the review allows.

---

## 6. Content intelligence: ideas from the client's own sources

Code: `modules/intel`.

**Sources** (per client, on the client page):

| Kind | How it is read |
|---|---|
| `rss` | The feed |
| `web` | The page |
| `youtube` | A channel address is recognised and read as its video feed |
| `upload` | A document the team uploads. It is kept, never pruned, and cited as `upload://`. |

Fetching is SSRF-safe: public addresses only, robots.txt respected, size and time limits.

**Processing:**
- Items are de-duplicated (SimHash) and split into full-text chunks.
- They become **opportunities**: a title, angle, suggested hooks, format and length.
- Each opportunity gets a 0–100 score from relevance, velocity, novelty and fit, with citations.

**Using opportunities:**
- **Use** on an opportunity starts a new project with its topic.
- **Research** writes ideas from those sources and checks every citation.
- **Fact check.** The script step extracts each claim and checks it against the cited sources. A contradicted claim stops the run at `fact_review`. Continuing past it needs a person and a reason, and is audited.

---

## 7. The learning loop: what works for each client

Code: `modules/learning`.

**Outcomes:**
- Each post's results are frozen at **72 hours, 7 days and 30 days**.
- They are scored against the account's own baseline (standard deviations), not against other accounts.
- Metric definitions are versioned (`m2`). They add hook hold, completion, saves and follows when the platform reports them.

**Features.** Each video records its hook type, length, format, mode and posting time.

**Playbook** (client page, Playbook card):
- Appears once a client has at least 6 posts with results.
- Shows per-feature effects with sample sizes, e.g. "Question hooks: +0.42σ (n=9)", shrunk towards zero when the sample is small.
- Rebuilt nightly as a new version.

**Steering the next video.** The script step receives the playbook and a **hook suggestion** chosen by Thompson
sampling. Sometimes this is an experiment, so the system keeps learning.

**In plain words.** The insight-summariser skill explains the playbook in 2–3 sentences and up to 5 actions. A guard
refuses any summary that uses a number not in the playbook.

---

## 8. Background jobs

Periodic jobs run once per tick across all replicas, under a lease, on the `system` queue (`platform/scheduler.ts`).

| Job | What it does |
|---|---|
| `schedule.tick` | The planner: starts runs for planned videos when their slot comes |
| `analytics.catch-up` | Collects post metrics |
| `learning.nightly` | Freezes outcomes and rebuilds playbooks |
| `intel.fetch` | Reads client sources and refreshes opportunities |
| `approval.reminders` | Reminds clients about pending reviews |
| `billing.tick` | Billing periods and payment follow-up |
| `lifecycle.tick` | Onboarding and lifecycle e-mails |
| `alerts.scan`, `alerts.deliver` | Finds and sends operational alerts |
| `backups.scheduled` | Database backups |
| `ops.prune`, `retention.tick`, `purge.tick`, `offboarding.tick` | Cleanup, data retention, deleting closed workspaces |

The tick intervals are set by `*_TICK_MS` settings in `.env`.

---

## 9. Where to see things in the app

| What | Where |
|---|---|
| Runs, steps, gates, the live log | **Runs** → a run |
| Scenes, Motion previews, edit, QC report (with blamed scenes) | **Projects** → a project → **Video** (tabs `#scenes`, `#motion`, `#edit`, `#qc`) |
| Client sources, ranked ideas, playbook and its summary, scene library | **Clients** → a client |
| Motion templates and their live preview | **Motion templates** (`/templates`) |
| AI providers, routes, keys, budget | **AI models** (`/ai`) |
| API keys, connected apps, webhooks | **Settings → Developers** |
| Who did what, and through which key or app | **Audit** |
| System health, queues, alerts | **Ops** |
| Social accounts | **Social** |

---

## 10. How to test

**Automated tests** use their own database (`creatorflow_test`) and never real credentials (`test/setup-env.ts` blanks
every vendor key). Run them from `apps/backend`, one Jest at a time:

```
npx jest --runInBand --forceExit test/<file>.spec.ts
```

| Area | Test files |
|---|---|
| Pipeline and retries | `phase2`, `stage2-lanes`, `stage4-dispatch` |
| Video, render, QC | `phase5`, `phase6`, `stage6-scene-qc`, `g3-music` |
| Policy, keys, MCP, OAuth, webhooks | `stage4-policy`, `stage4-api-keys`, `stage4-mcp`, `stage4-mcp-tasks`, `stage4-oauth`, `stage4-webhooks` |
| Skills | `stage4-skills`, `stage5-summary` |
| Intel, fact check, learning | `stage5-intel`, `stage5-sources`, `stage5-factcheck`, `stage5-learning`, `stage5-metrics` |
| Tenant guard, tracing, audit | `stage2-tenant`, `stage2-trace`, `stage4-audit-via` |

**Simulation switches for a run.** These work in simulation mode; pass them as `simulate` in the start-run body:

| Switch | Effect |
|---|---|
| `failScene: { node, sceneNo, kind, times }` | A scene's image or clip fails (retry paths) |
| `hangNode` | A step never finishes (watchdog) |
| `badOutput` | The model returns invalid JSON once (repair) |
| `motionFault`, `motionFaultTwice` | The Motion HTML breaks its contract |
| `qcFault: 'black' \| 'silence'` | The render fails QC (goes to `qc_review`) |
| `sceneQcFail: [n]`, `sceneQcFailTimes` | The scene judge fails scene *n* (automatic regeneration) |
| `fakeMedia` | Instant fake media for orchestration tests |

**Before every commit**, from the repo root:
- `node scripts/check-secrets.mjs`
- `node scripts/check-boundaries.mjs`

---

## 11. Where to change what

| To change | Look in |
|---|---|
| Pipeline steps, templates, gates | `packages/shared/src/pipeline.ts`; engine: `orchestration/internal/engine.service.ts`; worker: `worker.service.ts` |
| What a step does | Content steps: `content/internal`; visual steps: `production/internal/processor.service.ts` |
| QC checks | `production/internal/qc.ts`, `scene-qc.ts` |
| Prompts and skills | `content/internal/prompts.ts`, `skills.ts` |
| Providers and routing | `packages/shared/src/ai.ts`, `ai-gateway/internal/gateway.service.ts`, `capabilities.ts`, `adapters.ts` |
| Permissions | `auth/internal/policy.ts` (one table; MCP and assistant tools follow it) |
| MCP tools | `mcp/internal/tools.ts` |
| Webhook events | `webhooks/internal/webhooks.service.ts` |
| Rendering (FFmpeg, Chromium) | `render/internal` |
| Database | `apps/backend/prisma/schema.prisma` and numbered SQL migrations |
