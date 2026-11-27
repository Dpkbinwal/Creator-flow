-- Retention (ADR-010): a workspace deleted more than 30 days ago is purged. Its tenant data and stored files are erased;
-- the workspace row stays as a tombstone (with its subscription, invoices and the append-only audit log).
ALTER TABLE "workspaces" ADD COLUMN "purged_at" TIMESTAMPTZ(3);
