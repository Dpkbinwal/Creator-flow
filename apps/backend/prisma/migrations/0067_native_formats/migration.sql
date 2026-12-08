-- docs/29 §7 V9: native aspect ratios. A project renders in its own format (9:16, 16:9 or 1:1) end to end; the
-- version made by the pipeline in that format is the master (review, approval, publishing). The reframed copies
-- (FR-REN-04 extra formats) are written with master = false.
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "aspect_ratio" TEXT NOT NULL DEFAULT '9x16';
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "projects_aspect_ratio_check" CHECK ("aspect_ratio" IN ('9x16', '16x9', '1x1'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "media_versions" ADD COLUMN IF NOT EXISTS "master" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "media_versions" ALTER COLUMN "master" SET DEFAULT true;
-- Every version made before this was a 9:16 master or a reframed 1:1 / 16:9 copy of one.
UPDATE "media_versions" SET "master" = ("format" = '9x16') WHERE "master" IS DISTINCT FROM ("format" = '9x16');
CREATE INDEX IF NOT EXISTS "media_versions_master_idx" ON "media_versions" ("video_id", "version") WHERE "master";

-- A 16:9 or 1:1 project can ask for a 9:16 copy now (the old rule only allowed copies of a 9:16 master).
ALTER TABLE "projects" DROP CONSTRAINT IF EXISTS "projects_extra_formats_valid";
ALTER TABLE "projects" ADD CONSTRAINT "projects_extra_formats_valid" CHECK ("extra_formats" <@ ARRAY['9x16', '1x1', '16x9']::text[]);
