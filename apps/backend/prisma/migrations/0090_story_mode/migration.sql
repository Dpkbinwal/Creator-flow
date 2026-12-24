-- docs/37 Story Mode: a long 16:9 story is a project with a story bible and an outline of chapters; each chapter is
-- one video of that project (videos.story_chapter_no), produced and approved like any other video.
CREATE TABLE IF NOT EXISTS "stories" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE RESTRICT,
  "project_id" UUID NOT NULL UNIQUE REFERENCES "projects"("id") ON DELETE CASCADE,
  "title" TEXT NOT NULL,
  "logline" TEXT NOT NULL,
  "idea" TEXT NOT NULL,
  "genre" TEXT NOT NULL,
  "style" TEXT NOT NULL,
  "language" TEXT NOT NULL DEFAULT 'en',
  "minutes" INTEGER NOT NULL,
  "narrator_voice" TEXT NOT NULL,
  -- {characters:[{id,name,role,look,voice}], places:[{id,name,look}]}
  "bible" JSONB NOT NULL,
  -- [{chapterNo,title,beat,summary,lines:[{speaker,text,caption,place,cast,time,shot,kind}]}]
  "chapters" JSONB NOT NULL,
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "provider_id" TEXT,
  "prompt_version" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "stories_workspace_idx" ON "stories" ("workspace_id", "updated_at");

ALTER TABLE "videos" ADD COLUMN IF NOT EXISTS "story_chapter_no" INTEGER;
