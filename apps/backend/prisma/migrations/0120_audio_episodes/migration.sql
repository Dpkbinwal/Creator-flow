-- docs/39 Audio Mode: a podcast-style episode is an audio project (projects.kind = 'audio') with one video. The
-- episode's lines, in segments, are that video's script; one run speaks, mixes, masters and renders it.
CREATE TABLE IF NOT EXISTS "episodes" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE RESTRICT,
  "project_id" UUID NOT NULL UNIQUE REFERENCES "projects"("id") ON DELETE CASCADE,
  "video_id" UUID NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  "title" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "format" TEXT NOT NULL,
  "language" TEXT NOT NULL DEFAULT 'en',
  "minutes" INTEGER NOT NULL,
  "music" TEXT NOT NULL DEFAULT 'calm',
  -- [{id:'h1',name,role,voice}]
  "hosts" JSONB NOT NULL,
  -- [{segmentNo,title,kind,lines:[{speaker,text}]}]
  "segments" JSONB NOT NULL,
  -- the produced episode, written by the run's edit step: {mediaVersionId,mp3AssetId,durationMs,lufs,truePeak,chapters,showNotes,music}
  "master" JSONB,
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "provider_id" TEXT,
  "prompt_version" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "episodes_format_valid" CHECK ("format" IN ('solo', 'interview', 'cohost', 'narrative')),
  CONSTRAINT "episodes_minutes_range" CHECK ("minutes" BETWEEN 3 AND 15),
  CONSTRAINT "episodes_music_valid" CHECK ("music" IN ('calm', 'upbeat', 'cinematic', 'lofi', 'suspense', 'none'))
);
CREATE INDEX IF NOT EXISTS "episodes_workspace_idx" ON "episodes" ("workspace_id", "updated_at");
CREATE INDEX IF NOT EXISTS "episodes_video_idx" ON "episodes" ("video_id");
