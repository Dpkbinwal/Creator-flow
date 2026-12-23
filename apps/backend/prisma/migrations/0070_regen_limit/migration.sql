-- docs/35 G23 (FR-BUD-04 loop guard): how many times a person may regenerate one step of one run. 0 = no limit.
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "max_regenerations" INTEGER NOT NULL DEFAULT 10;
