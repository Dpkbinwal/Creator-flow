-- docs/34 Phase 2: named video styles and quality tiers. A video's own style/tier/hero seconds override its project's
-- defaults; null everywhere = no named style (the pipeline behaves exactly as before). The run records the resolved
-- route (provider order, lane, hero seconds) in workflow_runs.options.styleRoute, so a run never changes mid-way.
ALTER TABLE "projects"
  ADD COLUMN IF NOT EXISTS "default_style"        TEXT,
  ADD COLUMN IF NOT EXISTS "default_quality_tier" TEXT;
ALTER TABLE "videos"
  ADD COLUMN IF NOT EXISTS "style"        TEXT,
  ADD COLUMN IF NOT EXISTS "quality_tier" TEXT,
  ADD COLUMN IF NOT EXISTS "hero_seconds" INTEGER;

DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "projects_default_quality_tier_valid" CHECK ("default_quality_tier" IS NULL OR "default_quality_tier" IN ('standard', 'pro', 'ultra'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "videos" ADD CONSTRAINT "videos_quality_tier_valid" CHECK ("quality_tier" IS NULL OR "quality_tier" IN ('standard', 'pro', 'ultra'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "videos" ADD CONSTRAINT "videos_hero_seconds_range" CHECK ("hero_seconds" IS NULL OR "hero_seconds" BETWEEN 0 AND 180);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
