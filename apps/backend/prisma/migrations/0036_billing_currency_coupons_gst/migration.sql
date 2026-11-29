-- Plans & pricing, Phase 2: per-customer currency (USD / INR), yearly billing, coupons, GST tax invoices.

-- Subscriptions: prices are now in the subscription currency (they were USD-only in 0035).
ALTER TABLE "subscriptions" RENAME COLUMN "price_usd" TO "price";
ALTER TABLE "subscriptions" RENAME COLUMN "custom_price_usd" TO "custom_price";
ALTER TABLE "subscriptions"
  ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'USD',
  ADD COLUMN "billing_interval" TEXT NOT NULL DEFAULT 'month',
  ADD COLUMN "scheduled_interval" TEXT,
  ADD COLUMN "coupon_id" UUID,
  ADD COLUMN "coupon_periods_left" INTEGER;

-- Invoices: currency, subtotal before tax, GST lines, and the buyer / seller as they were when issued.
ALTER TABLE "invoices"
  ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'USD',
  ADD COLUMN "subtotal" DECIMAL(12,2),
  ADD COLUMN "tax_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "tax_lines" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "buyer" JSONB,
  ADD COLUMN "seller" JSONB;
UPDATE "invoices" SET "subtotal" = "total";
ALTER TABLE "invoices" ALTER COLUMN "subtotal" SET NOT NULL;

-- Coupons are platform-wide (created by CreatorFlow staff); redemptions belong to a workspace.
CREATE TABLE "coupons" (
  "id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "description" TEXT,
  "kind" TEXT NOT NULL,
  "percent_off" DECIMAL(5,2),
  "amount_off_usd" DECIMAL(12,2),
  "amount_off_inr" DECIMAL(12,2),
  "duration_periods" INTEGER,
  "max_redemptions" INTEGER,
  "redemptions" INTEGER NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ(3),
  "plan_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "intervals" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "coupons_code_key" ON "coupons"("code");

CREATE TABLE "coupon_redemptions" (
  "id" UUID NOT NULL,
  "coupon_id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "redeemed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "coupon_redemptions_coupon_id_workspace_id_key" ON "coupon_redemptions"("coupon_id", "workspace_id");
CREATE INDEX "coupon_redemptions_workspace_id_idx" ON "coupon_redemptions"("workspace_id");
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Who the workspace bills to (GST: Indian state, optional GSTIN). No profile = billed in USD, no GST.
CREATE TABLE "billing_profiles" (
  "workspace_id" UUID NOT NULL,
  "legal_name" TEXT NOT NULL,
  "country" TEXT NOT NULL,
  "state" TEXT,
  "gstin" TEXT,
  "address" TEXT,
  "postal_code" TEXT,
  "email" TEXT,
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "billing_profiles_pkey" PRIMARY KEY ("workspace_id")
);
ALTER TABLE "billing_profiles" ADD CONSTRAINT "billing_profiles_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The seller (CreatorFlow) on tax invoices, and the GST rate.
ALTER TABLE "billing_settings"
  ADD COLUMN "gst_rate_pct" DECIMAL(5,2) NOT NULL DEFAULT 18,
  ADD COLUMN "seller_legal_name" TEXT,
  ADD COLUMN "seller_gstin" TEXT,
  ADD COLUMN "seller_state" TEXT,
  ADD COLUMN "seller_address" TEXT;
