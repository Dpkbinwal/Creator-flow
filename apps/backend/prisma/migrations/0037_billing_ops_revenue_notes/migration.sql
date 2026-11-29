-- Plans & pricing, Phase 3: invoice actions (manual payment, void, refund / credit notes, account credit), revenue and
-- profit reporting, and staff notes + tags on workspaces.

-- Account credit in the subscription currency, used up by the next charges (after GST: the taxable value is unchanged).
ALTER TABLE "subscriptions" ADD COLUMN "credit_balance" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- Invoices: the account credit used on it (total = what was due after credit), how much was refunded, a staff note.
ALTER TABLE "invoices"
  ADD COLUMN "credit_applied" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "refunded_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "staff_note" TEXT;

-- Credit notes: a refund (money returned) or account credit against an invoice, with its share of the GST.
CREATE SEQUENCE IF NOT EXISTS "credit_note_number_seq";
CREATE TABLE "credit_notes" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "invoice_id" UUID NOT NULL,
  "number" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "currency" TEXT NOT NULL,
  "subtotal" DECIMAL(12,2) NOT NULL,
  "tax_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "tax_lines" JSONB NOT NULL DEFAULT '[]',
  "total" DECIMAL(12,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "credit_notes_number_key" ON "credit_notes"("number");
CREATE INDEX "credit_notes_workspace_id_created_at_idx" ON "credit_notes"("workspace_id", "created_at");
CREATE INDEX "credit_notes_invoice_id_idx" ON "credit_notes"("invoice_id");
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Reports only: rupees per dollar, to put INR revenue next to USD AI cost (null = not set; INR revenue shown apart).
ALTER TABLE "billing_settings" ADD COLUMN "reporting_inr_per_usd" DECIMAL(10,4);

-- Staff-only labels and notes on a customer.
ALTER TABLE "workspaces" ADD COLUMN "staff_tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE TABLE "workspace_notes" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "author_id" UUID,
  "body" TEXT NOT NULL,
  "pinned" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "workspace_notes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "workspace_notes_workspace_id_created_at_idx" ON "workspace_notes"("workspace_id", "created_at");
ALTER TABLE "workspace_notes" ADD CONSTRAINT "workspace_notes_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
