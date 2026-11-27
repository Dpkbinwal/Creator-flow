-- Phase 9: alerts get severity, title, count, acknowledge/resolve and delivery tracking; outbound messages (email/Telegram outbox), backups, restore drills; notification settings; approval reminders.
-- AlterTable
ALTER TABLE "alerts" ADD COLUMN     "acknowledged_by" UUID,
ADD COLUMN     "count" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "delivered_at" TIMESTAMPTZ(3),
ADD COLUMN     "deliveries" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "last_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "link" TEXT,
ADD COLUMN     "resolved_at" TIMESTAMPTZ(3),
ADD COLUMN     "severity" TEXT NOT NULL DEFAULT 'medium',
ADD COLUMN     "title" TEXT NOT NULL DEFAULT '',
ALTER COLUMN "workspace_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "approvals" ADD COLUMN     "reminded_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN     "notification_settings" JSONB;

-- CreateTable
CREATE TABLE "outbound_messages" (
    "id" UUID NOT NULL,
    "workspace_id" UUID,
    "channel" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbound_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backups" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'postgres',
    "status" TEXT NOT NULL DEFAULT 'running',
    "trigger" TEXT NOT NULL DEFAULT 'schedule',
    "storage_key" TEXT,
    "size_bytes" BIGINT,
    "sha256" TEXT,
    "encrypted" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "backups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "restore_drills" (
    "id" UUID NOT NULL,
    "backup_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "checks" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "restore_drills_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "outbound_messages_workspace_id_created_at_idx" ON "outbound_messages"("workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "backups_status_started_at_idx" ON "backups"("status", "started_at");

-- AddForeignKey
ALTER TABLE "restore_drills" ADD CONSTRAINT "restore_drills_backup_id_fkey" FOREIGN KEY ("backup_id") REFERENCES "backups"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Alerts raised before this migration were already shown in-app; don't send them out again.
UPDATE "alerts" SET "delivered_at" = "at", "last_at" = "at", "title" = "kind" WHERE "delivered_at" IS NULL;
CREATE INDEX "alerts_open_idx" ON "alerts"("workspace_id", "last_at") WHERE "resolved_at" IS NULL;
CREATE INDEX "alerts_undelivered_idx" ON "alerts"("at") WHERE "delivered_at" IS NULL;
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_severity_valid" CHECK ("severity" IN ('info', 'medium', 'high', 'critical'));
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_status_valid" CHECK ("status" IN ('sent', 'simulated', 'failed'));
ALTER TABLE "backups" ADD CONSTRAINT "backups_status_valid" CHECK ("status" IN ('running', 'succeeded', 'failed'));
ALTER TABLE "restore_drills" ADD CONSTRAINT "restore_drills_status_valid" CHECK ("status" IN ('running', 'passed', 'failed'));

ALTER TABLE "backups" ADD COLUMN "counts" JSONB;
