# 24 · Platform review pack (Google and Meta)

Everything needed to pass Google's OAuth verification, the YouTube API audit (with its quota increase) and Meta's App Review. Use it as a checklist when filling in the forms.

**Status (28 Nov 2026):** the pages and the YouTube data rule are built. Still needed: a domain with HTTPS, the app deployed on it, a real contact mailbox, the demo videos, and legal sign-off on the texts.

---

## 1. What every review needs first

| # | Item | Status | Notes |
|---|---|---|---|
| 1 | **A domain you own, with HTTPS** | ❌ Not yet | Google and Meta reject `localhost`, IP addresses and free sub-domains for production apps. See §6. |
| 2 | **The app deployed on that domain** | ❌ | Same build as `:3000`; set `WEB_PUBLIC_URL`, `WEB_ORIGINS` and the redirect URIs below. |
| 3 | **Domain verified in Google Search Console** | ❌ | Google checks that the domain belongs to the Cloud project's owner. |
| 4 | **Public homepage** `https://<domain>/welcome` | ✅ Built | Signed-out visitors to `/` land here. It says what the app does and how it uses YouTube and Meta data, and links all three legal pages. |
| 5 | **Privacy policy** `/privacy` | ✅ Built | Now includes Google's Limited Use statement, the exact YouTube uses, cookies, and the YouTube 7-day deletion rule. |
| 6 | **Terms of service** `/terms` | ✅ Built | |
| 7 | **Data deletion page** `/data-deletion` | ✅ Built | Meta's "Data Deletion Instructions URL"; it also checks the status of a deletion request. |
| 8 | **Meta data deletion callback** `POST /api/v1/platforms/meta/data-deletion` | ✅ Built | Meta's "Data Deletion Request URL". |
| 9 | **Real contact mailbox** | ❌ | Set `NEXT_PUBLIC_CONTACT_EMAIL` at build time (for example `privacy@<domain>`). Reviewers write to it. |
| 10 | **Legal review of the texts** | ❌ | The pages show a "Draft for legal review" banner (`LEGAL_DRAFT` in `apps/web/components/legal.tsx`). Turn it off after sign-off, **before** submitting. |
| 11 | **App logo** (120×120 PNG) and app name "CreatorFlow AI" | ❌ | Same name and logo on the consent screen, the homepage and Meta. |

---

## 2. Google: OAuth app verification

Where: Google Cloud Console → **APIs & Services → OAuth consent screen** (Branding, Audience, Data access).

| Field | Value |
|---|---|
| App name | CreatorFlow AI |
| Homepage | `https://<domain>/welcome` |
| Privacy policy | `https://<domain>/privacy` |
| Terms of service | `https://<domain>/terms` |
| Authorized domain | `<domain>` |
| Redirect URI | `https://<domain>/api/v1/social-accounts/callback/youtube` |
| Scopes | `youtube.upload` (sensitive), `youtube.readonly` (sensitive), `yt-analytics.readonly` (sensitive; docs/29 §9.1) |

**Why each scope is needed** (paste into the justification box):

- **youtube.upload:** "CreatorFlow AI publishes short videos that an agency made for its client, and that the client or the agency approved in the app, to the client's own YouTube channel at the scheduled time. Each upload is a video the channel owner approved; nothing else is uploaded."
- **youtube.readonly:** "Used to show which channel is connected (channel name and ID), to read view, like and comment counts of the videos CreatorFlow uploaded for the client's performance report, and after an interrupted upload to check the channel's latest uploads so the same video is never posted twice. CreatorFlow does not read private data or other channels."
- **yt-analytics.readonly:** "Used to read how well the videos CreatorFlow uploaded for the client held attention: engaged views, average view percentage, watch time, subscribers gained and the audience retention curve of those videos only. They appear in the client's performance report and help the agency choose better openings for the next video. CreatorFlow does not read revenue, demographics or other channels' data."

### Demo video for Google (unlisted YouTube link, 3–5 min, English, no cuts in the consent part)

Record on the real domain, with the browser address bar visible the whole time.

1. **Homepage:** open `https://<domain>/` signed out → it shows `/welcome`. Scroll to "How we use your social accounts", then click Privacy.
2. **Sign in** as an agency user → **Social accounts** → **Connect YouTube** for client "DPK".
3. **The consent screen:** show the app name, then *slowly* show the three permissions (upload, view, view YouTube Analytics reports) and the address bar showing `accounts.google.com` with our `client_id`. Click Allow.
4. Back in the app: the channel shows as **Connected** with its name. (This is `youtube.readonly`: channel name and ID.)
5. Open project "DPK Sales & Branding" → a video in **Client approval** → **Approve**. Show it goes to **Scheduled** for the channel.
6. Wait for the slot (or use a slot 2 minutes ahead) → the post shows **Published** → click the YouTube link → the video plays on the client's channel. (This is `youtube.upload`.)
7. **Analytics** → the video's views, likes and comments (`youtube.readonly`: statistics of our own uploads), then **How it held attention**: engaged views, hook hold, average watched and the retention curve (`yt-analytics.readonly`: analytics of our own uploads).
8. **Revoke:** open Google account → Security → Third-party access → remove CreatorFlow AI. Back in the app the channel shows **Reconnect**, and its statistics are deleted after 7 days (mention this out loud or in a caption).

---

## 3. Google: YouTube API audit and quota increase

Where: the **"YouTube API Services – Audit and Quota Extension"** form (developers.google.com/youtube/v3/guides/quota_and_compliance_audits). Email alone does not start it.

Until this passes, uploads from an unaudited project are **private only**, and the default 10,000 units a day allow about **6 uploads a day for the whole app** (an upload costs 1,600 units).

| Question | Answer to give |
|---|---|
| What does the app do | Agencies make short videos for their clients; each video is approved by the client or the agency and then published to the client's own channel on a schedule. |
| Who uses it | Marketing agencies and the clients they work for. Each client connects their own channel. |
| Which API calls | `videos.insert` (upload), `videos.list` (statistics of our uploads), `channels.list` (channel name and ID; uploads playlist), `playlistItems.list` (find our own upload after a crash). |
| Quota requested | (uploads per day × 1,600) + about 20% headroom. Example: 40 clients × 3 videos a day = 120 uploads = 192,000 units → ask for **250,000 units a day**. |
| How data is stored | Statistics are kept while the channel is connected and deleted within 7 days of disconnecting (`purgeUnauthorizedYouTube` in `analytics.service.ts`). Tokens are encrypted with AES-256-GCM. |
| AI label | Each upload sets `containsSyntheticMedia` (the AI-content label) unless the team states nothing is AI-made. |
| Fair use | The publisher serves the agency with the fewest YouTube uploads in the last 24 h first (fair queue, docs/23 §4.4), so one agency can't use up the quota. |

Attach the same demo video as §2, and screenshots of `/welcome`, `/privacy` and the Social accounts page.

**Known risk to raise with Google if asked:** we keep daily statistics snapshots for 30 days after a video is published (`ANALYTICS_TRACK_DAYS`) and show them for 2 years. YouTube's base policy says stored API data should be refreshed or deleted within 30 days. Ask for permission to keep statistics (allowed for audited apps for up to 36 months) on the form. If it is refused, we change the snapshots older than 30 days to be deleted for YouTube only.

---

## 4. Meta: App Review (Instagram, Facebook, Threads)

Where: developers.facebook.com → the app → **App Review → Permissions and features**. Business verification of your company is needed first (Settings → Business verification).

| Setting | Value |
|---|---|
| Privacy policy URL | `https://<domain>/privacy` |
| Terms of service URL | `https://<domain>/terms` |
| Data deletion instructions URL | `https://<domain>/data-deletion` |
| Data deletion request callback | `https://<domain>/api/v1/platforms/meta/data-deletion` |
| App domains | `<domain>` |
| Valid OAuth redirect URIs | `https://<domain>/api/v1/social-accounts/callback/instagram`, `…/facebook`, `…/threads` |

**Permissions to request, and the use to describe:**

| Permission | Why |
|---|---|
| `instagram_basic` | Show which Instagram professional account is connected. |
| `instagram_content_publish` | Publish the approved Reels to the client's Instagram account. |
| `instagram_manage_insights` | Show the client the plays, likes and comments of the Reels we published. |
| `pages_show_list` | Let the client pick the Facebook Page (and the Instagram account linked to it). |
| `pages_read_engagement` | Read the Page's basic details and the engagement on our posts. |
| `pages_manage_posts`, `publish_video` | Publish the approved videos as Reels on the client's Facebook Page. |
| `read_insights` | Show the client the views of the videos we published on the Page. |
| `business_management` | Pages and Instagram accounts owned through a Business portfolio. |
| `threads_basic`, `threads_content_publish`, `threads_manage_insights` | Show the connected Threads profile, publish the approved video, and show its statistics. |

**Demo video for Meta:** record one screencast **per permission group** (Meta checks each one). Show: connect → the Meta consent screen with the permissions → the account shows Connected → approve a video → it is published → open the post on Instagram/Facebook/Threads → the statistics in Analytics → removing the app in Meta settings → `/data-deletion` with the confirmation code showing "Done".

---

## 5. What changed in the app for the reviews (28 Nov 2026)

- **Public homepage** `/welcome` (`apps/web/app/welcome/page.tsx`); signed-out visitors to `/` are sent there instead of the login page.
- **Privacy policy:** new sections "Google and YouTube data" (the exact uses, the Limited Use statement, no AI training) and "Cookies and your device"; YouTube statistics retention.
- **Contact address** comes from `NEXT_PUBLIC_CONTACT_EMAIL` (`apps/web/lib/public-config.ts`).
- **YouTube data rule** (YouTube API Services Developer Policies III.E.4): statistics of a YouTube channel that has been disconnected or has needed reconnecting for 7 days are deleted on the next analytics pass (`AnalyticsService.purgeUnauthorizedYouTube`; test `apps/backend/test/analytics-retention.spec.ts`).

---

## 6. Getting a domain (needed before any submission)

1. Buy a domain (for example `creatorflow.ai` or `creatorflowstudio.com`): about ₹800–₹6,000 a year.
2. Host the app: any server that runs the Docker setup (docs/15), with HTTPS (Caddy or a Cloudflare proxy give free certificates).
3. Verify the domain in **Google Search Console** with the same Google account that owns the Cloud project.
4. Create the mailbox `privacy@<domain>` (Zoho Mail free tier or Google Workspace).
5. Update the redirect URIs in Google Cloud and Meta to the domain, then submit.
