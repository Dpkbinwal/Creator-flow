// Runs in every test worker before any module is imported: point the app at the test database
// and make the orchestrator fast (fake providers ~100x faster, short locks/backoff/timeouts).
import { randomBytes } from 'crypto';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL!.replace(/\/creatorflow(\?|$)/, '/creatorflow_test$1');

Object.assign(process.env, {
  ROLE: 'all',
  QUEUE_PREFIX: `cftest-${randomBytes(4).toString('hex')}`, // isolated queues + channels per run
  FAKE_SPEED: '0.01',
  BACKOFF_SCALE: '0.0005',
  STEP_TIMEOUT_SCALE: '0.005', // e.g. research 300 s → 1.5 s
  RELAY_MS: '50',
  FAIR_DELAY_MS: '300', // Phase C fairness: a capped step re-tries quickly in tests
  RECONCILE_MS: '500',
  RECONCILE_GRACE_MS: '300',
  WORKER_LOCK_MS: '5000',
  WORKER_STALLED_MS: '2000',
  WEB_ORIGINS: 'http://localhost:3000',
  ALLOW_INTERNAL_APPROVAL: 'true',
  AI_SIMULATE: 'true',
  LOCAL_GPU: 'false', // like this laptop (S1): GPU engines are unavailable, CPU ones (Kokoro, whisper.cpp) work
  BREAKER_THRESHOLD: '3',
  BREAKER_COOLDOWN_MS: '400',
  BREAKER_GLOBAL_WORKSPACES: '1000', // tests inject faults in many throwaway workspaces; stage4-capabilities lowers it
  RENDER_WIDTH: '108', // tiny 9:16 renders keep real FFmpeg/Chromium work fast in tests
  RENDER_HEIGHT: '192',
  RENDER_TIMEOUT_FLOOR_MS: '90000', // render steps do real work, so the scaled watchdog would be too short
  PUBLISH_TICK_MS: '100', // fast publish loop
  WEBHOOK_TICK_MS: '100', // fast webhook delivery loop
  INTEL_ALLOW_PRIVATE: 'true', // test feeds are served from 127.0.0.1
  WEBHOOK_ALLOW_PRIVATE: 'true', // test receivers listen on 127.0.0.1 (the SSRF guard itself is tested directly)
  PUBLISH_LEASE_MS: '1500', // a 'crashed' worker's post is recovered quickly (CH-09)
  PUBLISH_POLL_MS: '100',
  PUBLISH_BACKOFF_MS: '200',
  SCHEDULE_TICK_MS: '3600000', // docs/23: the planner runs only when a test calls tick(now) with its own clock
  LOCAL_VOICE: 'sim', // instant voice engines (the real Kokoro/Whisper path is covered by scripts/voice-smoke.mjs)
  // Tests never use real paid services: everything simulated, every real credential from .env blanked
  // (one jest run with live SMTP creds sent ~80 real emails). Tests that need a vendor set fake keys + a local fake.
  EMAIL_PROVIDER: 'simulated',
  PUBLISH_SIMULATE: 'true',
  BILLING_SIMULATE: 'true',
});
for (const k of [
  'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'RESEND_API_KEY', 'TELEGRAM_BOT_TOKEN',
  'ANTHROPIC_API_KEY', 'ASSISTANT_ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY',
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'REPLICATE_API_TOKEN', 'FAL_KEY', 'ELEVENLABS_API_KEY', 'PEXELS_API_KEY', 'PIXABAY_API_KEY',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
  'YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET', 'YOUTUBE_API_KEY', 'META_APP_ID', 'META_APP_SECRET', 'THREADS_APP_ID', 'THREADS_APP_SECRET',
  'SENTRY_DSN', 'ENCRYPTION_KEYS_OLD', 'BACKUP_ENCRYPTION_KEY', 'ENCRYPTION_KEY_ID',
  'DATABASE_READ_URL', // docs/29 §4.3: a replica would read another database than the test one
  'COMFYUI_URL', // docs/29 §7 V5: a real GPU box; tests use a local fake
  'CLAUDE_CODE_BIN', // the real `claude` CLI spends the developer's subscription; claude-code.spec points it at a fake
]) delete process.env[k];

// Hard stop: no test may reach the internet through fetch. Local fakes (127.0.0.1 / localhost) and injected
// fake fetches still work; a real vendor URL (api.anthropic.com, api.resend.com…) fails loudly instead of billing.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error(`Blocked real network call in tests: ${url.origin} (use a local fake)`);
  }
  return realFetch(input, init);
}) as typeof fetch;
