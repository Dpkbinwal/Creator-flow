-- G1 (docs/22). FR-AI-07: per-workspace provider price and daily-limit overrides on top of the code catalog.
-- FR-MOT-02: a project can prefer a Motion HTML writer over the workspace route.
CREATE TABLE "provider_overrides" (
    "workspace_id" UUID NOT NULL,
    "provider_id" TEXT NOT NULL,
    "price" JSONB,
    "rpd" INTEGER,
    "has_rpd" BOOLEAN NOT NULL DEFAULT false,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provider_overrides_pkey" PRIMARY KEY ("workspace_id","provider_id")
);
ALTER TABLE "provider_overrides" ADD CONSTRAINT "provider_overrides_rpd_nonneg" CHECK ("rpd" IS NULL OR "rpd" >= 0);

ALTER TABLE "projects" ADD COLUMN "motion_writer" TEXT;
