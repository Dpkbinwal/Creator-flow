# 25 — Branded HTML Email Templates + Super Admin Template Editor (Plan)

Status: **Phases 1–3 built** (2026-11-28) · Owner: platform

> Renderer: **MJML 5** (MIT). `packages/shared/src/email.ts` builds the MJML markup (no dependency); the backend compiles it with `mjml` (`notifications/internal/mjml.ts`), the Admin preview with `mjml-browser` (lazy-loaded, `apps/web/lib/email-render.ts`), so preview = sent email. Template language: `{{var}}`, `{{n|plural:word}}`, `{{#var}}…{{/var}}`, plus a per-block "show only if" variable. Migration `0034_email_templates`.

## 1. Problem

Every email CreatorFlow sends today is a plain-text string built inline at the call site and sent with `text:` only
(`apps/backend/src/modules/notifications/internal/messages.service.ts` — both the SMTP and Resend paths). There is no
HTML, no brand, no layout, and no way to change wording without a code deploy. Super admins can see sent messages
(`GET /platform/messages`) but cannot see or edit *what* gets sent.

### Emails in scope (13 kinds, found by grepping `messages.send`)

| Key | Sent from | Trigger | Secret in body |
|---|---|---|---|
| `auth.verify_email` | `auth/internal/auth.service.ts` | Sign-up | token link |
| `auth.reset_password` | `auth.service.ts` (+ admin "send reset") | Forgot password | token link |
| `team.invite` | `auth/internal/invites.service.ts` | Invite member | token link |
| `approval.review_link` | `approval/internal/approval.service.ts` | Send version for review | review link |
| `approval.reminder` | `approval.service.ts` | Review reminder | review link |
| `approval.review_batch` | `approval/internal/batch.service.ts` | Batch review link | review link |
| `approval.digest` | `batch.service.ts` | Pending-review digest | review link |
| `lifecycle.welcome` | `lifecycle/internal/lifecycle.service.ts` | Workspace created | — |
| `lifecycle.first_run_nudge` | `lifecycle.service.ts` | No run after N days | — |
| `lifecycle.trial_ending` | `lifecycle.service.ts` | Trial ending | — |
| `lifecycle.payment_reminder` | `lifecycle.service.ts` | Unpaid invoice (d0/dN) | — |
| `lifecycle.weekly_digest` | `lifecycle.service.ts` | Weekly cron | — |
| `alert.*` (one template, severity-aware) | `ops/internal/alerts.service.ts` | Alert raised / test | — |

Telegram alerts stay plain text, but will be generated from the same template's text version.

## 2. Goals / non-goals

**Goals**
1. Every email above is a real, responsive, branded HTML email (table layout, inline CSS, works in Gmail, Outlook,
   Apple Mail, dark mode) **plus** an auto-generated plain-text part (multipart/alternative).
2. Templates live in the DB with code-shipped defaults, so a super admin can edit subject, preheader, content and
   layout from **Admin → Email templates** without a deploy.
3. Live preview with sample data, "send test email", version history with restore, "reset to default".
4. Edits can never break delivery: required variables (e.g. `{{link}}`) are validated on publish; a broken
   template falls back to the shipped default and raises an alert.
5. Outbox (Ops → Messages, Admin → Ops) shows the rendered HTML, which template + version produced it.

**Non-goals (later phases)**
- Per-workspace / white-label templates (approval emails using the client's Brand Kit) — Phase 4.
- Localisation — schema leaves room (`locale` column), not built now.
- A free-form drag-and-drop HTML builder or raw-HTML editing by default (see §4 decision).

## 3. Architecture

```
call site ──► EmailTemplatesService.render(key, vars, {workspaceId})
                 │  1. load published template (DB) or code default
                 │  2. validate vars against the registry schema
                 │  3. substitute {{vars}} (HTML-escaped) into blocks
                 │  4. blocks ──► HTML (layout + inline CSS)  and  ──► plain text
                 ▼
          { subject, preheader, html, text, templateKey, version }
                 ▼
          MessagesService.send({..., html, text})  ──► SMTP / Resend (html + text) / simulated
                 ▼
          OutboundMessage row (+ templateKey, templateVersion, html redacted)
```

### 3.1 Template registry (code, `packages/shared/src/email-templates.ts`)

Single source of truth for *what can exist*. Per key:
- `name`, `category` (Account, Team, Approvals, Lifecycle, Alerts), `trigger` description (shown in admin list)
- `variables`: `{ name, description, required, sample, kind: 'text' | 'url' | 'date' | 'list' }`
- `defaultTemplate`: subject, preheader, blocks (§3.2)
- `secretVars`: which vars are redacted in the outbox (replaces today's `redact: [token]`)

Shared by backend (render/validate) and web (editor variable chips, sample preview).

### 3.2 Content model: structured blocks, not raw HTML

A template body is an ordered array of blocks:

`heading` · `paragraph` (limited inline markdown: bold, italic, link) · `button` (label + url var) ·
`callout` (info/warning/danger box) · `keyValue` (e.g. invoice amount/due date) · `list` (loop over a `list` var —
weekly digest stats, batch review items) · `image` (URL, alt) · `divider` · `spacer` · `conditional` (show block if
var present — e.g. the optional reviewer message, due date).

A global **layout** (one row, `EmailLayout`) wraps every email: logo, brand colours, font stack, header style,
footer text, company address, support link, social links, unsubscribe/"why you got this" line per category.

Why blocks: guaranteed email-client-safe output, no XSS from admin input, plain text derived automatically, and
the editor stays simple. An optional "Custom HTML block" can be added behind a flag later.

### 3.3 Renderer (`modules/notifications/internal/render/`)

- Hand-written block→HTML renderer producing table-based markup with inline styles (no new runtime dep), or
  `mjml` if we want proven client compatibility — **recommend MJML** compiled server-side (`mjml` npm, cached per
  template version), since Outlook quirks are its whole purpose.
- Variable substitution: `{{name}}`, `{{#if name}}…{{/if}}`, `{{#each items}}`. Mini-implementation (or
  `handlebars` with strict mode + no helpers). All values HTML-escaped; `url` vars must be `https://` or app-origin.
- Text part: same blocks rendered to text (buttons become `Label: url`).
- Dark-mode meta + `color-scheme` styles; preheader hidden span; max width 600px.

## 4. Data model (migration `0034_email_templates` — confirm number with the parallel session first)

```prisma
model EmailLayout {            // single row "default"
  id         String   @id @default("default")
  logoUrl    String?  @map("logo_url")
  brandColor String   @default("#111111") @map("brand_color")
  accentColor String  @default("#6D5EF5") @map("accent_color")
  footerText String   @map("footer_text")
  address    String?
  supportUrl String?  @map("support_url")
  updatedBy  String?  @map("updated_by")
  updatedAt  DateTime @updatedAt @map("updated_at")
  @@map("email_layouts")
}

model EmailTemplate {          // one row per key that has been customised
  key              String   @id                 // e.g. "auth.verify_email"
  locale           String   @default("en")
  enabled          Boolean  @default(true)       // lifecycle/digest only; auth/invite can't be disabled
  publishedVersion Int?     @map("published_version")
  draft            Json?                          // {subject, preheader, blocks} being edited
  updatedBy        String?  @map("updated_by")
  updatedAt        DateTime @updatedAt @map("updated_at")
  versions         EmailTemplateVersion[]
  @@map("email_templates")
}

model EmailTemplateVersion {
  id          String   @id @default(uuid())
  key         String
  version     Int
  subject     String
  preheader   String?
  blocks      Json
  note        String?                             // "why" on publish
  createdBy   String   @map("created_by")
  createdAt   DateTime @default(now()) @map("created_at")
  template    EmailTemplate @relation(fields: [key], references: [key])
  @@unique([key, version])
  @@map("email_template_versions")
}
```

`OutboundMessage` gains `html String?`, `templateKey String?`, `templateVersion Int?` (null version = code default).

No seed needed: a key with no row renders its code default. "Reset to default" = set `publishedVersion` null.

## 5. Backend work

1. **Shared registry** + types (`EmailTemplateView`, `EmailBlock`, `EmailLayoutView`) in `packages/shared`.
2. **`EmailTemplatesService`** (notifications module, exported from `public/index.ts`):
   `render(key, vars, opts)`, `preview(key, draft, vars?)`, `validate(key, draft)`; 60s in-memory cache keyed by
   key+version, invalidated on publish.
3. **`MessagesService.send`**: accept `html?`; SMTP `sendMail({ text, html })`, Resend `{ text, html }`; redact
   secrets in both; store html/templateKey/version. Telegram uses `text`.
4. **Migrate the 13 call sites** to `const t = await templates.render('auth.verify_email', { name, link })` then
   `messages.send({ ...t, to, kind })`. Defaults reproduce today's wording so behaviour is unchanged on day one.
   The `SIGN` constant in lifecycle moves into the layout footer.
5. **Platform admin endpoints** (`platform.controller.ts`, superadmin-only, MFA-gated like the rest, every write audited):
   - `GET  /platform/email-templates` — list: key, name, category, trigger, status (default / customised / draft
     pending), enabled, last edited by/at, sent 30d, failed 30d.
   - `GET  /platform/email-templates/:key` — registry info + draft + published + versions.
   - `PUT  /platform/email-templates/:key/draft` — save draft (validated, not live).
   - `POST /platform/email-templates/:key/preview` — `{subject, html, text}` for draft + sample or custom vars.
   - `POST /platform/email-templates/:key/test` — send rendered draft to the admin's own email (kind `template.test`).
   - `POST /platform/email-templates/:key/publish` — `{note}` → new version, goes live.
   - `POST /platform/email-templates/:key/restore/:version` · `POST /:key/reset` · `PATCH /:key {enabled}`.
   - `GET/PUT /platform/email-layout` (+ preview, + logo upload via existing media upload path).
6. **Safety**: publish rejected if a required var is missing (e.g. no `{{link}}` in auth/invite/approval emails) or
   output > 100 KB (Gmail clipping). Render failure at send time → fall back to code default, log, raise
   `alert.email_template_failed`.

## 6. Super admin UI (`apps/web/app/admin/emails`)

Add **"Email templates"** (icon `mail`) to `NAV` in `apps/web/app/admin/layout.tsx`, between Support and Audit log.

**List page `/admin/emails`** — same table component as Runs/Users:
grouped by category; columns Name + trigger, Status badge (Default / Customised v3 / Draft pending), Enabled toggle,
Sent (30d), Failure rate, Last edited. Top tab **Brand & layout**. Row click → editor.

**Editor `/admin/emails/[key]`** — two panes:
- *Left:* subject + preheader inputs (with variable chips that insert `{{var}}`), block list (add / reorder by
  drag / edit / delete / duplicate), each block with its own small form; conditional + loop blocks show which var
  drives them. Validation messages inline.
- *Right:* live preview iframe (sandboxed, `srcdoc`) with Desktop / Mobile / Dark toggles and an **HTML ↔ Plain
  text** tab; sample-data panel to edit the variable values used for preview.
- *Header actions:* Save draft · Send test to me · Publish (asks for a note) · ⋯ (Version history drawer with diff
  + restore, Reset to default, Disable).
- Unsaved-change guard; draft auto-save every 10s.

**Brand & layout page** — logo, colours, footer, address, support link, with preview rendered through a sample
template.

**Outbox upgrade** — Admin → Ops messages and workspace Ops → Messages show a "View email" drawer rendering the
stored HTML in a sandboxed iframe, plus template key/version.

Must match the prototype's polish (memory: UI must beat the prototype): same tokens, empty states, skeletons,
keyboard reorder for blocks.

## 7. Delivery phases

| Phase | Scope | Est. |
|---|---|---|
| **1. Real HTML emails** | Registry, renderer (MJML), layout defaults, `MessagesService` html+text, migrate all 13 call sites, outbox html column, snapshot tests | 3–4 d |
| **2. DB-backed templates + API** | Migration 0034, `EmailTemplatesService` DB path, versions, all `/platform/email-templates` endpoints, audit, fallback + alert | 2–3 d |
| **3. Admin UI** | Nav item, list, editor with live preview, test send, history/restore, brand & layout page, outbox "View email" | 4–5 d |
| **4. Later** | Per-workspace branding on client-facing approval emails (Brand Kit logo/colour), locales, custom HTML block | — |

Phase 1 ships value alone (branded emails) even if 2–3 slip.

## 8. Testing

- Unit: variable substitution + escaping (XSS payloads in names/messages), conditional/loop, required-var
  validation, url-var allow-list, text rendering.
- Snapshot: rendered HTML + text for every key with sample data (catches accidental layout changes).
- Integration: each call site produces the right template key and the secret is redacted from stored html *and* text.
- API: non-superadmin gets 403; publish/restore write audit rows; fallback on corrupt template.
- E2E (Playwright): edit a block → preview updates → publish → trigger forgot-password → outbox shows new HTML.
- Manual: send test emails to Gmail, Outlook (web + desktop), Apple Mail, iOS; check dark mode. Optional Litmus run.

## 9. Risks

| Risk | Mitigation |
|---|---|
| Admin breaks the sign-in / reset email | Required-var validation; code-default fallback; auth templates cannot be disabled |
| XSS / phishing via admin-edited content | Blocks only, everything escaped, url vars restricted, sandboxed preview iframe, audit log |
| Outlook rendering | MJML; manual client matrix before Phase 1 ships |
| Secrets leaking into stored HTML | Redaction applied to html and text using registry `secretVars`; test asserts it |
| Migration-number clash with parallel session | Agree `0034` before creating it |
| Gmail clipping > 102 KB | Size check on publish; no embedded base64 images |

## 10. Open questions

1. MJML (extra dep, best compatibility) vs hand-written tables (no dep)? — recommend MJML.
2. Should workspace owners (not just super admins) be able to brand client-facing approval emails? (Phase 4.)
3. Do lifecycle emails need a real unsubscribe link / preference centre now, or keep the "why you got this" line?
