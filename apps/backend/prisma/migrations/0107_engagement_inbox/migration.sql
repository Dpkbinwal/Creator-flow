-- docs/38 §3.8 Engagement inbox: every comment on every published post, across platforms, in one list. Each comment is
-- sorted (lead | question | praise | needs_care | spam, with a one-line reason) and gets a reply draft in the brand's
-- voice that a person edits and sends. Comments are read every 15 minutes for posts published in the last 30 days
-- (real platform calls only with the optional comment permissions; generated sample comments in simulation).
CREATE TABLE IF NOT EXISTS "comments" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "post_id" UUID NOT NULL REFERENCES "posts"("id") ON DELETE CASCADE,
  "video_id" UUID NOT NULL,
  -- youtube | instagram | facebook | threads
  "platform" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  -- null = a top-level comment on the post
  "parent_external_id" TEXT,
  "author_name" TEXT NOT NULL,
  "author_handle" TEXT,
  "text" TEXT NOT NULL,
  "published_at" TIMESTAMPTZ(3) NOT NULL,
  -- lead | question | praise | needs_care | spam; null until sorted
  "intent" TEXT,
  "reason" TEXT,
  -- ai | rules
  "sorted_by" TEXT,
  -- new | replied | hidden | dismissed
  "status" TEXT NOT NULL DEFAULT 'new',
  -- The editable draft (empty for spam), then the text that was actually sent.
  "reply_draft" TEXT NOT NULL DEFAULT '',
  "reply_text" TEXT,
  "reply_external_id" TEXT,
  -- Set while a reply is being posted, so two clicks never post twice.
  "reply_claimed_at" TIMESTAMPTZ(3),
  "replied_at" TIMESTAMPTZ(3),
  "replied_by" UUID,
  "lead_sent_at" TIMESTAMPTZ(3),
  "lead_sent_by" UUID,
  -- Generated sample comment (simulation), never a real person.
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "comments_platform_external_id_key" ON "comments" ("platform", "external_id");
CREATE INDEX IF NOT EXISTS "comments_ws_published_idx" ON "comments" ("workspace_id", "published_at" DESC);
CREATE INDEX IF NOT EXISTS "comments_ws_client_idx" ON "comments" ("workspace_id", "client_id", "status");
CREATE INDEX IF NOT EXISTS "comments_post_idx" ON "comments" ("post_id");
CREATE INDEX IF NOT EXISTS "comments_unsorted_idx" ON "comments" ("workspace_id") WHERE "intent" IS NULL;

-- The inbox is off until an admin turns it on (turning it on is also what makes new connections ask the platforms for
-- the optional comment permissions). Clients can be left out one by one.
CREATE TABLE IF NOT EXISTS "inbox_settings" (
  "workspace_id" UUID PRIMARY KEY REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "disabled_client_ids" UUID[] NOT NULL DEFAULT '{}',
  "last_fetched_at" TIMESTAMPTZ(3),
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
