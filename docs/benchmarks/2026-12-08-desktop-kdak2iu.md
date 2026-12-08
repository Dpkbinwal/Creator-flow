# Benchmark: 2026-12-08 on DESKTOP-KDAK2IU

Made by `pnpm --filter @cf/backend bench -- --modes cheap,motion,premium --runs 2 --seconds 60 --voice sim` (docs/29 §7 V3).
AI providers are simulated with no latency, so these numbers are CreatorFlow's own work: orchestration, Motion capture, Ken Burns, encoding, QC. Vendor response times come on top in live mode. Costs use the simulated provider prices.

## Machine

| Field | Value |
|---|---|
| host | DESKTOP-KDAK2IU |
| os | Windows_NT 10.0.26300 (x64) |
| cpu | 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz |
| cores | 8 |
| memory | 32487 MB |
| node | v24.13.0 |
| ffmpeg | ffmpeg version 6.1.1-essentials_build-www.gyan.dev |
| renderSize | 1080×1920 @ 30 fps |
| renderConcurrency | 2 |
| voice | simulated (instant) |

## Results per 60 s video

| Mode | Done | Wall p50 | Wall p95 | Per 60 s p50 | Per 60 s p95 | Motion fps/core | Encode fps/core | AI $/min | Same hash on re-render |
|---|---|---|---|---|---|---|---|---|---|
| cheap | 2/2 | 173.2 s | 175.2 s | 171.0 s | 183.7 s | – | 7.24 | $0 | yes |
| motion | 2/2 | 136.7 s | 144.7 s | 143.3 s | 151.8 s | 2.21 | 7.09 | $0.0158 | yes |
| premium | 2/2 | 359.2 s | 412.7 s | 369.0 s | 409.9 s | – | 3.06 | $3 | yes |

## Step times (p50 / p95)

| Mode | script | story | voice | image | video | edit | qc |
|---|---|---|---|---|---|---|---|
| cheap | 0.1 s / 0.2 s | 0.1 s / 0.2 s | 0.3 s / 0.3 s | 14.5 s / 14.9 s | 114.2 s / 118.6 s | 29.4 s / 31.7 s | 6.4 s / 6.5 s |
| motion | 0.1 s / 0.2 s | 0.1 s / 0.1 s | 0.2 s / 0.6 s | 1.2 s / 1.3 s | 93.7 s / 100.8 s | 29.6 s / 31.0 s | 5.6 s / 6.0 s |
| premium | 0.1 s / 0.1 s | 0.1 s / 0.1 s | 0.3 s / 0.3 s | 15.5 s / 18.7 s | 256.2 s / 295.4 s | 65.7 s / 81.3 s | 11.6 s / 14.3 s |

## Memory

- Peak resident memory of the app process: **443 MB**.
- Peak machine memory above its idle level (the app plus Chromium and FFmpeg children): **3407 MB**. Other programs on the machine add noise to this number.

## Notes

- Wall time is from starting the run to the end of QC, one run at a time (no other load).
- "Per 60 s" scales each run's wall time to a 60-second video.
- Motion fps/core: frames captured by the Motion clip renders, divided by the clip step's wall time and the core count. Encode fps/core: frames of the final video divided by the edit step's wall time and the core count.
- "Same hash on re-render": the last run's edit is rendered again from the same inputs; the two MP4 files must have the same SHA-256.
- These numbers are from this machine. Run the same command on the target instance type before using them for capacity (docs/29 §12).
