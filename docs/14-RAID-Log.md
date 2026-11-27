# 14 · RAID Log: Risks, Assumptions, Issues, Dependencies

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | RAID log |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Live document, reviewed weekly |
| Owner | Delivery Lead / PM |

---

**Scales:**
- Likelihood (L) and Impact (I) are each rated 1 (low) to 5 (high).
- Score = L × I.
- 🔴 ≥ 15 · 🟠 8–14 · 🟢 ≤ 7

## 1. Risks

| ID | Risk | L | I | Score | Owner (role) | Mitigation | Contingency |
|---|---|---|---|---|---|---|---|
| R-01 | Platform approvals (YouTube audit, Meta App Review) are delayed or rejected | 4 | 5 | 🔴 20 | Delivery Lead | Submit in W1; clear use-case videos and privacy policy; build against private and test accounts | Launch with private YouTube uploads plus manual "publish from the app's export"; resubmit with feedback |
| R-02 | Laptop GPU too small for local image/video models | 3 | 3 | 🟠 9 | Tech Lead | Spike S1 in W1; quantized models; SDXL-Turbo | Hybrid default: images and video on the cloud; voice, captions and small LLM stay local |
| R-03 | Free tiers shrink or change limits without notice | 4 | 3 | 🟠 12 | Tech Lead | Router fallback chain; limits in config; quota tracking | Switch the default to Claude Haiku 5.5 (≈ $0.005/script); raise the budget |
| R-04 | AI output quality is not good enough (scripts, voices) | 3 | 4 | 🟠 12 | Product Owner | Spike S3 blind test; brand-kit prompts; human gates; Regenerate | Use paid tiers for flagship clients (Sonnet 5.5, ElevenLabs) |
| R-05 | Motion HTML not deterministic or fails often | 2 | 4 | 🟠 8 | Tech Lead | Strict contract; deterministic stubs; validation + one repair; few-shot library | Restrict Motion to a template library with fields filled by the AI |
| R-06 | Duplicate or unapproved post reaches a client channel | 2 | 5 | 🟠 10 | Tech Lead | Hash-bound approvals; intent→confirm; unique constraints; CH-09 | Incident runbook; delete the post; client communication template |
| R-07 | Budget overrun from loops or bugs | 2 | 4 | 🟠 8 | Tech Lead | Reservations, hard cap, loop guards, provider-side spend limits | Revoke the key; investigate via `ai_usage` |
| R-08 | Single laptop = single point of failure (theft, disk failure) | 3 | 4 | 🟠 12 | Delivery Lead | BitLocker; nightly off-site backup; monthly restore drill | Restore on another machine ≤ 1 h; move to a hosted setup |
| R-09 | Licence issue with a model or asset | 2 | 4 | 🟠 8 | Product Owner | Licence field per provider and asset; approved list in [10-AI-Model-Strategy](10-AI-Model-Strategy.md) | Re-render with a licensed alternative |
| R-10 | Scope creep (SaaS features before v1) | 3 | 3 | 🟠 9 | Product Owner | MoSCoW; change control | Defer to "Later" |
| R-11 | Platform API changes break publishing | 3 | 4 | 🟠 12 | Backend engineer | Contract tests; adapters isolated; monitor changelogs | Hold posts; manual export fallback |
| R-12 | Prompt injection via researched content | 2 | 3 | 🟢 6 | Tech Lead | Content as data; no tool access; schema validation | Remove the source; regenerate |
| R-13 | Key staff unavailable (small team) | 3 | 3 | 🟠 9 | Delivery Lead | Docs pack, ADRs, runbooks, pairing | Re-plan scope |
| R-14 | Client confidential content sent to free tiers | 2 | 4 | 🟠 8 | Product Owner | "No free tiers" project flag; onboarding checklist | Notify the client; switch the project to paid/local |

## 2. Assumptions

| ID | Assumption | Validate by | Owner |
|---|---|---|---|
| A-01 | Clients have (or will create) professional IG accounts linked to FB Pages | Pilot onboarding | Delivery Lead |
| A-02 | Clients accept web-portal review instead of chat | Beta feedback | Product Owner |
| A-03 | 60 s, 9:16, 8 scenes is the typical format | First 30 videos | Product Owner |
| A-04 | The laptop is available during business hours for local AI | Ops metrics | Delivery Lead |
| A-05 | Hybrid mode costs ≤ $60/month at the planned volume | Monthly cost report | Tech Lead |
| A-06 | Free tiers remain usable for scripts and images | Quarterly review | Tech Lead |

## 3. Issues (open)

| ID | Issue | Raised | Owner | Next action | Status |
|---|---|---|---|---|---|
| I-01 | Laptop GPU spec unknown | 2026-11-25 | Tech Lead | Run `nvidia-smi` in Phase 0 | Open |
| I-02 | Alert channel not chosen (email / Telegram / Slack) | 2026-11-25 | Delivery Lead | Decide before Phase 9 | Open |
| I-03 | Pilot clients not yet named | 2026-11-25 | Business Owner | Select before Beta | Open |
| I-04 | Caption language policy (video language only or + English) | 2026-11-25 | Product Owner | Decide in Phase 4 | Open |

## 4. Dependencies

| ID | Dependency | Type | Needed by | Owner | Status |
|---|---|---|---|---|---|
| D-01 | Google Cloud project + YouTube API audit | External | GA | Delivery Lead | To submit W1 |
| D-02 | Meta app + App Review | External | GA | Delivery Lead | To submit W1 |
| D-03 | Provider API keys (Gemini, Groq, Cloudflare, Anthropic) | External | W3 | Tech Lead | Phase 0 |
| D-04 | Optional paid keys (Replicate, ElevenLabs) | External | W10 | Business Owner | When Premium is needed |
| D-05 | Royalty-free music library | External | W9 | Designer | Phase 4 |
| D-06 | Pexels / Pixabay API keys | External | W9 | Backend engineer | Phase 4 |
| D-07 | Cloudflare R2 bucket for backups | External | W3 | Tech Lead | Phase 1 |
| D-08 | Pilot client test accounts | External | W13 | Delivery Lead | Phase 6 |
