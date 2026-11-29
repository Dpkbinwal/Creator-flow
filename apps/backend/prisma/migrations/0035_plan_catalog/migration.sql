-- Admin → Plans & pricing (Phase 1): an editable plan catalog, editable trial settings, and per-subscription prices.
-- plan_catalog holds only what a super admin changed; the code defaults (PLAN_DEFAULTS) fill the rest.
CREATE TABLE "plan_catalog" (
  "plan_id" TEXT NOT NULL,
  "data" JSONB NOT NULL,
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "plan_catalog_pkey" PRIMARY KEY ("plan_id")
);

CREATE TABLE "billing_settings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "trial_days" INTEGER NOT NULL DEFAULT 14,
  "trial_plan" TEXT NOT NULL DEFAULT 'agency',
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "billing_settings_pkey" PRIMARY KEY ("id")
);

-- price_usd: the plan price locked for the current period (set when charged); null = the catalog price.
-- custom_price_usd: a negotiated price set by platform staff; wins over both.
ALTER TABLE "subscriptions" ADD COLUMN "price_usd" DECIMAL(10,2), ADD COLUMN "custom_price_usd" DECIMAL(10,2);

-- Lock today's prices for paying subscribers, so a later catalog change reaches them only at renewal.
UPDATE "subscriptions" SET "price_usd" = CASE "plan_id" WHEN 'free' THEN 0 WHEN 'starter' THEN 29 WHEN 'creator' THEN 79 WHEN 'agency' THEN 249 END
WHERE "status" IN ('active', 'past_due') AND "plan_id" IN ('free', 'starter', 'creator', 'agency');
