-- docs/38 §3.5 Autopilot series: a posting schedule that runs itself.
-- Where a scheduled video's topic comes from once the topic queue is empty: the project's idea backlog (as before),
-- the client's intel opportunities, or both (taking turns, each falling back to the other).
ALTER TABLE "posting_schedules" ADD COLUMN IF NOT EXISTS "topic_source" TEXT NOT NULL DEFAULT 'backlog';
DO $$ BEGIN
  ALTER TABLE "posting_schedules" ADD CONSTRAINT "posting_schedules_topic_source_check" CHECK ("topic_source" IN ('backlog', 'opportunities', 'both'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- The learning-loop best-time tip last applied or dismissed: { status: applied | dismissed, time: "HH:MM", from, at, by }.
-- A dismissed tip for the same time is not shown again; a new best time shows a new tip.
ALTER TABLE "posting_schedules" ADD COLUMN IF NOT EXISTS "best_time_state" JSONB;
-- The intel opportunity a scheduled video took as its topic: the planner never repeats one for a client within 60 days.
ALTER TABLE "videos" ADD COLUMN IF NOT EXISTS "opportunity_id" UUID;
CREATE INDEX IF NOT EXISTS "videos_client_id_opportunity_id_idx" ON "videos" ("client_id", "opportunity_id");
