-- docs/37 phase D: the suspense music bed, and one reference picture per story character and look.
ALTER TABLE "videos" DROP CONSTRAINT IF EXISTS "videos_music_valid";
ALTER TABLE "videos" ADD CONSTRAINT "videos_music_valid" CHECK ("music" IS NULL OR "music" IN ('calm', 'upbeat', 'cinematic', 'lofi', 'suspense', 'none'));

-- A character's reference picture, drawn once from their look (look_sha = sha256 of the look text) and reused by every
-- scene they appear in, in every chapter. Editing the look gives a new row on next need; the old one stays for history.
CREATE TABLE IF NOT EXISTS "story_character_refs" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "story_id" UUID NOT NULL REFERENCES "stories"("id") ON DELETE CASCADE,
  "character_id" TEXT NOT NULL,
  "look_sha" TEXT NOT NULL,
  "asset_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "story_character_refs_unique" ON "story_character_refs" ("story_id", "character_id", "look_sha");
CREATE INDEX IF NOT EXISTS "story_character_refs_workspace_idx" ON "story_character_refs" ("workspace_id");
