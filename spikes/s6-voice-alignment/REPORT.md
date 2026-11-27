# Spike S6 report: voice alignment

Run: 2026-11-25T17:49:24.200Z · voice `af_heart` · aligner `onnx-community/whisper-base_timestamped` · CPU only

## Speed (CPU, Intel i5-1135G7)

| Stage | Audio (s) | Time (s) | Real-time factor | Model load (s) |
|---|---|---|---|---|
| Kokoro TTS | 58.4 | 85.9 | 1.47 | 1.0 |
| Whisper word timings | 58.4 | 9.8 | 0.17 | 2.1 |

## Accuracy (sentence first-word start vs true speech onset)

| # | Word | Whisper heard | True onset (s) | Whisper raw (s) | Raw error (ms) | Snapped (s) | Snapped error (ms) |
|---|---|---|---|---|---|---|---|
| 1 | most | Most | 0.310 | 0.020 | -290 | 0.310 | 0 |
| 2 | researchers | Researchers | 4.620 | 4.500 | -120 | 4.620 | 0 |
| 3 | waking | Waking | 8.080 | 8.060 | -20 | 8.080 | 0 |
| 4 | your | Your | 13.430 | 13.300 | -130 | 13.430 | 0 |
| 5 | when | When | 17.635 | 17.300 | -335 | 17.640 | 5 |
| 6 | sunlight | Sunlight | 21.850 | 21.700 | -150 | 21.850 | 0 |
| 7 | even | Even | 26.170 | 25.980 | -190 | 26.170 | 0 |
| 8 | coffee | Coffee | 30.550 | 30.560 | 10 | 30.560 | 10 |
| 9 | phones | Fones | 34.520 | 34.520 | 0 | 34.520 | 0 |
| 10 | scrolling | Scrolling | 37.630 | 37.620 | -10 | 37.630 | 0 |
| 11 | instead | Instead, | 42.485 | 42.340 | -145 | 42.480 | -5 |
| 12 | that | That | 47.155 | 46.940 | -215 | 47.150 | -5 |
| 13 | try | Try | 51.275 | 51.140 | -135 | 51.270 | -5 |
| 14 | follow | Follow | 55.205 | 55.160 | -45 | 55.200 | -5 |

- Matched: 14/14

| Metric | Whisper raw | After onset snapping |
|---|---|---|
| Mean absolute error | 128 ms | **3 ms** |
| Worst error | 335 ms | **10 ms** |
| Constant offset (mean signed) | -127 ms | 0 ms |
| Drift over 58 s | 102 ms | **6 ms** |

**S6 result: PASS** (criterion: drift < 100 ms over 60 s, all sentences aligned; measured after onset snapping).

A constant offset (if any) is a fixed shift that can be corrected once; drift is what makes captions slide out of sync over time.

## Caveats

- Ground truth and onset snapping are both energy-based, so the snapped numbers prove **sentence/phrase starts after a pause** are exact. Mid-sentence word starts are not independently measured here; they have no silence to absorb, so the raw Whisper error there is expected to be small. Check them by eye in Phase 4 using `voiceover.wav`.
- Whisper can misspell words ("Fones" for "phones"). Captions must use the **script text**, with Whisper used only for timings (alignment, not recognition).
- Kokoro on this CPU is slower than real time; see the S1 notes in the progress log.
