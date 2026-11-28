-- G3 (docs/22), FR-REN-02 trim: per scene, cut the start and/or end of its clip in the final assembly only
-- ([{sceneNo, startMs, endMs}], NULL/[] = none). The voice is unchanged; later scenes move up and the last frame holds.
ALTER TABLE "videos" ADD COLUMN "scene_trims" JSONB;
ALTER TABLE "videos" ADD CONSTRAINT "videos_scene_trims_array" CHECK ("scene_trims" IS NULL OR jsonb_typeof("scene_trims") = 'array');
