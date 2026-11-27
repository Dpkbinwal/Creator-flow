-- Phase 8: daily lifetime metric totals per published post (FR-ANL-01); unique(post, day) makes re-pulls idempotent.
-- CreateTable
CREATE TABLE "analytics_snapshots" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "comments" INTEGER NOT NULL DEFAULT 0,
    "shares" INTEGER NOT NULL DEFAULT 0,
    "watch_time_s" INTEGER NOT NULL DEFAULT 0,
    "retention" JSONB,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analytics_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "analytics_snapshots_workspace_id_day_idx" ON "analytics_snapshots"("workspace_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_snapshots_post_id_day_key" ON "analytics_snapshots"("post_id", "day");

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_non_negative" CHECK ("views" >= 0 AND "likes" >= 0 AND "comments" >= 0 AND "shares" >= 0 AND "watch_time_s" >= 0);
