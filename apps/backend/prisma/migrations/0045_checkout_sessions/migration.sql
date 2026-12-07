-- docs/29 B7: checkout sessions move from Redis to Postgres. A paid payment link must never be lost: the session is
-- consumed in the same transaction that applies the payment (a failed transaction leaves it for the webhook retry),
-- and a Redis wipe no longer forgets money that was already captured.
CREATE TABLE IF NOT EXISTS "checkout_sessions" (
  "token"        TEXT PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "data"         JSONB NOT NULL,
  "expires_at"   TIMESTAMPTZ(3) NOT NULL,
  "consumed_at"  TIMESTAMPTZ(3),
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "checkout_sessions_workspace_id_idx" ON "checkout_sessions" ("workspace_id");
CREATE INDEX IF NOT EXISTS "checkout_sessions_expires_at_idx" ON "checkout_sessions" ("expires_at");
