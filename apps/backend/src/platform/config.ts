import * as path from 'path';
import * as dotenv from 'dotenv';
import { z } from 'zod';
import { ROLES } from '@cf/shared';

// Load the monorepo-root .env, then validate. The process refuses to start on bad config.
// Variables already set in the environment (e.g. by tests) win over .env.
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  ROLE: z.enum(ROLES).default('all'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'ENCRYPTION_KEY must be 32 random bytes, base64-encoded'),
  // docs/29 §4.5 keyring: the current key's id is written into every new ciphertext (v2.<id>.…), so keys can rotate.
  ENCRYPTION_KEY_ID: z.string().regex(/^[a-z0-9]{1,16}$/, 'ENCRYPTION_KEY_ID: 1-16 lowercase letters or digits').default('k1'),
  // Retired keys still needed to READ old data until `keys:rotate` re-encrypts it: "id:base64,id:base64".
  ENCRYPTION_KEYS_OLD: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine((v) => v.split(',').every((e) => /^[a-z0-9]{1,16}:/.test(e.trim()) && Buffer.from(e.trim().split(':')[1] ?? '', 'base64').length === 32), 'ENCRYPTION_KEYS_OLD: "id:base64key" entries (32-byte keys), comma separated')
      .optional(),
  ),
  // Backups get their own key (docs/29 §4.5), so one leaked key does not expose both the live data and its backups.
  BACKUP_ENCRYPTION_KEY: z.preprocess(
    emptyToUndefined,
    z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'BACKUP_ENCRYPTION_KEY must be 32 random bytes, base64-encoded').optional(),
  ),
  COOKIE_SECURE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()),
  SESSION_TTL_DAYS: z.coerce.number().positive().default(7),
  // docs/35 B1: the mobile app's access token (bearer) is short-lived; its refresh token rotates on every use.
  MOBILE_ACCESS_TTL_MIN: z.coerce.number().positive().default(60),
  MOBILE_REFRESH_TTL_DAYS: z.coerce.number().positive().default(60),
  LOGIN_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(20),
  LOCKOUT_THRESHOLD: z.coerce.number().int().positive().default(5),
  LOCKOUT_MINUTES: z.coerce.number().positive().default(15),
  SENTRY_DSN: z.preprocess(emptyToUndefined, z.string().url().optional()),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // ---------- orchestration (docs/06 §5–6, docs/07 §3–4, §6) ----------
  QUEUE_PREFIX: z.string().regex(/^[\w-]+$/).default('cf'), // isolates queues/channels per env (tests use their own)
  WORKER_LOCK_MS: z.coerce.number().int().positive().default(60_000),
  WORKER_STALLED_MS: z.coerce.number().int().positive().default(30_000),
  ORCH_CONCURRENCY: z.coerce.number().int().positive().default(10),
  AI_CLOUD_CONCURRENCY: z.coerce.number().int().positive().default(5),
  // docs/29 Stage 2: editor actions that call AI run on a worker's `interactive` lane; the API waits up to this long.
  INTERACTIVE_CONCURRENCY: z.coerce.number().int().positive().default(4),
  INTERACTIVE_TIMEOUT_MS: z.coerce.number().int().positive().default(150_000),
  // docs/29 §4.2: periodic singleton jobs. bullmq = one run per tick across replicas (Job Schedulers on the `system` queue);
  // local = the old per-process timers (single process only).
  SCHEDULER: z.enum(['bullmq', 'local']).default('bullmq'),
  // docs/29 §4.4: Prometheus metrics on their own port (unset = off). Optional bearer token for the scrape.
  METRICS_PORT: z.coerce.number().int().positive().optional(),
  // docs/29 §6.4 outbound webhooks: delivery loop, and (tests / on-prem only) allowing private destination addresses.
  WEBHOOK_TICK_MS: z.coerce.number().int().positive().default(2000),
  WEBHOOK_ALLOW_PRIVATE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()),
  INTEL_ALLOW_PRIVATE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()), // docs/29 §8: tests / on-prem only; sources must be public otherwise
  FACT_CHECK_BLOCK: z.enum(['true', 'false']).default('true'), // docs/29 D4: contradicted claims hold the run at fact_review (false = warn only)
  INTEL_TICK_MS: z.coerce.number().int().positive().default(300_000), // how often workers look for due sources
  METRICS_TOKEN: z.string().min(16).optional(),
  // docs/29 §4.1: comma list of queues this worker serves (orchestration, render, ai-cloud, system). Empty = all.
  WORKER_QUEUES: z.string().regex(/^[a-z,s-]*$/).default(''),
  // Render lane jobs at once per process; the render semaphore (RENDER_CONCURRENCY) still bounds the heavy work.
  RENDER_LANE_CONCURRENCY: z.coerce.number().int().positive().default(4),
  SYSTEM_CONCURRENCY: z.coerce.number().int().positive().default(4),
  RELAY_MS: z.coerce.number().int().positive().default(1_000),
  RECONCILE_MS: z.coerce.number().int().positive().default(60_000),
  RECONCILE_GRACE_MS: z.coerce.number().int().nonnegative().default(10_000),
  BACKOFF_SCALE: z.coerce.number().positive().default(1), // scales the 10s/30s/2m/10m/30m retry schedule
  STEP_TIMEOUT_SCALE: z.coerce.number().positive().default(1), // scales per-step timeouts
  FAKE_SPEED: z.coerce.number().positive().default(1), // multiplier on fake provider durations
  // Client IP (docs/29 B1). Express "trust proxy" value: which hops in front of the API may set X-Forwarded-For.
  // Laptop: the Next dev proxy on loopback. Docker/hosted: web → backend crosses the bridge network, so trust the
  // private ranges too ("loopback, linklocal, uniquelocal"), or every user looks like the web container's IP.
  TRUST_PROXY: z.string().default('loopback'),
  // Optional header set by the edge with the real client IP (e.g. cf-connecting-ip behind Cloudflare). Only read
  // when the request arrives from a trusted proxy, so a client can't forge it.
  CLIENT_IP_HEADER: z.preprocess(emptyToUndefined, z.string().regex(/^[a-z0-9-]+$/i).optional()),
  WEB_ORIGINS: z.string().default('http://localhost:3000'), // allowed Origin for the WebSocket (CSWSH guard)
  WEB_PUBLIC_URL: z.preprocess(emptyToUndefined, z.string().url().optional()), // base URL in client review links; default: first WEB_ORIGINS entry
  REVIEW_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(60), // per review token (docs/09 §6)
  REVIEW_BAD_TOKENS_PER_MIN: z.coerce.number().int().positive().default(20), // invalid review tokens per IP per minute before 429
  PUBLISH_SIMULATE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()), // simulated platforms + OAuth; default on, except NODE_ENV=production
  BILLING_SIMULATE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()), // simulated checkout + test cards; default on, except NODE_ENV=production
  FAIR_DELAY_MS: z.coerce.number().int().positive().default(3_000), // a step over the workspace's concurrent-run cap waits this long
  LIFECYCLE_TICK_MS: z.coerce.number().int().positive().default(3_600_000), // onboarding + lifecycle emails (welcome, nudges, trial, payment, digest)
  // Real payments: Razorpay Payment Links (India). Unset keys = simulated payments (BILLING_SIMULATE).
  RAZORPAY_KEY_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  RAZORPAY_KEY_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  RAZORPAY_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  // No longer used (Plans & pricing Phase 2): each customer is billed in its own currency (INR for India, USD
  // otherwise) at prices set in Admin → Plans & pricing, so nothing is converted. Kept so existing .env files still load.
  RAZORPAY_CURRENCY: z.enum(['INR', 'USD']).default('INR'),
  RAZORPAY_FX_INR_PER_USD: z.coerce.number().positive().optional(),
  RAZORPAY_API_URL: z.string().url().default('https://api.razorpay.com'),
  BILLING_TICK_MS: z.coerce.number().int().positive().default(60_000), // renewals + plan-limit checks
  PUBLISH_TICK_MS: z.coerce.number().int().positive().default(2000), // publish scheduler / claim loop
  PUBLISH_LEASE_MS: z.coerce.number().int().positive().default(120_000), // a crashed worker's post is recovered after this
  PUBLISH_POLL_MS: z.coerce.number().int().positive().default(3000), // wait between platform processing checks
  PUBLISH_BACKOFF_MS: z.coerce.number().int().positive().default(15_000), // base retry delay for transient platform errors
  PUBLISH_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  SCHEDULE_TICK_MS: z.coerce.number().int().positive().default(60_000), // docs/23: posting-schedule planner (create, start, late, auto-approve)
  // Phase 9: alerts, notifications, disk, backups (docs/15)
  EMAIL_FROM: z.string().default('CreatorFlow <alerts@creatorflow.local>'),
  RESEND_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()), // real email via Resend's HTTP API; unset = simulated (recorded in Ops → Messages)
  // Email provider: auto (Resend if its key is set, else SMTP if configured, else simulated) | resend | smtp | simulated.
  EMAIL_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['auto', 'resend', 'smtp', 'simulated']).default('auto')),
  SMTP_HOST: z.preprocess(emptyToUndefined, z.string().optional()), // e.g. smtp.gmail.com
  SMTP_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(465)),
  SMTP_SECURE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()), // default: true on port 465, else STARTTLS
  SMTP_USER: z.preprocess(emptyToUndefined, z.string().optional()),
  SMTP_PASS: z.preprocess(emptyToUndefined, z.string().optional()), // Gmail: a 16-character App Password, not the account password
  META_APP_SECRET: z.preprocess(emptyToUndefined, z.string().optional()), // verifies Meta's data deletion callback; unset + simulation = sim secret
  ANTHROPIC_BASE_URL: z.preprocess(emptyToUndefined, z.string().url().optional()), // a proxy / gateway in front of the Claude API (tests point it at a local fake)
  // G1 live adapters (docs/22). Base URLs are overridable for a proxy; model names change faster than code, so they are config.
  GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com'),
  GEMINI_TTS_MODEL: z.string().default('gemini-2.5-flash-preview-tts'),
  GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  CLOUDFLARE_BASE_URL: z.string().url().default('https://api.cloudflare.com/client/v4'),
  // docs/29 §7 V5: a ComfyUI server (this machine or a GPU box). Set = the comfyui-* image provider is a real engine.
  COMFYUI_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  // G2: Premium video (image-to-video, so the scene's still is the first frame) and stock footage.
  REPLICATE_BASE_URL: z.string().url().default('https://api.replicate.com/v1'),
  REPLICATE_VIDEO_MODEL: z.string().default('wan-video/wan-2.1-i2v-480p'),
  // docs/34: fal.ai queue API (style keyframes + image-to-video). FAL_KEY is the PLATFORM's key: credit-billed style
  // tiers run on it when the workspace has no fal key of its own (Enterprise BYOK stores one per workspace).
  FAL_QUEUE_URL: z.string().url().default('https://queue.fal.run'),
  FAL_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  PEXELS_BASE_URL: z.string().url().default('https://api.pexels.com'),
  PIXABAY_BASE_URL: z.string().url().default('https://pixabay.com/api'),
  // In-app assistant (Phase F5). The PLATFORM pays: this key is CreatorFlow's own, never a workspace's. Unset = the
  // built-in troubleshooter answers (no AI cost). ASSISTANT_MODEL must be a Claude model id.
  ASSISTANT_ANTHROPIC_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  ASSISTANT_MODEL: z.string().default('claude-haiku-5-5'),
  TELEGRAM_BOT_TOKEN: z.preprocess(emptyToUndefined, z.string().optional()), // real Telegram alerts; unset = simulated
  ALERT_SCAN_MS: z.coerce.number().int().positive().default(60_000), // alert rules evaluation
  ALERT_DELIVER_MS: z.coerce.number().int().positive().default(15_000), // email / Telegram delivery of new alerts
  QUEUE_BACKLOG_MIN: z.coerce.number().int().positive().default(15),
  CIRCUIT_ALERT_MIN: z.coerce.number().int().positive().default(5),
  DISK_MIN_FREE_PCT: z.coerce.number().min(0).max(100).default(5), // below this, new renders are refused and temp files purged (CH-13)
  DISK_ALERT_PCT: z.coerce.number().min(0).max(100).default(10),
  DISK_FREE_OVERRIDE_PCT: z.preprocess(emptyToUndefined, z.coerce.number().min(0).max(100).optional()), // chaos tests only: pretend the disk is this full
  BACKUP_BUCKET: z.string().default('backups'),
  BACKUP_HOUR: z.coerce.number().int().min(0).max(23).default(2), // nightly, local time
  BACKUP_PG_MODE: z.enum(['docker', 'local']).default('docker'), // run pg_dump/pg_restore inside the Postgres container, or from PATH
  BACKUP_DOCKER_CONTAINER: z.string().default('creatorflow-app-postgres-1'),
  BACKUP_TICK_MS: z.coerce.number().int().positive().default(600_000),
  APPROVAL_REMINDER_TICK_MS: z.coerce.number().int().positive().default(3_600_000), // FR-APR-07 reminder check
  DB_POOL_SIZE: z.coerce.number().int().min(2).max(100).default(20), // Prisma connection pool
  // docs/29 §4.3 growth stage: a read replica for analytics, dashboards and admin reports (unset = the primary).
  DATABASE_READ_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),
  DB_READ_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  REPLICA_MAX_LAG_S: z.coerce.number().min(0).default(30), // further behind than this: report reads go to the primary
  ANALYTICS_TICK_MS: z.coerce.number().int().positive().default(600_000), // how often the daily-pull catch-up runs
  LEARNING_TICK_MS: z.coerce.number().int().positive().default(21_600_000), // docs/29 §9: freeze outcomes + rebuild playbooks (6 h)
  STYLE_TICK_MS: z.coerce.number().int().positive().default(3000), // docs/27: style-reference analysis claim loop
  ALLOW_INTERNAL_APPROVAL: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()),
  // AI gateway (Phase 3). Simulation: every provider is simulated and a provider without a stored key uses an
  // automatic dummy key. Set AI_SIMULATE=false once real keys and live adapters are in place.
  AI_SIMULATE: z.enum(['true', 'false']).default('true'),
  LOCAL_GPU: z.enum(['true', 'false']).default('false'), // S1: this laptop has no NVIDIA GPU
  // Claude Code on this laptop (AI models → Claude Code). Unset = find the installed `claude` CLI. Tests point it at a
  // fake script (.mjs/.js, run with node) and the engine refuses anything else under NODE_ENV=test.
  CLAUDE_CODE_BIN: z.preprocess(emptyToUndefined, z.string().optional()),
  CLAUDE_CODE_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(3), // CLI calls at once in this process
  CLAUDE_CODE_TIMEOUT_MS: z.coerce.number().int().positive().default(170_000),
  BREAKER_THRESHOLD: z.coerce.number().int().positive().default(5), // failures …
  BREAKER_WINDOW_MS: z.coerce.number().int().positive().default(120_000), // … within this window open the circuit
  BREAKER_COOLDOWN_MS: z.coerce.number().int().positive().default(60_000), // then one probe is allowed (half-open)
  BREAKER_GLOBAL_WORKSPACES: z.coerce.number().int().positive().default(3), // docs/29 §5.3: this many workspaces failing on one provider in the window = a vendor outage, tripped once for everyone
  HOLD_TTL_MS: z.coerce.number().int().positive().default(3_600_000), // a budget hold older than this, with nothing running, is released

  // ---------- media storage (Phase 4; docs/07, docs/08 media_assets, docs/11 signed URLs) ----------
  // S3-compatible object storage (RustFS locally, Cloudflare R2 later). Defaults match docker-compose.yml.
  S3_ENDPOINT: z.string().url().default('http://localhost:9000'),
  S3_PUBLIC_ENDPOINT: z.preprocess(emptyToUndefined, z.string().url().optional()), // host the browser uses, if different
  // FR-MOT-04: where Motion previews (AI-written HTML) load from. It must be its own host, never the app's: a storage
  // hostname of its own (e.g. preview.example.com → storage behind the tunnel). Default: S3_PUBLIC_ENDPOINT, else S3_ENDPOINT.
  MOTION_PREVIEW_ORIGIN: z.preprocess(emptyToUndefined, z.string().url().optional()),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1).default('creatorflow'),
  S3_SECRET_KEY: z.string().min(1).default('creatorflow-secret'),
  S3_BUCKET: z.string().min(3).default('media'),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true'), // RustFS/MinIO need path-style addressing
  MEDIA_URL_TTL_S: z.coerce.number().int().positive().max(3600).default(300), // signed URL lifetime (docs/11)
  // ---------- local voice engines (Phase 4; spike S6) ----------
  LOCAL_VOICE: z.enum(['real', 'sim']).default('real'), // real = Kokoro TTS + Whisper timings on CPU; sim = instant tones
  // docs/29 §7 V13: voice worker threads per process (each loads its own models, ~0.5 GB), and how many voice-overs
  // may wait for one before the router tries the route's cloud voice (e.g. Gemini TTS) first. 0 = never.
  VOICE_WORKERS: z.coerce.number().int().positive().max(8).default(1),
  VOICE_BACKLOG_MAX: z.coerce.number().int().nonnegative().default(3),
  HF_CACHE_DIR: z.preprocess(emptyToUndefined, z.string().optional()), // model cache; default <repo>/.cache/hf

  // ---------- render engine (Phase 5; docs/07 §8–9, spike S2) ----------
  RENDER_WORK_DIR: z.preprocess(emptyToUndefined, z.string().optional()), // temp files + motion checkpoints; default <repo>/.cache/render
  RENDER_CONCURRENCY: z.coerce.number().int().positive().default(2), // heavy jobs (Chromium renders, FFmpeg encodes) at once
  RENDER_MOTION_PAGES: z.coerce.number().int().positive().max(8).default(3), // parallel Chromium pages inside one Motion render
  MOTION_VALIDATE_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000), // contract check, incl. infinite-loop kill
  MOTION_RENDER_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000), // per-scene render (docs/07 §8.4: 5 min)
  // docs/29 §7 V2: Motion checkpoints in object storage, and segments spread over render workers as `motion.help`
  // jobs on the render lane. Off: one process renders the scene with checkpoints on its own disk (laptop install).
  MOTION_SEGMENT_JOBS: z.enum(['true', 'false']).default('false'),
  MOTION_HELPERS: z.coerce.number().int().nonnegative().max(16).default(2), // helper jobs per scene (at most segments − 1)
  RENDER_CHECKPOINT_TTL_H: z.coerce.number().positive().default(24), // abandoned Motion checkpoints older than this are swept
  // docs/29 §7 V1: each render process sweeps its own work dir on a timer (a render box has its own disk, so the
  // cluster-wide retention job never sees it); temp dirs no job of this process holds are removed past RENDER_TEMP_TTL_MIN.
  RENDER_SWEEP_MS: z.coerce.number().int().nonnegative().default(15 * 60_000), // 0 = startup only
  RENDER_TEMP_TTL_MIN: z.coerce.number().positive().default(120),
  // docs/29 §7 V12: final encodes on an NVIDIA (nvenc) or Intel (qsv) GPU, falling back to libx264. Off by default:
  // hardware encodes are not bit-for-bit repeatable.
  RENDER_HW_ENCODER: z.enum(['none', 'nvenc', 'qsv']).default('none'),
  RENDER_BROWSER_RECYCLE_AFTER: z.coerce.number().int().nonnegative().default(200), // pages per Chromium before a fresh one (0 = never)
  RENDER_WIDTH: z.coerce.number().int().positive().default(1080), // output format used by the pipeline (tests shrink it)
  RENDER_HEIGHT: z.coerce.number().int().positive().default(1920),
  RENDER_FPS: z.coerce.number().int().positive().default(30),
  RENDER_TIMEOUT_FLOOR_MS: z.coerce.number().int().nonnegative().default(0), // minimum watchdog for render-heavy steps
  // Real YouTube publishing (Google OAuth client with the YouTube Data API v3 enabled). Unset = YouTube stays simulated.
  YOUTUBE_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  YOUTUBE_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  // Uploads per day the Google project's quota allows (10,000 units / 1,600 per upload = 6 by default; raise after a quota increase).
  // FR-RES-01: a YouTube Data API key (an API key, not OAuth) for live trend signals in research; unset = no live signals.
  YOUTUBE_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  YOUTUBE_DATA_BASE_URL: z.string().url().default('https://www.googleapis.com/youtube/v3'),
  YOUTUBE_DAILY_UPLOADS: z.coerce.number().int().positive().default(6),
  // G4 (docs/22): real Instagram and Facebook Page publishing through one Meta app (Facebook Login, META_APP_ID +
  // META_APP_SECRET); Threads has its own app id/secret in the same Meta app. Each platform goes live only when its
  // credentials are set.
  META_APP_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v21.0'),
  META_GRAPH_BASE: z.string().url().default('https://graph.facebook.com'),
  META_FB_DAILY_REELS: z.coerce.number().int().positive().default(30), // Page Reels per 24 h (Meta has no API to read it)
  THREADS_APP_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  THREADS_APP_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  THREADS_GRAPH_BASE: z.string().url().default('https://graph.threads.net'),
  THREADS_VIDEO_URL_TTL_S: z.coerce.number().int().positive().default(3600), // how long Threads may take to fetch the file
  // Retention (ADR-010): deleted workspaces are purged after this many days; the purge check runs this often.
  WORKSPACE_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  PURGE_TICK_MS: z.coerce.number().int().positive().default(6 * 3_600_000),
  // G5 (NFR-PRV-04): client offboarding exports run on this tick; the data must be gone within OFFBOARDING_DAYS of the request.
  OFFBOARDING_TICK_MS: z.coerce.number().int().positive().default(30_000),
  OFFBOARDING_DAYS: z.coerce.number().int().min(1).max(30).default(30),
  // G5 (NFR-PRV-03): retention periods and how often the retention pass runs (worker processes).
  RETENTION_TICK_MS: z.coerce.number().int().positive().default(6 * 3_600_000),
  RETENTION_TEMP_HOURS: z.coerce.number().positive().default(24),
  RETENTION_FAILED_DAYS: z.coerce.number().int().min(1).default(30),
  RETENTION_EXPORT_DAYS: z.coerce.number().int().min(1).default(30),
  RETENTION_AUDIT_DAYS: z.coerce.number().int().min(730).default(730), // never shorter than 2 years (the trigger enforces it too)
  // docs/29 §4.3 pruning of operational tables (ops/internal/prune.service.ts)
  PRUNE_TICK_MS: z.coerce.number().int().positive().default(3_600_000),
  PRUNE_OUTBOX_DAYS: z.coerce.number().int().min(1).default(1),
  PRUNE_STEP_EVENTS_DAYS: z.coerce.number().int().min(30).default(180),
  PRUNE_MESSAGES_DAYS: z.coerce.number().int().min(30).default(365),
  PRUNE_SIM_POSTS_DAYS: z.coerce.number().int().min(31).default(60),
  // Admin Panel (ADR-010): TOTP for platform admins (default: required in production, optional elsewhere) and an
  // optional comma-separated IP allowlist for /platform routes.
  PLATFORM_TOTP: z.preprocess(emptyToUndefined, z.enum(['required', 'optional']).optional()),
  PLATFORM_ADMIN_IPS: z.preprocess(emptyToUndefined, z.string().optional()),
  // System alerts (disk, backups, queues; no workspace) go to the platform operator only (docs/29 B2). Default: every
  // active platform staff user's email. Optional Telegram chat for the operator.
  PLATFORM_ALERT_EMAILS: z.preprocess(emptyToUndefined, z.string().optional()),
  PLATFORM_ALERT_TELEGRAM_CHAT: z.preprocess(emptyToUndefined, z.string().optional()),
  CHAOS_FREEZE_FILE: z.preprocess(emptyToUndefined, z.string().optional()), // chaos harness only (CH-03): see platform/chaos.ts
});

// A blank line in .env (`KEY=` or `KEY=   # comment`) means "not set": it falls back to the default instead of
// failing validation (e.g. a blank RAZORPAY_FX_INR_PER_USD used to stop the backend from starting).
export const config = schema.parse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v === undefined || v.trim() !== '')));
export type Config = typeof config;

/** Secure cookies need HTTPS; default on in production, overridable for local dev. */
export const cookieSecure = config.COOKIE_SECURE ? config.COOKIE_SECURE === 'true' : config.NODE_ENV === 'production';

/** Interim admin "approve" at the client-approval gate until the review portal (Phase 6). Off in production by default. */
export const internalApprovalAllowed = config.ALLOW_INTERNAL_APPROVAL ? config.ALLOW_INTERNAL_APPROVAL === 'true' : config.NODE_ENV !== 'production';

export const aiSimulation = config.AI_SIMULATE === 'true';
export const localGpu = config.LOCAL_GPU === 'true';
export const runsApi =config.ROLE === 'api' || config.ROLE === 'all';
export const runsWorker = config.ROLE === 'worker' || config.ROLE === 'all';
const servedQueues = config.WORKER_QUEUES.split(',').map((q) => q.trim()).filter(Boolean);
/** Whether this worker process serves a queue (WORKER_QUEUES; empty = every queue). */
export const servesQueue = (q: string) => runsWorker && (!servedQueues.length || servedQueues.includes(q));

/** Shared Hugging Face model cache (Kokoro, Whisper), downloaded once. Relative values resolve against the repo root. */
export const hfCacheDir = path.resolve(__dirname, '../../../..', config.HF_CACHE_DIR ?? '.cache/hf');
// The voice engines (which also run in a worker thread) read HF_CACHE_DIR from the environment: publish the resolved path.
process.env.HF_CACHE_DIR = hfCacheDir;
export const localVoiceMode: 'real' | 'sim' = config.LOCAL_VOICE;
export const s3ForcePathStyle = config.S3_FORCE_PATH_STYLE === 'true';

/** Render engine work dir (temp files + Motion checkpoints). Relative values resolve against the repo root. */
export const renderWorkDir = path.resolve(__dirname, '../../../..', config.RENDER_WORK_DIR ?? '.cache/render');
/** Pipeline output format (1080×1920 @ 30 fps by default). */
export const renderFormat = { width: config.RENDER_WIDTH, height: config.RENDER_HEIGHT, fps: config.RENDER_FPS };
/** Public base URL of the web app, used in client review links. */
/** FR-MOT-04: the origin Motion preview URLs are signed for. */
export const motionPreviewOrigin = new URL(config.MOTION_PREVIEW_ORIGIN ?? config.S3_PUBLIC_ENDPOINT ?? config.S3_ENDPOINT).origin;
export const webPublicUrl = (config.WEB_PUBLIC_URL ?? config.WEB_ORIGINS.split(',')[0]!.trim()).replace(/\/+$/, '');
export const billingSimulation = config.BILLING_SIMULATE ? config.BILLING_SIMULATE === 'true' : config.NODE_ENV !== 'production';
export const platformTotpRequired = (config.PLATFORM_TOTP ?? (config.NODE_ENV === 'production' ? 'required' : 'optional')) === 'required';
export const platformAdminIps = (config.PLATFORM_ADMIN_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
/** Real YouTube is on when its OAuth client is configured; other platforms stay simulated until their adapters exist. */
export const youtubeLive = !!(config.YOUTUBE_CLIENT_ID && config.YOUTUBE_CLIENT_SECRET);
/** G4: Instagram and Facebook Pages share one Meta app (Facebook Login). */
export const metaLive = !!(config.META_APP_ID && config.META_APP_SECRET);
export const threadsLive = !!(config.THREADS_APP_ID && config.THREADS_APP_SECRET);
export const publishSimulation = config.PUBLISH_SIMULATE ? config.PUBLISH_SIMULATE === 'true' : config.NODE_ENV !== 'production';
/** Which provider actually delivers email. A forced provider without its credentials falls back to simulated, never silently to another one. */
const smtpReady = !!(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS);
export const emailProvider: 'resend' | 'smtp' | 'simulated' =
  config.EMAIL_PROVIDER === 'resend' ? (config.RESEND_API_KEY ? 'resend' : 'simulated')
  : config.EMAIL_PROVIDER === 'smtp' ? (smtpReady ? 'smtp' : 'simulated')
  : config.EMAIL_PROVIDER === 'simulated' ? 'simulated'
  : config.RESEND_API_KEY ? 'resend' : smtpReady ? 'smtp' : 'simulated';
/** UI contract (unchanged): 'smtp' = email really goes out (via Resend or SMTP), 'simulated' = recorded only. */
export const emailMode: 'smtp' | 'simulated' = emailProvider === 'simulated' ? 'simulated' : 'smtp';
export const telegramMode: 'bot' | 'simulated' = config.TELEGRAM_BOT_TOKEN ? 'bot' : 'simulated';
