-- NFR-PERF-02: store each snapshot's change since the post's previous snapshot, so analytics reads are indexed sums
-- instead of a window over every post's whole history on each request.
ALTER TABLE "analytics_snapshots" ADD COLUMN "d_views" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "d_likes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "d_comments" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "d_shares" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "d_watch_s" INTEGER NOT NULL DEFAULT 0;
UPDATE "analytics_snapshots" a SET
  "d_views" = x.dv, "d_likes" = x.dl, "d_comments" = x.dc, "d_shares" = x.ds, "d_watch_s" = x.dw
FROM (
  SELECT id,
    GREATEST(views - COALESCE(LAG(views) OVER w, 0), 0) dv, GREATEST(likes - COALESCE(LAG(likes) OVER w, 0), 0) dl,
    GREATEST(comments - COALESCE(LAG(comments) OVER w, 0), 0) dc, GREATEST(shares - COALESCE(LAG(shares) OVER w, 0), 0) ds,
    GREATEST(watch_time_s - COALESCE(LAG(watch_time_s) OVER w, 0), 0) dw
  FROM "analytics_snapshots" WINDOW w AS (PARTITION BY post_id ORDER BY day)
) x WHERE a.id = x.id;
