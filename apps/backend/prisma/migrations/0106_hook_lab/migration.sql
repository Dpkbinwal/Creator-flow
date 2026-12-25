-- docs/38 §3.7 Hook lab: three openings (spoken hook + cover text) for one video, scored before posting by the
-- learning loop, then tested on real viewers (simulated until platform access: Instagram trial reels and YouTube Test &
-- Compare are manual today). The winner rewrites the script's opening line and feeds the hook-type arms.
CREATE TABLE IF NOT EXISTS "hook_variants" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "video_id" UUID NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  -- A | B | C
  "label" TEXT NOT NULL,
  "hook_text" TEXT NOT NULL,
  "cover_text" TEXT NOT NULL,
  -- one of HOOK_TYPES (packages/shared/src/content.ts)
  "hook_type" TEXT NOT NULL,
  -- 0–100: the learning loop's arm mean for the hook type (client, else workspace, else a prior) plus heuristics.
  "predicted_score" INTEGER NOT NULL,
  -- One sentence: why it scored what it did.
  "why" TEXT NOT NULL,
  -- [{ key, label, points }]: the parts of the score, for "How the score is made".
  "factors" JSONB NOT NULL DEFAULT '[]',
  -- An optional cover picture (a media asset of the workspace) used as the post cover when this variant wins.
  "cover_asset_id" UUID,
  -- The script version the openings were written from (null = the video had no script yet).
  "script_version" INTEGER,
  "provider_id" TEXT,
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "hook_variants_video_label_key" ON "hook_variants" ("video_id", "label");
CREATE INDEX IF NOT EXISTS "hook_variants_ws_idx" ON "hook_variants" ("workspace_id");

CREATE TABLE IF NOT EXISTS "hook_tests" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "video_id" UUID NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  -- draft | running | decided
  "status" TEXT NOT NULL DEFAULT 'running',
  "started_at" TIMESTAMPTZ(3),
  "decided_at" TIMESTAMPTZ(3),
  "winner_label" TEXT,
  -- manual | auto
  "decided_by" TEXT,
  -- Pick the winner on its own after 48 h or 2,000 views.
  "auto_pick" BOOLEAN NOT NULL DEFAULT true,
  -- [{ label, hookText, coverText, hookType, shownAs, views, hold3s, avgWatched, shares }] (rates 0–1)
  "metrics" JSONB NOT NULL DEFAULT '[]',
  -- The numbers are generated (no platform split-test access yet), never presented as real results.
  "simulated" BOOLEAN NOT NULL DEFAULT true,
  -- The script version written when the winner was applied (null = not applied).
  "applied_script_version" INTEGER,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
-- One live test per video at a time.
CREATE UNIQUE INDEX IF NOT EXISTS "hook_tests_one_running_key" ON "hook_tests" ("video_id") WHERE "status" = 'running';
CREATE INDEX IF NOT EXISTS "hook_tests_video_idx" ON "hook_tests" ("video_id", "created_at");
CREATE INDEX IF NOT EXISTS "hook_tests_client_idx" ON "hook_tests" ("client_id", "status");
CREATE INDEX IF NOT EXISTS "hook_tests_status_idx" ON "hook_tests" ("status", "auto_pick");
CREATE INDEX IF NOT EXISTS "hook_tests_ws_idx" ON "hook_tests" ("workspace_id");

-- The simulated platforms record the cover a post was given (YouTube thumbnails.set), like the real platform would.
ALTER TABLE "sim_platform_posts" ADD COLUMN IF NOT EXISTS "cover_asset_id" UUID;
