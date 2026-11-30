-- docs/27 phase A: a project's style references (2–3 uploaded videos or images the team wants its videos to look like).
-- Each is measured by the worker (pace, colour, motion energy, loudness) and cut into keyframe contact sheets; later
-- phases read them with a vision model into a Style Pack. Deleting the project removes them.
CREATE TABLE "style_references" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(3),
    "measurements" JSONB,
    "sheet_asset_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "error" TEXT,
    "rights_confirmed_by" UUID NOT NULL,
    "rights_confirmed_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "style_references_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "style_references_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "style_references_kind_valid" CHECK ("kind" IN ('video', 'image')),
    CONSTRAINT "style_references_status_valid" CHECK ("status" IN ('queued', 'analysing', 'ready', 'failed'))
);
CREATE UNIQUE INDEX "style_references_project_id_asset_id_key" ON "style_references"("project_id", "asset_id");
CREATE INDEX "style_references_workspace_id_idx" ON "style_references"("workspace_id");
CREATE INDEX "style_references_status_idx" ON "style_references"("status");
