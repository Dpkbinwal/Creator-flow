-- docs/34 Phase 3: credits on top of plans. One wallet per workspace (plan credits this period + purchased credits,
-- and what runs in progress have set aside), an append-only ledger (every change, unique per idempotency key, so a
-- retried call is never charged twice), one hold per run (estimate at start, spent down per paid call, the rest
-- released when the run ends), and credit-pack purchases (one per paid checkout).

CREATE TABLE "credit_wallets" (
  "workspace_id"    UUID           NOT NULL,
  "plan_balance"    INTEGER        NOT NULL DEFAULT 0,
  "pack_balance"    INTEGER        NOT NULL DEFAULT 0,
  "held"            INTEGER        NOT NULL DEFAULT 0,
  "plan_period_end" TIMESTAMPTZ(3),
  "updated_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_wallets_pkey" PRIMARY KEY ("workspace_id"),
  CONSTRAINT "credit_wallets_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "credit_wallets_plan_balance_min" CHECK ("plan_balance" >= 0),
  CONSTRAINT "credit_wallets_held_min" CHECK ("held" >= 0)
);

CREATE TABLE "credit_ledger" (
  "id"              UUID           NOT NULL,
  "workspace_id"    UUID           NOT NULL,
  "kind"            TEXT           NOT NULL,
  "credits"         INTEGER        NOT NULL,
  "plan_after"      INTEGER        NOT NULL,
  "pack_after"      INTEGER        NOT NULL,
  "held_after"      INTEGER        NOT NULL,
  "run_id"          UUID,
  "pack_id"         TEXT,
  "cost_usd"        DECIMAL(12,6),
  "reason"          TEXT           NOT NULL,
  "idempotency_key" TEXT           NOT NULL,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_ledger_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "credit_ledger_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "credit_ledger_kind_valid" CHECK ("kind" IN ('grant', 'expire', 'purchase', 'hold', 'release', 'spend', 'refund', 'adjust'))
);
CREATE UNIQUE INDEX "credit_ledger_idempotency_key_key" ON "credit_ledger"("idempotency_key");
CREATE INDEX "credit_ledger_workspace_id_created_at_idx" ON "credit_ledger"("workspace_id", "created_at");
CREATE INDEX "credit_ledger_run_id_idx" ON "credit_ledger"("run_id");

CREATE TABLE "credit_holds" (
  "run_id"       UUID           NOT NULL,
  "workspace_id" UUID           NOT NULL,
  "credits"      INTEGER        NOT NULL,
  "remaining"    INTEGER        NOT NULL,
  "status"       TEXT           NOT NULL DEFAULT 'open',
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closed_at"    TIMESTAMPTZ(3),
  CONSTRAINT "credit_holds_pkey" PRIMARY KEY ("run_id"),
  CONSTRAINT "credit_holds_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "credit_holds_status_valid" CHECK ("status" IN ('open', 'closed')),
  CONSTRAINT "credit_holds_remaining_range" CHECK ("remaining" >= 0 AND "remaining" <= "credits")
);
CREATE INDEX "credit_holds_workspace_id_status_idx" ON "credit_holds"("workspace_id", "status");

CREATE TABLE "credit_purchases" (
  "id"           UUID           NOT NULL,
  "workspace_id" UUID           NOT NULL,
  "pack_id"      TEXT           NOT NULL,
  "credits"      INTEGER        NOT NULL,
  "invoice_id"   UUID,
  "amount"       DECIMAL(12,2)  NOT NULL,
  "currency"     TEXT           NOT NULL,
  "payment_ref"  TEXT,
  "expires_at"   TIMESTAMPTZ(3) NOT NULL,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_purchases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "credit_purchases_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "credit_purchases_invoice_id_key" ON "credit_purchases"("invoice_id");
CREATE INDEX "credit_purchases_workspace_id_created_at_idx" ON "credit_purchases"("workspace_id", "created_at");
