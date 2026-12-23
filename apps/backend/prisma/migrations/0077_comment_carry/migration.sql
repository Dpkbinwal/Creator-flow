-- docs/35 G12: an open comment carried over from an earlier version of the video ("from v1").
ALTER TABLE "review_comments" ADD COLUMN IF NOT EXISTS "from_version" INTEGER;
