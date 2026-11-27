-- Onboarding checklist + lifecycle emails (welcome, first-run nudge, trial ending, payment reminders, weekly digest).
ALTER TABLE "workspaces" ADD COLUMN "onboarding_dismissed_at" TIMESTAMPTZ(3);

CREATE TABLE "lifecycle_emails" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" UUID,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "message_id" UUID,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lifecycle_emails_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lifecycle_emails_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "lifecycle_emails_key_key" ON "lifecycle_emails"("key");
CREATE INDEX "lifecycle_emails_workspace_id_sent_at_idx" ON "lifecycle_emails"("workspace_id", "sent_at");
