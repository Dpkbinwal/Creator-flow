-- docs/29 §9: the performance learning loop. Migration numbers 0050–0059 are left for the parallel session (docs/21).
-- video_features: what was actually posted (one row per media version), written once, never guessed later.
-- post_features: when and how it was posted. post_outcomes: numbers frozen at 72 h / 7 d / 30 d, each scored against
-- the account's own recent posts. client_playbooks: versioned per-client results the team can read, edit and pin.

ALTER TABLE "clients" ADD COLUMN "content_goal" TEXT NOT NULL DEFAULT 'reach';
ALTER TABLE "clients" ADD CONSTRAINT "clients_content_goal_valid" CHECK ("content_goal" IN ('reach', 'community', 'conversion'));

-- The script step now reports its hook type (question, bold_claim, …). NULL for older and hand-written scripts.
ALTER TABLE "scripts" ADD COLUMN "hook_type" TEXT;

CREATE TABLE "video_features" (
  "media_version_id" UUID        NOT NULL,
  "workspace_id"     UUID        NOT NULL,
  "client_id"        UUID        NOT NULL,
  "video_id"         UUID        NOT NULL,
  "hook_type"        TEXT,
  "hook_type_source" TEXT        NOT NULL DEFAULT 'script',
  "hook_text"        TEXT,
  "hook_ms"          INTEGER,
  "duration_ms"      INTEGER     NOT NULL,
  "scene_count"      INTEGER,
  "avg_shot_ms"      INTEGER,
  "video_mode"       TEXT,
  "caption_style"    TEXT,
  "voice"            TEXT,
  "music"            TEXT,
  "language"         TEXT,
  "format"           TEXT,
  "prompt_version"   TEXT,
  "provider_id"      TEXT,
  "created_at"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "video_features_pkey" PRIMARY KEY ("media_version_id"),
  CONSTRAINT "video_features_media_version_id_fkey" FOREIGN KEY ("media_version_id") REFERENCES "media_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "video_features_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "video_features_client_id_idx" ON "video_features"("client_id");

CREATE TABLE "post_features" (
  "post_id"        UUID        NOT NULL,
  "workspace_id"   UUID        NOT NULL,
  "client_id"      UUID        NOT NULL,
  "platform"       TEXT        NOT NULL,
  "local_hour"     INTEGER     NOT NULL,
  "weekday"        INTEGER     NOT NULL,
  "timezone"       TEXT        NOT NULL,
  "caption_len"    INTEGER     NOT NULL,
  "hashtag_count"  INTEGER     NOT NULL,
  "ai_disclosure"  BOOLEAN     NOT NULL,
  "created_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "post_features_pkey" PRIMARY KEY ("post_id"),
  CONSTRAINT "post_features_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "post_features_hour_valid" CHECK ("local_hour" BETWEEN 0 AND 23),
  CONSTRAINT "post_features_weekday_valid" CHECK ("weekday" BETWEEN 0 AND 6)
);

CREATE TABLE "post_outcomes" (
  "id"             UUID        NOT NULL,
  "workspace_id"   UUID        NOT NULL,
  "client_id"      UUID        NOT NULL,
  "account_id"     UUID        NOT NULL,
  "post_id"        UUID        NOT NULL,
  "platform"       TEXT        NOT NULL,
  "window"         TEXT        NOT NULL,
  "as_of_day"      DATE        NOT NULL,
  "views"          INTEGER     NOT NULL,
  "likes"          INTEGER     NOT NULL,
  "comments"       INTEGER     NOT NULL,
  "shares"         INTEGER     NOT NULL,
  "watch_time_s"   INTEGER     NOT NULL,
  "engagement_rate" DOUBLE PRECISION NOT NULL,
  "share_rate"     DOUBLE PRECISION NOT NULL,
  "watch_per_view" DOUBLE PRECISION NOT NULL,
  "score"          DOUBLE PRECISION NOT NULL,
  "baseline_n"     INTEGER     NOT NULL,
  "goal"           TEXT        NOT NULL,
  "metric_def"     TEXT        NOT NULL,
  "frozen_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "post_outcomes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "post_outcomes_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "post_outcomes_window_valid" CHECK ("window" IN ('72h', '7d', '30d'))
);
CREATE UNIQUE INDEX "post_outcomes_post_id_window_key" ON "post_outcomes"("post_id", "window");
CREATE INDEX "post_outcomes_account_id_window_as_of_day_idx" ON "post_outcomes"("account_id", "window", "as_of_day");
CREATE INDEX "post_outcomes_client_id_window_idx" ON "post_outcomes"("client_id", "window");

CREATE TABLE "client_playbooks" (
  "id"           UUID        NOT NULL,
  "workspace_id" UUID        NOT NULL,
  "client_id"    UUID        NOT NULL,
  "version"      INTEGER     NOT NULL,
  "status"       TEXT        NOT NULL,
  "goal"         TEXT        NOT NULL,
  "sample_size"  INTEGER     NOT NULL,
  "pending"      INTEGER     NOT NULL DEFAULT 0,
  "insights"     JSONB       NOT NULL DEFAULT '[]',
  "arms"         JSONB       NOT NULL DEFAULT '[]',
  "notes"        TEXT,
  "pinned"       BOOLEAN     NOT NULL DEFAULT false,
  "edited_by"    UUID,
  "edited_at"    TIMESTAMPTZ(3),
  "generated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_playbooks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_playbooks_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_playbooks_status_valid" CHECK ("status" IN ('not_enough_data', 'ready'))
);
CREATE UNIQUE INDEX "client_playbooks_client_id_version_key" ON "client_playbooks"("client_id", "version");
CREATE INDEX "client_playbooks_workspace_id_idx" ON "client_playbooks"("workspace_id");
