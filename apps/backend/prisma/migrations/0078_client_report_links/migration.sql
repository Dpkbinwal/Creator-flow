-- docs/35 G14: a private link a client opens to see their results (token hashed; revocable; optional monthly email).
CREATE TABLE IF NOT EXISTS "client_report_links" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "token_hash" TEXT NOT NULL UNIQUE,
  -- Only for monthly links: the token, encrypted, so the monthly email can carry the same link.
  "token_enc" TEXT,
  "range_days" INTEGER NOT NULL DEFAULT 30,
  "monthly_email" BOOLEAN NOT NULL DEFAULT false,
  "last_emailed_at" TIMESTAMPTZ(3),
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "revoked_at" TIMESTAMPTZ(3),
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "client_report_links_client_idx" ON "client_report_links" ("client_id", "created_at");
