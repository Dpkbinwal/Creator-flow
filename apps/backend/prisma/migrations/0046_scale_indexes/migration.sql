-- docs/29 §4.3: indexes for per-workspace usage counts, the alert scans and the pruning job.
CREATE INDEX IF NOT EXISTS "media_versions_workspace_id_created_at_idx" ON "media_versions" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "media_assets_workspace_id_created_at_idx" ON "media_assets" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "workflow_steps_workspace_id_status_idx" ON "workflow_steps" ("workspace_id", "status");
CREATE INDEX IF NOT EXISTS "workflow_runs_status_updated_at_idx" ON "workflow_runs" ("status", "updated_at");
CREATE INDEX IF NOT EXISTS "posts_status_updated_at_idx" ON "posts" ("status", "updated_at");
CREATE INDEX IF NOT EXISTS "audit_logs_at_idx" ON "audit_logs" ("at");
CREATE INDEX IF NOT EXISTS "step_events_at_idx" ON "step_events" ("at");
CREATE INDEX IF NOT EXISTS "sessions_expires_at_idx" ON "sessions" ("expires_at");
CREATE INDEX IF NOT EXISTS "outbound_messages_created_at_idx" ON "outbound_messages" ("created_at");
CREATE INDEX IF NOT EXISTS "sim_platform_posts_created_at_idx" ON "sim_platform_posts" ("created_at");
CREATE INDEX IF NOT EXISTS "outbox_events_sent_at_idx" ON "outbox_events" ("sent_at");
