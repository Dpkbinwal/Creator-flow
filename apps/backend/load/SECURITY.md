# Phase 9 security checks (2026-11-26)

Scope: dependency audit (NFR-SEC-06), API security headers, session cookie flags, login and review-portal rate limits, CSRF, data exposure of the public review/simulated pages, and secrets in logs (TC-SEC-02). All runtime checks ran against the **built API** (`node dist/main.js`) started by the scripts below, on the load-test data in `creatorflow_chaos`. Nothing touched the dev database or the shared containers.

Scripts (from `apps/backend`): `node load/security-check.mjs` (→ `load/logs/security.json`), `node load/scan-secrets.mjs [files]`, `pnpm audit --prod`.

## Summary

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | `next@15.1.3` (apps/web): **5 critical** advisories, including RCE in the React flight protocol (GHSA-9qr9-h5gf-34mp), middleware authorization bypass (GHSA-f82v-jwr5-mffw) and *unauthenticated RCE on Windows-hosted servers* (GHSA-p293-qw3h-jr36), plus 12 high | **Critical** | **Fixed** (2026-11-27): `next@15.5.29`, `react`/`react-dom@19.0.9`; typecheck, build and browser suites re-run |
| 2 | Other high advisories in production deps: `multer@2.0.2` ×7 and `body-parser@1.20.4` (via `@nestjs/platform-express`), `sharp` 0.33/0.34 (libvips/libheif/librsvg CVEs, via next + transformers/kokoro-js), `postcss@8.4.31` (via next), `zod@3.25.76` (memory exhaustion), `deepmerge-ts`/`effect` (via prisma) | **High** | Open: see the audit section |
| 3 | API sent **no security headers** at all (only `x-request-id`): no CSP, nosniff, frame options or referrer policy | Medium | **Fixed** (trivial): `src/bootstrap.ts` `securityHeaders` |
| 4 | Docker Compose publishes Postgres :5433, Redis :6380 (no password) and RustFS :9000/:9001 on **0.0.0.0**, with default credentials (DB password = the dev default, S3 secret = the compose default) | Medium (laptop) / must-fix before hosting (NFR-SEC-08) | Open: bind `127.0.0.1:` and set `requirepass`. Not changed: it needs the shared containers recreated |
| 5 | Simulated social-account id = `clientId.slice(0, 8)` (the UUIDv7 timestamp prefix): clients created within ~65 s share it, so connecting one takes over the other's account (cross-workspace: "already connected to another workspace") | Medium (integrity, simulation mode) | **Fixed**: the full client id, and a reconnect reuses the existing simulated account |
| 6 | Review portal rate limit is per token only: 70 requests with random tokens from one IP → 70 × 401, never 429 (each one is a Redis INCR plus a DB lookup) | Low (256-bit tokens: no brute force; DoS/noise only) | **Fixed**: an IP with `REVIEW_BAD_TOKENS_PER_MIN` (20) invalid tokens in a minute gets 429 before any lookup (phase9 test) |
| 7 | `429 RATE_LIMITED` (login, review) has no `Retry-After` header | Low | **Fixed**: every 429 carries `Retry-After: 60` |
| 8 | Authenticated JSON and the review payload (signed media URLs, 1 h) have no `Cache-Control: no-store` | Low | **Fixed**: `Cache-Control: no-store` on every API response |
| 9 | Bull Board (`/api/v1/admin/queues`, admins only) still sends `X-Powered-By: Express`: its sub-app sets it | Low | **Fixed**: `x-powered-by` disabled on the Bull Board sub-app (phase9 test) |
| 10 | The request log records OAuth callback URLs with their `state` + `code` query (one-time, already consumed values) | Low | **Fixed**: the log keeps the path, the query is `[redacted]` |
| 11 | `PUBLISH_SIMULATE` defaults to `true` even with `NODE_ENV=production`, so the public `/sim-platform/*` and `/social-accounts/sim-consent/*` pages exist in production | Low | **Fixed**: unset means on except `NODE_ENV=production` |
| 12 | Login limiter keys on `req.ip` with `trust proxy = loopback`. Directly against the API, `X-Forwarded-For` from loopback is trusted (expected). Through the Next.js proxy the real client IP must be the right-most XFF entry | Info (to verify) | Verify with the web server up: Next's proxy should append, not pass through, the client's XFF |

Everything else checked **passed**. Details below.

## 1. Dependency audit: `pnpm audit --prod` (NFR-SEC-06: FAIL)

80 advisories: **5 critical, 31 high**, 38 moderate, 6 low.

| Severity | Package@installed | Fixed in | Advisory | Reached via |
|---|---|---|---|---|
| critical | next@15.1.3 | ≥15.1.9 | RCE in React flight protocol (GHSA-9qr9-h5gf-34mp) | apps/web |
| critical | next@15.1.3 | ≥15.2.3 | Authorization bypass in middleware (GHSA-f82v-jwr5-mffw) | apps/web |
| critical | next@15.1.3 | ≥15.5.24 | Unauthenticated RCE on Windows-hosted servers (GHSA-p293-qw3h-jr36) | apps/web |
| critical | next@15.1.3 | ≥15.5.24 / ≥15.5.28 | Unauthenticated RCE in Image Optimization API (GHSA-2xp9-vwfh-vxw4, GHSA-2464-fhr4-w9xw) | apps/web |
| high ×12 | next@15.1.3 | ≥15.5.28 covers all | DoS (cache poisoning, Server Components, Server Actions, connection exhaustion), SSRF (Server Actions on custom servers, rewrites, WebSocket), middleware/proxy bypass | apps/web |
| high ×7 | multer@2.0.2 | ≥2.5.0 | DoS via multipart parsing (GHSA-xf7r…, -v52c…, -5528…, -72gw…, -wc9g…, -535w…, -q7qp…) | @nestjs/platform-express 10.4.22 |
| high | body-parser@1.20.4 | ≥1.20.9 | DoS via trailing bytes after compressed body (GHSA-27r3-jxmh-p828) | @nestjs/platform-express → express 4.22.1 |
| high ×3 | sharp@0.33.5 / 0.34.5 | ≥0.35.5 | libvips / libheif / librsvg CVEs | next (web); @huggingface/transformers, kokoro-js (backend) |
| high ×2 | postcss@8.4.31 | ≥8.5.18 | file read / path traversal via source maps | next (build time) |
| high | zod@3.25.76 | ≥4.6.6 | memory exhaustion validating oversized constrained collections (GHSA-mrhx-c7xc-m3w5) | @cf/shared, backend, web |
| high | deepmerge-ts@7.1.5, effect@3.21.0 | ≥8.0.0 / ≥3.22.1 | stack exhaustion / ReDoS | prisma, @prisma/client (CLI/config tooling) |

Assessment:
- **next** is the real exposure. It is the internet-facing server, and this laptop *is* a Windows host (GHSA-p293). Upgrading to the latest 15.5.x clears all 5 criticals and 12 highs. This is apps/web; it was not touched here.
- **multer / body-parser** come in via Nest 10. The API uses no multer interceptors (uploads are streamed raw), so multer is mostly dormant. body-parser parses every JSON body. Fix: update `@nestjs/platform-express` / `express` (or add pnpm `overrides` for body-parser ≥1.20.9 and multer ≥2.5.0).
- **zod**: the fixed version is a major (v4) upgrade. Meanwhile, bodies are capped by body-parser's default 100 kB, which limits the attack. Schemas with large `.array()` bounds are the ones to review.
- **sharp, postcss, prisma tooling**: they don't process untrusted input at runtime here (sharp only sees our own renders; postcss and prisma run at build time). Update them with their parents.

## 2. Security headers (fixed)

Before: every API response had only `x-request-id`, `Content-Type`, `Date`, `Connection` and `Keep-Alive` (`x-powered-by` was already disabled).

Change (`src/bootstrap.ts`, `securityHeaders` middleware, registered in `configureHttp` so the integration tests see it too):
- every response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`;
- JSON API (everything except the 3 HTML routes): `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
- HTML routes (Bull Board, `/social-accounts/sim-consent/*`, `/sim-platform/*`): `Content-Security-Policy: frame-ancestors 'none'` only, so their inline styles/scripts keep working;
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` only when cookies are Secure (production / `COOKIE_SECURE=true`), i.e. HTTPS deployments (NFR-SEC-01).

Verified after the change: JSON 200 and 401, `/health`, the review API, the sim-platform page (renders, 200) and Bull Board (200 for admin, 401 unauthenticated) all carry the expected set. The production instance adds HSTS. `npx tsc --noEmit` is clean. The Next.js web app sets its own headers for `/review/*` (no-referrer, noindex, no-store); other web pages were not in scope.

## 3. Session cookie

| Mode | `Set-Cookie: cf_session=…` flags |
|---|---|
| development (COOKIE_SECURE unset) | `Max-Age=604800; Path=/; HttpOnly; SameSite=Lax` |
| `NODE_ENV=production` (COOKIE_SECURE unset) | `Max-Age=604800; Path=/; HttpOnly; **Secure**; SameSite=Lax` ✅ |

After `POST /auth/logout` (with CSRF), the old cookie gets `401` (the session is deleted server-side) ✅. No `Access-Control-Allow-Origin` is returned for a foreign `Origin` (same-origin API, no CORS) ✅.

## 4. Rate limits and lockout

| Check | Result |
|---|---|
| Login, 25 bad attempts from one IP (`LOGIN_RATE_LIMIT_PER_MIN=20`) | 20 × 401, then **429** from the 21st ✅ (`{"code":"RATE_LIMITED"}`; no `Retry-After`, see #7) |
| Account lockout: 6 wrong passwords, then the right one | all 401: the correct password is refused while locked ✅ (NFR-SEC-02) |
| Review portal: 65 × `GET /api/v1/review` with one valid token (`REVIEW_RATE_LIMIT_PER_MIN=60`) | 60 × 200, then **429** ✅ |
| Review portal: 70 random 256-bit tokens from one IP | 70 × 401, never 429 (per-token limiter, see #6) |
| Review: no `Authorization` / malformed token | 401 / 401 ✅ |

## 5. CSRF on mutations

| Request (valid session cookie) | Status |
|---|---|
| `POST /clients` without `X-CSRF-Token` | **403** ✅ |
| `POST /clients` with a wrong token | **403** ✅ |
| `PATCH /projects/:id` without the header | **403** ✅ |
| `DELETE /posts/:id` without the header | **403** ✅ |
| `DELETE /review-links/:id` without the header | **403** ✅ |
| `POST /auth/logout` without the header | **403** ✅ |
| `POST /clients` with the right token | 201 ✅ |

The review portal is intentionally CSRF-free: its only credential is the `Authorization: Review <token>` header, which a browser cannot attach cross-site.

## 6. Public pages: no secrets

- **`GET /api/v1/review`** (token API behind the web `/review/<token>` page): keys are `approvalId, status, workspaceName, clientName, projectTitle, brandColor, version, sha256, videoUrl, posterUrl, durationMs, width, height, captions, platforms, publishAt, dueAt, message, expiresAt, decidedAt, decidedByName, decisionComment, comments, history, newerVersion`. There is no token hash, client email, user id, provider key or internal path. `videoUrl`/`posterUrl` are S3 presigned GET URLs (1 h). They carry `X-Amz-Credential` = the storage *access key id*, which is normal for presigned URLs, but never the secret. Note: the URLs point at `localhost:9000`, so a real client outside the laptop needs `S3_PUBLIC_ENDPOINT`.
- **`GET /api/v1/sim-platform/:platform/:externalId`** (public, simulation only): title, caption, platform post id, account external id and a 1 h presigned video URL. No tokens or keys (scanned).
- **`GET /api/v1/social-accounts`**: no `sim-at-`/`sim-rt-` tokens and no `*TokenEnc` fields in the response ✅ (NFR-SEC-04).
- Bull Board: 401 without a session.

## 7. Secrets in logs (TC-SEC-02): PASS

`node load/scan-secrets.mjs` checks for the literal values of `ENCRYPTION_KEY`, the S3 secret key, the DB password and the seed/harness passwords, plus patterns for `sim-at-…`, `sim-rt-…`, `cf_session=<value>`, `Review <token>`, `"csrfToken":"…"`, `x-csrf-token` values, `Bearer …` and S3 signatures. It prints counts only, never values. It does not flag short values inside identifiers: the dev DB password is also part of the repo path and database names, and those are not leaks.

| Log | Size | Result |
|---|---|---|
| `chaos/logs/processes.log` (api + workers of the Phase 9 chaos run, info level, pino-http on) | 85 KB | clean |
| `chaos/logs/harness-out*.txt`, `smoke-out.txt` | small | clean |
| `load/logs/api.log` (3 seeds incl. 36 simulated OAuth connects, real publishing to simulated platforms, all load runs) | 56 MB, 69,589 lines | clean |
| `load/logs/security-api.log` (logins, lockout, review portal, CSRF probes, production instance) | 174 KB | clean |

Only `load/logs/security.json` matched (S3 signature ×3). That is this script's own output: it stores the review/sim page responses, which contain the presigned URLs by design. pino-http already redacts `cookie`, `authorization`, `x-csrf-token` and `set-cookie`. See #10 for OAuth callback query strings.
