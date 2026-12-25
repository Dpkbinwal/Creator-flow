-- docs/38 §3.4 Dub studio: one approved video → a derived video per language. Each row is one language of one source
-- video: the translation's fit report (per spoken line: source, translated, back-translation, flag), the derived video
-- and the run that voices and renders it.
CREATE TABLE IF NOT EXISTS "dub_jobs" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "project_id" UUID NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "source_video_id" UUID NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  -- The exact master render that was approved (or final) when the dub was asked for.
  "source_media_version_id" UUID,
  -- a script language (packages/shared SCRIPT_LANGUAGES)
  "language" TEXT NOT NULL,
  "target_video_id" UUID REFERENCES "videos"("id") ON DELETE SET NULL,
  "run_id" UUID,
  -- native | same (same = a cloned voice; needs a voice_consents row)
  "voice_mode" TEXT NOT NULL DEFAULT 'native',
  "voice" TEXT,
  "translate_on_screen" BOOLEAN NOT NULL DEFAULT true,
  -- posts | audio_tracks (audio_tracks is stored intent only: publishing as extra YouTube audio tracks is not built)
  "publish_as" TEXT NOT NULL DEFAULT 'posts',
  -- queued | translating | starting | producing | failed
  "status" TEXT NOT NULL DEFAULT 'queued',
  -- [{ n, source, translated, back, ratio, shortened, flag }]
  "fit_report" JSONB,
  "flagged" INTEGER NOT NULL DEFAULT 0,
  "cost_credits" INTEGER NOT NULL DEFAULT 0,
  "provider_id" TEXT,
  "error" TEXT,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "dub_jobs_source_idx" ON "dub_jobs" ("source_video_id", "language");
CREATE INDEX IF NOT EXISTS "dub_jobs_ws_idx" ON "dub_jobs" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "dub_jobs_target_idx" ON "dub_jobs" ("target_video_id");

-- The speaker's recorded consent to clone their voice, kept with the own-voice upload. "Same voice" dubs need one.
CREATE TABLE IF NOT EXISTS "voice_consents" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "speaker_name" TEXT NOT NULL,
  -- the own-voice recording (and the consent statement read in it)
  "voice_asset_id" UUID,
  "recorded_by" UUID,
  "revoked_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "voice_consents_ws_idx" ON "voice_consents" ("workspace_id");

-- A dub's storyboard is a copy of the source's, scene for scene: its own provenance value.
ALTER TABLE "storyboards" DROP CONSTRAINT IF EXISTS "storyboards_source_valid";
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_source_valid" CHECK ("source" IN ('generated', 'edited', 'scene_regenerated', 'dubbed'));
