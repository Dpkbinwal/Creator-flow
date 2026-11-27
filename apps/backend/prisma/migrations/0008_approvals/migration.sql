-- Phase 6: client approval bound to one media version + its SHA-256; review links (token hashes only); timestamped comments.
-- CreateTable
CREATE TABLE "approvals" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID,
    "media_version_id" UUID NOT NULL,
    "sha256" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "due_at" TIMESTAMPTZ(3),
    "message" TEXT,
    "client_email" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "decided_by_name" TEXT,
    "decision_comment" TEXT,
    "voided_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_links" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_comments" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "at_ms" INTEGER NOT NULL,
    "author_kind" TEXT NOT NULL,
    "author_name" TEXT NOT NULL,
    "author_id" UUID,
    "body" TEXT NOT NULL,
    "parent_id" UUID,
    "is_decision" BOOLEAN NOT NULL DEFAULT false,
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_comments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approvals_media_version_id_idx" ON "approvals"("media_version_id");

-- CreateIndex
CREATE INDEX "approvals_workspace_id_status_due_at_idx" ON "approvals"("workspace_id", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "review_links_token_hash_key" ON "review_links"("token_hash");

-- CreateIndex
CREATE INDEX "review_links_approval_id_idx" ON "review_links"("approval_id");

-- CreateIndex
CREATE INDEX "review_comments_approval_id_at_ms_idx" ON "review_comments"("approval_id", "at_ms");

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_media_version_id_fkey" FOREIGN KEY ("media_version_id") REFERENCES "media_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_links" ADD CONSTRAINT "review_links_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approvals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approvals"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integrity (docs/08): valid states, one live approval per version, decisions carry who/when.
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_status_valid" CHECK ("status" IN ('pending', 'changes_requested', 'approved', 'void'));
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_has_who" CHECK ("status" NOT IN ('approved', 'changes_requested') OR ("decided_at" IS NOT NULL AND "decided_by_name" IS NOT NULL));
CREATE UNIQUE INDEX "approvals_one_live_per_version" ON "approvals"("media_version_id") WHERE "status" <> 'void';
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_author_kind_valid" CHECK ("author_kind" IN ('client', 'team'));
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_at_ms_valid" CHECK ("at_ms" >= 0);
