# 35 — Mobile App Plan (docs/34 Phase 6)

**Status:** M0 built 2026-12-10 (B1, B5, `apps/mobile` scaffold with sign-in and home); M1–M4 not started. **Date:** 2026-12-09. **Owner decisions needed:** §8.

## 1. Context

- The BRD (docs/01 §6.2) leaves native apps out of v1. The web app must keep working on a phone, and it does (NFR-UX-03, 360 px and up).
- docs/34 (AI video styles) made the main flow short enough for a phone: topic → style and tier (with a credit estimate) → run → preview → approve → post. The creator's own voice (Phase 5) is also easiest to record on a phone.
- docs/34 designed every new endpoint API-first. This plan checks what a native client still needs from the backend and keeps that list small (§4).

**Goal:** an iOS and Android app for creators and small-agency editors to make, review and post a video from the phone. Admin, billing setup, brand kits, team management and the Automation Studio canvas stay on the web.

## 2. Scope of the first release

| Area | In the app | Stays on the web |
|---|---|---|
| Sign-in | Email + password, MFA code, workspace switch | Sign-up with invites, SSO setup |
| Make | Pick client → project, or a quick project; topic or trending idea; **style gallery + tier + AI-motion slider + live estimate** (same data as `GET /styles`, `/credits/estimate`); start the run | Templates, node toggles, per-scene modes |
| Follow | Run progress (steps, per-scene thumbnails), push when it waits, finishes or fails; answer a gate (approve the script, retry, stop) | The full canvas and run log |
| Own voice | **Record the script in the app** (teleprompter view with the script, record, re-take, upload) → `PUT /videos/:id/own-voice` | — |
| Review | Watch the render, QC summary with the "not checked" list, approve or request changes, override QC (editor+) | Side-by-side version compare |
| Post | Post kit (caption, hashtags, cover line, copy buttons), schedule or publish to connected accounts | Connecting social accounts (OAuth in the browser) |
| Credits | Balance, history, low-balance notice | **Buying packs** (see §8 D-M1) |
| Series | Lock a pilot's look; see which videos follow the lock | — |

## 3. Technology

- **Expo (React Native) with TypeScript and Expo Router**, in the monorepo as `apps/mobile`. It reuses `@cf/shared` (zod schemas, types, style catalog, credit maths), so the app and the API cannot drift apart.
- Data: `@tanstack/react-query`, as in the web app. Hooks are ported from `apps/web/lib/*` (a thin `api()` with a bearer token instead of cookies + CSRF).
- Expo modules:
  - `expo-video`: playback;
  - `expo-audio`: own-voice recording (M4A, 44.1 kHz mono);
  - `expo-file-system`: uploads, sending the raw file to `POST /media/uploads` (binary upload, like the web);
  - `expo-secure-store`: tokens;
  - `expo-notifications`: push;
  - `expo-image`: thumbnails.
- Realtime: Socket.IO client with the bearer token in the handshake. The same rooms as the web (`run:<id>`, `workspace`).
- Builds and releases: EAS Build and Submit; EAS Update for JS-only fixes, with channels `preview` and `production`.
- Design: the web's tokens (colours, type scale, radii) are exported once as a shared theme file. Style previews reuse the SVG art from `components/video-style.tsx` through `react-native-svg`.

## 4. Backend additions (small, API-first)

| # | Change | Why | Size |
|---|---|---|---|
| B1 | `POST /auth/token` (email, password, MFA code) → `{accessToken, refreshToken, expiresAt}`; `POST /auth/token/refresh`; `DELETE /auth/token`. Stored in the existing `sessions` table with `client = 'mobile'`. A bearer request skips CSRF (there is no cookie to forge) | Native apps cannot rely on cookie jars and CSRF headers | S |
| B2 | `POST /me/devices` `{pushToken, platform}` / `DELETE /me/devices/:id`; table `push_devices` | Push notifications | S |
| B3 | Push sender: the realtime events that already exist (run waiting / completed / failed, approval decided, credits low) are also sent to the member's devices through the Expo push service. Uses a new vendor key `EXPO_ACCESS_TOKEN`, which goes on the `setup-env.ts` blank list | People leave the app while a video renders | M |
| B4 | Universal links (iOS) and App Links (Android) for `/review/*`, `/videos/*` and checkout returns | A link opens the app when it is installed | S |
| B5 | `GET /videos/:id/studio?lite=1`: no signed preview URLs for Motion HTML, smaller thumbnails | Mobile data | S |

Everything else (styles, estimates, runs, gates, own voice, post kit, style lock, QC, approvals, posts, credits) is already in docs/09 and is used unchanged.

## 5. Screens → endpoints

| Screen | Endpoints |
|---|---|
| Sign in / MFA / workspace | `POST /auth/token`, `GET /me`, `POST /auth/switch-workspace` |
| Home (needs you, recent videos) | `GET /videos/attention`, `GET /videos?from&to` |
| New video | `GET /clients`, `GET /projects`, `POST /projects`, `POST /projects/:id/videos` |
| Style | `GET /styles`, `GET /credits/estimate`, `PATCH /videos/:id` |
| Run | `POST /videos/:id/runs`, `GET /runs/:id`, `POST /runs/:id/commands`, socket `run:<id>` |
| Record voice | `GET /videos/:id/scripts`, `POST /media/uploads`, `PUT /videos/:id/own-voice` |
| Review | `GET /videos/:id/studio`, `GET /versions/:id/qc`, approval endpoints (docs/09 §2.6) |
| Post | `GET/POST /videos/:id/post-kit`, publish setup and `POST` posts (docs/09 §2.7) |
| Credits | `GET /credits/wallet`, `GET /credits/ledger` |
| Series | `GET/POST/DELETE /projects/:id/style-lock` |

## 6. Phases

| Phase | Scope | Exit |
|---|---|---|
| **M0 Ready (3 d)** ✅ | B1 + B5; `apps/mobile` scaffold, theme, `api()` with token refresh, CI typecheck | Sign in on a simulator against the isolated stack (the API side is covered by tests; the simulator run is for the owner's machine, see docs/21) |
| **M1 Make (1.5 wk)** | Home, new video, style gallery + estimate, start run, run progress over the socket | A video started on the phone finishes (simulated providers) |
| **M2 Voice + review (1 wk)** | Teleprompter recorder, upload, own voice; player, QC summary, approve / request changes | Own-voice video approved from the phone |
| **M3 Post + push (1 wk)** | Post kit, schedule / publish, B2–B4 push and deep links | A push opens the waiting run; a post is scheduled from the phone |
| **M4 Store (1 wk)** | Icons, privacy labels, AI-content labelling, accessibility pass, TestFlight and Play internal testing | Store review passed |

About 5–6 weeks for one engineer. The rule that the UI must beat the prototype applies to the mobile screens too.

## 7. Testing

- Unit: the ported hooks and the credit/estimate display (jest, `@cf/shared` maths).
- E2E: Maestro flows on iOS and Android simulators against the isolated stack (simulated AI, payments and platforms, real keys blanked): sign in → make a video → record voice → approve → schedule.
- Backend: B1–B4 get integration specs. The token tests cover refresh rotation, revocation on sign-out-everywhere, and refusing a bearer token in the review portal.
- No real credentials in tests (same `setup-env.ts` lockdown).

## 8. Decisions and risks

| # | Decision / risk | Proposal |
|---|---|---|
| D-M1 | **App-store rules for buying credits.** Credits are digital goods used in the app, so Apple and Google normally require their own billing, which costs a 15–30 % fee. | Phase 1 of the app does not sell credits. It shows the balance and says "Top up on the web", with only the link the store allows in that region. In-app purchase can be revisited later, with credit prices raised to cover the fee. The owner decides. |
| D-M2 | Who the app is for. | Creators and editors. Clients keep the review link, which works in any mobile browser. |
| D-M3 | iOS and Android at once, or Android first (most Indian users). | Both: Expo makes the difference small. |
| R1 | Large renders on mobile data | Stream (HLS later); `lite` studio view; download only on request |
| R2 | Store review of AI-generated content | AI labels are already on renders; the app states it in the listing; realistic_cinematic keeps its label |
| R3 | Recording quality (noise, echo) | Input level meter, a quiet-room hint, a 3-second test recording; the aligner still makes timings from noisy audio |
| R4 | Token theft on a lost phone | Short-lived access tokens, refresh rotation, sign-out-everywhere in web settings, Secure Store |
