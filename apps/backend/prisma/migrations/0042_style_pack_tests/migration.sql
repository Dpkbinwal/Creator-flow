-- docs/27 phase C: test shots and approval. A draft Style Pack can run test rounds (3 stills + one short clip for a
-- sample sentence, plus an original character sheet when the pack has a character brief), shown next to the
-- references. The team then approves the pack: it becomes the project's active one (the previous active is archived).
ALTER TABLE "style_packs"
    ADD COLUMN "test_status" TEXT NOT NULL DEFAULT 'none',
    ADD COLUMN "test_attempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "test_locked_at" TIMESTAMPTZ(3),
    ADD COLUMN "test_error" TEXT,
    ADD COLUMN "test_request" JSONB,
    ADD COLUMN "tests" JSONB,
    ADD COLUMN "character_sheet_asset_id" UUID,
    ADD COLUMN "character_sheet_brief" TEXT,
    ADD CONSTRAINT "style_packs_test_status_valid" CHECK ("test_status" IN ('none', 'queued', 'running', 'ready', 'failed'));
CREATE INDEX "style_packs_test_status_idx" ON "style_packs"("test_status");
