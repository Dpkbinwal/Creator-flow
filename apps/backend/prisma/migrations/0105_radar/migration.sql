-- docs/38 §3.6 Trend and competitor radar: a client's competitors (public accounts on YouTube, Instagram, Facebook or
-- Threads) and their recent public posts with view counts. A post whose views are at least 1.5x the channel's median
-- over its latest 30 posts (5 posts minimum) is an outlier; "why it worked" is a cached note per outlier. "Make our
-- take" turns a post into a content idea (taken_idea_id), once per post.
CREATE TABLE IF NOT EXISTS "competitors" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  -- youtube | instagram | facebook | threads
  "platform" TEXT NOT NULL,
  -- As the team typed it, normalised: "@handle", a channel id or a profile address.
  "handle" TEXT NOT NULL,
  "url" TEXT,
  -- YouTube: the UC… channel id once resolved.
  "external_id" TEXT,
  "name" TEXT NOT NULL,
  -- active | manual (no public API for its stats yet) | error
  "status" TEXT NOT NULL DEFAULT 'active',
  -- The stored posts are generated sample data (simulation or no YouTube API key), never shown as real numbers.
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "last_polled_at" TIMESTAMPTZ(3),
  "error" TEXT,
  "fail_count" INTEGER NOT NULL DEFAULT 0,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "competitors_client_platform_handle_key" ON "competitors" ("client_id", "platform", "handle");
CREATE INDEX IF NOT EXISTS "competitors_ws_idx" ON "competitors" ("workspace_id");
CREATE INDEX IF NOT EXISTS "competitors_poll_idx" ON "competitors" ("status", "last_polled_at");

CREATE TABLE IF NOT EXISTS "competitor_posts" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "competitor_id" UUID NOT NULL REFERENCES "competitors"("id") ON DELETE CASCADE,
  "external_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "url" TEXT,
  "published_at" TIMESTAMPTZ(3) NOT NULL,
  "views" INTEGER NOT NULL DEFAULT 0,
  "likes" INTEGER,
  "comments" INTEGER,
  -- views / the channel's median over its latest 30 posts (NULL below 5 posts or outside the window).
  "median_ratio" DOUBLE PRECISION,
  "is_outlier" BOOLEAN NOT NULL DEFAULT false,
  -- { text, tags[], by: ai | rules, simulated }: written once per outlier, then kept.
  "why" JSONB,
  "taken_idea_id" UUID,
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "competitor_posts_competitor_external_key" ON "competitor_posts" ("competitor_id", "external_id");
CREATE INDEX IF NOT EXISTS "competitor_posts_recent_idx" ON "competitor_posts" ("competitor_id", "published_at" DESC);
CREATE INDEX IF NOT EXISTS "competitor_posts_ws_idx" ON "competitor_posts" ("workspace_id");
