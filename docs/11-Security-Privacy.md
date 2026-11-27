# 11 · Security, Privacy and Threat Model

| Field | Value |
|---|---|
| Product | CreatorFlow AI |
| Document | Security architecture, threat model, privacy |
| Version | 1.0 |
| Date | 2026-11-25 |
| Status | Baseline |
| Owner | Tech Lead (security owner) |
| Related | [04-NFRD](04-NFRD.md) §5–6 · [07-Technical-Design](07-Technical-Design.md) · [15-Operations-Runbook](15-Operations-Runbook.md) |

---

## 1. Assets to protect

| Asset | Why it matters |
|---|---|
| Client social accounts (OAuth tokens) | Abuse could post to a client's audience, causing brand damage |
| AI provider API keys | Abuse could run up bills |
| Unreleased client content | Confidentiality |
| Approval decisions | Publishing must match exactly what the client approved |
| Budget controls | Prevent unbounded spending |
| User accounts | Access to everything above |

## 2. Roles and permissions (RBAC)

Two independent kinds of role (ADR-010):
- **Workspace roles**, per membership, ranked **Owner > Admin > Editor**. A route open to admins also admits owners.
- **Platform roles**, per user: **none**, **support** (PSU) or **super admin** (PSA). These are CreatorFlow staff. A platform role grants nothing inside a workspace, except through the read-only support view.

| Capability | Owner | Admin | Editor | Client reviewer (link) | Platform support | Platform super admin |
|---|---|---|---|---|---|---|
| View dashboard, runs, projects | ✅ | ✅ | ✅ | ❌ | Support view only (read) | Support view only (read) |
| Start / control runs (verified email) | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| Edit scripts, scenes, Motion | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| QC override | ✅ | ✅ | ✅ (audited) | ❌ | ❌ | ❌ |
| Send for review / revoke link | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| View the review portal for one version | ✅ | ✅ | ✅ | ✅ (that version only) | ❌ | ❌ |
| Comment / approve / request changes | — | — | Comment only | ✅ | ❌ | ❌ |
| Create posts / schedule | ✅ | ✅ | ✅ (approved versions only) | ❌ | ❌ | ❌ |
| Connect / disconnect social accounts (verified email) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Manage AI keys, routes, prices | ✅ | ✅ | ❌ (read status only) | ❌ | ❌ | ❌ |
| Budgets | ✅ | ✅ | View | ❌ | ❌ | ❌ |
| Team: invite (verified email), roles, deactivate | ✅ | ✅ (not owners) | ❌ | ❌ | ❌ | ❌ |
| Transfer ownership | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Billing, plans, invoices; launch checklist | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Workspace ops page, audit log (own workspace) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Admin Panel reads across tenants (overview, workspaces, users, runs, usage, billing, audit, system alerts) | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ |
| Support view (read-only, 30 min, reason, audited in the tenant) | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ |
| Manage tenants (create, plan, limits, suspend, delete) and users (ban, reset, roles) | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |
| Backups and restore drills | ❌ | ❌ | ❌ | ❌ | Read | Read + run |
| Bull Board (queues) | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |

**Enforcement:**
- One global guard checks every route, deny by default. It checks, in order:
  - public routes;
  - the session;
  - the CSRF token on writes;
  - read-only (`READ_ONLY`);
  - platform role, IP allowlist and TOTP freshness;
  - workspace present (`NO_WORKSPACE`) and active (`WORKSPACE_SUSPENDED`);
  - role rank;
  - verified email (`EMAIL_UNVERIFIED`).
- **Support view:** the admin keeps their own identity, the session is read-only, and it lasts 30 minutes without sliding. Only GET requests are allowed, plus logout and "end support view". Platform routes are refused inside it. Start and end are written to the tenant's audit log.
- **Platform two-factor:** TOTP (RFC 6238, ±1 step). It is required in production; each session must re-enter a code every 12 h. The secret is AES-GCM encrypted. A super admin can reset another admin's TOTP, never their own. Optional `PLATFORM_ADMIN_IPS` allowlist.
- NestJS guards check every route.
- Repositories always filter by `workspace_id`.
- Review tokens carry `{approvalId, mediaVersionId, exp}`, are HMAC-signed, and are stored only as a hash.

## 3. Threat model (STRIDE) for the key flows

### 3.1 Login and session

| Threat | Mitigation |
|---|---|
| **S**poofing: credential stuffing | Argon2id hashes; lockout after 5 failures; rate limit per IP; optional TOTP 2FA for ADM (later) |
| **T**ampering: CSRF on mutating requests | `SameSite=Lax` cookies + CSRF token header |
| **I**nformation disclosure: session theft | `HttpOnly` + `Secure` cookies; session rotation on login; 7-day idle expiry |
| **E**levation: editor reaching admin endpoints | Server-side role guards; tests for every ADM route (TC-SEC-01) |

### 3.2 Client review link

| Threat | Mitigation |
|---|---|
| Link forwarded to the wrong person | Expiring and revocable; scoped to one version; shows the client name; every decision is audited with its IP |
| Link used to reach other projects | Token is bound to `approvalId` and `mediaVersionId`; the API checks the scope on every call |
| Brute-forcing tokens | 256-bit random tokens; rate limit of 60/min |

### 3.3 Publishing

| Threat | Mitigation |
|---|---|
| Publishing an unapproved or altered video | Approval bound to the SHA-256; the hash is re-checked right before upload; `APPROVAL_REQUIRED` otherwise |
| Duplicate posts | Idempotency key + intent→confirm + unique constraint ([07-Technical-Design](07-Technical-Design.md) §7.3) |
| Token leakage | Tokens encrypted (AES-256-GCM, envelope key); decrypted only inside the publish worker; never logged |
| Over-broad scopes | Request only the publish and insights scopes needed per platform |

### 3.4 AI gateway and cost

| Threat | Mitigation |
|---|---|
| Stolen API key used elsewhere | Keys never leave the backend; masked in the UI; rotate via AI Model Settings; provider-side spend limits where offered |
| Runaway loops or regenerations | Budget reservations, hard cap, per-run cap, loop guards |
| Prompt injection from researched content | Content passed as delimited data; models have no tools that can publish, spend or call our APIs; outputs schema-validated |
| Data leakage to free tiers | "No free tiers" project flag; free tiers documented as possibly logging prompts |

### 3.5 Motion HTML (untrusted code written by the model)

| Threat | Mitigation |
|---|---|
| Script stealing app cookies or tokens in preview | Preview served from a **separate origin** in `<iframe sandbox="allow-scripts">` (no `allow-same-origin`); strict CSP: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:` |
| Data exfiltration during render | Playwright blocks every non-`data:`/`blob:` request; render container has no outbound network |
| Denial of service (infinite loop, memory bomb) | Per-scene render timeout of 5 min; container CPU and memory limits; the Chromium process group is killed on timeout |
| Malicious content in the output video | Text limited to the provided script; QC banned-word check; human approval gate |

### 3.6 Infrastructure

| Threat | Mitigation |
|---|---|
| Exposed Postgres, Redis or MinIO | Bound to a private network only; strong passwords; TLS when hosted; no public ports |
| Bull Board exposure | Platform super admins only |
| Supply-chain vulnerabilities | Lockfile, Dependabot / `npm audit` in CI, pinned base images, minimal images |
| Laptop compromise or theft | Full-disk encryption (BitLocker); OS login; the laptop worker token can be revoked; backups are off-site |

### 3.7 Multi-tenant SaaS (ADR-010, ADR-011)

| Threat | Mitigation |
|---|---|
| Cross-tenant data access | Every query scopes by `workspace_id`, and cross-workspace IDs return 404. Switching rotates the CSRF token. Machine-wide data (backups, system alerts, queues) is platform-only |
| Sign-up abuse and spam workspaces | Per-IP rate limits on sign-up, verify, reset, invite accept and TOTP. Unverified accounts cannot start runs, connect accounts or invite. Super admins can suspend or ban |
| Account enumeration | "Forgot password" answers the same for every email. Login errors are generic, with lockout after 5 failures |
| Stolen verify, reset or invite link | 256-bit tokens, stored only as SHA-256. Single use with an atomic claim; short TTLs (48 h / 1 h / 72 h); a new link replaces the old one. A reset signs out every device |
| Privilege escalation inside a workspace | Admins cannot change owners. Ownership moves only by transfer. Invites grant admin or editor only. At least one owner always remains |
| Abuse of staff access | Read-only, time-boxed, audited support view visible to the customer. TOTP and an optional IP allowlist for the panel. Platform roles are separate from workspace roles. At least one super admin always remains |
| Noisy neighbour / one tenant starving others | Plan run caps (`maxConcurrentRuns`) on the shared queues; soft plan limits (402) |
| Unpaid usage | Soft block at plan limits; past due for 7 days blocks new runs; suspension stops publishing and renewals |

## 4. Secrets management

| Secret | Storage | Rotation |
|---|---|---|
| `MASTER_KEY` (data encryption key) | Env var / OS secret store (laptop); KMS or secret manager (hosted) | Yearly, or on suspicion; re-encrypt job |
| Provider API keys | `provider_configs.secret_enc` | On staff change or suspicion |
| OAuth tokens | `social_accounts.*_enc` | Refreshed automatically; revoked on disconnect |
| DB / Redis passwords | `.env` (not in git), secret manager when hosted | Quarterly |
| Laptop worker token | Hashed in DB | Revoke and reissue on device change |

**Log redaction:** Pino `redact` covers `authorization`, `cookie`, `*.token`, `*.apiKey`, `*_enc` and `password`.

## 5. Privacy

- **Data stored:** team members (name, email); client contacts; content and media; social account identifiers and tokens; aggregated post metrics.
- **No end-viewer personal data** is stored. Analytics are aggregates.
- **Lawful basis:** contract with each client. A data-processing addendum is offered to clients.
- **Retention:** see [08-Data-Model](08-Data-Model.md) §4.
- **Offboarding:** export (zip of renders, scripts, comments) and deletion within 30 days. The deletion is logged.
- **Regulation:** India's DPDP Act, and GDPR principles for any EU personal data, such as client contact details.
- **Third parties:** AI providers and social platforms process content under their own terms. These are listed in the client agreement.

## 6. Audit

The following are written to `audit_logs`, which is append-only (the DB role cannot `UPDATE` or `DELETE` it):
- logins and failed logins;
- role and team changes;
- key changes;
- route and budget changes;
- QC overrides;
- review link creation and revocation;
- approval decisions;
- post creation and publishing;
- account connect and disconnect;
- data exports and deletions;
- sign-up, verification, password reset, invites (create, resend, revoke, accept), ownership transfer, workspace switch and creation;
- billing: checkout, card update, plan change, cancel, resume;
- launch sign-offs, the go-live decision and UAT feedback;
- platform: tenant create, change, suspend, reactivate, delete; user ban, unban and sign-out; resets; platform roles; TOTP set-up, failures and resets; support view start and end (written into the tenant's own log too).

## 7. Security testing

| Test | When |
|---|---|
| RBAC test suite (every route × role) | Every CI run |
| Dependency scan | Every CI run |
| Prompt-injection test set (research text with hidden instructions) | Every release |
| Motion sandbox tests (network attempt, cookie access, infinite loop) | Every release |
| OWASP Top 10 self-review + ZAP baseline scan | Before Beta and GA |
| Restore-from-backup drill | Monthly |
