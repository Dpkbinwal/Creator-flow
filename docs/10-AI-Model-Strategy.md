# 10 · AI Model and Cost Strategy

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | AI models, Local/Cloud toggle, cost model |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline. Prices and limits are re-checked at setup and quarterly. |
| Owner | Tech Lead, with the Product Owner |
| Related | [07-Technical-Design](07-Technical-Design.md) §7 · [01-BRD](01-BRD.md) §4 · [14-RAID-Log](14-RAID-Log.md) |

---

## 1. Principles

1. **Free first, paid on purpose.** Use local models or free tiers by default. Use paid models only where quality clearly matters, such as Motion HTML and flagship scripts.
2. **Every capability is switchable.** Each one can be set to Local, Cloud Free or Cloud Paid, from the UI and without a code change.
3. **No vendor lock-in.** One adapter per provider, and routing driven by config.
4. **Commercial licences only** for anything that ends up in client deliverables.
5. **Prices are data, not code.** They live in `provider_configs` and are refreshed as they change.

> **Important:** Claude models (Anthropic API) produce **text only**. They cannot generate images, audio or video. CreatorFlow uses Claude to write scripts and to write **animated HTML** (Motion mode), which our render worker records as video.

## 2. Models by pipeline step

"Local" depends on the laptop GPU. The POC-2 spike S1 confirms what fits.

| Step | Local (free) | Cloud free tier | Cheap paid | Premium |
|---|---|---|---|---|
| **Niche, research, ideas, script** | Ollama: Qwen 3 / Llama 3.x 8B (~6–8 GB VRAM). Good for tags and captions, weaker for full scripts | **Gemini Flash / Flash-Lite** (AI Studio free tier), **Groq** (Llama / gpt-oss), OpenRouter `:free` models | **Claude Haiku 5.5**: $0.10 in / $0.50 out per 1M tokens (≈ $0.005 per script) | **Claude Sonnet 5.5**: $2 / $10 per 1M tokens |
| **Scene images** | ComfyUI + **FLUX.1-schnell** (Apache 2.0; ~12 GB, quantized ~8 GB); SDXL-Turbo for smaller GPUs | **Cloudflare Workers AI flux-1-schnell**: 10,000 free neurons/day ≈ 230 images/day at 512², 4 steps | Together / fal FLUX schnell (fractions of a cent per image) | FLUX Pro / Imagen |
| **Voice-over** | **Kokoro-82M** (Apache 2.0, CPU-capable, good quality) | Gemini TTS free tier; Google Cloud TTS free monthly characters | Google / Azure standard TTS voices | ElevenLabs (cloning, most natural) |
| **Captions / word timings** | **whisper.cpp** (CPU OK) | Groq Whisper (free tier) | — | — |
| **Motion HTML writer** | Local LLM (lower quality) | Gemini (weaker at animation code) | **Claude Sonnet 5.5** (default): ≈ $0.02–0.05 per video; Claude Haiku 5.5 for simple text/number cards | **Claude Opus 5.5**: $4 / $20 per 1M tokens, for complex explainers |
| **Motion HTML → MP4 render** | Playwright + FFmpeg on the laptop CPU: **free** | — | — | — |
| **Scene video (Premium)** | Wan 2.x 1.3B / LTX-Video in ComfyUI (8–12 GB+, a few minutes per clip) | — | **Wan** on Replicate / Alibaba ≈ $0.025–0.05 per second; **LTX-2.5 Fast** $0.09/s at 720p | Kling / Veo / Runway |
| **Cheap-mode motion** | FFmpeg zoom/pan (Ken Burns) on images + **Pexels / Pixabay** clips | Free stock APIs | — | — |
| **Music** | Local royalty-free library (Pixabay Music, YouTube Audio Library) | — | — | — |

## 3. Run-mode presets (global switch)

| Preset | Text | Image | Voice | Captions | Motion writer | Premium video |
|---|---|---|---|---|---|---|
| **All Local** | Ollama | ComfyUI FLUX | Kokoro | whisper.cpp | Local LLM | ComfyUI Wan/LTX |
| **Hybrid** (default) | Gemini free → Groq free → Haiku 5.5 | ComfyUI FLUX → Cloudflare free | Kokoro → Gemini TTS | whisper.cpp | Sonnet 5.5 | Wan via Replicate |
| **All Cloud** | Gemini free → Haiku 5.5 | Cloudflare free → fal | Gemini TTS → Google TTS | Groq Whisper | Sonnet 5.5 | Wan via Replicate |

- **"→" means fallback order.** The router moves along this order when a provider is down, out of quota, or its circuit is open.
- **Paid providers** are used only when the mode allows paid.
- **Confidential projects:** a project marked **"no free tiers"** skips every free-tier provider, because free tiers may log or train on prompts.

## 4. Cost per video (60 s, 8 scenes)

| Mode | Main costs | Estimate |
|---|---|---|
| **Cheap** | Script (free tier, or Haiku ≈ $0.005); images local or free; voice local; render local | **$0 – $0.01** |
| **Motion** | Script + Sonnet 5.5 writing 8 HTML scenes (≈ 30–60k tokens total); render local | **$0.02 – $0.05** |
| **Premium** | 8 × 5 s = 40 s of AI video × $0.025–0.09/s | **$1 – $4** |

**Monthly example** (150 videos: 60% Cheap, 30% Motion, 10% Premium) ≈ 90 × $0.01 + 45 × $0.05 + 15 × $3 ≈ **$48 / month** in AI spend.

**Budget defaults:**
- Workspace cap: $60/month.
- Alerts at 80% and 100% of the cap.
- Per-run cap: $6.

## 5. Quotas and limits to respect

The router tracks these. Values come from each provider's console and are kept in `provider_configs.limits`.

| Provider | Limit type | Handling |
|---|---|---|
| Gemini (AI Studio) | Requests per minute and per day, per project. Resets at midnight Pacific | Token bucket + daily counter; exhausted → next provider |
| Groq free | Requests per minute and per day, tokens per minute and per day | Token bucket |
| OpenRouter `:free` | Low daily request cap | Last-resort free fallback only |
| Cloudflare Workers AI | 10k neurons/day (UTC reset) | Neuron estimate per image; daily counter |
| YouTube Data API | Daily quota; uploads have their own bucket | Read at runtime; hold posts when exhausted |
| Instagram | Posts per 24 h (read from `content_publishing_limit`) | Checked before each publish |

## 6. Prompting and output rules

- **Structured outputs:** scripts, niches, ideas, scene specs and Motion metadata are JSON validated with Zod. Invalid output gets one repair attempt.
- **Untrusted data:** researched web text is clearly marked as data, so instructions hidden inside it are ignored.
- **Brand safety:** brand-kit tone and banned words are included. QC re-checks banned words.
- **Versioned prompts:** each prompt has a `prompt_version`, which is part of the `input_hash`. Changing a prompt never silently reuses old outputs.
- **Claude API settings** (per the current Claude API guidance):
  - Use the current model IDs: `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-opus-5-5`.
  - Stream long outputs.
  - Handle the `refusal` stop reason, which counts as `BadOutputError`.
  - Use prompt caching for the fixed Motion contract and examples, to cut input cost on repeated calls.

## 7. Licence notes

| Model / asset | Licence | Use in deliverables |
|---|---|---|
| FLUX.1-schnell | Apache 2.0 | ✅ |
| Kokoro-82M | Apache 2.0 | ✅ |
| Wan 2.x (open weights) | Check the version's licence at adoption | ✅ if permissive |
| LTX-Video | Check the version's licence at adoption | ✅ if permissive |
| XTTS-v2 (Coqui) | Non-commercial | ❌ |
| Fish Audio S2 | Separate commercial agreement | ❌ unless licensed |
| Piper | Licence reportedly changed; verify before use | ⚠️ |
| Pexels / Pixabay | Free for commercial use per their licence | ✅ (keep attribution metadata) |

## 8. How to add or replace a provider

1. Implement `ProviderAdapter` with `invoke`, `estimateCost`, `classifyError` and `healthCheck` in `ai-gateway/internal/adapters/<id>.ts`.
2. Add a `provider_configs` row with capability, tier, price, limits, timeout and licence.
3. Add contract tests using recorded responses (success, 429, 5xx, auth error, bad output).
4. Add the provider to a route in AI Model Settings. No other code changes are needed.

## 9. Review cadence

- Quarterly, or when a provider announces a change, re-check prices, free-tier limits and licences.
- Update `provider_configs` and log the change in the audit log.
