# 05 · Proof of Concept (POC)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Proof of Concept report |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | POC-1 (clickable prototype) complete; POC-2 spikes planned |
| Owner | Product Owner, with the Tech Lead |
| Prototype | **https://claude.ai/artifact/YQeEX55UCPTnaxRQ46Xyw4** |
| Source | `creatorflow/index.html`, `data.js`, `core.js`, `views-a.js`, `views-b.js` |

---

## 1. Purpose

The POC tests two things before committing to the full build:

1. **Product fit.** Does a guided, mostly automated pipeline, with people only at the gates, fit how the agency works? Do clients understand the approval portal?
2. **Technical risk.** Can the risky parts work with free or cheap AI and on a laptop?
   - Motion HTML → MP4 rendering
   - Local models
   - Platform publishing
   - Crash recovery

The POC has two stages.

| Stage | What | Status |
|---|---|---|
| **POC-1** | Clickable, fully interactive prototype with simulated data and a simulated pipeline engine | **Done**, published as an artifact |
| **POC-2** | Technical spikes with real code for the riskiest pieces | Planned for Phase 0–2 ([13-Project-Plan](13-Project-Plan.md)) |

## 2. POC-1: the clickable prototype

### 2.1 What it is

The prototype is a single-page web app with **17 screens**, a **simulated 13-step pipeline engine**, light and dark themes, and a client review portal.

- **Simulated:** all data is made-up example data. No real AI calls, rendering or posting happen.
- **Realistic:** the engine's rules match the planned real system (gates, approval-blocks-publish, scene-level failure and retry, publish confirmation, idempotent publish keys). Stakeholders can therefore judge the real behaviour.

### 2.2 Screen walkthrough

| Screen | What you can do | Proves |
|---|---|---|
| Dashboard | Start a new automation; see KPIs, a 90-day views chart, spend, projects, upcoming posts and activity | One place for status and cost (BR-06) |
| Automation Studio | Watch the 13-step pipeline run live. Use Start, Pause, Resume, Stop, Retry, Skip and Regenerate. Switch templates (Full / Script+Voice / Topic→Publish / Custom). Inspect any step | Pipeline control model (PR-02, FR-ORC-*) |
| Niche Discovery | Pick 1 of 10 scored niches; the run waits at this **gate** | Human-in-the-loop gate (FR-ORC-05) |
| Content Research | Review 10 ideas with hooks and trend signals | FR-RES-01 |
| Script Studio | Edit hook, body and CTA, switch language, view versions | FR-SCR-* |
| Storyboard Studio | 8 scene cards with prompts, camera and transition | FR-SB-01 |
| Voice Studio | Choose a voice and preview it (browser speech), with a waveform | FR-VO-01 |
| AI Video Studio | Scene list (scene 5 **fails on purpose** and is retried alone), edit timeline, QC checks | Scene-level retry (FR-ORC-06), QC (FR-QC-01) |
| Media Library | Browse and upload assets (drag-drop) | FR-MED-* |
| Client Approval | Approval queue; review player with timestamped comments and version history | FR-APR-* |
| Review portal (`#review`) | What a client sees: no app chrome, approve or request changes | Client experience (J2) |
| Content Calendar | Drag-drop scheduling and post details | FR-CAL-* |
| Social Accounts | Connect accounts (simulated OAuth); the publish form **only unlocks after approval**; stages Queued → Uploading → Processing → **Published only after confirmation**; Facebook fails once and is retried with the **same idempotency key** | BRL-01, BRL-03, FR-PUB-03/05/06 |
| Analytics | Views by platform with crosshair tooltips; top content | FR-ANL-02 |
| AI Model Settings | Providers per category, masked keys, test and replace a key, health (one provider in error) | FR-AI-05/06 |
| Team / Billing / Settings | Members and roles, plans (no real payments), appearance (System / Light / Dark) | FR-AUTH-03, FR-SET-01 |

### 2.3 Findings from POC-1

| # | Finding | Decision |
|---|---|---|
| F1 | The 13-step canvas made the process easy to understand. Live status and an always-visible run log were what reviewers valued most. | Keep the canvas and the run log as the primary screen |
| F2 | Two gates (niche and approval) are the right amount of human input. More gates slow things down. | Keep exactly two gates, plus "budget reached" |
| F3 | Turning Publish on while Approval was off was a loophole. | Rule: turning Publish on forces Approval on (FR-ORC-02) |
| F4 | Refreshing the publish status took focus away from the caption field while typing. | Live updates must never move focus (UX rule in [18-UX-Spec](18-UX-Spec.md)) |
| F5 | The 9:16 player was too large on laptop screens, and the approval grid was crowded below 1400 px. | Responsive limits defined in the UX spec |
| F6 | Stakeholders asked for a minimal look in both light and dark mode. | Minimal tokens and a theme switch adopted (prototype v2) |
| F7 | The "cheap AI" question: Claude cannot produce video directly. | Motion mode added: the AI writes animated HTML, and we render it (ADR-005) |
| F8 | Cost needs to be visible and capped, not only estimated. | Budget hard cap with reservations (FR-BUD-02) |

### 2.4 What POC-1 does **not** prove

- That real AI outputs meet the quality bar (script quality, voice naturalness, image consistency).
- That rendering speed on the actual laptop meets the targets.
- That publishing works under real platform rules (audits, limits, token expiry).
- That crash recovery and exactly-once publishing work. POC-1 only simulates them.

POC-2 covers these.

## 3. POC-2: technical spikes (planned)

Each spike is time-boxed, produces a short findings note, and has clear pass criteria.

| Spike | Question | Approach | Pass criteria | Time-box |
|---|---|---|---|---|
| S1 Local GPU check | What can the laptop run? | `nvidia-smi`; benchmark Ollama 8B, FLUX schnell (quantized if needed), Kokoro, whisper.cpp | Image ≤ 20 s; TTS of 60 s ≤ 30 s; 8B LLM ≥ 15 tokens/s; otherwise route to the cloud | 1 day |
| S2 Motion HTML → MP4 | Can the AI write HTML that renders the same every time? | Claude Sonnet 5.5 writes 5 sample scenes against the contract; Playwright `seek(t)` capture → FFmpeg | 5/5 pass the contract checks; identical frames on re-render; 60 s ≤ 3 min | 2 days |
| S3 Script quality on free tiers | Are Gemini and Groq free tiers good enough for scripts? | Same 10 briefs through Gemini Flash, Groq Llama, Claude Haiku 5.5; blind-rated by editors | Free tier average ≥ 3.5/5, or Haiku 5.5 chosen as the default | 2 days |
| S4 Crash-safe pipeline core | Do the outbox, BullMQ stalled-job recovery and conditional updates prevent loss and duplicates? | Minimal NestJS + Postgres + Redis + BullMQ skeleton; kill -9 tests | CH-01, CH-04, CH-05 pass on the skeleton | 3 days |
| S5 Publish to test accounts | Do resumable upload and container flows work, and can a crash be reconciled? | YouTube private upload; IG test account container → publish; fake crash between steps | Exactly one post; status Published only with a platform ID | 3 days |
| S6 Voice alignment | Are word timings good enough for captions and Motion sync? | Kokoro TTS → whisper.cpp alignment | Drift < 100 ms over 60 s | 1 day |

## 4. Go / no-go criteria for the full build

- **Go** if S2, S4 and S5 pass. These are the core value and the reliability promise.
- If S1 fails (small GPU), go ahead with Hybrid mode as the default and cloud images.
- If S3 fails, use Claude Haiku 5.5 as the default script writer (about $0.005 per script).

## 5. How to view the prototype

1. Open the prototype link above.
2. Click **START NEW AUTOMATION** on the Dashboard.
3. Pick a niche when asked.
4. Watch scene 5 fail, then retry it in the Video Studio.
5. Approve in Client Approval, or open `#review` for the client view.
6. Publish in Social Accounts.
7. Use the theme button in the top bar to switch between light and dark.
