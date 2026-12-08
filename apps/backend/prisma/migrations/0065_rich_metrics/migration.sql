-- docs/29 §9.1 metric definitions m2: the platform numbers that say more than views. Null = the platform (or the
-- account's granted scopes) does not report it. Retention curves keep using analytics_snapshots.retention.
ALTER TABLE "analytics_snapshots"
  ADD COLUMN IF NOT EXISTS "engaged_views" INTEGER,
  ADD COLUMN IF NOT EXISTS "avg_view_pct" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "saves" INTEGER,
  ADD COLUMN IF NOT EXISTS "reach" INTEGER,
  ADD COLUMN IF NOT EXISTS "skip_rate" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "follows" INTEGER;

ALTER TABLE "post_outcomes"
  ADD COLUMN IF NOT EXISTS "engaged_views" INTEGER,
  ADD COLUMN IF NOT EXISTS "hook_hold" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "completion" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "save_rate" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "follow_rate" DOUBLE PRECISION;
