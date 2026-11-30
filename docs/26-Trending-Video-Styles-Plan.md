# 26 — Trending Video Styles (Plan)

Status: **Phase 1 (caption styles) and Phase 2 (Motion presets) built** (2026-11-30) · Owner: production / render

> Goal: make CreatorFlow videos look like what performs on Instagram Reels and YouTube Shorts right now, without new
> vendors in the first phases. Everything below renders through the existing pipeline (Motion HTML → Chromium →
> ffmpeg, captions burned in with libass).

## 1. Why

The renderer works, but the look is generic: the Motion writer gets a one-line `Style:` hint and invents a layout per
scene, and the simulated writer has three fixed layouts of drifting shapes. Captions had one look (karaoke fill).

## 2. What is trending (web research, 2026-11-29)

Sources are mostly tool-vendor blogs, so numbers are directional.

| Trend | Signal | Fit |
|---|---|---|
| Animated word-by-word captions (1–4 words, active word coloured/enlarged; karaoke, pop, bounce, typewriter, keyword box) | Strongest. Opus Pro, 13.5 M clips: 80 % captioned; 78.6 % animated vs 1.6 % static | **Phase 1** — caption layer |
| Kinetic typography, typography-led vertical layouts, repeatable series formats | Several 2026 trend roundups | Phase 2 — motion presets |
| UI-style overlays (chat bubbles, notifications, finance widgets, maps) | Motion-design roundups | Phase 2 — motion presets |
| Hook in the first ~3 s | Every source | Phase 2 — hook preset |
| Faceless animation: 3D "what if", stick-figure explainers, animated horror, character cartoons | Faceless-channel roundups | Stick figure / chalkboard partly Phase 2; 3D and characters need Phase 3 |
| Stylised AI looks (cut paper, comic, watercolour, chalkboard) and cinematic AI clips | AI image-to-video guides | Phase 3 — AI video vendor |

Sources: opus.pro/research/best-caption-strategy-short-form · captyne.com/blog/best-caption-styles-social-media-2026 ·
shortzly.com/blog/animated-captions-style-guide-short-form-video · graphicdesignjunction.com/2026/01/video-and-motion-creative-trends-2026 ·
olafmotion.com/trends-inspiration/social-media-animation-trends-2026 · anijam.ai/blog/youtube-shorts-trends ·
taletok.io/blog/best-faceless-youtube-channels

## 3. Phases

### Phase 1 — Caption styles ✅ (2026-11-30)

Six looks, all plain ASS override tags in `render/internal/captions.ts` (no new dependency; works for Motion, stock
and AI clips alike):

| Id | Look |
|---|---|
| `karaoke` | Original: 2-line phrase, each word fills with the brand colour. **Default; output byte-identical to before** |
| `word_pop` | 1–3 UPPER-CASE words per beat, spoken word pops (scale 116 %) in the brand colour |
| `highlight` | Phrase; an opaque brand-colour box (BorderStyle 3 on a second layer) jumps to the spoken word; text on it is black or white by contrast |
| `bounce` | Words appear as spoken with a vertical stretch bounce (only `\fscy`, so the line never shifts sideways) |
| `typewriter` | Words appear as spoken, no motion |
| `clean` | Sentence-case subtitle on a translucent dark box, soft fade (LinkedIn / corporate) |

- Choice: **video `captionStyle` → brand kit `captionStyle` → karaoke** (same pattern as music). Migration
  `0039_caption_styles` adds both columns with CHECK constraints.
- Active-word colour = brand highlight when it contrasts ≥ 3:1 with the outline, else `#FFD400`.
- UI: "Captions" picker beside Music in AI Video Studio (saves on the video, applies on the next render) and a
  "Caption style" field in the brand kit, both with a small looping CSS sample.
- Tests: `test/caption-styles.spec.ts` (every style keeps all words in order and inside the video, per-style timing
  rules, API validation, and ffmpeg/libass renders every style without errors).

### Phase 2 — Motion presets ✅ (2026-11-30)

Eight tested scene templates in `production/internal/presets.ts`. The writer (prompt **`motion@2`**) answers
`{"preset", "slots"}` and the platform renders the HTML; a free-form `{"html", "duration"}` file is still accepted when no
preset fits. Either way the result goes through the same contract validation, one repair and the checkpointed render.

| Preset | Slots | Look |
|---|---|---|
| `hook` | headline, kicker? | Words slam in (scale + tilt) after an accent flash, a short camera shake, an underline and a kicker pill |
| `kinetic` | 1–3 lines, emphasis? | Words rise out of masks timed to the voice; the emphasis word gets a brand-colour block wipe |
| `list_item` | number, total?, title, detail? | Big "#N" with an outlined ghost number, progress dots, title word by word, detail |
| `stat` | value, prefix?, suffix?, decimals?, label | Count-up with a ring (for %) or rising bars |
| `compare` | two labels + two texts | Split screen (stacked on 9:16, side by side on wide), VS badge, the first side dims |
| `chat` | title?, 2–4 messages | Phone chat card, bubbles pop in, typing dots before each reply |
| `quote` | quote, by? | Serif quote revealed word by word with the voice, attribution with an accent rule |
| `sketch` | title, 1–3 points | Chalk-style title wipe and drawn underline, drawn tick circles, a stick figure that draws itself and waves |

- **Deterministic:** each frame is a pure function of `t` (no WAAPI), so seek, preview and the checkpointed render all
  agree. Every preset shows content at t = 0 (the validator rejects a blank first frame).
- **Grounded:** slots are validated with zod, and a `stat` number must appear in the caption or narration. Problems go
  back to the writer through the repair prompt.
- **Safe areas:** content stays within 13–77 % of the height, clear of the platform UI. Sizes scale with `min(W, H)`,
  so 1:1 and 16:9 work too.
- **Offline:** the simulated writer now picks presets from the scene text: scene 1 → hook; "Tip 2" → list item;
  73% / $12,500 → stat; myth/fact, before/after or vs → compare; a question → chat; quoted words → quote; else
  kinetic or sketch by seed. A look named in the team's change request ("make it a chat") wins. Fault injection still
  uses the old free-form file.
- The step output records `motionPreset` for each Motion scene.
- Tests: `test/motion-presets.spec.ts`: every preset passes the real Chromium contract checks; a preset renders to
  MP4; slot and grounding errors are reported; sync timing; the simulated writer's choices.

Not yet: a per-scene preset picker in the UI (today the team asks for one through "Regenerate with instructions"), and
a `notification` preset.

### Phase 3 — AI video clips (later, needs a decision)

A new scene source using an AI video model (Veo / Kling / Runway class) for 3D "what if", characters and cinematic
b-roll. Needs: vendor choice, per-clip cost in the AI gateway and billing, content-safety review, and the existing
fake-vendor test lockdown extended (`test/setup-env.ts`).
