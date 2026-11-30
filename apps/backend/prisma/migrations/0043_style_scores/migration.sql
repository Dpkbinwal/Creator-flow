-- docs/27 phase E: how close a render is to the project's style references. Each render made while a Style Pack is
-- active is queued here; the worker measures it (colour, pace, motion, brightness), asks a vision model to compare its
-- key screens with the references when one is available, and stores an advisory score with notes and guidance.
-- The score never blocks publishing (decision 5).
CREATE TABLE "style_scores" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "media_version_id" UUID NOT NULL,
    "render_asset_id" UUID NOT NULL,
    "style_pack_id" UUID NOT NULL,
    "style_pack_version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(3),
    "score" INTEGER,
    "parts" JSONB,
    "notes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "guidance" TEXT,
    "source" TEXT,
    "provider_id" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "style_scores_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "style_scores_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "style_scores_status_valid" CHECK ("status" IN ('queued', 'running', 'ready', 'failed')),
    CONSTRAINT "style_scores_score_range" CHECK ("score" IS NULL OR ("score" >= 0 AND "score" <= 100)),
    CONSTRAINT "style_scores_source_valid" CHECK ("source" IS NULL OR "source" IN ('ai', 'measured'))
);
CREATE UNIQUE INDEX "style_scores_media_version_id_key" ON "style_scores"("media_version_id");
CREATE INDEX "style_scores_workspace_id_idx" ON "style_scores"("workspace_id");
CREATE INDEX "style_scores_video_id_idx" ON "style_scores"("video_id");
CREATE INDEX "style_scores_status_idx" ON "style_scores"("status");
