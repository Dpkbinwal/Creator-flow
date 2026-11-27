-- GA: AI-content disclosure on posts (NFR-CMP-04), launch checklist sign-offs and the go-live decision, UAT feedback
-- per video (test strategy §8), platform data-deletion requests (Meta data deletion callback).
ALTER TABLE "posts" ADD COLUMN "ai_disclosure" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "sim_platform_posts" ADD COLUMN "synthetic" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "launch_items" (
    "workspace_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "note" TEXT,
    "by_user_id" UUID,
    "by_name" TEXT,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "launch_items_pkey" PRIMARY KEY ("workspace_id", "key"),
    CONSTRAINT "launch_items_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "uat_feedback" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "media_version_id" UUID,
    "user_id" UUID NOT NULL,
    "usable" BOOLEAN NOT NULL,
    "minutes" INTEGER NOT NULL,
    "approval_clear" BOOLEAN,
    "had_errors" BOOLEAN NOT NULL,
    "errors" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "uat_feedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "uat_feedback_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "uat_feedback_project_id_user_id_key" ON "uat_feedback"("project_id", "user_id");
CREATE INDEX "uat_feedback_workspace_id_created_at_idx" ON "uat_feedback"("workspace_id", "created_at");

CREATE TABLE "data_deletion_requests" (
    "id" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "platform_user_id" TEXT NOT NULL,
    "confirmation_code" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "accounts" INTEGER NOT NULL DEFAULT 0,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    CONSTRAINT "data_deletion_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "data_deletion_requests_confirmation_code_key" ON "data_deletion_requests"("confirmation_code");
