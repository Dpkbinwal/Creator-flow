-- docs/35 G36: export without the deletion clock, a workspace-wide export, and owner "Delete workspace" with 30 days' grace.
ALTER TABLE "client_offboardings" ADD COLUMN IF NOT EXISTS "export_only" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "deletion_requested_at" TIMESTAMPTZ(3);
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "deletion_due_at" TIMESTAMPTZ(3);
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "deletion_requested_by" UUID;

CREATE TABLE IF NOT EXISTS "workspace_exports" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "status" TEXT NOT NULL DEFAULT 'exporting', -- exporting | ready | failed
  "requested_by" UUID NOT NULL,
  "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "finished_at" TIMESTAMPTZ(3),
  "asset_id" UUID,
  "bytes" INTEGER,
  "counts" JSONB,
  "error" TEXT
);
CREATE INDEX IF NOT EXISTS "workspace_exports_ws_idx" ON "workspace_exports" ("workspace_id", "requested_at");

-- docs/35 G18: a post that went live and was then taken down is "removed" (kept as history, still blocks a re-post
-- of the same version to the same account).
ALTER TABLE "posts" DROP CONSTRAINT IF EXISTS "posts_status_valid";
ALTER TABLE "posts" ADD CONSTRAINT "posts_status_valid" CHECK ("status" IN ('scheduled', 'queued', 'uploading', 'processing', 'published', 'failed', 'held', 'needs_decision', 'cancelled', 'removed'));
