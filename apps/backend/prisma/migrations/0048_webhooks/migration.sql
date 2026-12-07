-- docs/29 §6.4: outbound webhooks. The signing secret is stored encrypted (we must sign with it); deliveries are a
-- Postgres queue claimed with SKIP LOCKED, retried with backoff, kept for the delivery log.
CREATE TABLE "webhook_endpoints" (
  "id"              UUID        NOT NULL,
  "workspace_id"    UUID        NOT NULL,
  "url"             TEXT        NOT NULL,
  "secret_enc"      TEXT        NOT NULL,
  "events"          TEXT[]      NOT NULL DEFAULT ARRAY[]::TEXT[],
  "enabled"         BOOLEAN     NOT NULL DEFAULT true,
  "disabled_reason" TEXT,
  "failures"        INTEGER     NOT NULL DEFAULT 0,
  "created_by"      UUID,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_endpoints_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "webhook_endpoints_workspace_id_idx" ON "webhook_endpoints"("workspace_id");

CREATE TABLE "webhook_deliveries" (
  "id"           UUID        NOT NULL,
  "endpoint_id"  UUID        NOT NULL,
  "workspace_id" UUID        NOT NULL,
  "event"        TEXT        NOT NULL,
  "payload"      JSONB       NOT NULL,
  "status"       TEXT        NOT NULL DEFAULT 'pending',
  "attempts"     INTEGER     NOT NULL DEFAULT 0,
  "next_try_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lease_until"  TIMESTAMPTZ(3),
  "last_status"  INTEGER,
  "last_error"   TEXT,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sent_at"      TIMESTAMPTZ(3),
  CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_deliveries_endpoint_id_fkey" FOREIGN KEY ("endpoint_id") REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "webhook_deliveries_status_next_try_at_idx" ON "webhook_deliveries"("status", "next_try_at");
CREATE INDEX "webhook_deliveries_endpoint_id_created_at_idx" ON "webhook_deliveries"("endpoint_id", "created_at");
