-- docs/38 §3.2 Clip finder: one long video (uploaded, or fetched from a direct MP4 link) → transcript → ranked moments.
-- Chosen moments are cut into 9:16 shorts; each becomes a video (with its own media version) in a project.
CREATE TABLE IF NOT EXISTS "source_videos" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID REFERENCES "clients"("id") ON DELETE SET NULL,
  "project_id" UUID REFERENCES "projects"("id") ON DELETE SET NULL,
  -- null only while a direct link is still being fetched
  "asset_id" UUID REFERENCES "media_assets"("id") ON DELETE SET NULL,
  "thumb_asset_id" UUID REFERENCES "media_assets"("id") ON DELETE SET NULL,
  "origin" TEXT NOT NULL DEFAULT 'upload', -- upload | url
  "source_url" TEXT,
  "title" TEXT NOT NULL,
  "duration_ms" INTEGER,
  "width" INTEGER,
  "height" INTEGER,
  "language" TEXT,
  -- { words: [{ w, s, e }] } in seconds, plus the sentence list the ranking used
  "transcript" JSONB,
  "status" TEXT NOT NULL DEFAULT 'queued', -- queued | fetching | transcribing | ranking | ready | failed
  "error" TEXT,
  "asr_provider" TEXT,
  "rank_provider" TEXT,
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "source_videos_workspace_idx" ON "source_videos" ("workspace_id", "created_at");

CREATE TABLE IF NOT EXISTS "clip_candidates" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "source_id" UUID NOT NULL REFERENCES "source_videos"("id") ON DELETE CASCADE,
  "rank" INTEGER NOT NULL,
  "start_ms" INTEGER NOT NULL,
  "end_ms" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "hook" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "score" INTEGER NOT NULL,
  "selected" BOOLEAN NOT NULL DEFAULT false,
  "thumb_asset_id" UUID REFERENCES "media_assets"("id") ON DELETE SET NULL,
  "video_id" UUID REFERENCES "videos"("id") ON DELETE SET NULL,
  "make_status" TEXT NOT NULL DEFAULT 'idle', -- idle | queued | making | made | failed
  "make_error" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "clip_candidates_source_idx" ON "clip_candidates" ("source_id", "rank");
CREATE INDEX IF NOT EXISTS "clip_candidates_video_idx" ON "clip_candidates" ("video_id");
