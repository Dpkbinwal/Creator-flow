# 27 — Project Style References: "Make Our Videos Look Like These" (Plan)

Status: **Phases A–E built** (2026-11-30)

> **Phase E as built:**
> - **Queueing:** every render made while a pack is active is queued for a **style-match score** (`style_scores`,
>   migration **0043**). The edit step queues it in the same transaction as the media version, and the worker scores it.
> - **Measured parts:** the render is measured like a reference and compared with the references (medians):
>   - colour (nearest-colour distance between palettes);
>   - pace (median shot length);
>   - motion energy;
>   - brightness.
> - **Vision judge** (`style-judge@1`, one repair): the render's contact sheets and each reference's first sheet go to a
>   vision model. It returns look, character and graphics scores, up to 4 notes, and one **guidance** line in neutral
>   style words.
>   - With no vision model, no budget, or a bad answer, the score is **measured only** and says so.
>   - The call is billed.
> - **The score:** a weighted mean of the parts it has (look 45 %, graphics 15 %, colour 12 %, character 10 %,
>   pace 8 %, motion 6 %, brightness 4 %). It is **advisory** and never blocks publishing (decision 5).
> - **API:** `GET /videos/:id/style-score` (`{score, lookActive}`), `POST` to check again (audited).
> - **Closer to the references:** `POST /runs/:id/steps/image/commands {command:'regenerate', guidance, withClips:true}`
>   regenerates the picture scenes with the guidance (the image prompt now carries the regenerate guidance). It then
>   remakes those scenes' clips, renders again and scores again. Without `withClips`, behaviour is unchanged.
> - **Web:** a **Style match** card on the video page (score, part bars, notes, editable guidance, "Closer to the
>   references", "Check again").
> - **Not in E:**
>   - An image-embedding (CLIP-type) similarity; the vision judge stands in for it.
>   - A per-scene "match reference 2".
> - **Tests:** `test/style-score.spec.ts`, including the live judge against the local fake Anthropic.

> **Phase D as built:** each generation step reads the project's **active** pack when it runs (`StyleLookService`).
> The steps record `stylePack {id, version}` in their outputs. Precedence: video choice → active pack → brand kit →
> defaults. Brand colours stay the palette.
> - **Storyboard:**
>   - The writer gets the look: medium, rendering, lighting, colour, camera, settings, texture, pace, and the no-names
>     rule.
>   - The storyboard style becomes the pack's medium, and the character becomes the pack's **original character**.
>   - **The mix:** in Cheap and Premium projects, about (1 − visualShare) of scenes become Motion scenes. The
>     graphic-suited ones go first (numbers, numbered tips, contrasts, questions, quotes), and scene 1 does too when the
>     hook is text, a stat or a question. Only an AI-read pack sets a mix.
> - **Images:** every scene prompt gets the pack's style suffix (style, lighting, colour, original-artwork rule, avoid).
>   The pack's **character sheet** becomes the storyboard's character reference while the character matches the brief,
>   so no new reference image is drawn.
> - **Premium clips:** the image-to-video prompt gets the pack's camera move (from pace and camera).
> - **Motion:**
>   - The writer prompt gets the look and the preferred preset mix.
>   - Presets render the **style tokens**: text case, regular weight, font class (the brand font wins), easing
>     (smooth, snappy or bouncy) and stage zoom by energy.
>   - The simulated writer skips content presets the pack never uses, and picks the free choice by a seeded weighted
>     draw.
> - **Captions and music:** the pack's caption style and music mood apply unless the video has its own choice. The
>   video page's pickers show "Project look: …" as the default.
> - **Not in D:**
>   - Pace does not change scene lengths. They follow the narration; the pace only guides the storyboard writer.
>   - Overlays (emoji, arrows, UI cards) on picture scenes are not added.
>   - Several style reference frames are not passed to image providers; no adapter accepts reference images yet.
>   - These go to E or a provider spike.
> - **Tests:** `test/style-look.spec.ts`.

> **Phase C as built:**
> - **Test rounds** (migration **0042**, columns on `style_packs`): `POST …/style-pack/:packId/test-shots {sample?, newCharacter?}`
>   queues a round on a draft, and the worker runs it.
>   - It draws the **original character sheet** (front, three-quarter and side views) when the pack has a character
>     brief and no sheet exists for that brief yet, or when a redraw is asked for. The sheet is reused as the reference
>     image for character shots.
>   - It makes **3 stills** for the sample sentence (opening shot, character or detail, room for captions) and a
>     **4 s clip** from the first.
>   - Prompts come from the pack (`style-test@1`), so no extra AI call is needed: scene + style prompt + lighting +
>     colour + avoid + "original artwork, no text, logos or existing characters".
>   - The default sample is the project topic or the first sentence of its brief.
>   - With no video provider only the clip is skipped, with a note; with no image provider the round fails with the
>     reason. Every call is billed to `ai_usage`.
>   - A round is marked **outdated** when the look (prompts, character brief, visual traits) changes after it.
> - **Approval:** `POST …/approve` makes the draft **active** and archives the previous active pack. `POST …/copy` makes
>   a new draft from an active or archived pack (no AI call). `POST …/retire` turns the active pack off. All are audited.
> - **Web:** a Test shots block on the Style Pack panel (references next to the shots and clip, prompts, notes), plus
>   Approve, Copy and Turn off buttons and an "in use" banner.
> - **Not in C:** passing several style reference frames to image providers (no adapter uses `reference` images yet).
>   This moves to D together with the provider choice.
> - **Tests:** `test/style-tests.spec.ts`.

> **Phase B as built:**
> - **Vision on the gateway:** a `text` call can carry `images` (JPEG/PNG). Catalogue providers have a `vision` flag
>   (Gemini Flash, Claude Haiku, Claude Sonnet), and the router skips the others with "cannot read images". The Claude
>   adapter sends base64 image blocks before the text; the Gemini adapter sends `inlineData` parts.
> - **The read:**
>   - One call (`style-read@1`) sends every ready reference's contact sheets (≤ 3 per reference) and measurements.
>   - The answer is a zod `StyleRead`: summary, medium, visual traits, character design language, an **original**
>     character brief, screen design mapped to our catalogue, mix, hook, preset weights, music, image style and
>     negative prompts, key screens, gaps and conflicts.
>   - The prompt forbids names of artists, studios, brands, people and characters.
>   - A bad answer gets one repair.
> - **No vision model, or no budget:** a pack is built from the measurements (`source: 'measurements'`), and its gaps
>   say why.
> - **The pack:** table `style_packs` (migration **0041**), versioned (`queued → building → draft | failed`). A newer
>   draft archives the older one.
>   - The worker tick claims and builds packs.
>   - The chosen key screens are re-extracted from the originals at 1080 px as **style reference frames**.
>   - The call is billed to `ai_usage` and settles its budget hold.
>   - `stale` is shown when the references change.
> - **API:** `GET/POST /projects/:id/style-pack`; `PATCH …/:packId` edits a draft (summary, prompts, character brief,
>   caption style, music mood, easing, overlays, preset weights).
> - **Web:** a Style Pack panel on the Style page with a build/rebuild button, the read by section, reference frames,
>   editable prompts and settings, preset weight sliders, gaps and conflicts.
> - **Tests:** `test/style-pack.spec.ts`. It covers the helpers, the API in simulation, and the live path against the
>   local fake Anthropic: image blocks, one repair, billing, frames, and a non-vision provider being skipped.

> **Decisions (user, 2026-11-30):**
> 1. References belong to the project only; each project can have its own style.
> 2. Brand colours are the default.
> 3. Limits are set by us: 3 references per project, videos ≤ 90 s, images allowed, all plans.
> 4. No paid provider spike. Phase B uses the image providers already connected, and a comparison comes later.
> 5. The similarity score stays advisory and never blocks publishing.
>
> **Phase A as built:**
> - Table `style_references` (migration **0040**) and a `style` module (`/projects/:id/style-references`: list, add with
>   rights confirmation, retry, delete).
> - A DB-polled worker tick (`STYLE_TICK_MS`) claims queued references. Stale claims are retried, with at most 3
>   attempts. A permanent error (too long, unreadable) fails at once, with its reason.
> - `RenderService.measureReference`: format, cuts via per-frame RGB scene scores (a big score, or a lone spike
>   relative to its neighbours, so graphics cuts on the same background count and in-shot animation does not), median
>   shot, first cut, motion energy, energy class, k-means palette, brightness and contrast, loudness, and timestamped
>   3×3 keyframe contact sheets (just after each cut, plus one a second, at most 27).
> - Web: a **Style** page per project (`/projects/[id]/style`, button in the project header) with drag-and-drop
>   upload, a rights checkbox, per-reference numbers, swatches, key screens with a full-size view, and a "Together"
>   summary.
> - Tests: `test/style-references.spec.ts`. · Owner: production / AI gateway · Builds on [26](26-Trending-Video-Styles-Plan.md)

## 1. The goal

Per project, the team uploads **2–3 reference videos and/or images** (Shorts, Reels, stills, character art). CreatorFlow
analyses **what is on screen**:
- how characters look and are drawn;
- the illustration or render style of the scenes;
- how graphics, text and captions are laid out and animated;
- the pace and transitions.

Every video then **generated through the APIs** in that project (AI images, image-to-video, Motion scenes by Claude or
another writer) **looks similar** to the references.

We reproduce the **style**: medium, palette, line, lighting, composition, graphic language and pace. We do **not**
reproduce the **content**: the specific characters, people, logos, footage or text in the references. Where the
references feature a character, we design an **original character in the same style** for the project and keep it
consistent across videos (see §9).

## 2. Two layers of "look"

| Layer | What it covers | Produced by | Mode |
|---|---|---|---|
| **A. Visual style** | Art style and medium (3D render, flat vector, anime, watercolour, paper cut-out, photoreal…), character design, environments, lighting, camera framing, colour grade | **AI image API → image-to-video API** (today's Premium path) | Premium |
| **B. Screen design** | On-screen text and graphics: type, caption look, overlays (arrows, emoji, UI cards, progress bars), layouts, motion moves, transitions, pace | **Motion presets and captions** (26) driven by style tokens | All modes (overlays on Premium and Cheap; full scenes in Motion) |

A reference usually has both: a 3D "what if" Short is mostly layer A with bold captions (layer B), while a finance
explainer is mostly layer B. The profile records both, plus a **mix** (share of AI-visual scenes versus graphic scenes),
so generation follows the same balance.

## 3. What exists already (reuse)

| Need | Already have |
|---|---|
| Upload video / images | Media Library (mp4 / webm / mov / png / jpeg, up to 500 MB) |
| Per-scene AI image with a reference picture | `kind: 'image'` with `reference?: Buffer` (FR-SB-03 character reference); adapters for Cloudflare, Replicate and Gemini |
| Image → video | `kind: 'video'` (Premium), conformed to scene size and length |
| Consistent character across scenes | Storyboard character description plus one reference image, made on first need |
| Frame / signal analysis | ffmpeg toolkit (probe, scene cuts, frame stats, loudness) |
| Speech | Transcription engine |
| Graphics layer | 8 Motion presets and 6 caption styles (26) |

**Missing:**
- image input on the text gateway (vision, to read the references);
- a **project style pack** (style prompt, negative prompt, style reference images, character sheet) fed into every
  image and video call;
- style tokens inside the presets;
- the data model and UI.

## 4. Pipeline

```
upload 2–3 videos/images
  └▶ ① measure (ffmpeg, no AI): pace, cuts, colour, motion energy, text share, audio
  └▶ ② pick key screens: keyframes per shot → contact sheets; images used as-is
  └▶ ③ vision read (Claude): per screen → layer A traits, layer B traits, characters, layout
  └▶ ④ merge → Style Profile (draft) + Style Pack (prompts, reference crops, palette)
  └▶ ⑤ test shots: generate 3–4 sample frames + one 4 s clip with the pack → team compares side by side
  └▶ ⑥ approve (or tweak and re-test)
  └▶ ⑦ every new video in the project: storyboard, images, clips, Motion scenes and captions follow the pack
  └▶ ⑧ similarity check on output frames versus the references → score and notes
```

### ① Measure (deterministic)
- **Pace:** cuts via ffmpeg scene detection, giving cuts per minute, median shot length and how fast the hook lands.
- **Colour and motion:** colour palette (5 swatches), brightness and contrast, motion energy per second.
- **Text and audio:** share of frames with text; loudness; voice versus music; words per minute from the transcript.

### ② Key screens
- **Videos:** the frame just after each cut plus one per second, about 24 per reel, tiled into timestamped 3×3 sheets.
- **Images:** used directly.
- **Crops:** close-ups of characters and of graphic elements are cropped from the best frames, so the vision read and
  the test shots get clean examples.

### ③ Vision read (Claude, or any vision-capable model behind the gateway)
Per sheet or image it returns zod-validated JSON:
- **Layer A:** medium, rendering, line and edge quality, shading and lighting, colour grade, texture, camera
  (shot sizes, angles, lens feel), environment style, and the **character design language**: proportions, head-to-body
  ratio, eyes, outlines, materials, how expressive they are.
- **Layer B:** text placement, size, case and weight, caption look, overlay elements, how graphics enter and exit,
  transitions, background treatment.
- **Mix:** which shots are AI-visual and which are graphic or text.
- **Written outputs:**
  - a **style prompt** (positive) and a **negative prompt** for the image model, in neutral words and never the
    names of artists, studios or characters;
  - an **original character brief** for the project in the same design language (when the references are
    character-driven).

### ④ Merge → Style Profile and Style Pack
- The **Style Profile** holds the measurements and traits: pace, mix, layer A and layer B, music energy. Numbers use
  the median; traits go by majority vote; conflicts are flagged.
- The **Style Pack** is what generation consumes:
  - `stylePrompt` and `negativePrompt`;
  - **style reference images**: 2–4 crops from the uploads, used only as a style signal for providers that accept
    reference images, never as content;
  - the palette and colour grade;
  - the **character sheet**: an original character made from the brief (front, three-quarter and side views,
    generated once and reused as the FR-SB-03 reference image);
  - **style tokens** for the presets and captions (layer B).

### ⑤ Test shots and ⑥ approve
A **Style** tab on the project:
- shows the references, the profile in plain words and the pack (prompt, palette, character sheet);
- **Generate test shots** produces 3–4 stills and one short clip for a sample sentence, shown **next to the
  references**;
- the team tweaks traits or prompts, drops a reel, or regenerates the character, then **Approves**.

Packs are versioned, and a new version applies to new generations only.

### ⑦ Generation follows the pack
Precedence: **video override → project Style Pack → brand kit → defaults** (brand logo and colours stay unless "use
the reference colours" is on).

| Step | What changes |
|---|---|
| Storyboard | Scene lengths from the pace. Each scene's type from the mix (AI visual or graphic preset). Every scene prompt is written **in the pack's visual language**, with the project character where the references use one |
| Image (per scene) | Prompt = scene prompt + `stylePrompt`; negative prompt; seed per scene; **style reference images** and the **character sheet** passed to providers that accept image input (others rely on the prompt). The provider choice prefers style-reference-capable models when a pack is active |
| Image → video | The clip prompt carries the pack's camera and motion language (slow push-in or whip pans, calm or energetic) |
| Motion scenes | Presets read the style tokens (type, motion intensity, entrances, transitions, background). The writer prompt includes the pack summary |
| Captions / overlays | Caption style, position, case and size; overlay elements (arrows, emoji, UI cards) on AI-visual scenes too |
| Music | Mood and energy from the profile |

### ⑧ Similarity check
Per render:
- sample frames;
- compare them with the references on palette, pace and motion energy (from ①);
- compare visual style with an **image-embedding similarity** (a CLIP-type model; local or API is to be decided);
- optionally run a vision judge for consistency checks ("character proportions match the sheet").

The result is a **style score with notes** on the video, plus a "**closer to the references**" regenerate action.
It is advisory at first.

## 5. Provider notes (check at build time)

- **Reading the references:** Claude vision through the existing Claude adapter, extended with image content blocks.
- **Image generation with a style reference:**
  - Our adapters already pass one `reference` image.
  - We will widen this to `styleRefs[]` plus `characterRef`, and record per provider which inputs it supports.
  - Text-only models (for example FLUX schnell on Cloudflare) get the style prompt only, so they will match less
    closely. The UI says so and suggests a style-reference-capable provider.
  - Which vendors and models to support is decided in phase B: compare 2–3 candidates on the same pack with a small
    spike and the ⑧ score. No vendor claims in this doc until that spike runs.
- **Image-to-video:** the existing Premium video providers. Style comes mostly from the conditioning image, so the
  image step matters most.
- **Simulate mode / tests:** a deterministic profile and pack from ① alone. The fake vendors return tinted
  placeholders, so the pipeline runs end to end with no keys, and `setup-env.ts` blanks any new vendor keys.

## 6. Data model and API (migration **0040**; confirm the number with parallel sessions)

- `style_references`: project, media asset, kind (video / image), status, measurements, key-screen and crop asset ids,
  per-reference traits, rights confirmation (user and time), error.
- `style_packs`: project, version, profile JSON, pack JSON (prompts, palette, tokens), style-ref asset ids,
  character-sheet asset id, test-shot asset ids, status (`draft | active | archived`), approved by and at.
- Generation records the pack version in the storyboard, image, video, motion and edit outputs.
- API:
  - `POST/DELETE /projects/:id/style-references` (at most 3 per project; videos ≤ 90 s);
  - `POST /projects/:id/style-pack/analyse`;
  - `GET/PATCH /projects/:id/style-pack`;
  - `POST …/test-shots`;
  - `POST …/approve`;
  - `POST …/character/regenerate`.
- Jobs: `style.analyse` and `style.test_shots` on the existing worker queue, idempotent per asset checksum.

## 7. Phases

| Phase | Scope | Result |
|---|---|---|
| **A. References + measurements** | Upload videos and images on the project, rights checkbox, ① + ②, Style tab with sheets and numbers | The team sees the pace, colours and key screens of their references |
| **B. Read + pack + provider spike** | Gateway vision input, ③ + ④, zod schemas, simulated pack; spike of 2–3 image providers with style references, scored by ⑧; widen the image input to `styleRefs[]` + `characterRef` | A draft Style Pack and a chosen provider |
| **C. Test shots + approve** | ⑤ + ⑥ UI, original character sheet, pack versioning | An approved, previewed look per project |
| **D. Generation follows it** | Storyboard mix and pace, image / video prompts and refs, preset style tokens, captions and overlays, music | New project videos look like the references |
| **E. Similarity + iterate** | ⑧ score, "closer to the references" regenerate, per-scene "match reference 2" | A measurable, adjustable likeness |

A–D is the first usable release.

## 8. Cost

- **Reading the references:** about 3 sheets per reel plus crops, a few cents per reference, done once and cached.
- **Test shots:** 3–4 images plus one short clip per test round, shown before each run as usual (AI price preview).
- **Generation:** the same number of calls as Premium today. Style-reference-capable image models may cost more per
  image, and the provider spike in phase B records this.

## 9. Rights, privacy and safety

- Upload only (no Instagram or YouTube link scraping). The uploader confirms the right to use the files as a style
  reference.
- References are private to the workspace. They are never used for training and are deleted with the project or by
  client offboarding.
- **Style, not copies.** We do not recreate a specific video, person, logo, or copyrighted or trademarked character.
  - Prompts are written in neutral style terms, without artist, studio or character names.
  - Characters are **original designs** in the same visual language.
  - The writer and image prompts forbid copying text, logos or identifiable people.
  - Real people in references are never reproduced; we record only that a presenter or face cam is present.
- Style reference crops go to image providers only as a style signal, under the same data rules as today's character
  reference.

## 10. Limits and risks

- **How close it gets depends on the provider.** Text-only models only approximate a style; reference-image models
  get closer. The test shots make this visible before money is spent on full videos.
- **Character consistency** across many scenes is the hardest part. The character sheet plus a fixed seed strategy
  helps; the ⑧ check catches drift.
- **Live-action references** (vlogs, talking heads) cannot be generated faithfully. They are flagged, and we offer
  stock footage plus layer B graphics instead.
- **Mixed references** give a muddy style. The merge flags conflicts and the team can drop one.

## 11. Open questions (decide before Phase A)

1. Should references belong to the **project** only, or also to the **client's brand kit** (one look for all its
   projects)?
2. Default colours: **brand** (proposed) or **reference**?
3. Limits: 3 references, videos up to 90 s? Which plans?
4. Budget for the phase B provider spike (a few dollars of image and video calls)?
5. Should the similarity score ever **block** publishing, or stay advisory?
