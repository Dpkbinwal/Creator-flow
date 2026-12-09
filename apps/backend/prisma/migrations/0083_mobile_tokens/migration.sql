-- docs/35 B1: sign-in tokens for the mobile app. A mobile session is a row in "sessions" with client = 'mobile':
-- token_hash is its short-lived access token (cfm_…, sent as a bearer header, so there is no cookie and no CSRF), and
-- refresh_token_hash its long-lived refresh token (cfr_…), rotated on every refresh. prev_refresh_hash keeps the one
-- before: presenting it again means the token was copied, and the whole session is revoked.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "client" TEXT NOT NULL DEFAULT 'web';
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "refresh_token_hash" TEXT;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "prev_refresh_hash" TEXT;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "refresh_expires_at" TIMESTAMPTZ(3);
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "device_name" TEXT;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_client_valid" CHECK ("client" IN ('web', 'mobile'));
CREATE UNIQUE INDEX IF NOT EXISTS "sessions_refresh_token_hash_key" ON "sessions"("refresh_token_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "sessions_prev_refresh_hash_key" ON "sessions"("prev_refresh_hash");
