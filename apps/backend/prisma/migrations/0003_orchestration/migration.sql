-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('running', 'paused', 'waiting', 'completed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "StepStatus" AS ENUM ('pending', 'queued', 'running', 'waiting_gate', 'failed_retryable', 'succeeded', 'failed', 'skipped', 'disabled', 'cancelled');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('pending', 'queued', 'running', 'failed_retryable', 'succeeded', 'failed', 'cancelled');

-- CreateTable
CREATE TABLE "workflow_runs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "template_key" TEXT NOT NULL,
    "run_mode" "RunMode" NOT NULL,
    "video_mode" "VideoMode" NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'running',
    "gate_reason" TEXT,
    "options" JSONB NOT NULL DEFAULT '{}',
    "cost_actual" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "workflow_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_steps" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "node" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "status" "StepStatus" NOT NULL DEFAULT 'pending',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "regen" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "job_id" UUID,
    "gate_reason" TEXT,
    "selection" JSONB,
    "error_class" TEXT,
    "error_message" TEXT,
    "output_id" UUID,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "workflow_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "step_tasks" (
    "id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "scene_no" INTEGER NOT NULL,
    "status" "TaskStatus" NOT NULL DEFAULT 'pending',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "regen" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "job_id" UUID,
    "output" JSONB,
    "error_class" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "step_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "step_outputs" (
    "id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "node" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "input_hash" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "step_outputs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "step_events" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "step_id" UUID,
    "task_id" UUID,
    "workspace_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "provider" TEXT,
    "cost_usd" DECIMAL(12,6),
    "latency_ms" INTEGER,
    "payload" JSONB,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "step_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_commands" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "command" TEXT NOT NULL,
    "target_node" TEXT,
    "scene_no" INTEGER,
    "actor_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handled_at" TIMESTAMPTZ(3),

    CONSTRAINT "run_commands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "queue" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "sent_at" TIMESTAMPTZ(6),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "run_id" UUID,
    "step_id" UUID,
    "task_id" UUID,
    "provider_id" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "units" JSONB NOT NULL DEFAULT '{}',
    "cost" DECIMAL(12,6) NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workflow_runs_workspace_id_status_idx" ON "workflow_runs"("workspace_id", "status");

-- CreateIndex
CREATE INDEX "workflow_runs_project_id_idx" ON "workflow_runs"("project_id");

-- CreateIndex
CREATE INDEX "workflow_steps_status_updated_at_idx" ON "workflow_steps"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_steps_run_id_node_key" ON "workflow_steps"("run_id", "node");

-- CreateIndex
CREATE INDEX "step_tasks_status_updated_at_idx" ON "step_tasks"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "step_tasks_step_id_scene_no_key" ON "step_tasks"("step_id", "scene_no");

-- CreateIndex
CREATE UNIQUE INDEX "step_outputs_input_hash_key" ON "step_outputs"("input_hash");

-- CreateIndex
CREATE INDEX "step_outputs_step_id_idx" ON "step_outputs"("step_id");

-- CreateIndex
CREATE INDEX "step_events_run_id_at_idx" ON "step_events"("run_id", "at");

-- CreateIndex
CREATE INDEX "run_commands_run_id_handled_at_idx" ON "run_commands"("run_id", "handled_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_usage_idempotency_key_key" ON "ai_usage"("idempotency_key");

-- CreateIndex
CREATE INDEX "ai_usage_workspace_id_at_idx" ON "ai_usage"("workspace_id", "at");

-- CreateIndex
CREATE INDEX "ai_usage_run_id_idx" ON "ai_usage"("run_id");

-- AddForeignKey
ALTER TABLE "workflow_steps" ADD CONSTRAINT "workflow_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "workflow_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_tasks" ADD CONSTRAINT "step_tasks_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "workflow_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_commands" ADD CONSTRAINT "run_commands_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "workflow_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One active run per project (docs/08 §3.2) — TC-ORC-05 RUN_ALREADY_ACTIVE.
CREATE UNIQUE INDEX "one_active_run_per_project" ON "workflow_runs" ("project_id") WHERE status IN ('running', 'paused', 'waiting');

-- The relay only ever scans unsent rows.
CREATE INDEX "outbox_events_unsent_idx" ON "outbox_events" ("created_at") WHERE sent_at IS NULL;
