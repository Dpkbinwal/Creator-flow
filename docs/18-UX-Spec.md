# 18 · UX Specification and Design System

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | UX spec, screen inventory, design tokens |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline (from prototype v2, "minimal, light + dark") |
| Owner | Designer, with the Product Owner |
| Related | [05-POC](05-POC.md) · [02-PRD](02-PRD.md) · [04-NFRD](04-NFRD.md) §9 |

---

## 1. Design principles

1. **Minimal and calm.** Mostly neutral greys; one accent colour, used only for progress and charts. No gradients, glows or coloured shadows.
2. **Status at a glance.** Status is a small coloured dot next to neutral text. Only failures use red text.
3. **Light and dark are equal citizens.** Every screen and chart is designed and tested in both themes.
4. **Never steal focus.** Live updates must not move the cursor or reset inputs while the user is typing.
5. **Every error has a next step.** Each error shows a Retry, Regenerate, Reconnect or Raise budget action, together with the reason.
6. **Responsive.** Works from 360 px phone screens to wide desktops. The review portal is designed for phones first.

## 2. Information architecture

The sidebar has four groups (17 routes in total):

| Group | Screens |
|---|---|
| **Workspace** | Dashboard · Automation Studio |
| **Create** | Niche Discovery · Content Research · Script Studio · Storyboard Studio · Voice Studio · AI Video Studio (Scenes / Motion / Edit / QC tabs) · Media Library |
| **Deliver** | Client Approval · Content Calendar · Social Accounts · Analytics |
| **Admin** | AI Model Settings · Team Management · Billing (later) · Settings |

Standalone pages:
- **Review portal** (`/review/<token>`), with no app chrome.
- **Login.**
- **Ops page** (ADM).

**Top bar:**
- search (Ctrl+K);
- client switcher;
- **New automation**;
- theme switch (System → Light → Dark);
- notifications;
- profile.

## 3. Screen inventory and key states

| Screen | Primary job | Empty state | Loading | Error / waiting |
|---|---|---|---|---|
| Dashboard | See today's work and spend | "No runs yet. Start your first automation." | Skeleton KPI strip and chart | Card-level retry |
| Automation Studio | Run and control the pipeline | Template picker | Step pulse on running nodes | Failed node: reason + Retry / Regenerate / Skip; gate node: call to action ("Pick a niche", "Waiting for client") |
| Niche Discovery | Pick 1 of 10 | — | Ten skeleton cards | Regenerate |
| Content Research | Choose an idea | — | Skeleton list | Regenerate |
| Script Studio | Edit hook / body / CTA | — | — | Banned-word warning inline |
| Storyboard | Edit scenes | — | — | Per-scene error |
| Voice Studio | Pick a voice, preview | — | Waveform placeholder | Provider fallback note |
| AI Video Studio · Scenes | Per-scene status and mode | — | Per-scene progress | Failed scene: reason + Retry |
| AI Video Studio · Motion | Preview HTML, download | "Set scenes to Motion to use this" | Rendering progress (frames) | Contract failure message + Regenerate |
| AI Video Studio · Edit | Timeline | — | Render progress | Render error |
| AI Video Studio · QC | Pass / warn / fail list | — | — | Override (with reason) |
| Media Library | Browse and upload | "Drop files here" | Lazy thumbnails | Upload validation errors |
| Client Approval | Queue and review | "Nothing waiting for review" | — | Overdue badge |
| Review portal | Watch, comment, decide | — | Player buffering | "Link no longer valid" |
| Content Calendar | Schedule view | "No posts scheduled" | — | Missed-slot prompt |
| Social Accounts | Connect, publish | "Connect your first account" | Stage progress (Queued → Uploading → Processing → Published) | Reconnect banner; daily-limit hold |
| Analytics | Performance | "Data appears the day after publishing" | Chart skeleton | Partial-data note |
| AI Model Settings | Modes, keys, health, budget | — | Health checking | Circuit open / quota exhausted badges |
| Team / Settings | Members, appearance, defaults | — | — | — |
| Ops (ADM) | Queues, engines, disk, backups | — | — | Alert list |

## 4. Interaction rules

- **Run controls** sit in a single run bar: Start · Pause · Resume · Stop · Restart.
- **Step actions** appear in the inspector: Retry · Skip · Regenerate · Edit output.
- **Destructive actions** (Stop, revoke link, disconnect account) open a confirmation dialog that names the object.
- **Publish button:**
  - disabled until the version is approved;
  - a tooltip explains why;
  - the button shows the platforms and the scheduled time.
- **Comments:** clicking a comment seeks the player; clicking the scrub bar while commenting pins the comment to that time.
- **Toasts** are for confirmations. **Persistent banners** are for conditions that need action (reconnect, budget reached, local engine down).
- **Keyboard:**
  - Ctrl+K opens search;
  - Esc closes dialogs;
  - Space plays or pauses in players;
  - J / L seek ±5 s in the review player.
- **Reduced motion:** honour `prefers-reduced-motion`. Pulses and transitions turn off.

## 5. Design tokens (from prototype v2)

### 5.1 Colour: light (default)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#fafafa` | Page background |
| `--surface` | `#ffffff` | Cards |
| `--surface-2` / `--surface-3` | `#f5f5f6` / `#ededef` | Subtle fills, selected |
| `--line` / `--line-2` | `#ececee` / `#dddde1` | Borders |
| `--fg` / `--fg-2` / `--fg-3` | `#111113` / `#56575f` / `#8c8d95` | Text primary / secondary / muted |
| `--ink` / `--ink-fg` | `#111113` / `#ffffff` | Primary buttons |
| `--accent` | `#6d5ce8` | Progress, focus, charts only |
| `--ok` / `--warn` / `--bad` / `--info` | `#16803c` / `#a16207` / `#c42f3c` / `#2f62c9` | Status dots, failure text |
| `--s1`–`--s4` | `#2a78d6` / `#eb6834` / `#1baf7a` / `#eda100` | Platform series (YouTube / Instagram / Facebook / Threads) |

### 5.2 Colour: dark

| Token | Value |
|---|---|
| `--bg` | `#0c0c0e` |
| `--surface` | `#131315` |
| `--surface-2` / `--surface-3` | `#19191c` / `#222226` |
| `--line` / `--line-2` | `#202024` / `#2d2d32` |
| `--fg` / `--fg-2` / `--fg-3` | `#ededef` / `#a1a2a9` / `#6d6e76` |
| `--ink` / `--ink-fg` | `#ededef` / `#111113` |
| `--accent` | `#9384f5` |
| `--s1`–`--s4` | `#3987e5` / `#d95926` / `#199e70` / `#c98500` |

**Theme mechanics:**
- The light tokens are set on `:root`.
- The dark tokens apply under `@media (prefers-color-scheme: dark)`, guarded by `:root:not([data-theme="light"])`, and also under `:root[data-theme="dark"]`.
- The user's preference (System / Light / Dark) is saved on their profile.

### 5.3 Type, spacing, shape

| Aspect | Value |
|---|---|
| Font | Geist (UI), Geist Mono (numbers, IDs, code) |
| Sizes | 12 / 13 / 14 (body) / 16 / 20 / 26 (KPI values, weight 500) |
| Spacing scale | 4 / 8 / 12 / 16 / 20 / 24 / 32 / 64 |
| Page padding | 32 px top, 64 px bottom; 24 px gaps between sections |
| Radius | 10 px (cards), 8 px (controls) |
| Progress bars | 4 px tall |

### 5.4 Components

| Component | Spec |
|---|---|
| Button, primary | Ink background, ink-fg text; no gradient or shadow |
| Button, secondary | Surface background, 1 px line border |
| Pill (status) | Transparent, 1 px line border, neutral text, coloured dot; failures in red text |
| Note / banner | Transparent, 2 px left border in the status colour |
| KPI strip | A single bordered strip divided by lines; no icons |
| Selected state | `--fg` outline or `--surface-3` fill (no glow) |
| Chart | 2 px lines, crosshair tooltip, legend for 2+ series, table view available; text in text tokens, never in series colours |

## 6. Responsive breakpoints

| Width | Layout |
|---|---|
| ≥ 1280 px | Sidebar + content + inspector |
| 1150–1279 px | Inspector becomes a drawer |
| 900–1149 px | Sidebar collapses to icons; the approval view stacks to one column below 1400 px |
| < 900 px | Sidebar becomes a drawer; tables become cards |
| < 560 px | The theme button shows an icon only; the review portal is a single column with the player first |

The 9:16 players have a max height of 70 vh, so they never overflow laptop screens.

## 7. Accessibility checklist (WCAG 2.2 AA)

- Text contrast ≥ 4.5:1 (≥ 3:1 for large text) in both themes.
- Every control can be reached by keyboard, and focus is visible (2 px accent ring).
- Inputs have labels; icon-only buttons have `aria-label`.
- Status is never shown by colour alone: there is always a text label as well as the dot.
- Captions are available in the review player.
- Live regions (`aria-live="polite"`) announce run status changes.
- `prefers-reduced-motion` is honoured.

## 8. Multi-video projects (docs/23)

| Screen | Route | What it shows |
|---|---|---|
| Project | `/projects/:id` | **Videos** (cards: 9:16 thumbnail, #n, status, posting time, platforms; filters; New video; Client review link), **Posting schedule** (times × weekday chips × platform chips, timezone, dates, topic queue, who approves, auto-approve, late handling, lead time, "busiest day n of cap", blockers / warnings, next 7 days), **Ideas** (unused / all, used by #n, Make a video), then the newest video's content tiles and runs, and Project settings (defaults for every video; Project brief) |
| Video | `/projects/:id/videos/:videoId` | Hero (#n, title, status, topic, chips highlighted when the video has its own value), previous / next video, late banner (Post late / Skip), "waiting for approval" bar (Approve / Request changes), content tiles, this video's runs, Video settings (each field "Same as project" until set; Cancel video) |
| Video content | `/projects/:id/videos/:videoId/{niche,research,script,storyboard,voice,video,publish,automation}` | The project content pages for this one video; breadcrumb "#n title" and its status |
| Client project review | `/review/batch/:token` | No app chrome, phone first: name once, then per video player, topic, posting time, platforms, Approve / Request changes, Post late / Skip; "Done" for the last 7 days |
| Dashboard | `/` | "Needs you" adds late videos (Decide), videos posting within 6 h without approval, paused schedules |
| Content Calendar | `/calendar` | Planned videos without posts yet as dashed chips on their slot (late in red) and in the day panel |

Statuses use one set of words and tones everywhere (`lib/videos.ts VIDEO_STATUS`): Planned, Producing, In review, Late, Approved, Scheduled, Published, Failed, Skipped, Cancelled.
