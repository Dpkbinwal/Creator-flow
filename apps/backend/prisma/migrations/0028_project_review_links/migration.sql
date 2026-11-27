-- Multi-video projects, P5 (docs/23 §4.3, ADR-013): one review link per project for the client (every video waiting for
-- review and every late video), and the daily "videos to review" e-mail of schedules in client-approval mode.
CREATE TABLE "project_review_links" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "client_email" TEXT,
    "message" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_review_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_review_links_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "project_review_links_token_hash_key" ON "project_review_links"("token_hash");
CREATE INDEX "project_review_links_project_id_idx" ON "project_review_links"("project_id");
CREATE INDEX "project_review_links_workspace_id_idx" ON "project_review_links"("workspace_id");

ALTER TABLE "posting_schedules" ADD COLUMN "digest_sent_at" TIMESTAMPTZ(3);
