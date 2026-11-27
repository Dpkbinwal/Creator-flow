-- Phase 5: visuals and render — Motion HTML versions, immutable media versions, QC reports, uploads (docs/07 §8–9).
-- AlterTable
ALTER TABLE "media_assets" ADD COLUMN     "name" TEXT;

-- CreateTable
CREATE TABLE "motion_versions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "storyboard_id" UUID NOT NULL,
    "scene_no" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "html_asset_id" UUID NOT NULL,
    "writer_provider_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "problems" TEXT[],
    "instructions" TEXT,
    "source_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "motion_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_versions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "version" INTEGER NOT NULL,
    "format" TEXT NOT NULL DEFAULT '9x16',
    "asset_id" UUID NOT NULL,
    "thumb_asset_id" UUID,
    "sha256" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "fps" INTEGER NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "qc_status" TEXT NOT NULL DEFAULT 'pending',
    "source_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qc_reports" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "media_version_id" UUID NOT NULL,
    "overall" TEXT NOT NULL,
    "checks" JSONB NOT NULL,
    "overridden_by" UUID,
    "override_reason" TEXT,
    "overridden_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qc_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_uploads" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID,
    "filename" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "storage_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "asset_id" UUID,
    "created_by" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "motion_versions_source_key_key" ON "motion_versions"("source_key");

-- CreateIndex
CREATE UNIQUE INDEX "motion_versions_project_id_scene_no_version_key" ON "motion_versions"("project_id", "scene_no", "version");

-- CreateIndex
CREATE UNIQUE INDEX "media_versions_source_key_key" ON "media_versions"("source_key");

-- CreateIndex
CREATE UNIQUE INDEX "media_versions_project_id_format_version_key" ON "media_versions"("project_id", "format", "version");

-- CreateIndex
CREATE UNIQUE INDEX "qc_reports_media_version_id_key" ON "qc_reports"("media_version_id");

-- CreateIndex
CREATE INDEX "media_uploads_workspace_id_status_idx" ON "media_uploads"("workspace_id", "status");

-- AddForeignKey
ALTER TABLE "qc_reports" ADD CONSTRAINT "qc_reports_media_version_id_fkey" FOREIGN KEY ("media_version_id") REFERENCES "media_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Guard rails.
ALTER TABLE "motion_versions" ADD CONSTRAINT "motion_versions_status_valid" CHECK ("status" IN ('valid', 'repaired', 'failed'));
ALTER TABLE "media_versions" ADD CONSTRAINT "media_versions_qc_status_valid" CHECK ("qc_status" IN ('pending', 'pass', 'warn', 'fail', 'overridden'));
ALTER TABLE "media_versions" ADD CONSTRAINT "media_versions_positive" CHECK ("duration_ms" > 0 AND "width" > 0 AND "height" > 0 AND "fps" > 0 AND "size_bytes" > 0);
ALTER TABLE "qc_reports" ADD CONSTRAINT "qc_reports_overall_valid" CHECK ("overall" IN ('pass', 'warn', 'fail'));
ALTER TABLE "qc_reports" ADD CONSTRAINT "qc_reports_override_has_reason" CHECK ("overridden_at" IS NULL OR ("override_reason" IS NOT NULL AND "overridden_by" IS NOT NULL));
ALTER TABLE "media_uploads" ADD CONSTRAINT "media_uploads_status_valid" CHECK ("status" IN ('pending', 'completed', 'expired'));
ALTER TABLE "media_uploads" ADD CONSTRAINT "media_uploads_size" CHECK ("bytes" > 0 AND "bytes" <= 524288000);
