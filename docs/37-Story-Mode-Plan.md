# 37 — Story Mode (long-form narrated stories)

| Field | Value |
|---|---|
| Status | Phase A built (branch `feature/story-mode`, not merged) |
| Started | 2026-12-24 |
| Research | `reports/Video AI market and free voices.md` (market scan, free voice/video models, licences) |
| Prototype | Story Mode prototype artifact (bible, chapters, multi-voice preview, per-chapter approval) |
| Related | [36 AI Video Agent Plan](36-AI-Video-Agent-Plan.md) phase 4 "long-form by chapters" |

## 1. What it is

A user describes a story idea. CreatorFlow writes:

- a **story bible**: characters and places, each with a fixed visual description and a voice;
- an **outline** of 2–8 chapters of about 90 seconds each.

The user edits the bible and the lines. Each chapter is then produced and approved on its own, and the approved chapters are joined into one 3–12 minute 16:9 video for YouTube.

## 2. Why chapters are videos

A 10-minute video as one run breaks these limits in today's pipeline:

| Limit | Value |
|---|---|
| QC platform maximum | 180 s |
| Script and storyboard | 20 scenes at most |
| Voice step watchdog | 20 minutes |
| ffmpeg command line on Windows | 32,767 characters (about 150 inputs) |
| Scene judge | 100 images per call |

Long single takes also drift out of sync.

So **a story is a project, and each chapter is one of its videos**:

- A chapter stays within every limit: ≤ 180 s and ≤ 20 lines.
- Chapters reuse runs, retries, approvals, the review portal and costs unchanged.
- A failed chapter is redone on its own, without the rest of the story.

## 3. Data (migration `0090_story_mode`, range 0090–0099 reserved)

- **`stories`:** one row per story project (`project_id` unique). Columns:
  - idea, genre, style, language, minutes, narrator voice;
  - `bible` JSONB: `{characters[{id,name,role,look,voice}], places[{id,name,look}]}`;
  - `chapters` JSONB: `[{chapterNo,title,beat,summary,lines[{speaker,text,caption,place,cast,time,shot,kind}]}]`;
  - `version` for If-Match edits.
- **`videos.story_chapter_no`:** which chapter a video is.
- **Scripts:** a chapter's lines are written as that video's **script** (one scene per line, `speaker` kept on each scene).
  - The story writer creates script v1 (`source = generated`).
  - Each edit adds a new version (`source = edited`).

## 4. API

| Method | Path | Does |
|---|---|---|
| POST | `/stories` | Writes the story (one AI call on the interactive lane, one repair if invalid, billed outside any run), creates the 16:9 project, one video per chapter and their scripts |
| GET | `/stories`, `/stories/:id` | List; one story with per-chapter state (draft, producing, in_review, approved, failed), latest run, and `stale` (storyboard older than the latest script) |
| PATCH | `/stories/:id` (If-Match) | Edit title, logline, narrator voice, bible and chapter lines. Chapter count is fixed; ids must resolve; each chapter ≤ 180 s. Changed chapters get a new script version |
| POST | `/stories/:id/chapters/:no/runs` | Runs one chapter: storyboard → voice → image → video → edit → QC → approval (custom template; niche, research and script are off) |
| POST | `/stories/:id/runs` | Starts every chapter that is not approved and not running; returns started and skipped (with reason) |

The storyboard step reads the bible when the video is a story chapter:

- **Style:** the story's style prompt.
- **Character:** the main character's look.
- **Per scene:** who is in the picture with their looks, the place with its look, the time of day and the shot.
- **Lines marked `motion`:** these become Motion scenes.

Every project that is not 9:16 now has its format stated in the storyboard prompt. Before this, the scene prompts said "Vertical 9:16" whatever the format.

## 5. Phases

| Phase | Scope | Status |
|---|---|---|
| A | Story writer, bible, chapters as videos, edit with versioned scripts, run one or all chapters, web pages (Story Mode list, New story, story workspace with arc strip, line editor, bible) | ✅ built |
| B | Multi-voice: each line spoken by its speaker's voice (per-speaker TTS segments joined, one alignment), speaker-aware captions | ✅ built (§7) |
| C | Join: approved chapters concatenated (`ffmpeg concat -c copy`), one loudness pass, YouTube chapter timestamps in the description, full-story QC (length, chapter markers), publish the joined video only | ⬜ |
| D | Consistency and polish: character reference images from the bible (reuse the scene library / video-styles character sheet once merged), hero clips (`kind = hero` → premium scene), music bed per chapter beat, cost estimate before producing | ⬜ |

## 6. Known limits

- Every chapter counts as one video against the plan limit. A 6-chapter story uses 6 videos.
- Lines of `kind = hero` are drawn as ordinary scenes until phase D.
- The chapter count is fixed after writing. Rewriting the story with a different length means writing a new story.
- Without real model keys, the story writer is simulated: the structure is valid but the prose is filler.
- Multi-voice (phase B): stories written before phase B carry no per-line voices until they are edited and saved once. The project's own voice setting changes the narrator only; character voices are set on the story page.
- Each voice turn is a separate speech call, so a chapter with lots of back-and-forth dialogue makes more calls (still one alignment). Cloud voices bill per turn.

## 7. Phase B: multi-voice (built)

- **Where the voice comes from.** A chapter's script scene carries `speaker` and, for a character with a voice, `voice` (`ScriptScene` gained both as optional fields, so the normal script editor keeps them). Narrator lines and characters without a voice have no `voice` and use the video's voice (the narrator). The voice step is generic: any script whose scenes name a voice gets multi-voice.
- **Making the track.** Consecutive lines in the same voice form one turn (`voiceTurns`); each turn is one speech call; the WAVs are joined with 250 ms between turns (`joinWavs`, resampled to the first turn's rate); the joined track is aligned once, so word timings, line spans, captions, QC and the edit are unchanged downstream. One voice = exactly one call, as before. The step output adds `voices` and `turns`.
- **Line regenerate** (FR-VO-03) speaks the line again in that line's voice, not the track's main voice.
- **Captions.** The edit step finds where another speaker starts (`speakerBreaks`: line spans from the word timings, shifted by the intro) and every caption style ends a phrase there, so one caption never shows two people's words.
- **Staleness.** Which voice speaks each line is part of a chapter's script key: changing a character's voice gives a new script version to the chapters that character speaks in (a narrator change: every chapter), so produced chapters show "Edited after production".
- **Web.** Story bible: "Hear" buttons for the narrator and each character's voice (the project voice preview, cached), a warning when two speakers share a voice, and the "How a chapter is made" card names who speaks as which voice. Video voice page: when a track has several voices, each line shows its voice.
- **Tests.** `story.spec.ts` 13/13: turns, join (with resampling), caption breaks in two styles, a chapter run with one speech call per turn and one alignment and per-line voices in the voice view, and a voice change re-scripting only the chapters that character speaks in.
