# 28 — Reel Format: Instant Preview and Story Export (Plan)

Status: **Plan only, nothing built** (2026-12-06) · Owner: production / render / web

> Goal: use the open-source **Reel** format and player (github.com/davidtoska/reel, MIT) to give users an **instant,
> free, editable preview** of a video before the FFmpeg render. Later, offer an **interactive story export** as a new
> output type. The MP4 pipeline (Motion HTML → Chromium → FFmpeg) stays as it is: Reel never replaces the render.

## 1. What Reel is

- **Format `reel/1`:** a `reel.json` file plus a `media/` folder (a folder or a `.zip`). The file has:
  - `title`, `language`, optional `music` and `defaults`;
  - `slides[]`, each with an `id` and a `duration`, up to 12 `layers` and up to 4 `audio` clips (each with a `transcript`).
  - Layers are `image`, `video`, `text` or `shape`. Each has `x, y, w, h` in percent of the canvas, `start`/`end`,
    `fadeIn`/`fadeOut`, and pan/zoom (`motion`) for images. Music is lowered automatically under narration.
  - The format is frozen; the packages use semantic versioning.
- **Packages (TypeScript, ESM only, no dependencies):**
  - `reel-player` (browser): `new ReelPlayer(el)`, `load()`, `loadReel()`, `play()`, `pause()`, `seek()`, `next()`,
    `seekToSlide()`, the `slidechange` event, full screen, `destroy()`.
  - `reel-format` (Node and browser): `validateReel()` (fix-it messages), `readReelPackage()`, `writeReelPackage()`,
    `checkPackageFiles()`.
  - `reel-schema`: the JSON Schema.
- **Maturity:** about v1.0.1, 1 star, one maintainer. **Treat it as early-stage:** pin exact versions or vendor the
  code in (§7).
- **Main limit:** it only plays in a browser and cannot export a video file. It has no Motion HTML and no FFmpeg
  effects.

## 2. Why

- Today, every change to the scene order, timing, an image or the voice needs a worker render (minutes of FFmpeg and
  Chromium time) before the user can see the result.
- Most edits are timing and choice edits. A rough cut in the browser that updates as you edit would:
  - cut the number of renders;
  - shorten the time to approval;
  - give clients on public review pages something to watch before the final render exists.

## 3. Scope

| Phase | What | Value | Size |
|---|---|---|---|
| **A** | Spike: map one storyboard to `reel.json` by hand and play it in a test page | Confirms fit and limits | ½ day |
| **B** | **Instant preview** on the video page (read-only) | See the cut before rendering | 2–3 days |
| **C** | **Live editing in the preview:** reorder, retime, swap the image; changes save to the storyboard | Fewer renders | 3–4 days |
| **D** | Preview on **public review pages** (doc 24) before the MP4 exists | Earlier client feedback | 1–2 days |
| **E** | **Story export:** a downloadable `.zip` package plus an embeddable player link | New output type | 3–5 days |
| F (idea) | Reuse the strict versioned schema pattern for our own internal scene plan | Fewer bad handoffs between steps | later |

Not in scope:
- replacing the FFmpeg render;
- Motion HTML inside Reel;
- burned-in caption styles (doc 26) in the preview. The preview shows plain text captions from the transcript.

## 4. Mapping CreatorFlow → reel/1

Source tables (doc 08): `storyboards`, `scenes` (scene_no, duration_ms, transition), `media_assets` (kind image /
clip / audio / motion_html), `voice_tracks`, and alignment from whisper.cpp.

| CreatorFlow | Reel | Notes |
|---|---|---|
| video title, script language | `title`, `language` | |
| `scenes` ordered by scene_no | `slides[]`, `id = "scene-<no>"` | `duration = duration_ms / 1000` |
| scene's latest `clip` asset | `video` layer, full frame (0,0,100,100) | preferred when it exists |
| else scene's `image` asset | `image` layer + `motion` from `camera` / `movement` | e.g. push-in → zoom 1.0→1.1 |
| `motion_html` asset | **not supported** → its poster frame as an image + a "Motion shown in final render" badge | §8 |
| `transition` (fade) | `fadeIn` / `fadeOut` on the layer | cuts → none |
| voice track, sliced per scene by alignment | `audio[0]` with `start`, `duration`, `transcript` | or one track on slide 1 if slicing fails |
| project music | `music` (lowered automatically under narration) | |
| caption words | `text` layer, bottom third | plain styling only |
| aspect 9:16 | **gap**: Reel is 16:9 only → letterbox the vertical frame inside the canvas | §8; check the spike for a portrait option |

The mapper is a **pure function** in `@cf/shared`: `toReel(input): Reel`. It is easy to unit test, and the backend and
web both use it.

## 5. Design

### Backend (`production` module, read model)
- `GET /videos/:id/preview.reel.json`, with a `?version=` option:
  - builds the input from the active storyboard and its newest assets, runs `toReel`, then `validateReel`;
  - returns `{reel, warnings[]}`;
  - media URLs are short-lived signed storage URLs, sent with CORS headers for the web origin;
  - no worker job, no billing, cached by a hash of the storyboard version and asset ids.
- Phase C: edits reuse the existing storyboard commands (reorder, set duration, choose asset). No new write paths.
- Phase D: a public review token can read the preview (same rules as the review pages in doc 24).
- Phase E: `POST /videos/:id/exports/reel`:
  - a worker builds a zip with `writeReelPackage`, after `checkPackageFiles`;
  - stores it as a `media_versions` row with `format = 'reel'`;
  - is audited and counted against a plan limit.

### Web
- A `<ReelPreview video=… />` client component (dynamic import, `ssr: false`, because the package is ESM-only and uses
  the DOM):
  - wraps `ReelPlayer`;
  - `slidechange` highlights the scene in the storyboard list, and clicking a scene calls `seekToSlide`;
  - has a "Preview (rough cut)" label with the note "Final render adds motion graphics, caption styles and effects";
  - shows a first-click "Tap for sound" overlay, because browsers block autoplay sound.
- Phase C: the storyboard panel and the preview share state. After an edit, the page calls `loadReel()` with the new
  JSON locally, so the user sees it at once, and saves in the background, rolling back on error (the same pattern as
  Appearance settings).
- It must meet the bar in [[UI must beat the prototype]]: checked at 1920 and 390 px, light and dark, keyboard
  (space = play/pause, ←/→ = previous/next scene).

### Feature flag
- `reelPreview` per workspace, off by default. Phase E sits behind a plan entitlement.

## 6. Tests

- **Unit:** `toReel` snapshots for:
  - an image-only storyboard;
  - a clip-based storyboard;
  - one with a Motion scene;
  - one with a missing asset;
  - voice slicing.
  Every output must pass `validateReel`.
- **Contract:** the backend endpoint returns a valid reel with signed URLs, and a public token only reads its own video.
- **e2e (Playwright):**
  - the preview loads and plays;
  - clicking a scene seeks there;
  - an edit shows instantly and persists after reload;
  - there are no console errors.
- **No real credentials:** tests use local fixtures only (setup-env lockdown stays as it is).

## 7. Dependency and risk

| Risk | Mitigation |
|---|---|
| Single maintainer, low adoption | Pin exact versions; if it goes stale, **vendor** the packages into `packages/reel-vendor` (MIT, small, no dependencies) |
| ESM-only with Next.js | Client-only dynamic import; confirm in phase A |
| 16:9-only canvas vs 9:16 Reels/Shorts | Letterbox; if that is unacceptable, either propose portrait upstream or fork |
| Preview ≠ final render (Motion, captions, effects) | Clear "rough cut" label; Motion poster badge; the final MP4 is always the approval artefact |
| CORS / signed URL expiry mid-playback | URL lifetime ≥ 2× video length; refresh the reel on error |
| Limit of 12 layers / 4 audio clips per slide | Our scenes use 1–3 layers; the mapper warns and trims |

## 8. Open questions (answer in phase A)

1. Is the letterboxed 9:16 preview acceptable, or is portrait support a blocker?
2. Can we slice the voice track per scene reliably from alignment, or should we play one continuous track?
3. Motion scenes: use a poster frame, or a pre-captured short clip of the Motion HTML (costs a render)?
4. Phase E: is there real demand for interactive story exports (picture books, kiosks, embeds)? Check with sales before
   building.

## 9. Order of work

A (spike, decide) → B → C → D → E only if §8 Q4 says yes. Each phase gets a Progress Log entry (doc 21) and
traceability rows (doc 17).
