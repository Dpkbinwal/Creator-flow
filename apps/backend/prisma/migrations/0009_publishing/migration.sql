-- Phase 7: social accounts (encrypted tokens), posts, the crash-safe publish attempt state machine, and the simulated platforms' store.
-- CreateTable
CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "platform" "Platform" NOT NULL,
    "external_id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "handle" TEXT,
    "access_token_enc" TEXT,
    "refresh_token_enc" TEXT,
    "expires_at" TIMESTAMPTZ(3),
    "scopes" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'connected',
    "status_reason" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "sim_config" JSONB,
    "connected_by" UUID,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "run_id" UUID,
    "media_version_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "platform" "Platform" NOT NULL,
    "title" TEXT,
    "caption" TEXT NOT NULL DEFAULT '',
    "hashtags" TEXT[],
    "cover_asset_id" UUID,
    "visibility" TEXT NOT NULL DEFAULT 'public',
    "first_comment" TEXT,
    "publish_at" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "hold_reason" TEXT,
    "next_try_at" TIMESTAMPTZ(3),
    "external_post_id" TEXT,
    "permalink" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "error" TEXT,
    "simulate" JSONB,
    "dispatch_seq" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publish_attempts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "media_version_id" UUID NOT NULL,
    "platform" "Platform" NOT NULL,
    "account_id" UUID NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'initiated',
    "tag" TEXT NOT NULL,
    "upload_uri" TEXT,
    "container_id" TEXT,
    "external_post_id" TEXT,
    "error_class" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "events" JSONB NOT NULL DEFAULT '[]',
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publish_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sim_platform_posts" (
    "id" UUID NOT NULL,
    "platform" "Platform" NOT NULL,
    "account_external_id" TEXT NOT NULL,
    "container_id" TEXT NOT NULL,
    "external_id" TEXT,
    "tag" TEXT NOT NULL,
    "title" TEXT,
    "caption" TEXT NOT NULL DEFAULT '',
    "asset_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'container',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "sim_platform_posts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_accounts_workspace_id_client_id_idx" ON "social_accounts"("workspace_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_platform_external_id_key" ON "social_accounts"("platform", "external_id");

-- CreateIndex
CREATE INDEX "posts_workspace_id_publish_at_idx" ON "posts"("workspace_id", "publish_at");

-- CreateIndex
CREATE INDEX "posts_status_next_try_at_idx" ON "posts"("status", "next_try_at");

-- CreateIndex
CREATE UNIQUE INDEX "publish_attempts_post_id_key" ON "publish_attempts"("post_id");

-- CreateIndex
CREATE UNIQUE INDEX "publish_attempts_idempotency_key_key" ON "publish_attempts"("idempotency_key");

-- CreateIndex
CREATE INDEX "publish_attempts_state_updated_at_idx" ON "publish_attempts"("state", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "sim_platform_posts_container_id_key" ON "sim_platform_posts"("container_id");

-- CreateIndex
CREATE UNIQUE INDEX "sim_platform_posts_external_id_key" ON "sim_platform_posts"("external_id");

-- CreateIndex
CREATE INDEX "sim_platform_posts_platform_account_external_id_tag_idx" ON "sim_platform_posts"("platform", "account_external_id", "tag");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "social_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_attempts" ADD CONSTRAINT "publish_attempts_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integrity (docs/08, docs/07 §7.3)
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_status_valid" CHECK ("status" IN ('connected', 'expiring', 'needs_reconnect', 'disconnected'));
ALTER TABLE "posts" ADD CONSTRAINT "posts_status_valid" CHECK ("status" IN ('scheduled', 'queued', 'uploading', 'processing', 'published', 'failed', 'held', 'needs_decision', 'cancelled'));
ALTER TABLE "posts" ADD CONSTRAINT "posts_visibility_valid" CHECK ("visibility" IN ('public', 'unlisted', 'private'));
ALTER TABLE "posts" ADD CONSTRAINT "posts_published_has_id" CHECK ("status" <> 'published' OR ("external_post_id" IS NOT NULL AND "published_at" IS NOT NULL));
-- One live post per version + account (a cancelled one can be replaced).
CREATE UNIQUE INDEX "posts_one_live_per_version_account" ON "posts"("media_version_id", "account_id") WHERE "status" <> 'cancelled';
ALTER TABLE "publish_attempts" ADD CONSTRAINT "publish_attempts_state_valid" CHECK ("state" IN ('initiated', 'uploading', 'processing', 'published', 'failed'));
ALTER TABLE "publish_attempts" ADD CONSTRAINT "publish_attempts_published_has_id" CHECK ("state" <> 'published' OR "external_post_id" IS NOT NULL);
-- FR-PUB-06: a second published row for the same version, platform and account is impossible.
CREATE UNIQUE INDEX "publish_attempts_one_published" ON "publish_attempts"("media_version_id", "platform", "account_id") WHERE "state" = 'published';

-- Worker leases: the database is the publish queue (claim with FOR UPDATE SKIP LOCKED; an expired lease means the worker died).
ALTER TABLE "posts" ADD COLUMN "lease_until" TIMESTAMPTZ(3);
ALTER TABLE "posts" ADD COLUMN "lease_owner" TEXT;
