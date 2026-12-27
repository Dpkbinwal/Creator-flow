# 39 — Audio Mode (podcast episodes)

| Field | Value |
|---|---|
| Status | Phase A in build (worktree `creatorflow-audio`, branch `feature/audio-mode`, not merged) |
| Started | 2026-12-26 |
| Migrations | **0120–0129** reserved (0120 = episodes) |
| Ports (worktree) | web **3500**, API **4500**, queue prefix `cfaudio`, DBs `creatorflow_audio` / `creatorflow_audio_test` |
| Related | [37 Story Mode](37-Story-Mode-Plan.md) (multi-voice, music beds, loudness), home mode switch (migration 0094, `projects.kind = 'audio'`) |

## 1. What it is

The fourth home mode. Today **Audio** is a "Soon" preview: the tab, its blurb, a pipeline strip that does nothing, tiles showing "—", and no data requests.

Audio mode makes **podcast-style episodes**. A user gives:

- a topic and a format (solo, interview, co-hosts or narrative);
- the hosts, each with a voice;
- a length (3–15 minutes) and a music bed.

CreatorFlow writes the episode in **segments**: a cold open, an intro, 2–5 main segments and an outro. Each segment holds lines, and each line has a speaker. The user edits the lines and the hosts. Then one run produces:

- **an MP3** for podcast apps: every host speaks in their own voice, music under the voice ducks when someone talks, mastered to −16 LUFS / −1 dBTP, with ID3 chapters at each segment;
- **a 16:9 waveform video** for YouTube: the episode's cover card, a live waveform, the speaker's name and captions. It is the run's **master media version**, so the client review link, team approval and YouTube publishing all work unchanged.

## 2. Why one project per episode, made by a normal run

Story Mode needed chapters, because pictures, scenes and clips break long single runs (docs/37 §2). An episode has **no pictures**. Its run is only voice → mix and master → check → approve, so a 15-minute episode fits one run:

| Limit | Value | An episode |
|---|---|---|
| Voice step watchdog | 20 min | Kokoro on CPU speaks 15 min of speech well inside it (one speech call per speaker turn) |
| Edit step watchdog | 15 min (render floor) | Mix + loudnorm + MP3 + a 15 fps waveform video |
| QC | analyses the MP3 only | No scene judge, no frames |
| Scenes per script | the run reads the stored script; no 20-scene cap applies to the voice step | One scene per line, 20–160 lines |

A normal run gives Audio, for free:

- the dashboard's Active runs, Needs you and failures;
- retries and the per-step cost list;
- Approvals, review links, the publishing calendar and the YouTube upload.

So **an episode is a project (`kind = 'audio'`) with one video**. The episode's lines are that video's **script** (one scene per line, with `speaker` and `voice`). The existing multi-voice voice step (docs/37 phase B) already speaks a script whose scenes name voices.

## 3. Data (migration `0120_audio_episodes`)

**`episodes`:** one row per audio project (`project_id` unique), tenant-scoped like `stories`. Columns:

- **What it is about:** `title`, `summary` (show-notes paragraph), `topic`, `format` (`solo | interview | cohost | narrative`), `language`, `minutes`.
- **Sound:** `music` (`calm | upbeat | cinematic | lofi | suspense | none`).
- **People:** `hosts` JSONB `[{id:'h1', name, role, voice}]`, 1–4 people. `h1` is the lead host.
- **The lines:** `segments` JSONB `[{segmentNo, title, kind: cold_open|intro|segment|ad|outro, lines[{speaker:'h1', text}]}]`.
- **Bookkeeping:** `version` (for If-Match edits), `simulated`, `provider_id`, `prompt_version`, `created_by`, timestamps.
- **The finished file:** `master` JSONB. Set by the edit step: `{mediaVersionId, mp3AssetId, durationMs, lufs, truePeak, chapters[{title,startMs}], showNotes}`.

The script written from the segments has one scene per line, numbered across the episode:

`{ sceneNo, text, caption, speaker: 'h1', voice, segmentNo }`

Editing gives the video a new script version (`source = edited`), so a produced episode shows "Edited after production", exactly like story chapters.

## 4. API (`audio` module)

| Method | Path | Does |
|---|---|---|
| POST | `/episodes` | Writes the episode (one AI call on the interactive lane, one repair if invalid, billed outside any run). Creates the audio project (16:9, YouTube), its video and script v1 |
| GET | `/episodes`, `/episodes/:id` | List; one episode with its state (`draft`, `producing`, `in_review`, `approved`, `failed`), its latest run, `stale`, checks, estimated length, and the master (MP3 URL, chapters, loudness) once produced |
| PATCH | `/episodes/:id` (If-Match) | Edits the title, summary, music, hosts (name, role, voice) and segment lines. Speaker ids must resolve. Writes a new script version |
| POST | `/episodes/:id/runs` | Produces the episode: `start → voice → edit → qc → approval` (custom template). 409 if a run is already active |
| POST | `/episodes/:id/rewrite` | Phase C |

The dashboard's `?mode=audio` already filters by `projects.kind`, so once audio is a live kind its tiles show real numbers.

## 5. The episode run

1. **Voice (unchanged).** One speech call per turn (consecutive lines of the same voice), joined with 250 ms gaps. One alignment per turn gives the word timings for the captions.
2. **Edit, audio branch** (`ProductionProcessor.edit` → `episodeMaster` when `projects.kind = 'audio'`):
   - **Mix.** The voice track is padded with a 3 s music intro and a 4 s outro tail. The bed (`musicBed(style, length)`) sits at −20 dB under the voice and ducks a further 10 dB when anyone speaks (`sidechaincompress` keyed by the voice). `music = none` gives voice only.
   - **Master.** Two-pass `loudnorm` to **I = −16 LUFS, TP = −1.5 dBTP, LRA = 11** (Apple Podcasts and Spotify's podcast spec). The first pass measures and the second applies linear gain.
   - **MP3.** 44.1 kHz, 128 kbps, stereo, with ID3v2 title/artist/album tags and one ID3 **CHAP** chapter per segment (FFMETADATA chapters, as in the story join).
   - **Waveform video (master version).** 16:9 at the render size and 15 fps: the cover card (title, show and host names on the brand colours), a `showwaves` band, the current speaker's name, and the burned-in captions from the word timings. The audio is AAC 192k from the mastered mix.
   - Stores the MP3 as an `audio` asset, the MP4 as the `render`, a thumbnail, and the master media version (an earlier approval is voided, as for any new render). Then fills `episodes.master`.
3. **QC, audio branch** (`episodeQc`), run on the MP3:
   - **Loudness:** −16 ± 1 LUFS passes; within ±2 warns; otherwise fails.
   - **True peak:** ≤ −1 dBTP passes; up to 0 warns; above fails (clipping).
   - **Dead air:** any silence ≥ 3 s inside the speech warns; any silence ≥ 8 s fails.
   - **Length:** the speech is within ±25 % of the lines' estimate.
   - **Voice present:** the voice track exists and is not silent.
   - **Chapters:** the MP3 holds one chapter per segment.

   A fail waits at the QC gate as today (override with a reason, or fix and produce again).
4. **Approval (unchanged).** The client reviews the waveform video, which plays the same mastered sound as the MP3.

## 6. Web

- **Dashboard Audio mode goes live:** real tiles ("Episodes", "Episodes made", "Awaiting approval", …), a "Start new episode" button, the pipeline strip lighting up from real runs, Recent episodes, Needs you.
- **Sidebar (Audio):** Episodes, New episode. Music beds and Mastering stay "Soon" (phase C).
- **`/episodes` list:** a card per episode showing its state, length, hosts, the date it was produced, and a play button for the master.
- **`/episodes/new`:** a two-column page like New story.
  - **Left, the form:** topic, format cards, hosts (name, role, voice with a "Hear" button), minutes, language, music bed with a preview.
  - **Right, a live summary:** the segment plan the format gives, the estimated length, the voices, and what production makes.
- **`/episodes/[id]` workspace:**
  - a segment strip (cold open → … → outro) with the length of each segment;
  - a line editor per segment (speaker picker, text, add, remove and move lines);
  - a hosts panel;
  - the checks (hook in the first 30 s, every host speaks, balance between hosts, length vs target, segment lengths);
  - **Produce** with live run progress;
  - once produced: an audio player with clickable chapter marks, the waveform video, loudness and peak, "Download MP3", the show notes with chapter timestamps and Copy, the approval state, and "Review & approve" / "Publish" (the video page).

## 7. Phases

| Phase | Scope | Status |
|---|---|---|
| A | Episode writer, hosts and segments, the edit page, versioned scripts, the episode run (multi-voice voice, mix + duck + master, MP3 with chapters, waveform master video, audio QC), the dashboard going live, web pages (list, new, workspace) | 🔨 building |
| B | **Podcast feed:** `shows` (title, author, category, 3000² cover art, explicit flag, language), episodes join a show, a public RSS 2.0 + iTunes/Podcasting 2.0 feed per show (unguessable token URL, `<podcast:chapters>` JSON, enclosure = the approved MP3), "Publish to feed" after approval, feed validation checks | planned |
| C | **Studio polish:** cost estimate before producing; line rewrite with AI; a free in-browser preview (browser voices); a music-bed library with previews, intro/outro stings and a per-episode bed volume; a host's own recorded voice (reuse docs/34 own-voice) and voice consent (reuse `voice_consents`) | planned |
| D | **Repurpose:** audiogram clips (9:16, 30–60 s) from the best moments via the Clip finder (docs/38); YouTube podcast playlist; transcript (SRT/VTT) download; translated episodes through the Dub studio | planned |

## 8. Known limits (phase A)

- At most 15 minutes and 160 lines per episode. Longer episodes need either a voice step split into parts (one call per turn already, so speech time is the limit) or a run per segment, as Story Mode does.
- One episode per project. Shows (series) and feeds come in phase B, so until then an episode is published as its YouTube video, and the MP3 is downloaded by hand.
- The music beds are the generated ones from `audio.ts` (calm, upbeat, cinematic, lofi, suspense). Licensed beds and uploads come in phase C.
- Without real model keys, the episode writer is simulated: the structure is valid but the talk is filler. The Kokoro voices are real, local and free.
- Every episode counts as one video against the plan limit.
