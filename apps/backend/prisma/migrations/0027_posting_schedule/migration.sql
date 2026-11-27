-- Multi-video projects, P4 (docs/23 §4.1, ADR-013): the planner turns a project's posting schedule into videos.
--  created_by       the team member whose access the planner's runs use (who last saved or enabled the schedule)
--  last_planned_at  the planner's last pass over this schedule
--  failures_in_row  scheduled videos that failed one after another; 3 pause the schedule
ALTER TABLE "posting_schedules" ADD COLUMN "created_by" UUID;
ALTER TABLE "posting_schedules" ADD COLUMN "last_planned_at" TIMESTAMPTZ(3);
ALTER TABLE "posting_schedules" ADD COLUMN "failures_in_row" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "videos_status_slot_at_idx" ON "videos"("status", "slot_at");
