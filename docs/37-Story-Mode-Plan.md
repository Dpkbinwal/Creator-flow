# 37 — Story Mode (long-form narrated stories)

| Field | Value |
|---|---|
| Status | Phases A–D built (branch `feature/story-mode`, not merged) |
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
| POST | `/stories/:id/join` | Phase C: joins every chapter's newest approved render into the full story (409 with per-chapter blockers otherwise); returns the story view with `fullCut` |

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
| C | Join: approved chapters concatenated (`ffmpeg concat -c copy`), one loudness pass, YouTube chapter timestamps in the description, full-story QC (length, chapter markers), publish the joined video only | ✅ built (§8) |
| D | Consistency and polish: character reference pictures from the bible, hero clips (`kind = hero` → premium scene), music bed per chapter beat, cost estimate before producing; plus the prototype's YouTube checks, line rewrite and free chapter preview | ✅ built (§9) |

## 6. Known limits

- Every chapter counts as one video against the plan limit. A 6-chapter story uses 6 videos (the full-story video made by joining is not checked against the limit).
- Chapters can still be published on their own; Story Mode only offers publishing for the full story.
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

## 8. Phase C: joining the chapters (built)

- **When.** Every chapter's newest master render must have a live approval that is approved and still bound to that file. Otherwise `POST /stories/:id/join` answers 409 with one blocker per chapter (not produced yet, waiting for approval, changes requested); the story view shows the same as `join` (ready, approved/total, blockers).
- **The file.** `RenderService.joinFiles`: when every chapter has the same size, frame rate and codecs, the pictures are stream-copied (concat demuxer, `mode: copy`); otherwise each is scaled and padded to the first chapter's frame and re-encoded (`mode: encode`). The sound gets one EBU R128 pass to -14 LUFS (AAC 192k, 48 kHz). Chapter marks ("N. Title") are written into the MP4 from an FFMETADATA file.
- **Where it lives.** The project's "full story" video (`videos.story_chapter_no = 0`, made on the first join): each join is a new 16:9 master media version of it, voiding the previous version's approval and opening a pending one (`ApprovalService.ensureLive`). From there the normal review links, team approval and publishing apply. `stories.full_cut` (migration `0091_story_full_cut`) keeps which chapter versions were joined, the chapter marks, the description, the QC and the loudness.
- **Idempotent.** The media version's source key is a hash of the joined chapter versions: joining the same approved renders again returns the cut already made. A chapter with a newer render marks the cut `outdated` ("Join again" once it is approved).
- **Description.** The logline, then "Chapters" and one `m:ss N. Title` line per chapter (`storyDescription`, `storyStamp`). The publish form's default caption for the full-story video is this description, and its title is the story title.
- **Full-story QC** (`fullCutQc`): length equals the chapters' total (±1 s); YouTube chapters (3 or more, each 10 s or longer); loudness between -16 and -12 LUFS; horizontal frame. Any miss makes the version `warn`, which never blocks publishing.
- **Web.** The story page has a Full story panel: before joining, approved/total and what each chapter still needs; after, the player with clickable chapter marks, the checks, the description with Copy, the approval badge, and "Review & approve" / "Publish" (the video page) and "Join again" when outdated. The Story Mode list shows "Full story joined".
- **Tests.** `story.spec.ts` 18/18. The join tests use a small real MP4 per chapter (FFmpeg test pattern + tone) with a pending approval, which is what a finished chapter run leaves. They cover: refusal before every chapter is approved; the joined file (length, chapter starts, three chapter marks inside the MP4, 16:9, copy mode); idempotence; approval and the publish form defaults; a newer chapter render making the cut outdated, version 2 and the old approval void; and re-encoding chapters of different sizes.

## 9. Phase D: consistency and polish (built)

- **Scene modes from the line kind.** The storyboard step now sets every story scene's mode from its line, whatever the project's mode: `still` → Cheap (picture + camera move), `motion` → Motion, `hero` → Premium (an AI video clip made from the scene picture). Before, only `motion` was mapped and `hero` lines were drawn as stills. A hero clip needs a video provider; without one the scene waits at a gate (the estimate warns first).
- **Character reference pictures** (migration `0092_story_phase_d`, table `story_character_refs`). One picture per character and look (`look_sha` = sha256 of the look text), drawn with `storyRefPrompt` (full figure, plain background, the story's style) and reused by every scene of every chapter the character is in. The image step reads the scene's line: the character in focus is the speaker when they are in the picture, else the first of the cast; the prompt carries the focus character's look plus "Also in the picture" for the others, and the reference is the focus character's picture. Before, every character scene used the story's first character (description and reference). Made on first need in a run (parallel scenes race safely: unique row, the first stored wins) or ahead of time from the story bible (`POST /stories/:id/characters/:cid/reference`, `{redraw}` for a new take). Editing a look makes the picture out of date (`refs[].current = false`); the next scene draws a new one and old chapters keep theirs.
- **Music per chapter beat.** `StoryChapter.music` (optional; null = automatic). `storyMusicFor(beat, genre)`: hook, re-hook and cliffhanger → the new **Suspense** bed (D phrygian drone with a slow heartbeat kick), climax → Cinematic, rising and resolution → Calm; genres adjust (kids never get Suspense; motivation turns Upbeat at the climax; horror stays tense). The chapter video's `music` is set when the story is written, when the choice or beat changes, and before each run (an automatic choice does not overwrite a track picked on the video page). `videos_music_valid` now allows `suspense`.
- **Cost estimate.** `POST /stories/:id/estimate` with the lines on screen (unsaved kinds included; omitted chapters as saved). Each chapter is priced by the gateway estimate on its own scenes (every line one scene in its kind's mode, voice and edit by length), plus the character pictures still to draw. Returns per chapter, `remainingUsd` (chapters not approved + pictures), `totalUsd`, and warnings for steps no provider can run. The page shows it in a "Cost to produce" card, as a chip per chapter and on the Produce button.
- **YouTube checks** (`storyChecks`, shared, computed live from the draft): hook in the first 15 s, a re-hook/climax/cliffhanger chapter starting near 40% and 65%, valid YouTube chapters, "not a slideshow" (10%+ dialogue, 3+ moving scenes), length vs target, and the AI-disclosure hint (cinematic style looks real). Warnings never block producing.
- **Rewrite a line.** `POST /stories/:id/rewrite {chapterNo, line, text?, instruction?}`: one story-writer call outside any run (billed like the story writer) with the line before and after for context; returns `{text, caption}` into the editor unsaved.
- **Chapter preview.** A free in-browser animatic of the draft: each line for as long as it takes to say, read by the browser's voice (a pitch per speaker), the focus character's reference picture with a slow camera move, the caption, speaker, place and kind tags. No server calls.
- **Tests.** `story.spec.ts`: music mapping and the suspense bed; the checks; the rewrite simulator; and end to end: music on the chapter videos and after a change, the estimate (hero lines cost more, unsaved lines priced as sent, pictures to draw), rewrite (not saved, billed, bad input refused), reference draw / reuse / redraw / out of date after a look edit, and a chapter run where the scene modes follow the kinds, the hero scene is a premium clip and each scene carries its own focus character's reference.

