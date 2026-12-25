-- docs/38 §3.9 Client results report v2: sections on/off and white label per report link, the agency's own name and
-- logo on every report of the workspace, and the AI-written narrative (one line, what worked, next month's plan)
-- cached per client and month (the report page only reads the cache; a job writes it).
ALTER TABLE "client_report_links" ADD COLUMN IF NOT EXISTS "sections" JSONB NOT NULL DEFAULT '{"summary":true,"top":true,"platforms":true,"learned":true,"next":true}';
ALTER TABLE "client_report_links" ADD COLUMN IF NOT EXISTS "white_label" BOOLEAN NOT NULL DEFAULT false;

-- The agency name and logo shown at the top of client reports (null = the workspace name, no logo).
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "agency_name" TEXT;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "agency_logo_asset_id" UUID;

CREATE TABLE IF NOT EXISTS "client_report_narratives" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  -- YYYY-MM (UTC): one narrative per client per month, rewritten on "Refresh"
  "month" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "worked" JSONB NOT NULL DEFAULT '[]',
  "next" JSONB NOT NULL DEFAULT '[]',
  -- sha256 of the numbers the text was written from (every number in the text comes from them)
  "numbers_hash" TEXT NOT NULL,
  -- ai | rules
  "source" TEXT NOT NULL DEFAULT 'ai',
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  -- sentences dropped because they used a number that is not in the input
  "dropped" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "client_report_narratives_client_month_key" ON "client_report_narratives" ("client_id", "month");
CREATE INDEX IF NOT EXISTS "client_report_narratives_workspace_idx" ON "client_report_narratives" ("workspace_id");
