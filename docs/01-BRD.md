# 01 · Business Requirements Document (BRD)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Business Requirements (BRD) |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline, ready for review |
| Owner | Product Owner |
| Approvers | Business Owner, Delivery Lead |

---

## 1. Executive summary

CreatorFlow AI automates the production of short-form social videos, such as YouTube Shorts, Instagram Reels, Facebook Reels and Threads videos. It does this for an agency and its clients.

One guided pipeline takes a brief through these stages:

1. Niche selection
2. Idea research
3. Script
4. Voice-over
5. Visuals
6. Edit
7. Quality check
8. Client approval
9. Publishing
10. Performance tracking

Most of this work is done manually today. CreatorFlow does it with AI, and people stay in control at the two points that matter: **choosing the topic** and **client approval**.

The first release is an **internal tool** for the agency team and a small number of clients. It is designed so that it can later become a paid SaaS product.

The main business constraint is **cost**. The system uses free and open-source AI models wherever quality allows: on a local laptop GPU or on free cloud tiers. It pays for premium models only when a project needs them.

## 2. Business problem

| # | Problem today | Impact |
|---|---|---|
| P1 | One 60-second short takes 3–6 hours of manual work across research, scripting, voice, editing and posting | Few videos per week; output is capped by staff hours |
| P2 | Work is spread across many tools (docs, chat, editors, drives, each platform's app) | Lost files, rework, no single status view |
| P2a | Client feedback arrives by chat or email without timestamps | Misunderstood changes, extra revision rounds |
| P3 | Posting by hand to 3–4 platforms | Missed slots, inconsistent captions, occasional double posts |
| P4 | No view of cost or time per video | Pricing to clients is guesswork |
| P5 | Paid AI tools charge per seat and per minute | Running costs grow faster than revenue |

## 3. Business objectives

| ID | Objective | Measure | Target |
|---|---|---|---|
| BR-01 | Increase output without adding staff | Videos produced per editor per week | 5× the current baseline within 3 months of go-live |
| BR-02 | Cut production time per video | Hands-on minutes per 60-second video | ≤ 30 minutes (from 3–6 hours) |
| BR-03 | Keep AI running costs near zero | Average AI cost per video (Cheap / Motion mode) | ≤ $0.05; Premium ≤ $4 |
| BR-04 | Faster and clearer client approvals | Median time from "sent for review" to "approved" | ≤ 24 hours; ≤ 1.5 revision rounds on average |
| BR-05 | Reliable, hands-off publishing | Scheduled posts that go live on time | ≥ 99% within 15 minutes of the slot; zero duplicate posts |
| BR-06 | Visibility of cost and performance | Projects showing cost, status and analytics in one place | 100% of projects |
| BR-07 | Protect client brands and accounts | Unapproved publishes; credential incidents | Zero |
| BR-08 | Build a product that can be sold later | Architecture supports multi-workspace SaaS without a rewrite | Confirmed by architecture review before go-live |
| BR-09 | Flexible quality levels to fit client budgets | Video modes offered per project | Cheap, Motion and Premium available in v1 |
| BR-10 | Avoid lock-in to any single AI vendor | Providers switchable without code changes | Any capability can switch provider from settings |

## 4. Business case

### 4.1 Cost model per 60-second video

The figures below are assumptions for planning, with adjustable inputs. AI prices change often and are confirmed during setup (see [10-AI-Model-Strategy](10-AI-Model-Strategy.md)).

| Item | Manual today | CreatorFlow: Cheap | CreatorFlow: Motion | CreatorFlow: Premium |
|---|---|---|---|---|
| Staff time | 3–6 h | ~0.5 h (review and approve) | ~0.5 h | ~0.5 h |
| AI and tool cost | Stock and voice subscriptions, split across videos | $0–0.01 | $0.02–0.05 | $1–4 |
| Turnaround | 1–3 days | Same day | Same day | Same day |

### 4.2 Fixed running costs, v1 on the agency's own laptop

- **Software:** open source. Next.js, NestJS, PostgreSQL, Redis, BullMQ, FFmpeg, Ollama, ComfyUI and Kokoro have no licence fee.
- **Cloud:** free tiers of Gemini, Groq and Cloudflare Workers AI, plus pay-per-use where it is enabled.
- **Off-site backup:** Cloudflare R2 has a free tier of 10 GB, then low per-GB pricing.
- **Hosting later:** a small VPS, managed Postgres and managed Redis. This is an estimated **$30–80 per month** at agency scale.

### 4.3 Benefits

- **Capacity:** more videos with the same team, which is direct revenue capacity.
- **Margin:** AI costs per video fall from dollars to cents in the Cheap and Motion modes.
- **Quality and trust:** clients approve an exact version, with comments pinned to timestamps.
- **Future revenue:** the same product can be sold as SaaS (later phase).

## 5. Stakeholders

| Stakeholder | Interest | Involvement |
|---|---|---|
| Business Owner | Revenue, margin, client satisfaction | Approves scope and budget |
| Product Owner | Product fit and priorities | Owns PRD/BRD, accepts releases |
| Delivery Lead / PM | Timeline, risks | Owns the project plan and RAID log |
| Content editors | Fast, reliable daily workflow | Primary users; UAT |
| Client reviewers | Easy review and approval | Use the approval portal; UAT |
| Engineering team | Maintainable, reliable system | Build and operate |
| Platform providers (Google, Meta) | Policy compliance | API audit / App Review |

## 6. Scope

### 6.1 In scope (v1)

- **Content pipeline:** an end-to-end automated pipeline (13 steps) with Start, Pause, Resume, Stop, Retry, Skip and Regenerate.
- **Research and writing:**
  - niche discovery and idea research;
  - multilingual scripts;
  - a storyboard.
- **Production:**
  - voice-over;
  - visuals in three modes: Cheap, Motion and Premium;
  - automatic editing, rendering and quality checks.
- **Review and publishing:**
  - a client approval portal;
  - publishing to YouTube, Instagram, Facebook and Threads, with confirmation from each platform;
  - a schedule list;
  - basic analytics.
- **AI providers:** a Local/Cloud toggle for each capability, with budget caps and cost tracking.
- **Team and settings:** team roles (owner, admin, editor, client reviewer), brand kits and light/dark mode.

### 6.1a Added scope: multi-tenant SaaS (2026-11-27, ADR-010 and ADR-011)

The owner widened v1 from one agency to many customers on one installation:
- **Sign-up and tenancy:**
  - public self-sign-up with email verification, which creates a workspace with a 14-day trial;
  - one person can belong to several workspaces and switches between them;
  - team invites by link.
- **Plans and billing:**
  - Free, Starter, Creator, Agency and Enterprise plans;
  - checkout, invoices and renewals, on a **simulated** payment provider until a real one is connected;
  - plan limits enforced as a soft block (new work stops at 100%; running work always finishes);
  - per-tenant run fairness.
- **Platform administration:** an Admin Panel for the platform owner to view and manage every workspace, user, run, cost and invoice. It includes read-only support access ("view as", audited) and two-factor sign-in for platform admins.
- **Go-live readiness:** a live go-live checklist with sign-offs, UAT feedback per video, AI-content labels, and draft legal pages.

### 6.2 Out of scope (v1, may come later)

- **SaaS remainder:** a real payment provider (Stripe or Razorpay; v1 uses simulated checkout), an organisation level above workspaces, and Postgres row-level security.
- **Collaboration:** finer-grained roles and permissions, and real-time co-editing of scripts.
- **Scheduling:** drag-and-drop calendar rescheduling. v1 has a schedule list.
- **Research:** competitor tracking.
- **Platforms:** TikTok, LinkedIn and X publishing.
- **Mobile:** native mobile apps. The web app must still work on a phone.

## 7. Business rules

| ID | Rule |
|---|---|
| BRL-01 | Nothing is published to a client channel without an approval for the **exact** video version being published. |
| BRL-02 | Monthly AI spend never exceeds the budget cap set by an admin. When the cap is reached, work pauses for a decision. |
| BRL-03 | A post shows "Published" only after the platform returns the live post ID. |
| BRL-04 | Client-confidential projects can be marked "no free tiers", so their content is never sent to free AI tiers that may log prompts. |
| BRL-05 | Only commercially licensed models and assets are used in client deliverables. |
| BRL-06 | Every approval, publish, key change, budget change and role change is recorded in an audit log. |

## 8. Constraints

- **Hardware.** v1 runs on one Windows laptop. The GPU size, checked in Phase 0, limits which models can run locally.
- **Platform approvals.**
  - YouTube: uploads from an unverified Google Cloud project stay private until Google's audit passes.
  - Instagram, Facebook and Threads publishing need Meta App Review, which takes weeks.
- **Free tiers.** Free tiers have daily limits that change without notice.
- **AI capabilities.** Claude models produce text only, not video, so Motion mode depends on Claude writing animated HTML that our system records.

## 9. Assumptions

- **A1:** The agency has Business or Creator accounts linked to Facebook Pages for Instagram publishing.
- **A2:** Clients are willing to review in a web portal instead of over chat.
- **A3:** A 60-second, 8-scene short is the typical format. Other lengths are supported.
- **A4:** Free tiers stay broadly available. If they shrink, the router falls back to the next provider.

## 10. Dependencies

| Dependency | Needed for |
|---|---|
| Google Cloud project + YouTube Data API audit | Public YouTube uploads |
| Meta app + App Review (`instagram_content_publish`, pages, threads permissions) | IG, FB and Threads publishing |
| API keys: Gemini, Groq, Cloudflare, Anthropic (optional: Replicate, ElevenLabs) | Cloud AI |
| Laptop with an NVIDIA GPU (8 GB+ recommended) | Local AI |
| Royalty-free music library and Pexels/Pixabay keys | Cheap mode and music |

## 11. Success criteria for go-live

1. **Pipeline.** All BR objectives have measurement in place, and the pipeline completes end to end in all three modes.
2. **Crash tests.** Every test in the chaos catalogue passes ([12-Test-Strategy](12-Test-Strategy.md)).
3. **Client trial.** Two pilot clients complete at least 10 approved and published videos each.
4. **Platform approvals.** The YouTube audit and Meta App Review are approved, or a documented private or test-account workaround is accepted by the Business Owner.

## 12. Related documents

- [02-PRD](02-PRD.md): product requirements
- [03-FRD](03-FRD.md): functional requirements
- [04-NFRD](04-NFRD.md): non-functional requirements
- [13-Project-Plan](13-Project-Plan.md): delivery plan
- [14-RAID-Log](14-RAID-Log.md): risks, assumptions, issues and dependencies
