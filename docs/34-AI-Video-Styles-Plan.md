# 34 · AI Video Styles Engine Plan

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Plan: named video styles, quality tiers, fal.ai video models, credits |
| Version | 1.0 (2026-12-09) |
| Status | Phases 1–4 built (branch `feature/video-styles`); Phase 0 waits for a fal.ai key and a $150 spike cap |
| Related | [10-AI-Model-Strategy](10-AI-Model-Strategy.md) · [26-Trending-Video-Styles](26-Trending-Video-Styles-Plan.md) · [27-Reference-Reel-Style](27-Reference-Reel-Style-Plan.md) · [29-Scale](29-Scale-and-Extensibility-Plan.md) · [31-Extension-Contracts](31-Extension-Contracts.md) |

## Context
The product's core value is the finished video. Today the pipeline (topic → niche → research → script → storyboard → voice → image → video → edit → QC → publish) is fully built, but the *look* is limited:
- 3 video modes: Cheap (Ken Burns), Motion (HTML), Premium (image-to-video). Premium has one live vendor (`replicate-wan`, Wan 2.1 480p).
- A Style Pack (from reference reels) feeds prompts via `look.ts`, but there is **no named style catalog** (anime, clay, sketch…). Storyboard falls back to 4 generic looks (`content/internal/prompts.ts:331`).
- Billing is plan quota + per-video overage; **no credits**. Nothing gates models by plan.
- docs/26 Phase 3 ("AI video clips, needs vendor decision") and docs/29 V4 ("image vendor that accepts references") are open.

**Goal:** a user picks a **style** (12 at launch) and a **quality tier**. The system picks the best model, shows the credit cost upfront, and renders a consistent, on-style video. Users pay with **credits on top of their plan**.

**Owner decisions (2026-12-09):** credits on top of plans · aggregator first (fal.ai, Replicate as backup) · all 12 styles · Auto model choice + quality tier (Standard / Pro / Ultra).

---

## 1. Style catalog — `packages/shared/src/video-styles.ts` (new)
12 launch styles: **cartoon_2d, anime, flat_vector, comic_book, storybook, sketch_whiteboard, claymation, toy_bricks, 3d_animation, retro_low_poly, realistic_cinematic**, plus the existing **motion_graphics** (HTML).

Each `VideoStyleDef` holds:
- `id, label, description, previewStill, previewLoop` (gallery assets)
- `recipe`: `stylePrompt`, `negativePrompt`, `cameraHints`, `motionHints` (e.g. clay = "stop-motion stepped frames, 12fps feel"), `palette?`, `captionStyle`, `musicMood`
- `keyframe`: preferred image models per tier + optional style LoRA id + `referenceStrength`
- `animate`: per tier, an ordered list of video model ids (fallbacks), `fps`, `maxClipSec`, plus a `postFx` such as `frame_step_12` for clay or `paper_grain` for storybook (FFmpeg filters in `render/internal/ffmpeg.ts`)
- `cheapFallback`: how Standard / Free renders it without AI video (keyframe + Ken Burns, or Motion `sketch` preset for whiteboard)
- `safety`: generic names only. No brand or IP terms in prompts (no "Pixar", "Ghibli", "LEGO"); a lint test enforces this.

Admin can override any recipe and price at runtime (same pattern as `PlanCatalog` / `ProviderOverride`) → table `VideoStyleOverride`.

**Generation approach (all AI styles): keyframe-first.**
1. Claude (the "director" prompt) writes a per-scene shot list in the style's vocabulary.
2. Generate an on-style keyframe still (FLUX family with a style LoRA or reference).
3. Animate with image-to-video.

This keeps characters and look consistent across scenes. It reuses the existing image → video nodes, character sheet (`style/internal/tests.ts`) and `characterRef()`.

## 1b. Which engine renders each style (Claude HTML vs AI video models)
Claude outputs code, not video pixels. **HTML → video already works**: Motion mode has Claude write HTML. `MotionFarm` / `render.renderMotion` plays it in headless Chromium (Playwright) and FFmpeg records the frames to MP4. We extend this lane beyond text cards. Claude can write SVG characters, CSS/GSAP-style keyframes, Canvas drawing and Three.js (WebGL) scenes, all rendered the same way at near-zero cost.

Three render lanes, chosen per style and tier:
| Lane | How | Cost / 60 s | Good for |
|---|---|---|---|
| **A. Claude-code (HTML/SVG/Canvas/Three.js)** | Claude writes the animated scene, Chromium + FFmpeg record it | ~$0.02–0.10 (tokens only) | sketch_whiteboard (SVG stroke-draw "hand drawing" effect), flat_vector, motion_graphics, comic_book (panels, halftone, speech bubbles), retro_low_poly (Three.js flat-shaded meshes), simple cartoon_2d (SVG puppets) |
| **B. Hybrid** | AI model makes on-style **still images**; Claude HTML animates them (parallax layers, camera moves, character cut-outs, text, bubbles) | ~$0.05–0.30 | storybook, comic_book, anime, cartoon_2d, toy_bricks at Standard tier |
| **C. AI video model** | Keyframe still → image-to-video model (fal) | ~$1–4 | claymation, 3d_animation, anime (real motion), toy_bricks (Pro), realistic_cinematic (only this lane works; HTML can't fake real footage) |

So **Standard tier = lane A or B for most styles** (cheap, works on every plan). **Pro/Ultra = lane C** for true motion. `VideoStyleDef.lanes[tier]` records which lane applies. Lane A needs new **scene kits** in `production/internal/presets.ts` beyond the current 8 presets: `svg_draw`, `puppet_2d`, `comic_panel`, `parallax_layers`, `lowpoly_3d`. Each kit is a vetted template Claude fills with slots, not free-form HTML, so renders stay reliable. The existing validate → one repair → render loop is reused. Three.js needs a local, pinned copy in the render sandbox (no CDN at render time).

## 1c. Lessons from the "Claude + Remotion + Ootto reel" guide (competitor workflow)
That guide does manually what CreatorFlow automates: Claude writes the video as code (Remotion), renders the MP4, the user reviews, then publishes. It confirms lane A works and adds 6 requirements:
1. **Platform safe zones**: no text near the top, the bottom or the right edge (Instagram/TikTok/Shorts buttons). Add `SAFE_ZONES[platform][aspect]` in `shared/media.ts`. Use it in `render/internal/captions.ts`, the lane A scene kits and the Claude director prompt. QC flags text inside a blocked zone.
2. **Still-frame check before the full render**: grab 1 frame per scene and have the vision judge look for cut-off, covered or unreadable text and off-style looks. Fix before rendering. This is cheap and stops wasted credits on lane C. Extends `qc()` into a pre-render `frame_check` step.
3. **"Make 1 first, then the series"**: a pilot video → user approves → **style lock** (style recipe, seed, character sheet, Style Pack snapshot) → the rest of the batch reuses the lock, one at a time. Fits the multi-video projects in docs/23: add `Project.styleLockId`.
4. **Honest QC report**: list what was *not* checked (e.g. audio quality, fact accuracy of prices or claims) next to what passed. Add `QcReport.unchecked[]`.
5. **Post kit per approved reel**: caption, 3–5 hashtags and a cover line (plus a cover frame). Reuse or extend the publishing post-text step.
6. **Own voice upload**: the user records the script on their phone and we use it instead of TTS (the transcribe step still gives word timings for captions). Zero credits.

Also: Ootto charges **credits** for videos made in-app, which validates the credit model. Remotion stays out as the engine (docs/29 §14). Our Chromium + FFmpeg lane does the same job; the V11 Remotion pilot stays a separate decision.

## 2. Model matrix (third-party price readings Sep–Nov 2026; Phase 0 confirms on fal.ai pages)
**Image (keyframes)**
| Model | ~Cost | Use |
|---|---|---|
| FLUX schnell (Cloudflare free tier / fal) | $0–0.003 | Standard keyframes |
| FLUX Kontext LoRA (fal) | $0.035 per MP (rounded up, so ~$0.07 for 1024²) | Style LoRA + reference images → closes **V4** |
| FLUX Kontext Pro (fal) | ~$0.04 | Pro/Ultra keyframes, character consistency |

**Video (image-to-video), grouped into 3 price bands**
| Band | Models (candidates) | ~Cost / s | Credits / s (×250) |
|---|---|---|---|
| Budget | Veo 3.1 Lite ($0.03 no audio), Wan 2.x/3 (~$0.05–0.10) | $0.03–0.10 | 8–25 |
| Mid | Kling 3 Standard ($0.084), Kling 3 Pro ($0.112–0.14), Hailuo 02 Pro (~$0.08), Veo 3.1 Fast ($0.10) | $0.08–0.14 | 20–35 |
| Top | Veo 3.1 ($0.20; $0.40 with audio), Seedance 2.0 (~$0.24–0.68) | $0.20–0.68 | 50–170 |

Readings vary widely between sources, so prices live in the catalog as data (as today) and are refreshed in Admin. Phase 0 picks the winner per style × band from a blind A/B on a fixed prompt set.

**Key design consequence: "hero seconds".** A full 60 s video in top-band AI motion would cost $12–40, which is too much. Each tier instead buys a number of **AI-motion seconds** spent on the hero scenes (hook, climax, CTA). The director prompt marks those scenes; the other scenes use lane A/B.
| Tier | AI-motion seconds / 60 s video | Band | Est. cost to us | Credits charged |
|---|---|---|---|---|
| Standard | 0 (lanes A/B only) | — | $0.05–0.60 | **0**: uses plan video quota, as today |
| Pro | up to 20 s | Mid (Budget for drafts) | ~$1.6–3.0 | ~400–700 |
| Ultra | up to 40 s (user can raise to full length) | Top | ~$8–16 | ~2,000–4,000 |

Users can move the slider: more or fewer hero seconds, with the credit cost updating live.

## 2b. Style recipes (launch set)
| Style | Standard lane | Pro/Ultra lane | Keyframe prompt core (generic, no IP) | postFx / notes |
|---|---|---|---|---|
| cartoon_2d | A (SVG puppets) or B | C | bold outlines, flat cel shading, expressive characters | none |
| anime | B (stills + parallax, speed lines) | C | cel-shaded anime illustration, dramatic lighting | speed-line overlay kit |
| flat_vector | A | A (+ C hero optional) | flat vector, geometric shapes, limited palette | brand colours by default |
| comic_book | A/B (panels, halftone, bubbles) | B + C hero | inked lines, halftone dots, panel layout | halftone filter, bubble kit |
| storybook | B (watercolour stills, page-turn) | C | soft watercolour children's illustration, paper texture | paper grain, page-turn transition |
| sketch_whiteboard | A (SVG stroke draw-on, hand cursor) | A | black marker line art on white board | existing `sketch` preset → new `svg_draw` kit |
| claymation | B (clay stills, stepped Ken Burns) | C | handmade plasticine figures, fingerprints, miniature set | `frame_step_12` (12 fps stepped look) |
| toy_bricks | B | C | plastic interlocking toy-brick figures and sets | studs/bevel look via prompt only; no brand words |
| 3d_animation | B | C | stylised 3D animated-film look, soft GI lighting | none |
| retro_low_poly | A (Three.js flat-shaded) | A + C hero | low-poly flat-shaded 3D, 90s console look | dither/scanline optional |
| realistic_cinematic | B (photoreal stills + stock clips) | C (only real option) | cinematic photo, 35 mm, shallow depth of field | grade LUT; AI-label required |
| motion_graphics | A (existing presets) | A | — | existing Motion mode |

Every recipe lives in `video-styles.ts` with a `version`. Changing a recipe bumps the version, so old videos stay reproducible.

## 3. Provider layer
- **`ai-gateway/internal/fal.ts` (new)**: `LiveAdapter` with `image()` and `video()`. Uses fal's queue API (submit → poll → fetch → cancel on abort), modelled on `replicate.ts`. One adapter, many catalog entries (`fal-kling-pro`, `fal-seedance`, `fal-flux-kontext`, …), keyed by `model`.
- **Generalise `replicate.ts`** so any Replicate model id works (backup route).
- **Extend contracts**:
  - `VideoInput` (`adapters.ts:34`) gains `negativePrompt?`, `aspect`, `cameraMotion?`, `endFrame?`, `withAudio?`.
  - `ImageInput` gains `lora?` and `styleRefs?[]`.
  - `ProviderDef.features` gains `styles?: string[]`, `i2v`, `t2v`, `maxClipSec`, `aspects`, `audio`.
  - `capabilities.ts fit()` checks these.
  - Bump `provider@1.3.0` in `shared/contracts.ts` and docs/31.
- **Router**: new `resolveStyleRoute(style, tier, plan)` in `shared/video-styles.ts` returns the ordered candidates. They are passed as `prefer` into the existing `AiGatewayService.call()`, so the breaker, quota, fallback and budget all keep working unchanged.
- Add the new vendor key to the blank list in `setup-env.ts` (tests never use real keys).

## 4. Credits (on top of plans)
- **Unit**: 1 credit = $0.01 retail. `credits = ceil(costUsd × 100 × markup)`, with markup 2.5 by default (≈ 60% gross margin). Formula in `shared/credits.ts`; markup editable in Admin per band. **Credits are spent only on AI-motion seconds and premium keyframes.** Standard videos keep using the plan's video quota, so the existing billing stays intact.
- **Plan grants / month (proposal, editable)**:
  | Plan | Credits | ≈ Pro videos | Worst-case cost to us |
  |---|---|---|---|
  | Free | 100 | a 5 s hero taster | $0.40 |
  | Starter $29 | 1,000 | ~2 | $4 |
  | Creator $79 | 3,000 | ~5 | $12 |
  | Agency $249 | 12,000 | ~20 | $48 |
  | Enterprise | custom / BYOK | — | — |

  Plan credits expire monthly; purchased packs last 12 months; spend plan credits first.
- **Top-up packs** (proposal): 1,000 = $10 / ₹899 · 5,000 = $45 / ₹3,999 · 20,000 = $160 / ₹13,999, via Razorpay payment links (`razorpay.ts`). GST rules come from `billing.service.ts`.
- **Admin dashboard**: margin per band (credits debited vs `ai_usage` cost), top spenders, refund rate per model.
- **Plan gating per tier**:
  - Free: Standard only, watermark, 720p (finally enforced).
  - Starter: + Pro.
  - Creator / Agency: + Ultra.
  - Defined in `PlanDef.features` and checked in `EntitlementsService`.
- **DB (migration 0070+, confirm number with the parallel session)**:
  - `CreditWallet` (workspace, balance, held)
  - `CreditLedger` (append-only: grant / purchase / hold / settle / release / refund / expire, with idempotencyKey)
  - `CreditPack`
  - `VideoStyleOverride`
  - `Video.style`, `Video.qualityTier`, `Project.defaultStyle`
- **Flow**: `runs/estimate` returns `{credits, seconds, model}` per scene → UI shows "This video costs ~180 credits". `RunsService.start` places a **credit hold**, mirroring `budget.service.ts reserve/settle`. `EngineService.recordUsage()` settles actual cost per call. Failed or regenerated clips caused by vendor errors are refunded automatically. Wallet empty → step waits at a new `credits_needed` gate with a top-up link.
- The USD budget stays as the platform-side safety net, and the per-video quota stays as is.

## 5. Pipeline changes
- `content/internal/prompts.ts`: storyboard prompt takes the style recipe and replaces the 4 hard-coded looks. New prompt version `storyboard@N`, with Claude Sonnet as director for Pro/Ultra.
- `content/internal/processor.service.ts storyboard()`: writes the style plus per-scene `camera/motion` in the style's vocabulary.
- `production/internal/processor.service.ts image()` / `video()`: use `resolveStyleRoute`, pass LoRA, refs and negative prompt, then apply `postFx` after `conformClip`.
- `style/internal/look.ts`: precedence becomes scene override → video style → Style Pack → brand kit → default. A Style Pack can now be "based on" a catalog style.
- QC: `score.service.ts` + the vision judge check **style adherence** per scene. A miss triggers one auto-regenerate (credits refunded if it still fails).
- New `style_preview` endpoint: 1 keyframe + a 3 s clip in the chosen style before the full run (cheap, charged a few credits).

## 6. UX (web now, mobile via the same API)
- **Style gallery**: looping previews, quality-tier toggle, credit cost chip, and a "try 1 scene" preview button. Lives in the video studio and the project setup wizard (`apps/web/app/(app)/projects/[id]/…`).
- Credit wallet page, top-up checkout, a usage history taken from the ledger, and low-balance alerts.
- Per-scene style or tier override in the storyboard editor.
- **Mobile app** (later phase): there is no mobile app in the repo. Plan an Expo (React Native) client on the existing REST/OAuth API: discover topic → pick niche → pick style → preview → render → publish. Design every endpoint above API-first so mobile needs no backend work.
- Must beat the POC-1 prototype UI on every screen (standing rule).

## 6b. Data model & API (detail)
**Prisma (migration numbers agreed with the parallel session first; next free is 0070)**
- `CreditWallet { workspaceId @unique, planBalance, packBalance, held, planPeriodEnd }`
- `CreditLedger { id, workspaceId, kind (grant|purchase|hold|settle|release|refund|expire|adjust), credits, balanceAfter, runId?, stepId?, aiUsageId?, packId?, reason, idempotencyKey @unique, createdAt }`. Append-only, monthly partitions like `ai_usage`.
- `CreditPack { id, credits, priceUsd, priceInr, active }` · `CreditPurchase { id, workspaceId, packId, invoiceId, status }`
- `VideoStyleOverride { styleId, recipe Json, active, version }`
- `StyleLock { id, projectId, styleId, styleVersion, seed, characterSheetAssetId, packSnapshot Json, pilotVideoId }`
- Add `Video.style`, `Video.qualityTier`, `Video.heroSeconds`; `Project.defaultStyle`, `Project.styleLockId`; `Scene.hero Boolean`, `Scene.lane`; `QcReport.unchecked Json`; `PlanDef.credits`, `PlanDef.tiers[]`.

**API (backend, also used by the future mobile app)**
- `GET /styles`: catalog + previews + tiers allowed on the current plan
- `POST /videos/:id/style-preview`: 1 keyframe + 3 s clip (charged credits)
- `GET /runs/estimate?style=&tier=&heroSeconds=` → `{quotaUse, credits, perScene[], models[]}`
- `GET /credits/wallet` · `GET /credits/ledger` · `POST /credits/packs/:id/checkout`
- `POST /projects/:id/style-lock` (from an approved pilot video)
- MCP tools: `list_styles`, `estimate_video`, `start_run` gains `style`/`tier`

## 6c. Lane A scene kits (Claude fills slots, never free-form HTML)
| Kit | Tech | Slots Claude writes |
|---|---|---|
| `svg_draw` | SVG `stroke-dashoffset` draw-on + hand cursor | shapes/paths list (from icon set + simple primitives), labels, order, timing |
| `puppet_2d` | SVG character rig (head/arms/mouth layers) | pose sequence, mouth open/close from word timings, background, props |
| `comic_panel` | CSS grid panels, halftone, speech bubbles | panel layout, image or illustration per panel, bubble text |
| `parallax_layers` | 3–5 PNG layers (from lane B stills, background removed) | camera path, depth per layer, overlays |
| `lowpoly_3d` | Three.js (pinned local copy), flat shading | scene primitives, palette, camera orbit |

The kits are deterministic and frame-stepped (virtual time, as Motion is today). They keep the `validate → repair once → render` loop. A kit gallery page lets QA see every kit at all 3 aspect ratios.

## 6d. Phase 0 benchmark protocol
- 5 fixed briefs (product explainer, story, listicle, news, motivational) × 12 styles × 3 tiers.
- Per cell, record: cost, latency, failure rate, and the vision-judge style score. Then 3 people do a blind ranking.
- Choose the model per style × band; record the choice in docs/10 and the catalog.
- Total spike spend is capped at **$150** (enforced by the existing budget service).

## 7. Phases
| Phase | Scope | Exit |
|---|---|---|
| **0 Spike (3–4 d)** | fal + Replicate keys; script `scripts/style-bench.ts` renders 12 styles × 3 tiers × 5 fixed prompts; blind ranking; real cost/latency | Model matrix frozen in `video-styles.ts`; prices in the catalog |
| **1 Foundations (1 wk)** | `fal.ts` adapter, contract 1.3.0, catalog types, `resolveStyleRoute`, feature-fit routing, unit tests with simulated providers | Gateway renders a Pro clip through fal in a dev run |
| **2 Styles in pipeline (1.5–2 wk)** | Storyboard director prompt, keyframe-first image/video, postFx, look.ts precedence, 12 recipes, IP-term lint; lane A scene kits (svg_draw, puppet_2d, comic_panel, parallax_layers, lowpoly_3d) and lane B hybrid | One 30 s video per style, end to end; lane A/B styles at ≤ $0.30 |
| **3 Credits (1–1.5 wk)** | Wallet/ledger/packs migration, estimate + hold/settle/refund, `credits_needed` gate, plan grants + tier gating, Razorpay top-ups, admin pricing | Ledger reconciles with `ai_usage` to the cent in tests |
| **4 UX (1–1.5 wk)** | Style gallery, preview-1-scene, wallet + top-up, per-scene override, watermark/720p enforcement on Free | Usability pass vs POC-1 |
| **5 Quality loop (1–1.5 wk)** | Style-adherence QC + auto-regenerate, character consistency across scenes, style-score dashboard; safe zones, pre-render frame check, pilot → style lock → series, QC "unchecked" list, post kit, own-voice upload | Benchmark: ≥ 80% scenes pass style judge; 0 safe-zone violations |
| **6 Mobile (later)** | Expo app on the existing API | Separate plan doc |

## 7b. Risks & open decisions
| # | Risk / decision | Mitigation / owner call |
|---|---|---|
| R1 | Vendor prices change or vary by resolution/audio | Prices are catalog data; Admin refresh; margin dashboard alerts if margin < 50% |
| R2 | fal outage or model removed | Replicate backup route + circuit breaker; lane B fallback so the video still finishes |
| R3 | Style/IP complaints (anime, 3D-film, toy bricks look) | Generic prompts only, IP-term lint, no named-character prompts, moderation on user prompts |
| R4 | Realistic style misuse (deepfakes of real people) | Block real-person names/faces in prompts; AI-label + C2PA always on for realistic_cinematic |
| R5 | Character drift across scenes | Style lock + character sheet + Kontext references; QC consistency check |
| R6 | Credit-ledger bugs = money bugs | Append-only ledger, idempotency keys, nightly reconcile vs `ai_usage`, refund automation tests |
| D1 | Final credit prices and plan grants | Owner, after Phase 0 real costs |
| D2 | Default tier for paid plans (Standard vs Pro) | Owner; suggestion: Standard default, with a Pro upsell in the estimate |
| D3 | Model licences (Wan, Kling, Veo, Seedance terms via fal) | Check commercial-use terms in Phase 0 (`licence.commercial` must be true to route) |
| D4 | GPU self-hosting later (Wan on RunPod/Modal) | Revisit at ~2k Pro videos a month |

## 8. Using Claude Code more on this build
- **`creatorflow-app/CLAUDE.md`** (none exists): monorepo map, run/test commands, rules (progress log after each step, migration numbering with the parallel session, no real creds in tests, AGPL repos idea-only, no brand names in style prompts).
- **Project skills in `.claude/skills/`**:
  - `add-video-style`: scaffolds a catalog entry, recipe, preview job, lint, tests and docs row.
  - `add-ai-provider`: scaffolds an adapter, catalog entry, contract test, and the `setup-env` blank key.
  - `style-bench`: runs the Phase 0 benchmark and writes a results table into docs.
- **Subagents in `.claude/agents/`**:
  - `prompt-tuner`: iterates one style's recipe against the bench and judge scores.
  - `cost-auditor`: checks every new model's credit price vs margin and ledger reconciliation.
  - `docs-keeper`: updates the progress log and traceability matrix.
- **Hooks**: after edits under `packages/shared` or `ai-gateway`, run typecheck plus that package's jest (respecting the shared-jest turn-taking rule).
- **Parallel work**: worktrees per phase track (adapter vs credits vs UI). Use `/code-review` before each merge. A multi-agent Workflow for the Phase 0 bench fan-out (12 styles in parallel), only when you ask for it.
- **Headless `claude -p`** in CI for nightly style-regression renders with a vision-judge report.

## 9. Docs to write/update on execution
- New `docs/34-AI-Video-Styles-Plan.md` (this plan).
- Update docs/10 (model matrix), docs/26 Phase 3 → decided, docs/29 V4 → closed by FLUX Kontext on fal, docs/31 (provider 1.3.0), docs/08 (new tables), docs/09 (wallet/estimate/preview APIs).
- `21-Progress-Log.md` gets an entry after every step.

## 10. Verification
- **Unit**: route resolution per style × tier × plan; credit formula; ledger hold/settle/refund idempotency; IP-term lint; `fit()` features. Simulated providers only.
- **Integration**: dev run with the fal key → one 30 s video per style. Check the `ai_usage` sum = the ledger debits, the estimate is within ±15% of actual, and a vendor failure falls back and refunds.
- **E2E (web)**: pick style → preview 1 scene → render → wallet decremented → empty wallet hits the `credits_needed` gate → top-up (simulated Razorpay) resumes the run.
- **Quality**: the `style-bench` script re-run; style-judge pass rate and benchmark time per mode recorded in docs/benchmarks.

## 11. Build status (what is in the code)
| Phase | State | What was built | Where |
|---|---|---|---|
| 0 Spike | 🟡 harness | `style-bench` estimates for free; `--run` spends with a hard cap and writes a blind review sheet | `apps/backend/src/style-bench.ts` |
| 1 Foundations | ✅ | Style catalog (12 × 3 tiers), `resolveStyleRoute`, IP-term lint, 11 fal models with one shared key, queue adapter, provider contract 1.3.0 | `shared/video-styles.ts`, `ai-gateway/internal/fal.ts` |
| 2 Pipeline | ✅ | Style on project/video (0080), route kept on the run, storyboard in the style, hero scenes as AI clips, finishing passes, kits `comic_panel` + `lowpoly_3d` | `production/internal/*`, `render.service.ts postFx` |
| 3 Credits | ✅ | Wallet + ledger + run holds + packs (0081), plan grants and tier gating, estimate, 402 `CREDITS_NEEDED`, pack checkout (simulated / Razorpay link), BYOK calls are not charged | `shared/credits.ts`, `billing/internal/credits.*` |
| 4 UX | ✅ | Style gallery with animated previews, tier switch with plan locks, AI-motion slider, live estimate; project default + per-video style; Billing → Credits; top-up dialog on 402 | `apps/web/components/video-style.tsx`, `credits.tsx`, `e2e/video-styles.mjs` |
| 5 Quality loop | ✅ | Platform safe zones (shared data; caption QC uses them), scene judge `scene-qc@3` (style adherence fails only for a named style and is remade automatically; UI overlap warns), QC "not checked" list, pilot → style lock → series (0082), post kit per render, own-voice upload | `shared/quality-loop.ts`, `production/internal/scene-qc.ts`, `workspace/internal/style-lock.*`, `publishing/internal/post-kit.*`, `components/quality-loop.tsx` |
| 6 Mobile | 📝 plan | Expo app plan on the existing API; 5 small backend additions; store-billing decision | `docs/35-Mobile-App-Plan.md` |

**Not built yet in Phase 5 (follow-ups):** the separate pre-render frame check (today the scene judge looks at the finished render and V8 remakes only the failing scenes, so a Pro/Ultra re-render repeats the hero clip of that scene only), a style-score dashboard, and the ≥ 80 % style-judge pass-rate benchmark (needs Phase 0's real models). The post kit's cover line is text shown with the cover frame; it is not burned into the image.

**Not built yet in Phase 3 (follow-ups):** expiry of purchased credits after 12 months (the date is stored; a nightly job will apply it), an Admin screen for credit adjustments (`CreditsService.adjust` exists), the margin dashboard, and re-holding credits when a failed run is retried (spends still go to the ledger).

