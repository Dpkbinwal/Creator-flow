-- docs/35 G25: how far a long step (the final render) has got, 0..1. Written every few seconds while it runs.
ALTER TABLE "workflow_steps" ADD COLUMN IF NOT EXISTS "progress" REAL;
