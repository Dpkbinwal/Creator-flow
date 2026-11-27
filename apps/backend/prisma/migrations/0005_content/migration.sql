-- Phase 4: content steps — niches, ideas, scripts, storyboards + scenes, media assets, voice tracks (docs/08 §3.4–3.5).
-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "target_seconds" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "topic" TEXT,
ADD COLUMN     "voice" TEXT,
ADD COLUMN     "voice_speed" DECIMAL(3,2) NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "workflow_steps" ADD COLUMN     "guidance" TEXT;

-- CreateTable
CREATE TABLE "content_niches" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "step_id" UUID,
    "version" INTEGER NOT NULL,
    "items" JSONB NOT NULL,
    "guidance" TEXT,
    "prompt_version" TEXT,
    "provider_id" TEXT,
    "source_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_niches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_ideas" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "set_version" INTEGER NOT NULL,
    "rank" INTEGER NOT NULL,
    "niche" TEXT,
    "hook" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "why_now" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "source" JSONB NOT NULL,
    "chosen" BOOLEAN NOT NULL DEFAULT false,
    "chosen_by" TEXT,
    "chosen_at" TIMESTAMPTZ(3),
    "source_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_ideas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scripts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "version" INTEGER NOT NULL,
    "language" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "hook" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "cta" TEXT NOT NULL,
    "scenes" JSONB NOT NULL,
    "est_duration_ms" INTEGER NOT NULL,
    "target_ms" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "based_on_version" INTEGER,
    "banned_found" TEXT[],
    "prompt_version" TEXT,
    "provider_id" TEXT,
    "source_key" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scripts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storyboards" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "script_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "style" TEXT NOT NULL,
    "character" JSONB,
    "source" TEXT NOT NULL,
    "provider_id" TEXT,
    "source_key" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "storyboards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scenes" (
    "id" UUID NOT NULL,
    "storyboard_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "scene_no" INTEGER NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "narration" TEXT NOT NULL,
    "caption" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "camera" TEXT NOT NULL,
    "movement" TEXT NOT NULL,
    "transition" TEXT NOT NULL,
    "has_character" BOOLEAN NOT NULL,
    "video_mode_override" TEXT,

    CONSTRAINT "scenes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID,
    "run_id" UUID,
    "kind" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "mime" TEXT NOT NULL,
    "duration_ms" INTEGER,
    "provider_id" TEXT,
    "licence" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_tracks" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "script_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "voice" TEXT NOT NULL,
    "speed" DECIMAL(3,2) NOT NULL,
    "language" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "aligner_id" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "audio_asset_id" UUID NOT NULL,
    "timings_asset_id" UUID NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "source_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "content_niches_source_key_key" ON "content_niches"("source_key");

-- CreateIndex
CREATE UNIQUE INDEX "content_niches_project_id_version_key" ON "content_niches"("project_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "content_ideas_source_key_rank_key" ON "content_ideas"("source_key", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "content_ideas_project_id_set_version_rank_key" ON "content_ideas"("project_id", "set_version", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "scripts_source_key_key" ON "scripts"("source_key");

-- CreateIndex
CREATE UNIQUE INDEX "scripts_project_id_language_version_key" ON "scripts"("project_id", "language", "version");

-- CreateIndex
CREATE UNIQUE INDEX "storyboards_source_key_key" ON "storyboards"("source_key");

-- CreateIndex
CREATE UNIQUE INDEX "storyboards_project_id_version_key" ON "storyboards"("project_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "scenes_storyboard_id_scene_no_key" ON "scenes"("storyboard_id", "scene_no");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_idempotency_key_key" ON "media_assets"("idempotency_key");

-- CreateIndex
CREATE INDEX "media_assets_project_id_kind_idx" ON "media_assets"("project_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "voice_tracks_source_key_key" ON "voice_tracks"("source_key");

-- CreateIndex
CREATE UNIQUE INDEX "voice_tracks_project_id_version_key" ON "voice_tracks"("project_id", "version");

-- AddForeignKey
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_storyboard_id_fkey" FOREIGN KEY ("storyboard_id") REFERENCES "storyboards"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Guard rails.
ALTER TABLE "projects" ADD CONSTRAINT "projects_target_seconds_range" CHECK ("target_seconds" BETWEEN 15 AND 180);
ALTER TABLE "projects" ADD CONSTRAINT "projects_voice_speed_range" CHECK ("voice_speed" BETWEEN 0.5 AND 2);
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_source_valid" CHECK ("source" IN ('generated', 'edited', 'restored'));
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_source_valid" CHECK ("source" IN ('generated', 'edited', 'scene_regenerated'));
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_duration_positive" CHECK ("duration_ms" > 0);
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_bytes_nonneg" CHECK ("bytes" >= 0);
