# 02 · Product Requirements Document (PRD)

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Product Requirements (PRD) |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline, ready for review |
| Owner | Product Owner |
| Related | [01-BRD](01-BRD.md) · [03-FRD](03-FRD.md) · [04-NFRD](04-NFRD.md) · [18-UX-Spec](18-UX-Spec.md) |

---

## 1. Vision

> **Press one button, get a channel-ready short.** CreatorFlow turns a client brief into an approved, published, measured short-form video, with a person in control only where judgement matters.

## 2. Product principles

1. **Automate the busywork; keep humans at the decisions.** Choosing the topic and approving the final video stay with people.
2. **Every step is visible and controllable.** Each step can be paused, retried, skipped or regenerated.
3. **Cheap by default, premium by choice.** Each project picks its own quality and cost level.
4. **Never surprise the client.** Nothing goes live without approval of that exact version.
5. **Calm, minimal interface.** Light and dark mode, readable at a glance, and works on a phone.

## 3. Personas

| Persona | Who | Goals | Frustrations today |
|---|---|---|---|
| **Owner / Admin**: "Aditi" | Runs the agency, sets budgets, connects accounts | Margin, capacity, no brand incidents | No cost visibility; risky manual posting |
| **Editor / Producer**: "Kabir" | Makes 10–30 shorts a week for several clients | Ship fast, fix only what's wrong | Tool-hopping, repeated manual steps, render failures |
| **Client Reviewer**: "Meera" | Brand manager at a client | Review quickly and give precise feedback | Vague feedback loops; seeing unapproved posts |

Persona names are illustrative only.

## 4. Problems to solve

1. **Slow production.** Producing a short takes hours of repetitive work.
2. **Unclear feedback.** Client feedback is imprecise and slow.
3. **Error-prone publishing.** Posting to several platforms by hand leads to mistakes.
4. **Unknown costs.** The cost per video can't be seen.
5. **Unreliable AI tools.** AI tools fail unpredictably, and work is lost.

## 5. Goals and non-goals

**Goals (v1)**
- An end-to-end pipeline that runs unattended between the two human gates.
- Three video modes (Cheap, Motion, Premium), selectable per project and per scene.
- Local/Cloud AI toggle with a budget cap.
- Client approval portal with timestamped comments and version history.
- Publishing to four platforms with confirmation, scheduling and analytics.

**Non-goals (v1)**
- Public sign-up and payments.
- TikTok, LinkedIn or X publishing.
- Full manual video editing. This is not a replacement for Premiere or CapCut; only light edits are supported.
- Real-time co-editing.

## 6. Features and priority (MoSCoW)

| ID | Feature | Description | Priority | Release |
|---|---|---|---|---|
| PR-01 | Dashboard | KPIs, active runs, upcoming posts, spend, activity | Must | v1 |
| PR-02 | Automation Studio | Visual 13-step pipeline, live status, run controls, templates | Must | v1 |
| PR-03 | Niche Discovery | AI-scored niches; the user picks one (gate) | Must | v1 |
| PR-04 | Content Research | Ideas with hooks and angles, trend signals | Must | v1 |
| PR-05 | Script Studio | Hook / body / CTA, scenes, captions, languages, versions | Must | v1 |
| PR-06 | Storyboard Studio | Scene list with image prompts, camera and duration | Must | v1 |
| PR-07 | Voice Studio | Voice choice, preview, generate voice-over | Must | v1 |
| PR-08 | Video Studio: Cheap mode | AI images with motion, stock clips | Must | v1 |
| PR-09 | Video Studio: Motion mode | Animated HTML written by AI, previewed, downloadable as MP4 or HTML | Must | v1 |
| PR-10 | Video Studio: Premium mode | AI video clips per scene | Should | v1 |
| PR-11 | Auto edit and render | 9:16 MP4 with music, captions and loudness normalisation | Must | v1 |
| PR-12 | Quality Control | Automatic checks with pass/warn/fail | Must | v1 |
| PR-13 | Client Approval portal | Review link, timestamped comments, approve or request changes, history | Must | v1 |
| PR-14 | Publishing | YouTube, IG, FB, Threads; scheduling; confirmation; retries | Must | v1 |
| PR-15 | Content Calendar | Schedule list in v1, drag-drop later | Should | v1 list / later DnD |
| PR-16 | Analytics | Views, likes, retention per post and platform | Should | v1 |
| PR-17 | AI Model Settings | Local/Cloud toggle per capability, health, quotas, keys | Must | v1 |
| PR-18 | Budgets and cost tracking | Monthly cap, alerts, cost per run and video | Must | v1 |
| PR-19 | Media Library | All assets, versions, uploads | Should | v1 |
| PR-20 | Team and clients | Members, roles, clients, brand kits | Must | v1 |
| PR-21 | Settings and appearance | Workspace defaults, light/dark/system theme, notifications | Must | v1 |
| PR-22 | Ops and alerts | Queue health, failures, alerts | Must | v1 |
| PR-23 | Billing and plans | Plans and trial, checkout (simulated provider), prorated upgrades, renewals with overage, invoices, client cost statements | Must | v1 SaaS (real payments later) |
| PR-24 | Competitor tracking | Monitor competitor channels | Could | Later |
| PR-25 | Sign-up and workspaces | Self-sign-up with email verification, password reset, several workspaces per person with a switcher, invites by link, the Owner role | Must | v1 SaaS |
| PR-26 | Plan enforcement | Soft block at 100% of videos, clients, accounts and seats; support overrides; past-due grace; per-tenant run fairness | Must | v1 SaaS |
| PR-27 | Platform Admin Panel | Overview KPIs; workspaces, users, runs, usage, billing, audit and system ops across tenants; suspend/reactivate; read-only support view; two-factor sign-in for platform admins | Must | v1 SaaS |
| PR-28 | Go-live readiness | Live go-live checklist and sign-offs, UAT feedback per video, AI-content labels on posts, legal pages and data deletion | Must | v1 GA |

## 7. Main user journeys

### J1: Create and ship a short (Editor)

1. Click **Start new automation**. Pick a client, a template and a video mode (Cheap, Motion or Premium).
2. The system proposes 10 scored niches. **The editor picks one (gate 1).**
3. Research, script, storyboard, voice, visuals, edit and QC run automatically, with live progress on the canvas.
4. If a step fails, the editor sees why and clicks **Retry**, **Regenerate** or **Skip**. Only the failed scene is redone.
5. The system sends a review link to the client. **The run waits (gate 2).**
6. The client approves, and the system publishes at the scheduled time, then confirms each platform.
7. Analytics start appearing the next day.

### J2: Review and approve (Client)

1. Open the review link; no account is needed. The link is signed and expires.
2. Watch the video and leave comments pinned to timestamps.
3. Choose either **Request changes** (a new version is made and the client is notified) or **Approve this version**.

### J3: Control cost (Owner)

1. Set the monthly budget, and choose Local, Cloud Free or Cloud Paid for each capability.
2. Watch spend and quotas on the AI Model Settings page. Get an alert at 80% and 100% of the budget.
3. When the cap is reached, paid steps pause with "Budget reached". The owner raises the cap or switches the project to a free mode.

### J4: Make a Motion video (Editor)

1. Set the project (or individual scenes) to **Motion**.
2. The AI writes an animated HTML file for each scene. The editor previews it with a scrub bar.
3. The editor edits the text or colours and regenerates if needed. **Download HTML** or **Download MP4** become available, and the MP4 also feeds the final render.

## 8. User stories (selected)

| ID | As a… | I want… | So that… | Maps to |
|---|---|---|---|---|
| US-01 | Editor | to start a full pipeline with one click | I don't do repetitive setup | PR-02 |
| US-02 | Editor | to pause, resume, retry, skip or regenerate any step | I stay in control when the AI is wrong | PR-02 |
| US-03 | Editor | failed scenes to be redone without redoing the whole video | I save time and money | PR-08/09/10 |
| US-04 | Editor | to pick a video mode per project and per scene | cost matches the client's budget | PR-08/09/10 |
| US-05 | Editor | to preview Motion HTML and download it as MP4 or HTML | I can reuse it anywhere | PR-09 |
| US-06 | Client | to comment at an exact second of the video | feedback is precise | PR-13 |
| US-07 | Client | to know exactly which version I approved | nothing else goes live | PR-13 |
| US-08 | Owner | a hard monthly AI budget | I never get a surprise bill | PR-18 |
| US-09 | Owner | to switch any AI capability between local and cloud | I use free compute when available | PR-17 |
| US-10 | Editor | a post marked Published only after the platform confirms it | status is trustworthy | PR-14 |
| US-11 | Owner | an alert when an account needs reconnecting | publishing doesn't silently stop | PR-14, PR-22 |
| US-12 | Editor | the app to survive a crash or laptop sleep without losing work | I don't redo hours of work | PR-02, NFR |
| US-13 | Any user | light and dark mode | it is comfortable to use | PR-21 |
| US-14 | New customer | to sign up and start a trial on my own | I can try it without talking to sales | PR-25 |
| US-15 | Freelancer | to work in several clients' workspaces with one login | I don't juggle accounts | PR-25 |
| US-16 | Owner | to see what my plan includes and how much I have used | I upgrade before work is blocked | PR-23, PR-26 |
| US-17 | Platform owner | to see every customer's usage, costs and failures in one place, and view a workspace read-only | I can support and run the business | PR-27 |
| US-18 | Business owner | one page that says what still blocks go-live | the launch decision is based on evidence | PR-28 |

## 9. Release plan

| Release | Contents |
|---|---|
| **Alpha (internal)** | Pipeline to MP4 in Cheap and Motion modes, the AI toggle, budget, approval portal |
| **Beta (pilot clients)** | Publishing (private and test accounts until platform approvals arrive), analytics, Premium mode, Ops alerts |
| **v1 GA (agency)** | All Must items, platform approvals granted, chaos tests passing, backups verified |
| **v1 SaaS** | Sign-up and workspaces, plans and billing (simulated payments), plan enforcement and fairness, the platform Admin Panel |
| **Later** | Calendar drag-drop, competitor tracking, a real payment provider, organisations above workspaces, more platforms |

## 10. Success metrics

| Metric | Target |
|---|---|
| Hands-on time per video | ≤ 30 minutes |
| Runs that reach approval with no manual fix | ≥ 95% |
| AI cost per video (Cheap / Motion) | ≤ $0.05 |
| On-time scheduled publishes | ≥ 99% |
| Duplicate posts | 0 |
| Average revision rounds | ≤ 1.5 |
| Editor satisfaction (monthly survey, 1–5) | ≥ 4 |

## 11. Open questions

| # | Question | Owner | Needed by |
|---|---|---|---|
| Q1 | Which two clients are pilot clients? | Business Owner | Beta |
| Q2 | Which video lengths and aspect ratios beyond 60 s at 9:16? | Product Owner | Phase 5 |
| Q3 | Are captions in the video language only, or also English? | Product Owner | Phase 4 |
| Q4 | Which alert channel: email, Telegram or Slack? | Delivery Lead | Phase 9 |
