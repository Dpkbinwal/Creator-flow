-- Multi-tenant SaaS (docs/16 ADR-010): platform roles, workspace lifecycle, per-workspace deactivation, email invites,
-- verify/reset tokens, and support-mode (impersonation) sessions.
CREATE TYPE "PlatformRole" AS ENUM ('none', 'support', 'superadmin');
CREATE TYPE "WorkspaceStatus" AS ENUM ('active', 'suspended', 'deleted');

ALTER TABLE "sessions" ADD COLUMN "impersonation_reason" TEXT,
ADD COLUMN "impersonator_user_id" UUID,
ADD COLUMN "read_only" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "workspace_id" DROP NOT NULL;

ALTER TABLE "users" ADD COLUMN "email_verified_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP, -- admin-created users count as verified; self-signup sets NULL
ADD COLUMN "last_workspace_id" UUID,
ADD COLUMN "platform_role" "PlatformRole" NOT NULL DEFAULT 'none';

ALTER TABLE "workspace_members" ADD COLUMN "deactivated_at" TIMESTAMPTZ(3),
ADD COLUMN "invited_by_id" UUID,
ADD COLUMN "last_active_at" TIMESTAMPTZ(3);

ALTER TABLE "workspaces" ADD COLUMN "created_via" TEXT NOT NULL DEFAULT 'seed',
ADD COLUMN "limit_overrides" JSONB,
ADD COLUMN "status" "WorkspaceStatus" NOT NULL DEFAULT 'active',
ADD COLUMN "suspend_reason" TEXT,
ADD COLUMN "suspended_at" TIMESTAMPTZ(3);

CREATE TABLE "invites" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "role" "MemberRole" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "invited_by_id" UUID,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invites_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "auth_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "invites_token_hash_key" ON "invites"("token_hash");
CREATE INDEX "invites_workspace_id_idx" ON "invites"("workspace_id");
CREATE INDEX "invites_email_idx" ON "invites"("email");
CREATE UNIQUE INDEX "auth_tokens_token_hash_key" ON "auth_tokens"("token_hash");
CREATE INDEX "auth_tokens_user_id_purpose_idx" ON "auth_tokens"("user_id", "purpose");
CREATE INDEX "sessions_workspace_id_idx" ON "sessions"("workspace_id");

ALTER TABLE "invites" ADD CONSTRAINT "invites_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------- backfill ----------
-- Existing accounts were created by an admin (or the seed), so their email counts as verified.
UPDATE "users" SET "email_verified_at" = "created_at";

-- Deactivation used to be global; it now belongs to each membership. A user-level ban stays only for the super admin.
UPDATE "workspace_members" m SET "deactivated_at" = u."deactivated_at"
  FROM "users" u WHERE u."id" = m."user_id" AND u."deactivated_at" IS NOT NULL;
UPDATE "users" SET "deactivated_at" = NULL WHERE "deactivated_at" IS NOT NULL;

-- Every workspace gets an owner: its earliest active admin (or earliest admin if all are deactivated).
UPDATE "workspace_members" m SET "role" = 'owner'
  FROM (
    SELECT DISTINCT ON ("workspace_id") "workspace_id", "user_id"
    FROM "workspace_members" WHERE "role" = 'admin'
    ORDER BY "workspace_id", ("deactivated_at" IS NOT NULL), "created_at"
  ) first_admin
  WHERE m."workspace_id" = first_admin."workspace_id" AND m."user_id" = first_admin."user_id";
