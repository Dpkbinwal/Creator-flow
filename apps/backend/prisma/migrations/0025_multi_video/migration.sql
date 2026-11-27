-- Multi-video projects, P1 (docs/23, ADR-013): a Project holds many Videos and one PostingSchedule.
-- Additive only: nothing in the app reads video_id yet, so behaviour is unchanged.
--  * every existing project gets Video #1 and all of its rows point at it;
--  * until P2 (0026) moves the code to video_id, two temporary triggers keep the data consistent:
--      - a new project gets Video #1;
--      - a row inserted without video_id gets the project's latest video.
--    0026 drops both triggers, makes video_id required and moves the unique keys from project_id to video_id.

CREATE TYPE "VideoStatus" AS ENUM ('planned', 'producing', 'in_review', 'late', 'approved', 'scheduled', 'published', 'failed', 'skipped', 'cancelled');

ALTER TABLE "projects" ADD COLUMN "brief" TEXT;

CREATE TABLE "videos" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "title" TEXT,
    "topic" TEXT,
    "idea_id" UUID,
    "target_seconds" INTEGER NOT NULL DEFAULT 60,
    "video_mode" "VideoMode" NOT NULL DEFAULT 'cheap',
    "language" TEXT NOT NULL DEFAULT 'en',
    "voice" TEXT,
    "voice_speed" DECIMAL(3,2) NOT NULL DEFAULT 1,
    "platforms" "Platform"[],
    "slot_at" TIMESTAMPTZ(3),
    "status" "VideoStatus" NOT NULL DEFAULT 'planned',
    "status_reason" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'manual',
    "late_decision" TEXT,
    "late_decided_by" TEXT,
    "late_decided_at" TIMESTAMPTZ(3),
    "budget_cap" DECIMAL(12,6),
    "cost_actual" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "created_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "videos_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "videos_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "videos_origin_check" CHECK ("origin" IN ('manual', 'schedule')),
    CONSTRAINT "videos_late_decision_check" CHECK ("late_decision" IS NULL OR "late_decision" IN ('post_late', 'skip'))
);
CREATE UNIQUE INDEX "videos_project_id_seq_key" ON "videos"("project_id", "seq");
CREATE UNIQUE INDEX "videos_project_id_slot_at_key" ON "videos"("project_id", "slot_at");
CREATE INDEX "videos_workspace_id_status_idx" ON "videos"("workspace_id", "status");
CREATE INDEX "videos_workspace_id_slot_at_idx" ON "videos"("workspace_id", "slot_at");
CREATE INDEX "videos_client_id_slot_at_idx" ON "videos"("client_id", "slot_at");

CREATE TABLE "posting_schedules" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "timezone" TEXT NOT NULL,
    "slots" JSONB NOT NULL DEFAULT '[]',
    "account_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "lead_hours" INTEGER NOT NULL DEFAULT 36,
    "topic_queue" JSONB NOT NULL DEFAULT '[]',
    "approval_mode" TEXT NOT NULL DEFAULT 'team',
    "auto_approve" BOOLEAN NOT NULL DEFAULT false,
    "late_default" TEXT NOT NULL DEFAULT 'post_late',
    "late_max_hours" INTEGER NOT NULL DEFAULT 24,
    "daily_budget_cap" DECIMAL(12,2),
    "paused_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "posting_schedules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "posting_schedules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "posting_schedules_approval_mode_check" CHECK ("approval_mode" IN ('team', 'client')),
    CONSTRAINT "posting_schedules_late_default_check" CHECK ("late_default" IN ('post_late', 'skip')),
    CONSTRAINT "posting_schedules_lead_hours_check" CHECK ("lead_hours" BETWEEN 1 AND 168),
    CONSTRAINT "posting_schedules_late_max_hours_check" CHECK ("late_max_hours" BETWEEN 1 AND 168)
);
CREATE UNIQUE INDEX "posting_schedules_project_id_key" ON "posting_schedules"("project_id");
CREATE INDEX "posting_schedules_workspace_id_enabled_idx" ON "posting_schedules"("workspace_id", "enabled");

-- video_id on every per-video table (nullable until 0026). content_ideas.video_id = the video that used the idea.
ALTER TABLE "workflow_runs"   ADD COLUMN "video_id" UUID;
ALTER TABLE "content_ideas"   ADD COLUMN "video_id" UUID;
ALTER TABLE "scripts"         ADD COLUMN "video_id" UUID;
ALTER TABLE "storyboards"     ADD COLUMN "video_id" UUID;
ALTER TABLE "voice_tracks"    ADD COLUMN "video_id" UUID;
ALTER TABLE "motion_versions" ADD COLUMN "video_id" UUID;
ALTER TABLE "media_versions"  ADD COLUMN "video_id" UUID;
ALTER TABLE "media_uploads"   ADD COLUMN "video_id" UUID;
ALTER TABLE "media_assets"    ADD COLUMN "video_id" UUID;
ALTER TABLE "approvals"       ADD COLUMN "video_id" UUID;
ALTER TABLE "posts"           ADD COLUMN "video_id" UUID;

-- Backfill: Video #1 for every project, status from what already happened to it.
INSERT INTO "videos" ("id", "workspace_id", "project_id", "client_id", "seq", "title", "topic", "target_seconds", "video_mode",
                      "language", "voice", "voice_speed", "platforms", "slot_at", "status", "origin", "budget_cap", "cost_actual",
                      "created_at", "updated_at")
SELECT gen_random_uuid(), p."workspace_id", p."id", p."client_id", 1, p."title", p."topic", p."target_seconds", p."video_mode",
       p."language", p."voice", p."voice_speed", p."platforms", p."publish_at",
       (CASE
          WHEN EXISTS (SELECT 1 FROM "posts" x WHERE x."project_id" = p."id" AND x."status" = 'published') THEN 'published'
          WHEN EXISTS (SELECT 1 FROM "posts" x WHERE x."project_id" = p."id" AND x."status" NOT IN ('cancelled', 'failed')) THEN 'scheduled'
          WHEN EXISTS (SELECT 1 FROM "approvals" x WHERE x."project_id" = p."id" AND x."status" = 'approved') THEN 'approved'
          WHEN EXISTS (SELECT 1 FROM "approvals" x WHERE x."project_id" = p."id" AND x."status" IN ('pending', 'changes_requested')) THEN 'in_review'
          WHEN (SELECT r."status"::text FROM "workflow_runs" r WHERE r."project_id" = p."id" ORDER BY r."started_at" DESC LIMIT 1) IN ('running', 'paused', 'waiting') THEN 'producing'
          WHEN (SELECT r."status"::text FROM "workflow_runs" r WHERE r."project_id" = p."id" ORDER BY r."started_at" DESC LIMIT 1) = 'failed' THEN 'failed'
          ELSE 'planned'
        END)::"VideoStatus",
       'manual', p."budget_cap",
       COALESCE((SELECT SUM(r."cost_actual") FROM "workflow_runs" r WHERE r."project_id" = p."id"), 0),
       p."created_at", p."updated_at"
FROM "projects" p;

UPDATE "workflow_runs"   t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "scripts"         t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "storyboards"     t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "voice_tracks"    t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "motion_versions" t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "media_versions"  t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "media_uploads"   t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "media_assets"    t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "approvals"       t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "posts"           t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id";
UPDATE "content_ideas"   t SET "video_id" = v."id" FROM "videos" v WHERE v."project_id" = t."project_id" AND t."chosen";
UPDATE "videos" v SET "idea_id" = (SELECT i."id" FROM "content_ideas" i WHERE i."video_id" = v."id" ORDER BY i."chosen_at" DESC NULLS LAST LIMIT 1);

CREATE INDEX "workflow_runs_video_id_idx"   ON "workflow_runs"("video_id");
CREATE INDEX "content_ideas_project_id_video_id_idx" ON "content_ideas"("project_id", "video_id");
CREATE INDEX "scripts_video_id_idx"         ON "scripts"("video_id");
CREATE INDEX "storyboards_video_id_idx"     ON "storyboards"("video_id");
CREATE INDEX "voice_tracks_video_id_idx"    ON "voice_tracks"("video_id");
CREATE INDEX "motion_versions_video_id_idx" ON "motion_versions"("video_id");
CREATE INDEX "media_versions_video_id_idx"  ON "media_versions"("video_id");
CREATE INDEX "media_uploads_video_id_idx"   ON "media_uploads"("video_id");
CREATE INDEX "media_assets_video_id_idx"    ON "media_assets"("video_id");
CREATE INDEX "approvals_video_id_idx"       ON "approvals"("video_id");
CREATE INDEX "posts_video_id_idx"           ON "posts"("video_id");

-- TEMPORARY (dropped in 0026): keep old code paths consistent while they still only know project_id.
CREATE FUNCTION "cf_project_first_video"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "videos" ("id", "workspace_id", "project_id", "client_id", "seq", "title", "topic", "target_seconds", "video_mode",
                        "language", "voice", "voice_speed", "platforms", "slot_at", "budget_cap", "created_by", "updated_at")
  VALUES (gen_random_uuid(), NEW."workspace_id", NEW."id", NEW."client_id", 1, NEW."title", NEW."topic", NEW."target_seconds",
          NEW."video_mode", NEW."language", NEW."voice", NEW."voice_speed", NEW."platforms", NEW."publish_at", NEW."budget_cap", NULL, now());
  RETURN NEW;
END $$;
CREATE TRIGGER "cf_project_first_video" AFTER INSERT ON "projects" FOR EACH ROW EXECUTE FUNCTION "cf_project_first_video"();

CREATE FUNCTION "cf_fill_video_id"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."video_id" IS NULL AND NEW."project_id" IS NOT NULL THEN
    SELECT v."id" INTO NEW."video_id" FROM "videos" v WHERE v."project_id" = NEW."project_id" ORDER BY v."seq" DESC LIMIT 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "workflow_runs"   FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "scripts"         FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "storyboards"     FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "voice_tracks"    FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "motion_versions" FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "media_versions"  FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "media_uploads"   FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "media_assets"    FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "approvals"       FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
CREATE TRIGGER "cf_fill_video_id" BEFORE INSERT ON "posts"           FOR EACH ROW EXECUTE FUNCTION "cf_fill_video_id"();
