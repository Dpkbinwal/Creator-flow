-- Real refunds through the payment provider (Razorpay Refunds API). A refund credit note records how the money went
-- back (provider = through Razorpay; manual = by bank, recorded only) and, for provider refunds, the provider's refund
-- id and its status: requested (before the call) → pending / processed, or failed (the amount goes back on the invoice).
ALTER TABLE "credit_notes"
  ADD COLUMN "refund_method" TEXT,
  ADD COLUMN "refund_status" TEXT,
  ADD COLUMN "provider_refund_id" TEXT,
  ADD COLUMN "refund_error" TEXT,
  ADD COLUMN "refunded_at" TIMESTAMPTZ(3);
CREATE UNIQUE INDEX "credit_notes_provider_refund_id_key" ON "credit_notes"("provider_refund_id");
-- Refunds recorded before this migration were recorded by hand.
UPDATE "credit_notes" SET "refund_method" = 'manual', "refund_status" = 'processed', "refunded_at" = "created_at" WHERE "kind" = 'refund';
