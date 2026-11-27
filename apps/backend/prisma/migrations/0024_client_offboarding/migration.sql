-- G5 (docs/22), NFR-PRV-04: client offboarding. An admin asks for it; the client's data is exported (a zip of every
-- record and file), then deleted after a typed confirmation, within 30 days of the request. The request row outlives
-- the client (no foreign key) as the record that the offboarding happened.
CREATE TABLE "client_offboardings" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "client_name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'exporting',
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "exported_at" TIMESTAMPTZ(3),
    "export_asset_id" UUID,
    "export_bytes" INTEGER,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" UUID,
    "counts" JSONB,
    "error" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "client_offboardings_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "client_offboardings" ADD CONSTRAINT "client_offboardings_status_valid"
    CHECK ("status" IN ('exporting', 'ready', 'deleted', 'failed', 'cancelled'));
CREATE INDEX "client_offboardings_workspace_id_idx" ON "client_offboardings"("workspace_id");
CREATE INDEX "client_offboardings_status_idx" ON "client_offboardings"("status");
-- At most one open offboarding per client.
CREATE UNIQUE INDEX "client_offboardings_one_open" ON "client_offboardings"("client_id") WHERE "status" IN ('exporting', 'ready');
