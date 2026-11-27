# 19 · Glossary

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Glossary of terms |
| Version | 1.0 |
| Date | 2026-11-25 |

---

| Term | Meaning |
|---|---|
| **ADR** | Architecture Decision Record: a short note of one design decision, why it was taken, and its consequences ([16-ADRs](16-ADRs.md)). |
| **Adapter** | Code that connects the system to one AI provider or platform through a common interface (`invoke`, `estimateCost`, `classifyError`, `healthCheck`). |
| **All Local / Hybrid / All Cloud** | Global presets of the Local/Cloud toggle. Hybrid is the default: local where possible, cloud as fallback. |
| **Approval (bound)** | A client's approval of one exact media version, tied to its SHA-256. Any later edit voids it. |
| **BullMQ** | A Node.js job queue library on top of Redis. It provides retries, scheduling, rate limits, parent/child jobs (Flows) and stalled-job recovery. |
| **Bull Board** | A web dashboard for BullMQ queues (admin only). |
| **Budget reservation** | A hold of the estimated cost taken *before* a paid AI call and settled with the actual cost afterwards. It prevents overspending. |
| **Capability** | A kind of AI work: text, image, speech, video, transcribe, motion_html. |
| **Chaos test** | A test that deliberately breaks something (kills a process, wipes Redis) to prove the system recovers. Catalogue in [12-Test-Strategy](12-Test-Strategy.md). |
| **Cheap / Motion / Premium mode** | The three video modes. Cheap: AI images + motion + stock clips. Motion: AI-written animated HTML rendered to MP4. Premium: AI video clips. |
| **Circuit breaker** | A guard that stops calling a provider after repeated failures, then tests it again after a cooldown. |
| **Client reviewer (CLR)** | A client user who reviews through a signed link without an account. |
| **Container (Instagram)** | Instagram's two-step publishing object: create a media container, then publish it. Containers expire after 24 h. |
| **Contract (Motion HTML)** | The rules the AI-written HTML must follow: one timeline, `window.__cf.seek(t)`, deterministic, no network. |
| **Error class** | A category of failure (Transient, Resource, Quota, BadOutput, Auth, Permanent) that decides the automatic response. |
| **Flow (BullMQ)** | A parent job with child jobs. Used here for per-scene work under one step. |
| **Gate** | A point where the run waits for a human or a condition: niche selection, client approval, budget reached. |
| **Grace window** | How late a missed scheduled post may still be published automatically (default 2 h). |
| **Idempotency key** | A unique key for an operation, so doing it twice has the same effect as doing it once. |
| **input_hash** | A hash of a step's inputs, settings and prompt version. The same hash means an existing output can be reused. |
| **Lane / queue** | A BullMQ queue for one kind of work (ai-cloud, ai-local, render, publish, …) with its own concurrency. |
| **Lease / lock** | A time-limited claim on a job by a worker. If the worker dies, the lock expires and the job is picked up again. |
| **Local engine** | AI software running on the laptop: Ollama (LLM), ComfyUI (images/video), Kokoro (voice), whisper.cpp (captions), FFmpeg, Chromium. |
| **Media version** | An immutable rendered video (v1, v2, …) with a checksum. |
| **Modular monolith** | One deployable backend split into strongly separated modules, as opposed to microservices. |
| **Node / step** | One stage of the 13-step pipeline (niche, script, voice, …). |
| **Outbox (transactional)** | A table where state changes and "jobs to send" are written in one database transaction. A relay then sends them to the queue, so nothing is lost or doubled. |
| **POC** | Proof of Concept. POC-1 is the clickable prototype; POC-2 is the set of technical spikes. |
| **Provider Router** | The component that chooses which AI provider handles a task, based on mode, health, quota and budget. |
| **Publish attempt** | A record of one try to publish a post, with its stored platform handles, used for crash recovery. |
| **Reconciler** | A background job (every minute) that repairs drift: re-queues lost jobs, releases stale budget holds, finishes stuck publishes. |
| **RPO / RTO** | Recovery Point Objective (how much data could be lost) and Recovery Time Objective (how long recovery takes). |
| **Run** | One execution of the pipeline for a project. |
| **Stalled job** | A BullMQ job whose worker stopped renewing its lock (crash or sleep). It is automatically retried. |
| **Step task** | A per-scene unit of work inside a step. |
| **Template** | A preset of which pipeline steps are on (Full, Script + Voice, Topic → Publish, Custom). |
| **Toggle (Local/Cloud)** | The setting per capability: Local, Cloud Free or Cloud Paid. |
| **Writer model** | The AI model that writes Motion HTML (default Claude Sonnet 5.5). |
