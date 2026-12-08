-- docs/34 Phase 5: the quality loop.
-- qc_reports.unchecked: what QC did NOT check (shown next to what passed, so nobody reads "pass" as "all verified").
-- style_locks: a pilot video's look (style, tier, character and its reference image) that the project's other videos
-- reuse, one lock per project. post_kits: caption, 3-5 hashtags and a cover line per rendered version.
-- videos.own_voice_asset_id: the creator's own recording; the voice step aligns it instead of synthesising speech.
ALTER TABLE "qc_reports" ADD COLUMN IF NOT EXISTS "unchecked" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "videos" ADD COLUMN IF NOT EXISTS "own_voice_asset_id" UUID;

CREATE TABLE "style_locks" (
  "id"                     UUID           NOT NULL,
  "workspace_id"           UUID           NOT NULL,
  "project_id"             UUID           NOT NULL,
  "pilot_video_id"         UUID           NOT NULL,
  "pilot_version_id"       UUID,
  "style"                  TEXT,
  "quality_tier"           TEXT,
  "recipe_version"         INTEGER,
  "character"              JSONB,
  "character_ref_asset_id" UUID,
  "caption_style"          TEXT,
  "created_by"             UUID,
  "created_at"             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "style_locks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "style_locks_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "style_locks_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "style_locks_quality_tier_valid" CHECK ("quality_tier" IS NULL OR "quality_tier" IN ('standard', 'pro', 'ultra'))
);
CREATE UNIQUE INDEX "style_locks_project_id_key" ON "style_locks"("project_id");

CREATE TABLE "post_kits" (
  "media_version_id" UUID           NOT NULL,
  "workspace_id"     UUID           NOT NULL,
  "video_id"         UUID           NOT NULL,
  "caption"          TEXT           NOT NULL,
  "hashtags"         TEXT[]         NOT NULL DEFAULT '{}',
  "cover_line"       TEXT           NOT NULL,
  "cover_asset_id"   UUID,
  "provider_id"      TEXT           NOT NULL,
  "simulated"        BOOLEAN        NOT NULL DEFAULT false,
  "created_at"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "post_kits_pkey" PRIMARY KEY ("media_version_id"),
  CONSTRAINT "post_kits_media_version_id_fkey" FOREIGN KEY ("media_version_id") REFERENCES "media_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "post_kits_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "post_kits_video_id_idx" ON "post_kits"("video_id");
