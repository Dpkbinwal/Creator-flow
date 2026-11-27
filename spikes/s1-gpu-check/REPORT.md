# Spike S1 report: local hardware check

Run: 2026-11-25 · machine: the current development laptop

> **Confirm:** is this the same laptop that will run CreatorFlow for the agency? If the production laptop is different, re-run S1 on it.

## Hardware

| Item | Found |
|---|---|
| GPU | **Intel Iris Xe (integrated). No NVIDIA GPU, no CUDA.** |
| CPU | Intel Core i5-1135G7, 4 cores / 8 threads |
| RAM | 32 GB |
| Ollama / ComfyUI / FFmpeg | Not installed |

## Results against the docs/05 criteria

| Workload | Criterion | Result | How we know |
|---|---|---|---|
| Image (FLUX schnell / SDXL-Turbo) | ≤ 20 s per image | ❌ **Not viable locally** | Needs an NVIDIA GPU with 8–12 GB of VRAM; CPU-only diffusion takes minutes per image |
| Premium video (Wan / LTX in ComfyUI) | runs locally | ❌ **Not viable locally** | Needs 8–12 GB+ of VRAM |
| Local LLM 8B | ≥ 15 tokens/s | ❌ **Estimated ~3–6 tokens/s** (not measured) | CPU decoding is limited by memory bandwidth: about 50 GB/s for this laptop's memory, divided by ~4.7 GB for an 8B Q4 model, gives at most ~10 tokens/s in theory. Install Ollama to measure if needed |
| TTS of 60 s (Kokoro-82M, CPU) | ≤ 30 s | ⚠️ **Measured 86 s** (1.47× real time) | Spike S6 |
| Word timings (Whisper base, CPU) | — | ✅ **Measured 10 s** for 58 s of audio | Spike S6 |

## Decision (docs/05 §4: "If S1 fails, go ahead with Hybrid mode as the default and cloud images")

| Work | Route on this hardware |
|---|---|
| Text (niche, research, script) | **Cloud:** Gemini free → Groq free → Claude Haiku 5.5 |
| Scene images | **Cloud:** Cloudflare Workers AI FLUX schnell (free tier) → fal |
| Premium video | **Cloud:** Wan via Replicate |
| Voice | **Local Kokoro first** (free; ~1.5 min of background work per 60 s video, fine at 10–30 videos a week) → Gemini TTS when the queue is busy or for speed |
| Captions / word timings | **Local** Whisper (fast enough) |
| Motion HTML → MP4 render | **Local** CPU (Playwright + FFmpeg), confirmed in S2 |

Consequences:
- The `ai-local` queue runs only voice and alignment on this machine. No GPU queue is needed for v1.
- The **All Local** preset is not available on this hardware; the UI should grey it out when no GPU is detected.
- Adding a GPU machine later only means adding a worker for the `ai-local` queue (ADR-009). No code changes are needed.
