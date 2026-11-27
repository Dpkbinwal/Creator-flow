# Spike S2: Motion HTML → MP4

Claude Sonnet 5.5 writes each scene as one self-contained HTML file against the Motion contract (docs/07 §8.1). The harness validates it in a locked-down Chromium, renders every frame deterministically, and encodes the MP4.

```bash
cd spikes/s2-motion-render
node src/harness-check.mjs        # no API calls: reference scene, render speed, determinism, rejection tests
ONLY=scene-1 node src/run.mjs     # one scene through Claude (smoke test)
node src/run.mjs                  # all 5 scenes (60 s); REGEN=1 forces new HTML
```

Needs `ANTHROPIC_API_KEY` (with credits) in the repo-root `.env`. Outputs go in `out/` (git-ignored), and the summary in `REPORT.md`.

## Files

| File | Role |
|---|---|
| `src/scenes.mjs` | Brand kit and five scenes (script lines with times and a visual brief), 60 s in total |
| `src/writer.mjs` | Claude call: `claude-sonnet-5-5`, streaming, structured JSON `{html, duration, notes}` validated with Zod, server-side refusal fallback on, and one repair turn that sends the errors and 3 probe frames back |
| `src/render.mjs` | Sandbox (all network blocked, deterministic `Math.random`/`Date.now`/`performance.now`), contract checks, parallel segment render → FFmpeg, determinism checks |
| `fixtures/reference-scene-1.html` | Hand-written scene that meets the contract; harness test and few-shot example |
| `src/diag-*.mjs`, `src/bench-capture.mjs` | Diagnostics used to find and fix the issues below |

## Findings so far (harness, without Claude)

| Finding | Fix |
|---|---|
| The same `t` rendered differently depending on seek history (42 px, max diff 12) | Chromium flag `--disable-partial-raster` → pixel-identical |
| PNG capture managed 1.8 frames/s (14 min per 60 s) | CDP JPEG q90 capture (~10.9 frames/s) + **3–4 parallel pages over 150-frame segments**, joined losslessly → **78–109 s per 60 s** |
| A long chain of backward jumps can still differ slightly (text scaled by a transform) | Not on any real path: parallel segments vs a single forward pass are **1800/1800 bit-identical**. Pass/fail uses a full re-render with a different parallel layout; the reverse-jump test is informational |
| Negative tests | Network request, missing `__cf` and invented words are all rejected |
