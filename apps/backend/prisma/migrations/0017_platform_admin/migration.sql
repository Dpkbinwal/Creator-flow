-- Admin Panel (ADR-010): TOTP second factor for platform admins, checked per session.
ALTER TABLE "users" ADD COLUMN "totp_secret_enc" TEXT,
ADD COLUMN "totp_enabled_at" TIMESTAMPTZ(3);
ALTER TABLE "sessions" ADD COLUMN "platform_verified_at" TIMESTAMPTZ(3);
