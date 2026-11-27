-- Phase 3: AI gateway — keys, routes, quotas, budgets + holds, alerts (docs/07 §7, docs/08 §3.6, FR-AI-*, FR-BUD-*).
-- CreateEnum
CREATE TYPE "BudgetScope" AS ENUM ('workspace', 'client', 'run');

-- CreateEnum
CREATE TYPE "HoldStatus" AS ENUM ('held', 'settled', 'released');

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "ai_monthly_cap" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN     "ai_monthly_cap" DECIMAL(12,2) NOT NULL DEFAULT 60,
ADD COLUMN     "ai_run_cap" DECIMAL(12,2) NOT NULL DEFAULT 6;

-- CreateTable
CREATE TABLE "provider_keys" (
    "workspace_id" UUID NOT NULL,
    "provider_id" TEXT NOT NULL,
    "secret_enc" TEXT NOT NULL,
    "masked" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provider_keys_pkey" PRIMARY KEY ("workspace_id","provider_id")
);

-- CreateTable
CREATE TABLE "ai_routes" (
    "workspace_id" UUID NOT NULL,
    "capability" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "provider_ids" TEXT[],
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_routes_pkey" PRIMARY KEY ("workspace_id","capability")
);

-- CreateTable
CREATE TABLE "provider_quotas" (
    "workspace_id" UUID NOT NULL,
    "provider_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "provider_quotas_pkey" PRIMARY KEY ("workspace_id","provider_id","day")
);

-- CreateTable
CREATE TABLE "budgets" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "scope" "BudgetScope" NOT NULL,
    "scope_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "cap" DECIMAL(12,2),
    "spent" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "held" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "alert_80_at" TIMESTAMPTZ(3),
    "alert_100_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budget_holds" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "run_id" UUID,
    "step_id" UUID,
    "task_id" UUID,
    "provider_id" TEXT NOT NULL,
    "budget_ids" UUID[],
    "estimate" DECIMAL(12,6) NOT NULL,
    "actual" DECIMAL(12,6),
    "status" "HoldStatus" NOT NULL DEFAULT 'held',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "budget_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "payload" JSONB,
    "dedupe_key" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),

    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "budgets_workspace_id_period_idx" ON "budgets"("workspace_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "budgets_scope_scope_id_period_key" ON "budgets"("scope", "scope_id", "period");

-- CreateIndex
CREATE INDEX "budget_holds_status_created_at_idx" ON "budget_holds"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "alerts_dedupe_key_key" ON "alerts"("dedupe_key");

-- CreateIndex
CREATE INDEX "alerts_workspace_id_at_idx" ON "alerts"("workspace_id", "at");


-- Guard rails the app relies on (a bug can't produce negative spend, a negative hold, or an unknown mode).
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_amounts_nonneg" CHECK ("spent" >= 0 AND "held" >= 0 AND ("cap" IS NULL OR "cap" >= 0));
ALTER TABLE "budget_holds" ADD CONSTRAINT "budget_holds_estimate_nonneg" CHECK ("estimate" >= 0 AND ("actual" IS NULL OR "actual" >= 0));
ALTER TABLE "ai_routes" ADD CONSTRAINT "ai_routes_mode_valid" CHECK ("mode" IN ('local', 'cloud_free', 'cloud_paid'));
ALTER TABLE "ai_routes" ADD CONSTRAINT "ai_routes_capability_valid" CHECK ("capability" IN ('text', 'image', 'speech', 'transcribe', 'video', 'motion_html'));
ALTER TABLE "provider_quotas" ADD CONSTRAINT "provider_quotas_used_nonneg" CHECK ("used" >= 0);
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_ai_caps_nonneg" CHECK ("ai_monthly_cap" >= 0 AND "ai_run_cap" >= 0);
