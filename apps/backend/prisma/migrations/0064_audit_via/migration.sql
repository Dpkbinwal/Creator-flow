-- docs/29 §5.1: how an audited action was done: null = the web app; api_key:<id> or oauth:<grantId> = through a key or connected app.
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "via" TEXT;
