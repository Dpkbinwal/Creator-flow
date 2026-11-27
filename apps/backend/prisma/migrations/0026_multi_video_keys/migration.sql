-- Multi-video projects, P2 (docs/23, ADR-013): the code now works per video.
--  1. A video's settings are OVERRIDES: NULL (or an empty platform list) = use the project's value.
--     Video #1 rows copied from the project in 0025 are reset to NULL so project edits keep applying to them.
--  2. video_id is required on per-video tables (media_assets / media_uploads stay optional: workspace uploads, previews).
--  3. Version numbers are per video: unique keys move from project_id to video_id.
--  4. The app creates videos itself, so the "new project → Video #1" trigger goes. The fill trigger stays as a
--     safety net for legacy writers (rows with project_id only): it attaches them to the project's latest video,
--     creating Video #1 when the project has none.

ALTER TABLE "videos" ALTER COLUMN "target_seconds" DROP NOT NULL, ALTER COLUMN "target_seconds" DROP DEFAULT;
ALTER TABLE "videos" ALTER COLUMN "video_mode" DROP NOT NULL, ALTER COLUMN "video_mode" DROP DEFAULT;
ALTER TABLE "videos" ALTER COLUMN "language" DROP NOT NULL, ALTER COLUMN "language" DROP DEFAULT;
ALTER TABLE "videos" ALTER COLUMN "voice_speed" DROP NOT NULL, ALTER COLUMN "voice_speed" DROP DEFAULT;

UPDATE "videos" v SET "title" = NULL, "topic" = NULL, "target_seconds" = NULL, "video_mode" = NULL, "language" = NULL,
                      "voice" = NULL, "voice_speed" = NULL, "platforms" = ARRAY[]::"Platform"[], "slot_at" = NULL, "budget_cap" = NULL
WHERE v."seq" = 1 AND v."origin" = 'manual';

DROP TRIGGER IF EXISTS "cf_project_first_video" ON "projects";
DROP FUNCTION IF EXISTS "cf_project_first_video"();

CREATE OR REPLACE FUNCTION "cf_fill_video_id"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c UUID;
BEGIN
  IF NEW."video_id" IS NULL AND NEW."project_id" IS NOT NULL THEN
    SELECT v."id" INTO NEW."video_id" FROM "videos" v WHERE v."project_id" = NEW."project_id" ORDER BY v."seq" DESC LIMIT 1;
    IF NEW."video_id" IS NULL THEN
      SELECT p."client_id" INTO c FROM "projects" p WHERE p."id" = NEW."project_id";
      IF c IS NOT NULL THEN
        INSERT INTO "videos" ("id", "workspace_id", "project_id", "client_id", "seq", "updated_at")
        VALUES (gen_random_uuid(), NEW."workspace_id", NEW."project_id", c, 1, now())
        ON CONFLICT ("project_id", "seq") DO NOTHING;
        SELECT v."id" INTO NEW."video_id" FROM "videos" v WHERE v."project_id" = NEW."project_id" ORDER BY v."seq" DESC LIMIT 1;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Rows from a project that never had a video (cannot happen after 0025, kept for safety).
UPDATE "workflow_runs"   t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;
UPDATE "scripts"         t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;
UPDATE "storyboards"     t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;
UPDATE "voice_tracks"    t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;
UPDATE "motion_versions" t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;
UPDATE "media_versions"  t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;
UPDATE "approvals"       t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;
UPDATE "posts"           t SET "video_id" = v."id" FROM "videos" v WHERE t."video_id" IS NULL AND v."project_id" = t."project_id" AND v."seq" = 1;

ALTER TABLE "workflow_runs"   ALTER COLUMN "video_id" SET NOT NULL;
ALTER TABLE "scripts"         ALTER COLUMN "video_id" SET NOT NULL;
ALTER TABLE "storyboards"     ALTER COLUMN "video_id" SET NOT NULL;
ALTER TABLE "voice_tracks"    ALTER COLUMN "video_id" SET NOT NULL;
ALTER TABLE "motion_versions" ALTER COLUMN "video_id" SET NOT NULL;
ALTER TABLE "media_versions"  ALTER COLUMN "video_id" SET NOT NULL;
ALTER TABLE "approvals"       ALTER COLUMN "video_id" SET NOT NULL;
ALTER TABLE "posts"           ALTER COLUMN "video_id" SET NOT NULL;

-- Version numbers per video.
DROP INDEX "scripts_project_id_language_version_key";
DROP INDEX "storyboards_project_id_version_key";
DROP INDEX "voice_tracks_project_id_version_key";
DROP INDEX "motion_versions_project_id_scene_no_version_key";
DROP INDEX "media_versions_project_id_format_version_key";
DROP INDEX "scripts_video_id_idx";
DROP INDEX "storyboards_video_id_idx";
DROP INDEX "voice_tracks_video_id_idx";
DROP INDEX "motion_versions_video_id_idx";
DROP INDEX "media_versions_video_id_idx";
CREATE UNIQUE INDEX "scripts_video_id_language_version_key" ON "scripts"("video_id", "language", "version");
CREATE UNIQUE INDEX "storyboards_video_id_version_key" ON "storyboards"("video_id", "version");
CREATE UNIQUE INDEX "voice_tracks_video_id_version_key" ON "voice_tracks"("video_id", "version");
CREATE UNIQUE INDEX "motion_versions_video_id_scene_no_version_key" ON "motion_versions"("video_id", "scene_no", "version");
CREATE UNIQUE INDEX "media_versions_video_id_format_version_key" ON "media_versions"("video_id", "format", "version");
CREATE INDEX "scripts_project_id_idx" ON "scripts"("project_id");
CREATE INDEX "storyboards_project_id_idx" ON "storyboards"("project_id");
CREATE INDEX "voice_tracks_project_id_idx" ON "voice_tracks"("project_id");
CREATE INDEX "motion_versions_project_id_idx" ON "motion_versions"("project_id");
CREATE INDEX "media_versions_project_id_idx" ON "media_versions"("project_id");

-- One active run per VIDEO (was per project, TC-ORC-05): a stream's videos are produced in parallel.
DROP INDEX "one_active_run_per_project";
CREATE UNIQUE INDEX "one_active_run_per_video" ON "workflow_runs" ("video_id") WHERE status IN ('running', 'paused', 'waiting');
