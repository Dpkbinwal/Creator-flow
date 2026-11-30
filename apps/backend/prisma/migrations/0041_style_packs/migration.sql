-- docs/27 phase B: a project's Style Pack. A vision model reads the project's style references (their keyframe contact
-- sheets and measurements) into one pack: visual style, characters (an original brief), screen design, mix, presets,
-- music, image prompts and chosen reference frames. Versioned; the worker builds queued packs; the team edits drafts.
CREATE TABLE "style_packs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(3),
    "pack" JSONB,
    "style_ref_asset_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "style_ref_roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source_key" TEXT NOT NULL,
    "provider_id" TEXT,
    "error" TEXT,
    "created_by" UUID NOT NULL,
    "edited_by" UUID,
    "edited_at" TIMESTAMPTZ(3),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "style_packs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "style_packs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "style_packs_status_valid" CHECK ("status" IN ('queued', 'building', 'draft', 'failed', 'active', 'archived'))
);
CREATE UNIQUE INDEX "style_packs_project_id_version_key" ON "style_packs"("project_id", "version");
CREATE INDEX "style_packs_workspace_id_idx" ON "style_packs"("workspace_id");
CREATE INDEX "style_packs_status_idx" ON "style_packs"("status");
