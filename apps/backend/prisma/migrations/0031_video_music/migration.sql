-- G3 (docs/22), FR-REN-02 music swap: a video can pick its own track from the generated library; NULL = the brand
-- kit's music style decides (musicTrackFor). Applied on the next Edit & render.
ALTER TABLE "videos" ADD COLUMN "music" TEXT;
ALTER TABLE "videos" ADD CONSTRAINT "videos_music_valid" CHECK ("music" IS NULL OR "music" IN ('calm', 'upbeat', 'cinematic', 'lofi', 'none'));
