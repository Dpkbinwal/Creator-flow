-- docs/38 §3.1 Create chat: a conversation turns a prompt into a plan, a video and a run, then edits it by chat.
-- FKs live in SQL (cascade with the workspace, like client_report_links); the Prisma models carry no relations.
CREATE TABLE IF NOT EXISTS "agent_conversations" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "prompt" TEXT NOT NULL,
  -- planning | planned | made | failed
  "status" TEXT NOT NULL DEFAULT 'planning',
  -- background work in flight: plan | reply | execute (null = idle)
  "pending" TEXT,
  "error" TEXT,
  "client_id" UUID REFERENCES "clients"("id") ON DELETE SET NULL,
  "project_id" UUID REFERENCES "projects"("id") ON DELETE SET NULL,
  "video_id" UUID REFERENCES "videos"("id") ON DELETE SET NULL,
  "run_id" UUID,
  -- the current plan (AgentPlan), rewritten when the person changes it before Make it
  "plan" JSONB,
  "inbox" BOOLEAN NOT NULL DEFAULT false,
  "made_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "agent_conversations_ws_user_idx" ON "agent_conversations" ("workspace_id", "user_id", "updated_at");
CREATE INDEX IF NOT EXISTS "agent_conversations_video_idx" ON "agent_conversations" ("video_id");

CREATE TABLE IF NOT EXISTS "agent_messages" (
  "id" UUID PRIMARY KEY,
  "conversation_id" UUID NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL,
  -- user | assistant
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  -- AgentCard[]: plan, confirm (an operation waiting for the person), result
  "cards" JSONB NOT NULL DEFAULT '[]',
  -- v1, v2…: set when the message made (or will make) a new cut of the video
  "version_label" TEXT,
  "cost_credits" INTEGER,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "agent_messages_conversation_idx" ON "agent_messages" ("conversation_id", "created_at");

-- The workspace's "Inbox" client + project for prompts that name no client: created once, on the first Make it.
CREATE TABLE IF NOT EXISTS "agent_inboxes" (
  "workspace_id" UUID PRIMARY KEY REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "project_id" UUID NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
